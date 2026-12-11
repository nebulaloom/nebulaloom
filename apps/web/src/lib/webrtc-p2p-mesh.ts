/**
 * Zero-Dependency Native WebRTC P2P Mesh Engine for NebulaLoom (`official.rtc-p2p`).
 *
 * Implements RFC-style Perfect Negotiation (`polite = selfUserId < remoteUserId`),
 * early ICE candidate queuing, automatic ICE restart on transient failure, explicit
 * camera-vs-screen stream classification via `media_meta` signaling, real-time
 * `RTCPeerConnection.getStats()` network quality telemetry, and an ICE/STUN/TURN
 * connectivity probe for the settings page.
 */

import { tl } from '../i18n';

export interface P2pIceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export type P2pSignalKind = 'offer' | 'answer' | 'ice_candidate' | 'renegotiate' | 'media_meta';

export interface P2pSignalEnvelope {
  meetingId: string;
  roomId?: string;
  fromUserId: string;
  fromDisplayName?: string;
  toUserId: string;
  kind: P2pSignalKind;
  data: unknown;
  signalSeq?: number;
  ts?: number;
}

export type P2pCandidateType = 'host' | 'srflx' | 'prflx' | 'relay' | 'unknown';
export type P2pNetLevel = 'excellent' | 'good' | 'fair' | 'poor' | 'unknown';

export interface P2pPeerNetStats {
  level: P2pNetLevel;
  rttMs?: number;
  lossPct?: number;
  rxKbps?: number;
  txKbps?: number;
  candidateType: P2pCandidateType;
  connectionState: RTCPeerConnectionState | 'new';
  iceConnectionState: RTCIceConnectionState | 'new';
}

export interface P2pRemoteMediaSnapshot {
  userId: string;
  audioStream: MediaStream | null;
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
  connectionState: RTCPeerConnectionState | 'new';
  iceConnectionState: RTCIceConnectionState | 'new';
  iceGatheringState: RTCIceGatheringState | 'new';
  hasLocalSrflx: boolean;
  hasLocalRelay: boolean;
  createdAt: number;
  netStats: P2pPeerNetStats;
}

interface RemoteStreamMeta {
  cameraStreamId: string | null;
  screenStreamId: string | null;
}

interface PeerSlot {
  remoteUserId: string;
  polite: boolean;
  pc: RTCPeerConnection;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  pendingCandidates: RTCIceCandidateInit[];
  restartedIceOnce: boolean;
  hasConnectedOnce: boolean;
  createdAt: number;
  lastRetryAt: number;
  retryCount: number;
  hasLocalSrflx: boolean;
  hasLocalRelay: boolean;
  seenSignalSeqs: Set<number>;
  signalChain: Promise<void>;
  senders: {
    mic: RTCRtpSender | null;
    cam: RTCRtpSender | null;
    screenVideo: RTCRtpSender | null;
    screenAudio: RTCRtpSender | null;
  };
  /** All remote video streams indexed by stream.id so late media_meta can reclassify cleanly */
  remoteVideoStreams: Map<string, MediaStream>;
  audioStream: MediaStream;
  remoteMeta: RemoteStreamMeta;
  prevBytesRx: number;
  prevBytesTx: number;
  prevPacketsRx: number;
  prevPacketsLost: number;
  prevStatsTs: number;
  netStats: P2pPeerNetStats;
}

export interface WebRtcP2pMeshOptions {
  selfUserId: string;
  iceServers: P2pIceServerConfig[];
  sendSignal: (toUserId: string, kind: P2pSignalKind, data: unknown) => Promise<void>;
  onRemoteUpdate: (snapshots: Map<string, P2pRemoteMediaSnapshot>) => void;
  onLocalStats?: (summary: {
    level: P2pNetLevel;
    rttMs?: number;
    lossPct?: number;
    candidateType: P2pCandidateType;
  }) => void;
}

function classifyNetworkLevel(rttMs?: number, lossPct?: number): P2pNetLevel {
  if (rttMs === undefined && lossPct === undefined) return 'unknown';
  const rtt = rttMs ?? 0;
  const loss = lossPct ?? 0;
  if (rtt <= 90 && loss <= 1) return 'excellent';
  if (rtt <= 180 && loss <= 3.5) return 'good';
  if (rtt <= 350 && loss <= 8) return 'fair';
  return 'poor';
}

