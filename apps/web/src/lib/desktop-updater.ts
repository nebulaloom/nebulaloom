import { useEffect, useState } from 'react';
import {
  CLIENT_VERSION,
  CLIENT_VERSION_TAG,
  GITHUB_RELEASES_URL,
  checkLatestClientRelease,
  type AndroidApkAsset,
} from './app-version';
import { tl } from '../i18n';

export type DesktopUpdaterStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'permission-required'
  | 'installer-launched'
  | 'ready-to-relaunch'
  | 'error';

export interface DesktopUpdaterState {
  /** True when running inside Tauri v2 Desktop OR native Android Capacitor client with NebulaLoomUpdater */
  supported: boolean;
  platformKind: 'desktop' | 'android' | 'web';
  /** True when an in-app update bundle (Tauri signed update or Android APK) is ready for 1-click install */
  canInstallInApp: boolean;
  status: DesktopUpdaterStatus;
  currentVersion: string;
  latestVersion?: string;
  latestTag?: string;
  releaseNotes?: string;
  publishedAt?: string;
  releaseUrl: string;
  androidApk?: AndroidApkAsset;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  error?: string;
  checkedAt?: number;
  dismissedVersion?: string;
}

interface NativeAndroidUpdaterPlugin {
  canRequestPackageInstalls: () => Promise<{ allowed: boolean }>;
  openUnknownSourcesSettings: () => Promise<{ opened: boolean }>;
  downloadAndInstall: (opts: {
    url: string;
    fileName?: string;
    expectedSha256?: string;
  }) => Promise<{ status: 'permission-required' | 'installer-launched'; fileName: string; sha256?: string }>;
  installCachedApk: (opts: {
    fileName: string;
  }) => Promise<{ status: 'permission-required' | 'installer-launched'; fileName: string }>;
  addListener?: (
    eventName: 'downloadProgress',
    listener: (ev: { downloaded: number; total: number; percent: number }) => void
  ) => Promise<{ remove: () => Promise<void> }> | { remove: () => Promise<void> };
}

type TauriUpdateHandle = {
  version: string;
  currentVersion: string;
  date?: string;
  body?: string;
  downloadAndInstall: (
    onEvent?: (
      progress:
        | { event: 'Started'; data: { contentLength?: number } }
        | { event: 'Progress'; data: { chunkLength: number } }
        | { event: 'Finished' }
    ) => void
  ) => Promise<void>;
  close: () => Promise<void>;
};

export function isTauriDesktop(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    __TAURI_INTERNALS__?: unknown;
    __TAURI__?: unknown;
  };
  return Boolean(w.__TAURI_INTERNALS__ || w.__TAURI__);
}

function getAndroidUpdaterPlugin(): NativeAndroidUpdaterPlugin | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
      Plugins?: { NebulaLoomUpdater?: NativeAndroidUpdaterPlugin };
    };
  };
  if (w.Capacitor?.isNativePlatform?.() && w.Capacitor.getPlatform?.() === 'android') {
    return w.Capacitor.Plugins?.NebulaLoomUpdater ?? null;
  }
  return null;
}

export function isAndroidInAppUpdater(): boolean {
  return Boolean(getAndroidUpdaterPlugin());
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Extracts clean, user-readable bullet highlights from either a compact updater
 * `notes` string (`latest.json` / `mobile-latest.json`) or a full GitHub Release
 * Markdown body (ignoring download tables, code fences, and legacy boilerplate).
 */
export function parseReleaseNotesSummary(raw?: string | null): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const normalized = raw.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  // If this is a full GitHub Release body containing a dedicated What's New / 更新摘要 section, isolate it
  const lines = normalized.split('\n');
  let scoped = lines;
  const summaryHeaderIdx = lines.findIndex((line) =>
    /^#{2,4}\s+.*(what's new|release highlights|更新摘要|更新内容|更新日志|新版特性)/i.test(line.trim())
  );
  if (summaryHeaderIdx !== -1) {
    const slice: string[] = [];
    for (let i = summaryHeaderIdx + 1; i < lines.length; i++) {
      const t = lines[i]!.trim();
      if (/^#{1,3}\s+/.test(t)) break;
      slice.push(lines[i]!);
    }
    scoped = slice;
  }

  const results: string[] = [];
  let inCodeFence = false;
  for (const rawLine of scoped) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence || !trimmed) continue;
    // Skip markdown headings, tables, horizontal rules, blockquotes, and old generic boilerplate
    if (
      /^#{1,6}\s+/.test(trimmed) ||
      trimmed.startsWith('|') ||
      /^[-*_]{3,}$/.test(trimmed) ||
      trimmed.startsWith('>') ||
      /In-app desktop auto-update release\.\s*See GitHub Releases/i.test(trimmed)
    ) {
      continue;
    }

    const cleaned = trimmed
      .replace(/^[-*•·]\s+/, '')
      .replace(/^\d+[.)]\s+/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .trim();

    if (cleaned.length >= 2) {
      results.push(cleaned);
      if (results.length >= 10) break;
    }
  }
  return results;
}

