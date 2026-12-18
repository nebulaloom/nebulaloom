package com.nebulaloom.mobile;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

/** Registers a Play installation only against its current authenticated workspace. */
final class PlayPushRegistration {
    private static final ExecutorService operations = Executors.newSingleThreadExecutor();
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static volatile String registeredToken = "";
    private static volatile int generation;

    private PlayPushRegistration() {}

    static boolean isRegistered(Context ctx) {
        return BgSyncStore.isEnabled(ctx) && !registeredToken.isEmpty();
    }

    static synchronized void configure(Context ctx, String url, String auth, String user, long seq,
            String instance, String workspace, boolean enabled, Runnable done) {
        Context app = ctx.getApplicationContext();
        String oldUrl = BgSyncStore.getServerUrl(app);
        String oldAuth = BgSyncStore.getToken(app);
        boolean same = url.replaceAll("/+$", "").equals(oldUrl) && auth.equals(oldAuth)
            && user.equals(BgSyncStore.getUserId(app)) && instance.equals(BgSyncStore.getInstanceId(app))
            && workspace.equals(workspaceId(app));
        if (!same || !enabled) {
            deactivate(app);
            BgSyncStore.clearSession(app);
        }
        app.getSharedPreferences("play_push", 0).edit().putString("workspace", workspace).apply();
        BgSyncStore.saveConfig(app, url, auth, user, seq, instance, enabled);
        if (!same || !enabled) ++generation;
        final int current = generation;
        try {
            if (!enabled || !url.startsWith("https://") || auth.isEmpty() || user.isEmpty() || instance.isEmpty()
                    || FirebaseApp.getApps(app).isEmpty()) {
                main.post(done);
                return;
            }
            FirebaseMessaging.getInstance().getToken().addOnCompleteListener(result -> {
                if (current != generation || !result.isSuccessful()) { main.post(done); return; }
                queueRegistration(app, result.getResult(), current, done);
            });
        } catch (RuntimeException failure) { main.post(done); }
    }

    static synchronized void clear(Context ctx) {
        ++generation;
        deactivate(ctx);
        BgSyncStore.clearSession(ctx);
    }

    private static void deactivate(Context ctx) {
        String url = BgSyncStore.getServerUrl(ctx);
        String auth = BgSyncStore.getToken(ctx);
        String token = registeredToken.isEmpty() ? savedFcmToken(ctx) : registeredToken;
        String workspace = workspaceId(ctx);
        registeredToken = "";
        ctx.getSharedPreferences("play_push", 0).edit().remove("registered_fcm").remove("workspace").apply();
        PlayNotifications.cancelIncomingCallAlert(ctx, null, null);
        if (!token.isEmpty()) operations.execute(() -> unregister(url, auth, workspace, token));
    }

    static void refresh(Context ctx, String token) {
        if (BgSyncStore.isEnabled(ctx)) queueRegistration(ctx.getApplicationContext(), token, generation, () -> {});
    }

    static String workspaceId(Context ctx) {
        return ctx.getSharedPreferences("play_push", 0).getString("workspace", "");
    }

    private static String savedFcmToken(Context ctx) {
        return ctx.getSharedPreferences("play_push", 0).getString("registered_fcm", "");
    }

    private static void queueRegistration(Context app, String token, int current, Runnable done) {
        operations.execute(() -> {
            try {
                String url, auth, workspace, previous;
                synchronized (PlayPushRegistration.class) {
                    if (current != generation || !BgSyncStore.isEnabled(app) || token == null || token.isEmpty()
                            || token.equals(registeredToken) || BgSyncStore.getInstanceId(app).isEmpty()) return;
                    url = BgSyncStore.getServerUrl(app);
                    auth = BgSyncStore.getToken(app);
                    workspace = workspaceId(app);
                    previous = savedFcmToken(app);
                }
                if (!previous.isEmpty() && !previous.equals(token)) unregister(url, auth, workspace, previous);
                JSONObject data = new JSONObject().put("platform", "android").put("provider", "fcm_play")
                    .put("pushToken", token).put("appVersion", BuildConfig.VERSION_NAME);
                if (post(url, auth, workspace, "register", data)) {
                    synchronized (PlayPushRegistration.class) {
                        if (current == generation && BgSyncStore.isEnabled(app)) {
                            registeredToken = token;
                            app.getSharedPreferences("play_push", 0).edit().putString("registered_fcm", token).apply();
                            return;
                        }
                    }
                    // Serialized cleanup must precede any queued registration for the next session.
                    unregister(url, auth, workspace, token);
                }
            } catch (Exception ignored) { /* Keep status unregistered; retry on the next session sync. */ }
            finally { main.post(done); }
        });
    }

    private static void unregister(String url, String auth, String workspace, String token) {
        try { post(url, auth, workspace, "unregister", new JSONObject().put("pushToken", token)); }
        catch (Exception ignored) { /* Receiver still verifies the current session before showing anything. */ }
    }

    private static boolean post(String url, String auth, String workspace, String action, JSONObject json) throws Exception {
        URL endpoint = new URL(url + "/api/push/devices/" + action);
        if (!"https".equals(endpoint.getProtocol()) || auth.isEmpty()) return false;
        HttpsURLConnection c = (HttpsURLConnection) endpoint.openConnection();
        try {
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(3000);
            c.setReadTimeout(3000);
            c.setRequestMethod("POST");
            c.setRequestProperty("Authorization", "Bearer " + auth);
            if (!workspace.isEmpty()) c.setRequestProperty("X-NebulaLoom-Workspace", workspace);
            c.setRequestProperty("Content-Type", "application/json");
            c.setDoOutput(true);
            byte[] payload = json.toString().getBytes(StandardCharsets.UTF_8);
            c.setFixedLengthStreamingMode(payload.length);
            try (OutputStream out = c.getOutputStream()) { out.write(payload); }
            int status = c.getResponseCode();
            return status >= 200 && status < 300;
        } finally { c.disconnect(); }
    }
}