function normalizeCandidateType(raw: unknown): P2pCandidateType {
  if (raw === 'host' || raw === 'srflx' || raw === 'prflx' || raw === 'relay') return raw;
  return 'unknown';
}

export class WebRtcP2pMesh {
  private readonly selfUserId: string;
  private readonly iceServers: RTCIceServer[];
  private readonly sendSignal: WebRtcP2pMeshOptions['sendSignal'];
  private readonly onRemoteUpdate: WebRtcP2pMeshOptions['onRemoteUpdate'];
  private readonly onLocalStats?: WebRtcP2pMeshOptions['onLocalStats'];

  private readonly peers = new Map<string, PeerSlot>();
  private micStream: MediaStream | null = null;
  private camStream: MediaStream | null = null;
  private screenVideoStream: MediaStream | null = null;
  private screenAudioStream: MediaStream | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(opts: WebRtcP2pMeshOptions) {
    this.selfUserId = opts.selfUserId;
    this.iceServers = opts.iceServers.map((s) => ({
      urls: s.urls,
      ...(s.username ? { username: s.username } : {}),
      ...(s.credential ? { credential: s.credential } : {}),
    }));
    this.sendSignal = opts.sendSignal;
    this.onRemoteUpdate = opts.onRemoteUpdate;
    this.onLocalStats = opts.onLocalStats;

    this.statsTimer = setInterval(() => {
      void this.pollStats();
    }, 3000);
  }

  /** Synchronize target remote peer set (creates new RTCPeerConnections and closes departed peers). */
  syncPeers(remoteUserIds: string[]): void {
    if (this.closed) return;
    const desired = new Set(remoteUserIds.filter((id) => id && id !== this.selfUserId));

    for (const [uid] of Array.from(this.peers.entries())) {
      if (!desired.has(uid)) {
        this.removePeer(uid);
      }
    }

    for (const uid of desired) {
      if (!this.peers.has(uid)) {
        this.ensurePeer(uid, true);
      }
    }
  }

  /** Set or clear local microphone stream across all peer connections. */
  async setMicStream(stream: MediaStream | null): Promise<void> {
    this.micStream = stream;
    const track = stream?.getAudioTracks()[0] ?? null;
    for (const slot of this.peers.values()) {
      await this.syncTrack(slot, 'mic', track, stream);
    }
  }

  /** Set or clear local camera stream across all peer connections. */
  async setCameraStream(stream: MediaStream | null): Promise<void> {
    this.camStream = stream;
    const track = stream?.getVideoTracks()[0] ?? null;
    for (const slot of this.peers.values()) {
      await this.syncTrack(slot, 'cam', track, stream, 1_200_000);
      this.sendMediaMetaTo(slot.remoteUserId);
    }
  }

  /** Set or clear local screen-share video (+ optional system audio) stream across all peers. */
  async setScreenShareStreams(
    videoStream: MediaStream | null,
    audioStream?: MediaStream | null
  ): Promise<void> {
    this.screenVideoStream = videoStream;
    this.screenAudioStream = audioStream ?? null;
    const vTrack = videoStream?.getVideoTracks()[0] ?? null;
    const aTrack =
      audioStream?.getAudioTracks()[0] ?? videoStream?.getAudioTracks()[0] ?? null;
    const aStream = audioStream ?? videoStream;
    for (const slot of this.peers.values()) {
      await this.syncTrack(slot, 'screenVideo', vTrack, videoStream, 2_500_000);
      await this.syncTrack(slot, 'screenAudio', aTrack, aStream);
      this.sendMediaMetaTo(slot.remoteUserId);
    }
  }

  /** Handle an incoming signaling message from another peer (serialized per peer + deduped by signalSeq). */
  handleSignal(envelope: P2pSignalEnvelope): Promise<void> {
    if (this.closed) return Promise.resolve();
    const fromId = envelope.fromUserId;
    if (!fromId || fromId === this.selfUserId) return Promise.resolve();

    const slot = this.ensurePeer(fromId, false);
    if (typeof envelope.signalSeq === 'number' && envelope.signalSeq > 0) {
      if (slot.seenSignalSeqs.has(envelope.signalSeq)) {
        return Promise.resolve();
      }
      slot.seenSignalSeqs.add(envelope.signalSeq);
      if (slot.seenSignalSeqs.size > 400) {
        const first = slot.seenSignalSeqs.values().next().value;
        if (first !== undefined) slot.seenSignalSeqs.delete(first);
      }
    }

    const run = slot.signalChain.then(() => this.processSignal(slot, envelope));
    slot.signalChain = run.catch(() => {});
    return run;
  }

