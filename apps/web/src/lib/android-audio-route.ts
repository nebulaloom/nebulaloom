/**
 * Native Android Audio Routing bridge for NebulaLoom RTC calls & meetings:
 * - Automatically routes audio to Bluetooth (BLE / HFP SCO / A2DP) or wired/USB headsets
 *   when connected before or mid-call, with ColorOS/MIUI/Android 13+ protections.
 * - Exposes manual route switching (Bluetooth / Wired / Speaker / Earpiece) for mobile UI.
 */

export type AndroidAudioRoute = 'auto' | 'bluetooth' | 'wired' | 'speaker' | 'earpiece';

export interface AndroidAudioRouteState {
  active: boolean;
  activeRoute: 'bluetooth' | 'wired' | 'speaker' | 'earpiece';
  preferredRoute: AndroidAudioRoute;
  hasBluetooth: boolean;
  hasWired: boolean;
  bluetoothName?: string;
}

interface NativeAudioRoutePlugin {
  activate: (opts?: {
    soundMode?: 'communication' | 'media';
    route?: AndroidAudioRoute;
  }) => Promise<AndroidAudioRouteState>;
  setRoute: (opts: { route: AndroidAudioRoute }) => Promise<AndroidAudioRouteState>;
  getState: () => Promise<AndroidAudioRouteState>;
  deactivate: () => Promise<{ deactivated: boolean }>;
  addListener?: (
    eventName: 'routeChanged',
    listener: (state: AndroidAudioRouteState) => void
  ) => Promise<{ remove: () => Promise<void> }> | { remove: () => Promise<void> };
}

function getAudioRoutePlugin(): NativeAudioRoutePlugin | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
      Plugins?: { NebulaLoomAudioRoute?: NativeAudioRoutePlugin };
    };
  };
  if (w.Capacitor?.isNativePlatform?.() && w.Capacitor.getPlatform?.() === 'android') {
    return w.Capacitor.Plugins?.NebulaLoomAudioRoute ?? null;
  }
  return null;
}

export function hasAndroidNativeAudioRoute(): boolean {
  return Boolean(getAudioRoutePlugin());
}

export async function activateAndroidAudioRoute(
  soundMode: 'communication' | 'media' = 'communication',
  route: AndroidAudioRoute = 'auto'
): Promise<AndroidAudioRouteState | null> {
  const plugin = getAudioRoutePlugin();
  if (!plugin) return null;
  try {
    return await plugin.activate({ soundMode, route });
  } catch {
    return null;
  }
}

export async function setAndroidAudioRoute(
  route: AndroidAudioRoute
): Promise<AndroidAudioRouteState | null> {
  const plugin = getAudioRoutePlugin();
  if (!plugin) return null;
  try {
    return await plugin.setRoute({ route });
  } catch {
    return null;
  }
}

export async function deactivateAndroidAudioRoute(): Promise<void> {
  const plugin = getAudioRoutePlugin();
  if (!plugin) return;
  try {
    await plugin.deactivate();
  } catch {
    // ignore cleanup failures
  }
}

export function subscribeAndroidAudioRoute(
  onChange: (state: AndroidAudioRouteState) => void
): () => void {
  const plugin = getAudioRoutePlugin();
  if (!plugin?.addListener) return () => {};
  let removed = false;
  let handle: { remove?: () => Promise<void> | void } | null = null;
  const safeRemove = (h: { remove?: () => Promise<void> | void } | null | undefined) => {
    if (!h || typeof h.remove !== 'function') return;
    try {
      void Promise.resolve(h.remove()).catch(() => {});
    } catch {
      // ignore
    }
  };
  try {
    void Promise.resolve(
      plugin.addListener('routeChanged', (st) => {
        if (!removed && st) onChange(st);
      })
    )
      .then((h) => {
        if (removed) safeRemove(h);
        else handle = h ?? null;
      })
      .catch(() => {});
  } catch {
    // ignore
  }
  return () => {
    removed = true;
    if (handle) {
      safeRemove(handle);
      handle = null;
    }
  };
}
