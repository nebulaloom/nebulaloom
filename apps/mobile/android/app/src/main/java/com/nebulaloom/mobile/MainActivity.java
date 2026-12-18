package com.nebulaloom.mobile;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        AndroidDistribution.registerPlugins(this);
        registerPlugin(ScreenSharePlugin.class);
        registerPlugin(AudioRoutePlugin.class);
        registerPlugin(MobilePushPlugin.class);
        registerPlugin(MobileAuthPlugin.class);
        super.onCreate(savedInstanceState);
        handleNebulaLoomActionIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleNebulaLoomActionIntent(intent);
    }

    @Override
    public void onResume() {
        super.onResume();
        BgSyncStore.setAppInForeground(true);
        AndroidDistribution.notifyStateChanged();
    }

    @Override
    public void onPause() {
        BgSyncStore.setAppInForeground(false);
        AndroidDistribution.notifyStateChanged();
        super.onPause();
    }

    private void handleNebulaLoomActionIntent(Intent intent) {
        if (intent == null) return;
        AndroidDistribution.handleAnswer(this, intent);
        String actionJson = intent.getStringExtra(BgSyncStore.EXTRA_NEBULALOOM_ACTION_JSON);
        if (actionJson != null && !actionJson.isEmpty()) {
            intent.removeExtra(BgSyncStore.EXTRA_NEBULALOOM_ACTION_JSON);
            MobilePushPlugin.dispatchActionFromIntent(actionJson);
        }
        if (Intent.ACTION_VIEW.equals(intent.getAction())) {
            Uri data = intent.getData();
            if (data != null
                && "nebulaloom".equalsIgnoreCase(data.getScheme())
                && "oauth".equalsIgnoreCase(data.getHost())
                && "/callback".equals(data.getPath())) {
                MobileAuthPlugin.dispatchCallbackUrl(this, data.toString());
                intent.setData(null);
            }
        }
    }
}
