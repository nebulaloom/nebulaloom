import {
  getActiveServerProfile,
  getActiveServerUrl,
  isNativeClient,
  saveServerProfile,
} from './server-connection';

declare const __NEBULALOOM_APP_VERSION__: string | undefined;
declare const __NEBULALOOM_BUILD_COMMIT__: string | undefined;
declare const __NEBULALOOM_BUILD_TIME__: string | undefined;

export const CLIENT_VERSION: string =
  typeof __NEBULALOOM_APP_VERSION__ === 'string' && __NEBULALOOM_APP_VERSION__.trim()
    ? __NEBULALOOM_APP_VERSION__.trim().replace(/^v/i, '')
    : '0.1.11';

export const CLIENT_VERSION_TAG = `v${CLIENT_VERSION}`;

export const CLIENT_COMMIT: string =
  typeof __NEBULALOOM_BUILD_COMMIT__ === 'string' && __NEBULALOOM_BUILD_COMMIT__.trim()
    ? __NEBULALOOM_BUILD_COMMIT__.trim()
    : 'dev';

export const CLIENT_BUILD_TIME: string =
  typeof __NEBULALOOM_BUILD_TIME__ === 'string' && __NEBULALOOM_BUILD_TIME__.trim()
    ? __NEBULALOOM_BUILD_TIME__.trim()
    : '';

export const GITHUB_RELEASES_URL = 'https://github.com/nebulaloom/nebulaloom/releases';
export const GITHUB_DESKTOP_MANIFEST_URL =
  'https://github.com/nebulaloom/nebulaloom/releases/latest/download/latest.json';
const GITHUB_LATEST_RELEASE_API = 'https://api.github.com/repos/nebulaloom/nebulaloom/releases/latest';
const GITHUB_MOBILE_MANIFEST_URL =
  'https://github.com/nebulaloom/nebulaloom/releases/latest/download/mobile-latest.json';

let activeServerClientUpdateBaseUrl: string | null = null;

function normalizeHttpBaseUrl(url: string | null | undefined): string | null {
  const cleaned = typeof url === 'string' ? url.trim().replace(/\/+$/, '') : '';
  return /^https?:\/\//i.test(cleaned) ? cleaned : null;
}

export function setServerClientUpdateBaseUrl(url: string | null | undefined): void {
  const normalized = normalizeHttpBaseUrl(url);
  activeServerClientUpdateBaseUrl = normalized;
  // Also persist onto the active server profile so pre-login / cold-start checks know the mirror immediately
  const activeProfile = getActiveServerProfile();
  if (activeProfile && activeProfile.clientUpdateBaseUrl !== normalized) {
    try {
      saveServerProfile({
        id: activeProfile.id,
        url: activeProfile.url,
        clientUpdateBaseUrl: normalized,
      });
    } catch {
      // ignore storage errors
    }
  }
}

export function getServerClientUpdateBaseUrl(): string | null {
  if (activeServerClientUpdateBaseUrl) return activeServerClientUpdateBaseUrl;
  const fromProfile = normalizeHttpBaseUrl(getActiveServerProfile()?.clientUpdateBaseUrl);
  if (fromProfile) {
    activeServerClientUpdateBaseUrl = fromProfile;
    return fromProfile;
  }
  return null;
}

/**
 * Returns the best reachable manual download URL: prefers the connected server's
 * self-hosted update mirror (e.g. `https://openloom.tytalk.cn/updates/`) over
 * GitHub Releases so users in restricted networks always get a working link.
 */
export function getPreferredManualDownloadUrl(overrideBaseUrl?: string | null): string {
  const base = normalizeHttpBaseUrl(overrideBaseUrl) ?? getServerClientUpdateBaseUrl();
  return base ? `${base}/` : GITHUB_RELEASES_URL;
}

/**
 * Builds the ordered Tauri Desktop updater manifest endpoint list:
 * 1. Connected server's advertised `clientUpdateBaseUrl/latest.json` (primary)
 * 2. GitHub Releases `latest.json` (fallback only)
 */
