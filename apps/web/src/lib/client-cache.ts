/**
 * 2-Tier Persistent Client Cache (L1 Memory + L2 IndexedDB / Hot localStorage)
 *
 * Gives NebulaLoom Web / Desktop / Mobile native-app 0ms perceived latency:
 *  - Hot keys (`bootstrap`, `im:channels`, `im:candidates`, `docs:workspace`) hydrate synchronously
 *    on frame 0 from L1/localStorage while revalidating incrementally in the background.
 *  - Large per-channel message buckets (`im:msgs:<channelId>`) and document details (`docs:detail:<docId>`)
 *    live in L1 Memory (0ms switches) backed by debounced IndexedDB persistence across app restarts.
 *  - Strictly partitioned by `(serverOrigin, userId)` and wiped cleanly on logout/server switch.
 */
import { getActiveServerUrl } from './server-connection';

const IDB_NAME = 'nebulaloom_client_cache_v1';
const IDB_STORE = 'kv';
const HOT_PREFIX = 'nebulaloom_hot_cache_v1::';
const ACTIVE_WS_PREFIX = 'nebulaloom_active_cache_ws_v1::';
const MAX_L1_ENTRIES = 160;
const MAX_HOT_BYTES = 180_000;

interface CacheEnvelope<T = unknown> {
  v: T;
  ts: number;
}

const l1 = new Map<string, CacheEnvelope>();
const pendingIdbTimers = new Map<string, number>();
const activeWorkspaceByOrigin = new Map<string, string>();
let idbPromise: Promise<IDBDatabase | null> | null = null;

function getCacheOrigin(): string {
  return (typeof window !== 'undefined' ? getActiveServerUrl() || window.location.origin : 'ssr')
    .trim()
    .toLowerCase();
}

export function setActiveCacheWorkspaceId(workspaceId?: string | null): void {
  const origin = getCacheOrigin();
  const next = (workspaceId || 'ws_default').trim() || 'ws_default';
  activeWorkspaceByOrigin.set(origin, next);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(ACTIVE_WS_PREFIX + origin, next);
    } catch {
      // ignore storage quota errors
    }
  }
}

export function getActiveCacheWorkspaceId(): string {
  const origin = getCacheOrigin();
  const mem = activeWorkspaceByOrigin.get(origin);
  if (mem) return mem;
  if (typeof window !== 'undefined') {
    try {
      const stored = window.localStorage.getItem(ACTIVE_WS_PREFIX + origin)?.trim();
      if (stored) {
        activeWorkspaceByOrigin.set(origin, stored);
        return stored;
      }
    } catch {
      // ignore storage errors
    }
  }
  return 'ws_default';
}

function getScopePrefix(userId?: string): string {
  const origin = getCacheOrigin();
  return `${origin}::${getActiveCacheWorkspaceId()}::${(userId || 'anon').trim()}::`;
}

