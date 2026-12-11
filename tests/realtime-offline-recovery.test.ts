import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  forceReconnectRealtime,
  getRealtimeStatus,
  startRealtimeSyncEngine,
} from '../apps/web/src/lib/realtime-sync';

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  url: string;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
  }

  emitConnected() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
    this.onmessage?.({
      data: JSON.stringify({
        topic: 'ws.connected',
        protocolVersion: 2,
        latestEventSeq: 12,
        instanceId: 'inst_test_1',
      }),
    });
  }
}

describe('Realtime Sync Engine — Android/iOS WebView Offline Recovery', () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origNavigator = globalThis.navigator;
  const origWebSocket = globalThis.WebSocket;
  let stopEngine: (() => void) | null = null;

  const setupDomEnv = (initialOnline: boolean) => {
    FakeWebSocket.instances = [];
    const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const docListeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const storage = new Map<string, string>();

    const fakeWindow = {
      location: { origin: 'https://test.nebulaloom.com', protocol: 'https:', host: 'test.nebulaloom.com' },
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storage.set(k, v);
        },
        removeItem: (k: string) => {
          storage.delete(k);
        },
      },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      addEventListener: (ev: string, fn: (...args: unknown[]) => void) => {
        if (!winListeners.has(ev)) winListeners.set(ev, new Set());
        winListeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: (...args: unknown[]) => void) => {
        winListeners.get(ev)?.delete(fn);
      },
      dispatch: (ev: string) => {
        for (const fn of winListeners.get(ev) ?? []) fn();
      },
    };

    const fakeDocument = {
      visibilityState: 'visible',
      addEventListener: (ev: string, fn: (...args: unknown[]) => void) => {
        if (!docListeners.has(ev)) docListeners.set(ev, new Set());
        docListeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: (...args: unknown[]) => void) => {
        docListeners.get(ev)?.delete(fn);
      },
    };

    Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true });
    Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true });
    Object.defineProperty(globalThis, 'navigator', {
      value: { onLine: initialOnline },
      configurable: true,
    });
    Object.defineProperty(globalThis, 'WebSocket', { value: FakeWebSocket, configurable: true });
    return { fakeWindow };
  };

  afterEach(() => {
    stopEngine?.();
    stopEngine = null;
    vi.unstubAllGlobals();
    Object.defineProperty(globalThis, 'window', { value: origWindow, configurable: true });
    Object.defineProperty(globalThis, 'document', { value: origDocument, configurable: true });
    Object.defineProperty(globalThis, 'navigator', { value: origNavigator, configurable: true });
    Object.defineProperty(globalThis, 'WebSocket', { value: origWebSocket, configurable: true });
  });

  it('Breaks stale WebView navigator.onLine=false deadlock on manual reconnect and exposes clear diagnostics when server is truly unreachable', async () => {
    const { fakeWindow } = setupDomEnv(true);
    let healthReachable = false;
    let healthCalls = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.includes('/api/health')) {
          healthCalls++;
          if (!healthReachable) {
            throw new TypeError('Failed to fetch');
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true, events: [], latestEventSeq: 12 }), { status: 200 });
      })
    );

    stopEngine = startRealtimeSyncEngine(() => {}, { userId: 'usr_mobile_1' });
    expect(FakeWebSocket.instances.length).toBe(1);
    FakeWebSocket.instances[0]!.emitConnected();
    expect(getRealtimeStatus().state).toBe('connected');

    // Simulate Android WebView switching network and getting STUCK at navigator.onLine === false
    Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true });
    fakeWindow.dispatch('offline');
    expect(getRealtimeStatus().state).toBe('offline');
    expect(getRealtimeStatus().lastError).toBeTruthy();

    // 1. Tap "Offline" while truly unreachable -> runs real /api/health probe and explains WHY!
    const failedRes = await forceReconnectRealtime();
    expect(healthCalls).toBe(1);
    expect(failedRes.ok).toBe(false);
    expect(failedRes.errorCode).toBe('health_unreachable');
    expect(getRealtimeStatus().state).toBe('offline');
    expect(getRealtimeStatus().lastError).toContain('Failed to fetch');

    // 2. Real internet returns, BUT buggy Android WebView STILL reports navigator.onLine === false!
    healthReachable = true;
    const reconnectPromise = forceReconnectRealtime();
    // Wait a tick for /api/health to succeed and open a new WebSocket
    await new Promise((r) => setTimeout(r, 40));
    expect(healthCalls).toBe(2);
    expect(FakeWebSocket.instances.length).toBe(2);
    FakeWebSocket.instances[1]!.emitConnected();

    const recoveredRes = await reconnectPromise;
    expect(recoveredRes.ok).toBe(true);
    expect(recoveredRes.state).toBe('connected');
    expect(getRealtimeStatus().state).toBe('connected');
    expect(getRealtimeStatus().lastError).toBeNull();
  });
});
