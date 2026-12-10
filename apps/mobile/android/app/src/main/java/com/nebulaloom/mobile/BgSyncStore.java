package com.nebulaloom.mobile;

import android.content.Context;
import android.content.SharedPreferences;

import java.util.UUID;

/**
 * Thread-safe persistent store for NebulaLoom Android background sync credentials,
 * realtime event cursor, foreground activity state, and cold-launch notification actions.
 */
public final class BgSyncStore {
    private static final String PREFS = "nebulaloom_bg_sync_v1";
    private static final String KEY_ENABLED = "enabled";
    private static final String KEY_SERVER_URL = "server_url";
    private static final String KEY_TOKEN = "token";
    private static final String KEY_USER_ID = "user_id";
    private static final String KEY_INSTANCE_ID = "instance_id";
    private static final String KEY_LAST_SEQ = "last_event_seq";
    private static final String KEY_DEVICE_ID = "device_id";

    public static final String EXTRA_NEBULALOOM_ACTION_JSON = "nebulaloom_action_json";

    private static volatile boolean appInForeground = false;
    private static volatile String pendingActionJson = null;

    private BgSyncStore() {}

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static boolean isAppInForeground() {
        return appInForeground;
    }

    public static void setAppInForeground(boolean foreground) {
        appInForeground = foreground;
    }

    public static void setPendingActionJson(String json) {
        pendingActionJson = json;
    }

    public static String consumePendingActionJson() {
        String val = pendingActionJson;
        pendingActionJson = null;
        return val;
    }

    public static String getOrCreateDeviceId(Context ctx) {
        SharedPreferences sp = prefs(ctx);
        String id = sp.getString(KEY_DEVICE_ID, "");
        if (id == null || id.isEmpty()) {
            id = "and_" + UUID.randomUUID().toString().replace("-", "");
            sp.edit().putString(KEY_DEVICE_ID, id).apply();
        }
        return id;
    }

    public static void saveConfig(
        Context ctx,
        String serverUrl,
        String token,
        String userId,
        long lastEventSeq,
        String instanceId,
        boolean enabled
    ) {
        String cleanUrl = serverUrl == null ? "" : serverUrl.trim().replaceAll("/+$", "");
        SharedPreferences.Editor ed = prefs(ctx).edit();
        ed.putBoolean(KEY_ENABLED, enabled);
        ed.putString(KEY_SERVER_URL, cleanUrl);
        ed.putString(KEY_TOKEN, token == null ? "" : token.trim());
        ed.putString(KEY_USER_ID, userId == null ? "" : userId.trim());
        if (instanceId != null && !instanceId.trim().isEmpty()) {
            ed.putString(KEY_INSTANCE_ID, instanceId.trim());
        }
        if (lastEventSeq > 0) {
            ed.putLong(KEY_LAST_SEQ, lastEventSeq);
        }
        ed.apply();
    }

    public static void updateCursor(Context ctx, long lastEventSeq, String instanceId) {
        SharedPreferences sp = prefs(ctx);
        SharedPreferences.Editor ed = sp.edit();
        if (lastEventSeq >= 0) {
            ed.putLong(KEY_LAST_SEQ, lastEventSeq);
        }
        if (instanceId != null && !instanceId.trim().isEmpty()) {
            ed.putString(KEY_INSTANCE_ID, instanceId.trim());
        }
        ed.apply();
    }

    public static void clearSession(Context ctx) {
        prefs(ctx).edit()
            .putBoolean(KEY_ENABLED, false)
            .remove(KEY_TOKEN)
            .remove(KEY_USER_ID)
            .remove(KEY_LAST_SEQ)
            .remove(KEY_INSTANCE_ID)
            .apply();
    }

    public static boolean isEnabled(Context ctx) {
        return prefs(ctx).getBoolean(KEY_ENABLED, false);
    }

    public static String getServerUrl(Context ctx) {
        return prefs(ctx).getString(KEY_SERVER_URL, "");
    }

    public static String getToken(Context ctx) {
        return prefs(ctx).getString(KEY_TOKEN, "");
    }

    public static String getUserId(Context ctx) {
        return prefs(ctx).getString(KEY_USER_ID, "");
    }

    public static String getInstanceId(Context ctx) {
        return prefs(ctx).getString(KEY_INSTANCE_ID, "");
    }

    public static long getLastEventSeq(Context ctx) {
        return prefs(ctx).getLong(KEY_LAST_SEQ, 0L);
    }

    public static boolean hasValidCredentials(Context ctx) {
        String url = getServerUrl(ctx);
        String tok = getToken(ctx);
        return url != null && !url.isEmpty() && tok != null && !tok.isEmpty();
    }
}