function l1Set(fullKey: string, env: CacheEnvelope): void {
  if (l1.has(fullKey)) {
    l1.delete(fullKey);
  }
  l1.set(fullKey, env);
  if (l1.size > MAX_L1_ENTRIES) {
    const oldest = l1.keys().next().value;
    if (oldest) l1.delete(oldest);
  }
}

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  if (!idbPromise) {
    idbPromise = new Promise((resolve) => {
      try {
        const req = window.indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return idbPromise;
}

async function idbGet<T>(fullKey: string): Promise<CacheEnvelope<T> | null> {
  const db = await openIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(fullKey);
      req.onsuccess = () => {
        const val = req.result as CacheEnvelope<T> | undefined;
        resolve(val && typeof val === 'object' && 'v' in val ? val : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function scheduleIdbWrite(fullKey: string, env: CacheEnvelope): void {
  if (typeof window === 'undefined') return;
  const prev = pendingIdbTimers.get(fullKey);
  if (prev) window.clearTimeout(prev);
  const timer = window.setTimeout(() => {
    pendingIdbTimers.delete(fullKey);
    void openIdb().then((db) => {
      if (!db) return;
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(env, fullKey);
      } catch {
        // ignore quota errors
      }
    });
  }, 220);
  pendingIdbTimers.set(fullKey, timer);
}

/**
 * Synchronous frame-0 read for hot small keys (`bootstrap`, `im:channels`, `docs:workspace`, drafts).
 */
export function readHotCache<T>(key: string, userId?: string, maxAgeMs = 7 * 24 * 3600_000): T | null {
  const fullKey = getScopePrefix(userId) + key;
  const mem = l1.get(fullKey);
  if (mem && Date.now() - mem.ts <= maxAgeMs) {
    return mem.v as T;
  }
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(HOT_PREFIX + fullKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEnvelope<T>;
    if (!parsed || typeof parsed !== 'object' || !('v' in parsed)) return null;
    if (Date.now() - parsed.ts > maxAgeMs) return null;
    l1Set(fullKey, parsed);
    return parsed.v;
  } catch {
    return null;
  }
}

export function writeHotCache<T>(key: string, value: T, userId?: string): void {
  const fullKey = getScopePrefix(userId) + key;
  const env: CacheEnvelope<T> = { v: value, ts: Date.now() };
  l1Set(fullKey, env);
  if (typeof window === 'undefined') return;
  try {
    const serialized = JSON.stringify(env);
    if (serialized.length <= MAX_HOT_BYTES) {
      window.localStorage.setItem(HOT_PREFIX + fullKey, serialized);
    }
  } catch {
    // ignore storage quota errors
  }
}

export function removeHotCache(key: string, userId?: string): void {
  const fullKey = getScopePrefix(userId) + key;
  l1.delete(fullKey);
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(HOT_PREFIX + fullKey);
  } catch {
    // ignore storage errors
  }
}

/**
 * Instant synchronous L1 read (0ms) for larger per-channel / per-doc entries.
 */
export function readMemoryCache<T>(key: string, userId?: string): T | null {
  const fullKey = getScopePrefix(userId) + key;
  const hit = l1.get(fullKey);
  return hit ? (hit.v as T) : null;
}

/**
 * Async L1 -> L2 IndexedDB hydration for cold starts (returns cached snapshot immediately when present).
 */
export async function readPersistentCache<T>(
  key: string,
  userId?: string,
  maxAgeMs = 14 * 24 * 3600_000
): Promise<T | null> {
  const fullKey = getScopePrefix(userId) + key;
  const mem = l1.get(fullKey);
  if (mem && Date.now() - mem.ts <= maxAgeMs) {
    return mem.v as T;
  }
  const disk = await idbGet<T>(fullKey);
  if (!disk || Date.now() - disk.ts > maxAgeMs) return null;
  l1Set(fullKey, disk);
  return disk.v;
}

/**
 * Writes immediately to L1 memory (synchronous) and schedules debounced write-behind to IndexedDB.
 */
export function writePersistentCache<T>(key: string, value: T, userId?: string): void {
  const fullKey = getScopePrefix(userId) + key;
  const env: CacheEnvelope<T> = { v: value, ts: Date.now() };
  l1Set(fullKey, env);
  scheduleIdbWrite(fullKey, env);
}

/**
 * Clears all cached entries (used on logout or switching servers so accounts never leak cached data).
 */
export function clearClientCache(): void {
  l1.clear();
  activeWorkspaceByOrigin.clear();
  for (const t of pendingIdbTimers.values()) {
    window.clearTimeout(t);
  }
  pendingIdbTimers.clear();
  if (typeof window !== 'undefined') {
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && (k.startsWith(HOT_PREFIX) || k.startsWith(ACTIVE_WS_PREFIX))) {
          toRemove.push(k);
        }
      }
      for (const k of toRemove) window.localStorage.removeItem(k);
    } catch {
      // ignore
    }
    void openIdb().then((db) => {
      if (!db) return;
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).clear();
      } catch {
        // ignore
      }
    });
  }
}
