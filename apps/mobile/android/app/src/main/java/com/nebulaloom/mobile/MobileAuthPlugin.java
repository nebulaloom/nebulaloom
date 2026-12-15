package com.nebulaloom.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.lang.ref.WeakReference;

/**
 * Native Capacitor bridge for NebulaLoom Android external browser OAuth launch
 * and `nebulaloom://oauth/callback` deep-link delivery (cold-start + warm-start + peek/ack safe).
 */
@CapacitorPlugin(name = "NebulaLoomAuth")
public class MobileAuthPlugin extends Plugin {
    private static final Object LOCK = new Object();
    private static final String PREFS_NAME = "nebulaloom_oauth_cb_v1";
    private static final String KEY_PENDING_URL = "pending_url";
    private static final String KEY_PENDING_TS = "pending_ts";
    private static final long PENDING_TTL_MS = 5 * 60 * 1000L;

    private static volatile WeakReference<MobileAuthPlugin> instanceRef = new WeakReference<>(null);
    private static String pendingCallbackUrl = null;
    private static long pendingCallbackTs = 0L;

    @Override
    public void load() {
        super.load();
        instanceRef = new WeakReference<>(this);
    }

    private static void savePersistedPending(Context ctx, String url, long ts) {
        if (ctx == null) return;
        try {
            SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            SharedPreferences.Editor ed = prefs.edit();
            if (url == null) {
                ed.remove(KEY_PENDING_URL).remove(KEY_PENDING_TS);
            } else {
                ed.putString(KEY_PENDING_URL, url).putLong(KEY_PENDING_TS, ts);
            }
            ed.apply();
        } catch (Exception ignored) {
        }
    }

    private static String loadValidPending(Context ctx) {
        long now = System.currentTimeMillis();
        synchronized (LOCK) {
            if (pendingCallbackUrl != null) {
                if (now - pendingCallbackTs <= PENDING_TTL_MS) {
                    return pendingCallbackUrl;
                }
                pendingCallbackUrl = null;
                pendingCallbackTs = 0L;
                savePersistedPending(ctx, null, 0L);
            }
            if (ctx != null) {
                try {
                    SharedPreferences prefs = ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                    String stored = prefs.getString(KEY_PENDING_URL, null);
                    long ts = prefs.getLong(KEY_PENDING_TS, 0L);
                    if (stored != null && !stored.isEmpty() && now - ts <= PENDING_TTL_MS) {
                        pendingCallbackUrl = stored;
                        pendingCallbackTs = ts;
                        return stored;
                    }
                    if (stored != null) {
                        savePersistedPending(ctx, null, 0L);
                    }
                } catch (Exception ignored) {
                }
            }
            return null;
        }
    }

    public static void dispatchCallbackUrl(Context ctx, String url) {
        if (url == null || url.trim().isEmpty()) return;
        String clean = url.trim();
        long now = System.currentTimeMillis();
        synchronized (LOCK) {
            pendingCallbackUrl = clean;
            pendingCallbackTs = now;
            savePersistedPending(ctx, clean, now);
        }
        MobileAuthPlugin plugin = instanceRef.get();
        if (plugin != null) {
            JSObject payload = new JSObject();
            payload.put("url", clean);
            plugin.notifyListeners("oauthCallback", payload, true);
        }
    }

    @PluginMethod
    public void openExternalBrowser(PluginCall call) {
        String rawUrl = call.getString("url");
        if (rawUrl == null || (!rawUrl.startsWith("https://") && !rawUrl.startsWith("http://"))) {
            call.reject("Invalid external OAuth URL");
            return;
        }
        try {
            Intent browserIntent = new Intent(Intent.ACTION_VIEW, Uri.parse(rawUrl));
            browserIntent.addCategory(Intent.CATEGORY_BROWSABLE);
            browserIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(browserIntent);
            JSObject res = new JSObject();
            res.put("opened", true);
            call.resolve(res);
        } catch (Exception err) {
            call.reject("Failed to open system browser: " + err.getMessage(), err);
        }
    }

    @PluginMethod
    public void peekPendingCallbackUrl(PluginCall call) {
        String url = loadValidPending(getContext());
        JSObject res = new JSObject();
        res.put("url", url);
        call.resolve(res);
    }

    @PluginMethod
    public void ackPendingCallbackUrl(PluginCall call) {
        String target = call.getString("url");
        if (target == null || target.trim().isEmpty()) {
            JSObject res = new JSObject();
            res.put("ok", false);
            call.resolve(res);
            return;
        }
        String cleanTarget = target.trim();
        boolean cleared = false;
        synchronized (LOCK) {
            if (cleanTarget.equals(pendingCallbackUrl)) {
                pendingCallbackUrl = null;
                pendingCallbackTs = 0L;
                savePersistedPending(getContext(), null, 0L);
                cleared = true;
            }
        }
        JSObject res = new JSObject();
        res.put("ok", cleared);
        call.resolve(res);
    }
}
