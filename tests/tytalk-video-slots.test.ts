import { describe, expect, it, vi } from 'vitest';
import { TytalkRoom } from '@tytalk/sdk';
import { listenRouting, watchTytalkListen } from '../apps/web/src/lib/tytalk-recovery';

class FakeDataChannel {
  readyState = 'open';
  onmessage: ((ev: { data: string }) => void) | null = null;
  sent: string[] = [];
  send(data: string) {
    this.sent.push(data);
  }
}

class FakeTrack {
  id: string;
  kind: 'audio' | 'video';
  enabled = true;
  readyState = 'live';
  contentHint = '';
  private listeners = new Map<string, Set<() => void>>();

  constructor(id: string, kind: 'audio' | 'video') {
    this.id = id;
    this.kind = kind;
  }

  addEventListener(name: string, fn: () => void) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name)!.add(fn);
  }

  stop() {
    this.readyState = 'ended';
    for (const fn of this.listeners.get('ended') ?? []) fn();
  }
}

class FakeMediaStream {
  private tracks: FakeTrack[];
  constructor(tracks: FakeTrack[]) {
    this.tracks = tracks;
  }
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video');
  }
}

class FakeRTCPeerConnection {
  static instances: FakeRTCPeerConnection[] = [];
  iceGatheringState = 'complete';
  connectionState = 'connected';
  localDescription: { sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  ontrack: ((ev: { track: FakeTrack; receiver: object; streams: FakeMediaStream[] }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  dataChannel: FakeDataChannel | null = null;
  transceivers: Array<{ kind: string; direction: string }> = [];

  receivers: Array<{ kind: string; playoutDelayHint?: number; jitterBufferTarget?: number }> = [];

  constructor() {
    FakeRTCPeerConnection.instances.push(this);
  }

  addEventListener() {}
  removeEventListener() {}
  addTrack() {}
  getSenders() {
    return [];
  }
  createDataChannel() {
    this.dataChannel = new FakeDataChannel();
    return this.dataChannel;
  }
  addTransceiver(kind: string, init: { direction: string }) {
    this.transceivers.push({ kind, direction: init.direction });
  }
  async createOffer() {
    return { type: 'offer', sdp: 'v=0\r\n' };
  }
  async setLocalDescription(desc: { sdp: string }) {
    this.localDescription = desc;
  }
  async setRemoteDescription(desc: { type: string; sdp: string }) {
    this.remoteDescription = desc;
    // Mirror real WebRTC behavior: fire ontrack ONCE per recvonly transceiver upon remote answer
    const audioRecvCount = this.transceivers.filter(
      (t) => t.kind === 'audio' && t.direction === 'recvonly'
    ).length;
    for (let i = 0; i < audioRecvCount; i++) {
      const track = new FakeTrack(`slot_${i}`, 'audio');
      const receiver: { kind: string; playoutDelayHint?: number; jitterBufferTarget?: number } = {
        kind: 'audio',
        playoutDelayHint: undefined,
        jitterBufferTarget: undefined,
      };
      this.receivers.push(receiver);
      this.ontrack?.({ track, receiver, streams: [new FakeMediaStream([track])] });
    }
    const videoRecvCount = this.transceivers.filter(
      (t) => t.kind === 'video' && t.direction === 'recvonly'
    ).length;
    for (let i = 0; i < videoRecvCount; i++) {
      const track = new FakeTrack(`vslot_${i}`, 'video');
      const receiver: { kind: string; playoutDelayHint?: number; jitterBufferTarget?: number } = {
        kind: 'video',
        playoutDelayHint: undefined,
        jitterBufferTarget: undefined,
      };
      this.receivers.push(receiver);
      const stream = new FakeMediaStream([track]);
      this.ontrack?.({ track, receiver, streams: [stream] });
    }
  }
  close() {
    this.connectionState = 'closed';
  }
}

describe('TyTalk SDK: virtual video/screen slots & synchronized mic events', () => {
  it('Retains virtual video slots across empty video_tracks updates so later camera & screen share render immediately', async () => {
    FakeRTCPeerConnection.instances = [];
    const origMediaStream = globalThis.MediaStream;
    (globalThis as unknown as { MediaStream: unknown }).MediaStream = FakeMediaStream;

    try {
      const fakeFetch = async (url: string) => {
        if (url.endsWith('/api/v1/media/listen')) {
          return new Response(
            JSON.stringify({ node_id: 'l1', slot_count: 8, room_epoch: 1, grants: [], answer_sdp: 'v=0\r\n' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.endsWith('/api/v1/media/video/subscribe')) {
          return new Response(
            JSON.stringify({ node_id: 'v1', slot_count: 5, answer_sdp: 'v=0\r\n', video_tracks: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.endsWith('/api/v1/media/publish')) {
          return new Response(
            JSON.stringify({ node_id: 's1', slot: 0, slot_epoch: 1, answer_sdp: 'v=0\r\n', grants: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      };

      const room = new TytalkRoom({
        baseUrl: 'https://app.tytalk.cn',
        roomToken: 'tok_test',
        uid: 'alice-1111',
        slotCount: 8,
        fetch: fakeFetch as unknown as typeof fetch,
        RTCPeerConnection: FakeRTCPeerConnection as unknown as typeof RTCPeerConnection,
      });

      const receivedSlots: Record<number, unknown> = {};
      const videoTrackEvents: Array<Array<{ slot: number; uid: string; source_kind: string }>> = [];
      const speakingEvents: Array<{ speaking: boolean; muted?: boolean }> = [];
      const muteEvents: Array<{ muted: boolean }> = [];

      room.addEventListener('videoTrack', (ev) => {
        const d = (ev as CustomEvent<{ slot: number; stream: unknown }>).detail;
        receivedSlots[d.slot] = d.stream;
      });
      room.addEventListener('videoTracks', (ev) => {
        const d = (ev as CustomEvent<{ tracks: Array<{ slot: number; uid: string; source_kind: string }> }>).detail;
        videoTrackEvents.push(d.tracks);
      });
      room.addEventListener('speakingChange', (ev) => {
        speakingEvents.push((ev as CustomEvent<{ speaking: boolean; muted?: boolean }>).detail);
      });
      room.addEventListener('muteChange', (ev) => {
        muteEvents.push((ev as CustomEvent<{ muted: boolean }>).detail);
      });

      // Initially muted before speaking
      expect(room.speaking).toBe(false);
      expect(room.micMuted).toBe(true);

      await room.join();
      await room.subscribeVideo({ videoSlots: 5 });

      // All 5 virtual video slots received & cached in room.getVideoStream()
      for (let i = 0; i < 5; i++) {
        expect(receivedSlots[i]).toBeTruthy();
        expect(room.getVideoStream(i)).toBeTruthy();
      }

      // Simulate DataChannel sending empty video_tracks: [] when nobody has video on yet
      const videoSubPC = FakeRTCPeerConnection.instances[1]!;
      videoSubPC.dataChannel!.onmessage?.({ data: JSON.stringify({ type: 'video_tracks', video_tracks: [] }) });

      // Virtual video slot streams MUST still be intact!
      expect(room.getVideoStream(0)).toBeTruthy();
      expect(room.getVideoStream(1)).toBeTruthy();

      // 10s later, peer turns on camera (slot 0) and screen share (slot 1) without renegotiating ontrack
      videoSubPC.dataChannel!.onmessage?.({
        data: JSON.stringify({
          type: 'video_tracks',
          video_tracks: [
            { slot: 0, uid: 'bob-2222', source_kind: 'camera', track_epoch: 1, codec: 'VP8' },
            { slot: 1, uid: 'bob-2222', source_kind: 'screen', track_epoch: 2, codec: 'VP8' },
          ],
        }),
      });

      const latest = videoTrackEvents[videoTrackEvents.length - 1]!;
      expect(latest).toHaveLength(2);
      expect(room.getVideoStream(latest[0]!.slot)).toBeTruthy();
      expect(room.getVideoStream(latest[1]!.slot)).toBeTruthy();

      // Verify startSpeaking emits BOTH speakingChange(true, muted:false) AND muteChange(false)
      const micTrack = new FakeTrack('mic_0', 'audio');
      const micStream = new FakeMediaStream([micTrack]);
      await room.startSpeaking({ stream: micStream as unknown as MediaStream });
      expect(room.speaking).toBe(true);
      expect(room.micMuted).toBe(false);
      expect(micTrack.enabled).toBe(true);
      expect(speakingEvents[speakingEvents.length - 1]?.speaking).toBe(true);
      expect(muteEvents[muteEvents.length - 1]?.muted).toBe(false);

      // Verify setMuted(true) & setMuted(false) stay strictly in sync with audio track.enabled
      room.setMuted(true);
      expect(room.micMuted).toBe(true);
      expect(micTrack.enabled).toBe(false);
      expect(muteEvents[muteEvents.length - 1]?.muted).toBe(true);

      room.setMuted(false);
      expect(room.micMuted).toBe(false);
      expect(micTrack.enabled).toBe(true);
      expect(muteEvents[muteEvents.length - 1]?.muted).toBe(false);

      await room.leave();
    } finally {
      (globalThis as unknown as { MediaStream: unknown }).MediaStream = origMediaStream;
    }
  });

  it('Uses 100ms jitter buffer for video receivers (adaptive microphone audio), injects bitrate floor hints, and supports independent screen-audio volume', async () => {
    FakeRTCPeerConnection.instances = [];
    const origMediaStream = globalThis.MediaStream;
    (globalThis as unknown as { MediaStream: unknown }).MediaStream = FakeMediaStream;

    const apiCalls: Array<{ path: string; body: Record<string, unknown> }> = [];
    try {
      const fakeFetch = async (url: string, init?: RequestInit) => {
        const path = new URL(url).pathname;
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        apiCalls.push({ path, body });
        if (path === '/api/v1/media/listen') {
          return new Response(
            JSON.stringify({ node_id: 'l1', slot_count: 2, room_epoch: 1, grants: [], answer_sdp: 'v=0\r\n' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (path === '/api/v1/media/video/subscribe') {
          return new Response(
            JSON.stringify({ node_id: 'v1', slot_count: 2, answer_sdp: 'v=0\r\n', video_tracks: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (path === '/api/v1/media/video/publish') {
          return new Response(
            JSON.stringify({
              node_id: 'v1',
              slot: 0,
              answer_sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 VP8/90000\r\n',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (path === '/api/v1/media/publish') {
          return new Response(
            JSON.stringify({ node_id: 'p1', slot: 1, slot_epoch: 1, answer_sdp: 'v=0\r\n' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      };

      const room = new TytalkRoom({
        baseUrl: 'https://tytalk.example',
        roomToken: 'tok_screen_pro',
        screenAudioVolume: 0.5,
        uid: 'alice-1',
        slotCount: 2,
        fetch: fakeFetch as unknown as typeof fetch,
        RTCPeerConnection: FakeRTCPeerConnection as unknown as typeof RTCPeerConnection,
      });

      await room.join();
      await room.subscribeVideo({ videoSlots: 2 });

      // 1. Audio mic receivers stay in adaptive NetEQ mode (`null`) so Opus FEC & Wi-Fi/5G jitter work smoothly;
      //    Video receivers keep 100ms NACK jitter buffer!
      const listenPC = FakeRTCPeerConnection.instances[0]!;
      const videoSubPC = FakeRTCPeerConnection.instances[1]!;
      expect(listenPC.receivers[0]!.jitterBufferTarget).toBeNull();
      expect(listenPC.receivers[0]!.playoutDelayHint).toBeNull();
      expect(videoSubPC.receivers[0]!.jitterBufferTarget).toBe(100);
      expect(videoSubPC.receivers[0]!.playoutDelayHint).toBe(0.1);

      // 1b. Viewer-side remote music volume ONLY scales the music slot without touching mic slots
      const fakeMicEl = { volume: 1, muted: false };
      const fakeMusicEl = { volume: 1, muted: false };
      const rAny = room as unknown as {
        _slotAudioEls: Map<number, { volume: number; muted: boolean }>;
        _speakerReadyEls: WeakSet<object>;
      };
      expect(room.screenAudioVolume).toBe(0.5);
      rAny._slotAudioEls.set(0, fakeMicEl);
      rAny._slotAudioEls.set(1, fakeMusicEl);
      // The official SDK deliberately keeps unverified output devices muted.
      rAny._speakerReadyEls.add(fakeMicEl);
      rAny._speakerReadyEls.add(fakeMusicEl);
      listenPC.dataChannel!.onmessage?.({
        data: JSON.stringify({
          type: 'slots',
          grants: [
            { slot: 0, uid: 'bob-2', source_kind: 'mic', epoch: 1, expires_at: 999999 },
            { slot: 1, uid: 'bob-2', source_kind: 'music', epoch: 1, expires_at: 999999 },
          ],
        }),
      });
      room.setScreenAudioPlaybackVolume(0.35);
      expect(fakeMusicEl.volume).toBe(0.35);
      expect(fakeMusicEl.muted).toBe(false);
      expect(fakeMicEl.volume).toBe(1);
      expect(fakeMicEl.muted).toBe(false);
      room.setScreenAudioPlaybackVolume(0);
      expect(fakeMusicEl.muted).toBe(true);
      expect(fakeMicEl.muted).toBe(false);

      // 1c. Dynamic screen-audio lip-sync: aligns music slot receiver to active video latency, keeps mic adaptive (null)!
      videoSubPC.dataChannel!.onmessage?.({
        data: JSON.stringify({
          type: 'video_tracks',
          video_tracks: [{ slot: 0, uid: 'bob-2', source_kind: 'screen' }],
        }),
      });
      (room as unknown as { _syncScreenAudioPlayoutDelay: (ms?: number) => void })._syncScreenAudioPlayoutDelay(140);
      expect(listenPC.receivers[0]!.jitterBufferTarget).toBeNull();
      expect(listenPC.receivers[1]!.jitterBufferTarget).toBeGreaterThanOrEqual(180);
      expect(listenPC.receivers[1]!.playoutDelayHint).toBeGreaterThanOrEqual(0.18);

      // Stopping screen share cleanly resets music receiver back to adaptive (null)
      videoSubPC.dataChannel!.onmessage?.({
        data: JSON.stringify({
          type: 'video_tracks',
          video_tracks: [],
        }),
      });
      expect(listenPC.receivers[1]!.jitterBufferTarget).toBeNull();
      expect(listenPC.receivers[1]!.playoutDelayHint).toBeNull();

      // 2. Start screen share in 'video' mode with separate system audio stream
      const screenVideoTrack = new FakeTrack('scr_vid', 'video');
      const screenAudioTrack = new FakeTrack('scr_aud', 'audio');
      const videoStream = new FakeMediaStream([screenVideoTrack]);
      const audioStream = new FakeMediaStream([screenAudioTrack]);

      const started = await room.startScreenShare({
        stream: videoStream as unknown as MediaStream,
        audioStream: audioStream as unknown as MediaStream,
        shareAudio: true,
        mode: 'video',
      });

      const screenPC = FakeRTCPeerConnection.instances[2]!;
      // The SDK's motion profile leaves more headroom for voice on weak links.
      expect(screenPC.remoteDescription?.sdp).toContain('x-google-min-bitrate=200;');
      expect(screenPC.remoteDescription?.sdp).toContain('x-google-start-bitrate=960;');
      expect(screenPC.remoteDescription?.sdp).toContain('x-google-max-bitrate=1600');

      expect(started.hasAudio).toBe(true);
      expect(apiCalls.find(c => c.body.source_kind === 'music')?.body.force).toBe(false);
      expect(started.mode).toBe('video');
      expect(screenVideoTrack.contentHint).toBe('motion');
      expect(room.screenActive).toBe(true);
      expect(room.screenAudioActive).toBe(true);
      expect(room.musicActive).toBe(true);
      expect(
        apiCalls.some((c) => c.path === '/api/v1/media/video/publish' && c.body.source_kind === 'screen')
      ).toBe(true);
      expect(
        apiCalls.some((c) => c.path === '/api/v1/media/publish' && c.body.source_kind === 'music')
      ).toBe(true);

      // 3. Stopping screen share automatically tears down BOTH screen video AND stereo music audio track
      await room.stopScreenShare();
      expect(room.screenActive).toBe(false);
      expect(room.screenAudioActive).toBe(false);
      expect(room.musicActive).toBe(false);
      expect(
        apiCalls.some((c) => c.path === '/api/v1/media/video/unpublish' && c.body.source_kind === 'screen')
      ).toBe(true);
      expect(
        apiCalls.some((c) => c.path === '/api/v1/media/unpublish' && c.body.source_kind === 'music')
      ).toBe(true);

      await room.leave();
    } finally {
      (globalThis as unknown as { MediaStream: unknown }).MediaStream = origMediaStream;
    }
  });

  it('nets late audio per track, drops old DC samples and ignores callbacks after leave', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('MediaStream', FakeMediaStream);
    let sample: Record<string, unknown>[] = [];
    class PC extends FakeRTCPeerConnection {
      async getStats() { return new Map(sample.map((r, i) => [String(i), r])); }
    }
    const room = new TytalkRoom({ baseUrl: 'https://tytalk.example', roomToken: 'local', uid: 'alice', slotCount: 2,
      fetch: async () => Response.json({node_id: 'l1', grants: [], answer_sdp: 'v=0'}),
      RTCPeerConnection: PC as unknown as typeof RTCPeerConnection });
    try {
      await room.join();
      const dc = FakeRTCPeerConnection.instances.at(-1)!.dataChannel!;
      const inbound = (id: string, packetsReceived: number, packetsLost: number, jitter: number) =>
        ({id, type: 'inbound-rtp', kind: 'audio', packetsReceived, packetsLost, jitter});
      const reports = () => dc.sent.map(x => JSON.parse(x)).filter(m => m.type === 'net_stats');
      sample = [inbound('a', 8, 1, 0.01)];
      await vi.advanceTimersByTimeAsync(400);
      sample = [inbound('a', 9, 0, 0.001)];
      await vi.advanceTimersByTimeAsync(2800);
      expect(reports().at(-1)).toMatchObject({loss_pct: 0, jitter_ms: 10});
      sample = [inbound('a', 9, 0, 0.12), inbound('b', 30, 0, 0.003)];
      await vi.advanceTimersByTimeAsync(3200);
      expect(reports().at(-1)).toMatchObject({loss_pct: 0, jitter_ms: 3});
      dc.readyState = 'closed';
      sample = [inbound('b', 60, 20, 0.2)];
      await vi.advanceTimersByTimeAsync(3600);
      expect(reports()).toHaveLength(2);
      dc.readyState = 'open';
      sample = [inbound('b', 80, 20, 0.005)];
      await vi.advanceTimersByTimeAsync(3200);
      expect(reports().at(-1)).toMatchObject({loss_pct: 0, jitter_ms: 5});
      const ended = vi.fn();
      room.addEventListener('ended', ended);
      await room.leave();
      dc.onmessage?.({data: JSON.stringify({type: 'ended'})});
      expect(ended).not.toHaveBeenCalled();
    } finally { await room.leave(); vi.useRealTimers(); vi.unstubAllGlobals(); }
  });

  it('Reports full-window audio QoE over net_stats, omits loss/jitter on zero-delta windows, and clears failed receiver setter cache (P1-3/P1-4/P2-6)', async () => {
    const origMediaStream = globalThis.MediaStream;
    (globalThis as unknown as { MediaStream: unknown }).MediaStream = FakeMediaStream;
    let statsSample: Array<Record<string, unknown>> = [];
    let throwOnGetStats = false;
    class StatsFakePC extends FakeRTCPeerConnection {
      async getStats() {
        if (throwOnGetStats) throw new Error('transient getStats failure');
        return new Map(statsSample.map((r, idx) => [String(r.id || `r${idx}`), r]));
      }
    }
    FakeRTCPeerConnection.instances = [];
    try {
      const fakeFetch = async () =>
        new Response(
          JSON.stringify({ node_id: 'gz-all1', slot_count: 2, room_epoch: 1, grants: [], answer_sdp: 'v=0\r\n' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      const room = new TytalkRoom({
        baseUrl: 'https://tytalk.example',
        roomToken: 'tok_qoe',
        uid: 'alice-qoe',
        slotCount: 2,
        fetch: fakeFetch as unknown as typeof fetch,
        RTCPeerConnection: StatsFakePC as unknown as typeof RTCPeerConnection,
      });
      await room.join();
      const listenPC = FakeRTCPeerConnection.instances[0]!;
      const dc = listenPC.dataChannel!;

      // P2-6: throwing setter on receiver deletes cached target so next sync retries and succeeds
      let jbTarget: number | null = 180;
      let throwOnce = true;
      const flakyRec = {
        playoutDelayHint: 0.18 as number | null,
        get jitterBufferTarget() {
          return jbTarget;
        },
        set jitterBufferTarget(v: number | null) {
          if (throwOnce) {
            throwOnce = false;
            throw new Error('transient');
          }
          jbTarget = v;
        },
      };
      const rAny = room as unknown as {
        _remoteAudioReceivers: Map<number, unknown>;
        _appliedPlayoutDelayMs: Map<number, number | null>;
        _syncScreenAudioPlayoutDelay: (ms?: number | null) => void;
        _netStatsTicks: number;
      };
      rAny._remoteAudioReceivers.set(0, flakyRec);
      rAny._appliedPlayoutDelayMs.set(0, 180);
      rAny._syncScreenAudioPlayoutDelay(null);
      expect(jbTarget).toBe(180);
      expect(rAny._appliedPlayoutDelayMs.has(0)).toBe(false);
      rAny._syncScreenAudioPlayoutDelay(null);
      expect(jbTarget).toBeNull();

      // P1-4: full-window aggregation across ticks captures earlier jitter spike & full JB/PLC deltas
      dc.sent.length = 0;
      statsSample = [
        {
          id: 'in_a1',
          type: 'inbound-rtp',
          kind: 'audio',
          packetsReceived: 100,
          packetsLost: 2,
          jitter: 0.018,
          jitterBufferDelay: 4.0,
          jitterBufferEmittedCount: 100,
          concealedSamples: 960,
          totalSamplesReceived: 48000,
        },
      ];
      await new Promise((r) => setTimeout(r, 450));
      statsSample = [
        {
          id: 'in_a1',
          type: 'inbound-rtp',
          kind: 'audio',
          packetsReceived: 200,
          packetsLost: 4,
          jitter: 0.01,
          jitterBufferDelay: 10.0,
          jitterBufferEmittedCount: 200,
          concealedSamples: 1920,
          totalSamplesReceived: 96000,
        },
      ];
      rAny._netStatsTicks = 7;
      await new Promise((r) => setTimeout(r, 450));
      const msgs1 = dc.sent.map((s) => JSON.parse(s) as Record<string, unknown>);
      const net1 = msgs1.find((m) => m.type === 'net_stats');
      expect(net1).toBeTruthy();
      expect(net1?.has_audio_stats).toBe(true);
      expect(net1?.jitter_ms).toBe(18);
      expect(net1?.jb_delay_ms).toBe(50);
      expect(net1?.concealment_pct).toBe(2);

      // P1-3: subsequent window with non-zero cumulative counters (rx=200) but ZERO new delta -> has_audio_stats=false!
      dc.sent.length = 0;
      rAny._netStatsTicks = 7;
      await new Promise((r) => setTimeout(r, 450));
      const msgs2 = dc.sent.map((s) => JSON.parse(s) as Record<string, unknown>);
      const net2 = msgs2.find((m) => m.type === 'net_stats');
      expect(net2).toBeTruthy();
      expect(net2?.has_audio_stats).toBe(false);
      expect(net2?.loss_pct).toBeUndefined();
      expect(net2?.jitter_ms).toBeUndefined();

      // P1-3 R3: getStats() failure MUST preserve per-track baseline -> recovery with unchanged rx=200 stays has_audio_stats=false!
      dc.sent.length = 0;
      throwOnGetStats = true;
      rAny._netStatsTicks = 7;
      await new Promise((r) => setTimeout(r, 450));
      const errNet = dc.sent.map((s) => JSON.parse(s) as Record<string, unknown>).find((m) => m.type === 'net_stats');
      expect(errNet?.has_audio_stats).toBe(false);

      dc.sent.length = 0;
      throwOnGetStats = false;
      rAny._netStatsTicks = 7;
      await new Promise((r) => setTimeout(r, 450));
      const recNet = dc.sent.map((s) => JSON.parse(s) as Record<string, unknown>).find((m) => m.type === 'net_stats');
      expect(recNet?.has_audio_stats).toBe(false);
      expect(recNet?.loss_pct).toBeUndefined();

      // P1-4 R3: Track with severe PLC vanishing BEFORE tick 8 MUST still report its ticks 1..7 PLC/JB on tick 8!
      dc.sent.length = 0;
      statsSample = [
        {
          id: 'in_a_vanish',
          type: 'inbound-rtp',
          kind: 'audio',
          packetsReceived: 50,
          packetsLost: 5,
          jitter: 0.025,
          jitterBufferDelay: 3.0,
          jitterBufferEmittedCount: 50,
          concealedSamples: 9600,
          totalSamplesReceived: 48000,
        },
      ];
      await new Promise((r) => setTimeout(r, 450));
      statsSample = [];
      rAny._netStatsTicks = 7;
      await new Promise((r) => setTimeout(r, 450));
      const vanNet = dc.sent.map((s) => JSON.parse(s) as Record<string, unknown>).find((m) => m.type === 'net_stats');
      expect(vanNet?.has_audio_stats).toBe(true);
      expect(vanNet?.jitter_ms).toBe(25);
      expect(vanNet?.jb_delay_ms).toBe(60);
      expect(vanNet?.concealment_pct).toBe(20);

      // Browser reports PLC/JB only or an incomplete packet sample: not measured 0/0.
      for (const [id, fields, valid] of [
        ['jb-only', { jitterBufferDelay: 0.8, jitterBufferEmittedCount: 20 }, false],
        ['missing-jitter', { packetsReceived: 25, packetsLost: 0 }, false],
        ['missing-loss', { packetsReceived: 25, jitter: 0 }, false],
        ['measured-zero', { packetsReceived: 25, packetsLost: 0, jitter: 0 }, true],
      ] as const) {
        dc.sent.length = 0;
        statsSample = [{ id, type: 'inbound-rtp', kind: 'audio', ...fields }];
        rAny._netStatsTicks = 7;
        await vi.waitFor(() => {
          const report = dc.sent.map(s => JSON.parse(s)).find(m => m.type === 'net_stats');
          expect(report?.has_audio_stats, id).toBe(valid);
          expect(report?.loss_pct).toBe(valid ? 0 : undefined);
          expect(report?.jitter_ms).toBe(valid ? 0 : undefined);
        }, { timeout: 2000 });
      }

      await room.leave();
    } finally {
      (globalThis as unknown as { MediaStream: unknown }).MediaStream = origMediaStream;
    }
  });
});

describe('TyTalk in-room recovery', () => {
  async function fixture(reconnectMaxAttempts?: number) {
    vi.useFakeTimers();
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const events = new EventTarget();
    const connection = Object.assign(new EventTarget(), { type: 'wifi', rtt: 50 });
    vi.stubGlobal('navigator', { connection, onLine: true });
    vi.stubGlobal('addEventListener', events.addEventListener.bind(events));
    vi.stubGlobal('removeEventListener', events.removeEventListener.bind(events));
    const request = vi.fn(async (_url: string, _opts?: RequestInit) => Response.json({
      node_id: 'local', answer_sdp: 'v=0', grants: [], video_tracks: [], slot: 1,
    }));
    const routing = listenRouting(request as unknown as typeof fetch);
    const room = new TytalkRoom({ roomToken: 'local', uid: 'alice', slotCount: 1,
      reconnectMaxAttempts, fetch: routing.fetch, RTCPeerConnection: FakeRTCPeerConnection as unknown as typeof RTCPeerConnection });
    routing.bind(room);
    await room.join();
    request.mockClear();
    return { room, request, connection, events, pc: () => FakeRTCPeerConnection.instances.at(-1)! };
  }

  it.each([401, 403, 503])('retires a failed listen on HTTP %i before a fresh watchdog cycle can start', async status => {
    const { room, request } = await fixture(3);
    const failure = vi.fn(() => { void room.leave(); });
    const watch = watchTytalkListen(room, () => {}, failure);
    watch.joined();
    try {
      const mic = new FakeTrack('mic', 'audio');
      await room.startSpeaking({ stream: new FakeMediaStream([mic]) as unknown as MediaStream });
      request.mockClear();
      request.mockImplementation(async url => url.endsWith('/listen')
        ? Response.json({ error: 'failed' }, { status }) : Response.json({ answer_sdp: 'v=0' }));
      // Use the SDK's actual nested error and retry budget, not a synthetic UI event.
      const reconnect = room.reconnect();
      await vi.advanceTimersByTimeAsync(90_000);
      await reconnect;
      expect(failure).toHaveBeenCalledExactlyOnceWith(status !== 503);
      expect(watch.canBeat()).toBe(false);
      expect(mic.readyState).toBe('ended');
      const attempts = request.mock.calls.filter(([url]) => url.endsWith('/listen')).length;
      expect(attempts).toBe(status === 503 ? 3 : 1);
      expect(request.mock.calls.filter(([url]) => url.endsWith('/leave'))).toHaveLength(1);
    } finally { watch.stop(); await room.leave(); vi.useRealTimers(); vi.unstubAllGlobals(); }
  });

  it('honors a directed region on one auto-routed listen only, never on the next ordinary reconnect', async () => {
    const { room, request, pc } = await fixture();
    try {
      request.mockImplementation(async () => Response.json({ answer_sdp: 'v=0', node_region: 'hk', grants: [] }));
      const reroute = (target_uid: string) => pc().dataChannel!.onmessage?.({
        data: JSON.stringify({ type: 'reroute_listen', target_uid, meta: { target_region: 'hk' } }),
      });
      reroute('other'); await vi.advanceTimersByTimeAsync(0); expect(request).not.toHaveBeenCalled();
      reroute('alice'); await vi.advanceTimersByTimeAsync(0);
      await room.reconnect();
      const offers = request.mock.calls.filter(([url]) => url.endsWith('/listen')).map(([, init]) => JSON.parse(String(init?.body)));
      expect(offers).toHaveLength(2);
      expect(offers[0]).toMatchObject({ preferred_region: 'hk', region_auto: true });
      expect(offers[1]).not.toHaveProperty('preferred_region');
    } finally { await room.leave(); vi.useRealTimers(); vi.unstubAllGlobals(); }
  });

  it('reconnects existing media once without joining again, opening devices or unmuting', async () => {
    const { room, request, pc } = await fixture();
    try {
      const old = pc();
      const ended = vi.fn(); room.addEventListener('ended', ended);
      await room.subscribeVideo({ videoSlots: 2 });
      const oldVideo = pc();
      const audio = new FakeTrack('mic', 'audio'); const video = new FakeTrack('cam', 'video');
      await room.startSpeaking({ stream: new FakeMediaStream([audio]) as unknown as MediaStream });
      room.setMuted(true);
      await room.startCamera({ stream: new FakeMediaStream([video]) as unknown as MediaStream });
      request.mockClear();
      await Promise.all([room.reconnect(), room.reconnect()]);
      expect(request.mock.calls.map(([u]) => u).sort()).toEqual([
        '/api/v1/media/listen', '/api/v1/media/publish', '/api/v1/media/video/publish', '/api/v1/media/video/subscribe',
      ]);
      expect([room.micMuted, audio.enabled, room.cameraActive, video.readyState]).toEqual([true, false, true, 'live']);
      old.dataChannel?.onmessage?.({ data: '{"type":"ended"}' });
      oldVideo.dataChannel?.onmessage?.({ data: '{"type":"video_tracks","video_tracks":[{"uid":"stale"}]}' });
      expect(room.videoTracks).toEqual([]); expect(ended).not.toHaveBeenCalled();
    } finally { await room.leave(); vi.useRealTimers(); vi.unstubAllGlobals(); }
  });

  it('debounces route changes, ignores RTT jitter and detaches on leave', async () => {
    const { room, request, connection, events } = await fixture();
    try {
      connection.rtt = 140; connection.dispatchEvent(new Event('change'));
      await vi.advanceTimersByTimeAsync(700); expect(request).not.toHaveBeenCalled();
      connection.type = 'cellular'; connection.dispatchEvent(new Event('change'));
      events.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(700); expect(request).toHaveBeenCalledTimes(1);
      await room.leave();
      // A clean departure is a separate keepalive, not another listen attempt.
      expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/v1/media/listen', '/api/v1/media/leave']);
      expect(request.mock.calls[1]?.[1]?.keepalive).toBe(true);
      events.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(5000);
      expect(request.mock.calls.map(([url]) => url)).toEqual(['/api/v1/media/listen', '/api/v1/media/leave']);
    } finally { await room.leave(); vi.useRealTimers(); vi.unstubAllGlobals(); }
  });

  it('ignores an old PC becoming connected and cancels short disconnects', async () => {
    const { room, request, pc } = await fixture();
    try {
      const old = pc(); await room.reconnect(); const current = pc(); request.mockClear();
      current.connectionState = 'disconnected'; current.onconnectionstatechange?.();
      await vi.advanceTimersByTimeAsync(300);
      current.connectionState = 'connected'; current.onconnectionstatechange?.();
      await vi.advanceTimersByTimeAsync(1400); expect(request).not.toHaveBeenCalled();
      current.connectionState = 'disconnected'; current.onconnectionstatechange?.();
      old.connectionState = 'connected'; old.onconnectionstatechange?.();
      await vi.advanceTimersByTimeAsync(1400); expect(request).toHaveBeenCalledTimes(1);
    } finally { await room.leave(); vi.useRealTimers(); vi.unstubAllGlobals(); }
  });

  it('does not resurrect an explicitly stopped camera or emit recovery after leaving', async () => {
    const { room, request } = await fixture();
    try {
      const cam = new FakeTrack('cam', 'video');
      await room.startCamera({ stream: new FakeMediaStream([cam]) as unknown as MediaStream, takeOwnership: true });
      const done = vi.fn(); room.addEventListener('reconnected', done);
      let resume!: () => void;
      const pause = new Promise<void>(r => { resume = r; });
      request.mockImplementation(async url => { if (!url.endsWith('unpublish')) await pause; return Response.json({answer_sdp:'v=0'}); });
      const work = room.reconnect(); await vi.advanceTimersByTimeAsync(5);
      await room.stopCamera(); await room.leave(); resume(); await work;
      await vi.advanceTimersByTimeAsync(5000);
      expect(done).not.toHaveBeenCalled(); expect(room.cameraActive).toBe(false); expect(cam.readyState).toBe('ended');
    } finally { await room.leave(); vi.useRealTimers(); vi.unstubAllGlobals(); }
  });

  it('reports offline until the replacement actually connects, not merely on SDP success', async () => {
    const { room, events, request, pc } = await fixture();
    const seen: string[] = [];
    room.addEventListener('networkStateChange', e => seen.push(e.detail.state));
    try {
      events.dispatchEvent(new Event('offline'));
      expect(await room.reconnect()).toBe(false);
      expect(request).not.toHaveBeenCalled();
      request.mockImplementation(async () => {
        pc().connectionState = 'connecting';
        return Response.json({ answer_sdp: 'v=0' });
      });
      events.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(500);
      expect(seen).toEqual(['offline', 'reconnecting']);
      pc().connectionState = 'connected'; pc().onconnectionstatechange?.();
      await vi.advanceTimersByTimeAsync(200);
      expect(seen).toEqual(['offline', 'reconnecting', 'connected']);
    } finally { await room.leave(); vi.useRealTimers(); vi.unstubAllGlobals(); }
  });

  it('does not let the original video subscription retry replace a recovered connection', async () => {
    const { room, request } = await fixture();
    try {
      request.mockRejectedValueOnce(new Error('route changed'));
      const initial = room.subscribeVideo().catch(() => null);
      await vi.advanceTimersByTimeAsync(10);
      await room.reconnect();
      await vi.advanceTimersByTimeAsync(2000); await initial;
      expect(request.mock.calls.filter(([url]) => url.endsWith('/video/subscribe'))).toHaveLength(2);
    } finally { await room.leave(); vi.useRealTimers(); vi.unstubAllGlobals(); }
  });
});

describe('local-first-v1 routing', () => {
  const stun = 'stun:local.test:3478';
  const gz = 'turn:gz.test:3478';
  const hk = 'turns:hk.test:443';
  const plan = { stages: [
    { kind: 'direct', ice_servers: [{ urls: [stun] }] },
    { kind: 'regional_turn', region: 'gz', ice_servers: [{ urls: [gz], username: 'test', credential: 'test' }] },
    { kind: 'fallback_turn', region: 'hk', ice_servers: [{ urls: [hk] }] },
  ] };
  function setup(states: string[], policy = true, code = 200) {
    const configs: string[][] = [];
    const bodies: Record<string, string>[] = [];
    const paths: string[] = [];
    class PC extends FakeRTCPeerConnection {
      iceConnectionState = 'connected';
      constructor(config: RTCConfiguration) {
        super(); configs.push(config.iceServers!.flatMap(s => s.urls));
        const state = states.shift() ?? 'connected';
        if (state === 'ice-failed') this.iceConnectionState = 'failed';
        else this.connectionState = state;
      }
    }
    const room = new TytalkRoom({roomToken:'test', slotCount:1, uid:'alice',
      iceServers: [{urls:[stun, hk], ...(policy ? {route_policy:'local-first-v1'} : {})}],
      RTCPeerConnection: PC as unknown as typeof RTCPeerConnection,
      fetch: async (url, init) => {
        paths.push(String(url)); bodies.push(JSON.parse(String(init?.body)));
        return Response.json({answer_sdp:'v=0',node_region:'gz',ice_plan:plan,ice_servers:[{urls:[hk]}]}, {status:code});
      },
    });
    return {room, configs, bodies, paths};
  }
  it('keeps all six first offers STUN-only even when the listen response contains TURN', async () => {
    vi.stubGlobal('MediaStream',FakeMediaStream);
    const {room, configs, bodies, paths} = setup([]);
    const stream = (kind: 'audio'|'video') => new FakeMediaStream([new FakeTrack(kind,kind)]) as unknown as MediaStream;
    try {
      await room.join(); await room.startSpeaking({stream:stream('audio')}); await room.subscribeVideo();
      await room.startCamera({stream:stream('video')}); await room.startMusic({stream:stream('audio')});
      await room.startScreenShare({stream:stream('video'),shareAudio:false});
      expect(configs).toEqual(Array(6).fill([stun]));
      expect(bodies.every(b=>b.ice_policy==='local-first-v1')).toBe(true);
      expect(paths.some(url=>url.endsWith('ice-plan'))).toBe(false);
      room.setMuted(true);
      expect(await room.reconnect()).toBe(true);
      expect(configs).toEqual(Array(12).fill([stun]));
      expect(room.micMuted && room.cameraActive && room.screenActive && room.musicActive).toBe(true);
    } finally {await room.leave();vi.unstubAllGlobals()}
  });
  it('allows regional TURN only after direct fails and starts direct again on reconnect', async () => {
    const {room, configs, bodies} = setup(['ice-failed','connected','failed','connected']);
    try {
      await room.join(); expect(configs).toEqual([[stun],[gz]]);
      expect(bodies[1]?.preferred_region).toBe('gz');
      expect(await room.reconnect()).toBe(true);expect(configs).toEqual([[stun],[gz],[stun],[gz]]);
    } finally {await room.leave()}
  });
  it('does not treat ICE alone as DTLS success and falls back in order', async () => {
    vi.useFakeTimers(); const {room,configs}=setup(['connecting','failed','connected']);
    try {
      const joined=room.join();await vi.advanceTimersByTimeAsync(200);
      expect(configs).toEqual([[stun]]);await vi.advanceTimersByTimeAsync(1800);await joined;
      expect(configs).toEqual([[stun],[gz],[hk]]);
    } finally {await room.leave(); vi.useRealTimers()}
  });
  it.each([401,403,503])('never escalates an HTTP %i error to another TURN',async code=>{
    const {room,configs}=setup(['failed'],true,code);
    try {await expect(room.join()).rejects.toMatchObject({status:code});expect(configs).toEqual([[stun]])} finally {await room.leave()}
  });
  it('retains legacy ICE and payload without an explicit policy flag',async()=>{
    const {room,configs,bodies}=setup([],false);
    try {await room.join();expect(configs).toEqual([[stun,hk]]);expect(bodies[0]).not.toHaveProperty('ice_policy')} finally {await room.leave()}
  });

  it('aborts a pending direct attempt on leave without starting a relay', async () => {
    vi.useFakeTimers(); const {room, configs} = setup(['connecting']);
    try {
      const result = room.join().catch(e => e.name);
      await vi.advanceTimersByTimeAsync(100); await room.leave();
      await vi.advanceTimersByTimeAsync(3000);
      expect(await result).toBe('AbortError'); expect(configs).toEqual([[stun]]);
    } finally {vi.useRealTimers()}
  });
});
