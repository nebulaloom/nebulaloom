import type { SlotGrant, TytalkRoom, VideoTrackInfo } from '@tytalk/sdk';
import { stopStreamTracks, type PreCapturedMediaResult } from './media-permissions';

export type ListenState = 'connected' | 'offline' | 'reconnecting';
export const LISTEN_GRACE_MS = 30_000;

export function isListenAuthError(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 401 || status === 403;
}

// SDK networkState aggregates every transport. A failed camera or video subscription
// must not expire the meeting's lease while the audio listener is still healthy.
export function watchTytalkListen(
  room: TytalkRoom,
  onState: (state: ListenState) => void,
  onFailure: (auth: boolean) => void,
  initialDeadline = Date.now() + LISTEN_GRACE_MS
) {
  const controller = new AbortController();
  const options = { signal: controller.signal };
  let joined = false;
  let state: ListenState = 'reconnecting';
  let recovering = false;
  let deadline = initialDeadline;
  let timer = setTimeout(() => fail(false), Math.max(0, deadline - Date.now()));
  function stop() {
    clearTimeout(timer);
    controller.abort();
  }
  function fail(auth: boolean) {
    if (controller.signal.aborted) return;
    stop();
    onFailure(auth);
  }
  function current() {
    // Timers can be suspended in a background WebView. Never renew a stale
    // lease from a focus/online callback before the timeout has run.
    if (deadline && Date.now() >= deadline) fail(false);
    return !controller.signal.aborted;
  }
  function change(next: ListenState) {
    if (!joined || !current() || next === state) return;
    if (next === 'connected') {
      clearTimeout(timer);
      deadline = 0;
    } else if (!deadline) {
      deadline = Date.now() + LISTEN_GRACE_MS;
      timer = setTimeout(() => fail(false), LISTEN_GRACE_MS);
    }
    state = next;
    onState(state);
  }
  function transport(value: string) {
    if (!value || recovering || state === 'offline') return;
    change(value === 'connected' ? 'connected' : 'reconnecting');
  }
  room.addEventListener('networkStateChange', ({ detail }) => {
    if (detail.state === 'offline') change('offline');
    if (detail.state === 'connected') {
      recovering = false;
      change('connected');
    }
  }, options);
  room.addEventListener('connectionState', ({ detail }) => {
    if (detail.side === 'listen') transport(detail.state);
  }, options);
  room.addEventListener('stats', ({ detail }) => transport(detail.listenState), options);
  room.addEventListener('reconnecting', ({ detail }) => {
    if (detail.side !== 'listen') return;
    recovering = true;
    change('reconnecting');
  }, options);
  room.addEventListener('reconnected', ({ detail }) => {
    if (detail.side !== 'listen') return;
    recovering = false;
    change('connected');
  }, options);
  room.addEventListener('reconnectFailed', ({ detail }) => {
    // The SDK emits this on the first 401/403 or after its retry budget.
    // Otherwise its watchdog can start another *entire* retry cycle.
    if (detail.side === 'listen') fail(isListenAuthError(detail.error) || isListenAuthError(detail));
  }, options);
  room.addEventListener('error', ({ detail }) => {
    if (detail.side === 'listen' && isListenAuthError(detail)) fail(true);
  }, options);
  return {
    stop,
    canBeat: () => joined && current(),
    joined() {
      if (!current()) return false;
      joined = true;
      if (room.networkState === 'connected' || room.networkState === 'offline') change(room.networkState);
      return true;
    },
  };
}

// React StrictMode replays setup/cleanup/setup synchronously. Only the last
// owner of the *same promise* may discard its result, even if it arrives late.
const captureOwners = new WeakMap<Promise<PreCapturedMediaResult>, object>();
export function claimGestureCapture(promise?: Promise<PreCapturedMediaResult>) {
  const owner = {};
  if (promise) captureOwners.set(promise, owner);
  let finished = false;
  const result = promise?.catch((error: unknown) => ({ stream: null, error }));
  const current = () => promise && captureOwners.get(promise) === owner;
  function release() {
    if (finished) return;
    finished = true;
    void result?.then(({ stream }) => {
      if (current() && stream?.getTracks().some(t => t && t.readyState !== 'ended')) stopStreamTracks(stream);
    });
  }
  return {
    async stream() {
      const pre = await result;
      if (finished || !current() || !pre) return undefined;
      if (pre.error) throw pre.error;
      return pre.stream?.getTracks().some(t => t?.readyState === 'live') ? pre.stream : undefined;
    },
    handOff() { finished = true; },
    release,
  };
}

function validSlot(item: SlotGrant | VideoTrackInfo | null | undefined) {
  return item && typeof item.uid === 'string' && item.uid.trim() &&
    Number.isSafeInteger(item.slot) && item.slot >= 0;
}

export function audioGrants(value: unknown): SlotGrant[] {
  if (!Array.isArray(value)) return [];
  return value.filter(g => validSlot(g) && (g.source_kind === 'mic' || g.source_kind === 'music'));
}

export function videoTracks(value: unknown): VideoTrackInfo[] {
  if (!Array.isArray(value)) return [];
  return value.filter(t => validSlot(t) && (t.source_kind === 'camera' || t.source_kind === 'screen'));
}

// 1.3.0 still puts a directed reroute_listen target into the public listenRegion
// before emitting reconnecting, but omits it from the next direct listen offer.
// Compare with the last confirmed assignment; don't pin ordinary reconnects or
// override a supplied preference / the SDK's staged ICE fallback assignment.
export function listenRouting(request = globalThis.fetch.bind(globalThis)) {
  let assigned = '';
  let target = '';
  let recovering = false;
  return {
    bind(room: TytalkRoom) {
      const remember = () => { assigned = room.listenRegion; target = ''; recovering = false; };
      room.addEventListener('joined', remember);
      room.addEventListener('reconnected', ({ detail }) => {
        if (detail.side === 'listen') remember();
      });
      room.addEventListener('reconnecting', ({ detail }) => {
        if (detail.side !== 'listen') return;
        const region = room.listenRegion;
        target = !recovering && !room.preferredRegion && region !== assigned && typeof region === 'string' &&
          /^[a-z0-9_-]{1,64}$/i.test(region) ? region : '';
        recovering = true;
      });
    },
    fetch(input: RequestInfo | URL, init?: RequestInit) {
      if (target && typeof input === 'string' && input.endsWith('/api/v1/media/listen') &&
          init?.method === 'POST' && typeof init.body === 'string') {
        const region = target;
        target = '';
        const body = JSON.parse(init.body);
        if (body.region_auto === true && !body.preferred_region) {
          init = { ...init, body: JSON.stringify({ ...body, preferred_region: region }) };
        }
      }
      return request(input, init);
    },
  };
}
