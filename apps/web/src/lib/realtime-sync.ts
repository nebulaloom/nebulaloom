import {
  getActiveServerToken,
  getActiveServerUrl,
  resolveApiUrl,
  resolveWsUrl,
} from './server-connection';

export type RealtimeConnectionState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'degraded_http'
  | 'offline';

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
const DEGRADED_AFTER_WS_FAILURES = 3;
const CURSOR_COLD_BOOT_MAX_AGE_MS = 30 * 60 * 1000;
const MAX_PENDING_LIVE_BUFFER = 500;

const realtimeListeners = new Set<RealtimeEventListener>();
const statusListeners = new Set<RealtimeStatusListener>();

let currentStatus: RealtimeStatusSnapshot = {
  state: 'connecting',
  lastEventSeq: 0,
  lastConnectedAt: null,
  disconnectedSince: null,
  reconnectAttempt: 0,
  latencyMs: null,
};

let activeForceReconnect: (() => void) | null = null;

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

export function forceReconnectRealtime(): void {
  activeForceReconnect?.();
}

function updateStatus(patch: Partial<RealtimeStatusSnapshot>): void {
  const next: RealtimeStatusSnapshot = { ...currentStatus, ...patch };
  if (
    next.state === currentStatus.state &&
    next.lastEventSeq === currentStatus.lastEventSeq &&
    next.reconnectAttempt === currentStatus.reconnectAttempt &&
    next.latencyMs === currentStatus.latencyMs &&
    next.lastConnectedAt === currentStatus.lastConnectedAt &&
    next.disconnectedSince === currentStatus.disconnectedSince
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

/**
 * Filter out superseded ringing invites inside a replay batch so reconnecting
 * after a missed/cancelled call never briefly triggers a phantom ringtone.
 */
function pruneSupersededCallInvites(
  events: Array<{ topic: string; payload: unknown; eventSeq?: number; timestamp?: string }>
): Array<{ topic: string; payload: unknown; eventSeq?: number; timestamp?: string }> {
  const terminatedInviteIds = new Set<string>();
  const terminatedMeetingIds = new Set<string>();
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
    } else if (ev.topic === 'rtc.tytalk.ended') {
      if (typeof p.id === 'string') terminatedMeetingIds.add(p.id);
    }
  }
  if (terminatedInviteIds.size === 0 && terminatedMeetingIds.size === 0) {
    return events;
  }
  return events.filter((ev) => {
    if (ev.topic !== 'rtc.call.incoming') return true;
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    const inviteId = typeof p.inviteId === 'string' ? p.inviteId : '';
    const meetingId = typeof p.meetingId === 'string' ? p.meetingId : '';
    if (inviteId && terminatedInviteIds.has(inviteId)) return false;
    if (meetingId && terminatedMeetingIds.has(meetingId)) return false;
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
  options?: { userId?: string }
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

  let pingSeq = 0;
  let pendingPingId: number | null = null;
  let pendingPingSentAt = 0;
  let pendingProbeNeedsResumeCheck = false;
  let hiddenSinceAt: number | null = null;
  let lastWakeProbeAt = 0;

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

  const emit = (ev: RealtimeClientEvent) => {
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
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      updateStatus({ state: 'offline', disconnectedSince: currentStatus.disconnectedSince ?? Date.now() });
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

      const res = await fetch(resolveApiUrl(`/api/events/since?${params.toString()}`), {
        method: 'GET',
        credentials: 'include',
        headers,
      });
      if (!res.ok) return;
      const data = (await res.json()) as HttpSinceResponse;
      if (!data.ok) return;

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
    } catch {
      // Transient HTTP error — keep polling on next tick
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
        if (!closedByCaller && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
          openSocket();
        }
      }, HTTP_WS_RECOVERY_INTERVAL_MS);
    }
  };

  const scheduleReconnect = (immediate = false) => {
    if (closedByCaller) return;
    clearReconnectTimer();

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      stopHttpFallback();
      updateStatus({
        state: 'offline',
        disconnectedSince: currentStatus.disconnectedSince ?? Date.now(),
      });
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

  const handleZombieOrClosed = (_reason: string) => {
    const oldSocket = ws;
    clearSocketTimers();
    detachAndKillSocket(oldSocket);
    pendingLiveEvents = [];
    if (closedByCaller) return;
    wasDisconnected = true;
    consecutiveWsFailures += 1;
    scheduleReconnect(_reason === 'pong_timeout' || _reason === 'wake_probe_timeout');
  };

  const openSocket = () => {
    if (closedByCaller) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      updateStatus({
        state: 'offline',
        disconnectedSince: currentStatus.disconnectedSince ?? Date.now(),
      });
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
        stopHttpFallback();

        const frame = parsed as unknown as WsConnectedFrame;
        const remoteLatestSeq =
          typeof frame.latestEventSeq === 'number' && Number.isFinite(frame.latestEventSeq)
            ? Math.max(0, Math.floor(frame.latestEventSeq))
            : 0;
        const remoteInstanceId = typeof frame.instanceId === 'string' ? frame.instanceId : '';

        updateStatus({
          state: 'connected',
          lastConnectedAt: Date.now(),
          disconnectedSince: null,
          reconnectAttempt: 0,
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

    socket.onclose = () => {
      window.clearTimeout(handshakeTimeout);
      if (ws !== socket) return;
      handleZombieOrClosed('socket_closed');
    };

    socket.onerror = () => {
      // onclose will follow cleanly; handshakeTimeout protects stuck CONNECTING sockets
    };
  };

  const probeOrReconnectOnWake = (source: 'visibility' | 'focus' | 'online') => {
    if (closedByCaller) return;
    const now = Date.now();
    if (source !== 'online' && now - lastWakeProbeAt < 1_500) {
      return;
    }
    lastWakeProbeAt = now;

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      updateStatus({
        state: 'offline',
        disconnectedSince: currentStatus.disconnectedSince ?? now,
      });
      return;
    }

    const sleptLongMs = hiddenSinceAt ? now - hiddenSinceAt : 0;
    hiddenSinceAt = null;

    if (source === 'online') {
      consecutiveWsFailures = 0;
      retryDelayMs = 800;
      stopHttpFallback();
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
    });
  };

  activeForceReconnect = () => {
    if (closedByCaller) return;
    consecutiveWsFailures = 0;
    reconnectAttempt = 0;
    retryDelayMs = 800;
    stopHttpFallback();
    clearReconnectTimer();
    clearSocketTimers();
    detachAndKillSocket(ws);
    wasDisconnected = true;
    updateStatus({
      state: 'reconnecting',
      reconnectAttempt: 1,
      disconnectedSince: currentStatus.disconnectedSince ?? Date.now(),
    });
    openSocket();
  };

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('focus', onWindowFocus);
  window.addEventListener('online', onWindowOnline);
  window.addEventListener('offline', onWindowOffline);

  updateStatus({
    state: typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'connecting',
    lastEventSeq,
    reconnectAttempt: 0,
  });

  openSocket();

  return () => {
    closedByCaller = true;
    activeForceReconnect = null;
    clearSocketTimers();
    clearReconnectTimer();
    stopHttpFallback();
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('focus', onWindowFocus);
    window.removeEventListener('online', onWindowOnline);
    window.removeEventListener('offline', onWindowOffline);
    detachAndKillSocket(ws);
  };
}
