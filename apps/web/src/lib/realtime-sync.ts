import {
  getActiveServerToken,
  getActiveServerUrl,
  resolveApiUrl,
  resolveWsUrl,
} from './server-connection';
import { tl } from '../i18n';

export type RealtimeConnectionState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'degraded_http'
  | 'offline';

export type RealtimeErrorCode =
  | 'browser_offline'
  | 'health_unreachable'
  | 'health_http_error'
  | 'auth_expired'
  | 'ws_closed'
  | 'ws_handshake_timeout'
  | 'pong_timeout'
  | 'http_poll_failed'
  | null;

export interface RealtimeClientEvent {
  topic: string;
  payload: unknown;
  eventSeq?: number;
  timestamp?: string;
  replayed?: boolean;
}

export interface RealtimeStatusSnapshot {
  state: RealtimeConnectionState;
  lastEventSeq: number;
  lastConnectedAt: number | null;
  disconnectedSince: number | null;
  reconnectAttempt: number;
  latencyMs: number | null;
  checking: boolean;
  lastCheckAt: number | null;
  lastError: string | null;
  lastErrorCode: RealtimeErrorCode;
  lastWsCloseCode: number | null;
  browserOnline: boolean;
  serverUrl: string;
}

export interface RealtimeReconnectResult {
  ok: boolean;
  state: RealtimeConnectionState;
  latencyMs: number | null;
  message: string;
  errorCode: RealtimeErrorCode;
}

export type RealtimeEventListener = (event: RealtimeClientEvent) => void;
export type RealtimeStatusListener = (status: RealtimeStatusSnapshot) => void;

interface StoredCursor {
  lastEventSeq: number;
  instanceId: string;
  updatedAt: number;
}

interface WsConnectedFrame {
  topic: 'ws.connected';
  userId?: string;
  latestEventSeq?: number;
  earliestEventSeq?: number;
  instanceId?: string;
  protocolVersion?: number;
}

interface WsPongFrame {
  topic: 'ws.pong';
  id?: number;
  ts?: number;
  latestEventSeq?: number;
}

interface WsReplayFrame {
  topic: 'ws.replay';
  events?: Array<{
    topic: string;
    payload: unknown;
    eventSeq?: number;
    timestamp?: string;
  }>;
  latestEventSeq?: number;
  nextEventSeq?: number;
  hasMore?: boolean;
  instanceId?: string;
}

interface WsResyncRequiredFrame {
  topic: 'ws.resync_required';
  reason?: string;
  latestEventSeq?: number;
  instanceId?: string;
}

interface HttpSinceResponse {
  ok?: boolean;
  events?: Array<{
    topic: string;
    payload: unknown;
    eventSeq?: number;
    timestamp?: string;
  }>;
  latestEventSeq?: number;
  nextEventSeq?: number;
  gap?: boolean;
  reason?: string;
  hasMore?: boolean;
  instanceId?: string;
}

const HEARTBEAT_INTERVAL_MS = 15_000;
const PONG_TIMEOUT_MS = 5_000;
const WAKE_PROBE_TIMEOUT_MS = 2_500;
const HTTP_POLL_INTERVAL_MS = 3_500;
const HTTP_WS_RECOVERY_INTERVAL_MS = 15_000;
const OFFLINE_RECOVERY_INTERVAL_MS = 10_000;
const DEGRADED_AFTER_WS_FAILURES = 3;
const CURSOR_COLD_BOOT_MAX_AGE_MS = 30 * 60 * 1000;
const MAX_PENDING_LIVE_BUFFER = 500;

const realtimeListeners = new Set<RealtimeEventListener>();
const statusListeners = new Set<RealtimeStatusListener>();

function resolveDisplayServerUrl(): string {
  const active = getActiveServerUrl();
  if (active) return active;
  if (typeof window !== 'undefined' && window.location?.origin) return window.location.origin;
  return '';
}

function readBrowserOnline(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
}

let currentStatus: RealtimeStatusSnapshot = {
  state: 'connecting',
  lastEventSeq: 0,
  lastConnectedAt: null,
  disconnectedSince: null,
  reconnectAttempt: 0,
  latencyMs: null,
  checking: false,
  lastCheckAt: null,
  lastError: null,
  lastErrorCode: null,
  lastWsCloseCode: null,
  browserOnline: readBrowserOnline(),
  serverUrl: resolveDisplayServerUrl(),
};

let activeForceReconnect: (() => Promise<RealtimeReconnectResult>) | null = null;
let activeEngineTeardown: (() => void) | null = null;

/**
 * Immediately terminates any active realtime WebSocket / HTTP poll engine
 * and resets error status cleanly (used on local-first logout or 401 halt).
 */
export function stopRealtimeSyncEngine(): void {
  const fn = activeEngineTeardown;
  activeEngineTeardown = null;
  if (fn) {
    try {
      fn();
    } catch {
      // ignore teardown errors
    }
  }
  updateStatus({
    state: 'connecting',
    checking: false,
    reconnectAttempt: 0,
    disconnectedSince: null,
    lastError: null,
    lastErrorCode: null,
    lastWsCloseCode: null,
  });
}

/**
 * Lossless in-memory pub/sub bus for Realtime events.
 * Every subscriber receives EVERY event in exact arrival / eventSeq order without React state batching drops.
 */
export function subscribeRealtimeEvent(listener: RealtimeEventListener): () => void {
  realtimeListeners.add(listener);
  return () => {
    realtimeListeners.delete(listener);
  };
}

export function subscribeRealtimeStatus(listener: RealtimeStatusListener): () => void {
  statusListeners.add(listener);
  try {
    listener({ ...currentStatus });
  } catch {
    // isolate subscriber errors
  }
  return () => {
    statusListeners.delete(listener);
  };
}

export function getRealtimeStatus(): RealtimeStatusSnapshot {
  return { ...currentStatus };
}

export function forceReconnectRealtime(): Promise<RealtimeReconnectResult> {
  if (activeForceReconnect) {
    return activeForceReconnect();
  }
  return Promise.resolve({
    ok: false,
    state: currentStatus.state,
    latencyMs: currentStatus.latencyMs,
    message: tl('实时同步引擎尚未初始化', 'Realtime sync engine is not initialized yet'),
    errorCode: currentStatus.lastErrorCode,
  });
}

function updateStatus(patch: Partial<RealtimeStatusSnapshot>): void {
  const next: RealtimeStatusSnapshot = {
    ...currentStatus,
    browserOnline: readBrowserOnline(),
    serverUrl: resolveDisplayServerUrl(),
    ...patch,
  };
  if (
    next.state === currentStatus.state &&
    next.lastEventSeq === currentStatus.lastEventSeq &&
    next.reconnectAttempt === currentStatus.reconnectAttempt &&
    next.latencyMs === currentStatus.latencyMs &&
    next.lastConnectedAt === currentStatus.lastConnectedAt &&
    next.disconnectedSince === currentStatus.disconnectedSince &&
    next.checking === currentStatus.checking &&
    next.lastCheckAt === currentStatus.lastCheckAt &&
    next.lastError === currentStatus.lastError &&
    next.lastErrorCode === currentStatus.lastErrorCode &&
    next.lastWsCloseCode === currentStatus.lastWsCloseCode &&
    next.browserOnline === currentStatus.browserOnline &&
    next.serverUrl === currentStatus.serverUrl
  ) {
    return;
  }
  currentStatus = next;
  for (const listener of statusListeners) {
    try {
      listener({ ...currentStatus });
    } catch {
      // isolate subscriber errors
    }
  }
}