  private async processSignal(slot: PeerSlot, envelope: P2pSignalEnvelope): Promise<void> {
    if (this.closed || slot.pc.signalingState === 'closed') return;
    const fromId = slot.remoteUserId;
    const pc = slot.pc;

    try {
      if (envelope.kind === 'media_meta') {
        const meta = (envelope.data ?? {}) as {
          cameraStreamId?: string | null;
          screenStreamId?: string | null;
        };
        slot.remoteMeta = {
          cameraStreamId: typeof meta.cameraStreamId === 'string' ? meta.cameraStreamId : null,
          screenStreamId: typeof meta.screenStreamId === 'string' ? meta.screenStreamId : null,
        };
        this.emitSnapshots();
        return;
      }

      if (envelope.kind === 'renegotiate') {
        if (!slot.polite) {
          // Force ICE restart whenever an offer was already sent or connection is not yet established
          // so fresh ICE candidates are always emitted even if iceGatheringState is already 'complete'.
          const needIceRestart =
            pc.connectionState !== 'connected' || Boolean(pc.localDescription);
          await this.createAndSendOffer(slot, needIceRestart);
        }
        return;
      }

      if (envelope.kind === 'offer' || envelope.kind === 'answer') {
        const description = envelope.data as RTCSessionDescriptionInit | null;
        if (!description || !description.type || !description.sdp) return;

        const readyForOffer =
          !slot.makingOffer &&
          (pc.signalingState === 'stable' || slot.isSettingRemoteAnswerPending);
        const offerCollision = description.type === 'offer' && !readyForOffer;

        slot.ignoreOffer = !slot.polite && offerCollision;
        if (slot.ignoreOffer) {
          return;
        }

        if (description.type === 'answer' && pc.signalingState !== 'have-local-offer') {
          // Stale or duplicate answer — ignore cleanly without throwing
          return;
        }

        slot.isSettingRemoteAnswerPending = description.type === 'answer';
        try {
          if (offerCollision && slot.polite && pc.signalingState !== 'stable') {
            await Promise.all([
              pc.setLocalDescription({ type: 'rollback' }),
              pc.setRemoteDescription(description),
            ]);
          } else {
            await pc.setRemoteDescription(description);
          }
        } finally {
          slot.isSettingRemoteAnswerPending = false;
        }

        await this.flushPendingCandidates(slot);

        if (description.type === 'offer') {
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          if (pc.localDescription) {
            void this.sendSignal(fromId, 'answer', {
              type: pc.localDescription.type,
              sdp: pc.localDescription.sdp,
            }).catch(() => {});
          }
          this.sendMediaMetaTo(fromId);
        }
        return;
      }

      if (envelope.kind === 'ice_candidate') {
        const candidate = envelope.data as RTCIceCandidateInit | null;
        if (!candidate) return;
        if (!pc.remoteDescription || !pc.remoteDescription.type) {
          slot.pendingCandidates.push(candidate);
          return;
        }
        try {
          await pc.addIceCandidate(candidate);
        } catch {
          if (!slot.ignoreOffer) {
            // Benign race on stale ICE candidate
          }
        }
      }
    } catch {
      // Swallow transient negotiation races; watchdog / ICE restart recovers automatically
    }
  }

  /** Returns true when at least one peer has not reached a connected ICE/DTLS state yet. */
  hasUnconnectedPeers(): boolean {
    for (const slot of this.peers.values()) {
      const connected =
        slot.pc.connectionState === 'connected' ||
        slot.pc.iceConnectionState === 'connected' ||
        slot.pc.iceConnectionState === 'completed';
      if (!connected) return true;
    }
    return false;
  }

