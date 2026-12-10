package com.nebulaloom.mobile;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothA2dp;
import android.bluetooth.BluetoothHeadset;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.AudioAttributes;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;
import java.util.List;

/**
 * Production Android Audio Routing plugin for NebulaLoom RTC calls & meetings (API 23 – API 35):
 * - Primary hot-plug detection via AudioManager.registerAudioDeviceCallback (OEM/Android 13+ reliable,
 *   no BLUETOOTH_CONNECT runtime permission popup required)
 * - Fallback system BroadcastReceiver registered with Context.RECEIVER_EXPORTED on Android 13+ (API 33+)
 *   so cross-process com.android.bluetooth (UID 1002) connection events are never silently dropped
 * - Dual-API routing: API 31+ setCommunicationDevice / clearCommunicationDevice (never force-locks
 *   SPEAKER while Bluetooth A2DP is already active and SCO is negotiating) + API 23–30 legacy SCO/speaker
 * - Staged delayed verification (350ms settle against ColorOS/MIUI async setNewModeOwner; 350/900/1800ms
 *   staggered retries when Bluetooth connects so HFP/SCO automatically takes over once available)
 */
@CapacitorPlugin(name = "NebulaLoomAudioRoute")
public class AudioRoutePlugin extends Plugin {
    private static final String TAG = "NebulaLoomAudioRoute";
    private static final long[] BT_RETRY_DELAYS_MS = new long[] { 350L, 900L, 1800L };

    private final Object routeLock = new Object();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final List<Runnable> pendingRetries = new ArrayList<>();

    private AudioManager audioManager;
    private boolean active = false;
    private AudioRouteSelector.SoundMode soundMode = AudioRouteSelector.SoundMode.COMMUNICATION;
    private AudioRouteSelector.Route preferredRoute = AudioRouteSelector.Route.AUTO;
    private AudioRouteSelector.Route activeRoute = AudioRouteSelector.Route.SPEAKER;

    private int savedAudioMode = AudioManager.MODE_NORMAL;
    private boolean savedSpeakerphoneOn = false;
    private AudioFocusRequest focusRequest;
    private boolean receiverRegistered = false;
    private AudioDeviceCallback audioDeviceCallback;
    private Object commDeviceListener;

    private final AudioManager.OnAudioFocusChangeListener focusChangeListener = change -> {
        if (change == AudioManager.AUDIOFOCUS_GAIN) {
            synchronized (routeLock) {
                if (active) {
                    applyAudioModeAndRouteLocked("audiofocus_gain");
                }
            }
        }
    };