let state: DesktopUpdaterState = {
  supported: isTauriDesktop() || isAndroidInAppUpdater(),
  platformKind: isTauriDesktop() ? 'desktop' : isAndroidInAppUpdater() ? 'android' : 'web',
  canInstallInApp: false,
  status: 'idle',
  currentVersion: CLIENT_VERSION,
  releaseUrl: GITHUB_RELEASES_URL,
  downloadedBytes: 0,
  totalBytes: 0,
  percent: 0,
};

let pendingUpdate: TauriUpdateHandle | null = null;
let inflightCheck: Promise<DesktopUpdaterState> | null = null;
const listeners = new Set<(next: DesktopUpdaterState) => void>();

function setState(patch: Partial<DesktopUpdaterState>): DesktopUpdaterState {
  state = { ...state, ...patch };
  for (const fn of listeners) {
    fn(state);
  }
  return state;
}

export function getDesktopUpdaterState(): DesktopUpdaterState {
  return state;
}

export function dismissDesktopUpdateBanner(): void {
  if (state.status === 'error') {
    setState({
      status: state.latestVersion && state.latestVersion !== CLIENT_VERSION ? 'available' : 'idle',
      dismissedVersion: state.latestVersion || CLIENT_VERSION,
    });
    return;
  }
  if (!state.latestVersion) return;
  setState({ dismissedVersion: state.latestVersion });
}

export function reopenDesktopUpdateBanner(): void {
  if (!state.latestVersion) return;
  setState({ dismissedVersion: undefined });
}

/**
 * Triggers a silent background update check if enough time has elapsed since the
 * last check (used on foreground resume, periodic polling, and server-recommended upgrades).
 */
export async function checkForClientUpdatesIfStale(
  minIntervalMs = 30 * 60_000,
  force = false
): Promise<DesktopUpdaterState> {
  if (!isTauriDesktop() && !isAndroidInAppUpdater()) return state;
  if (
    state.status === 'checking' ||
    state.status === 'downloading' ||
    state.status === 'installing' ||
    state.status === 'ready-to-relaunch'
  ) {
    return state;
  }
  if (!force && state.checkedAt && Date.now() - state.checkedAt < minIntervalMs) {
    return state;
  }
  return checkForClientUpdates({ silent: true });
}

async function releasePendingUpdate(): Promise<void> {
  if (!pendingUpdate) return;
  const prev = pendingUpdate;
  pendingUpdate = null;
  try {
    await prev.close();
  } catch {
    // ignore resource close failures
  }
}

/**
 * Checks for client updates.
 * - On Tauri Desktop: queries the signed `latest.json` endpoint via `@tauri-apps/plugin-updater`.
 *   If unavailable (e.g., an older release without `latest.json`), falls back to GitHub Releases API.
 * - On Web / Mobile: queries GitHub Releases API to report latest version & download link.
 */
