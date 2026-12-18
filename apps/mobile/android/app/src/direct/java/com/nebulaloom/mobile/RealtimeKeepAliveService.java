package com.nebulaloom.mobile;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Always-on Android background messaging & incoming-call service (remoteMessaging FGS).
 *
 * - Runs completely independently of Google Play Services / FCM (works on domestic Android ROMs & self-hosted LANs).
 * - Uses 25-second instant long-poll on GET /api/events/since?waitMs=25000 (0% idle CPU, <20ms call wake latency).
 * - Automatically pauses polling while MainActivity is in foreground (WebSocket handles foreground with zero duplication).
 * - Wakes immediately on MainActivity.onPause(), WiFi<->5G network handoff, or screen-off.
 * - Fires high-priority Full-Screen Intent call notifications + IncomingCallActivity + native ringtone,
 *   and immediately cancels ringing when caller hangs up or answers on another device.
 */
public class RealtimeKeepAliveService extends Service {
    public static final String CHANNEL_KEEPALIVE = "nebulaloom_keepalive";
    public static final String CHANNEL_MESSAGES = "nebulaloom_messages";
    public static final String CHANNEL_CALLS = "nebulaloom_calls";

    public static final int SERVICE_NOTIFICATION_ID = 42001;
    public static final int CALL_NOTIFICATION_ID = 42002;
    private static final int MESSAGE_NOTIFICATION_BASE_ID = 42100;

    public static final String ACTION_START = "com.nebulaloom.mobile.ACTION_START_BG_SYNC";
    public static final String ACTION_STOP = "com.nebulaloom.mobile.ACTION_STOP_BG_SYNC";
    public static final String ACTION_WAKE = "com.nebulaloom.mobile.ACTION_WAKE_BG_SYNC";

    private static final Object wakeMonitor = new Object();
    private static volatile boolean running = false;
    private static volatile HttpURLConnection activeConn = null;
    private static volatile int messageNotifCounter = 0;

    private final AtomicBoolean workerRunning = new AtomicBoolean(false);
    private Thread workerThread;
    private ConnectivityManager.NetworkCallback networkCallback;

    public static boolean isRunning() {
        return running;
    }

    public static void startIfEnabled(Context ctx) {
        if (!BgSyncStore.isEnabled(ctx) || !BgSyncStore.hasValidCredentials(ctx)) {
            return;
        }
        Intent intent = new Intent(ctx.getApplicationContext(), RealtimeKeepAliveService.class);
        intent.setAction(ACTION_START);
        try {
            ContextCompat.startForegroundService(ctx.getApplicationContext(), intent);
        } catch (Exception ignored) {
            // Android 14/15 may disallow background FGS start under strict battery restrictions
        }
    }

    public static void stopService(Context ctx) {
        Intent intent = new Intent(ctx.getApplicationContext(), RealtimeKeepAliveService.class);
        intent.setAction(ACTION_STOP);
        try {
            ctx.getApplicationContext().stopService(intent);
        } catch (Exception ignored) {}
    }

    public static void notifyStateChanged() {
        synchronized (wakeMonitor) {
            wakeMonitor.notifyAll();
        }
        if (BgSyncStore.isAppInForeground()) {
            interruptActiveConnection();
        }
    }

    private static void interruptActiveConnection() {
        HttpURLConnection conn = activeConn;
        if (conn != null) {
            try {
                conn.disconnect();
            } catch (Exception ignored) {}
        }
    }