  /** User-triggered manual ICE restart / renegotiation across all peers. */
  forceIceRestartAll(): void {
    if (this.closed) return;
    for (const slot of this.peers.values()) {
      slot.retryCount = 0;
      slot.restartedIceOnce = false;
      slot.lastRetryAt = Date.now();
      if (!slot.polite) {
        try {
          slot.pc.restartIce?.();
        } catch {
          // ignore
        }
        void this.createAndSendOffer(slot, true);
      } else {
        void this.sendSignal(slot.remoteUserId, 'renegotiate', { manual: true }).catch(() => {});
      }
    }
    this.emitSnapshots();
  }

  removePeer(remoteUserId: string): void {
    const slot = this.peers.get(remoteUserId);
    if (!slot) return;
    this.peers.delete(remoteUserId);
    try {
      slot.pc.onicecandidate = null;
      slot.pc.ontrack = null;
      slot.pc.onnegotiationneeded = null;
      slot.pc.onconnectionstatechange = null;
      slot.pc.oniceconnectionstatechange = null;
      slot.pc.close();
    } catch {
      // ignore
    }
    this.emitSnapshots();
  }

  close(): void {
    this.closed = true;
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    for (const uid of Array.from(this.peers.keys())) {
      this.removePeer(uid);
    }
    this.micStream = null;
    this.camStream = null;
    this.screenVideoStream = null;
    this.screenAudioStream = null;
  }

