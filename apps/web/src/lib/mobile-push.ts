import { apiRequest } from '../api';
import { getActiveServerToken, getActiveServerUrl } from './server-connection';
import { CLIENT_VERSION } from './app-version';

export interface NativePushStatus {
  supported: boolean;
  platform: 'android' | 'ios' | 'web';
  distribution?: 'direct' | 'play';
  sdkInt?: number;
  deviceId?: string;
  deviceName?: string;
  keepAliveEnabled: boolean;
  serviceRunning: boolean;
  notificationsGranted: boolean;
  ignoringBatteryOptimizations: boolean;
  fullScreenIntentAllowed: boolean;
  lastEventSeq?: number;
}

export interface NativePushActionEvent {
  type: 'answer_call' | 'open_route';
  route?: string;
  channelId?: string;
  invite?: {
    inviteId?: string;
    meetingId?: string;
    roomId?: string;
    roomName?: string;
    callType?: 'audio' | 'video';
    mode?: 'call' | 'meeting';
    channelId?: string | null;
    inviterId?: string;
    inviterName?: string;
    calleeId?: string;
    calleeName?: string;
    status?: string;
    createdAt?: string;
  };
}

export interface PushGatewayPublicConfig {
  enabled: boolean;
  fcmConfigured: boolean;
  fcmProjectId: string;
  fcmClientEmail: string;
  apnsConfigured: boolean;
  apnsKeyId: string;
  apnsTeamId: string;
  apnsBundleId: string;
  apnsSandbox: boolean;
  webhookConfigured: boolean;
  webhookUrl: string;
  hasWebhookSecret: boolean;
}

export interface RegisteredPushDevice {
  id: string;
  platform: string;
  provider: string;
  deviceName?: string;
  appVersion?: string;
  lastSeenAt: string;
}

interface CapacitorPushPlugin {
  getStatus: () => Promise<NativePushStatus>;
  configureBackgroundSync: (opts: {
    serverUrl: string;
    token: string;
    userId: string;
    workspaceId?: string;
    instanceId?: string;
    lastEventSeq?: number;
    enabled: boolean;
  }) => Promise<NativePushStatus>;
  updateCursor: (opts: { lastEventSeq: number; instanceId?: string }) => Promise<{ ok: boolean }>;
  stopBackgroundSync: () => Promise<NativePushStatus>;
  dismissIncomingCall: (opts?: { inviteId?: string; meetingId?: string }) => Promise<{ ok: boolean }>;
  requestNotificationPermission: () => Promise<NativePushStatus & { granted?: boolean }>;
  requestBatteryOptimizationExemption: () => Promise<NativePushStatus & { opened?: boolean }>;
  openFullScreenIntentSettings: () => Promise<NativePushStatus & { opened?: boolean }>;
  openNotificationSettings: () => Promise<NativePushStatus & { opened?: boolean }>;
  showLocalNotification?: (opts: {
    title: string;
    body?: string;
    route?: string;
    channelId?: string;
  }) => Promise<{ ok: boolean }>;
  consumePendingAction: () => Promise<{ action: NativePushActionEvent | null }>;
  addListener?: (
    eventName: 'nativePushAction',
    listenerFunc: (action: NativePushActionEvent) => void
  ) =>
    | Promise<{ remove: () => Promise<void> | void }>
    | { remove: () => Promise<void> | void };
}

const PREF_KEEPALIVE_KEY = 'nebulaloom_android_bg_sync_enabled_v1';
const PREF_NOTIF_PROMPTED_KEY = 'nebulaloom_android_notif_prompted_v1';

let lastCursorSyncedAt = 0;
let lastCursorSyncedSeq = 0;
let registeredDeviceToken: string | null = null;

function getNativePushPlugin(): CapacitorPushPlugin | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
      Plugins?: { NebulaLoomPush?: CapacitorPushPlugin };
    };
  };
  if (!w.Capacitor?.isNativePlatform?.()) return null;
  return w.Capacitor.Plugins?.NebulaLoomPush ?? null;
}

export function isAndroidBackgroundSyncSupported(): boolean {
  return Boolean(getNativePushPlugin());
}

