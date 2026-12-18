import { PLAY_BUILD } from './distribution';

export interface ServerProfile {
  id: string;
  name: string;
  url: string;
  token?: string;
  clientUpdateBaseUrl?: string | null;
  clientUpdateBaseUrls?: string[];
  lastConnectedAt?: string;
}

export interface ServerHealthInfo {
  ok: boolean;
  version?: string;
  coreVersion?: string;
  protocolVersion?: number;
  minClientVersion?: string;
  recommendedClientVersion?: string;
  clientUpdateBaseUrl?: string | null;
  clientUpdateCdnBaseUrl?: string | null;
  clientUpdateMirrorBaseUrl?: string | null;
  clientUpdateBaseUrls?: string[];
  capabilities?: string[];
  authMode?: string;
  storageDriver?: string;
  dbDriver?: string;
  enabledPlugins?: string[];
  instanceFingerprint?: string;
  latencyMs?: number;
}

export const OFFICIAL_CLOUD_SERVER = {
  name: 'NebulaLoom Official Cloud',
  url: 'https://app.nebulaloom.com',
} as const;

export const OFFICIAL_DEMO_SERVER = OFFICIAL_CLOUD_SERVER;

const PROFILES_KEY = 'nebulaloom_server_profiles_v1';
const ACTIVE_ID_KEY = 'nebulaloom_active_server_id_v1';
const LEGACY_URL_KEY = 'nebulaloom_server_url';
const SAME_ORIGIN_TOKEN_KEY = 'nebulaloom_same_origin_token_v1';
const LEGACY_OPENLOOM_PROFILES_KEY = 'openloom_server_profiles_v1';
const LEGACY_OPENLOOM_ACTIVE_ID_KEY = 'openloom_active_server_id_v1';
const LEGACY_OPENLOOM_URL_KEY = 'openloom_server_url';
const LEGACY_OPENLOOM_TOKEN_KEY = 'openloom_same_origin_token_v1';

interface NativeWindow extends Window {
  __TAURI_INTERNALS__?: unknown;
  __TAURI__?: unknown;
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
  };
}

export function getClientPlatform(): 'desktop' | 'mobile' | 'web' {
  if (typeof window === 'undefined') return 'web';
  const w = window as NativeWindow;
  const proto = window.location?.protocol ?? '';
  const host = window.location?.hostname ?? '';
  if (w.__TAURI_INTERNALS__ || w.__TAURI__ || proto === 'tauri:' || host === 'tauri.localhost') {
    return 'desktop';
  }
  if (w.Capacitor?.isNativePlatform?.() || proto === 'capacitor:') {
    return 'mobile';
  }
  return 'web';
}

export function isNativeClient(): boolean {
  if (typeof window === 'undefined') return false;
  const proto = window.location?.protocol ?? '';
  return getClientPlatform() !== 'web' || proto === 'file:';
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    const isLocalOrLan =
      /^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.|\[::1\])/i.test(
        candidate
      );
    candidate = `${isLocalOrLan && !PLAY_BUILD ? 'http' : 'https'}://${candidate}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Only http:// and https:// server URLs are supported');
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.protocol}//${parsed.host}${cleanPath === '/' ? '' : cleanPath}`;
  } catch {
    return candidate.replace(/\/+$/, '');
  }
}

function readStorage(key: string): string | null {
  try {
    return window.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) {
      window.localStorage?.removeItem(key);
    } else {
      window.localStorage?.setItem(key, value);
    }
  } catch {
    // ignore private browsing / storage quota errors
  }
}

function migrateLegacyIfNeeded(): void {
  const existing = readStorage(PROFILES_KEY);
  if (!existing) {
    const oldProfiles = readStorage(LEGACY_OPENLOOM_PROFILES_KEY);
    if (oldProfiles) {
      writeStorage(PROFILES_KEY, oldProfiles);
      const oldActive = readStorage(LEGACY_OPENLOOM_ACTIVE_ID_KEY);
      if (oldActive && !readStorage(ACTIVE_ID_KEY)) {
        writeStorage(ACTIVE_ID_KEY, oldActive);
      }
    }
    const oldSameOriginToken = readStorage(LEGACY_OPENLOOM_TOKEN_KEY);
    if (oldSameOriginToken && !readStorage(SAME_ORIGIN_TOKEN_KEY)) {
      writeStorage(SAME_ORIGIN_TOKEN_KEY, oldSameOriginToken);
    }
  }

  const afterOpenloomCheck = readStorage(PROFILES_KEY);
  const legacyUrl = (readStorage(LEGACY_URL_KEY) || readStorage(LEGACY_OPENLOOM_URL_KEY))?.trim();
  if (!afterOpenloomCheck && legacyUrl) {
    const normalized = normalizeServerUrl(legacyUrl);
    if (normalized) {
      const id = `srv_legacy_${Date.now().toString(36)}`;
      let label = normalized;
      try {
        label = new URL(normalized).host;
      } catch {
        // fallback to normalized url
      }
      const profile: ServerProfile = {
        id,
        name: label,
        url: normalized,
        lastConnectedAt: new Date().toISOString(),
      };
      writeStorage(PROFILES_KEY, JSON.stringify([profile]));
      writeStorage(ACTIVE_ID_KEY, id);
    }
  }
}

