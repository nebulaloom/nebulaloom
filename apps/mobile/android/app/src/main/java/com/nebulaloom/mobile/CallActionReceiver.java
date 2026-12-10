package com.nebulaloom.mobile;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Handles native notification & lock-screen call action taps (Answer / Decline / Open Route).
 * Declining works directly from native Java in the background without even unlocking the phone!
 */
public class CallActionReceiver extends BroadcastReceiver {
    public static final String ACTION_ANSWER_CALL = "com.nebulaloom.mobile.ACTION_ANSWER_CALL";
    public static final String ACTION_DECLINE_CALL = "com.nebulaloom.mobile.ACTION_DECLINE_CALL";
    public static final String ACTION_OPEN_ROUTE = "com.nebulaloom.mobile.ACTION_OPEN_ROUTE";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        String action = intent.getAction();
        String inviteJson = intent.getStringExtra(IncomingCallActivity.EXTRA_INVITE_JSON);

        if (ACTION_DECLINE_CALL.equals(action)) {
            IncomingCallRinger.stop();
            cancelCallNotification(context);
            IncomingCallActivity.dismissIfMatching(null, null);

            String inviteId = "";
            String meetingId = "";
            try {
                if (inviteJson != null) {
                    JSONObject obj = new JSONObject(inviteJson);
                    inviteId = obj.optString("inviteId", "");
                    meetingId = obj.optString("meetingId", "");
                }
            } catch (Exception ignored) {}

            if (!inviteId.isEmpty() && BgSyncStore.hasValidCredentials(context)) {
                final String finalInviteId = inviteId;
                final String finalMeetingId = meetingId;
                final String serverUrl = BgSyncStore.getServerUrl(context);
                final String token = BgSyncStore.getToken(context);
                final PendingResult pending = goAsync();
                new Thread(() -> {
                    try {
                        URL url = new URL(serverUrl + "/api/plugins/official.rtc-tytalk/actions/respond_call");
                        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                        conn.setRequestMethod("POST");
                        conn.setConnectTimeout(8_000);
                        conn.setReadTimeout(8_000);
                        conn.setDoOutput(true);
                        conn.setRequestProperty("Content-Type", "application/json");
                        conn.setRequestProperty("Authorization", "Bearer " + token);
                        JSONObject payload = new JSONObject();
                        payload.put("inviteId", finalInviteId);
                        if (!finalMeetingId.isEmpty()) {
                            payload.put("meetingId", finalMeetingId);
                        }
                        payload.put("decision", "decline");
                        byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
                        try (OutputStream os = conn.getOutputStream()) {
                            os.write(bytes);
                        }
                        conn.getResponseCode();
                        conn.disconnect();
                    } catch (Exception ignored) {
                        // Best-effort background decline
                    } finally {
                        pending.finish();
                    }
                }, "NebulaLoomDeclineCall").start();
            }
            return;
        }

        if (ACTION_ANSWER_CALL.equals(action)) {
            IncomingCallRinger.stop();
            cancelCallNotification(context);
            IncomingCallActivity.dismissIfMatching(null, null);

            try {
                JSONObject wrapper = new JSONObject();
                wrapper.put("type", "answer_call");
                wrapper.put("invite", inviteJson != null ? new JSONObject(inviteJson) : new JSONObject());
                String actionJson = wrapper.toString();
                BgSyncStore.setPendingActionJson(actionJson);

                Intent launch = new Intent(context, MainActivity.class);
                launch.addFlags(
                    Intent.FLAG_ACTIVITY_NEW_TASK
                        | Intent.FLAG_ACTIVITY_SINGLE_TOP
                        | Intent.FLAG_ACTIVITY_CLEAR_TOP
                );
                launch.putExtra(BgSyncStore.EXTRA_NEBULALOOM_ACTION_JSON, actionJson);
                context.startActivity(launch);
            } catch (Exception ignored) {}
            return;
        }

        if (ACTION_OPEN_ROUTE.equals(action)) {
            String actionJson = intent.getStringExtra(BgSyncStore.EXTRA_NEBULALOOM_ACTION_JSON);
            if (actionJson != null && !actionJson.isEmpty()) {
                BgSyncStore.setPendingActionJson(actionJson);
            }
            Intent launch = new Intent(context, MainActivity.class);
            launch.addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK
                    | Intent.FLAG_ACTIVITY_SINGLE_TOP
                    | Intent.FLAG_ACTIVITY_CLEAR_TOP
            );
            if (actionJson != null) {
                launch.putExtra(BgSyncStore.EXTRA_NEBULALOOM_ACTION_JSON, actionJson);
            }
            context.startActivity(launch);
        }
    }

    private void cancelCallNotification(Context context) {
        try {
            NotificationManager nm =
                (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(RealtimeKeepAliveService.CALL_NOTIFICATION_ID);
            }
        } catch (Exception ignored) {}
    }
}
