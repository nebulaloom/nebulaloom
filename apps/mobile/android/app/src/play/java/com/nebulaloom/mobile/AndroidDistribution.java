package com.nebulaloom.mobile;

import android.content.Context;
import android.content.Intent;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import org.json.JSONException;
import org.json.JSONObject;

/** Play owns updates. This source set has no APK installer or persistent polling service. */
final class AndroidDistribution {
    static final String EXTRA_NOTIFICATION_ANSWER = "nebulaloom_play_answer";
    static final int CALL_NOTIFICATION_ID = PlayNotifications.CALL_NOTIFICATION_ID;

    static void registerPlugins(MainActivity activity) { PlayNotifications.ensureChannels(activity); }
    static void notifyStateChanged() { /* Firebase delivers wake hints in the background. */ }

    static void handleAnswer(Context ctx, Intent intent) {
        String answer = intent.getStringExtra(EXTRA_NOTIFICATION_ANSWER);
        if (answer == null) return;
        intent.removeExtra(EXTRA_NOTIFICATION_ANSWER);
        try {
            JSONObject invite = new JSONObject(answer);
            if (!BgSyncStore.isEnabled(ctx) || !BgSyncStore.getUserId(ctx).equals(invite.optString("calleeId"))
                    || !PlayNotifications.matchesIncoming(ctx, invite.optString("inviteId"), invite.optString("meetingId"))) return;
            PlayNotifications.cancelIncomingCallAlert(ctx, invite.optString("inviteId"), invite.optString("meetingId"));
            JSONObject action = new JSONObject().put("type", "answer_call").put("invite", invite);
            MobilePushPlugin.dispatchActionFromIntent(action.toString());
        } catch (JSONException ignored) { /* Ignore malformed intents. */ }
    }

    static void addStatus(Context ctx, JSObject result) {
        result.put("distribution", "play");
        result.put("serviceRunning", PlayPushRegistration.isRegistered(ctx));
    }

    static void configure(Context ctx, String url, String token, String user, long seq,
            String instance, String workspace, boolean enabled, Runnable done) {
        PlayPushRegistration.configure(ctx, url, token, user, seq, instance, workspace, enabled, done);
    }

    static void clear(Context ctx) { PlayPushRegistration.clear(ctx); }

    static void cancelIncomingCallAlert(Context ctx, String invite, String meeting) {
        PlayNotifications.cancelIncomingCallAlert(ctx, invite, meeting);
    }

    static void postMessageNotification(Context ctx, String title, String body, String route, String channel) {
        PlayNotifications.postMessageNotification(ctx, title, body, route, channel);
    }

    static void openBatterySettings(Context ctx) {
        ctx.startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }
}
