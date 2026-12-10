package com.nebulaloom.mobile;

import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONObject;

import java.lang.ref.WeakReference;

/**
 * Full-screen native incoming call UI shown over the lock screen when a call arrives
 * while NebulaLoom is backgrounded, screen-off, or swiped from recents.
 */
public class IncomingCallActivity extends AppCompatActivity {
    public static final String EXTRA_INVITE_JSON = "nebulaloom_invite_json";

    private static volatile WeakReference<IncomingCallActivity> activeRef = new WeakReference<>(null);
    private static volatile String activeInviteId = null;
    private static volatile String activeMeetingId = null;

    private String inviteJson = "{}";
    private String inviteId = "";
    private String meetingId = "";
    private String inviterName = "同事";
    private String roomName = "音视频通话";
    private String mediaType = "video";

    public static void dismissIfMatching(String inviteId, String meetingId) {
        IncomingCallActivity act = activeRef.get();
        if (act == null) return;
        boolean match =
            (inviteId == null && meetingId == null)
                || (inviteId != null && !inviteId.isEmpty() && inviteId.equals(activeInviteId))
                || (meetingId != null && !meetingId.isEmpty() && meetingId.equals(activeMeetingId));
        if (match) {
            act.runOnUiThread(() -> {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                        act.finishAndRemoveTask();
                    } else {
                        act.finish();
                    }
                } catch (Exception ignored) {}
            });
        }
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value,
            getResources().getDisplayMetrics()
        ));
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else {
            //noinspection deprecation
            getWindow().addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                    | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                    | WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD
            );
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            getWindow().setStatusBarColor(Color.parseColor("#020617"));
            getWindow().setNavigationBarColor(Color.parseColor("#020617"));
        }

        parseInviteIntent(getIntent());
        activeRef = new WeakReference<>(this);
        activeInviteId = inviteId;
        activeMeetingId = meetingId;

        setContentView(buildCallScreenLayout());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        parseInviteIntent(intent);
        activeInviteId = inviteId;
        activeMeetingId = meetingId;
        setContentView(buildCallScreenLayout());
    }

    private void parseInviteIntent(Intent intent) {
        if (intent == null) return;
        String raw = intent.getStringExtra(EXTRA_INVITE_JSON);
        if (raw == null || raw.isEmpty()) return;
        inviteJson = raw;
        try {
            JSONObject obj = new JSONObject(raw);
            inviteId = obj.optString("inviteId", "");
            meetingId = obj.optString("meetingId", "");
            inviterName = obj.optString("inviterName", "同事");
            roomName = obj.optString("roomName", "音视频通话");
            mediaType = obj.optString("callType", obj.optString("mediaType", "video"));
        } catch (Exception ignored) {}
    }

    private LinearLayout buildCallScreenLayout() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setPadding(dp(28), dp(72), dp(28), dp(56));
        GradientDrawable bg = new GradientDrawable(
            GradientDrawable.Orientation.TOP_BOTTOM,
            new int[] { Color.parseColor("#0f172a"), Color.parseColor("#020617") }
        );
        root.setBackground(bg);

        // Top badge
        TextView badge = new TextView(this);
        badge.setText("audio".equalsIgnoreCase(mediaType) ? "NebulaLoom 语音通话来电" : "NebulaLoom 视频通话来电");
        badge.setTextColor(Color.parseColor("#a5b4fc"));
        badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        badge.setPadding(dp(16), dp(7), dp(16), dp(7));
        GradientDrawable badgeBg = new GradientDrawable();
        badgeBg.setColor(Color.parseColor("#1e1b4b"));
        badgeBg.setCornerRadius(dp(999));
        badgeBg.setStroke(dp(1), Color.parseColor("#4338ca"));
        badge.setBackground(badgeBg);
        root.addView(badge);

        // Center caller info
        LinearLayout center = new LinearLayout(this);
        center.setOrientation(LinearLayout.VERTICAL);
        center.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams centerLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            0,
            1f
        );
        root.addView(center, centerLp);

        String initials = inviterName != null && !inviterName.trim().isEmpty()
            ? inviterName.trim().substring(0, Math.min(2, inviterName.trim().length())).toUpperCase()
            : "OL";
        TextView avatar = new TextView(this);
        avatar.setText(initials);
        avatar.setTextColor(Color.WHITE);
        avatar.setTextSize(TypedValue.COMPLEX_UNIT_SP, 34);
        avatar.setTypeface(Typeface.DEFAULT_BOLD);
        avatar.setGravity(Gravity.CENTER);
        GradientDrawable avatarBg = new GradientDrawable(
            GradientDrawable.Orientation.TL_BR,
            new int[] { Color.parseColor("#6366f1"), Color.parseColor("#7c3aed") }
        );
        avatarBg.setShape(GradientDrawable.OVAL);
        avatar.setBackground(avatarBg);
        LinearLayout.LayoutParams avatarLp = new LinearLayout.LayoutParams(dp(112), dp(112));
        avatarLp.bottomMargin = dp(24);
        center.addView(avatar, avatarLp);

        TextView nameView = new TextView(this);
        nameView.setText(inviterName);
        nameView.setTextColor(Color.WHITE);
        nameView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 28);
        nameView.setTypeface(Typeface.DEFAULT_BOLD);
        nameView.setGravity(Gravity.CENTER);
        center.addView(nameView);

        TextView subtitle = new TextView(this);
        subtitle.setText(roomName);
        subtitle.setTextColor(Color.parseColor("#94a3b8"));
        subtitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        subtitle.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        subLp.topMargin = dp(10);
        center.addView(subtitle, subLp);

        // Bottom actions row: Decline & Answer
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams rowLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        root.addView(row, rowLp);

        row.addView(buildActionCircle("挂断", "#e11d48", () -> {
            Intent decline = new Intent(this, CallActionReceiver.class);
            decline.setAction(CallActionReceiver.ACTION_DECLINE_CALL);
            decline.putExtra(EXTRA_INVITE_JSON, inviteJson);
            sendBroadcast(decline);
            finishClean();
        }));

        LinearLayout spacer = new LinearLayout(this);
        row.addView(spacer, new LinearLayout.LayoutParams(dp(72), dp(1)));

        row.addView(buildActionCircle("接听", "#10b981", () -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
                if (km != null && km.isKeyguardLocked()) {
                    try {
                        km.requestDismissKeyguard(this, null);
                    } catch (Exception ignored) {}
                }
            }
            Intent answer = new Intent(this, CallActionReceiver.class);
            answer.setAction(CallActionReceiver.ACTION_ANSWER_CALL);
            answer.putExtra(EXTRA_INVITE_JSON, inviteJson);
            sendBroadcast(answer);
            finishClean();
        }));

        return root;
    }

    private LinearLayout buildActionCircle(String label, String colorHex, Runnable onClick) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_HORIZONTAL);

        TextView btn = new TextView(this);
        btn.setText(label);
        btn.setTextColor(Color.WHITE);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        btn.setTypeface(Typeface.DEFAULT_BOLD);
        btn.setGravity(Gravity.CENTER);
        GradientDrawable circle = new GradientDrawable();
        circle.setShape(GradientDrawable.OVAL);
        circle.setColor(Color.parseColor(colorHex));
        btn.setBackground(circle);
        btn.setOnClickListener(v -> onClick.run());

        LinearLayout.LayoutParams btnLp = new LinearLayout.LayoutParams(dp(76), dp(76));
        box.addView(btn, btnLp);
        return box;
    }

    private void finishClean() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
                finishAndRemoveTask();
            } else {
                finish();
            }
        } catch (Exception ignored) {}
    }

    @Override
    protected void onDestroy() {
        if (activeRef.get() == this) {
            activeRef = new WeakReference<>(null);
        }
        super.onDestroy();
    }
}