  private ensurePeer(remoteUserId: string, initiateIfImpolite: boolean): PeerSlot {
    const existing = this.peers.get(remoteUserId);
    if (existing) return existing;

    // Deterministic Perfect Negotiation role assignment
    const polite = this.selfUserId < remoteUserId;
    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      bundlePolicy: 'max-bundle',
      rtcpMuxPolicy: 'require',
    });

    const now = Date.now();
    const slot: PeerSlot = {
      remoteUserId,
      polite,
      pc,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      pendingCandidates: [],
      restartedIceOnce: false,
      hasConnectedOnce: false,
      createdAt: now,
      lastRetryAt: now,
      retryCount: 0,
      hasLocalSrflx: false,
      hasLocalRelay: false,
      seenSignalSeqs: new Set(),
      signalChain: Promise.resolve(),
      senders: { mic: null, cam: null, screenVideo: null, screenAudio: null },
      remoteVideoStreams: new Map(),
      audioStream: new MediaStream(),
      remoteMeta: { cameraStreamId: null, screenStreamId: null },
      prevBytesRx: 0,
      prevBytesTx: 0,
      prevPacketsRx: 0,
      prevPacketsLost: 0,
      prevStatsTs: 0,
      netStats: {
        level: 'unknown',
        candidateType: 'unknown',
        connectionState: 'new',
        iceConnectionState: 'new',
      },
    };

    this.peers.set(remoteUserId, slot);

    pc.onicecandidate = (ev) => {
      if (this.closed || !ev.candidate) return;
      const candStr = ev.candidate.candidate || '';
      if (candStr.includes(' typ srflx ')) slot.hasLocalSrflx = true;
      if (candStr.includes(' typ relay ')) slot.hasLocalRelay = true;
      void this.sendSignal(remoteUserId, 'ice_candidate', ev.candidate.toJSON()).catch(() => {});
    };

    pc.onnegotiationneeded = () => {
      if (this.closed) return;
      // Avoid dual-offer glare during initial handshake: let the impolite peer drive the first offer.
      // Once connected, either peer may freely renegotiate (e.g. toggling camera or screen share).
      if (!slot.hasConnectedOnce && slot.polite) return;
      void this.createAndSendOffer(slot);
    };

    pc.ontrack = (ev) => {
      if (this.closed) return;
      const track = ev.track;
      const stream = ev.streams[0] ?? new MediaStream([track]);

      if (track.kind === 'audio') {
        if (!slot.audioStream.getTracks().some((t) => t.id === track.id)) {
          slot.audioStream.addTrack(track);
        }
        track.onended = () => {
          slot.audioStream.removeTrack(track);
          this.emitSnapshots();
        };
        this.emitSnapshots();
        return;
      }

      if (track.kind === 'video') {
        slot.remoteVideoStreams.set(stream.id, stream);
        const cleanup = () => {
          const s = slot.remoteVideoStreams.get(stream.id);
          if (s && s.getVideoTracks().every((t) => t.readyState === 'ended')) {
            slot.remoteVideoStreams.delete(stream.id);
          }
          this.emitSnapshots();
        };
        track.onended = cleanup;
        stream.onremovetrack = () => {
          if (stream.getVideoTracks().length === 0) {
            slot.remoteVideoStreams.delete(stream.id);
          }
          this.emitSnapshots();
        };
        this.emitSnapshots();
      }
    };

    pc.onconnectionstatechange = () => {
      slot.netStats = { ...slot.netStats, connectionState: pc.connectionState };
      if (pc.connectionState === 'connected') {
        slot.hasConnectedOnce = true;
        slot.restartedIceOnce = false;
        slot.retryCount = 0;
      }
      this.emitSnapshots();
    };

    pc.oniceconnectionstatechange = () => {
      slot.netStats = { ...slot.netStats, iceConnectionState: pc.iceConnectionState };
      if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
        slot.hasConnectedOnce = true;
        slot.restartedIceOnce = false;
        slot.retryCount = 0;
      } else if (pc.iceConnectionState === 'failed' && !slot.restartedIceOnce && !this.closed) {
        slot.restartedIceOnce = true;
        try {
          pc.restartIce?.();
          if (!slot.polite) {
            void this.createAndSendOffer(slot, true);
          } else {
            void this.sendSignal(remoteUserId, 'renegotiate', { iceFailed: true }).catch(() => {});
          }
        } catch {
          // ignore
        }
      }
      this.emitSnapshots();
    };

    // Attach all currently active local media tracks to this new peer connection
    this.attachCurrentLocalTracks(slot);

    // Ensure at least one audio/video recvonly transceiver exists when initiating with muted local media
    // so both sides establish ICE + DTLS immediately even if neither side has turned on mic/cam yet!
    if (
      initiateIfImpolite &&
      !slot.polite &&
      !this.micStream &&
      !this.camStream &&
      !this.screenVideoStream
    ) {
      try {
        pc.addTransceiver('audio', { direction: 'recvonly' });
        pc.addTransceiver('video', { direction: 'recvonly' });
      } catch {
        // ignore
      }
    }

    if (initiateIfImpolite && !slot.polite) {
      void this.createAndSendOffer(slot);
    } else if (initiateIfImpolite && slot.polite) {
      // Polite peer requests an offer once mounted so zero-race handshake succeeds even if
      // the impolite peer's initial peer_joined event arrived before this panel mounted.
      void this.sendSignal(remoteUserId, 'renegotiate', {}).catch(() => {});
      setTimeout(() => {
        if (
          !this.closed &&
          this.peers.get(remoteUserId) === slot &&
          slot.pc.connectionState === 'new' &&
          !slot.pc.remoteDescription
        ) {
          void this.sendSignal(remoteUserId, 'renegotiate', {}).catch(() => {});
        }
      }, 1200);
    }

    this.emitSnapshots();
    return slot;
  }

  private attachCurrentLocalTracks(slot: PeerSlot): void {
    const micTrack = this.micStream?.getAudioTracks()[0] ?? null;
    if (micTrack && this.micStream) {
      slot.senders.mic = slot.pc.addTrack(micTrack, this.micStream);
    }
    const camTrack = this.camStream?.getVideoTracks()[0] ?? null;
    if (camTrack && this.camStream) {
      slot.senders.cam = slot.pc.addTrack(camTrack, this.camStream);
      void this.applyMaxBitrate(slot.senders.cam, 1_200_000);
    }
    const screenVTrack = this.screenVideoStream?.getVideoTracks()[0] ?? null;
    if (screenVTrack && this.screenVideoStream) {
      slot.senders.screenVideo = slot.pc.addTrack(screenVTrack, this.screenVideoStream);
      void this.applyMaxBitrate(slot.senders.screenVideo, 2_500_000);
    }
    const screenATrack =
      this.screenAudioStream?.getAudioTracks()[0] ??
      this.screenVideoStream?.getAudioTracks()[0] ??
      null;
    const screenAStream = this.screenAudioStream ?? this.screenVideoStream;
    if (screenATrack && screenAStream) {
      slot.senders.screenAudio = slot.pc.addTrack(screenATrack, screenAStream);
    }
    if (camTrack || screenVTrack) {
      this.sendMediaMetaTo(slot.remoteUserId);
    }
  }

  private async syncTrack(
    slot: PeerSlot,
    key: keyof PeerSlot['senders'],
    track: MediaStreamTrack | null,
    stream: MediaStream | null,
    maxBitrate?: number
  ): Promise<void> {
    if (this.closed || slot.pc.signalingState === 'closed') return;
    const existing = slot.senders[key];
    if (track && stream) {
      if (existing) {
        try {
          await existing.replaceTrack(track);
          if (maxBitrate) await this.applyMaxBitrate(existing, maxBitrate);
          return;
        } catch {
          try {
            slot.pc.removeTrack(existing);
          } catch {
            // ignore
          }
          slot.senders[key] = null;
        }
      }
      const sender = slot.pc.addTrack(track, stream);
      slot.senders[key] = sender;
      if (maxBitrate) await this.applyMaxBitrate(sender, maxBitrate);
    } else if (existing) {
      try {
        slot.pc.removeTrack(existing);
      } catch {
        try {
          await existing.replaceTrack(null);
        } catch {
          // ignore
        }
      }
      slot.senders[key] = null;
    }
  }

  private async applyMaxBitrate(sender: RTCRtpSender, maxBitrate: number): Promise<void> {
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0]!.maxBitrate = maxBitrate;
      await sender.setParameters(params);
    } catch {
      // Safari / older WebView may disallow bitrate parameter updates on some tracks
    }
  }

  private sendMediaMetaTo(remoteUserId: string): void {
    if (this.closed) return;
    void this.sendSignal(remoteUserId, 'media_meta', {
      cameraStreamId: this.camStream?.id ?? null,
      screenStreamId: this.screenVideoStream?.id ?? null,
    }).catch(() => {});
  }

  private async createAndSendOffer(slot: PeerSlot, iceRestart = false): Promise<void> {
    if (this.closed || slot.pc.signalingState === 'closed') return;
    if (slot.makingOffer) return;
    slot.makingOffer = true;
    try {
      const offer = await slot.pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
      if (this.closed || (slot.pc.signalingState as string) === 'closed') return;
      await slot.pc.setLocalDescription(offer);
      if (slot.pc.localDescription) {
        await this.sendSignal(slot.remoteUserId, 'offer', {
          type: slot.pc.localDescription.type,
          sdp: slot.pc.localDescription.sdp,
        });
        this.sendMediaMetaTo(slot.remoteUserId);
      }
    } catch {
      // ignore transient races
    } finally {
      slot.makingOffer = false;
    }
  }

  private async flushPendingCandidates(slot: PeerSlot): Promise<void> {
    while (slot.pendingCandidates.length > 0) {
      const cand = slot.pendingCandidates.shift()!;
      try {
        await slot.pc.addIceCandidate(cand);
      } catch {
        // ignore
      }
    }
  }

  private classifyRemoteVideos(slot: PeerSlot): {
    cameraStream: MediaStream | null;
    screenStream: MediaStream | null;
  } {
    let cameraStream: MediaStream | null = null;
    let screenStream: MediaStream | null = null;

    const liveStreams = Array.from(slot.remoteVideoStreams.values()).filter((s) =>
      s.getVideoTracks().some((t) => t.readyState !== 'ended')
    );

    for (const s of liveStreams) {
      if (slot.remoteMeta.screenStreamId && s.id === slot.remoteMeta.screenStreamId) {
        screenStream = s;
      } else if (slot.remoteMeta.cameraStreamId && s.id === slot.remoteMeta.cameraStreamId) {
        cameraStream = s;
      }
    }

    // Fallback when media_meta hasn't arrived yet
    for (const s of liveStreams) {
      if (s === screenStream || s === cameraStream) continue;
      if (!cameraStream && slot.remoteMeta.screenStreamId !== s.id) {
        cameraStream = s;
      } else if (!screenStream) {
        screenStream = s;
      }
    }

    return { cameraStream, screenStream };
  }

  private emitSnapshots(): void {
    if (this.closed) return;
    const out = new Map<string, P2pRemoteMediaSnapshot>();
    for (const [uid, slot] of this.peers.entries()) {
      const { cameraStream, screenStream } = this.classifyRemoteVideos(slot);
      const hasAudio = slot.audioStream.getAudioTracks().some((t) => t.readyState !== 'ended');
      out.set(uid, {
        userId: uid,
        audioStream: hasAudio ? slot.audioStream : null,
        cameraStream,
        screenStream,
        connectionState: slot.pc.connectionState,
        iceConnectionState: slot.pc.iceConnectionState,
        iceGatheringState: slot.pc.iceGatheringState,
        hasLocalSrflx: slot.hasLocalSrflx,
        hasLocalRelay: slot.hasLocalRelay,
        createdAt: slot.createdAt,
        netStats: slot.netStats,
      });
    }
    this.onRemoteUpdate(out);
  }

  private async pollStats(): Promise<void> {
    if (this.closed || this.peers.size === 0) return;

    let worstRtt: number | undefined;
    let worstLoss: number | undefined;
    let primaryCand: P2pCandidateType = 'unknown';

    const nowTick = Date.now();
    for (const slot of this.peers.values()) {
      const isConnected =
        slot.pc.connectionState === 'connected' ||
        slot.pc.iceConnectionState === 'connected' ||
        slot.pc.iceConnectionState === 'completed';
      if (!isConnected) {
        // Automatic handshake / ICE watchdog: recovers from mount-order races or transient packet loss
        if (nowTick - slot.lastRetryAt >= 3800 && slot.retryCount < 4) {
          slot.retryCount += 1;
          slot.lastRetryAt = nowTick;
          if (!slot.polite) {
            void this.createAndSendOffer(slot, true);
          } else {
            void this.sendSignal(slot.remoteUserId, 'renegotiate', {
              retry: slot.retryCount,
            }).catch(() => {});
          }
        }
        continue;
      }
      try {
        const report = await slot.pc.getStats();
        let rttMs: number | undefined;
        let candType: P2pCandidateType = 'unknown';
        let bytesRx = 0;
        let bytesTx = 0;
        let packetsRx = 0;
        let packetsLost = 0;

        const localCands = new Map<string, Record<string, unknown>>();
        let selectedPair: Record<string, unknown> | null = null;

        report.forEach((stat: Record<string, unknown>) => {
          if (stat.type === 'local-candidate' && typeof stat.id === 'string') {
            localCands.set(stat.id, stat);
          } else if (
            stat.type === 'candidate-pair' &&
            (stat.nominated === true || stat.state === 'succeeded')
          ) {
            if (!selectedPair || stat.nominated === true) {
              selectedPair = stat;
            }
          } else if (stat.type === 'inbound-rtp' && !stat.isRemote) {
            bytesRx += Number(stat.bytesReceived ?? 0);
            packetsRx += Number(stat.packetsReceived ?? 0);
            packetsLost += Math.max(0, Number(stat.packetsLost ?? 0));
          } else if (stat.type === 'outbound-rtp' && !stat.isRemote) {
            bytesTx += Number(stat.bytesSent ?? 0);
          }
        });

        if (selectedPair) {
          const sp = selectedPair as Record<string, unknown>;
          if (typeof sp.currentRoundTripTime === 'number' && Number.isFinite(sp.currentRoundTripTime)) {
            rttMs = Math.round(sp.currentRoundTripTime * 1000);
          }
          const localId = typeof sp.localCandidateId === 'string' ? sp.localCandidateId : '';
          const lc = localCands.get(localId);
          if (lc) {
            candType = normalizeCandidateType(lc.candidateType);
          }
        }

        const now = Date.now();
        let rxKbps: number | undefined;
        let txKbps: number | undefined;
        let lossPct: number | undefined;
        if (slot.prevStatsTs > 0 && now > slot.prevStatsTs) {
          const dtSec = (now - slot.prevStatsTs) / 1000;
          rxKbps = Math.max(0, Math.round(((bytesRx - slot.prevBytesRx) * 8) / (dtSec * 1000)));
          txKbps = Math.max(0, Math.round(((bytesTx - slot.prevBytesTx) * 8) / (dtSec * 1000)));
          const dRx = Math.max(0, packetsRx - slot.prevPacketsRx);
          const dLost = Math.max(0, packetsLost - slot.prevPacketsLost);
          const total = dRx + dLost;
          lossPct = total > 0 ? Math.round((dLost / total) * 1000) / 10 : 0;
        }
        slot.prevBytesRx = bytesRx;
        slot.prevBytesTx = bytesTx;
        slot.prevPacketsRx = packetsRx;
        slot.prevPacketsLost = packetsLost;
        slot.prevStatsTs = now;

        const level = classifyNetworkLevel(rttMs, lossPct);
        slot.netStats = {
          level,
          rttMs,
          lossPct,
          rxKbps,
          txKbps,
          candidateType: candType,
          connectionState: slot.pc.connectionState,
          iceConnectionState: slot.pc.iceConnectionState,
        };

        if (rttMs !== undefined && (worstRtt === undefined || rttMs > worstRtt)) worstRtt = rttMs;
        if (lossPct !== undefined && (worstLoss === undefined || lossPct > worstLoss)) worstLoss = lossPct;
        if (candType !== 'unknown') primaryCand = candType;
      } catch {
        // ignore getStats errors on closing connections
      }
    }

    this.emitSnapshots();

    if (this.onLocalStats && (worstRtt !== undefined || primaryCand !== 'unknown')) {
      this.onLocalStats({
        level: classifyNetworkLevel(worstRtt, worstLoss),
        rttMs: worstRtt,
        lossPct: worstLoss,
        candidateType: primaryCand,
      });
    }
  }
}