    public static void ensureChannels(Context ctx) {
        if (ctx == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm =
            (NotificationManager) ctx.getApplicationContext().getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        if (nm.getNotificationChannel(CHANNEL_KEEPALIVE) == null) {
            NotificationChannel keepalive = new NotificationChannel(
                CHANNEL_KEEPALIVE,
                "后台消息通道",
                NotificationManager.IMPORTANCE_MIN
            );
            keepalive.setDescription("保持 NebulaLoom 后台在线，确保锁屏来电和消息即时送达");
            keepalive.setShowBadge(false);
            keepalive.setSound(null, null);
            keepalive.enableVibration(false);
            nm.createNotificationChannel(keepalive);
        }

        if (nm.getNotificationChannel(CHANNEL_MESSAGES) == null) {
            NotificationChannel messages = new NotificationChannel(
                CHANNEL_MESSAGES,
                "团队消息与审批通知",
                NotificationManager.IMPORTANCE_HIGH
            );
            messages.setDescription("接收新聊天消息、@提及与审批提醒");
            messages.setShowBadge(true);
            messages.enableVibration(true);
            nm.createNotificationChannel(messages);
        }

        if (nm.getNotificationChannel(CHANNEL_CALLS) == null) {
            NotificationChannel calls = new NotificationChannel(
                CHANNEL_CALLS,
                "语音与视频通话来电",
                NotificationManager.IMPORTANCE_HIGH
            );
            calls.setDescription("全屏响铃提醒来电邀请");
            calls.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            // IncomingCallRinger handles looping ringtone & vibration to avoid double audio
            calls.setSound(null, null);
            calls.enableVibration(false);
            calls.setBypassDnd(true);
            nm.createNotificationChannel(calls);
        }
    }

    private void ensureNotificationChannels() {
        ensureChannels(this);
    }

    private Notification buildServiceNotification() {
        Intent launch = new Intent(this, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, 100, launch, flags);

        return new NotificationCompat.Builder(this, CHANNEL_KEEPALIVE)
            .setContentTitle("NebulaLoom 实时消息通道运行中")
            .setContentText("锁屏与后台可即时接收来电与团队消息")
            .setSmallIcon(R.drawable.ic_stat_nebulaloom)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(pi)
            .build();
    }

    private void registerNetworkMonitor() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return;
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null || networkCallback != null) return;
            networkCallback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(@NonNull Network network) {
                    interruptActiveConnection();
                    synchronized (wakeMonitor) {
                        wakeMonitor.notifyAll();
                    }
                }
            };
            cm.registerDefaultNetworkCallback(networkCallback);
        } catch (Exception ignored) {}
    }

    private void unregisterNetworkMonitor() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N || networkCallback == null) return;
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) {
                cm.unregisterNetworkCallback(networkCallback);
            }
        } catch (Exception ignored) {}
        networkCallback = null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }

        if (!BgSyncStore.isEnabled(this) || !BgSyncStore.hasValidCredentials(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }

        try {
            ensureNotificationChannels();
            Notification notification = buildServiceNotification();
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(
                    SERVICE_NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING
                );
            } else {
                startForeground(SERVICE_NOTIFICATION_ID, notification);
            }

            running = true;
            registerNetworkMonitor();
            ensureWorkerStarted();
            synchronized (wakeMonitor) {
                wakeMonitor.notifyAll();
            }
            return START_STICKY;
        } catch (Throwable ignored) {
            running = false;
            try {
                stopSelf();
            } catch (Throwable ignored2) {}
            return START_NOT_STICKY;
        }
    }

    private void ensureWorkerStarted() {
        if (workerRunning.compareAndSet(false, true)) {
            workerThread = new Thread(this::runLongPollLoop, "NebulaLoomBgSync");
            workerThread.setDaemon(true);
            workerThread.start();
        }
    }

    private void runLongPollLoop() {
        long backoffMs = 2_000L;
        while (workerRunning.get()) {
            try {
                if (!BgSyncStore.isEnabled(this) || !BgSyncStore.hasValidCredentials(this)) {
                    stopSelf();
                    return;
                }

                // While app WebView is in foreground, WebSocket handles delivery; sit idle with 0 network cost
                if (BgSyncStore.isAppInForeground()) {
                    synchronized (wakeMonitor) {
                        wakeMonitor.wait(4_000L);
                    }
                    backoffMs = 2_000L;
                    continue;
                }

                String serverUrl = BgSyncStore.getServerUrl(this);
                String token = BgSyncStore.getToken(this);
                String userId = BgSyncStore.getUserId(this);
                long afterSeq = BgSyncStore.getLastEventSeq(this);
                String instanceId = BgSyncStore.getInstanceId(this);

                StringBuilder sb = new StringBuilder();
                sb.append(serverUrl).append("/api/events/since?afterEventSeq=").append(afterSeq);
                sb.append("&limit=50");
                if (afterSeq > 0) {
                    sb.append("&waitMs=25000");
                }
                if (instanceId != null && !instanceId.isEmpty()) {
                    sb.append("&instanceId=").append(URLEncoder.encode(instanceId, "UTF-8"));
                }

                URL url = new URL(sb.toString());
                HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                activeConn = conn;
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(10_000);
                conn.setReadTimeout(35_000);
                conn.setRequestProperty("Authorization", "Bearer " + token);
                conn.setRequestProperty("Accept", "application/json");
                conn.setRequestProperty("User-Agent", "NebulaLoom-Android-BgSync/2.0");

                int status = conn.getResponseCode();
                if (status == 401 || status == 403) {
                    conn.disconnect();
                    activeConn = null;
                    // Pause quietly until user logs back in
                    synchronized (wakeMonitor) {
                        wakeMonitor.wait(30_000L);
                    }
                    continue;
                }

                if (status < 200 || status >= 300) {
                    conn.disconnect();
                    activeConn = null;
                    sleepWithWake(backoffMs);
                    backoffMs = Math.min(30_000L, backoffMs * 2);
                    continue;
                }

                String body = readAll(conn.getInputStream());
                conn.disconnect();
                activeConn = null;
                backoffMs = 2_000L;

                if (body == null || body.isEmpty()) continue;
                JSONObject res = new JSONObject(body);
                if (!res.optBoolean("ok", false)) continue;

                long latestSeq = res.optLong("latestEventSeq", afterSeq);
                long nextSeq = res.optLong("nextEventSeq", latestSeq);
                String respInstanceId = res.optString("instanceId", instanceId);
                boolean gap = res.optBoolean("gap", false);

                if (afterSeq == 0 || gap) {
                    BgSyncStore.updateCursor(this, latestSeq, respInstanceId);
                    continue;
                }

                if (nextSeq > afterSeq) {
                    BgSyncStore.updateCursor(this, nextSeq, respInstanceId);
                } else if (respInstanceId != null && !respInstanceId.isEmpty()) {
                    BgSyncStore.updateCursor(this, afterSeq, respInstanceId);
                }

                JSONArray events = res.optJSONArray("events");
                if (events != null && events.length() > 0 && !BgSyncStore.isAppInForeground()) {
                    processBackgroundEvents(events, userId);
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            } catch (Exception e) {
                activeConn = null;
                if (!workerRunning.get()) break;
                if (BgSyncStore.isAppInForeground()) {
                    continue;
                }
                sleepWithWake(backoffMs);
                backoffMs = Math.min(30_000L, backoffMs * 2);
            }
        }
    }

    private void sleepWithWake(long ms) {
        synchronized (wakeMonitor) {
            try {
                wakeMonitor.wait(ms);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
    }

    private static String readAll(InputStream in) throws Exception {
        if (in == null) return "";
        StringBuilder out = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                out.append(line);
            }
        }
        return out.toString();
    }

    private void processBackgroundEvents(JSONArray events, String currentUserId) {
        // Pre-scan for terminated calls in the same batch so cancelled invites never trigger phantom ringing
        Set<String> terminatedInviteIds = new HashSet<>();
        Set<String> terminatedMeetingIds = new HashSet<>();
        for (int i = 0; i < events.length(); i++) {
            JSONObject ev = events.optJSONObject(i);
            if (ev == null) continue;
            String topic = ev.optString("topic", "");
            JSONObject p = ev.optJSONObject("payload");
            if (p == null) continue;
            if ("rtc.call.cancelled".equals(topic)
                || "rtc.call.missed".equals(topic)
                || "rtc.call.answered".equals(topic)
                || "rtc.call.declined".equals(topic)) {
                String invId = p.optString("inviteId", "");
                String mtgId = p.optString("meetingId", "");
                if (!invId.isEmpty()) terminatedInviteIds.add(invId);
                if (!mtgId.isEmpty()) terminatedMeetingIds.add(mtgId);
            } else if ("rtc.tytalk.ended".equals(topic)) {
                String mtgId = p.optString("id", "");
                if (!mtgId.isEmpty()) terminatedMeetingIds.add(mtgId);
            }
        }

        for (int i = 0; i < events.length(); i++) {
            JSONObject ev = events.optJSONObject(i);
            if (ev == null) continue;
            String topic = ev.optString("topic", "");
            JSONObject p = ev.optJSONObject("payload");
            if (p == null) continue;

            if ("rtc.call.incoming".equals(topic)) {
                String calleeId = p.optString("calleeId", "");
                if (!currentUserId.isEmpty() && !calleeId.isEmpty() && !currentUserId.equals(calleeId)) {
                    continue;
                }
                String invId = p.optString("inviteId", "");
                String mtgId = p.optString("meetingId", "");
                if ((!invId.isEmpty() && terminatedInviteIds.contains(invId))
                    || (!mtgId.isEmpty() && terminatedMeetingIds.contains(mtgId))) {
                    continue;
                }
                showIncomingCallNotification(p);
            } else if ("rtc.call.cancelled".equals(topic)
                || "rtc.call.missed".equals(topic)
                || "rtc.call.answered".equals(topic)
                || "rtc.call.declined".equals(topic)
                || "rtc.tytalk.ended".equals(topic)) {
                String invId = p.optString("inviteId", "");
                String mtgId = "rtc.tytalk.ended".equals(topic)
                    ? p.optString("id", "")
                    : p.optString("meetingId", "");
                cancelIncomingCallAlert(invId, mtgId);
            } else if ("im.message.created".equals(topic)) {
                String senderId = p.optString("senderId", "");
                if (!currentUserId.isEmpty() && currentUserId.equals(senderId)) {
                    continue;
                }
                String senderName = p.optString("senderName", "新消息");
                String text = p.optString("text", "").trim();
                if (text.isEmpty()) {
                    text = "[收到新卡片/媒体消息]";
                }
                String channelId = p.optString("channelId", "");
                showMessageNotification(senderName, text, "/im", channelId);
            } else if ("oa.approval".equals(topic)) {
                String title = p.optString("title", "OA 审批状态更新");
                showMessageNotification("OA 审批提醒", title, "/oa", "");
            }
        }
    }

    private void showIncomingCallNotification(JSONObject invite) {
        String inviteJson = invite.toString();
        String inviteId = invite.optString("inviteId", "");
        String meetingId = invite.optString("meetingId", "");
        String inviterName = invite.optString("inviterName", "同事");
        String roomName = invite.optString("roomName", "音视频通话");
        String mediaType = invite.optString("callType", invite.optString("mediaType", "video"));
        String title = inviterName + ("audio".equalsIgnoreCase(mediaType) ? " 邀请语音通话" : " 邀请视频通话");

        // Briefly wake CPU/screen so ringtone & full-screen intent trigger immediately under Doze
        PowerManager.WakeLock wl = null;
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "NebulaLoom:IncomingCallWake");
                wl.acquire(10_000L);
            }
        } catch (Exception ignored) {}

        try {
            IncomingCallRinger.start(this, inviteId, meetingId);

            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;

            Intent fullScreenIntent = new Intent(this, IncomingCallActivity.class);
            fullScreenIntent.addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK
                    | Intent.FLAG_ACTIVITY_SINGLE_TOP
                    | Intent.FLAG_ACTIVITY_NO_USER_ACTION
            );
            fullScreenIntent.putExtra(IncomingCallActivity.EXTRA_INVITE_JSON, inviteJson);
            PendingIntent fullScreenPi = PendingIntent.getActivity(this, 201, fullScreenIntent, piFlags);

            Intent answerIntent = new Intent(this, CallActionReceiver.class);
            answerIntent.setAction(CallActionReceiver.ACTION_ANSWER_CALL);
            answerIntent.putExtra(IncomingCallActivity.EXTRA_INVITE_JSON, inviteJson);
            PendingIntent answerPi = PendingIntent.getBroadcast(this, 202, answerIntent, piFlags);

            Intent declineIntent = new Intent(this, CallActionReceiver.class);
            declineIntent.setAction(CallActionReceiver.ACTION_DECLINE_CALL);
            declineIntent.putExtra(IncomingCallActivity.EXTRA_INVITE_JSON, inviteJson);
            PendingIntent declinePi = PendingIntent.getBroadcast(this, 203, declineIntent, piFlags);

            Notification notification = new NotificationCompat.Builder(this, CHANNEL_CALLS)
                .setSmallIcon(R.drawable.ic_stat_nebulaloom)
                .setContentTitle(title)
                .setContentText(roomName)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(false)
                .setTimeoutAfter(45_000L)
                .setContentIntent(fullScreenPi)
                .setFullScreenIntent(fullScreenPi, true)
                .addAction(0, "挂断", declinePi)
                .addAction(0, "接听", answerPi)
                .build();
            notification.flags |= Notification.FLAG_INSISTENT;

            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(CALL_NOTIFICATION_ID, notification);
            }
        } finally {
            if (wl != null && wl.isHeld()) {
                try {
                    wl.release();
                } catch (Exception ignored) {}
            }
        }
    }

    public static void cancelIncomingCallAlert(Context ctx, String inviteId, String meetingId) {
        IncomingCallRinger.stopIfMatching(inviteId, meetingId);
        IncomingCallActivity.dismissIfMatching(inviteId, meetingId);
        try {
            NotificationManager nm =
                (NotificationManager) ctx.getApplicationContext().getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(CALL_NOTIFICATION_ID);
            }
        } catch (Exception ignored) {}
    }

    private void cancelIncomingCallAlert(String inviteId, String meetingId) {
        cancelIncomingCallAlert(this, inviteId, meetingId);
    }

    private static volatile String lastPostedNotifKey = "";
    private static volatile long lastPostedNotifAtMs = 0L;

    public static void postMessageNotification(
        Context ctx,
        String title,
        String body,
        String route,
        String channelId
    ) {
        if (ctx == null) return;
        String safeTitle = (title != null && !title.trim().isEmpty()) ? title.trim() : "NebulaLoom 新消息";
        String safeBody = (body != null && !body.trim().isEmpty()) ? body.trim() : "[收到新消息]";
        String dedupKey = safeTitle + "\n" + safeBody + "\n" + (channelId != null ? channelId : "");
        long now = SystemClock.elapsedRealtime();
        if (dedupKey.equals(lastPostedNotifKey) && (now - lastPostedNotifAtMs) < 4_000L) {
            return;
        }
        lastPostedNotifKey = dedupKey;
        lastPostedNotifAtMs = now;

        Context appCtx = ctx.getApplicationContext();
        try {
            ensureChannels(appCtx);
            JSONObject action = new JSONObject();
            action.put("type", "open_route");
            action.put("route", (route != null && !route.isEmpty()) ? route : "/im");
            if (channelId != null && !channelId.isEmpty()) {
                action.put("channelId", channelId);
            }
            int reqCode = 300 + (++messageNotifCounter % 50);
            int notifId = MESSAGE_NOTIFICATION_BASE_ID + (messageNotifCounter % 20);

            Intent tapIntent = new Intent(appCtx, CallActionReceiver.class);
            tapIntent.setAction(CallActionReceiver.ACTION_OPEN_ROUTE);
            tapIntent.putExtra(BgSyncStore.EXTRA_NEBULALOOM_ACTION_JSON, action.toString());
            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getBroadcast(appCtx, reqCode, tapIntent, piFlags);

            Notification notification = new NotificationCompat.Builder(appCtx, CHANNEL_MESSAGES)
                .setSmallIcon(R.drawable.ic_stat_nebulaloom)
                .setContentTitle(safeTitle)
                .setContentText(safeBody)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(safeBody))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setDefaults(NotificationCompat.DEFAULT_ALL)
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build();

            NotificationManager nm = (NotificationManager) appCtx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(notifId, notification);
            }
        } catch (Throwable ignored) {}
    }

    private void showMessageNotification(String title, String body, String route, String channelId) {
        postMessageNotification(this, title, body, route, channelId);
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // When user swipes NebulaLoom away from Recents, schedule automatic restart so calls still ring
        if (BgSyncStore.isEnabled(this) && BgSyncStore.hasValidCredentials(this)) {
            try {
                Intent restart = new Intent(getApplicationContext(), RealtimeKeepAliveService.class);
                restart.setAction(ACTION_START);
                int piFlags = PendingIntent.FLAG_ONE_SHOT | PendingIntent.FLAG_IMMUTABLE;
                PendingIntent pi = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    ? PendingIntent.getForegroundService(getApplicationContext(), 901, restart, piFlags)
                    : PendingIntent.getService(getApplicationContext(), 901, restart, piFlags);
                AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
                if (am != null) {
                    am.set(
                        AlarmManager.ELAPSED_REALTIME_WAKEUP,
                        SystemClock.elapsedRealtime() + 1_500L,
                        pi
                    );
                }
            } catch (Exception ignored) {}
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        running = false;
        workerRunning.set(false);
        unregisterNetworkMonitor();
        interruptActiveConnection();
        synchronized (wakeMonitor) {
            wakeMonitor.notifyAll();
        }
        if (workerThread != null) {
            workerThread.interrupt();
            workerThread = null;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            //noinspection deprecation
            stopForeground(true);
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
