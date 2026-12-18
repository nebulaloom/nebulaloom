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

export interface ServerClientUpdateSources {
  clientUpdateBaseUrl?: string | null;
  clientUpdateCdnBaseUrl?: string | null;
  clientUpdateMirrorBaseUrl?: string | null;
  clientUpdateBaseUrls?: string[] | null;
}

let activeServerClientUpdateBaseUrl: string | null = null;
let activeServerClientUpdateCdnBaseUrl: string | null = null;
let activeServerClientUpdateBaseUrls: string[] = [];

function normalizeHttpBaseUrl(url: string | null | undefined): string | null {
  const cleaned = typeof url === 'string' ? url.trim().replace(/\/+$/, '') : '';
  return /^https?:\/\//i.test(cleaned) ? cleaned : null;
}

function normalizeHttpBaseUrlList(urls: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  for (const raw of urls) {
    const n = normalizeHttpBaseUrl(raw);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

export function setServerClientUpdateSources(
  sources: ServerClientUpdateSources | null | undefined
): void {
  const cdn = normalizeHttpBaseUrl(sources?.clientUpdateCdnBaseUrl);
  const mirror = normalizeHttpBaseUrl(sources?.clientUpdateMirrorBaseUrl);
  const primary = normalizeHttpBaseUrl(sources?.clientUpdateBaseUrl);
  const ordered = normalizeHttpBaseUrlList([
    cdn,
    ...(Array.isArray(sources?.clientUpdateBaseUrls) ? sources!.clientUpdateBaseUrls! : []),
    primary,
    mirror,
  ]);
  activeServerClientUpdateCdnBaseUrl = cdn;
  activeServerClientUpdateBaseUrls = ordered;
  activeServerClientUpdateBaseUrl = ordered[0] ?? null;

  // Also persist onto the active server profile so pre-login / cold-start checks know CDN + mirror immediately
  const activeProfile = getActiveServerProfile();
  if (activeProfile) {
    const prevUrls = activeProfile.clientUpdateBaseUrls ?? [];
    const urlsChanged =
      prevUrls.length !== ordered.length || prevUrls.some((u, i) => u !== ordered[i]);
    if (activeProfile.clientUpdateBaseUrl !== activeServerClientUpdateBaseUrl || urlsChanged) {
      try {
        saveServerProfile({
          id: activeProfile.id,
          url: activeProfile.url,
          clientUpdateBaseUrl: activeServerClientUpdateBaseUrl,
          clientUpdateBaseUrls: ordered,
        });
      } catch {
        // ignore storage errors
      }
    }
  }
}

export function setServerClientUpdateBaseUrl(url: string | null | undefined): void {
  const normalized = normalizeHttpBaseUrl(url);
  setServerClientUpdateSources(
    normalized ? { clientUpdateBaseUrl: normalized, clientUpdateBaseUrls: [normalized] } : null
  );
}

export function getServerClientUpdateBaseUrls(): string[] {
  if (activeServerClientUpdateBaseUrls.length > 0) {
    return [...activeServerClientUpdateBaseUrls];
  }
  const profile = getActiveServerProfile();
  const fromProfile = normalizeHttpBaseUrlList([
    ...(profile?.clientUpdateBaseUrls ?? []),
    profile?.clientUpdateBaseUrl,
  ]);
  if (fromProfile.length > 0) {
    activeServerClientUpdateBaseUrls = fromProfile;
    activeServerClientUpdateBaseUrl = fromProfile[0] ?? null;
    return [...fromProfile];
  }
  return activeServerClientUpdateBaseUrl ? [activeServerClientUpdateBaseUrl] : [];
}

export function getServerClientUpdateBaseUrl(): string | null {
  return getServerClientUpdateBaseUrls()[0] ?? null;
}

/**
 * Returns the best reachable manual download URL: prefers the connected server's
 * configured CDN or self-hosted update mirror over GitHub Releases.
 */
export function getPreferredManualDownloadUrl(overrideBaseUrl?: string | null): string {
  const base = normalizeHttpBaseUrl(overrideBaseUrl) ?? getServerClientUpdateBaseUrl();
  return base ? `${base}/` : GITHUB_RELEASES_URL;
}

/**
 * Builds the ordered Tauri Desktop updater manifest endpoint list:
 * 1. Switchable CDN (`NEBULALOOM_UPDATE_CDN_BASE/latest.json`) when configured
 * 2. Connected server's self-hosted `/updates/latest.json` (`?source=origin` when falling back from CDN)
 * 3. GitHub Releases `latest.json` (fallback only)
 */
export function resolveDesktopUpdaterEndpoints(
  override?: string | string[] | null
): string[] {
  const endpoints: string[] = [];
  const serverBases = Array.isArray(override)
    ? normalizeHttpBaseUrlList(override)
    : override !== undefined
      ? normalizeHttpBaseUrlList([override])
      : getServerClientUpdateBaseUrls();

  serverBases.forEach((base, idx) => {
    const manifestUrl = base.endsWith('.json') ? base : `${base}/latest.json`;
    // When falling back from a primary CDN (idx > 0) to self-hosted origin /updates,
    // request `?source=origin` so binary URLs inside latest.json point directly to origin instead of the failed CDN.
    const finalUrl =
      idx > 0 && !manifestUrl.includes('?') ? `${manifestUrl}?source=origin` : manifestUrl;
    if (!endpoints.includes(finalUrl)) {
      endpoints.push(finalUrl);
    }
  });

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

export function detectClientPlatform(locale: string = 'zh-CN'): string {
  if (typeof window === 'undefined') return 'Web';
  const isZh = locale === 'zh-CN' || locale === 'zh-TW';
  const w = window as unknown as {
    __TAURI_INTERNALS__?: unknown;
    __TAURI__?: unknown;
    Capacitor?: { getPlatform?: () => string; isNativePlatform?: () => boolean };
  };
  const ua = navigator.userAgent || '';
  const isTauri = Boolean(w.__TAURI_INTERNALS__ || w.__TAURI__);
  if (isTauri) {
    if (/Mac|Darwin/i.test(ua)) return isZh ? (locale === 'zh-TW' ? 'macOS 桌面端' : 'macOS 桌面端') : 'macOS Desktop';
    if (/Win/i.test(ua)) return isZh ? 'Windows 桌面端' : 'Windows Desktop';
    if (/Linux/i.test(ua)) return isZh ? 'Linux 桌面端' : 'Linux Desktop';
    return isZh ? (locale === 'zh-TW' ? '桌面用戶端' : '桌面客户端') : 'Desktop Client';
  }
  if (w.Capacitor?.isNativePlatform?.()) {
    const plat = w.Capacitor.getPlatform?.();
    if (plat === 'ios') return isZh ? (locale === 'zh-TW' ? 'iOS 用戶端' : 'iOS 客户端') : 'iOS App';
    if (plat === 'android') return isZh ? (locale === 'zh-TW' ? 'Android 用戶端' : 'Android 客户端') : 'Android App';
    return isZh ? (locale === 'zh-TW' ? '行動端 App' : '移动端 App') : 'Mobile App';
  }
  if (isNativeClient()) {
    return isZh ? (locale === 'zh-TW' ? '原生用戶端' : '原生客户端') : 'Native Client';
  }
  return isZh ? (locale === 'zh-TW' ? 'Web 瀏覽器端' : 'Web 浏览器端') : 'Web Client';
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
  channel?: string;
  versionCode?: number;
}

export function isVerifiedDirectApk(apk: AndroidApkAsset | undefined, tag: string): boolean {
  if (!apk || (apk.channel !== undefined && apk.channel !== 'direct') ||
      !/^v\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(tag) || apk.fileName !== `NebulaLoom-${tag}-android.apk` ||
      !Number.isSafeInteger(apk.size) || !(Number(apk.size) > 0) || !/^[0-9a-f]{64}$/i.test(apk.sha256 ?? '')) return false;
  try {
    const url = new URL(apk.url);
    return ['https:', 'http:'].includes(url.protocol) && url.pathname.endsWith(`/${apk.fileName}`);
  } catch { return false; }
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
  source?: 'cdn' | 'mirror' | 'github';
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
 * Discovers ordered update mirror base URLs (`[CDN, /updates]`) from the currently
 * selected server's `/api/health` if bootstrap hasn't populated them yet.
 */
export async function discoverServerClientUpdateBaseUrls(
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 3_000
): Promise<string[]> {
  const existing = getServerClientUpdateBaseUrls();
  if (existing.length > 0) return existing;

  const activeServer = getActiveServerUrl();
  const originFallback =
    !activeServer && typeof window !== 'undefined' && /^https?:$/i.test(window.location?.protocol ?? '')
      ? window.location.origin
      : '';
  const targetBase = activeServer || originFallback;
  if (!targetBase) return [];

  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      `${targetBase.replace(/\/+$/, '')}/api/health`,
      { headers: { Accept: 'application/json' } },
      timeoutMs
    );
    if (!res.ok) return [];
    const json = (await res.json()) as ServerClientUpdateSources;
    setServerClientUpdateSources(json);
    return getServerClientUpdateBaseUrls();
  } catch {
    // ignore discovery failure; fall through to configured fallbacks
  }
  return [];
}

export async function discoverServerClientUpdateBaseUrl(
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 3_000
): Promise<string | null> {
  const urls = await discoverServerClientUpdateBaseUrls(fetchImpl, timeoutMs);
  return urls[0] ?? null;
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
  source: 'cdn' | 'mirror' | 'github',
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
  clientUpdateBaseUrls?: string[] | null;
  currentVersion?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  allowGitHubFallback?: boolean;
}): Promise<ClientUpdateCheckResult> {
  const fetchImpl = options?.fetchFn ?? fetch;
  const currentVersion = (options?.currentVersion || CLIENT_VERSION).trim().replace(/^v/i, '');
  const perRequestTimeoutMs = Math.max(1_500, options?.timeoutMs ?? 6_000);
  const allowGitHubFallback = options?.allowGitHubFallback ?? true;

  let serverBases: string[] = [];
  if (Array.isArray(options?.clientUpdateBaseUrls)) {
    serverBases = normalizeHttpBaseUrlList([
      ...options.clientUpdateBaseUrls,
      options.clientUpdateBaseUrl,
    ]);
  } else if (options?.clientUpdateBaseUrl !== undefined) {
    serverBases = normalizeHttpBaseUrlList([options.clientUpdateBaseUrl]);
  } else {
    serverBases = getServerClientUpdateBaseUrls();
    if (serverBases.length === 0) {
      serverBases = await discoverServerClientUpdateBaseUrls(
        fetchImpl,
        Math.min(3_000, perRequestTimeoutMs)
      );
    }
  }

  const primaryBase = serverBases[0] ?? null;
  const fallbackManualBase = serverBases[serverBases.length - 1] ?? primaryBase;
  const manualDownloadUrl = fallbackManualBase ? `${fallbackManualBase}/` : GITHUB_RELEASES_URL;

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
  const direct = Boolean(nativeUpdater?.isNativePlatform?.() && nativeUpdater.getPlatform?.() === 'android'
    && nativeUpdater.Plugins?.NebulaLoomUpdater);
  const validate = (result: ClientUpdateCheckResult) => {
    if (direct && (result.latestTag !== `v${result.latestVersion}` || !isVerifiedDirectApk(result.androidApk, result.latestTag))) {
      throw new Error('Missing or invalid signed APK metadata');
    }
    return result;
  };

  let lastError: unknown = null;

  // 1. Ordered Server Update Sources:
  //    Tier 1: Switchable CDN (`NEBULALOOM_UPDATE_CDN_BASE`) when configured
  //    Tier 2: Connected server's self-hosted `/updates` mirror (uses `?source=origin` when falling back from CDN)
  for (let idx = 0; idx < serverBases.length; idx++) {
    const base = serverBases[idx]!;
    const isOriginFallback = idx > 0;
    const isCdnSource =
      !isOriginFallback &&
      (serverBases.length > 1 || Boolean(activeServerClientUpdateCdnBaseUrl && base === activeServerClientUpdateCdnBaseUrl));
    const sourceKind: 'cdn' | 'mirror' = isCdnSource ? 'cdn' : 'mirror';
    const querySuffix = isOriginFallback ? '?source=origin' : '';

    for (const manifestFile of direct ? ['mobile-latest.json'] : ['mobile-latest.json', 'latest.json']) {
      const manifestUrl = `${base}/${manifestFile}${querySuffix}`;
      try {
        const mirrorRes = await fetchWithTimeout(
          fetchImpl,
          manifestUrl,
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
          return validate(parseManifestResult(m, `${base}/`, sourceKind, currentVersion));
        }
        lastError = new Error(`Mirror HTTP ${mirrorRes.status}`);
      } catch (err) {
        lastError = err;
        // On Android native WebView, also retry via Java native HTTP if WebView fetch failed
        if (typeof nativeFetchJson === 'function') {
          try {
            const raw = await nativeFetchJson({ url: manifestUrl, timeoutMs: perRequestTimeoutMs });
            if (raw?.body) {
              const m = JSON.parse(raw.body) as {
                version?: string;
                tag?: string;
                notes?: string;
                pub_date?: string;
                releaseUrl?: string;
                android?: AndroidApkAsset;
              };
              return validate(parseManifestResult(m, `${base}/`, sourceKind, currentVersion));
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

  // 2. Tier 3 Fallback A: GitHub Releases REST API (`api.github.com` is often reachable even when `github.com` is blocked)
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
        assets?: Array<{ name?: string; browser_download_url?: string; size?: number; digest?: string }>;
      };
      const latestTag = String(data.tag_name || `v${currentVersion}`).trim();
      const latestVersion = latestTag.replace(/^v/i, '');
      const apk = (data.assets ?? []).find(
        (a) => a.name === `NebulaLoom-${latestTag}-android.apk` && a.browser_download_url
      );
      return validate({
        currentVersion,
        latestVersion,
        latestTag,
        hasUpdate: compareSemver(latestVersion, currentVersion) > 0,
        releaseUrl: fallbackManualBase
          ? `${fallbackManualBase}/`
          : data.html_url || `${GITHUB_RELEASES_URL}/tag/${latestTag}`,
        releaseNotes: data.body,
        publishedAt: data.published_at,
        androidApk: apk?.browser_download_url
          ? {
              fileName: apk.name || `NebulaLoom-${latestTag}-android.apk`,
              url: apk.browser_download_url,
              size: apk.size,
              sha256: apk.digest?.match(/^sha256:([0-9a-f]{64})$/i)?.[1],
            }
          : undefined,
        source: 'github',
      });
    }
    lastError = new Error(`GitHub API HTTP ${res.status}`);
  } catch (err) {
    lastError = err;
  }

  // 3. Tier 3 Fallback B (Android native): static `mobile-latest.json` on GitHub Releases (with bounded timeout)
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
        return validate(parseManifestResult(
          m,
          fallbackManualBase ? `${fallbackManualBase}/` : `${GITHUB_RELEASES_URL}/tag/${tag}`,
          'github',
          currentVersion
        ));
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
