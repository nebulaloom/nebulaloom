package com.nebulaloom.mobile;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;
import com.getcapacitor.JSObject;

/** The standalone APK retains local HTTP servers, native polling and verified APK updates. */
final class AndroidDistribution {
    static final int CALL_NOTIFICATION_ID = RealtimeKeepAliveService.CALL_NOTIFICATION_ID;

    static void registerPlugins(MainActivity activity) { activity.registerPlugin(AppUpdaterPlugin.class); }
    static void notifyStateChanged() { RealtimeKeepAliveService.notifyStateChanged(); }
    static void handleAnswer(Context ctx, Intent intent) { /* Routed through CallActionReceiver. */ }

    static void addStatus(Context ctx, JSObject result) {
        result.put("distribution", "direct");
        result.put("deviceId", BgSyncStore.getOrCreateDeviceId(ctx));
        result.put("serviceRunning", RealtimeKeepAliveService.isRunning());
    }

    static void configure(Context ctx, String url, String token, String user, long seq,
            String instance, String workspace, boolean enabled, Runnable done) {
        BgSyncStore.saveConfig(ctx, url, token, user, seq, instance, enabled);
        if (enabled && BgSyncStore.hasValidCredentials(ctx)) RealtimeKeepAliveService.startIfEnabled(ctx);
        else RealtimeKeepAliveService.stopService(ctx);
        done.run();
    }

    static void clear(Context ctx) {
        BgSyncStore.clearSession(ctx);
        RealtimeKeepAliveService.stopService(ctx);
        cancelIncomingCallAlert(ctx, null, null);
    }

    static void cancelIncomingCallAlert(Context ctx, String invite, String meeting) {
        RealtimeKeepAliveService.cancelIncomingCallAlert(ctx, invite, meeting);
    }

    static void postMessageNotification(Context ctx, String title, String body, String route, String channel) {
        RealtimeKeepAliveService.postMessageNotification(ctx, title, body, route, channel);
    }

    static void openBatterySettings(Context ctx) {
        ctx.startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
            .setData(Uri.parse("package:" + ctx.getPackageName())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    }
}
