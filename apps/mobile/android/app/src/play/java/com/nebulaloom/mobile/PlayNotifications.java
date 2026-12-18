package com.nebulaloom.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.PowerManager;
import android.os.SystemClock;
import androidx.core.app.NotificationCompat;
import org.json.JSONObject;

/** Presents notifications without starting a persistent Android service. */
final class PlayNotifications {
    private static final String CHANNEL_MESSAGES = "nebulaloom_messages";
    private static final String CHANNEL_CALLS = "nebulaloom_calls";
    static final int CALL_NOTIFICATION_ID = 42002;
    private static final String CALL_PREFS = "play_active_call";
    private static final int MESSAGE_NOTIFICATION_BASE_ID = 42100;
    private static int messageNotifCounter = 0;
    private PlayNotifications() {}

    public static void ensureChannels(Context ctx) {
        if (ctx == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm =
            (NotificationManager) ctx.getApplicationContext().getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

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
            calls.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
            // IncomingCallRinger handles looping ringtone & vibration to avoid double audio
            calls.setSound(null, null);
            calls.enableVibration(false);
            calls.setBypassDnd(false);
            nm.createNotificationChannel(calls);
        }
    }

    public static synchronized void showIncomingCallNotification(Context ctx, JSONObject invite) {
        NotificationManager manager = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null || !manager.areNotificationsEnabled()) return;
        ensureChannels(ctx);
        if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(CHANNEL_CALLS).getImportance() == NotificationManager.IMPORTANCE_NONE) return;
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
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "NebulaLoom:IncomingCallWake");
                wl.acquire(10_000L);
            }
        } catch (Exception ignored) {}

        try {
            // Let the system present the notification before starting a ringtone.

            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;

            Intent fullScreenIntent = new Intent(ctx, IncomingCallActivity.class);
            fullScreenIntent.addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK
                    | Intent.FLAG_ACTIVITY_SINGLE_TOP
                    | Intent.FLAG_ACTIVITY_NO_USER_ACTION
            );
            fullScreenIntent.putExtra(IncomingCallActivity.EXTRA_INVITE_JSON, inviteJson);
            PendingIntent fullScreenPi = PendingIntent.getActivity(ctx, 201, fullScreenIntent, piFlags);

            Intent answerIntent = new Intent(ctx, MainActivity.class);
            answerIntent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            answerIntent.putExtra(AndroidDistribution.EXTRA_NOTIFICATION_ANSWER, inviteJson);
            PendingIntent answerPi = PendingIntent.getActivity(ctx, 202, answerIntent, piFlags);

            Intent declineIntent = new Intent(ctx, CallActionReceiver.class);
            declineIntent.setAction(CallActionReceiver.ACTION_DECLINE_CALL);
            declineIntent.putExtra(IncomingCallActivity.EXTRA_INVITE_JSON, inviteJson);
            PendingIntent declinePi = PendingIntent.getBroadcast(ctx, 203, declineIntent, piFlags);

            NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, CHANNEL_CALLS)
                .setSmallIcon(R.drawable.ic_stat_nebulaloom)
                .setContentTitle(title)
                .setContentText(roomName)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setOngoing(true)
                .setAutoCancel(false)
                .setTimeoutAfter(45_000L)
                .setContentIntent(fullScreenPi)
                .addAction(0, "挂断", declinePi)
                .addAction(0, "接听", answerPi);
            if (Build.VERSION.SDK_INT < 34 || manager.canUseFullScreenIntent()) builder.setFullScreenIntent(fullScreenPi, true);
            Notification notification = builder.build();


            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.notify(CALL_NOTIFICATION_ID, notification);
                ctx.getSharedPreferences(CALL_PREFS, 0).edit().putString("invite", inviteId)
                    .putString("meeting", meetingId).putLong("expires", System.currentTimeMillis() + 45_000L).apply();
                IncomingCallRinger.start(ctx, inviteId, meetingId);
            }
        } finally {
            if (wl != null && wl.isHeld()) {
                try {
                    wl.release();
                } catch (Exception ignored) {}
            }
        }
    }

    static synchronized boolean matchesIncoming(Context ctx, String inviteId, String meetingId) {
        android.content.SharedPreferences p = ctx.getSharedPreferences(CALL_PREFS, 0);
        return !inviteId.isEmpty() && !meetingId.isEmpty() && p.getLong("expires", 0) > System.currentTimeMillis()
            && inviteId.equals(p.getString("invite", "")) && meetingId.equals(p.getString("meeting", ""));
    }

    public static synchronized void cancelIncomingCallAlert(Context ctx, String inviteId, String meetingId) {
        android.content.SharedPreferences p = ctx.getSharedPreferences(CALL_PREFS, 0);
        boolean all = inviteId == null && meetingId == null;
        if (!all && !(inviteId != null && !inviteId.isEmpty() && inviteId.equals(p.getString("invite", "")))
                && !(meetingId != null && !meetingId.isEmpty() && meetingId.equals(p.getString("meeting", "")))) return;
        p.edit().clear().apply();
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

            Intent tapIntent = new Intent(appCtx, MainActivity.class);
            tapIntent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            tapIntent.putExtra(BgSyncStore.EXTRA_NEBULALOOM_ACTION_JSON, action.toString());
            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getActivity(appCtx, reqCode, tapIntent, piFlags);

            Notification notification = new NotificationCompat.Builder(appCtx, CHANNEL_MESSAGES)
                .setSmallIcon(R.drawable.ic_stat_nebulaloom)
                .setContentTitle(safeTitle)
                .setContentText(safeBody)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(safeBody))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_MESSAGE)
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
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

}