export function listServerProfiles(): ServerProfile[] {
  if (typeof window === 'undefined') return [];
  migrateLegacyIfNeeded();
  const raw = readStorage(PROFILES_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as ServerProfile[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((p) => p && typeof p.id === 'string' && typeof p.url === 'string');
  } catch {
    return [];
  }
}

function persistProfiles(profiles: ServerProfile[]): void {
  writeStorage(PROFILES_KEY, JSON.stringify(profiles));
}

export function getActiveServerId(): string | null {
  if (typeof window === 'undefined') return null;
  migrateLegacyIfNeeded();
  const id = readStorage(ACTIVE_ID_KEY)?.trim();
  return id || null;
}

export function getActiveServerProfile(): ServerProfile | null {
  const id = getActiveServerId();
  if (!id) return null;
  return listServerProfiles().find((p) => p.id === id && (!PLAY_BUILD || /^https:\/\//i.test(p.url))) ?? null;
}

export function setActiveServerId(id: string | null): void {
  if (!id) {
    writeStorage(ACTIVE_ID_KEY, null);
    writeStorage(LEGACY_URL_KEY, null);
    return;
  }
  const profiles = listServerProfiles();
  const found = profiles.find((p) => p.id === id);
  if (!found) {
    writeStorage(ACTIVE_ID_KEY, null);
    writeStorage(LEGACY_URL_KEY, null);
    return;
  }
  found.lastConnectedAt = new Date().toISOString();
  persistProfiles(profiles);
  writeStorage(ACTIVE_ID_KEY, found.id);
  writeStorage(LEGACY_URL_KEY, found.url);
}

export function saveServerProfile(input: {
  id?: string;
  name?: string;
  url: string;
  token?: string;
  clientUpdateBaseUrl?: string | null;
  clientUpdateBaseUrls?: string[] | null;
}): ServerProfile {
  const normalizedUrl = normalizeServerUrl(input.url);
  if (PLAY_BUILD && !/^https:\/\//i.test(normalizedUrl)) throw new Error('Google Play requires HTTPS');
  if (!normalizedUrl) {
    throw new Error('Server URL cannot be empty');
  }
  const profiles = listServerProfiles();
  let defaultName = normalizedUrl;
  try {
    defaultName = new URL(normalizedUrl).host;
  } catch {
    // keep normalizedUrl
  }

  const cleanUrlsList = (raw?: string[] | null): string[] | undefined => {
    if (!Array.isArray(raw)) return undefined;
    const cleaned = Array.from(
      new Set(
        raw
          .map((u) => (typeof u === 'string' ? u.trim().replace(/\/+$/, '') : ''))
          .filter((u) => /^https?:\/\//i.test(u))
      )
    );
    return cleaned.length > 0 ? cleaned : undefined;
  };

  const existing =
    (input.id ? profiles.find((p) => p.id === input.id) : undefined) ??
    profiles.find((p) => p.url.toLowerCase() === normalizedUrl.toLowerCase());

  if (existing) {
    existing.url = normalizedUrl;
    if (input.name?.trim()) existing.name = input.name.trim();
    if (input.token !== undefined) existing.token = input.token || undefined;
    if (input.clientUpdateBaseUrl !== undefined) {
      const cleanedMirror = (input.clientUpdateBaseUrl ?? '').trim().replace(/\/+$/, '');
      existing.clientUpdateBaseUrl = /^https?:\/\//i.test(cleanedMirror) ? cleanedMirror : null;
    }
    if (input.clientUpdateBaseUrls !== undefined) {
      existing.clientUpdateBaseUrls = cleanUrlsList(input.clientUpdateBaseUrls);
    }
    existing.lastConnectedAt = new Date().toISOString();
    persistProfiles(profiles);
    return existing;
  }

  const cleanedMirror = (input.clientUpdateBaseUrl ?? '').trim().replace(/\/+$/, '');
  const created: ServerProfile = {
    id: `srv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: input.name?.trim() || defaultName,
    url: normalizedUrl,
    token: input.token || undefined,
    clientUpdateBaseUrl: /^https?:\/\//i.test(cleanedMirror) ? cleanedMirror : null,
    clientUpdateBaseUrls: cleanUrlsList(input.clientUpdateBaseUrls),
    lastConnectedAt: new Date().toISOString(),
  };
  persistProfiles([created, ...profiles]);
  return created;
}

export function removeServerProfile(id: string): void {
  const profiles = listServerProfiles().filter((p) => p.id !== id);
  persistProfiles(profiles);
  if (getActiveServerId() === id) {
    const next = profiles[0] ?? null;
    if (next && isNativeClient()) {
      setActiveServerId(next.id);
    } else {
      setActiveServerId(null);
    }
  }
}

export function getActiveServerUrl(): string {
  const active = getActiveServerProfile();
  if (active?.url) return active.url;
  return '';
}

export function requiresServerOnboarding(): boolean {
  return isNativeClient() && !getActiveServerUrl();
}

export function getActiveServerToken(): string | null {
  const active = getActiveServerProfile();
  if (active) {
    return active.token?.trim() || null;
  }
  return readStorage(SAME_ORIGIN_TOKEN_KEY)?.trim() || null;
}

export function setActiveServerToken(token: string | null): void {
  const activeId = getActiveServerId();
  if (activeId) {
    const profiles = listServerProfiles();
    const target = profiles.find((p) => p.id === activeId);
    if (target) {
      target.token = token?.trim() || undefined;
      if (token) target.lastConnectedAt = new Date().toISOString();
      persistProfiles(profiles);
    }
    return;
  }
  writeStorage(SAME_ORIGIN_TOKEN_KEY, token?.trim() || null);
}

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = getActiveServerUrl();
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export function resolveWsUrl(): string {
  const base = getActiveServerUrl();
  const token = getActiveServerToken();
  let wsBase: string;
  if (base) {
    const parsed = new URL(base);
    const proto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    const basePath = parsed.pathname.replace(/\/+$/, '');
    wsBase = `${proto}//${parsed.host}${basePath}/ws`;
  } else {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    wsBase = `${proto}//${window.location.host}/ws`;
  }
  if (token) {
    return `${wsBase}?token=${encodeURIComponent(token)}`;
  }
  return wsBase;
}

export function resolveMediaUrl(path: string): string {
  if (!path) return '';
  if (path.startsWith('blob:') || path.startsWith('data:')) {
    return path;
  }
  const base = getActiveServerUrl();
  let resolved = /^https?:\/\//i.test(path)
    ? path
    : `${base}${path.startsWith('/') ? '' : '/'}${path}`;

  // For cross-origin native WebViews, <img>/<video>/<iframe> cannot attach Authorization headers or SameSite=Strict cookies.
  // Always append the active session token when loading /api/storage/files/* (even if an older ?sig= is present and may have expired).
  const token = getActiveServerToken();
  if (
    token &&
    (base || isNativeClient()) &&
    resolved.includes('/api/storage/files/') &&
    !/[?&]token=/i.test(resolved)
  ) {
    resolved += `${resolved.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
  }
  return resolved;
}

export async function probeServerHealth(rawUrl: string): Promise<ServerHealthInfo> {
  const normalized = normalizeServerUrl(rawUrl);
  if (PLAY_BUILD && !/^https:\/\//i.test(normalized)) throw new Error('Google Play requires HTTPS');
  if (!normalized) {
    throw new Error('Please enter a valid NebulaLoom server URL');
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 8000);
  const startedAt = Date.now();
  try {
    const res = await fetch(`${normalized}/api/health`, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    const latencyMs = Date.now() - startedAt;
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} (${res.statusText || 'Error'})`);
    }
    const json = (await res.json()) as ServerHealthInfo;
    if (!json || json.ok !== true) {
      throw new Error('Target endpoint is not a valid NebulaLoom server');
    }
    return { ...json, latencyMs };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Connection timed out (8s) — please check network or firewall');
    }
    throw err instanceof Error ? err : new Error(String(err));
  } finally {
    window.clearTimeout(timer);
  }
}