export function resolveDesktopUpdaterEndpoints(overrideBaseUrl?: string | null): string[] {
  const endpoints: string[] = [];
  const customBase = normalizeHttpBaseUrl(overrideBaseUrl) ?? getServerClientUpdateBaseUrl();
  if (customBase) {
    const mirrorEndpoint = customBase.endsWith('.json') ? customBase : `${customBase}/latest.json`;
    endpoints.push(mirrorEndpoint);
  }
  if (!endpoints.includes(GITHUB_DESKTOP_MANIFEST_URL)) {
    endpoints.push(GITHUB_DESKTOP_MANIFEST_URL);
  }
  return endpoints;
}

export type ClientUpdateErrorKind =
  | 'timeout'
  | 'offline'
  | 'unreachable'
  | 'http'
  | 'install'
  | 'unknown';

export interface ClassifiedClientUpdateError {
  kind: ClientUpdateErrorKind;
  isNetworkIssue: boolean;
  messageZh: string;
  messageEn: string;
  manualDownloadUrl: string;
  rawMessage: string;
}

export class ClientUpdateError extends Error {
  readonly kind: ClientUpdateErrorKind;
  readonly isNetworkIssue: boolean;
  readonly messageZh: string;
  readonly messageEn: string;
  readonly manualDownloadUrl: string;
  readonly rawMessage: string;

  constructor(info: ClassifiedClientUpdateError) {
    super(info.messageZh);
    this.name = 'ClientUpdateError';
    this.kind = info.kind;
    this.isNetworkIssue = info.isNetworkIssue;
    this.messageZh = info.messageZh;
    this.messageEn = info.messageEn;
    this.manualDownloadUrl = info.manualDownloadUrl;
    this.rawMessage = info.rawMessage;
  }
}

/**
 * Translates raw AbortError / Timeout / Network / reqwest / HTTP exceptions into
 * clear user-facing bilingual copy so raw strings like
 * `"signal is aborted without reason"` or `"Failed to fetch"` never leak to UI.
 */
