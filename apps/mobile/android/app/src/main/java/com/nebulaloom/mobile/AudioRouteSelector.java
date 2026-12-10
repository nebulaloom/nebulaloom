package com.nebulaloom.mobile;

import java.util.List;

/**
 * Pure-Java Android audio route selection policy (zero Android runtime dependencies,
 * deterministically JVM unit-testable).
 *
 * Mirrors real-device verified behavior (ColorOS / MIUI / Android 12–15 + Bluetooth A2DP/HFP/BLE):
 * - Never force-locks BUILTIN_SPEAKER when Bluetooth A2DP is connected while HFP/SCO is still
 *   negotiating (calls CLEAR_COMMUNICATION_DEVICE instead so audio stays on Bluetooth!).
 * - In MEDIA mode, preserves stereo A2DP via CLEAR_COMMUNICATION_DEVICE.
 * - In COMMUNICATION mode, prefers BLE_HEADSET -> BLUETOOTH_SCO -> A2DP fallback -> Wired/USB -> SPEAKER.
 */
public final class AudioRouteSelector {
    // Mirror android.media.AudioDeviceInfo.TYPE_* constants for pure-JVM testability
    public static final int TYPE_BUILTIN_EARPIECE = 1;
    public static final int TYPE_BUILTIN_SPEAKER = 2;
    public static final int TYPE_WIRED_HEADSET = 3;
    public static final int TYPE_WIRED_HEADPHONES = 4;
    public static final int TYPE_BLUETOOTH_SCO = 7;
    public static final int TYPE_BLUETOOTH_A2DP = 8;
    public static final int TYPE_USB_DEVICE = 11;
    public static final int TYPE_USB_HEADSET = 22;
    public static final int TYPE_BLE_HEADSET = 26;

    private static final int[] WIRED_PRIORITY = new int[] {
        TYPE_WIRED_HEADSET,
        TYPE_USB_HEADSET,
        TYPE_WIRED_HEADPHONES,
        TYPE_USB_DEVICE
    };

    public enum SoundMode {
        COMMUNICATION,
        MEDIA;

        public static SoundMode fromWire(String raw) {
            if (raw != null && "media".equalsIgnoreCase(raw.trim())) {
                return MEDIA;
            }
            return COMMUNICATION;
        }
    }

    public enum Route {
        AUTO("auto"),
        BLUETOOTH("bluetooth"),
        WIRED("wired"),
        SPEAKER("speaker"),
        EARPIECE("earpiece");

        public final String wireName;

        Route(String wireName) {
            this.wireName = wireName;
        }

        public static Route fromWire(String raw) {
            if (raw == null) return AUTO;
            String normalized = raw.trim().toLowerCase();
            switch (normalized) {
                case "bluetooth":
                    return BLUETOOTH;
                case "wired":
                case "wired_headset":
                case "headset":
                    return WIRED;
                case "speaker":
                    return SPEAKER;
                case "earpiece":
                    return EARPIECE;
                default:
                    return AUTO;
            }
        }
    }

    public enum Api31Action {
        SET_COMMUNICATION_DEVICE,
        CLEAR_COMMUNICATION_DEVICE
    }

    public static final class Api31Decision {
        public final Api31Action action;
        public final Integer deviceType;
        public final Route resolvedRoute;

        public Api31Decision(Api31Action action, Integer deviceType, Route resolvedRoute) {
            this.action = action;
            this.deviceType = deviceType;
            this.resolvedRoute = resolvedRoute;
        }
    }

    private AudioRouteSelector() {}

    public static boolean isExternalHotplugDeviceType(int type) {
        return type == TYPE_BLUETOOTH_SCO
            || type == TYPE_BLUETOOTH_A2DP
            || type == TYPE_BLE_HEADSET
            || type == TYPE_WIRED_HEADSET
            || type == TYPE_WIRED_HEADPHONES
            || type == TYPE_USB_HEADSET
            || type == TYPE_USB_DEVICE;
    }

    public static boolean isBluetoothDeviceType(int type) {
        return type == TYPE_BLUETOOTH_SCO
            || type == TYPE_BLUETOOTH_A2DP
            || type == TYPE_BLE_HEADSET;
    }

    public static boolean isWiredDeviceType(int type) {
        for (int wiredType : WIRED_PRIORITY) {
            if (wiredType == type) return true;
        }
        return false;
    }

    private static Integer firstWired(List<Integer> types) {
        if (types == null) return null;
        for (int wiredType : WIRED_PRIORITY) {
            if (types.contains(wiredType)) {
                return wiredType;
            }
        }
        return null;
    }

