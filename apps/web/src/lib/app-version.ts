import { isNativeClient } from './server-connection';

declare const __NEBULALOOM_APP_VERSION__: string | undefined;
declare const __NEBULALOOM_BUILD_COMMIT__: string | undefined;
declare const __NEBULALOOM_BUILD_TIME__: string | undefined;

export const CLIENT_VERSION: string =
  typeof __NEBULALOOM_APP_VERSION__ === 'string' && __NEBULALOOM_APP_VERSION__.trim()
    ? __NEBULALOOM_APP_VERSION__.trim().replace(/^v/i, '')
    : '0.1.6';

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
const GITHUB_LATEST_RELEASE_API = 'https://api.github.com/repos/nebulaloom/nebulaloom/releases/latest';
const GITHUB_MOBILE_MANIFEST_URL =
  'https://github.com/nebulaloom/nebulaloom/releases/latest/download/mobile-latest.json';

let activeServerClientUpdateBaseUrl: string | null = null;

export function setServerClientUpdateBaseUrl(url: string | null | undefined): void {
  const cleaned = typeof url === 'string' ? url.trim().replace(/\/+$/, '') : '';
  activeServerClientUpdateBaseUrl = /^https?:\/\//i.test(cleaned) ? cleaned : null;
}

export function getServerClientUpdateBaseUrl(): string | null {
  return activeServerClientUpdateBaseUrl;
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
}

export async function checkLatestClientRelease(options?: {
  clientUpdateBaseUrl?: string | null;
}): Promise<ClientUpdateCheckResult> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 12_000);
  try {
    const customBase = (
      options?.clientUpdateBaseUrl ??
      activeServerClientUpdateBaseUrl ??
      ''
    )
      .trim()
      .replace(/\/+$/, '');

    // 0. If the connected server advertises an enterprise intranet update mirror (RFC-005),
    //    query `${customBase}/mobile-latest.json` (or `latest.json`) first before touching GitHub.
    if (customBase && /^https?:\/\//i.test(customBase)) {
      for (const manifestFile of ['mobile-latest.json', 'latest.json']) {
        try {
          const mirrorRes = await fetch(`${customBase}/${manifestFile}`, {
            headers: { Accept: 'application/json' },
            signal: controller.signal,
          });
          if (mirrorRes.ok) {
            const m = (await mirrorRes.json()) as {
              version?: string;
              tag?: string;
              notes?: string;
              pub_date?: string;
              releaseUrl?: string;
              android?: AndroidApkAsset;
            };
            const latestVersion = String(m.version || m.tag || CLIENT_VERSION)
              .trim()
              .replace(/^v/i, '');
            const latestTag = m.tag?.trim() || `v${latestVersion}`;
            return {
              currentVersion: CLIENT_VERSION,
              latestVersion,
              latestTag,
              hasUpdate: compareSemver(latestVersion, CLIENT_VERSION) > 0,
              releaseUrl: m.releaseUrl || customBase,
              releaseNotes: m.notes,
              publishedAt: m.pub_date,
              androidApk: m.android?.url ? m.android : undefined,
            };
          }
        } catch {
          // Try next manifest file or fall through
        }
      }
    }

    // 1. On Android native client, fetch lightweight static `mobile-latest.json` via native HTTP
    //    (bypasses WebView CORS on github.com redirects, zero GitHub REST rate limits, includes exact SHA-256)
    const nativeUpdater = (
      window as unknown as {
        Capacitor?: {
          isNativePlatform?: () => boolean;
          getPlatform?: () => string;
          Plugins?: {
            NebulaLoomUpdater?: {
              fetchJson?: (opts: { url: string }) => Promise<{ body?: string }>;
            };
          };
        };
      }
    ).Capacitor;
    const nativeFetchJson =
      nativeUpdater?.isNativePlatform?.() && nativeUpdater.getPlatform?.() === 'android'
        ? nativeUpdater.Plugins?.NebulaLoomUpdater?.fetchJson
        : undefined;

    if (typeof nativeFetchJson === 'function') {
      try {
        const raw = await nativeFetchJson({ url: GITHUB_MOBILE_MANIFEST_URL });
        if (raw?.body) {
          const m = JSON.parse(raw.body) as {
            version?: string;
            tag?: string;
            notes?: string;
            pub_date?: string;
            android?: AndroidApkAsset;
          };
          const latestVersion = String(m.version || m.tag || CLIENT_VERSION)
            .trim()
            .replace(/^v/i, '');
          const latestTag = m.tag?.trim() || `v${latestVersion}`;
          return {
            currentVersion: CLIENT_VERSION,
            latestVersion,
            latestTag,
            hasUpdate: compareSemver(latestVersion, CLIENT_VERSION) > 0,
            releaseUrl: `${GITHUB_RELEASES_URL}/tag/${latestTag}`,
            releaseNotes: m.notes,
            publishedAt: m.pub_date,
            androidApk: m.android?.url ? m.android : undefined,
          };
        }
      } catch {
        // Fall through to GitHub Releases REST API
      }
    }

    // 2. Fallback to GitHub Releases REST API (also extracts exact `.apk` direct asset URL)
    const res = await fetch(GITHUB_LATEST_RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`GitHub API HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      tag_name?: string;
      html_url?: string;
      body?: string;
      published_at?: string;
      assets?: Array<{ name?: string; browser_download_url?: string; size?: number }>;
    };
    const latestTag = String(data.tag_name || CLIENT_VERSION_TAG).trim();
    const latestVersion = latestTag.replace(/^v/i, '');
    const apk = (data.assets ?? []).find(
      (a) => typeof a.name === 'string' && a.name.toLowerCase().endsWith('.apk') && a.browser_download_url
    );
    return {
      currentVersion: CLIENT_VERSION,
      latestVersion,
      latestTag,
      hasUpdate: compareSemver(latestVersion, CLIENT_VERSION) > 0,
      releaseUrl: data.html_url || `${GITHUB_RELEASES_URL}/tag/${latestTag}`,
      releaseNotes: data.body,
      publishedAt: data.published_at,
      androidApk: apk?.browser_download_url
        ? {
            fileName: apk.name || `NebulaLoom-${latestTag}-android.apk`,
            url: apk.browser_download_url,
            size: apk.size,
          }
        : undefined,
    };
  } finally {
    window.clearTimeout(timer);
  }
}
