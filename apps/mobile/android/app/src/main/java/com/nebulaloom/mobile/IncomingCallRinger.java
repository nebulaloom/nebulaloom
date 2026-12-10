package com.nebulaloom.mobile;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;

/**
 * Manages native Android incoming call ringtone + vibration with an automatic 45s safety timeout.
 */
public final class IncomingCallRinger {
    private static final long MAX_RING_MS = 45_000L;
    private static final long[] VIBRATE_PATTERN = new long[] { 0L, 420L, 1200L };

    private static final Handler mainHandler = new Handler(Looper.getMainLooper());
    private static Ringtone activeRingtone;
    private static Vibrator activeVibrator;
    private static String activeInviteId;
    private static String activeMeetingId;
    private static final Runnable autoStopTask = IncomingCallRinger::stop;

    private IncomingCallRinger() {}

    public static synchronized void start(Context ctx, String inviteId, String meetingId) {
        stopInternal();
        activeInviteId = inviteId;
        activeMeetingId = meetingId;
        Context appCtx = ctx.getApplicationContext();

        try {
            Uri uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            if (uri == null) {
                uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            }
            if (uri != null) {
                Ringtone r = RingtoneManager.getRingtone(appCtx, uri);
                if (r != null) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                        r.setAudioAttributes(
                            new AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                                .build()
                        );
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                        r.setLooping(true);
                    }
                    r.play();
                    activeRingtone = r;
                }
            }
        } catch (Exception ignored) {
            // Ignore audio focus or missing ringtone errors
        }

        try {
            Vibrator v = (Vibrator) appCtx.getSystemService(Context.VIBRATOR_SERVICE);
            if (v != null && v.hasVibrator()) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    v.vibrate(VibrationEffect.createWaveform(VIBRATE_PATTERN, 0));
                } else {
                    //noinspection deprecation
                    v.vibrate(VIBRATE_PATTERN, 0);
                }
                activeVibrator = v;
            }
        } catch (Exception ignored) {
            // Ignore vibration errors
        }

        mainHandler.removeCallbacks(autoStopTask);
        mainHandler.postDelayed(autoStopTask, MAX_RING_MS);
    }

    public static synchronized void stopIfMatching(String inviteId, String meetingId) {
        boolean matchInvite = inviteId != null && !inviteId.isEmpty() && inviteId.equals(activeInviteId);
        boolean matchMeeting = meetingId != null && !meetingId.isEmpty() && meetingId.equals(activeMeetingId);
        if (matchInvite || matchMeeting || (inviteId == null && meetingId == null)) {
            stopInternal();
        }
    }

    public static synchronized void stop() {
        stopInternal();
    }

    private static void stopInternal() {
        mainHandler.removeCallbacks(autoStopTask);
        activeInviteId = null;
        activeMeetingId = null;
        if (activeRingtone != null) {
            try {
                activeRingtone.stop();
            } catch (Exception ignored) {}
            activeRingtone = null;
        }
        if (activeVibrator != null) {
            try {
                activeVibrator.cancel();
            } catch (Exception ignored) {}
            activeVibrator = null;
        }
    }
}
