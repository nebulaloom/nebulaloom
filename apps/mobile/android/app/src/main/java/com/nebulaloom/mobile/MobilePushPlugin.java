package com.nebulaloom.mobile;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.lang.ref.WeakReference;

/**
 * Native Capacitor bridge for NebulaLoom Android background keep-alive, notification permissions,
 * Doze battery-optimization exemption, Android 14+ full-screen incoming call settings, and action routing.
 */
@CapacitorPlugin(
    name = "NebulaLoomPush",
    permissions = {
        @Permission(
            alias = "notifications",
            strings = { Manifest.permission.POST_NOTIFICATIONS }
        )
    }
)
public class MobilePushPlugin extends Plugin {
    private static volatile WeakReference<MobilePushPlugin> instanceRef = new WeakReference<>(null);

    @Override
    public void load() {
        super.load();
        instanceRef = new WeakReference<>(this);
    }

    public static void dispatchActionFromIntent(String actionJson) {
        if (actionJson == null || actionJson.isEmpty()) return;
        BgSyncStore.setPendingActionJson(actionJson);
        MobilePushPlugin plugin = instanceRef.get();
        if (plugin != null) {
            try {
                JSObject obj = new JSObject(actionJson);
                plugin.notifyListeners("nativePushAction", obj, true);
            } catch (Exception ignored) {}
        }
    }

    private boolean isNotificationPermissionGranted() {
        if (Build.VERSION.SDK_INT >= 33) {
            return ContextCompat.checkSelfPermission(
                getContext(),
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private boolean isIgnoringBatteryOptimizations() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                return pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
            }
        }
        return true;
    }

    private boolean canUseFullScreenIntent() {
        if (Build.VERSION.SDK_INT >= 34) {
            NotificationManager nm =
                (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                return nm.canUseFullScreenIntent();
            }
        }
        return true;
    }

    private JSObject buildStatusObject() {
        Context ctx = getContext();
        JSObject ret = new JSObject();
        ret.put("supported", true);
        ret.put("platform", "android");
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        ret.put("deviceId", BgSyncStore.getOrCreateDeviceId(ctx));
        ret.put("deviceName", Build.MANUFACTURER + " " + Build.MODEL);
        ret.put("keepAliveEnabled", BgSyncStore.isEnabled(ctx));
        ret.put("serviceRunning", RealtimeKeepAliveService.isRunning());
        ret.put("notificationsGranted", isNotificationPermissionGranted());
        ret.put("ignoringBatteryOptimizations", isIgnoringBatteryOptimizations());
        ret.put("fullScreenIntentAllowed", canUseFullScreenIntent());
        ret.put("lastEventSeq", BgSyncStore.getLastEventSeq(ctx));
        return ret;
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void configureBackgroundSync(PluginCall call) {
        try {
            Context ctx = getContext();
            String serverUrl = call.getString("serverUrl", "");
            String token = call.getString("token", "");
            String userId = call.getString("userId", "");
            String instanceId = call.getString("instanceId", "");
            long lastEventSeq = call.getData().optLong("lastEventSeq", 0L);
            boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));

            BgSyncStore.saveConfig(ctx, serverUrl, token, userId, lastEventSeq, instanceId, enabled);

            if (enabled && BgSyncStore.hasValidCredentials(ctx)) {
                RealtimeKeepAliveService.startIfEnabled(ctx);
            } else {
                RealtimeKeepAliveService.stopService(ctx);
            }
            call.resolve(buildStatusObject());
        } catch (Throwable t) {
            JSObject fallback = new JSObject();
            fallback.put("supported", true);
            fallback.put("platform", "android");
            fallback.put("keepAliveEnabled", false);
            fallback.put("serviceRunning", false);
            fallback.put("error", String.valueOf(t.getMessage()));
            call.resolve(fallback);
        }
    }

    @PluginMethod
    public void updateCursor(PluginCall call) {
        long lastEventSeq = call.getData().optLong("lastEventSeq", -1L);
        String instanceId = call.getString("instanceId", "");
        BgSyncStore.updateCursor(getContext(), lastEventSeq, instanceId);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void stopBackgroundSync(PluginCall call) {
        BgSyncStore.clearSession(getContext());
        RealtimeKeepAliveService.stopService(getContext());
        RealtimeKeepAliveService.cancelIncomingCallAlert(getContext(), null, null);
        call.resolve(buildStatusObject());
    }

    @PluginMethod
    public void dismissIncomingCall(PluginCall call) {
        String inviteId = call.getString("inviteId", null);
        String meetingId = call.getString("meetingId", null);
        RealtimeKeepAliveService.cancelIncomingCallAlert(getContext(), inviteId, meetingId);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestNotificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33 || isNotificationPermissionGranted()) {
            JSObject ret = buildStatusObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("notifications", call, "handleNotificationPermissionResult");
    }

    @PermissionCallback
    private void handleNotificationPermissionResult(PluginCall call) {
        boolean granted =
            getPermissionState("notifications") == PermissionState.GRANTED
                || isNotificationPermissionGranted();
        JSObject ret = buildStatusObject();
        ret.put("granted", granted);
        call.resolve(ret);
    }

    @PluginMethod
    public void requestBatteryOptimizationExemption(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || isIgnoringBatteryOptimizations()) {
            JSObject ret = buildStatusObject();
            ret.put("opened", false);
            call.resolve(ret);
            return;
        }
        try {
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject ret = buildStatusObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (Exception e) {
            try {
                Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(fallback);
                JSObject ret = buildStatusObject();
                ret.put("opened", true);
                call.resolve(ret);
            } catch (Exception ex) {
                call.reject("无法打开电池优化设置: " + ex.getMessage(), ex);
            }
        }
    }

    @PluginMethod
    public void openFullScreenIntentSettings(PluginCall call) {
        try {
            Intent intent;
            if (Build.VERSION.SDK_INT >= 34) {
                intent = new Intent("android.settings.MANAGE_APP_USE_FULL_SCREEN_INTENT");
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            } else {
                intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                intent.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject ret = buildStatusObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("无法打开全屏来电通知设置: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        try {
            Intent intent = new Intent();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent.setAction(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                intent.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
            } else {
                intent.setAction(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject ret = buildStatusObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("无法打开应用通知设置: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void showLocalNotification(PluginCall call) {
        String title = call.getString("title", "NebulaLoom 新消息");
        String body = call.getString("body", "");
        String route = call.getString("route", "/im");
        String channelId = call.getString("channelId", "");
        RealtimeKeepAliveService.postMessageNotification(getContext(), title, body, route, channelId);
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void consumePendingAction(PluginCall call) {
        String raw = BgSyncStore.consumePendingActionJson();
        JSObject ret = new JSObject();
        if (raw != null && !raw.isEmpty()) {
            try {
                ret.put("action", new JSObject(raw));
            } catch (Exception e) {
                ret.put("action", (Object) null);
            }
        } else {
            ret.put("action", (Object) null);
        }
        call.resolve(ret);
    }
}
