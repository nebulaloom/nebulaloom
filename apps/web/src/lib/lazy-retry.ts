import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

const RELOAD_GUARD_KEY = 'nebulaloom_chunk_reload_ts_v1';
const RELOAD_COOLDOWN_MS = 20_000;

export function isDynamicChunkLoadError(error: unknown): boolean {
  const msg =
    error instanceof Error
      ? `${error.name} ${error.message}`
      : typeof error === 'string'
        ? error
        : String(error ?? '');
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError|Loading chunk \d+ failed|Unable to preload CSS/i.test(
    msg
  );
}

/**
 * Triggers a single guarded reload when the server has deployed new hashed chunks
 * while an older SPA tab was left open. Cooldown prevents infinite reload loops when offline.
 * Returns true if a reload was initiated.
 */
export function tryGuardedChunkReload(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.sessionStorage.getItem(RELOAD_GUARD_KEY);
    const last = raw ? Number(raw) : 0;
    const now = Date.now();
    if (Number.isFinite(last) && last > 0 && now - last < RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(RELOAD_GUARD_KEY, String(now));
  } catch {
    // sessionStorage unavailable (e.g. strict privacy mode) — still allow one reload attempt
  }
  window.location.reload();
  return true;
}

/**
 * Drop-in replacement for React.lazy() that transparently recovers from
 * post-deployment stale chunk URLs by reloading the fresh index.html once.
 */
export function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>
): LazyExoticComponent<T> {
  return lazy(async () => {
    try {
      return await factory();
    } catch (err) {
      if (isDynamicChunkLoadError(err) && tryGuardedChunkReload()) {
        // Keep Suspense fallback visible while browser completes reload
        return new Promise<{ default: T }>(() => {});
      }
      throw err;
    }
  });
}