export async function checkForClientUpdates(options?: {
  silent?: boolean;
}): Promise<DesktopUpdaterState> {
  const silent = Boolean(options?.silent);
  if (state.status === 'downloading' || state.status === 'installing' || state.status === 'ready-to-relaunch') {
    return state;
  }
  if (inflightCheck) return inflightCheck;

  inflightCheck = (async () => {
    const isDesktop = isTauriDesktop();
    const isAndroid = !isDesktop && isAndroidInAppUpdater();
    const supported = isDesktop || isAndroid;
    const platformKind: DesktopUpdaterState['platformKind'] = isDesktop
      ? 'desktop'
      : isAndroid
        ? 'android'
        : 'web';
    if (!silent) {
      setState({ supported, platformKind, status: 'checking', error: undefined });
    } else {
      setState({ supported, platformKind });
    }

    if (isDesktop) {
      try {
        const { check } = await import('@tauri-apps/plugin-updater');
        const update = (await check({ timeout: 15_000 })) as TauriUpdateHandle | null;
        await releasePendingUpdate();

        if (update) {
          pendingUpdate = update;
          const cleanVer = String(update.version || '').trim().replace(/^v/i, '');
          const tag = cleanVer ? `v${cleanVer}` : CLIENT_VERSION_TAG;
          return setState({
            supported: true,
            canInstallInApp: true,
            status: 'available',
            latestVersion: cleanVer || CLIENT_VERSION,
            latestTag: tag,
            releaseNotes: update.body || undefined,
            publishedAt: update.date || undefined,
            releaseUrl: `${GITHUB_RELEASES_URL}/tag/${tag}`,
            downloadedBytes: 0,
            totalBytes: 0,
            percent: 0,
            error: undefined,
            checkedAt: Date.now(),
            dismissedVersion: silent ? state.dismissedVersion : undefined,
          });
        }

        return setState({
          supported: true,
          canInstallInApp: false,
          status: 'up-to-date',
          latestVersion: CLIENT_VERSION,
          latestTag: CLIENT_VERSION_TAG,
          releaseNotes: undefined,
          error: undefined,
          checkedAt: Date.now(),
        });
      } catch (tauriErr) {
        // Fallback to GitHub Releases / mirror check so user still gets version info, release notes & download link
        try {
          const fallback = await checkLatestClientRelease();
          return setState({
            supported: true,
            canInstallInApp: false,
            status: fallback.hasUpdate ? 'available' : 'up-to-date',
            latestVersion: fallback.latestVersion,
            latestTag: fallback.latestTag,
            releaseNotes: fallback.releaseNotes,
            publishedAt: fallback.publishedAt,
            releaseUrl: fallback.releaseUrl,
            error: undefined,
            checkedAt: Date.now(),
            dismissedVersion: silent ? state.dismissedVersion : undefined,
          });
        } catch {
          if (silent) {
            return state;
          }
          const msg = tauriErr instanceof Error ? tauriErr.message : String(tauriErr);
          return setState({
            supported: true,
            canInstallInApp: false,
            status: 'error',
            error: msg,
            checkedAt: Date.now(),
          });
        }
      }
    }

    // Native Android Capacitor in-app updater OR Web / iOS Releases check
    try {
      const res = await checkLatestClientRelease();
      const canInstallAndroid = Boolean(isAndroid && res.hasUpdate && res.androidApk?.url);
      return setState({
        supported: isAndroid,
        platformKind,
        canInstallInApp: canInstallAndroid,
        status: res.hasUpdate ? 'available' : 'up-to-date',
        latestVersion: res.latestVersion,
        latestTag: res.latestTag,
        releaseNotes: res.releaseNotes,
        publishedAt: res.publishedAt,
        releaseUrl: res.releaseUrl,
        androidApk: res.androidApk,
        error: undefined,
        checkedAt: Date.now(),
        dismissedVersion: silent ? state.dismissedVersion : undefined,
      });
    } catch (err) {
      if (silent) return state;
      const msg = err instanceof Error ? err.message : String(err);
      return setState({
        supported: isAndroid,
        platformKind,
        canInstallInApp: false,
        status: 'error',
        error: msg,
        checkedAt: Date.now(),
      });
    }
  })().finally(() => {
    inflightCheck = null;
  });

  return inflightCheck;
}

/**
 * Downloads & installs the client update directly in-app:
 * - On Tauri Desktop: downloads Ed25519-signed bundle, verifies signature, and installs.
 * - On Android Capacitor: downloads signed APK in-app with progress bar, verifies SHA-256,
 *   requests Android "Install unknown apps" permission if needed, and launches native installer!
 */