export function classifyClientUpdateError(
  err: unknown,
  options?: {
    manualDownloadUrl?: string | null;
    phase?: 'check' | 'download';
    isOffline?: boolean;
  }
): ClassifiedClientUpdateError {
  const manualDownloadUrl =
    normalizeHttpBaseUrl(options?.manualDownloadUrl)
      ? String(options?.manualDownloadUrl)
      : getPreferredManualDownloadUrl();

  if (err instanceof ClientUpdateError) {
    return {
      kind: err.kind,
      isNetworkIssue: err.isNetworkIssue,
      messageZh: err.messageZh,
      messageEn: err.messageEn,
      manualDownloadUrl: err.manualDownloadUrl || manualDownloadUrl,
      rawMessage: err.rawMessage,
    };
  }

  const phase = options?.phase ?? 'check';
  const name = err instanceof Error ? err.name : '';
  const rawMessage = err instanceof Error ? err.message : String(err ?? '');
  const lower = `${name} ${rawMessage}`.toLowerCase();
  const offline =
    options?.isOffline ?? (typeof navigator !== 'undefined' && navigator.onLine === false);

  const isTimeout =
    name === 'AbortError' ||
    name === 'TimeoutError' ||
    /signal is aborted|aborted without reason|the operation was aborted|aborted|timed?\s*out|timeout|deadline exceeded|etimedout|sockettimeoutexception/i.test(
      lower
    );

  if (isTimeout) {
    return {
      kind: 'timeout',
      isNetworkIssue: true,
      messageZh:
        phase === 'download'
          ? '下载更新超时（暂时无法连接更新源），可手动下载'
          : '检查更新超时（暂时无法连接更新源），可手动下载',
      messageEn:
        phase === 'download'
          ? 'Update download timed out (update source temporarily unreachable). You can download manually.'
          : 'Update check timed out (update source temporarily unreachable). You can download manually.',
      manualDownloadUrl,
      rawMessage,
    };
  }

  if (offline) {
    return {
      kind: 'offline',
      isNetworkIssue: true,
      messageZh:
        phase === 'download'
          ? '当前网络已断开，无法下载更新包，联网后可重试或手动下载'
          : '当前网络已断开，无法连接更新源，联网后可重试或手动下载',
      messageEn:
        phase === 'download'
          ? 'You appear to be offline. Reconnect to download the update or download manually.'
          : 'You appear to be offline. Reconnect to check for updates or download manually.',
      manualDownloadUrl,
      rawMessage,
    };
  }

  const isNetworkUnreachable =
    /failed to fetch|load failed|networkerror|network request failed|err_internet_disconnected|err_name_not_resolved|err_connection|err_network|econnrefused|econnreset|enotfound|enetunreach|ehostunreach|unknownhost|connectexception|socketexception|ssl|tls|dns|error sending request|cannot connect|unreachable|client error \(connect\)/i.test(
      lower
    );

  if (isNetworkUnreachable) {
    return {
      kind: 'unreachable',
      isNetworkIssue: true,
      messageZh:
        phase === 'download'
          ? '暂时无法连接更新源（网络不可达），可稍后重试或手动下载'
          : '网络不可达（暂时无法连接更新源），可重试或手动下载',
      messageEn:
        phase === 'download'
          ? 'Cannot reach the update source (network unreachable). Retry later or download manually.'
          : 'Network unreachable (cannot connect to the update source). Retry or download manually.',
      manualDownloadUrl,
      rawMessage,
    };
  }

  const isHttpError =
    /\bhttp\s*(4\d\d|5\d\d)\b|status\s*(4\d\d|5\d\d)|unexpected status|could not fetch a valid release json|github api http/i.test(
      lower
    );

  if (isHttpError) {
    return {
      kind: 'http',
      isNetworkIssue: true,
      messageZh:
        phase === 'download'
          ? '更新源返回异常，暂时无法下载安装包，可手动下载'
          : '更新源暂时不可用，请稍后重试或手动下载',
      messageEn:
        phase === 'download'
          ? 'Update source returned an error while downloading. Please try manual download.'
          : 'Update source is temporarily unavailable. Please retry later or download manually.',
      manualDownloadUrl,
      rawMessage,
    };
  }

  // Non-network installation/verification errors (e.g., SHA-256 mismatch, signature invalid)
  const cleanDetail = rawMessage.trim();
  const hasChinese = /[\u4e00-\u9fa5]/.test(cleanDetail);
  return {
    kind: phase === 'download' ? 'install' : 'unknown',
    isNetworkIssue: false,
    messageZh: hasChinese
      ? cleanDetail
      : phase === 'download'
        ? `更新安装失败，请重试或手动下载${cleanDetail ? `（${cleanDetail}）` : ''}`
        : `检查更新失败，请重试或手动下载${cleanDetail ? `（${cleanDetail}）` : ''}`,
    messageEn:
      cleanDetail ||
      (phase === 'download'
        ? 'Failed to install update. Please retry or download manually.'
        : 'Failed to check for updates. Please retry or download manually.'),
    manualDownloadUrl,
    rawMessage,
  };
}

export type ClientServerCompatibilityTier =
  | 'incompatible_too_old'
  | 'update_recommended'
  | 'server_older'
  | 'compatible';

export interface ServerCompatibilityResult {
  tier: ClientServerCompatibilityTier;
  clientVersion: string;
  coreVersion: string;
  minClientVersion: string;
  recommendedClientVersion: string;
  protocolVersion: number;
}

