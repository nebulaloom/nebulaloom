package com.nebulaloom.mobile;

import android.content.Context;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONArray;
import org.json.JSONObject;

/** A data-only FCM message is a wake hint, never an authoritative call or notification. */
public final class PlayPushReceiver extends FirebaseMessagingService {
    @Override public void onNewToken(String token) { PlayPushRegistration.refresh(this, token); }

    @Override public void onMessageReceived(RemoteMessage message) {
        if (!BgSyncStore.isEnabled(this) || !BgSyncStore.hasValidCredentials(this)) return;
        if (!"nebulaloom_wake".equals(message.getData().get("kind"))) return;
        String instance = BgSyncStore.getInstanceId(this);
        if (instance.isEmpty() || !instance.equals(message.getData().get("instanceId"))) return;
        try {
            long seq = Long.parseLong(String.valueOf(message.getData().get("eventSeq")));
            String expectedTopic = message.getData().get("topic");
            if (seq <= 0 || expectedTopic == null || expectedTopic.isEmpty()) return;
            String auth = BgSyncStore.getToken(this), base = BgSyncStore.getServerUrl(this);
            String workspace = PlayPushRegistration.workspaceId(this);
            JSONObject result = fetch(base, auth, seq - 1, instance, workspace);
            if (result == null || !result.optBoolean("ok") || result.optBoolean("gap")) return;
            if (!instance.equals(result.optString("instanceId")) || !auth.equals(BgSyncStore.getToken(this))
                    || !workspace.equals(PlayPushRegistration.workspaceId(this))
                    || !instance.equals(BgSyncStore.getInstanceId(this))
                    || !base.equals(BgSyncStore.getServerUrl(this)) || !BgSyncStore.isEnabled(this)) return;
            JSONArray events = result.optJSONArray("events");
            if (events == null) return;
            JSONObject payload = null;
            for (int i = 0; i < events.length(); i++) {
                JSONObject e = events.optJSONObject(i);
                if (e != null && e.optLong("eventSeq") == seq && expectedTopic.equals(e.optString("topic"))) {
                    payload = e.optJSONObject("payload");
                    break;
                }
            }
            if (payload == null || !firstDelivery(this, instance, seq)) return;
            String invite = payload.optString("inviteId", ""), meeting = payload.optString("meetingId", payload.optString("id", ""));
            if (isTermination(expectedTopic)) {
                PlayNotifications.cancelIncomingCallAlert(this, invite, meeting);
                return;
            }
            if (BgSyncStore.isAppInForeground()) return; // live websocket already drives the active UI
            if ("rtc.call.incoming".equals(expectedTopic)) {
                if (!BgSyncStore.getUserId(this).equals(payload.optString("calleeId")) || invite.isEmpty() || meeting.isEmpty()) return;
                if (!hasLaterTermination(events, seq, invite, meeting) && !result.optBoolean("hasMore"))
                    PlayNotifications.showIncomingCallNotification(this, payload);
            } else if ("im.message.created".equals(expectedTopic)
                    && !BgSyncStore.getUserId(this).equals(payload.optString("senderId"))) {
                PlayNotifications.postMessageNotification(this, "NebulaLoom", "New workspace message", "/im", payload.optString("channelId"));
            } else if ("oa.approval".equals(expectedTopic)) {
                PlayNotifications.postMessageNotification(this, "NebulaLoom", "An approval was updated", "/oa", "");
            }
        } catch (Exception ignored) { /* Never display unauthenticated or stale payload data. */ }
    }

    private static synchronized boolean firstDelivery(Context ctx, String instance, long seq) {
        // Bounded ring of durable event identities; a late cancel never suppresses unrelated messages.
        android.content.SharedPreferences p = ctx.getSharedPreferences("play_push_delivery", 0);
        String key = "seen_" + (seq % 128);
        String value = instance + ':' + seq;
        if (value.equals(p.getString(key, ""))) return false;
        p.edit().putString(key, value).apply();
        return true;
    }

    private static boolean isTermination(String topic) {
        switch (topic) {
            case "rtc.call.cancelled": case "rtc.call.missed": case "rtc.call.answered":
            case "rtc.call.declined": case "rtc.tytalk.ended": case "rtc.p2p.ended": return true;
            default: return false;
        }
    }

    private static boolean hasLaterTermination(JSONArray events, long seq, String invite, String meeting) {
        for (int i = 0; i < events.length(); i++) {
            JSONObject e = events.optJSONObject(i);
            if (e == null || e.optLong("eventSeq") <= seq || !isTermination(e.optString("topic"))) continue;
            JSONObject p = e.optJSONObject("payload");
            if (p != null && (invite.equals(p.optString("inviteId")) || meeting.equals(p.optString("meetingId", p.optString("id"))))) return true;
        }
        return false;
    }

    private static JSONObject fetch(String base, String auth, long after, String instance, String workspace) throws Exception {
        URL url = new URL(base + "/api/events/since?limit=150&afterEventSeq=" + after
            + (after == 0 ? "&wakeSeq=1" : "") + "&instanceId=" + URLEncoder.encode(instance, "UTF-8"));
        if (!"https".equals(url.getProtocol())) return null;
        HttpsURLConnection c = (HttpsURLConnection) url.openConnection();
        try {
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(2200);
            c.setReadTimeout(2200);
            c.setRequestProperty("Authorization", "Bearer " + auth);
            if (!workspace.isEmpty()) c.setRequestProperty("X-NebulaLoom-Workspace", workspace);
            c.setRequestProperty("Accept", "application/json");
            if (c.getResponseCode() != 200) return null;
            try (BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
                StringBuilder body = new StringBuilder();
                char[] buf = new char[8192];
                int n;
                while ((n = r.read(buf)) != -1) {
                    if (body.length() + n > 1_500_000) return null;
                    body.append(buf, 0, n);
                }
                return new JSONObject(body.toString());
            }
        } finally { c.disconnect(); }
    }
}