function dispatchRealtimeEvent(event: RealtimeClientEvent): void {
  for (const listener of realtimeListeners) {
    try {
      listener(event);
    } catch {
      // isolate subscriber errors
    }
  }
}

function buildCursorStorageKey(userId?: string): string {
  const origin =
    getActiveServerUrl() || (typeof window !== 'undefined' ? window.location.origin : 'local');
  const safeUser = (userId || 'anon').trim() || 'anon';
  return `nebulaloom_rt_cursor_v2:${origin}:${safeUser}`;
}

function loadStoredCursor(storageKey: string): StoredCursor | null {
  try {
    const raw = window.localStorage?.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredCursor>;
    if (typeof parsed.lastEventSeq !== 'number' || !Number.isFinite(parsed.lastEventSeq)) {
      return null;
    }
    return {
      lastEventSeq: Math.max(0, Math.floor(parsed.lastEventSeq)),
      instanceId: typeof parsed.instanceId === 'string' ? parsed.instanceId : '',
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    };
  } catch {
    return null;
  }
}

function saveStoredCursor(storageKey: string, cursor: StoredCursor): void {
  try {
    window.localStorage?.setItem(storageKey, JSON.stringify(cursor));
  } catch {
    // ignore quota / private mode
  }
}

const RTC_TERMINAL_TOPICS = new Set(['rtc.tytalk.ended', 'rtc.p2p.ended']);
const RTC_NON_TERMINAL_TOPICS = new Set([
  'rtc.call.incoming',
  'rtc.call.invited',
  'rtc.call.answered',
  'rtc.call.declined',
  'rtc.call.missed',
  'rtc.call.cancelled',
  'rtc.tytalk.participants',
  'rtc.tytalk.media_state',
  'rtc.tytalk.roster',
  'rtc.p2p.peer_joined',
  'rtc.p2p.peer_left',
  'rtc.p2p.roster',
]);
const RTC_MONOTONIC_SNAPSHOT_TOPICS = new Set([
  'rtc.tytalk.participants',
  'rtc.tytalk.roster',
  'rtc.p2p.roster',
]);

export interface RtcEventGuardStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
  key?(index: number): string | null;
  readonly length?: number;
}

export interface RtcEventGuardOptions {
  maxTracked?: number;
  retentionMs?: number;
  storage?: RtcEventGuardStorage | null;
  storageKeyPrefix?: string;
  /** Optional live-session hint for old, non-terminal messages only. */
  isMeetingActiveAuthoritative?: (meetingId: string) => boolean;
}

// Room numbers can be reused on redial. An explicit meeting id always wins.
export function matchesRtcEnd(
  session: { meetingId: string; roomId: string },
  payload: Record<string, unknown>
): boolean {
  const id = payload.meetingId ?? payload.id;
  if (id != null) return id === session.meetingId;
  return Boolean(session.roomId) && payload.roomId === session.roomId;
}