export function evaluateServerClientCompatibility(
  serverMeta: {
    coreVersion?: string;
    version?: string;
    protocolVersion?: number;
    minClientVersion?: string;
    recommendedClientVersion?: string;
  } | null | undefined,
  clientVersion: string = CLIENT_VERSION
): ServerCompatibilityResult {
  const coreVersion = String(serverMeta?.coreVersion || serverMeta?.version || clientVersion)
    .trim()
    .replace(/^v/i, '');
  const minClientVersion = String(serverMeta?.minClientVersion || '0.1.0')
    .trim()
    .replace(/^v/i, '');
  const recommendedClientVersion = String(serverMeta?.recommendedClientVersion || coreVersion)
    .trim()
    .replace(/^v/i, '');
  const protocolVersion = Number(serverMeta?.protocolVersion ?? 2) || 2;

  let tier: ClientServerCompatibilityTier = 'compatible';
  if (compareSemver(clientVersion, minClientVersion) < 0) {
    tier = 'incompatible_too_old';
  } else if (compareSemver(clientVersion, recommendedClientVersion) < 0) {
    tier = 'update_recommended';
  } else if (compareSemver(clientVersion, coreVersion) > 0) {
    tier = 'server_older';
  }

  return {
    tier,
    clientVersion,
    coreVersion,
    minClientVersion,
    recommendedClientVersion,
    protocolVersion,
  };
}

export function detectClientPlatform(locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  if (typeof window === 'undefined') return 'Web';
  const w = window as unknown as {
    __TAURI_INTERNALS__?: unknown;
    __TAURI__?: unknown;
    Capacitor?: { getPlatform?: () => string; isNativePlatform?: () => boolean };
  };
  const ua = navigator.userAgent || '';
  const isTauri = Boolean(w.__TAURI_INTERNALS__ || w.__TAURI__);
  if (isTauri) {
    if (/Mac|Darwin/i.test(ua)) return locale === 'en' ? 'macOS Desktop' : 'macOS 桌面端';
    if (/Win/i.test(ua)) return locale === 'en' ? 'Windows Desktop' : 'Windows 桌面端';
    if (/Linux/i.test(ua)) return locale === 'en' ? 'Linux Desktop' : 'Linux 桌面端';
    return locale === 'en' ? 'Desktop Client' : '桌面客户端';
  }
  if (w.Capacitor?.isNativePlatform?.()) {
    const plat = w.Capacitor.getPlatform?.();
    if (plat === 'ios') return locale === 'en' ? 'iOS App' : 'iOS 客户端';
    if (plat === 'android') return locale === 'en' ? 'Android App' : 'Android 客户端';
    return locale === 'en' ? 'Mobile App' : '移动端 App';
  }
  if (isNativeClient()) {
    return locale === 'en' ? 'Native Client' : '原生客户端';
  }
  return locale === 'en' ? 'Web Client' : 'Web 浏览器端';
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]!
      .split('.')
      .map((n) => Number.parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export interface AndroidApkAsset {
  fileName: string;
  url: string;
  size?: number;
  sha256?: string;
}

export interface ClientUpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  latestTag: string;
  hasUpdate: boolean;
  releaseUrl: string;
  releaseNotes?: string;
  publishedAt?: string;
  androidApk?: AndroidApkAsset;
  source?: 'mirror' | 'github';
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    try {
      controller.abort(new DOMException('Request timed out', 'AbortError'));
    } catch {
      controller.abort();
    }
  }, timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (timedOut) {
      const timeoutErr = new Error(`Request timed out after ${timeoutMs}ms`);
      timeoutErr.name = 'AbortError';
      throw timeoutErr;
    }
    throw err;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/**
 * Discovers `clientUpdateBaseUrl` from the currently selected server's `/api/health`
 * if bootstrap hasn't populated it yet (e.g. user taps "Check Update" on the login screen).
 */
