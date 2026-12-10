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
import android.os.PowerManager;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Mandatory MediaProjection foreground service for Android 10-15 native screen sharing.
 * Started strictly AFTER the user grants MediaProjection consent, and stopped immediately
 * when screen sharing ends.
 */
public class ScreenShareForegroundService extends Service {
    public static final String CHANNEL_ID = "nebulaloom_screen_share";
    public static final int NOTIFICATION_ID = 41029;
    public static final String ACTION_STOP = "com.nebulaloom.mobile.ACTION_STOP_SCREEN_SHARE";

    private static volatile CountDownLatch readyLatch = new CountDownLatch(0);
    private static volatile boolean running = false;
    private PowerManager.WakeLock wakeLock;

    public static void prepareStart() {
        running = false;
        readyLatch = new CountDownLatch(1);
    }

    public static boolean awaitStarted(long timeoutMs) {
        if (running) return true;
        try {
            return readyLatch.await(timeoutMs, TimeUnit.MILLISECONDS) || running;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return running;
        }
    }

    public static boolean isRunning() {
        return running;
    }

    private void ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "屏幕共享",
                    NotificationManager.IMPORTANCE_LOW
                );
                channel.setDescription("NebulaLoom 音视频会议屏幕共享运行状态");
                channel.setShowBadge(false);
                nm.createNotificationChannel(channel);
            }
        }
    }

    private Notification buildNotification() {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = PendingIntent.getActivity(this, 0, launchIntent, piFlags);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("NebulaLoom 正在共享屏幕")
            .setContentText("点击返回会议室或停止共享")
            .setSmallIcon(R.drawable.ic_stat_nebulaloom)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(contentIntent)
            .build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }

        ensureNotificationChannel();
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            int fgsType = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION;
            boolean hasMicPerm = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED;
            // Android 11–16 silences background microphones unless the foreground service holds MICROPHONE type!
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && hasMicPerm) {
                fgsType |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
            }
            try {
                startForeground(NOTIFICATION_ID, notification, fgsType);
            } catch (Throwable ignored) {
                // Fallback to MEDIA_PROJECTION only if OEM ROM rejects combined FGS type
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
                );
            }
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }

        running = true;
        try {
            if (wakeLock == null || !wakeLock.isHeld()) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "NebulaLoom:ScreenShareWake");
                    wakeLock.acquire(4 * 60 * 60 * 1000L);
                }
            }
        } catch (Exception ignored) {}
        readyLatch.countDown();
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        readyLatch.countDown();
        if (wakeLock != null && wakeLock.isHeld()) {
            try {
                wakeLock.release();
            } catch (Exception ignored) {}
            wakeLock = null;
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