    private final BroadcastReceiver routeReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null) return;
            String action = intent.getAction();
            if (action == null) return;
            if (
                Intent.ACTION_HEADSET_PLUG.equals(action)
                    || BluetoothHeadset.ACTION_CONNECTION_STATE_CHANGED.equals(action)
                    || BluetoothA2dp.ACTION_CONNECTION_STATE_CHANGED.equals(action)
                    || AudioManager.ACTION_SCO_AUDIO_STATE_UPDATED.equals(action)
            ) {
                synchronized (routeLock) {
                    if (!active) return;
                    if (
                        preferredRoute == AudioRouteSelector.Route.AUTO
                            || preferredRoute == AudioRouteSelector.Route.BLUETOOTH
                    ) {
                        applyAudioModeAndRouteLocked("broadcast:" + action);
                        if (
                            BluetoothHeadset.ACTION_CONNECTION_STATE_CHANGED.equals(action)
                                || BluetoothA2dp.ACTION_CONNECTION_STATE_CHANGED.equals(action)
                        ) {
                            scheduleBluetoothReapplyLocked("broadcast_retry:" + action);
                        }
                    } else {
                        notifyStateLocked(false);
                    }
                }
            }
        }
    };

    private AudioManager ensureAudioManager() {
        if (audioManager == null && getContext() != null) {
            audioManager = (AudioManager) getContext().getApplicationContext().getSystemService(Context.AUDIO_SERVICE);
        }
        return audioManager;
    }

    @PluginMethod
    public void activate(PluginCall call) {
        AudioManager am = ensureAudioManager();
        if (am == null) {
            call.reject("AudioManager unavailable");
            return;
        }
        AudioRouteSelector.SoundMode mode = AudioRouteSelector.SoundMode.fromWire(call.getString("soundMode", "communication"));
        AudioRouteSelector.Route route = AudioRouteSelector.Route.fromWire(call.getString("route", "auto"));

        JSObject state;
        synchronized (routeLock) {
            this.soundMode = mode;
            this.preferredRoute = route;
            if (!active) {
                savedAudioMode = am.getMode();
                //noinspection deprecation
                savedSpeakerphoneOn = am.isSpeakerphoneOn();
            }
            active = true;
            requestFocusLocked(am);
            registerRouteReceiversLocked(am);
            applyAudioModeAndRouteLocked("activate");
            // ColorOS / MIUI AudioService processes setNewModeOwner asynchronously (~100-200ms);
            // schedule a short settle verification so Bluetooth / Speaker routing never gets reset.
            scheduleSingleReapplyLocked(350L, "activate_settle");
            state = buildStateObjectLocked(am);
        }
        // Keep microphone alive when switching apps or locking screen mid-call (Android 11–16)
        CallForegroundService.startIfPermitted(getContext());
        call.resolve(state);
    }

    @PluginMethod
    public void setRoute(PluginCall call) {
        AudioManager am = ensureAudioManager();
        if (am == null) {
            call.reject("AudioManager unavailable");
            return;
        }
        AudioRouteSelector.Route route = AudioRouteSelector.Route.fromWire(call.getString("route", "auto"));
        JSObject state;
        synchronized (routeLock) {
            this.preferredRoute = route;
            if (active) {
                cancelPendingRetriesLocked();
                applyAudioModeAndRouteLocked("setRoute:" + route.wireName);
                scheduleSingleReapplyLocked(300L, "setRoute_settle");
            }
            state = buildStateObjectLocked(am);
        }
        call.resolve(state);
    }

    @PluginMethod
    public void getState(PluginCall call) {
        AudioManager am = ensureAudioManager();
        if (am == null) {
            JSObject fallback = new JSObject();
            fallback.put("active", false);
            fallback.put("activeRoute", "speaker");
            fallback.put("preferredRoute", "auto");
            fallback.put("hasBluetooth", false);
            fallback.put("hasWired", false);
            call.resolve(fallback);
            return;
        }
        JSObject state;
        synchronized (routeLock) {
            state = buildStateObjectLocked(am);
        }
        call.resolve(state);
    }

    @PluginMethod
    public void deactivate(PluginCall call) {
        deactivateInternal();
        JSObject res = new JSObject();
        res.put("deactivated", true);
        call.resolve(res);
    }

    @Override
    protected void handleOnDestroy() {
        deactivateInternal();
        super.handleOnDestroy();
    }

    private void deactivateInternal() {
        AudioManager am = ensureAudioManager();
        synchronized (routeLock) {
            if (!active) return;
            active = false;
            cancelPendingRetriesLocked();
            unregisterRouteReceiversLocked(am);
            if (am != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    try {
                        am.clearCommunicationDevice();
                    } catch (Throwable ignored) {}
                } else {
                    try {
                        //noinspection deprecation
                        am.stopBluetoothSco();
                        //noinspection deprecation
                        am.setBluetoothScoOn(false);
                        //noinspection deprecation
                        am.setSpeakerphoneOn(savedSpeakerphoneOn);
                    } catch (Throwable ignored) {}
                }
                try {
                    am.setMode(savedAudioMode);
                } catch (Throwable ignored) {}
                abandonFocusLocked(am);
            }
        }
        CallForegroundService.stopService(getContext());
    }

    private void cancelPendingRetriesLocked() {
        for (Runnable r : pendingRetries) {
            mainHandler.removeCallbacks(r);
        }
        pendingRetries.clear();
    }

    private void scheduleSingleReapplyLocked(long delayMs, String reason) {
        Runnable task = () -> {
            synchronized (routeLock) {
                if (!active) return;
                applyAudioModeAndRouteLocked(reason);
            }
        };
        pendingRetries.add(task);
        mainHandler.postDelayed(task, delayMs);
    }

    private void scheduleBluetoothReapplyLocked(String reason) {
        cancelPendingRetriesLocked();
        for (long delayMs : BT_RETRY_DELAYS_MS) {
            scheduleSingleReapplyLocked(delayMs, reason + "_" + delayMs + "ms");
        }
    }

    private void requestFocusLocked(AudioManager am) {
        int usage = soundMode == AudioRouteSelector.SoundMode.COMMUNICATION
            ? AudioAttributes.USAGE_VOICE_COMMUNICATION
            : AudioAttributes.USAGE_MEDIA;
        int contentType = soundMode == AudioRouteSelector.SoundMode.COMMUNICATION
            ? AudioAttributes.CONTENT_TYPE_SPEECH
            : AudioAttributes.CONTENT_TYPE_MUSIC;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(usage)
                    .setContentType(contentType)
                    .build();
                AudioFocusRequest req = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(attrs)
                    .setAcceptsDelayedFocusGain(true)
                    .setOnAudioFocusChangeListener(focusChangeListener)
                    .build();
                focusRequest = req;
                am.requestAudioFocus(req);
            } else {
                int stream = soundMode == AudioRouteSelector.SoundMode.COMMUNICATION
                    ? AudioManager.STREAM_VOICE_CALL
                    : AudioManager.STREAM_MUSIC;
                //noinspection deprecation
                am.requestAudioFocus(focusChangeListener, stream, AudioManager.AUDIOFOCUS_GAIN);
            }
        } catch (Throwable t) {
            Log.w(TAG, "requestAudioFocus failed: " + t.getMessage());
        }
    }

    private void abandonFocusLocked(AudioManager am) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (focusRequest != null) {
                    am.abandonAudioFocusRequest(focusRequest);
                    focusRequest = null;
                }
            } else {
                //noinspection deprecation
                am.abandonAudioFocus(focusChangeListener);
            }
        } catch (Throwable ignored) {}
    }

    private void applyAudioModeAndRouteLocked(String reason) {
        AudioManager am = ensureAudioManager();
        if (am == null) return;
        int targetMode = soundMode == AudioRouteSelector.SoundMode.COMMUNICATION
            ? AudioManager.MODE_IN_COMMUNICATION
            : AudioManager.MODE_NORMAL;
        try {
            if (am.getMode() != targetMode) {
                am.setMode(targetMode);
            }
        } catch (Throwable t) {
            Log.w(TAG, "setMode(" + targetMode + ") failed: " + t.getMessage());
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            applyRouteApi31Locked(am, reason);
        } else {
            applyRouteLegacyLocked(am, reason);
        }
        notifyStateLocked(false);
    }

    private void applyRouteApi31Locked(AudioManager am, String reason) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return;
        List<AudioDeviceInfo> commDevices = new ArrayList<>();
        try {
            List<AudioDeviceInfo> avail = am.getAvailableCommunicationDevices();
            if (avail != null) commDevices.addAll(avail);
        } catch (Throwable ignored) {}

        AudioDeviceInfo[] outputsArr = new AudioDeviceInfo[0];
        try {
            AudioDeviceInfo[] out = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
            if (out != null) outputsArr = out;
        } catch (Throwable ignored) {}

        List<Integer> commTypes = new ArrayList<>(commDevices.size());
        for (AudioDeviceInfo d : commDevices) commTypes.add(d.getType());

        List<Integer> outputTypes = new ArrayList<>(outputsArr.length);
        for (AudioDeviceInfo d : outputsArr) outputTypes.add(d.getType());

        AudioRouteSelector.Api31Decision decision = AudioRouteSelector.selectApi31Route(
            preferredRoute,
            soundMode,
            commTypes,
            outputTypes
        );

        AudioDeviceInfo currentComm = null;
        try {
            currentComm = am.getCommunicationDevice();
        } catch (Throwable ignored) {}

        if (decision.action == AudioRouteSelector.Api31Action.SET_COMMUNICATION_DEVICE && decision.deviceType != null) {
            AudioDeviceInfo pick = null;
            for (AudioDeviceInfo d : commDevices) {
                if (d.getType() == decision.deviceType) {
                    pick = d;
                    break;
                }
            }
            if (pick != null) {
                if (currentComm == null || currentComm.getId() != pick.getId() || currentComm.getType() != pick.getType()) {
                    boolean ok = false;
                    try {
                        ok = am.setCommunicationDevice(pick);
                    } catch (Throwable t) {
                        Log.w(TAG, "setCommunicationDevice failed: " + t.getMessage());
                    }
                    Log.i(TAG, "route[" + reason + "] pref=" + preferredRoute.wireName
                        + " -> setCommunicationDevice(type=" + pick.getType()
                        + ", name=" + pick.getProductName() + ") ok=" + ok);
                }
            }
        } else {
            if (currentComm != null) {
                try {
                    am.clearCommunicationDevice();
                    Log.i(TAG, "route[" + reason + "] pref=" + preferredRoute.wireName
                        + " -> clearCommunicationDevice() resolved=" + decision.resolvedRoute.wireName);
                } catch (Throwable ignored) {}
            }
        }
    }

    @SuppressWarnings("deprecation")
    private void applyRouteLegacyLocked(AudioManager am, String reason) {
        boolean btScoAvail = am.isBluetoothScoAvailableOffCall() && hasOutputDeviceType(am, AudioDeviceInfo.TYPE_BLUETOOTH_SCO);
        boolean btA2dpAvail = hasOutputDeviceType(am, AudioDeviceInfo.TYPE_BLUETOOTH_A2DP);
        boolean wiredConnected = hasWiredOutputDevice(am);

        AudioRouteSelector.Route target = AudioRouteSelector.selectLegacyRoute(
            preferredRoute,
            btScoAvail,
            btA2dpAvail,
            wiredConnected
        );

        try {
            switch (target) {
                case BLUETOOTH:
                    am.setSpeakerphoneOn(false);
                    if (soundMode == AudioRouteSelector.SoundMode.COMMUNICATION && btScoAvail) {
                        if (!am.isBluetoothScoOn()) {
                            am.startBluetoothSco();
                            am.setBluetoothScoOn(true);
                        }
                    } else if (am.isBluetoothScoOn()) {
                        am.stopBluetoothSco();
                        am.setBluetoothScoOn(false);
                    }
                    break;
                case WIRED:
                case EARPIECE:
                    if (am.isBluetoothScoOn()) {
                        am.stopBluetoothSco();
                        am.setBluetoothScoOn(false);
                    }
                    am.setSpeakerphoneOn(false);
                    break;
                case SPEAKER:
                case AUTO:
                default:
                    if (am.isBluetoothScoOn()) {
                        am.stopBluetoothSco();
                        am.setBluetoothScoOn(false);
                    }
                    am.setSpeakerphoneOn(true);
                    break;
            }
            Log.i(TAG, "routeLegacy[" + reason + "] pref=" + preferredRoute.wireName
                + " target=" + target.wireName + " sco=" + am.isBluetoothScoOn()
                + " spk=" + am.isSpeakerphoneOn());
        } catch (Throwable t) {
            Log.w(TAG, "applyRouteLegacy failed: " + t.getMessage());
        }
    }

    private boolean hasOutputDeviceType(AudioManager am, int targetType) {
        try {
            AudioDeviceInfo[] devices = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
            if (devices == null) return false;
            for (AudioDeviceInfo d : devices) {
                if (d.getType() == targetType) return true;
            }
        } catch (Throwable ignored) {}
        return false;
    }

    private boolean hasBluetoothDevice(AudioManager am) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                List<AudioDeviceInfo> comm = am.getAvailableCommunicationDevices();
                if (comm != null) {
                    for (AudioDeviceInfo d : comm) {
                        if (AudioRouteSelector.isBluetoothDeviceType(d.getType())) return true;
                    }
                }
            }
            AudioDeviceInfo[] outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
            if (outputs != null) {
                for (AudioDeviceInfo d : outputs) {
                    if (AudioRouteSelector.isBluetoothDeviceType(d.getType())) return true;
                }
            }
        } catch (Throwable ignored) {}
        return false;
    }

    private String findBluetoothDeviceName(AudioManager am) {
        try {
            AudioDeviceInfo[] outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
            if (outputs != null) {
                for (AudioDeviceInfo d : outputs) {
                    if (AudioRouteSelector.isBluetoothDeviceType(d.getType())) {
                        CharSequence name = d.getProductName();
                        if (name != null && name.length() > 0) return name.toString();
                    }
                }
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private boolean hasWiredOutputDevice(AudioManager am) {
        try {
            AudioDeviceInfo[] outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
            if (outputs != null) {
                for (AudioDeviceInfo d : outputs) {
                    if (AudioRouteSelector.isWiredDeviceType(d.getType())) return true;
                }
            }
        } catch (Throwable ignored) {}
        return false;
    }

    private AudioRouteSelector.Route detectActiveRouteLocked(AudioManager am) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            AudioDeviceInfo dev = null;
            try {
                dev = am.getCommunicationDevice();
            } catch (Throwable ignored) {}
            if (dev != null) {
                int type = dev.getType();
                if (AudioRouteSelector.isBluetoothDeviceType(type)) return AudioRouteSelector.Route.BLUETOOTH;
                if (AudioRouteSelector.isWiredDeviceType(type)) return AudioRouteSelector.Route.WIRED;
                if (type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) return AudioRouteSelector.Route.EARPIECE;
                if (type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) return AudioRouteSelector.Route.SPEAKER;
            }
            if (hasBluetoothDevice(am)) return AudioRouteSelector.Route.BLUETOOTH;
            if (hasWiredOutputDevice(am)) return AudioRouteSelector.Route.WIRED;
            return preferredRoute == AudioRouteSelector.Route.AUTO
                ? AudioRouteSelector.Route.SPEAKER
                : preferredRoute;
        }
        //noinspection deprecation
        if (am.isBluetoothScoOn()) return AudioRouteSelector.Route.BLUETOOTH;
        //noinspection deprecation
        if (!am.isSpeakerphoneOn() && hasOutputDeviceType(am, AudioDeviceInfo.TYPE_BLUETOOTH_A2DP)) {
            return AudioRouteSelector.Route.BLUETOOTH;
        }
        if (hasWiredOutputDevice(am)) return AudioRouteSelector.Route.WIRED;
        //noinspection deprecation
        return am.isSpeakerphoneOn() ? AudioRouteSelector.Route.SPEAKER : AudioRouteSelector.Route.EARPIECE;
    }

    private JSObject buildStateObjectLocked(AudioManager am) {
        AudioRouteSelector.Route detected = detectActiveRouteLocked(am);
        activeRoute = detected;
        boolean hasBt = hasBluetoothDevice(am);
        boolean hasWired = hasWiredOutputDevice(am);
        String btName = hasBt ? findBluetoothDeviceName(am) : null;

        JSObject obj = new JSObject();
        obj.put("active", active);
        obj.put("activeRoute", detected.wireName);
        obj.put("preferredRoute", preferredRoute.wireName);
        obj.put("hasBluetooth", hasBt);
        obj.put("hasWired", hasWired);
        if (btName != null) {
            obj.put("bluetoothName", btName);
        }
        return obj;
    }

    private void notifyStateLocked(boolean force) {
        AudioManager am = ensureAudioManager();
        if (am == null) return;
        AudioRouteSelector.Route prev = activeRoute;
        JSObject payload = buildStateObjectLocked(am);
        if (force || activeRoute != prev) {
            notifyListeners("routeChanged", payload);
        }
    }

    @SuppressLint("UnspecifiedRegisterReceiverFlag")
    private void registerRouteReceiversLocked(AudioManager am) {
        Context appContext = getContext() != null ? getContext().getApplicationContext() : null;
        if (appContext == null) return;

        if (audioDeviceCallback == null) {
            audioDeviceCallback = new AudioDeviceCallback() {
                @Override
                public void onAudioDevicesAdded(AudioDeviceInfo[] addedDevices) {
                    if (addedDevices == null || addedDevices.length == 0) return;
                    boolean hasExternal = false;
                    boolean hasBt = false;
                    for (AudioDeviceInfo d : addedDevices) {
                        if (AudioRouteSelector.isExternalHotplugDeviceType(d.getType())) hasExternal = true;
                        if (AudioRouteSelector.isBluetoothDeviceType(d.getType())) hasBt = true;
                    }
                    if (!hasExternal) return;
                    synchronized (routeLock) {
                        if (!active) return;
                        if (
                            preferredRoute == AudioRouteSelector.Route.AUTO
                                || (preferredRoute == AudioRouteSelector.Route.BLUETOOTH && hasBt)
                                || (preferredRoute == AudioRouteSelector.Route.WIRED && !hasBt)
                        ) {
                            applyAudioModeAndRouteLocked("device_added");
                            if (hasBt) {
                                scheduleBluetoothReapplyLocked("bt_added");
                            }
                        }
                        notifyStateLocked(true);
                    }
                }

                @Override
                public void onAudioDevicesRemoved(AudioDeviceInfo[] removedDevices) {
                    if (removedDevices == null || removedDevices.length == 0) return;
                    boolean hasExternal = false;
                    for (AudioDeviceInfo d : removedDevices) {
                        if (AudioRouteSelector.isExternalHotplugDeviceType(d.getType())) {
                            hasExternal = true;
                            break;
                        }
                    }
                    if (!hasExternal) return;
                    synchronized (routeLock) {
                        if (!active) return;
                        if (
                            preferredRoute == AudioRouteSelector.Route.AUTO
                                || preferredRoute == AudioRouteSelector.Route.BLUETOOTH
                                || preferredRoute == AudioRouteSelector.Route.WIRED
                        ) {
                            applyAudioModeAndRouteLocked("device_removed");
                        }
                        notifyStateLocked(true);
                    }
                }
            };
            try {
                am.registerAudioDeviceCallback(audioDeviceCallback, mainHandler);
            } catch (Throwable t) {
                Log.w(TAG, "registerAudioDeviceCallback failed: " + t.getMessage());
            }
        }

        if (!receiverRegistered) {
            IntentFilter filter = new IntentFilter();
            filter.addAction(Intent.ACTION_HEADSET_PLUG);
            filter.addAction(BluetoothHeadset.ACTION_CONNECTION_STATE_CHANGED);
            filter.addAction(BluetoothA2dp.ACTION_CONNECTION_STATE_CHANGED);
            filter.addAction(AudioManager.ACTION_SCO_AUDIO_STATE_UPDATED);
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    // System Bluetooth broadcasts originate from com.android.bluetooth (UID 1002);
                    // Context.RECEIVER_EXPORTED is mandatory on Android 13+ or broadcasts are silently dropped.
                    appContext.registerReceiver(routeReceiver, filter, Context.RECEIVER_EXPORTED);
                } else {
                    appContext.registerReceiver(routeReceiver, filter);
                }
                receiverRegistered = true;
            } catch (Throwable t) {
                Log.w(TAG, "registerReceiver failed: " + t.getMessage());
            }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && commDeviceListener == null) {
            AudioManager.OnCommunicationDeviceChangedListener listener = dev -> {
                synchronized (routeLock) {
                    if (!active) return;
                    notifyStateLocked(true);
                }
            };
            commDeviceListener = listener;
            try {
                am.addOnCommunicationDeviceChangedListener(appContext.getMainExecutor(), listener);
            } catch (Throwable t) {
                Log.w(TAG, "addOnCommunicationDeviceChangedListener failed: " + t.getMessage());
            }
        }
    }

    private void unregisterRouteReceiversLocked(AudioManager am) {
        Context appContext = getContext() != null ? getContext().getApplicationContext() : null;
        if (am != null && audioDeviceCallback != null) {
            try {
                am.unregisterAudioDeviceCallback(audioDeviceCallback);
            } catch (Throwable ignored) {}
            audioDeviceCallback = null;
        }
        if (appContext != null && receiverRegistered) {
            try {
                appContext.unregisterReceiver(routeReceiver);
            } catch (Throwable ignored) {}
            receiverRegistered = false;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && am != null && commDeviceListener != null) {
            try {
                am.removeOnCommunicationDeviceChangedListener(
                    (AudioManager.OnCommunicationDeviceChangedListener) commDeviceListener
                );
            } catch (Throwable ignored) {}
            commDeviceListener = null;
        }
    }
}