export function getPreferredKeepAliveEnabled(): boolean {
  try {
    const raw = window.localStorage?.getItem(PREF_KEEPALIVE_KEY);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function setPreferredKeepAliveEnabled(enabled: boolean): void {
  try {
    window.localStorage?.setItem(PREF_KEEPALIVE_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore storage errors
  }
}

export async function getNativePushStatus(): Promise<NativePushStatus | null> {
  const plugin = getNativePushPlugin();
  if (!plugin) return null;
  try {
    return await plugin.getStatus();
  } catch {
    return null;
  }
}

export async function syncNativeBackgroundPushSession(params: {
  userId: string;
  workspaceId?: string;
  instanceId?: string;
  lastEventSeq?: number;
  enabledOverride?: boolean;
}): Promise<NativePushStatus | null> {
  const plugin = getNativePushPlugin();
  if (!plugin) return null;

  const serverUrl = getActiveServerUrl();
  const token = getActiveServerToken();
  if (!serverUrl || !token) return null;

  const enabled =
    typeof params.enabledOverride === 'boolean'
      ? params.enabledOverride
      : getPreferredKeepAliveEnabled();
  if (typeof params.enabledOverride === 'boolean') {
    setPreferredKeepAliveEnabled(enabled);
  }

  try {
    const status = await plugin.configureBackgroundSync({
      serverUrl,
      token,
      userId: params.userId,
      workspaceId: params.workspaceId,
      instanceId: params.instanceId ?? '',
      lastEventSeq: params.lastEventSeq ?? 0,
      enabled,
    });

    if (enabled && status.deviceId && status.distribution !== 'play') {
      registeredDeviceToken = status.deviceId;
      void apiRequest('/api/push/devices/register', {
        method: 'POST',
        body: {
          platform: 'android',
          provider: 'native_fgs',
          pushToken: status.deviceId,
          deviceName: status.deviceName || 'Android Device',
          appVersion: CLIENT_VERSION,
        },
      }).catch(() => {});
    }
    return status;
  } catch {
    return null;
  }
}

export function syncNativeCursorToAndroid(lastEventSeq: number, instanceId?: string): void {
  const plugin = getNativePushPlugin();
  if (!plugin || lastEventSeq <= 0) return;
  const now = Date.now();
  if (lastEventSeq === lastCursorSyncedSeq && now - lastCursorSyncedAt < 5_000) return;
  if (now - lastCursorSyncedAt < 800 && lastEventSeq < lastCursorSyncedSeq + 5) return;
  lastCursorSyncedSeq = lastEventSeq;
  lastCursorSyncedAt = now;
  try {
    void Promise.resolve(plugin.updateCursor?.({ lastEventSeq, instanceId })).catch(() => {});
  } catch {
    // ignore native bridge failures
  }
}

export async function stopNativeBackgroundPushSession(): Promise<void> {
  const plugin = getNativePushPlugin();
  if (registeredDeviceToken) {
    const tok = registeredDeviceToken;
    registeredDeviceToken = null;
    void apiRequest('/api/push/devices/unregister', {
      method: 'POST',
      body: { pushToken: tok },
    }).catch(() => {});
  }
  if (!plugin) return;
  try {
    await plugin.stopBackgroundSync();
  } catch {
    // ignore
  }
}

export function dismissNativeIncomingCall(inviteId?: string, meetingId?: string): void {
  const plugin = getNativePushPlugin();
  if (!plugin) return;
  try {
    void Promise.resolve(plugin.dismissIncomingCall?.({ inviteId, meetingId })).catch(() => {});
  } catch {
    // ignore
  }
}

export async function requestAndroidNotificationPermission(): Promise<NativePushStatus | null> {
  const plugin = getNativePushPlugin();
  if (!plugin) return null;
  return plugin.requestNotificationPermission();
}

/**
 * Automatically prompts Android 13–16 users once after login for POST_NOTIFICATIONS permission
 * so incoming messages and call alerts are never silently suppressed by the OS.
 */
export async function ensureAndroidNotificationPermissionOnce(): Promise<void> {
  const plugin = getNativePushPlugin();
  if (!plugin) return;
  try {
    const status = await plugin.getStatus();
    if (status?.notificationsGranted) return;
    const alreadyPrompted = window.localStorage?.getItem(PREF_NOTIF_PROMPTED_KEY);
    if (alreadyPrompted === '1') return;
    window.localStorage?.setItem(PREF_NOTIF_PROMPTED_KEY, '1');
    await plugin.requestNotificationPermission();
  } catch {
    // ignore permission dialog cancellation
  }
}

export function showAndroidLocalNotification(opts: {
  title: string;
  body?: string;
  route?: string;
  channelId?: string;
}): boolean {
  const plugin = getNativePushPlugin();
  if (!plugin?.showLocalNotification) return false;
  try {
    void Promise.resolve(plugin.showLocalNotification(opts)).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

export async function requestAndroidBatteryExemption(): Promise<NativePushStatus | null> {
  const plugin = getNativePushPlugin();
  if (!plugin) return null;
  return plugin.requestBatteryOptimizationExemption();
}

export async function openAndroidFullScreenCallSettings(): Promise<NativePushStatus | null> {
  const plugin = getNativePushPlugin();
  if (!plugin) return null;
  return plugin.openFullScreenIntentSettings();
}

export async function openAndroidNotificationSettings(): Promise<NativePushStatus | null> {
  const plugin = getNativePushPlugin();
  if (!plugin) return null;
  return plugin.openNotificationSettings();
}

export function subscribeNativePushActions(
  handler: (action: NativePushActionEvent) => void
): () => void {
  const plugin = getNativePushPlugin();
  if (!plugin) return () => {};

  let disposed = false;
  let listenerHandle: { remove?: () => Promise<void> | void } | null = null;

  const safeRemove = (h: { remove?: () => Promise<void> | void } | null | undefined) => {
    if (!h || typeof h.remove !== 'function') return;
    try {
      void Promise.resolve(h.remove()).catch(() => {});
    } catch {
      // ignore cleanup failures
    }
  };

  if (typeof plugin.consumePendingAction === 'function') {
    try {
      void Promise.resolve(plugin.consumePendingAction())
        .then((res) => {
          if (!disposed && res?.action) {
            handler(res.action);
          }
        })
        .catch(() => {});
    } catch {
      // ignore
    }
  }

  if (typeof plugin.addListener === 'function') {
    try {
      // Capacitor's raw `window.Capacitor.Plugins.*` bridge on Android returns a synchronous
      // `{ remove() }` handle (NOT a Promise), while `registerPlugin()` returns a Promise.
      // Wrapping with `Promise.resolve(...)` supports both safely without ever throwing.
      void Promise.resolve(
        plugin.addListener('nativePushAction', (action) => {
          if (!disposed && action) {
            handler(action);
          }
        })
      )
        .then((h) => {
          if (disposed) {
            safeRemove(h);
          } else {
            listenerHandle = h ?? null;
          }
        })
        .catch(() => {});
    } catch {
      // ignore listener registration failure
    }
  }

  return () => {
    disposed = true;
    if (listenerHandle) {
      safeRemove(listenerHandle);
      listenerHandle = null;
    }
  };
}

export async function fetchPushGatewayConfig(): Promise<PushGatewayPublicConfig> {
  const res = await apiRequest<{ ok: boolean; config: PushGatewayPublicConfig }>('/api/push/config');
  return res.config;
}

export async function savePushGatewayConfig(
  patch: Record<string, unknown>
): Promise<PushGatewayPublicConfig> {
  const res = await apiRequest<{ ok: boolean; config: PushGatewayPublicConfig }>('/api/push/config', {
    method: 'PUT',
    body: patch,
  });
  return res.config;
}

export async function listMyPushDevices(): Promise<RegisteredPushDevice[]> {
  const res = await apiRequest<{ ok: boolean; devices: RegisteredPushDevice[] }>('/api/push/devices');
  return res.devices ?? [];
}

export async function sendTestPushNotification(opts?: {
  title?: string;
  body?: string;
}): Promise<{
  sent: number;
  failed: number;
  skipped: number;
  details: Array<{ deviceId: string; provider: string; ok: boolean; skipped?: boolean; error?: string }>;
}> {
  return apiRequest('/api/push/test', {
    method: 'POST',
    body: opts ?? {},
  });
}