export interface IceProbeResult {
  ok: boolean;
  elapsedMs: number;
  hasHost: boolean;
  hasSrflx: boolean;
  hasRelay: boolean;
  publicReflexiveIp?: string;
  candidates: Array<{ type: string; protocol: string; address?: string; port?: number }>;
  error?: string;
}

/**
 * Live ICE / STUN / TURN connectivity diagnostic probe (runs locally inside WebView/browser).
 * Verifies whether public STUN reflexive (`srflx`) or TURN (`relay`) candidates can be gathered.
 */
export async function probeIceServers(
  iceServers: P2pIceServerConfig[],
  timeoutMs = 3500
): Promise<IceProbeResult> {
  const startedAt = Date.now();
  if (typeof RTCPeerConnection === 'undefined') {
    return {
      ok: false,
      elapsedMs: 0,
      hasHost: false,
      hasSrflx: false,
      hasRelay: false,
      candidates: [],
      error: tl(
        '当前运行环境不支持 WebRTC (RTCPeerConnection)',
        'WebRTC (RTCPeerConnection) is not supported in this runtime'
      ),
    };
  }

  return new Promise<IceProbeResult>((resolve) => {
    const candidates: IceProbeResult['candidates'] = [];
    let hasHost = false;
    let hasSrflx = false;
    let hasRelay = false;
    let publicReflexiveIp: string | undefined;
    let finished = false;

    const pc = new RTCPeerConnection({
      iceServers: iceServers.map((s) => ({
        urls: s.urls,
        ...(s.username ? { username: s.username } : {}),
        ...(s.credential ? { credential: s.credential } : {}),
      })),
    });

    const finish = (err?: string) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try {
        pc.close();
      } catch {
        // ignore
      }
      resolve({
        ok: !err && (hasSrflx || hasRelay || hasHost),
        elapsedMs: Date.now() - startedAt,
        hasHost,
        hasSrflx,
        hasRelay,
        publicReflexiveIp,
        candidates,
        error: err,
      });
    };

    const timer = setTimeout(() => finish(), timeoutMs);

    pc.onicecandidate = (ev) => {
      if (!ev.candidate) {
        finish();
        return;
      }
      const c = ev.candidate;
      const type = c.type || (c.candidate.match(/\btyp\s+(\w+)/)?.[1] ?? 'unknown');
      const protocol = c.protocol || 'udp';
      const address = c.address || undefined;
      const port = c.port || undefined;
      candidates.push({ type, protocol, address, port });
      if (type === 'host') hasHost = true;
      if (type === 'srflx' || type === 'prflx') {
        hasSrflx = true;
        if (!publicReflexiveIp && address) publicReflexiveIp = address;
      }
      if (type === 'relay') hasRelay = true;
    };

    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };

    try {
      pc.createDataChannel('nebulaloom-ice-probe');
      void pc
        .createOffer()
        .then((offer) => pc.setLocalDescription(offer))
        .catch((err) => finish(err instanceof Error ? err.message : String(err)));
    } catch (err) {
      finish(err instanceof Error ? err.message : String(err));
    }
  });
}
