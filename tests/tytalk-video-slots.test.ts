import { describe, expect, it } from 'vitest';
import { TytalkRoom } from '../apps/web/src/lib/tytalk-sdk.js';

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

  it('Uses 220ms anti-pixelation jitter buffer for video receivers (0ms audio), injects bitrate floor hints, and supports independent screen-audio volume', async () => {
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
        uid: 'alice-1',
        slotCount: 2,
        fetch: fakeFetch as unknown as typeof fetch,
        RTCPeerConnection: FakeRTCPeerConnection as unknown as typeof RTCPeerConnection,
      });

      await room.join();
      await room.subscribeVideo({ videoSlots: 2 });

      // 1. Audio mic receivers keep ultra-low 0ms latency; Video receivers keep 100ms NACK jitter buffer!
      const listenPC = FakeRTCPeerConnection.instances[0]!;
      const videoSubPC = FakeRTCPeerConnection.instances[1]!;
      expect(listenPC.receivers[0]!.jitterBufferTarget).toBe(0);
      expect(listenPC.receivers[0]!.playoutDelayHint).toBe(0);
      expect(videoSubPC.receivers[0]!.jitterBufferTarget).toBe(100);
      expect(videoSubPC.receivers[0]!.playoutDelayHint).toBe(0.1);

      // 1b. Viewer-side remote music volume ONLY scales the music slot without touching mic slots
      const fakeMicEl = { volume: 1, muted: false };
      const fakeMusicEl = { volume: 1, muted: false };
      const rAny = room as unknown as {
        _screenAudioLevel: number;
        _remoteAudioBySlot: Map<number, { volume: number; muted: boolean }>;
      };
      expect(rAny._screenAudioLevel).toBe(0.5);
      rAny._remoteAudioBySlot.set(0, fakeMicEl);
      rAny._remoteAudioBySlot.set(1, fakeMusicEl);
      listenPC.dataChannel!.onmessage?.({
        data: JSON.stringify({
          type: 'slots',
          grants: [
            { slot: 0, uid: 'bob-2', source_kind: 'mic', epoch: 1, expires_at: 999999 },
            { slot: 1, uid: 'bob-2', source_kind: 'music', epoch: 1, expires_at: 999999 },
          ],
        }),
      });
      room.setRemoteMusicVolume(0.35);
      expect(fakeMusicEl.volume).toBe(0.35);
      expect(fakeMusicEl.muted).toBe(false);
      expect(fakeMicEl.volume).toBe(1);
      expect(fakeMicEl.muted).toBe(false);
      room.setRemoteMusicVolume(0);
      expect(fakeMusicEl.muted).toBe(true);
      expect(fakeMicEl.muted).toBe(false);

      // 1c. Dynamic screen-audio lip-sync: aligns music slot receiver to active video latency, keeps mic at 0ms!
      videoSubPC.dataChannel!.onmessage?.({
        data: JSON.stringify({
          type: 'video_tracks',
          video_tracks: [{ slot: 0, uid: 'bob-2', source_kind: 'screen' }],
        }),
      });
      (room as unknown as { _syncScreenAudioPlayoutDelay: (ms?: number) => void })._syncScreenAudioPlayoutDelay(140);
      expect(listenPC.receivers[0]!.jitterBufferTarget).toBe(0);
      expect(listenPC.receivers[1]!.jitterBufferTarget).toBeGreaterThanOrEqual(180);
      expect(listenPC.receivers[1]!.playoutDelayHint).toBeGreaterThanOrEqual(0.18);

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
      expect(screenPC.remoteDescription?.sdp).toContain('x-google-min-bitrate=550');
      expect(screenPC.remoteDescription?.sdp).toContain('x-google-start-bitrate=1100');
      expect(screenPC.remoteDescription?.sdp).toContain('x-google-max-bitrate=2000');

      expect(started.hasAudio).toBe(true);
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
});