export async function discoverServerClientUpdateBaseUrl(
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 3_000
): Promise<string | null> {
  const existing = getServerClientUpdateBaseUrl();
  if (existing) return existing;

  const activeServer = getActiveServerUrl();
  const originFallback =
    !activeServer && typeof window !== 'undefined' && /^https?:$/i.test(window.location?.protocol ?? '')
      ? window.location.origin
      : '';
  const targetBase = activeServer || originFallback;
  if (!targetBase) return null;

  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      `${targetBase.replace(/\/+$/, '')}/api/health`,
      { headers: { Accept: 'application/json' } },
      timeoutMs
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { clientUpdateBaseUrl?: string | null };
    const discovered = normalizeHttpBaseUrl(json?.clientUpdateBaseUrl);
    if (discovered) {
      setServerClientUpdateBaseUrl(discovered);
      return discovered;
    }
  } catch {
    // ignore discovery failure; fall through to configured fallbacks
  }
  return null;
}

function parseManifestResult(
  m: {
    version?: string;
    tag?: string;
    notes?: string;
    pub_date?: string;
    releaseUrl?: string;
    android?: AndroidApkAsset;
  },
  fallbackReleaseUrl: string,
  source: 'mirror' | 'github',
  currentVersion: string
): ClientUpdateCheckResult {
  const latestVersion = String(m.version || m.tag || currentVersion)
    .trim()
    .replace(/^v/i, '');
  const latestTag = m.tag?.trim() || `v${latestVersion}`;
  return {
    currentVersion,
    latestVersion,
    latestTag,
    hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
    releaseUrl: m.releaseUrl?.trim() || fallbackReleaseUrl,
    releaseNotes: m.notes,
    publishedAt: m.pub_date,
    androidApk: m.android?.url ? m.android : undefined,
    source,
  };
}