    public static Api31Decision selectApi31Route(
        Route preferredRoute,
        SoundMode soundMode,
        List<Integer> availableCommTypes,
        List<Integer> connectedOutputTypes
    ) {
        Route pref = preferredRoute != null ? preferredRoute : Route.AUTO;
        SoundMode mode = soundMode != null ? soundMode : SoundMode.COMMUNICATION;

        boolean hasBle = availableCommTypes != null && availableCommTypes.contains(TYPE_BLE_HEADSET);
        boolean hasSco = availableCommTypes != null && availableCommTypes.contains(TYPE_BLUETOOTH_SCO);
        boolean hasA2dp = connectedOutputTypes != null && connectedOutputTypes.contains(TYPE_BLUETOOTH_A2DP);
        boolean hasSpeaker = availableCommTypes != null && availableCommTypes.contains(TYPE_BUILTIN_SPEAKER);
        boolean hasEarpiece = availableCommTypes != null && availableCommTypes.contains(TYPE_BUILTIN_EARPIECE);
        Integer wiredComm = firstWired(availableCommTypes);
        Integer wiredOutput = firstWired(connectedOutputTypes);

        switch (pref) {
            case SPEAKER:
                if (hasSpeaker) {
                    return new Api31Decision(Api31Action.SET_COMMUNICATION_DEVICE, TYPE_BUILTIN_SPEAKER, Route.SPEAKER);
                }
                return new Api31Decision(Api31Action.CLEAR_COMMUNICATION_DEVICE, null, Route.SPEAKER);

            case EARPIECE:
                if (hasEarpiece) {
                    return new Api31Decision(Api31Action.SET_COMMUNICATION_DEVICE, TYPE_BUILTIN_EARPIECE, Route.EARPIECE);
                }
                return new Api31Decision(Api31Action.CLEAR_COMMUNICATION_DEVICE, null, Route.EARPIECE);

            case WIRED:
                if (wiredComm != null) {
                    return new Api31Decision(Api31Action.SET_COMMUNICATION_DEVICE, wiredComm, Route.WIRED);
                }
                if (wiredOutput != null) {
                    return new Api31Decision(Api31Action.CLEAR_COMMUNICATION_DEVICE, null, Route.WIRED);
                }
                if (hasSpeaker) {
                    return new Api31Decision(Api31Action.SET_COMMUNICATION_DEVICE, TYPE_BUILTIN_SPEAKER, Route.SPEAKER);
                }
                return new Api31Decision(Api31Action.CLEAR_COMMUNICATION_DEVICE, null, Route.SPEAKER);

            case BLUETOOTH:
                if (mode == SoundMode.MEDIA && hasBle) {
                    return new Api31Decision(Api31Action.SET_COMMUNICATION_DEVICE, TYPE_BLE_HEADSET, Route.BLUETOOTH);
                }
                if (mode == SoundMode.MEDIA && hasA2dp) {
                    return new Api31Decision(Api31Action.CLEAR_COMMUNICATION_DEVICE, null, Route.BLUETOOTH);
                }
                if (hasBle) {
                    return new Api31Decision(Api31Action.SET_COMMUNICATION_DEVICE, TYPE_BLE_HEADSET, Route.BLUETOOTH);
                }
                if (hasSco) {
                    return new Api31Decision(Api31Action.SET_COMMUNICATION_DEVICE, TYPE_BLUETOOTH_SCO, Route.BLUETOOTH);
                }
                return new Api31Decision(Api31Action.CLEAR_COMMUNICATION_DEVICE, null, Route.BLUETOOTH);

            case AUTO:
            default:
                if (mode == SoundMode.MEDIA) {
                    if (hasBle) {
                        return new Api31Decision(Api31Action.SET_COMMUNICATION_DEVICE, TYPE_BLE_HEADSET, Route.BLUETOOTH);
                    }
                    if (hasA2dp) {
                        return new Api31Decision(Api31Action.CLEAR_COMMUNICATION_DEVICE, null, Route.BLUETOOTH);
                    }
                    if (hasSco) {
                        return new Api31Decision(Api31Action.SET_COMMUNICATION_DEVICE, TYPE_BLUETOOTH_SCO, Route.BLUETOOTH);
                    }
                    if (wiredComm != null) {
                        return new Api31Decision(Api31Action.SET_COMMUNICATION_DEVICE, wiredComm, Route.WIRED);
                    }
                    if (wiredOutput != null) {
                        return new Api31Decision(Api31Action.CLEAR_COMMUNICATION_DEVICE, null, Route.WIRED);
                    }
                    if (hasSpeaker) {
                        return new Api31Decision(Api31Action.SET_COMMUNICATION_DEVICE, TYPE_BUILTIN_SPEAKER, Route.SPEAKER);
                    }
                    return new Api31Decision(Api31Action.CLEAR_COMMUNICATION_DEVICE, null, Route.SPEAKER);
                } else {
                    // COMMUNICATION mode: prefer BLE -> SCO -> A2DP (clearCommunicationDevice so audio
                    // stays on Bluetooth while HFP/SCO negotiates!) -> Wired/USB -> Builtin Speaker.
                    if (hasBle) {
                        return new Api31Decision(Api31Action.SET_COMMUNICATION_DEVICE, TYPE_BLE_HEADSET, Route.BLUETOOTH);
                    }
                    if (hasSco) {
                        return new Api31Decision(Api31Action.SET_COMMUNICATION_DEVICE, TYPE_BLUETOOTH_SCO, Route.BLUETOOTH);
                    }
                    if (hasA2dp) {
                        return new Api31Decision(Api31Action.CLEAR_COMMUNICATION_DEVICE, null, Route.BLUETOOTH);
                    }
                    if (wiredComm != null) {
                        return new Api31Decision(Api31Action.SET_COMMUNICATION_DEVICE, wiredComm, Route.WIRED);
                    }
                    if (wiredOutput != null) {
                        return new Api31Decision(Api31Action.CLEAR_COMMUNICATION_DEVICE, null, Route.WIRED);
                    }
                    if (hasSpeaker) {
                        return new Api31Decision(Api31Action.SET_COMMUNICATION_DEVICE, TYPE_BUILTIN_SPEAKER, Route.SPEAKER);
                    }
                    return new Api31Decision(Api31Action.CLEAR_COMMUNICATION_DEVICE, null, Route.SPEAKER);
                }
        }
    }

    public static Route selectLegacyRoute(
        Route preferredRoute,
        boolean hasBluetoothSco,
        boolean hasBluetoothA2dp,
        boolean hasWired
    ) {
        Route pref = preferredRoute != null ? preferredRoute : Route.AUTO;
        if (pref != Route.AUTO) {
            return pref;
        }
        if (hasBluetoothSco || hasBluetoothA2dp) {
            return Route.BLUETOOTH;
        }
        if (hasWired) {
            return Route.WIRED;
        }
        return Route.SPEAKER;
    }
}