// Exact, independently written receipts. A tab must not overwrite another
// tab's terminal state with an older snapshot. Bound the hot cache by size,
// but keep retry receipts until the delivery horizon, never by global time order.
export function createRtcEventGuard(optionsOrMax: number | RtcEventGuardOptions = {}) {
  const opts: RtcEventGuardOptions =
    typeof optionsOrMax === 'number' ? { maxTracked: optionsOrMax } : optionsOrMax;
  const maxTracked = Math.max(16, opts.maxTracked ?? 4096);
  const retentionMs = Math.max(60_000, opts.retentionMs ?? 24 * 60 * 60 * 1000);
  const keyPrefix = opts.storageKeyPrefix ?? 'nebulaloom.rtc.guard.v1';
  let storage = opts.storage;
  if (storage === undefined && typeof window !== 'undefined') {
    try { storage = window.localStorage; } catch { storage = null; }
  }
  const retryWindowMs = 24 * 60 * 60 * 1000;
  const ttl = Math.max(retentionMs, retryWindowMs) + 60_000;
  const prefix = `${keyPrefix}:receipt:`;
  const hot = new Map<string, number>();
  // When storage is unavailable, time (not volume) bounds the fallback.
  const volatile = new Map<string, number>();
  const maxVersionByTopic = new Map<string, number>();
  let nextCleanup = 0;

  function cleanup(now: number) {
    if (now < nextCleanup) return;
    nextCleanup = now + 60 * 60 * 1000;
    for (const [key, until] of volatile) if (until <= now) volatile.delete(key);
    if (!storage?.key || !storage.removeItem) return;
    try {
      for (let i = (storage.length ?? 0) - 1; i >= 0; i--) {
        const key = storage.key(i);
        if (key?.startsWith(prefix) && Number(storage.getItem(key)) <= now) storage.removeItem(key);
      }
    } catch { /* storage may be disabled mid-session */ }
  }

  function recorded(key: string, now: number) {
    if ((hot.get(key) ?? 0) > now || (volatile.get(key) ?? 0) > now) return true;
    try { return Number(storage?.getItem(prefix + key)) > now; }
    catch { return false; }
  }

  function remember(key: string, now: number) {
    const until = now + ttl;
    try {
      if (storage) {
        storage.setItem(prefix + key, String(until));
        hot.set(key, until);
        if (hot.size > maxTracked) hot.delete(hot.keys().next().value!);
        return;
      }
    } catch { /* quota or private browsing */ }
    volatile.set(key, until);
  }

  const extractEventTs = (p: Record<string, unknown>, rawTimestamp?: string): number | null => {
    if (typeof p.emittedAtMs === 'number' && Number.isFinite(p.emittedAtMs) && p.emittedAtMs > 0) {
      return p.emittedAtMs;
    }
    const numEmitted = Number(p.emittedAtMs);
    if (Number.isFinite(numEmitted) && numEmitted > 0) {
      return numEmitted;
    }
    if (typeof rawTimestamp === 'string' && rawTimestamp.trim()) {
      const parsed = Date.parse(rawTimestamp);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return null;
  };

  return {
    accept(ev: { topic: string; payload: unknown; timestamp?: string }): boolean {
      const topic = ev.topic;
      if (!RTC_TERMINAL_TOPICS.has(topic) && !RTC_NON_TERMINAL_TOPICS.has(topic)) {
        return true;
      }
      const now = Date.now();
      const p = (ev.payload && typeof ev.payload === 'object' ? ev.payload : {}) as Record<string, unknown>;
      const eventId = typeof p.eventId === 'string' && p.eventId.trim() ? p.eventId.trim() : '';
      const eventTs = extractEventTs(p, ev.timestamp);
      const rawMeetingId =
        typeof p.meetingId === 'string' && p.meetingId.trim()
          ? p.meetingId.trim()
          : typeof p.id === 'string' && p.id.trim()
            ? p.id.trim()
            : '';

      cleanup(now);
      if (eventId && recorded(`event:${eventId}`, now)) return false;
      if (rawMeetingId && recorded(`ended:${rawMeetingId}`, now)) return false;
      if (rawMeetingId && RTC_TERMINAL_TOPICS.has(topic)) {
        remember(`ended:${rawMeetingId}`, now);
        return true;
      }

      if (rawMeetingId) {
        // A stale invitation must not ring again on a cold replay. Never compare
        // one meeting's timestamp to a different meeting's timestamp.
        if ((topic === 'rtc.call.answered' || topic === 'rtc.call.incoming') &&
            eventTs !== null && now - eventTs > retryWindowMs &&
            !opts.isMeetingActiveAuthoritative?.(rawMeetingId)) return false;
        if (RTC_MONOTONIC_SNAPSHOT_TOPICS.has(topic)) {
          const ver = typeof p.meetingVersion === 'number' ? p.meetingVersion : Number(p.meetingVersion);
          if (Number.isFinite(ver) && ver > 0) {
            const k = `${rawMeetingId}:${topic}`;
            const prev = maxVersionByTopic.get(k) ?? 0;
            if (ver < prev) return false;
            maxVersionByTopic.set(k, ver);
            if (maxVersionByTopic.size > maxTracked) {
              const oldest = maxVersionByTopic.keys().next().value;
              if (oldest !== undefined) maxVersionByTopic.delete(oldest);
            }
          }
        }
      }

      if (eventId) remember(`event:${eventId}`, now);
      return true;
    },
    isMeetingEnded(meetingId: string): boolean {
      return recorded(`ended:${meetingId}`, Date.now());
    },
  };
}

/**
 * Filter out superseded ringing invites and post-end call transitions inside a replay batch
 * so reconnecting after a missed/cancelled/ended call never briefly triggers phantom ringing or answered toasts.
 */
function pruneSupersededCallInvites(
  events: Array<{ topic: string; payload: unknown; eventSeq?: number; timestamp?: string }>
): Array<{ topic: string; payload: unknown; eventSeq?: number; timestamp?: string }> {
  const terminatedInviteIds = new Set<string>();
  const terminatedMeetingIds = new Set<string>();
  const endedMeetingIds = new Set<string>();
  for (const ev of events) {
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    if (
      ev.topic === 'rtc.call.cancelled' ||
      ev.topic === 'rtc.call.missed' ||
      ev.topic === 'rtc.call.answered' ||
      ev.topic === 'rtc.call.declined'
    ) {
      if (typeof p.inviteId === 'string') terminatedInviteIds.add(p.inviteId);
      if (typeof p.meetingId === 'string') terminatedMeetingIds.add(p.meetingId);
    } else if (ev.topic === 'rtc.tytalk.ended' || ev.topic === 'rtc.p2p.ended') {
      if (typeof p.id === 'string') {
        terminatedMeetingIds.add(p.id);
        endedMeetingIds.add(p.id);
      }
      if (typeof p.meetingId === 'string') {
        terminatedMeetingIds.add(p.meetingId);
        endedMeetingIds.add(p.meetingId);
      }
    }
  }
  if (terminatedInviteIds.size === 0 && terminatedMeetingIds.size === 0) {
    return events;
  }
  return events.filter((ev) => {
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    const inviteId = typeof p.inviteId === 'string' ? p.inviteId : '';
    const meetingId = typeof p.meetingId === 'string' ? p.meetingId : '';
    if (ev.topic === 'rtc.call.incoming') {
      if (inviteId && terminatedInviteIds.has(inviteId)) return false;
      if (meetingId && terminatedMeetingIds.has(meetingId)) return false;
      return true;
    }
    if (ev.topic === 'rtc.call.answered' && meetingId && endedMeetingIds.has(meetingId)) {
      return false;
    }
    return true;
  });
}

/**
 * NebulaLoom Realtime Sync Engine v2
 *
 * Guarantees deterministic, lossless realtime delivery across desktop, mobile WebViews,
 * sleep/wake cycles, WiFi/5G handoffs, and WS-blocking corporate proxies:
 *  - Persistent monotonic `eventSeq` cursor + automatic `resume` replay on reconnect
 *  - True bidirectional liveness: 15s ping with strict 5s pong-timeout zombie killer
 *  - Active wake / focus / online probe (2.5s timeout; never blindly trusts `readyState === OPEN`)
 *  - Automatic HTTP poll fallback (`degraded_http` via `/api/events/since`) with background WS recovery
 */
export function startRealtimeSyncEngine(
  onEvent: (event: RealtimeClientEvent) => void,
  options?: {
    userId?: string;
    isMeetingActiveAuthoritative?: (meetingId: string) => boolean;
    onDuplicateRtcOutcome?: (meetingId: string, ended: boolean) => void;
  }
): () => void {
  let closedByCaller = false;
  let ws: WebSocket | null = null;
  let retryDelayMs = 800;
  let reconnectAttempt = 0;
  let consecutiveWsFailures = 0;
  let hasCompletedHandshake = false;
  let wasDisconnected = false;

  const storageKey = buildCursorStorageKey(options?.userId);
  const loadedCursor = loadStoredCursor(storageKey);
  let lastEventSeq =
    loadedCursor && Date.now() - loadedCursor.updatedAt <= CURSOR_COLD_BOOT_MAX_AGE_MS
      ? loadedCursor.lastEventSeq
      : 0;
  let serverInstanceId = loadedCursor?.instanceId ?? '';

  let resumeInFlight = false;
  let resumeTimeoutTimer: number | null = null;
  let pendingLiveEvents: RealtimeClientEvent[] = [];

  let reconnectTimer: number | null = null;
  let heartbeatTimer: number | null = null;
  let pongTimer: number | null = null;
  let httpPollTimer: number | null = null;
  let httpPollInFlight = false;
  let httpRecoveryWsTimer: number | null = null;
  let offlineRecoveryTimer: number | null = null;
  let probeInFlight = false;
  /**
   * Android WebView / iOS WKWebView frequently leaves `navigator.onLine === false` stuck
   * after background Doze or WiFi↔5G switches even after real connectivity returns.
   * Whenever a real `/api/health` fetch succeeds, we bypass stale `navigator.onLine === false`.
   */
  let bypassNavigatorOfflineUntil = 0;

  let pingSeq = 0;
  let pendingPingId: number | null = null;
  let pendingPingSentAt = 0;
  let pendingProbeNeedsResumeCheck = false;
  let hiddenSinceAt: number | null = null;
  let lastWakeProbeAt = 0;

  const isEffectivelyOffline = (ignoreNavigatorOffline = false): boolean => {
    if (ignoreNavigatorOffline) return false;
    if (Date.now() < bypassNavigatorOfflineUntil) return false;
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  };

  const stopOfflineRecoveryTimer = () => {
    if (offlineRecoveryTimer !== null) {
      window.clearInterval(offlineRecoveryTimer);
      offlineRecoveryTimer = null;
    }
  };

  const probeServerHealth = async (
    timeoutMs = 5_000
  ): Promise<{
    reachable: boolean;
    httpStatus: number | null;
    latencyMs: number | null;
    error: string | null;
    code: RealtimeErrorCode;
  }> => {
    const start = Date.now();
    const targetUrl = resolveApiUrl('/api/health');
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? window.setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetch(targetUrl, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'include',
        signal: controller?.signal,
      });
      const latencyMs = Math.max(1, Date.now() - start);
      if (res.ok) {
        // Real HTTP response proves network is alive even if WebView reports navigator.onLine === false!
        bypassNavigatorOfflineUntil = Date.now() + 90_000;
        return { reachable: true, httpStatus: res.status, latencyMs, error: null, code: null };
      }
      return {
        reachable: false,
        httpStatus: res.status,
        latencyMs,
        error: tl(
          `服务器健康检查返回 HTTP ${res.status}（服务可能正在重启或网关异常）`,
          `Server health check returned HTTP ${res.status} (restarting or gateway error)`
        ),
        code: 'health_http_error',
      };
    } catch (err) {
      const latencyMs = Math.max(1, Date.now() - start);
      const e = err as { name?: string; message?: string };
      const isTimeout = e?.name === 'AbortError' || /timeout|aborted/i.test(String(e?.message ?? ''));
      const rawMsg = String(e?.message ?? err ?? '').trim();
      return {
        reachable: false,
        httpStatus: null,
        latencyMs,
        error: isTimeout
          ? tl(
              `连接服务器超时（${Math.round(timeoutMs / 1000)}s），请检查网络或服务器地址`,
              `Server connection timed out (${Math.round(timeoutMs / 1000)}s) — check network or server URL`
            )
          : tl(
              `无法连接服务器（${rawMsg || '网络不可达 / DNS 或证书异常'}）`,
              `Unable to reach server (${rawMsg || 'network unreachable / DNS or TLS error'})`
            ),
        code: 'health_unreachable',
      };
    } finally {
      if (timer !== null) window.clearTimeout(timer);
    }
  };

  const ensureOfflineRecoveryTimer = () => {
    if (closedByCaller || offlineRecoveryTimer !== null) return;
    offlineRecoveryTimer = window.setInterval(() => {
      if (closedByCaller || probeInFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (ws && ws.readyState === WebSocket.OPEN) {
        stopOfflineRecoveryTimer();
        return;
      }
      probeInFlight = true;
      void probeServerHealth(4_000)
        .then((probe) => {
          updateStatus({ lastCheckAt: Date.now() });
          if (probe.reachable && !closedByCaller) {
            stopOfflineRecoveryTimer();
            consecutiveWsFailures = 0;
            retryDelayMs = 800;
            updateStatus({
              state: 'reconnecting',
              latencyMs: probe.latencyMs,
              lastError: null,
              lastErrorCode: null,
            });
            openSocket({ ignoreNavigatorOffline: true });
          } else if (!closedByCaller && probe.error) {
            updateStatus({
              state: 'offline',
              lastError: probe.error,
              lastErrorCode: probe.code,
              disconnectedSince: currentStatus.disconnectedSince ?? Date.now(),
            });
          }
        })
        .finally(() => {
          probeInFlight = false;
        });
    }, OFFLINE_RECOVERY_INTERVAL_MS);
  };

  const persistCursor = () => {
    if (lastEventSeq > 0) {
      saveStoredCursor(storageKey, {
        lastEventSeq,
        instanceId: serverInstanceId,
        updatedAt: Date.now(),
      });
      // Mirror cursor to Android native background service (zero-cost no-op on Web/Desktop)
      try {
        const w = window as Window & {
          Capacitor?: {
            isNativePlatform?: () => boolean;
            Plugins?: {
              NebulaLoomPush?: {
                updateCursor?: (o: { lastEventSeq: number; instanceId?: string }) => Promise<unknown>;
              };
            };
          };
        };
        if (w.Capacitor?.isNativePlatform?.() && w.Capacitor.Plugins?.NebulaLoomPush?.updateCursor) {
          void Promise.resolve(
            w.Capacitor.Plugins.NebulaLoomPush.updateCursor({ lastEventSeq, instanceId: serverInstanceId })
          ).catch(() => {});
        }
      } catch {
        // ignore
      }
    }
    updateStatus({ lastEventSeq });
  };

  const rtcEventGuard = createRtcEventGuard({
    storageKeyPrefix: `nebulaloom.rtc.guard.v2:${storageKey}`,
    isMeetingActiveAuthoritative: options?.isMeetingActiveAuthoritative,
  });
  const emit = (ev: RealtimeClientEvent) => {
    if (!rtcEventGuard.accept(ev)) {
      // A sibling tab may own the durable receipt, but each tab must still
      // dismiss its own stale ringing UI without repeating notifications.
      const p = ev.payload as { meetingId?: string; id?: string } | null;
      const id = p?.meetingId ?? p?.id;
      if (id && (RTC_TERMINAL_TOPICS.has(ev.topic) || ev.topic === 'rtc.call.answered')) {
        options?.onDuplicateRtcOutcome?.(id, rtcEventGuard.isMeetingEnded(id));
      }
      return;
    }
    dispatchRealtimeEvent(ev);
    onEvent(ev);
  };

  const clearSocketTimers = () => {
    if (heartbeatTimer !== null) {
      window.clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (pongTimer !== null) {
      window.clearTimeout(pongTimer);
      pongTimer = null;
    }
    if (resumeTimeoutTimer !== null) {
      window.clearTimeout(resumeTimeoutTimer);
      resumeTimeoutTimer = null;
    }
    pendingPingId = null;
    pendingProbeNeedsResumeCheck = false;
    resumeInFlight = false;
  };

  const clearReconnectTimer = () => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const stopHttpFallback = () => {
    if (httpPollTimer !== null) {
      window.clearInterval(httpPollTimer);
      httpPollTimer = null;
    }
    if (httpRecoveryWsTimer !== null) {
      window.clearTimeout(httpRecoveryWsTimer);
      httpRecoveryWsTimer = null;
    }
    httpPollInFlight = false;
  };

  const detachAndKillSocket = (socket: WebSocket | null) => {
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close();
    } catch {
      // ignore
    }
    if (ws === socket) {
      ws = null;
    }
  };

  const drainPendingLiveEvents = () => {
    if (pendingLiveEvents.length === 0) return;
    const queued = pendingLiveEvents;
    pendingLiveEvents = [];
    for (const ev of queued) {
      if (typeof ev.eventSeq === 'number' && ev.eventSeq > 0) {
        if (ev.eventSeq <= lastEventSeq) continue;
        lastEventSeq = ev.eventSeq;
      }
      emit(ev);
    }
    persistCursor();
  };

  const applyReplayBatch = (
    rawEvents: Array<{ topic: string; payload: unknown; eventSeq?: number; timestamp?: string }>,
    nextEventSeq?: number,
    latestEventSeq?: number,
    instanceId?: string
  ) => {
    if (instanceId) serverInstanceId = instanceId;
    const filtered = pruneSupersededCallInvites(rawEvents);
    for (const ev of filtered) {
      const seq = typeof ev.eventSeq === 'number' ? ev.eventSeq : 0;
      if (seq > 0 && seq <= lastEventSeq) continue;
      if (seq > lastEventSeq) {
        lastEventSeq = seq;
      }
      emit({
        topic: ev.topic,
        payload: ev.payload,
        eventSeq: ev.eventSeq,
        timestamp: ev.timestamp,
        replayed: true,
      });
    }
    const targetCursor =
      typeof nextEventSeq === 'number' && nextEventSeq > lastEventSeq
        ? nextEventSeq
        : typeof latestEventSeq === 'number' && rawEvents.length === 0 && latestEventSeq > lastEventSeq
          ? latestEventSeq
          : lastEventSeq;
    if (targetCursor > lastEventSeq) {
      lastEventSeq = targetCursor;
    }
    persistCursor();
  };

  const sendResume = (socket: WebSocket) => {
    if (socket.readyState !== WebSocket.OPEN) return;
    resumeInFlight = true;
    if (resumeTimeoutTimer !== null) {
      window.clearTimeout(resumeTimeoutTimer);
    }
    resumeTimeoutTimer = window.setTimeout(() => {
      // Safety valve: never leave live events buffered forever if a proxy stalls replay
      resumeInFlight = false;
      drainPendingLiveEvents();
    }, 8_000);
    try {
      socket.send(
        JSON.stringify({
          type: 'resume',
          afterEventSeq: lastEventSeq,
          instanceId: serverInstanceId || undefined,
          limit: 200,
        })
      );
    } catch {
      resumeInFlight = false;
      drainPendingLiveEvents();
    }
  };

  const sendPing = (socket: WebSocket, timeoutMs: number, checkResumeAfterLongSleep = false) => {
    if (socket.readyState !== WebSocket.OPEN || closedByCaller) return;
    // Avoid overlapping timers if a ping is already awaiting pong
    if (pongTimer !== null) return;
    const id = ++pingSeq;
    pendingPingId = id;
    pendingPingSentAt = Date.now();
    pendingProbeNeedsResumeCheck = checkResumeAfterLongSleep;
    try {
      socket.send(JSON.stringify({ type: 'ping', id }));
    } catch {
      handleZombieOrClosed('ping_send_failed');
      return;
    }
    pongTimer = window.setTimeout(() => {
      pongTimer = null;
      if (closedByCaller || ws !== socket) return;
      // Zombie socket detected: force detach immediately (don't wait 30-120s for OS TCP FIN!)
      handleZombieOrClosed('pong_timeout');
    }, timeoutMs);
  };

  const runHttpPollTick = async () => {
    if (closedByCaller || httpPollInFlight) return;
    if (isEffectivelyOffline()) {
      updateStatus({
        state: 'offline',
        disconnectedSince: currentStatus.disconnectedSince ?? Date.now(),
        lastError:
          currentStatus.lastError ??
          tl('设备报告网络已断开，正在自动检测恢复', 'Device reports offline — checking for recovery'),
        lastErrorCode: currentStatus.lastErrorCode ?? 'browser_offline',
      });
      ensureOfflineRecoveryTimer();
      return;
    }
    httpPollInFlight = true;
    try {
      const params = new URLSearchParams({
        afterEventSeq: String(lastEventSeq),
        limit: '200',
      });
      if (serverInstanceId) params.set('instanceId', serverInstanceId);
      const token = getActiveServerToken();
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const start = Date.now();
      const res = await fetch(resolveApiUrl(`/api/events/since?${params.toString()}`), {
        method: 'GET',
        credentials: 'include',
        headers,
      });
      const latencyMs = Math.max(1, Date.now() - start);
      if (res.status === 401 || res.status === 403) {
        updateStatus({
          state: 'offline',
          lastCheckAt: Date.now(),
          latencyMs,
          lastErrorCode: 'auth_expired',
          lastError: tl(
            `登录凭证已过期或被撤销 (HTTP ${res.status})，请重新登录或切换账号`,
            `Session expired or revoked (HTTP ${res.status}) — please sign in again`
          ),
        });
        return;
      }
      if (!res.ok) {
        updateStatus({
          lastCheckAt: Date.now(),
          latencyMs,
          lastErrorCode: 'http_poll_failed',
          lastError: tl(
            `HTTP 备用同步返回异常状态 (HTTP ${res.status})`,
            `HTTP fallback sync returned HTTP ${res.status}`
          ),
        });
        return;
      }
      bypassNavigatorOfflineUntil = Date.now() + 90_000;
      const data = (await res.json()) as HttpSinceResponse;
      if (!data.ok) return;
      updateStatus({
        state: 'degraded_http',
        lastCheckAt: Date.now(),
        latencyMs,
        lastError: tl(
          'WebSocket 实时长连接暂不可用，已自动降级为 HTTP 轮询同步（功能正常）',
          'WebSocket unavailable — automatically synced over HTTP polling'
        ),
        lastErrorCode: 'ws_closed',
      });

      if (data.instanceId) {
        serverInstanceId = data.instanceId;
      }

      if (data.gap) {
        lastEventSeq = Math.max(0, Number(data.latestEventSeq ?? 0) || 0);
        persistCursor();
        emit({
          topic: 'ws.reconnected',
          payload: { reason: data.reason ?? 'cursor_gap', transport: 'http' },
        });
        return;
      }

      if (lastEventSeq === 0 && typeof data.latestEventSeq === 'number') {
        lastEventSeq = data.latestEventSeq;
        persistCursor();
        return;
      }

      const evs = Array.isArray(data.events) ? data.events : [];
      if (evs.length > 0 || (typeof data.nextEventSeq === 'number' && data.nextEventSeq > lastEventSeq)) {
        applyReplayBatch(evs, data.nextEventSeq, data.latestEventSeq, data.instanceId);
      }

      // Drain additional pages immediately if more events are waiting
      if (data.hasMore && !closedByCaller) {
        httpPollInFlight = false;
        void runHttpPollTick();
        return;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      updateStatus({
        state: 'offline',
        lastCheckAt: Date.now(),
        disconnectedSince: currentStatus.disconnectedSince ?? Date.now(),
        lastErrorCode: 'health_unreachable',
        lastError: tl(
          `无法连接服务器（${msg || '网络不可达'}）`,
          `Unable to reach server (${msg || 'network unreachable'})`
        ),
      });
      ensureOfflineRecoveryTimer();
    } finally {
      httpPollInFlight = false;
    }
  };

  const enterHttpFallback = () => {
    if (closedByCaller) return;
    if (httpPollTimer === null) {
      updateStatus({
        state: 'degraded_http',
        disconnectedSince: currentStatus.disconnectedSince ?? Date.now(),
      });
      void runHttpPollTick();
      httpPollTimer = window.setInterval(() => {
        void runHttpPollTick();
      }, HTTP_POLL_INTERVAL_MS);
    }
    if (httpRecoveryWsTimer === null) {
      httpRecoveryWsTimer = window.setTimeout(() => {
        httpRecoveryWsTimer = null;
        if (!closedByCaller && !isEffectivelyOffline()) {
          openSocket();
        }
      }, HTTP_WS_RECOVERY_INTERVAL_MS);
    }
  };

  const scheduleReconnect = (immediate = false) => {
    if (closedByCaller) return;
    clearReconnectTimer();

    if (isEffectivelyOffline()) {
      stopHttpFallback();
      updateStatus({
        state: 'offline',
        disconnectedSince: currentStatus.disconnectedSince ?? Date.now(),
        lastError:
          currentStatus.lastError ??
          tl('设备报告网络断开，将在后台自动检测恢复，也可点击立即重测', 'Device reports offline — auto-checking in background or tap to test now'),
        lastErrorCode: currentStatus.lastErrorCode ?? 'browser_offline',
      });
      ensureOfflineRecoveryTimer();
      return;
    }

    if (consecutiveWsFailures >= DEGRADED_AFTER_WS_FAILURES) {
      enterHttpFallback();
      return;
    }

    reconnectAttempt += 1;
    updateStatus({
      state: 'reconnecting',
      reconnectAttempt,
      disconnectedSince: currentStatus.disconnectedSince ?? Date.now(),
    });

    // Jittered exponential backoff (800ms -> 1.4s -> 2.5s -> ... capped at 15s)
    const jitter = Math.round(Math.random() * 400);
    const delay = immediate ? 150 : Math.min(15_000, retryDelayMs) + jitter;
    retryDelayMs = Math.min(15_000, Math.round(retryDelayMs * 1.7));

    reconnectTimer = window.setTimeout(() => {
      reconnectTimer = null;
      openSocket();
    }, delay);
  };

  const handleZombieOrClosed = (reason: string, closeCode?: number) => {
    const oldSocket = ws;
    clearSocketTimers();
    detachAndKillSocket(oldSocket);
    pendingLiveEvents = [];
    if (closedByCaller) return;
    wasDisconnected = true;
    consecutiveWsFailures += 1;

    if (closeCode === 1008 || closeCode === 4401) {
      updateStatus({
        lastWsCloseCode: closeCode,
        lastCheckAt: Date.now(),
        lastErrorCode: 'auth_expired',
        lastError: tl(
          `实时通道鉴权失败 (WS ${closeCode})，登录会话可能已失效，请重新登录`,
          `Realtime auth rejected (WS ${closeCode}) — session may have expired`
        ),
      });
    } else if (reason === 'handshake_timeout') {
      updateStatus({
        lastWsCloseCode: closeCode ?? null,
        lastCheckAt: Date.now(),
        lastErrorCode: 'ws_handshake_timeout',
        lastError: tl(
          'WebSocket 握手超时（8s），正在重试或切至 HTTP 兼容同步',
          'WebSocket handshake timed out (8s) — retrying or switching to HTTP sync'
        ),
      });
    } else if (reason === 'pong_timeout' || reason === 'wake_probe_timeout') {
      updateStatus({
        lastWsCloseCode: closeCode ?? null,
        lastCheckAt: Date.now(),
        lastErrorCode: 'pong_timeout',
        lastError: tl(
          '连接心跳超时（网络切换或设备休眠后连接已失效），正在自动重连',
          'Heartbeat timed out after sleep or network switch — reconnecting'
        ),
      });
    } else {
      updateStatus({
        lastWsCloseCode: closeCode ?? null,
        lastCheckAt: Date.now(),
        lastErrorCode: 'ws_closed',
        lastError: closeCode
          ? tl(
              `实时连接中断 (WS ${closeCode})，正在尝试重连`,
              `Realtime socket closed (WS ${closeCode}) — reconnecting`
            )
          : tl('实时连接已断开，正在尝试重连', 'Realtime connection dropped — reconnecting'),
      });
    }

    scheduleReconnect(reason === 'pong_timeout' || reason === 'wake_probe_timeout');
  };

  const openSocket = (opts?: { ignoreNavigatorOffline?: boolean }) => {
    if (closedByCaller) return;
    if (isEffectivelyOffline(opts?.ignoreNavigatorOffline)) {
      updateStatus({
        state: 'offline',
        disconnectedSince: currentStatus.disconnectedSince ?? Date.now(),
        lastError:
          currentStatus.lastError ??
          tl('设备报告处于离线状态，正在定期实测服务器连通性', 'Device reports offline — periodically probing server'),
        lastErrorCode: currentStatus.lastErrorCode ?? 'browser_offline',
      });
      ensureOfflineRecoveryTimer();
      return;
    }

    clearReconnectTimer();
    clearSocketTimers();
    detachAndKillSocket(ws);

    let wsUrl: string;
    try {
      wsUrl = resolveWsUrl();
    } catch {
      consecutiveWsFailures += 1;
      scheduleReconnect();
      return;
    }

    let socket: WebSocket;
    try {
      socket = new WebSocket(wsUrl);
    } catch {
      consecutiveWsFailures += 1;
      scheduleReconnect();
      return;
    }
    ws = socket;
    let handshakeReceived = false;

    // If TCP opens or hangs without sending `ws.connected` within 8s, treat as failed attempt
    const handshakeTimeout = window.setTimeout(() => {
      if (!handshakeReceived && ws === socket && !closedByCaller) {
        handleZombieOrClosed('handshake_timeout');
      }
    }, 8_000);

    socket.onopen = () => {
      if (ws !== socket || closedByCaller) return;
      retryDelayMs = 800;
      heartbeatTimer = window.setInterval(() => {
        if (ws === socket && socket.readyState === WebSocket.OPEN) {
          sendPing(socket, PONG_TIMEOUT_MS, false);
        }
      }, HEARTBEAT_INTERVAL_MS);
    };

    socket.onmessage = (ev) => {
      if (ws !== socket || closedByCaller) return;
      // Any valid inbound server frame proves the TCP link is alive
      if (pongTimer !== null && pendingPingId !== null) {
        // Keep pongTimer active only until ws.pong clears it, or reset on any real traffic
        // (Resetting on real traffic avoids false timeouts during heavy replay bursts!)
        window.clearTimeout(pongTimer);
        pongTimer = null;
      }

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      const topic = typeof parsed.topic === 'string' ? parsed.topic : '';
      if (!topic) return;

      if (topic === 'ws.pong') {
        const frame = parsed as unknown as WsPongFrame;
        if (pendingPingSentAt > 0 && (frame.id === undefined || frame.id === pendingPingId)) {
          const latencyMs = Math.max(0, Date.now() - pendingPingSentAt);
          updateStatus({ latencyMs });
        }
        const shouldCheckResume = pendingProbeNeedsResumeCheck;
        pendingPingId = null;
        pendingProbeNeedsResumeCheck = false;
        if (
          shouldCheckResume &&
          !resumeInFlight &&
          lastEventSeq > 0 &&
          typeof frame.latestEventSeq === 'number' &&
          frame.latestEventSeq > lastEventSeq
        ) {
          sendResume(socket);
        }
        return;
      }

      if (topic === 'ws.connected') {
        window.clearTimeout(handshakeTimeout);
        handshakeReceived = true;
        consecutiveWsFailures = 0;
        reconnectAttempt = 0;
        retryDelayMs = 800;
        bypassNavigatorOfflineUntil = Date.now() + 90_000;
        stopHttpFallback();
        stopOfflineRecoveryTimer();

        const frame = parsed as unknown as WsConnectedFrame;
        const remoteLatestSeq =
          typeof frame.latestEventSeq === 'number' && Number.isFinite(frame.latestEventSeq)
            ? Math.max(0, Math.floor(frame.latestEventSeq))
            : 0;
        const remoteInstanceId = typeof frame.instanceId === 'string' ? frame.instanceId : '';

        updateStatus({
          state: 'connected',
          checking: false,
          lastConnectedAt: Date.now(),
          lastCheckAt: Date.now(),
          disconnectedSince: null,
          reconnectAttempt: 0,
          lastError: null,
          lastErrorCode: null,
          lastWsCloseCode: null,
        });

        // Legacy v1 server fallback
        if (frame.protocolVersion !== 2) {
          if (hasCompletedHandshake || wasDisconnected) {
            emit({ topic: 'ws.reconnected', payload: { reason: 'legacy_v1_reconnect' } });
          }
          hasCompletedHandshake = true;
          wasDisconnected = false;
          return;
        }

        // Protocol v2 deterministic cursor sync
        const instanceChanged = Boolean(
          serverInstanceId && remoteInstanceId && serverInstanceId !== remoteInstanceId
        );

        if (instanceChanged) {
          serverInstanceId = remoteInstanceId;
          lastEventSeq = remoteLatestSeq;
          persistCursor();
          if (hasCompletedHandshake || wasDisconnected) {
            emit({ topic: 'ws.reconnected', payload: { reason: 'instance_changed' } });
          }
        } else if (lastEventSeq === 0) {
          serverInstanceId = remoteInstanceId;
          lastEventSeq = remoteLatestSeq;
          persistCursor();
          if (wasDisconnected) {
            emit({ topic: 'ws.reconnected', payload: { reason: 'cold_reconnect' } });
          }
        } else if (remoteLatestSeq > lastEventSeq) {
          if (remoteInstanceId) serverInstanceId = remoteInstanceId;
          sendResume(socket);
        } else if (remoteLatestSeq < lastEventSeq) {
          serverInstanceId = remoteInstanceId;
          lastEventSeq = remoteLatestSeq;
          persistCursor();
          emit({ topic: 'ws.reconnected', payload: { reason: 'cursor_ahead' } });
        } else {
          // Completely caught up (0 missed events)
          if (remoteInstanceId) serverInstanceId = remoteInstanceId;
          persistCursor();
        }

        hasCompletedHandshake = true;
        wasDisconnected = false;
        return;
      }

      if (topic === 'ws.replay') {
        const frame = parsed as unknown as WsReplayFrame;
        if (resumeTimeoutTimer !== null) {
          window.clearTimeout(resumeTimeoutTimer);
          resumeTimeoutTimer = null;
        }
        const events = Array.isArray(frame.events) ? frame.events : [];
        applyReplayBatch(events, frame.nextEventSeq, frame.latestEventSeq, frame.instanceId);
        if (frame.hasMore && socket.readyState === WebSocket.OPEN) {
          sendResume(socket);
        } else {
          resumeInFlight = false;
          drainPendingLiveEvents();
        }
        return;
      }

      if (topic === 'ws.resync_required') {
        const frame = parsed as unknown as WsResyncRequiredFrame;
        if (resumeTimeoutTimer !== null) {
          window.clearTimeout(resumeTimeoutTimer);
          resumeTimeoutTimer = null;
        }
        resumeInFlight = false;
        pendingLiveEvents = [];
        if (frame.instanceId) serverInstanceId = frame.instanceId;
        if (typeof frame.latestEventSeq === 'number' && Number.isFinite(frame.latestEventSeq)) {
          lastEventSeq = Math.max(0, Math.floor(frame.latestEventSeq));
        }
        persistCursor();
        emit({
          topic: 'ws.reconnected',
          payload: { reason: frame.reason ?? 'resync_required' },
        });
        return;
      }

      // Live domain event
      const liveEv: RealtimeClientEvent = {
        topic,
        payload: parsed.payload,
        eventSeq: typeof parsed.eventSeq === 'number' ? parsed.eventSeq : undefined,
        timestamp: typeof parsed.timestamp === 'string' ? parsed.timestamp : undefined,
        replayed: false,
      };

      if (resumeInFlight && typeof liveEv.eventSeq === 'number' && liveEv.eventSeq > 0) {
        if (pendingLiveEvents.length < MAX_PENDING_LIVE_BUFFER) {
          pendingLiveEvents.push(liveEv);
        }
        return;
      }

      if (typeof liveEv.eventSeq === 'number' && liveEv.eventSeq > 0) {
        if (liveEv.eventSeq <= lastEventSeq) {
          // Strict deduplication: already applied via replay or HTTP fallback
          return;
        }
        lastEventSeq = liveEv.eventSeq;
        persistCursor();
      }

      emit(liveEv);
    };

    socket.onclose = (ev) => {
      window.clearTimeout(handshakeTimeout);
      if (ws !== socket) return;
      handleZombieOrClosed('socket_closed', ev?.code);
    };

    socket.onerror = () => {
      // onclose will follow cleanly; handshakeTimeout protects stuck CONNECTING sockets
    };
  };

  const probeOrReconnectOnWake = (source: 'visibility' | 'focus' | 'online' | 'pageshow') => {
    if (closedByCaller) return;
    const now = Date.now();
    if (source !== 'online' && now - lastWakeProbeAt < 1_500) {
      return;
    }
    lastWakeProbeAt = now;

    // NEVER deadlock on stale Android/iOS WebView `navigator.onLine === false` on wake!
    // Actively test `/api/health` first so returning from sleep/background always self-heals.
    if (isEffectivelyOffline()) {
      if (probeInFlight) return;
      probeInFlight = true;
      updateStatus({ checking: true });
      void probeServerHealth(3_500)
        .then((probe) => {
          updateStatus({ checking: false, lastCheckAt: Date.now() });
          if (closedByCaller) return;
          if (probe.reachable) {
            stopOfflineRecoveryTimer();
            consecutiveWsFailures = 0;
            retryDelayMs = 800;
            updateStatus({
              state: 'reconnecting',
              latencyMs: probe.latencyMs,
              lastError: null,
              lastErrorCode: null,
            });
            openSocket({ ignoreNavigatorOffline: true });
          } else {
            updateStatus({
              state: 'offline',
              disconnectedSince: currentStatus.disconnectedSince ?? now,
              lastError: probe.error,
              lastErrorCode: probe.code,
            });
            ensureOfflineRecoveryTimer();
          }
        })
        .finally(() => {
          probeInFlight = false;
        });
      return;
    }

    const sleptLongMs = hiddenSinceAt ? now - hiddenSinceAt : 0;
    hiddenSinceAt = null;

    if (source === 'online') {
      consecutiveWsFailures = 0;
      retryDelayMs = 800;
      stopHttpFallback();
      stopOfflineRecoveryTimer();
    }

    if (!ws || ws.readyState !== WebSocket.OPEN) {
      retryDelayMs = 800;
      consecutiveWsFailures = Math.min(consecutiveWsFailures, DEGRADED_AFTER_WS_FAILURES - 1);
      openSocket();
      return;
    }

    // Active liveness probe: NEVER blindly assume readyState === OPEN after sleep/network change!
    sendPing(ws, WAKE_PROBE_TIMEOUT_MS, sleptLongMs >= 15_000 || source === 'online');
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      hiddenSinceAt = Date.now();
    } else if (document.visibilityState === 'visible') {
      probeOrReconnectOnWake('visibility');
    }
  };

  const onWindowFocus = () => {
    probeOrReconnectOnWake('focus');
  };

  const onWindowPageShow = () => {
    probeOrReconnectOnWake('pageshow');
  };

  const onWindowOnline = () => {
    probeOrReconnectOnWake('online');
  };

  const onWindowOffline = () => {
    if (closedByCaller) return;
    clearSocketTimers();
    clearReconnectTimer();
    stopHttpFallback();
    detachAndKillSocket(ws);
    wasDisconnected = true;
    updateStatus({
      state: 'offline',
      disconnectedSince: currentStatus.disconnectedSince ?? Date.now(),
      lastCheckAt: Date.now(),
      lastErrorCode: 'browser_offline',
      lastError: tl(
        '系统报告网络已断开，正在自动检测恢复（可点击随时手动重测）',
        'System reported network offline — auto-checking for recovery (tap to test anytime)'
      ),
    });
    ensureOfflineRecoveryTimer();
  };

  activeForceReconnect = async (): Promise<RealtimeReconnectResult> => {
    if (closedByCaller) {
      return {
        ok: false,
        state: 'offline',
        latencyMs: null,
        message: tl('实时同步已关闭', 'Realtime sync closed'),
        errorCode: null,
      };
    }

    consecutiveWsFailures = 0;
    reconnectAttempt = 0;
    retryDelayMs = 800;
    stopHttpFallback();
    stopOfflineRecoveryTimer();
    clearReconnectTimer();
    clearSocketTimers();
    detachAndKillSocket(ws);
    wasDisconnected = true;

    updateStatus({
      state: 'reconnecting',
      checking: true,
      reconnectAttempt: 1,
      lastError: null,
      lastErrorCode: null,
      disconnectedSince: currentStatus.disconnectedSince ?? Date.now(),
    });

    // Step 1: ALWAYS run a real HTTP `/api/health` test — NEVER let stale WebView `navigator.onLine === false` block recovery!
    const probe = await probeServerHealth(5_000);
    if (closedByCaller) {
      return {
        ok: false,
        state: 'offline',
        latencyMs: probe.latencyMs,
        message: tl('重连已取消', 'Reconnect cancelled'),
        errorCode: null,
      };
    }

    if (!probe.reachable) {
      updateStatus({
        state: 'offline',
        checking: false,
        lastCheckAt: Date.now(),
        latencyMs: probe.latencyMs,
        lastError: probe.error,
        lastErrorCode: probe.code,
        disconnectedSince: currentStatus.disconnectedSince ?? Date.now(),
      });
      ensureOfflineRecoveryTimer();
      return {
        ok: false,
        state: 'offline',
        latencyMs: probe.latencyMs,
        message:
          probe.error ||
          tl('无法连接服务器，请检查网络连接', 'Unable to reach server — check your network'),
        errorCode: probe.code,
      };
    }

    // Step 2: Server IS reachable! Force-open WebSocket ignoring stale navigator.onLine
    updateStatus({
      state: 'reconnecting',
      checking: true,
      latencyMs: probe.latencyMs,
      lastCheckAt: Date.now(),
      lastError: null,
      lastErrorCode: null,
    });
    openSocket({ ignoreNavigatorOffline: true });

    // Wait briefly (up to 3.5s) to observe WS handshake outcome so the user gets immediate definitive feedback
    const waitStart = Date.now();
    while (!closedByCaller && Date.now() - waitStart < 3_500) {
      if (currentStatus.state === 'connected') {
        updateStatus({ checking: false });
        return {
          ok: true,
          state: 'connected',
          latencyMs: probe.latencyMs,
          message: tl(
            `已重新连接服务器（延迟 ${probe.latencyMs ?? 0}ms）`,
            `Reconnected to server (${probe.latencyMs ?? 0}ms)`
          ),
          errorCode: null,
        };
      }
      if (currentStatus.lastErrorCode === 'auth_expired') {
        updateStatus({ checking: false });
        return {
          ok: false,
          state: currentStatus.state,
          latencyMs: probe.latencyMs,
          message:
            currentStatus.lastError ||
            tl('登录会话已过期，请重新登录', 'Session expired — please sign in again'),
          errorCode: 'auth_expired',
        };
      }
      await new Promise((r) => window.setTimeout(r, 150));
    }

    updateStatus({ checking: false, lastCheckAt: Date.now() });
    if (currentStatus.state === 'connected') {
      return {
        ok: true,
        state: 'connected',
        latencyMs: probe.latencyMs,
        message: tl(
          `已重新连接服务器（延迟 ${probe.latencyMs ?? 0}ms）`,
          `Reconnected to server (${probe.latencyMs ?? 0}ms)`
        ),
        errorCode: null,
      };
    }

    // Server /api/health succeeded, so trigger HTTP fallback immediately if WS still hasn't completed
    enterHttpFallback();
    return {
      ok: true,
      state: currentStatus.state,
      latencyMs: probe.latencyMs,
      message: tl(
        `服务器可达（${probe.latencyMs ?? 0}ms），已启用 HTTP 备用同步并继续尝试恢复 WebSocket`,
        `Server reachable (${probe.latencyMs ?? 0}ms) — synced over HTTP while restoring WebSocket`
      ),
      errorCode: currentStatus.lastErrorCode,
    };
  };

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('focus', onWindowFocus);
  window.addEventListener('pageshow', onWindowPageShow);
  window.addEventListener('online', onWindowOnline);
  window.addEventListener('offline', onWindowOffline);

  // Also hook native Capacitor App foreground resume safely (handles both sync & Promise addListener return!)
  let removeCapacitorAppListener: (() => void) | null = null;
  try {
    const w = window as Window & {
      Capacitor?: {
        isNativePlatform?: () => boolean;
        Plugins?: {
          App?: {
            addListener?: (
              eventName: 'appStateChange',
              cb: (state: { isActive?: boolean }) => void
            ) => Promise<{ remove: () => void }> | { remove: () => void };
          };
        };
      };
    };
    const appPlugin = w.Capacitor?.isNativePlatform?.() ? w.Capacitor.Plugins?.App : undefined;
    if (appPlugin?.addListener) {
      const handle = appPlugin.addListener('appStateChange', (st) => {
        if (st?.isActive) {
          probeOrReconnectOnWake('visibility');
        } else {
          hiddenSinceAt = Date.now();
        }
      });
      if (handle && typeof (handle as { remove?: unknown }).remove === 'function') {
        removeCapacitorAppListener = () => (handle as { remove: () => void }).remove();
      } else if (handle && typeof (handle as Promise<{ remove: () => void }>).then === 'function') {
        void (handle as Promise<{ remove: () => void }>)
          .then((resolved) => {
            if (closedByCaller) {
              resolved?.remove?.();
            } else {
              removeCapacitorAppListener = () => resolved?.remove?.();
            }
          })
          .catch(() => {});
      }
    }
  } catch {
    // ignore non-Capacitor environments
  }

  updateStatus({
    state: isEffectivelyOffline() ? 'offline' : 'connecting',
    lastEventSeq,
    reconnectAttempt: 0,
    checking: false,
    lastError: null,
    lastErrorCode: null,
  });

  if (isEffectivelyOffline()) {
    // Even if WebView boots with stale navigator.onLine === false, actively verify /api/health once!
    probeOrReconnectOnWake('visibility');
  } else {
    openSocket();
  }

  const teardown = () => {
    if (closedByCaller) return;
    closedByCaller = true;
    if (activeEngineTeardown === teardown) {
      activeEngineTeardown = null;
    }
    activeForceReconnect = null;
    clearSocketTimers();
    clearReconnectTimer();
    stopHttpFallback();
    stopOfflineRecoveryTimer();
    removeCapacitorAppListener?.();
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('focus', onWindowFocus);
    window.removeEventListener('pageshow', onWindowPageShow);
    window.removeEventListener('online', onWindowOnline);
    window.removeEventListener('offline', onWindowOffline);
    detachAndKillSocket(ws);
  };
  activeEngineTeardown = teardown;
  return teardown;
}
