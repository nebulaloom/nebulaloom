import { afterEach, describe, expect, it, vi } from 'vitest';

function installMockBrowserStorage(origin = 'https://test.nebulaloom.com') {
  const store = new Map<string, string>();
  const localStorageMock = {
    get length() {
      return store.size;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
    removeItem(key: string) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  };
  vi.stubGlobal('window', {
    location: { origin },
    localStorage: localStorageMock,
    setTimeout,
    clearTimeout,
  });
  return { store, localStorageMock };
}

describe('Client Hot Cache — Workspace Persistence & Zero Login Flash on Refresh', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('persists active workspace ID per origin across reloads so non-default sandbox workspaces hydrate on frame 0', async () => {
    const { store } = installMockBrowserStorage('https://test.nebulaloom.com');

    // Session 1: user logs into personal sandbox workspace ws_sandbox_demo1
    const mod1 = await import('../apps/web/src/lib/client-cache.ts');
    mod1.setActiveCacheWorkspaceId('ws_sandbox_demo1');
    mod1.writeHotCache('bootstrap', {
      authMode: 'multi-user',
      principal: { id: 'usr_1', workspaceId: 'ws_sandbox_demo1', username: 'guest1' },
    });
    expect(mod1.getActiveCacheWorkspaceId()).toBe('ws_sandbox_demo1');

    // Simulate full page refresh (fresh module instance, same localStorage)
    vi.resetModules();
    const mod2 = await import('../apps/web/src/lib/client-cache.ts');
    expect(mod2.getActiveCacheWorkspaceId()).toBe('ws_sandbox_demo1');
    const hydrated = mod2.readHotCache<{ principal?: { workspaceId?: string } }>('bootstrap');
    expect(hydrated?.principal?.workspaceId).toBe('ws_sandbox_demo1');

    // clearClientCache wipes both hot entries and persisted workspace ID
    mod2.clearClientCache();
    expect(mod2.getActiveCacheWorkspaceId()).toBe('ws_default');
    expect(mod2.readHotCache('bootstrap')).toBeNull();
    expect(store.size).toBe(0);
  });
});