export async function downloadAndInstallDesktopUpdate(): Promise<DesktopUpdaterState> {
  const androidPlugin = getAndroidUpdaterPlugin();
  if (androidPlugin) {
    let apk = state.androidApk;
    if (!apk?.url) {
      const checked = await checkForClientUpdates();
      apk = checked.androidApk;
      if (!apk?.url) {
        return setState({
          status: 'error',
          error: tl(
            '当前最新 Release 中未找到 Android APK 安装包，请稍后重试',
            'No Android APK asset found in the latest Release. Please try again later.'
          ),
        });
      }
    }

    setState({
      status: 'downloading',
      downloadedBytes: 0,
      totalBytes: apk.size ?? 0,
      percent: 0,
      error: undefined,
      dismissedVersion: undefined,
    });

    let listenerHandle: { remove: () => Promise<void> } | null = null;
    try {
      if (typeof androidPlugin.addListener === 'function') {
        listenerHandle = await androidPlugin.addListener('downloadProgress', (ev) => {
          setState({
            status: ev.percent >= 100 ? 'installing' : 'downloading',
            downloadedBytes: ev.downloaded ?? 0,
            totalBytes: ev.total || apk?.size || 0,
            percent: ev.percent ?? 0,
          });
        });
      }

      const res = await androidPlugin.downloadAndInstall({
        url: apk.url,
        fileName: apk.fileName,
        expectedSha256: apk.sha256,
      });

      return setState({
        status: res.status === 'permission-required' ? 'permission-required' : 'installer-launched',
        percent: 100,
        error: undefined,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return setState({
        status: 'error',
        error: msg,
      });
    } finally {
      if (listenerHandle) {
        try {
          void Promise.resolve(listenerHandle.remove?.()).catch(() => {});
        } catch {
          // ignore
        }
      }
    }
  }

  if (!isTauriDesktop()) {
    return setState({
      status: 'error',
      error: 'In-app installation is supported on NebulaLoom Desktop and Android clients.',
    });
  }

  if (!pendingUpdate) {
    const checked = await checkForClientUpdates();
    if (!pendingUpdate) {
      return checked;
    }
  }

  const handle = pendingUpdate;
  if (!handle) return state;

  let downloaded = 0;
  let total = 0;
  setState({
    status: 'downloading',
    downloadedBytes: 0,
    totalBytes: 0,
    percent: 0,
    error: undefined,
    dismissedVersion: undefined,
  });

  try {
    await handle.downloadAndInstall((event) => {
      if (event.event === 'Started') {
        total = event.data.contentLength ?? 0;
        setState({
          status: 'downloading',
          downloadedBytes: 0,
          totalBytes: total,
          percent: 0,
        });
      } else if (event.event === 'Progress') {
        downloaded += event.data.chunkLength;
        const pct = total > 0 ? Math.min(99, Math.round((downloaded / total) * 100)) : 0;
        setState({
          status: 'downloading',
          downloadedBytes: downloaded,
          totalBytes: total,
          percent: pct,
        });
      } else if (event.event === 'Finished') {
        setState({
          status: 'installing',
          downloadedBytes: total || downloaded,
          totalBytes: total || downloaded,
          percent: 100,
        });
      }
    });

    pendingUpdate = null;
    return setState({
      status: 'ready-to-relaunch',
      percent: 100,
      error: undefined,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return setState({
      status: 'error',
      error: msg,
    });
  }
}

/**
 * Launches Android's native package installer for an already-downloaded APK in app cache
 * (used right after user grants "Allow from this source" or taps "Reopen Installer").
 */
export async function installCachedAndroidUpdate(): Promise<DesktopUpdaterState> {
  const androidPlugin = getAndroidUpdaterPlugin();
  const fileName = state.androidApk?.fileName;
  if (!androidPlugin || !fileName) {
    return downloadAndInstallDesktopUpdate();
  }
  try {
    const res = await androidPlugin.installCachedApk({ fileName });
    return setState({
      status: res.status === 'permission-required' ? 'permission-required' : 'installer-launched',
      error: undefined,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return setState({ status: 'error', error: msg });
  }
}

/**
 * Called when Android app returns to foreground after visiting Unknown Sources settings:
 * if user granted permission, immediately launches the cached APK installer!
 */
export async function resumePendingAndroidInstallIfAllowed(): Promise<void> {
  if (state.platformKind !== 'android' || state.status !== 'permission-required') return;
  const androidPlugin = getAndroidUpdaterPlugin();
  if (!androidPlugin) return;
  try {
    const perm = await androidPlugin.canRequestPackageInstalls();
    if (perm.allowed) {
      await installCachedAndroidUpdate();
    }
  } catch {
    // ignore
  }
}

/**
 * Restarts the desktop application into the newly installed version.
 */
export async function relaunchDesktopApp(): Promise<void> {
  if (!isTauriDesktop()) return;
  const { relaunch } = await import('@tauri-apps/plugin-process');
  await relaunch();
}

export function useDesktopUpdater(): DesktopUpdaterState {
  const [snap, setSnap] = useState<DesktopUpdaterState>(() => getDesktopUpdaterState());
  useEffect(() => {
    listeners.add(setSnap);
    setSnap(getDesktopUpdaterState());
    return () => {
      listeners.delete(setSnap);
    };
  }, []);
  return snap;
}