export async function checkLatestClientRelease(options?: {
  clientUpdateBaseUrl?: string | null;
  currentVersion?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  allowGitHubFallback?: boolean;
}): Promise<ClientUpdateCheckResult> {
  const fetchImpl = options?.fetchFn ?? fetch;
  const currentVersion = (options?.currentVersion || CLIENT_VERSION).trim().replace(/^v/i, '');
  const perRequestTimeoutMs = Math.max(1_500, options?.timeoutMs ?? 6_000);
  const allowGitHubFallback = options?.allowGitHubFallback ?? true;

  let customBase =
    normalizeHttpBaseUrl(options?.clientUpdateBaseUrl) ?? getServerClientUpdateBaseUrl();
  if (!customBase && options?.clientUpdateBaseUrl === undefined) {
    customBase = await discoverServerClientUpdateBaseUrl(fetchImpl, Math.min(3_000, perRequestTimeoutMs));
  }

  const manualDownloadUrl = customBase ? `${customBase}/` : GITHUB_RELEASES_URL;

  const nativeUpdater =
    typeof window !== 'undefined'
      ? (
          window as unknown as {
            Capacitor?: {
              isNativePlatform?: () => boolean;
              getPlatform?: () => string;
              Plugins?: {
                NebulaLoomUpdater?: {
                  fetchJson?: (opts: { url: string; timeoutMs?: number }) => Promise<{ body?: string }>;
                };
              };
            };
          }
        ).Capacitor
      : undefined;
  const nativeFetchJson =
    nativeUpdater?.isNativePlatform?.() && nativeUpdater.getPlatform?.() === 'android'
      ? nativeUpdater.Plugins?.NebulaLoomUpdater?.fetchJson
      : undefined;

  let lastError: unknown = null;

  // 1. Primary: Connected server's self-hosted update mirror (`NEBULALOOM_CLIENT_UPDATE_BASE_URL`)
  if (customBase) {
    for (const manifestFile of ['mobile-latest.json', 'latest.json']) {
      const mirrorUrl = `${customBase}/${manifestFile}`;
      try {
        const mirrorRes = await fetchWithTimeout(
          fetchImpl,
          mirrorUrl,
          { headers: { Accept: 'application/json' }, cache: 'no-store' },
          perRequestTimeoutMs
        );
        if (mirrorRes.ok) {
          const m = (await mirrorRes.json()) as {
            version?: string;
            tag?: string;
            notes?: string;
            pub_date?: string;
            releaseUrl?: string;
            android?: AndroidApkAsset;
          };
          return parseManifestResult(m, `${customBase}/`, 'mirror', currentVersion);
        }
        lastError = new Error(`Mirror HTTP ${mirrorRes.status}`);
      } catch (err) {
        lastError = err;
        // On Android native WebView, also retry via Java native HTTP if WebView fetch failed
        if (typeof nativeFetchJson === 'function') {
          try {
            const raw = await nativeFetchJson({ url: mirrorUrl, timeoutMs: perRequestTimeoutMs });
            if (raw?.body) {
              const m = JSON.parse(raw.body) as {
                version?: string;
                tag?: string;
                notes?: string;
                pub_date?: string;
                releaseUrl?: string;
                android?: AndroidApkAsset;
              };
              return parseManifestResult(m, `${customBase}/`, 'mirror', currentVersion);
            }
          } catch (nativeErr) {
            lastError = nativeErr;
          }
        }
      }
    }
  }

  if (!allowGitHubFallback) {
    throw new ClientUpdateError(
      classifyClientUpdateError(lastError ?? new Error('Mirror unreachable'), {
        manualDownloadUrl,
        phase: 'check',
      })
    );
  }

  // 2. Fallback A: GitHub Releases REST API (`api.github.com` is often reachable even when `github.com` is blocked)
  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      GITHUB_LATEST_RELEASE_API,
      { headers: { Accept: 'application/vnd.github+json' } },
      perRequestTimeoutMs
    );
    if (res.ok) {
      const data = (await res.json()) as {
        tag_name?: string;
        html_url?: string;
        body?: string;
        published_at?: string;
        assets?: Array<{ name?: string; browser_download_url?: string; size?: number }>;
      };
      const latestTag = String(data.tag_name || `v${currentVersion}`).trim();
      const latestVersion = latestTag.replace(/^v/i, '');
      const apk = (data.assets ?? []).find(
        (a) => typeof a.name === 'string' && a.name.toLowerCase().endsWith('.apk') && a.browser_download_url
      );
      return {
        currentVersion,
        latestVersion,
        latestTag,
        hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
        releaseUrl: customBase ? `${customBase}/` : data.html_url || `${GITHUB_RELEASES_URL}/tag/${latestTag}`,
        releaseNotes: data.body,
        publishedAt: data.published_at,
        androidApk: apk?.browser_download_url
          ? {
              fileName: apk.name || `NebulaLoom-${latestTag}-android.apk`,
              url: apk.browser_download_url,
              size: apk.size,
            }
          : undefined,
        source: 'github',
      };
    }
    lastError = new Error(`GitHub API HTTP ${res.status}`);
  } catch (err) {
    lastError = err;
  }

  // 3. Fallback B (Android native): static `mobile-latest.json` on GitHub Releases (with bounded timeout)
  if (typeof nativeFetchJson === 'function') {
    try {
      const raw = await nativeFetchJson({
        url: GITHUB_MOBILE_MANIFEST_URL,
        timeoutMs: perRequestTimeoutMs,
      });
      if (raw?.body) {
        const m = JSON.parse(raw.body) as {
          version?: string;
          tag?: string;
          notes?: string;
          pub_date?: string;
          android?: AndroidApkAsset;
        };
        const tag = m.tag?.trim() || `v${String(m.version || currentVersion).trim().replace(/^v/i, '')}`;
        return parseManifestResult(
          m,
          customBase ? `${customBase}/` : `${GITHUB_RELEASES_URL}/tag/${tag}`,
          'github',
          currentVersion
        );
      }
    } catch (err) {
      lastError = err;
    }
  }

  throw new ClientUpdateError(
    classifyClientUpdateError(lastError ?? new Error('Unable to reach update source'), {
      manualDownloadUrl,
      phase: 'check',
    })
  );
}
