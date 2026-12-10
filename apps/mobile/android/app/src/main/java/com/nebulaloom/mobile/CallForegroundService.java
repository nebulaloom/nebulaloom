package com.nebulaloom.mobile;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

/**
 * Lightweight microphone foreground service active during live NebulaLoom voice/video calls.
 * Prevents Android 11–16 from silently muting the microphone when the user switches to another
 * app or locks the screen mid-call.
 */
public class CallForegroundService extends Service {
    public static final String CHANNEL_ID = "nebulaloom_active_call";
    public static final int NOTIFICATION_ID = 41030;
    public static final String ACTION_STOP = "com.nebulaloom.mobile.ACTION_STOP_CALL_FGS";

    private static volatile boolean running = false;

    public static void startIfPermitted(Context ctx) {
        if (ctx == null) return;
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        try {
            Intent intent = new Intent(ctx.getApplicationContext(), CallForegroundService.class);
            ContextCompat.startForegroundService(ctx.getApplicationContext(), intent);
        } catch (Throwable ignored) {
            // Android 14–16 may disallow FGS start if app is already backgrounded
        }
    }

    public static void stopService(Context ctx) {
        if (ctx == null) return;
        try {
            Intent intent = new Intent(ctx.getApplicationContext(), CallForegroundService.class);
            ctx.getApplicationContext().stopService(intent);
        } catch (Throwable ignored) {}
    }

    public static boolean isRunning() {
        return running;
    }

    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "通话与会议中",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("保持通话麦克风与语音通道在后台或切换应用时持续清晰");
            channel.setShowBadge(false);
            channel.setSound(null, null);
            channel.enableVibration(false);
            nm.createNotificationChannel(channel);
        }
    }

    private Notification buildNotification() {
        Intent launch = new Intent(this, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, 102, launch, flags);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("NebulaLoom 音视频通话中")
            .setContentText("点击返回会议室")
            .setSmallIcon(R.drawable.ic_stat_nebulaloom)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setContentIntent(pi)
            .build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED) {
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            ensureNotificationChannel();
            Notification notification = buildNotification();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                );
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            running = true;
            return START_NOT_STICKY;
        } catch (Throwable ignored) {
            running = false;
            try {
                stopSelf();
            } catch (Throwable ignored2) {}
            return START_NOT_STICKY;
        }
    }

    @Override
    public void onDestroy() {
        running = false;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                //noinspection deprecation
                stopForeground(true);
            }
        } catch (Throwable ignored) {}
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
