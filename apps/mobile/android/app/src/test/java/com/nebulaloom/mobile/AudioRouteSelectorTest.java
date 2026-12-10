package com.nebulaloom.mobile;

import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

public class AudioRouteSelectorTest {

    @Test
    public void autoCommunicationPrefersScoWhenBluetoothAlreadyConnected() {
        AudioRouteSelector.Api31Decision d = AudioRouteSelector.selectApi31Route(
            AudioRouteSelector.Route.AUTO,
            AudioRouteSelector.SoundMode.COMMUNICATION,
            Arrays.asList(
                AudioRouteSelector.TYPE_BUILTIN_EARPIECE,
                AudioRouteSelector.TYPE_BUILTIN_SPEAKER,
                AudioRouteSelector.TYPE_BLUETOOTH_SCO
            ),
            Arrays.asList(
                AudioRouteSelector.TYPE_BUILTIN_SPEAKER,
                AudioRouteSelector.TYPE_BLUETOOTH_A2DP,
                AudioRouteSelector.TYPE_BLUETOOTH_SCO
            )
        );
        assertEquals(AudioRouteSelector.Api31Action.SET_COMMUNICATION_DEVICE, d.action);
        assertEquals(Integer.valueOf(AudioRouteSelector.TYPE_BLUETOOTH_SCO), d.deviceType);
        assertEquals(AudioRouteSelector.Route.BLUETOOTH, d.resolvedRoute);
    }

    @Test
    public void midCallBluetoothConnectWithOnlyA2dpNeverForcesSpeaker() {
        AudioRouteSelector.Api31Decision d = AudioRouteSelector.selectApi31Route(
            AudioRouteSelector.Route.AUTO,
            AudioRouteSelector.SoundMode.COMMUNICATION,
            Arrays.asList(
                AudioRouteSelector.TYPE_BUILTIN_EARPIECE,
                AudioRouteSelector.TYPE_BUILTIN_SPEAKER
            ),
            Arrays.asList(
                AudioRouteSelector.TYPE_BUILTIN_SPEAKER,
                AudioRouteSelector.TYPE_BLUETOOTH_A2DP
            )
        );
        assertEquals(AudioRouteSelector.Api31Action.CLEAR_COMMUNICATION_DEVICE, d.action);
        assertNull(d.deviceType);
        assertEquals(AudioRouteSelector.Route.BLUETOOTH, d.resolvedRoute);
    }

    @Test
    public void bleHeadsetTakesTopPriorityInBothModes() {
        AudioRouteSelector.Api31Decision comm = AudioRouteSelector.selectApi31Route(
            AudioRouteSelector.Route.AUTO,
            AudioRouteSelector.SoundMode.COMMUNICATION,
            Arrays.asList(
                AudioRouteSelector.TYPE_BUILTIN_SPEAKER,
                AudioRouteSelector.TYPE_BLUETOOTH_SCO,
                AudioRouteSelector.TYPE_BLE_HEADSET
            ),
            Collections.singletonList(AudioRouteSelector.TYPE_BLUETOOTH_A2DP)
        );
        assertEquals(AudioRouteSelector.Api31Action.SET_COMMUNICATION_DEVICE, comm.action);
        assertEquals(Integer.valueOf(AudioRouteSelector.TYPE_BLE_HEADSET), comm.deviceType);
        assertEquals(AudioRouteSelector.Route.BLUETOOTH, comm.resolvedRoute);
    }

    @Test
    public void mediaModeWithA2dpPreservesStereoByClearingCommDevice() {
        AudioRouteSelector.Api31Decision d = AudioRouteSelector.selectApi31Route(
            AudioRouteSelector.Route.AUTO,
            AudioRouteSelector.SoundMode.MEDIA,
            Arrays.asList(
                AudioRouteSelector.TYPE_BUILTIN_SPEAKER,
                AudioRouteSelector.TYPE_BLUETOOTH_SCO
            ),
            Arrays.asList(
                AudioRouteSelector.TYPE_BUILTIN_SPEAKER,
                AudioRouteSelector.TYPE_BLUETOOTH_A2DP
            )
        );
        assertEquals(AudioRouteSelector.Api31Action.CLEAR_COMMUNICATION_DEVICE, d.action);
        assertNull(d.deviceType);
        assertEquals(AudioRouteSelector.Route.BLUETOOTH, d.resolvedRoute);
    }

    @Test
    public void disconnectingHeadsetFallsBackToBuiltinSpeaker() {
        AudioRouteSelector.Api31Decision d = AudioRouteSelector.selectApi31Route(
            AudioRouteSelector.Route.AUTO,
            AudioRouteSelector.SoundMode.COMMUNICATION,
            Arrays.asList(
                AudioRouteSelector.TYPE_BUILTIN_EARPIECE,
                AudioRouteSelector.TYPE_BUILTIN_SPEAKER
            ),
            Collections.singletonList(AudioRouteSelector.TYPE_BUILTIN_SPEAKER)
        );
        assertEquals(AudioRouteSelector.Api31Action.SET_COMMUNICATION_DEVICE, d.action);
        assertEquals(Integer.valueOf(AudioRouteSelector.TYPE_BUILTIN_SPEAKER), d.deviceType);
        assertEquals(AudioRouteSelector.Route.SPEAKER, d.resolvedRoute);
    }

    @Test
    public void explicitSpeakerAndEarpieceOverridesWorkEvenWhenBluetoothConnected() {
        AudioRouteSelector.Api31Decision spk = AudioRouteSelector.selectApi31Route(
            AudioRouteSelector.Route.SPEAKER,
            AudioRouteSelector.SoundMode.COMMUNICATION,
            Arrays.asList(
                AudioRouteSelector.TYPE_BUILTIN_EARPIECE,
                AudioRouteSelector.TYPE_BUILTIN_SPEAKER,
                AudioRouteSelector.TYPE_BLUETOOTH_SCO
            ),
            Collections.singletonList(AudioRouteSelector.TYPE_BLUETOOTH_A2DP)
        );
        assertEquals(AudioRouteSelector.Api31Action.SET_COMMUNICATION_DEVICE, spk.action);
        assertEquals(Integer.valueOf(AudioRouteSelector.TYPE_BUILTIN_SPEAKER), spk.deviceType);
        assertEquals(AudioRouteSelector.Route.SPEAKER, spk.resolvedRoute);

        AudioRouteSelector.Api31Decision ear = AudioRouteSelector.selectApi31Route(
            AudioRouteSelector.Route.EARPIECE,
            AudioRouteSelector.SoundMode.COMMUNICATION,
            Arrays.asList(
                AudioRouteSelector.TYPE_BUILTIN_EARPIECE,
                AudioRouteSelector.TYPE_BUILTIN_SPEAKER,
                AudioRouteSelector.TYPE_BLUETOOTH_SCO
            ),
            Collections.singletonList(AudioRouteSelector.TYPE_BLUETOOTH_A2DP)
        );
        assertEquals(AudioRouteSelector.Api31Action.SET_COMMUNICATION_DEVICE, ear.action);
        assertEquals(Integer.valueOf(AudioRouteSelector.TYPE_BUILTIN_EARPIECE), ear.deviceType);
        assertEquals(AudioRouteSelector.Route.EARPIECE, ear.resolvedRoute);
    }
}
