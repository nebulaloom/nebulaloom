import { isMacDesktop } from './desktop-shell';
import { isTauriDesktop } from './desktop-updater';

export interface PreCapturedMediaResult {
  stream: MediaStream | null;
  error?: unknown;
}

export interface ClassifiedMediaError {
  isPermissionDenied: boolean;
  isDeviceMissing: boolean;
  isDeviceBusy: boolean;
  isMacAdhocTccLikely: boolean;
  title: string;
  detail: string;
  rawMessage: string;
}

/**
 * Initiates microphone capture SYNCHRONOUSLY inside a user click gesture (e.g. "Accept" / "Voice Call").
 * macOS WKWebView (Tauri) and Safari require getUserMedia to start inside a live user gesture;
 * awaiting network calls first loses the gesture token and triggers NotAllowedError.
 * Never rejects — returns `{ stream, error }` so callers can attach it safely to a session.
 */
export function startGestureMicCapture(): Promise<PreCapturedMediaResult> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    return Promise.resolve({
      stream: null,
      error: new Error('navigator.mediaDevices.getUserMedia is unavailable in this environment'),
    });
  }
  return navigator.mediaDevices
    .getUserMedia({
      audio: {
        channelCount: { ideal: 1 },
        sampleRate: { ideal: 48000 },
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    })
    .then((stream) => ({ stream }))
    .catch((error: unknown) => ({ stream: null, error }));
}

export function startGestureCameraCapture(): Promise<PreCapturedMediaResult> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== 'function'
  ) {
    return Promise.resolve({
      stream: null,
      error: new Error('navigator.mediaDevices.getUserMedia is unavailable in this environment'),
    });
  }
  return navigator.mediaDevices
    .getUserMedia({
      audio: false,
      video: {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 24 },
      },
    })
    .then((stream) => ({ stream }))
    .catch((error: unknown) => ({ stream: null, error }));
}

export function stopStreamTracks(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const t of stream.getTracks()) {
    try {
      t.stop();
    } catch {
      // ignore
    }
  }
}

export function classifyMediaError(
  err: unknown,
  kind: 'microphone' | 'camera',
  l: (zh: string, en: string) => string
): ClassifiedMediaError {
  const errObj = err as { name?: string; message?: string } | null;
  const name = String(errObj?.name ?? '');
  const rawMessage = err instanceof Error ? err.message : String(err ?? '');
  const lower = `${name} ${rawMessage}`.toLowerCase();
  const labelZh = kind === 'microphone' ? '麦克风' : '摄像头';
  const labelEn = kind === 'microphone' ? 'microphone' : 'camera';

  const isPermissionDenied =
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    name === 'SecurityError' ||
    lower.includes('not allowed by the user agent') ||
    lower.includes('denied permission') ||
    lower.includes('permission denied');

  const isDeviceMissing =
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    lower.includes('requested device not found') ||
    lower.includes('no audio') ||
    lower.includes('no video');

  const isDeviceBusy =
    name === 'NotReadableError' ||
    name === 'TrackStartError' ||
    lower.includes('could not start') ||
    lower.includes('device in use');

  const macDesktop = isMacDesktop();

  if (isPermissionDenied) {
    return {
      isPermissionDenied: true,
      isDeviceMissing: false,
      isDeviceBusy: false,
      isMacAdhocTccLikely: macDesktop,
      title: l(`${labelZh}权限被系统拦截`, `${labelEn} permission blocked`),
      detail: macDesktop
        ? l(
            `macOS 桌面端更新版本后，旧的${labelZh}授权签名可能失效（即使系统设置里显示已勾选）。点击下方「一键修复权限」重置授权后即可重新弹出系统授权框。`,
            `After updating the macOS desktop app, macOS TCC may invalidate the old ${labelEn} grant even if it looks checked. Click "One-Click Repair Permissions" to reset and re-authorize.`
          )
        : l(
            `当前环境未授予 NebulaLoom ${labelZh}使用权限，请在系统设置或浏览器地址栏允许访问${labelZh}后重试。`,
            `NebulaLoom does not have ${labelEn} permission. Please allow access in system or browser settings and retry.`
          ),
      rawMessage,
    };
  }

  if (isDeviceMissing) {
    return {
      isPermissionDenied: false,
      isDeviceMissing: true,
      isDeviceBusy: false,
      isMacAdhocTccLikely: false,
      title: l(`未检测到可用${labelZh}`, `No ${labelEn} detected`),
      detail: l(
        `请检查${labelZh}是否已连接并在系统声音/视频设置中启用。`,
        `Please check that a ${labelEn} is connected and enabled in your OS settings.`
      ),
      rawMessage,
    };
  }

  if (isDeviceBusy) {
    return {
      isPermissionDenied: false,
      isDeviceMissing: false,
      isDeviceBusy: true,
      isMacAdhocTccLikely: false,
      title: l(`${labelZh}正被其他应用占用`, `${labelEn} is busy`),
      detail: l(
        `请关闭占用${labelZh}的其他会议软件或标签页后重试。`,
        `Close other apps using the ${labelEn} and try again.`
      ),
      rawMessage,
    };
  }

  return {
    isPermissionDenied: false,
    isDeviceMissing: false,
    isDeviceBusy: false,
    isMacAdhocTccLikely: false,
    title: l(`无法开启${labelZh}`, `Could not start ${labelEn}`),
    detail: rawMessage || l('请检查设备连接与权限设置后重试。', 'Check device and permissions, then retry.'),
    rawMessage,
  };
}

export async function openNativePrivacySettings(
  kind: 'microphone' | 'camera' | 'screen'
): Promise<boolean> {
  if (!isTauriDesktop()) return false;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('open_system_privacy_settings', { kind });
    return true;
  } catch {
    return false;
  }
}

export async function repairMacosMediaPermissions(): Promise<{ ok: boolean; message: string }> {
  if (!isTauriDesktop()) {
    return { ok: false, message: 'Not running in Tauri desktop client' };
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const res = await invoke<string>('reset_macos_media_permissions');
    return { ok: true, message: res || 'ok' };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
