// @tytalk/sdk — Zero-dependency browser WebRTC SDK for tytalk
// Supports split S/L and hybrid S+L rooms with configurable virtual audio slots.

function emptyAudioWindow() {
  return { dRx: 0, dLost: 0, dJbDelay: 0, dJbCount: 0, dConcealed: 0, dTotalSamples: 0,
    maxJitterMs: 0, lossByTrack: new Map() };
}

export function extractOfferFingerprint(sdp = '') {
  for (const rawLine of sdp.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.toLowerCase().startsWith('a=fingerprint:')) continue;
    const parts = line.slice('a=fingerprint:'.length).trim().split(/\s+/);
    if (parts.length === 2 && parts[0].toLowerCase() === 'sha-256') {
      return parts[1].replace(/:/g, '').toLowerCase();
    }
  }
  return '';
}

function waitIceGatheringComplete(pc, timeoutMs = 1500) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    let graceTimer = null;
    let relayTimer = null;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      if (relayTimer) clearTimeout(relayTimer);
      pc.removeEventListener('icegatheringstatechange', onState);
      pc.removeEventListener('icecandidate', onCand);
      resolve();
    };
    const onState = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const onCand = (ev) => {
      if (!ev.candidate) {
        finish();
        return;
      }
      const c = ev.candidate.candidate || '';
      // Wait for STUN-verified typ srflx before starting the deterministic 250ms grace window,
      // while preserving a 650ms relay-only fallback so TURN-only networks stay snappy.
      if (c.includes(' typ srflx ')) {
        if (relayTimer) {
          clearTimeout(relayTimer);
          relayTimer = null;
        }
        if (!graceTimer) {
          graceTimer = setTimeout(finish, 250);
        }
      } else if (!graceTimer && !relayTimer && c.includes(' typ relay ')) {
        relayTimer = setTimeout(finish, 650);
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onState);
    pc.addEventListener('icecandidate', onCand);
  });
}

/**
 * Leaves voice audio receivers in browser-native adaptive NetEQ mode (`null`),
 * preventing 0ms buffer starvation/PLC stutter on Wi-Fi & 5G networks and keeping
 * Opus In-Band FEC (`useinbandfec=1`) fully effective.
 */
function applyAdaptiveVoiceReceiverHints(receiver) {
  if (!receiver) return false;
  let ok = true;
  if ('playoutDelayHint' in receiver) {
    try { receiver.playoutDelayHint = null; } catch { ok = false; }
  }
  if ('jitterBufferTarget' in receiver) {
    try { receiver.jitterBufferTarget = null; } catch { ok = false; }
  }
  return ok;
}

/**
 * Video/screen receivers retain a 100ms jitter buffer so WebRTC NACK gets ~2 RTT chances
 * to retransmit lost/reordered RTP packets without adding 220ms+ of dead lag that causes
 * screen-share audio desync.
 */
function applyVideoReceiverHints(receiver) {
  if (!receiver) return;
  if ('playoutDelayHint' in receiver) {
    try { receiver.playoutDelayHint = 0.1; } catch {}
  }
  if ('jitterBufferTarget' in receiver) {
    try { receiver.jitterBufferTarget = 100; } catch {}
  }
}

function setReceiverPlayoutDelay(receiver, delayMs) {
  if (!receiver) return false;
  if (delayMs === null || delayMs === undefined) {
    return applyAdaptiveVoiceReceiverHints(receiver);
  }
  if (!Number.isFinite(delayMs)) return false;
  const clamped = Math.max(0, Math.min(500, Math.round(delayMs)));
  let ok = true;
  if ('playoutDelayHint' in receiver) {
    try { receiver.playoutDelayHint = Math.round(clamped) / 1000; } catch { ok = false; }
  }
  if ('jitterBufferTarget' in receiver) {
    try { receiver.jitterBufferTarget = clamped; } catch { ok = false; }
  }
  return ok;
}

function isMobileRuntime() {
  try {
    const ua = (globalThis.navigator && globalThis.navigator.userAgent) || '';
    return /android|iphone|ipad|mobile/i.test(ua);
  } catch {
    return false;
  }
}

/**
 * Selects optimal screen-share codec order:
 *  - Mobile (Android/iOS): VP8 first (3x lighter CPU than software VP9, avoids Android H.264 MediaCodec花屏)
 *  - Desktop video mode: H.264 first (hardware VideoToolbox/GPU encode <15ms latency, smooth 24fps)
 *  - Desktop document mode / recv slot 0: VP9 first (Screen Content Coding for razor-sharp desktop text)
 */
function preferScreenShareCodecs(pc, direction = 'send', mode = 'document') {
  try {
    if (!pc || typeof pc.getTransceivers !== 'function') return;
    const capProvider = direction === 'recv' ? globalThis.RTCRtpReceiver : globalThis.RTCRtpSender;
    if (!capProvider || typeof capProvider.getCapabilities !== 'function') {
      return;
    }
    const caps = capProvider.getCapabilities('video');
    if (!caps || !Array.isArray(caps.codecs) || caps.codecs.length === 0) return;
    const vp9 = [];
    const vp8 = [];
    const h264 = [];
    const others = [];
    for (const c of caps.codecs) {
      const mime = (c.mimeType || '').toLowerCase();
      if (mime === 'video/vp9') vp9.push(c);
      else if (mime === 'video/vp8') vp8.push(c);
      else if (mime === 'video/h264') h264.push(c);
      else others.push(c);
    }
    if (vp9.length === 0 && vp8.length === 0 && h264.length === 0) return;
    let ordered;
    if (direction === 'send' && isMobileRuntime()) {
      ordered = [...vp8, ...h264, ...vp9, ...others];
    } else if (direction === 'send' && mode === 'video') {
      ordered = [...h264, ...vp8, ...vp9, ...others];
    } else {
      ordered = [...vp9, ...vp8, ...h264, ...others];
    }
    const transceivers = pc.getTransceivers() || [];
    for (let i = 0; i < transceivers.length; i++) {
      const tr = transceivers[i];
      if (!tr || typeof tr.setCodecPreferences !== 'function') continue;
      if (direction === 'send') {
        if (tr.sender && tr.sender.track && tr.sender.track.kind === 'video') {
          tr.setCodecPreferences(ordered);
        }
      } else if (i === 0) {
        tr.setCodecPreferences(ordered);
      }
    }
  } catch {
    // Ignore if runtime does not support setCodecPreferences
  }
}

/**
 * Adds Chromium/WebRTC-compatible bitrate floor & start hints to the remote video answer SDP
 * so screen-share encoders start crisp (1100-1200 kbps) instead of 300 kbps high-QP mosaic.
 * Never mutates local offer SDP (RFC 8829 safe).
 */
function injectRemoteVideoBitrateHints(sdp, { minKbps = 550, startKbps = 1100, maxKbps = 2200 } = {}) {
  if (!sdp || typeof sdp !== 'string') return sdp;
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(/\r?\n/);
  const videoPts = new Set();
  let inVideo = false;
  for (const line of lines) {
    if (line.startsWith('m=')) {
      inVideo = line.startsWith('m=video ');
      continue;
    }
    if (!inVideo) continue;
    const m = /^a=rtpmap:(\d+)\s+(VP8|H264|VP9)\//i.exec(line);
    if (m) videoPts.add(m[1]);
  }
  if (videoPts.size === 0) return sdp;

  const hintSuffix = `x-google-min-bitrate=${minKbps};x-google-start-bitrate=${startKbps};x-google-max-bitrate=${maxKbps}`;
  const seenFmtp = new Set();
  const out = [];
  inVideo = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('m=')) {
      inVideo = line.startsWith('m=video ');
    }
    if (inVideo) {
      const fmtpMatch = /^a=fmtp:(\d+)\s+(.*)$/.exec(line);
      if (fmtpMatch && videoPts.has(fmtpMatch[1])) {
        seenFmtp.add(fmtpMatch[1]);
        if (!line.includes('x-google-start-bitrate')) {
          out.push(`${line};${hintSuffix}`);
          continue;
        }
      }
    }
    out.push(line);
    if (inVideo) {
      const rtpMatch = /^a=rtpmap:(\d+)\s+(VP8|H264|VP9)\//i.exec(line);
      if (rtpMatch && videoPts.has(rtpMatch[1])) {
        const pt = rtpMatch[1];
        const hasFmtpLater = lines.some((l) => l.startsWith(`a=fmtp:${pt} `));
        if (!hasFmtpLater && !seenFmtp.has(pt)) {
          seenFmtp.add(pt);
          out.push(`a=fmtp:${pt} ${hintSuffix}`);
        }
      }
    }
  }
  return out.join(eol);
}

async function tuneSenderBitrate(pc, kind, maxBitrate, opts = {}) {
  if (!pc || typeof pc.getSenders !== 'function') return;
  for (const sender of pc.getSenders()) {
    if (!sender.track || sender.track.kind !== kind) continue;
    if (typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') continue;
    try {
      const params = sender.getParameters() || {};
      if (!Array.isArray(params.encodings) || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0].maxBitrate = maxBitrate;
      if (opts.maxFramerate && Number.isFinite(opts.maxFramerate)) {
        params.encodings[0].maxFramerate = opts.maxFramerate;
      }
      if (opts.scaleResolutionDownBy && Number.isFinite(opts.scaleResolutionDownBy)) {
        params.encodings[0].scaleResolutionDownBy = opts.scaleResolutionDownBy;
      }
      if (opts.degradationPreference) {
        params.degradationPreference = opts.degradationPreference;
      }
      await sender.setParameters(params);
    } catch {
      // ignore unsupported encoding parameters
    }
  }
}

async function tuneAudioSenderBitrate(pc, maxBitrate) {
  return tuneSenderBitrate(pc, 'audio', maxBitrate);
}

function wrapSingleTrackStream(track, fallbackStreams) {
  if (track && typeof globalThis.MediaStream === 'function') {
    return new globalThis.MediaStream([track]);
  }
  return (fallbackStreams && fallbackStreams[0]) || null;
}

function parseSlotIndex(track, prefix, fallbackIdx) {
  const id = track && typeof track.id === 'string' ? track.id : '';
  if (id.startsWith(prefix)) {
    const n = parseInt(id.slice(prefix.length), 10);
    if (Number.isInteger(n) && n >= 0) return n;
  }
  return fallbackIdx;
}

export class TytalkRoom extends EventTarget {
  constructor(opts = {}) {
    super();
    this.baseUrl = (opts.baseUrl || '').replace(/\/+$/, '');
    this.roomToken = opts.roomToken || '';
    this.uid = opts.uid || '';
    this.slotCount = Math.max(1, Math.min(20, opts.slotCount || 8));
    this.preferredRegion = opts.preferredRegion || '';
    this.listenRegion = '';
    this._rerouteTargetRegion = '';
    this.iceServers = Array.isArray(opts.iceServers) ? opts.iceServers : [];
    this._fetch = opts.fetch || globalThis.fetch.bind(globalThis);
    this._RTCPeerConnection = opts.RTCPeerConnection || globalThis.RTCPeerConnection;

    this.listenPC = null;
    this.publishPC = null;
    this.musicPC = null;
    this.cameraPC = null;
    this.screenPC = null;
    this.videoSubPC = null;
    this.eventsDC = null;
    this.videoSubDC = null;
    this.micStream = null;
    this.musicStream = null;
    this.cameraStream = null;
    this.screenStream = null;
    this.micMuted = true;
    this.speaking = false;
    this.musicActive = false;
    this.cameraActive = false;
    this.screenActive = false;
    this.screenAudioActive = false;
    this.screenShareMode = 'document';
    this._screenAudioCtx = null;
    this._screenAudioGain = null;
    this._screenAudioLevel = 0.5;
    this._remoteMusicVolume = 1.0;
    this._remoteAudioBySlot = new Map();
    this._remoteAudioReceivers = new Map();
    this._appliedPlayoutDelayMs = new Map();
    this._prevVidStats = { jbDelay: 0, jbCount: 0, decodeTime: 0, framesDecoded: 0 };
    this._syncedMusicDelayMs = 0;
    this.listenNodeId = '';
    this.publishNodeId = '';
    this.mySlot = -1;
    this.mySlotEpoch = 0;
    this.roomEpoch = 0;
    this.grants = [];
    this.videoTracks = [];
    this._remoteVideoStreams = new Map();
    this.speakerDeviceId = '';

    this._audioEls = [];
    this._audioCtx = null;
    this._remoteAnalysers = new Map();
    this._micAnalyser = null;
    this._statsTimer = null;
    this._statsInflight = false;
    this._statsGen = 0;
    this._prevAudioTracks = new Map();
    this._netWin = emptyAudioWindow();
    this._netStatsTicks = 0;
    this._joined = false;
    this._leaving = false;
    this._ended = false;
    this._reconnectingListen = false;
    this._reconnectingPublish = false;
    this._reconnectingVideo = false;
    this.videoSubscribed = false;
    this._videoSlots = 5;
    this._disconnectTimers = new Map();
    this._onOnline = null;
    this.autoReconnect = opts.autoReconnect !== false;
  }

  static async listAudioDevices() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      return { microphones: [], speakers: [] };
    }
    const devs = await navigator.mediaDevices.enumerateDevices();
    return {
      microphones: devs.filter((d) => d.kind === 'audioinput'),
      speakers: devs.filter((d) => d.kind === 'audiooutput'),
    };
  }

  async setSpeakerDevice(deviceId) {
    this.speakerDeviceId = deviceId || '';
    for (const el of this._audioEls) {
      if (typeof el.setSinkId === 'function' && this.speakerDeviceId) {
        await el.setSinkId(this.speakerDeviceId).catch(() => {});
      }
    }
  }

  _effectivePreferredRegion() {
    return this.preferredRegion || this.listenRegion || undefined;
  }

  _emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  async _api(path, method = 'POST', body = null) {
    const res = await this._fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.roomToken}`,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  _ensureAudioContext() {
    if (this._audioCtx) {
      if (this._audioCtx.state === 'suspended') {
        this._audioCtx.resume().catch(() => {});
      }
      return this._audioCtx;
    }
    const Ctx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Ctx) return null;
    try {
      this._audioCtx = new Ctx({ latencyHint: 'interactive' });
    } catch {
      this._audioCtx = new Ctx();
    }
    return this._audioCtx;
  }

  async unlockAudio() {
    const ctx = this._ensureAudioContext();
    if (ctx && ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    for (const el of this._audioEls) {
      el.play().catch(() => {});
    }
  }

  _clearDisconnectTimer(key) {
    const t = this._disconnectTimers.get(key);
    if (t) {
      clearTimeout(t);
      this._disconnectTimers.delete(key);
    }
  }

  _clearAllDisconnectTimers() {
    for (const t of this._disconnectTimers.values()) clearTimeout(t);
    this._disconnectTimers.clear();
  }

  _watchConnectionState(pc, key, isCurrentFn, reconnectFn) {
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      this._emit('connectionState', { side: key, state: st });
      if (!isCurrentFn() || !this.autoReconnect || this._leaving || this._ended) {
        this._clearDisconnectTimer(key);
        return;
      }
      if (st === 'connected') {
        this._clearDisconnectTimer(key);
      } else if (st === 'failed') {
        this._clearDisconnectTimer(key);
        reconnectFn().catch(() => {});
      } else if (st === 'disconnected') {
        // Mobile Wi-Fi <-> 4G/5G switches often linger in 'disconnected' for 15-30s before 'failed'.
        this._clearDisconnectTimer(key);
        const timer = setTimeout(() => {
          this._disconnectTimers.delete(key);
          if (isCurrentFn() && !this._leaving && !this._ended &&
              (pc.connectionState === 'disconnected' || pc.connectionState === 'failed')) {
            reconnectFn().catch(() => {});
          }
        }, 3500);
        this._disconnectTimers.set(key, timer);
      }
    };
  }

  _bindNetworkOnlineListener() {
    if (typeof globalThis.addEventListener !== 'function' || this._onOnline) return;
    this._onOnline = () => {
      if (!this.autoReconnect || this._leaving || this._ended) return;
      if (this._joined && this.listenPC && (this.listenPC.connectionState === 'disconnected' || this.listenPC.connectionState === 'failed')) {
        this._reconnectListen().catch(() => {});
      }
      if (this.speaking && this.publishPC && (this.publishPC.connectionState === 'disconnected' || this.publishPC.connectionState === 'failed')) {
        this._reconnectPublish().catch(() => {});
      }
      if (this.videoSubscribed && this.videoSubPC && (this.videoSubPC.connectionState === 'disconnected' || this.videoSubPC.connectionState === 'failed')) {
        this._reconnectVideoSub().catch(() => {});
      }
    };
    globalThis.addEventListener('online', this._onOnline);
  }

  _unbindNetworkOnlineListener() {
    if (this._onOnline && typeof globalThis.removeEventListener === 'function') {
      globalThis.removeEventListener('online', this._onOnline);
    }
    this._onOnline = null;
  }

  async join() {
    if (this._joined) return;
    this._leaving = false;
    this._ended = false;
    const resp = await this._connectListen();
    if (this._leaving || this._ended) throw new Error('Call ended before joining');
    this._joined = true;
    this._bindNetworkOnlineListener();
    this._startStatsPoller();
    this._emit('joined', {
      nodeId: this.listenNodeId,
      slotCount: resp.slot_count,
      roomEpoch: this.roomEpoch,
      grants: this.grants,
    });
    this._emit('slots', { grants: this.grants, roomEpoch: this.roomEpoch });
    return resp;
  }

  async _connectListen() {
    if (this.listenPC) {
      try { this.listenPC.close(); } catch {}
      this.listenPC = null;
    }
    for (const el of this._audioEls) {
      try { el.srcObject = null; el.remove(); } catch {}
    }
    this._audioEls = [];
    this._remoteAudioBySlot.clear();
    this._remoteAudioReceivers.clear();
    this._appliedPlayoutDelayMs.clear();
    this._statsGen += 1;
    this._statsInflight = false;
    this._prevAudioTracks.clear();
    this._netStatsTicks = 0;
    this._netWin = emptyAudioWindow();
    this._remoteAnalysers.clear();

    const pc = new this._RTCPeerConnection({
      iceServers: this.iceServers,
      bundlePolicy: 'max-bundle',
    });
    this.listenPC = pc;

    // Receive room events (slot swaps, kicks, S-node failover republish, room close) over L-terminated DataChannel
    const dc = pc.createDataChannel('events');
    this.eventsDC = dc;
    const isCurrent = () => !this._leaving && !this._ended && this.listenPC === pc;
    dc.onmessage = (ev) => {
      if (!isCurrent()) return;
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'slots') {
          this.grants = msg.grants || [];
          if (msg.room_epoch) this.roomEpoch = msg.room_epoch;
          this._applyRemoteAudioVolumes();
          this._syncScreenAudioPlayoutDelay();
          this._emit('slots', { grants: this.grants, roomEpoch: this.roomEpoch });
        } else if (msg.type === 'video_tracks') {
          this.videoTracks = msg.video_tracks || [];
          this._syncScreenAudioPlayoutDelay();
          this._emit('videoTracks', { tracks: this.videoTracks });
        } else if (msg.type === 'publish_grant_revoked') {
          if (this.uid && msg.target_uid === this.uid) {
            if (this.speaking) {
              this._cleanupPublish();
              this._emit('speakingChange', { speaking: false, slot: -1, nodeId: '' });
            }
            if (this.cameraActive) {
              this._cleanupCamera();
              this._emit('cameraChange', { active: false });
            }
            if (this.screenActive) {
              this._cleanupScreen();
              this._emit('screenChange', { active: false, hasAudio: false });
            }
            if (this.musicActive) {
              this._cleanupMusic();
              this._emit('musicChange', { active: false });
            }
          }
          this._emit('publishGrantRevoked', { uid: msg.target_uid || '' });
        } else if (msg.type === 'publish_grant_updated') {
          this._emit('publishGrantUpdated', { uid: msg.target_uid || '' });
        } else if (msg.type === 'republish') {
          if ((!msg.target_uid || msg.target_uid === this.uid) && this.speaking && this.autoReconnect && !this._leaving && !this._ended) {
            this._reconnectPublish().catch(() => {});
          }
        } else if (msg.type === 'reroute_listen') {
          if ((!msg.target_uid || msg.target_uid === this.uid) && this.autoReconnect && !this._leaving && !this._ended) {
            const meta = msg.meta || {};
            const targetRegion = typeof meta.target_region === 'string' ? meta.target_region : '';
            const includePublish = Boolean(meta.include_publish);
            if (!this.preferredRegion) {
              this.listenRegion = targetRegion || '';
              this._rerouteTargetRegion = targetRegion || '';
            }
            (async () => {
              await this._reconnectListen();
              if (!this._joined || this._leaving || this._ended) return;
              if (this.videoSubscribed) {
                this._reconnectVideoSub().catch(() => {});
              }
              if (includePublish && this.speaking && this.micStream) {
                this._reconnectPublish().catch(() => {});
              }
            })().catch(() => {});
          }
        } else if (msg.type === 'ended') {
          this._ended = true;
          this._emit('ended', { reason: msg.reason || 'ended' });
          this.leave().catch(() => {});
        }
      } catch {
        // ignore malformed dc event
      }
    };

    this._watchConnectionState(
      pc,
      'listen',
      () => this.listenPC === pc && this._joined,
      () => this._reconnectListen(),
    );

    let trackIdx = 0;
    pc.ontrack = (ev) => {
      if (!isCurrent()) return;
      const idx = parseSlotIndex(ev.track, 'slot_', trackIdx++);
      if (ev.receiver) {
        this._remoteAudioReceivers.set(idx, ev.receiver);
      }
      if (applyAdaptiveVoiceReceiverHints(ev.receiver)) {
        this._appliedPlayoutDelayMs.set(idx, null);
      } else {
        this._appliedPlayoutDelayMs.delete(idx);
      }
      this._syncScreenAudioPlayoutDelay();
      // CRITICAL: Wrap each slot track in its own single-track MediaStream!
      // Passing a shared multi-track ev.streams[0] into N <audio> elements causes
      // N× overlapped playback (+18dB clipping distortion, 8× noise, broken AEC).
      const stream = wrapSingleTrackStream(ev.track, ev.streams);
      if (stream) this._attachRemoteAudio(idx, stream);
      this._emit('track', { slot: idx, stream, track: ev.track });
    };

    for (let i = 0; i < this.slotCount; i++) {
      pc.addTransceiver('audio', { direction: 'recvonly' });
    }

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitIceGatheringComplete(pc, 1500);

    if (!isCurrent()) throw new Error('Stale listen session');
    const listenPref = this.preferredRegion || this._rerouteTargetRegion || undefined;
    const resp = await this._api('/api/v1/media/listen', 'POST', {
      offer_sdp: pc.localDescription.sdp,
      preferred_region: listenPref,
      region_auto: !this.preferredRegion,
    });
    if (!isCurrent()) throw new Error('Stale listen session');
    this._rerouteTargetRegion = '';
    if (Array.isArray(resp.ice_servers) && resp.ice_servers.length > 0) {
      this.iceServers = resp.ice_servers;
    }
    this.listenNodeId = resp.node_id || '';
    this.listenRegion = resp.node_region || '';
    this.roomEpoch = resp.room_epoch || 0;
    this.grants = resp.grants || [];
    this._applyRemoteAudioVolumes();
    this._syncScreenAudioPlayoutDelay();

    await pc.setRemoteDescription({ type: 'answer', sdp: resp.answer_sdp });
    if (!isCurrent()) throw new Error('Stale listen session');
    return resp;
  }

  async _reconnectListen() {
    if (this._reconnectingListen || this._leaving || this._ended) return;
    this._reconnectingListen = true;
    this._emit('reconnecting', { side: 'listen' });
    const delays = [200, 500, 1000, 2000, 3000];
    try {
      for (let i = 0; i < delays.length; i++) {
        if (this._leaving || this._ended) return;
        try {
          const resp = await this._connectListen();
          this._emit('reconnected', { side: 'listen', nodeId: resp.node_id });
          return;
        } catch {
          await new Promise((r) => setTimeout(r, delays[i]));
        }
      }
    } finally {
      this._reconnectingListen = false;
    }
  }

  async _reconnectPublish() {
    if (this._reconnectingPublish || !this.speaking || !this.micStream || this._leaving || this._ended) return;
    this._reconnectingPublish = true;
    this._emit('reconnecting', { side: 'publish' });
    const delays = [150, 400, 1000, 2000];
    try {
      for (let i = 0; i < delays.length; i++) {
        if (!this.speaking || !this.micStream || this._leaving || this._ended) return;
        try {
          const resp = await this._negotiatePublish(this.micStream);
          this._emit('reconnected', { side: 'publish', nodeId: resp.node_id, slot: resp.slot });
          return;
        } catch (err) {
          if (err && (err.status === 401 || err.status === 403)) {
            this._cleanupPublish();
            this._emit('speakingChange', { speaking: false, slot: -1, nodeId: '' });
            this._emit('error', { side: 'publish', status: err.status, message: err.message });
            this._emit('connectionState', { side: 'publish', state: 'disconnected' });
            return;
          }
          await new Promise((r) => setTimeout(r, delays[i]));
        }
      }
    } finally {
      this._reconnectingPublish = false;
    }
  }

  _attachRemoteAudio(slotIdx, stream) {
    if (typeof document === 'undefined') return;
    const el = document.createElement('audio');
    el.autoplay = true;
    el.playsInline = true;
    el.srcObject = stream;
    el.style.display = 'none';
    if (this.speakerDeviceId && typeof el.setSinkId === 'function') {
      el.setSinkId(this.speakerDeviceId).catch(() => {});
    }
    document.body.appendChild(el);
    el.play().catch(() => {});
    this._audioEls.push(el);
    this._remoteAudioBySlot.set(slotIdx, el);
    this._applyRemoteAudioVolumes();

    const ctx = this._ensureAudioContext();
    if (ctx) {
      try {
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        this._remoteAnalysers.set(slotIdx, { analyser, data: new Uint8Array(analyser.frequencyBinCount) });
      } catch {
        // ignore audio graph errors
      }
    }
  }

  async startSpeaking(opts = {}) {
    if (!this._joined) {
      throw new Error('join room before speaking');
    }
    if (this.speaking) {
      if (this.micMuted) {
        this.setMuted(false);
      } else {
        this._emit('muteChange', { muted: false });
      }
      return { slot: this.mySlot, nodeId: this.publishNodeId };
    }

    const constraints = {
      audio: {
        deviceId: opts.deviceId ? { exact: opts.deviceId } : undefined,
        channelCount: { ideal: 1 },
        sampleRate: { ideal: 48000 },
        echoCancellation: opts.echoCancellation !== false,
        noiseSuppression: opts.noiseSuppression !== false,
        autoGainControl: opts.autoGainControl !== false,
      },
      video: false,
    };
    if (!opts.stream && (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function')) {
      throw new Error(
        '当前客户端未启用麦克风采集权限（请升级至最新桌面客户端并在「系统设置 → 隐私与安全性 → 麦克风」中允许 NebulaLoom，或使用 HTTPS / localhost 访问）'
      );
    }
    const stream = opts.stream || (await navigator.mediaDevices.getUserMedia(constraints));
    for (const track of stream.getAudioTracks()) {
      track.enabled = true;
      track.addEventListener('ended', () => {
        if (this.micStream === stream && this.speaking) {
          this._cleanupPublish();
          this._emit('speakingChange', { speaking: false, muted: true, slot: -1, nodeId: '' });
          this._emit('muteChange', { muted: true });
        }
      });
    }
    this.micStream = stream;
    this.micMuted = false;

    const ctx = this._ensureAudioContext();
    if (ctx) {
      try {
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        this._micAnalyser = { analyser, data: new Uint8Array(analyser.frequencyBinCount) };
      } catch {
        // ignore
      }
    }

    let resp;
    try {
      resp = await this._negotiatePublish(stream);
    } catch (err) {
      this._cleanupPublish();
      this._emit('speakingChange', { speaking: false, muted: true, slot: -1, nodeId: '' });
      this._emit('muteChange', { muted: true });
      throw err;
    }
    this.speaking = true;
    this.micMuted = false;
    this._emit('speakingChange', {
      speaking: true,
      muted: false,
      slot: this.mySlot,
      nodeId: this.publishNodeId,
    });
    this._emit('muteChange', { muted: false });
    return resp;
  }

  async _negotiatePublish(stream) {
    if (this.publishPC) {
      try { this.publishPC.close(); } catch {}
      this.publishPC = null;
    }
    const pc = new this._RTCPeerConnection({
      iceServers: this.iceServers,
      bundlePolicy: 'max-bundle',
    });
    this.publishPC = pc;
    this._watchConnectionState(
      pc,
      'publish',
      () => this.publishPC === pc && this.speaking,
      () => this._reconnectPublish(),
    );

    for (const track of stream.getAudioTracks()) {
      pc.addTrack(track, stream);
    }

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitIceGatheringComplete(pc, 1500);

    const resp = await this._api('/api/v1/media/publish', 'POST', {
      offer_sdp: pc.localDescription.sdp,
      source_kind: 'mic',
      preferred_region: this._effectivePreferredRegion(),
      region_auto: !this.preferredRegion,
    });
    await pc.setRemoteDescription({ type: 'answer', sdp: resp.answer_sdp });
    await tuneAudioSenderBitrate(pc, 64000);
    this.publishNodeId = resp.node_id || '';
    this.mySlot = resp.slot ?? -1;
    this.mySlotEpoch = resp.slot_epoch || 0;
    if (resp.grants) {
      this.grants = resp.grants;
      this._emit('slots', { grants: this.grants, roomEpoch: this.roomEpoch });
    }
    return resp;
  }

  setMuted(muted) {
    if (!this.speaking) {
      this.micMuted = true;
      this._emit('muteChange', { muted: true });
      return;
    }
    this.micMuted = !!muted;
    if (this.micStream) {
      for (const track of this.micStream.getAudioTracks()) {
        track.enabled = !this.micMuted;
      }
    }
    this._emit('muteChange', { muted: this.micMuted });
  }

  async stopSpeaking() {
    this._cleanupPublish();
    try {
      await this._api('/api/v1/media/unpublish', 'POST', { source_kind: 'mic' });
    } catch {
      // best effort
    }
    this._emit('speakingChange', { speaking: false, muted: true, slot: -1, nodeId: '' });
    this._emit('muteChange', { muted: true });
  }

  // --- Phase 4: Stereo Background Music (room-wide unique, bypasses VAD/AEC/NS) ---

  async startMusic(opts = {}) {
    if (!this._joined) throw new Error('join room before starting music');
    if (this.musicActive) return;

    if (!opts.stream && (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function')) {
      throw new Error('当前环境不支持麦克风/音频设备采集，请检查客户端版本或系统隐私权限');
    }
    const stream = opts.stream || (await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: opts.deviceId ? { exact: opts.deviceId } : undefined,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 2,
      },
      video: false,
    }));
    this.musicStream = stream;

    const pc = new this._RTCPeerConnection({
      iceServers: this.iceServers,
      bundlePolicy: 'max-bundle',
    });
    this.musicPC = pc;
    pc.onconnectionstatechange = () => {
      this._emit('connectionState', { side: 'music', state: pc.connectionState });
    };
    for (const t of stream.getAudioTracks()) {
      pc.addTrack(t, stream);
    }
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitIceGatheringComplete(pc, 1500);

    let resp;
    try {
      resp = await this._api('/api/v1/media/publish', 'POST', {
        offer_sdp: pc.localDescription.sdp,
        source_kind: 'music',
        force: !!opts.force,
        preferred_region: this._effectivePreferredRegion(),
        region_auto: !this.preferredRegion,
      });
    } catch (err) {
      this._cleanupMusic();
      throw err;
    }
    await pc.setRemoteDescription({ type: 'answer', sdp: resp.answer_sdp });
    await tuneAudioSenderBitrate(pc, 128000);
    this.musicActive = true;
    this._emit('musicChange', { active: true, slot: resp.slot, nodeId: resp.node_id });
    return resp;
  }

  async stopMusic() {
    this._cleanupMusic();
    try {
      await this._api('/api/v1/media/unpublish', 'POST', { source_kind: 'music' });
    } catch {}
    this._emit('musicChange', { active: false });
  }

  _cleanupMusic() {
    this.musicActive = false;
    if (this.musicPC) {
      try { this.musicPC.close(); } catch {}
      this.musicPC = null;
    }
    if (this.musicStream) {
      for (const t of this.musicStream.getTracks()) {
        try { t.stop(); } catch {}
      }
      this.musicStream = null;
    }
  }

  // --- Phase 4: Multi-Camera Simulcast & Room-Unique Screen Share ---

  async subscribeVideo(opts = {}) {
    const videoSlots = Math.max(1, Math.min(9, opts.videoSlots || this._videoSlots || 5));
    this._videoSlots = videoSlots;
    this.videoSubscribed = true;
    const delays = Array.isArray(opts.retryDelays) ? opts.retryDelays : [350, 900, 1800];
    let lastErr = null;
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      if (!this.videoSubscribed || this._leaving || this._ended) {
        throw lastErr || new Error('video subscribe cancelled');
      }
      try {
        return await this._connectVideoSub(videoSlots);
      } catch (err) {
        lastErr = err;
        const status = err && typeof err.status === 'number' ? err.status : 0;
        const transient = status === 0 || status >= 500 || status === 429;
        if (!transient || attempt >= delays.length) {
          break;
        }
        await new Promise((r) => setTimeout(r, delays[attempt]));
      }
    }
    const status = lastErr && typeof lastErr.status === 'number' ? lastErr.status : 0;
    const transient = status === 0 || status >= 500 || status === 429;
    if (transient && this.videoSubscribed && this.autoReconnect && !this._leaving && !this._ended) {
      setTimeout(() => {
        if (this.videoSubscribed && !this._leaving && !this._ended) {
          this._reconnectVideoSub().catch(() => {});
        }
      }, 1500);
    }
    throw lastErr;
  }

  getVideoStream(slot) {
    return this._remoteVideoStreams.get(slot) || null;
  }

  async _connectVideoSub(videoSlots = 5) {
    this._clearDisconnectTimer('videoSub');
    if (this.videoSubPC) {
      try { this.videoSubPC.close(); } catch {}
      this.videoSubPC = null;
    }
    this._remoteVideoStreams.clear();
    this._emit('videoReset', {});

    const pc = new this._RTCPeerConnection({
      iceServers: this.iceServers,
      bundlePolicy: 'max-bundle',
    });
    this.videoSubPC = pc;

    this._watchConnectionState(
      pc,
      'videoSub',
      () => this.videoSubPC === pc && this.videoSubscribed,
      () => this._reconnectVideoSub(),
    );

    const dc = pc.createDataChannel('events');
    this.videoSubDC = dc;
    dc.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'video_tracks') {
          this.videoTracks = msg.video_tracks || [];
          this._syncScreenAudioPlayoutDelay();
          this._emit('videoTracks', { tracks: this.videoTracks });
        }
      } catch {}
    };

    let idx = 0;
    pc.ontrack = (ev) => {
      const slot = parseSlotIndex(ev.track, 'vslot_', idx++);
      applyVideoReceiverHints(ev.receiver);
      const stream = wrapSingleTrackStream(ev.track, ev.streams);
      if (stream) {
        this._remoteVideoStreams.set(slot, stream);
      }
      this._emit('videoTrack', { slot, stream, track: ev.track });
    };

    for (let i = 0; i < videoSlots; i++) {
      pc.addTransceiver('video', { direction: 'recvonly' });
    }
    preferScreenShareCodecs(pc, 'recv');
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitIceGatheringComplete(pc, 1500);

    const resp = await this._api('/api/v1/media/video/subscribe', 'POST', {
      offer_sdp: pc.localDescription.sdp,
      preferred_region: this._effectivePreferredRegion(),
      region_auto: !this.preferredRegion,
    });
    if (Array.isArray(resp.ice_servers) && resp.ice_servers.length > 0) {
      this.iceServers = resp.ice_servers;
    }
    await pc.setRemoteDescription({ type: 'answer', sdp: resp.answer_sdp });
    if (Array.isArray(resp.video_tracks)) {
      this.videoTracks = resp.video_tracks;
      this._syncScreenAudioPlayoutDelay();
      this._emit('videoTracks', { tracks: this.videoTracks });
    }
    this._emit('videoSubscribed', { nodeId: resp.node_id, slotCount: resp.slot_count });
    return resp;
  }

  async _reconnectVideoSub() {
    if (this._reconnectingVideo || !this.videoSubscribed || this._leaving || this._ended) return;
    this._reconnectingVideo = true;
    this._emit('reconnecting', { side: 'videoSub' });
    const delays = [250, 600, 1200, 2000, 3000];
    try {
      for (let i = 0; i < delays.length; i++) {
        if (!this.videoSubscribed || this._leaving || this._ended) return;
        try {
          const resp = await this._connectVideoSub(this._videoSlots);
          this._emit('reconnected', { side: 'videoSub', nodeId: resp.node_id });
          return;
        } catch {
          await new Promise((r) => setTimeout(r, delays[i]));
        }
      }
    } finally {
      this._reconnectingVideo = false;
    }
  }

  _applyRemoteAudioVolumes() {
    if (!this._remoteAudioBySlot || this._remoteAudioBySlot.size === 0) return;
    const musicSlots = new Set();
    for (const g of this.grants || []) {
      if (g && g.source_kind === 'music' && Number.isInteger(g.slot)) {
        musicSlots.add(g.slot);
      }
    }
    const musicVol = Math.max(0, Math.min(1, Number.isFinite(this._remoteMusicVolume) ? this._remoteMusicVolume : 1));
    for (const [slotIdx, el] of this._remoteAudioBySlot.entries()) {
      if (!el) continue;
      if (musicSlots.has(slotIdx)) {
        try {
          el.volume = musicVol;
          el.muted = musicVol <= 0;
        } catch {}
      } else {
        try {
          el.volume = 1;
          el.muted = false;
        } catch {}
      }
    }
  }

  setRemoteMusicVolume(volume) {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 1));
    this._remoteMusicVolume = clamped;
    this._applyRemoteAudioVolumes();
  }

  async refreshVideo() {
    if (!this.videoSubscribed || this._leaving || this._ended) return;
    await this._connectVideoSub(this._videoSlots || 5);
  }

  setVideoLayer(targetUid, layer = 'auto') {
    if (!this.videoSubDC || this.videoSubDC.readyState !== 'open') return;
    this.videoSubDC.send(JSON.stringify({
      type: 'video_layer',
      target_uid: targetUid,
      layer,
    }));
  }

  async startCamera(opts = {}) {
    if (this.cameraActive) return;
    if (!opts.stream && (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function')) {
      throw new Error(
        '当前客户端未启用摄像头采集权限（请升级至最新桌面客户端并在「系统设置 → 隐私与安全性 → 摄像头」中允许 NebulaLoom，或使用 HTTPS / localhost 访问）'
      );
    }
    const stream = opts.stream || (await navigator.mediaDevices.getUserMedia({
      video: { deviceId: opts.deviceId ? { exact: opts.deviceId } : undefined, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    }));
    this.cameraStream = stream;

    const pc = new this._RTCPeerConnection({
      iceServers: this.iceServers,
      bundlePolicy: 'max-bundle',
    });
    this.cameraPC = pc;
    const vTrack = stream.getVideoTracks()[0];
    if (opts.simulcast !== false && typeof pc.addTransceiver === 'function') {
      pc.addTransceiver(vTrack, {
        direction: 'sendonly',
        streams: [stream],
        sendEncodings: [
          { rid: 'q', scaleResolutionDownBy: 4, maxBitrate: 120000 },
          { rid: 'h', scaleResolutionDownBy: 2, maxBitrate: 350000 },
          { rid: 'f', scaleResolutionDownBy: 1, maxBitrate: 900000 },
        ],
      });
    } else {
      pc.addTrack(vTrack, stream);
    }

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitIceGatheringComplete(pc, 1500);

    let resp;
    try {
      resp = await this._api('/api/v1/media/video/publish', 'POST', {
        offer_sdp: pc.localDescription.sdp,
        source_kind: 'camera',
        preferred_region: this._effectivePreferredRegion(),
        region_auto: !this.preferredRegion,
      });
    } catch (err) {
      this._cleanupCamera();
      throw err;
    }
    await pc.setRemoteDescription({ type: 'answer', sdp: resp.answer_sdp });
    this.cameraActive = true;
    this._emit('cameraChange', { active: true, slot: resp.slot, stream });
    return resp;
  }

  async stopCamera() {
    this._cleanupCamera();
    try {
      await this._api('/api/v1/media/video/unpublish', 'POST', { source_kind: 'camera' });
    } catch {}
    this._emit('cameraChange', { active: false });
  }

  _cleanupCamera() {
    this.cameraActive = false;
    if (this.cameraPC) {
      try { this.cameraPC.close(); } catch {}
      this.cameraPC = null;
    }
    if (this.cameraStream) {
      for (const t of this.cameraStream.getTracks()) {
        try { t.stop(); } catch {}
      }
      this.cameraStream = null;
    }
  }

  async startScreenShare(opts = {}) {
    if (this.screenActive) return;
    const mode = opts.mode === 'video' ? 'video' : 'document';
    const wantAudio = opts.audio === true || opts.shareAudio === true;
    if (!opts.stream && (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function')) {
      throw new Error(
        '当前运行环境暂不支持屏幕共享采集（请升级客户端并在「系统设置 → 隐私与安全性 → 录屏与系统录音」授权，或在 Chrome / Edge 浏览器中使用）'
      );
    }

    let stream = opts.stream;
    if (!stream) {
      const videoConstraints =
        mode === 'video'
          ? {
              width: { ideal: 1920, max: 1920 },
              height: { ideal: 1080, max: 1080 },
              frameRate: { ideal: 24, max: 30 },
            }
          : {
              // 1920x1200 ideal keeps MacBook Retina 16:10 text razor-sharp while cutting software VP9
              // pixel count 44% vs 2560x1600 to prevent laptop CPU stutter.
              width: { ideal: 1920, max: 2560 },
              height: { ideal: 1200, max: 1600 },
              frameRate: { ideal: 15, max: 30 },
            };
      const audioConstraints = wantAudio
        ? {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
            channelCount: 2,
          }
        : false;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: videoConstraints,
          audio: audioConstraints,
        });
      } catch (firstErr) {
        // Fallback cleanly to video-only if browser rejects display audio constraints
        if (wantAudio && firstErr && firstErr.name !== 'NotAllowedError' && firstErr.name !== 'AbortError') {
          stream = await navigator.mediaDevices.getDisplayMedia({
            video: videoConstraints,
            audio: false,
          });
        } else {
          throw firstErr;
        }
      }
    }
    this.screenStream = stream;
    this.screenShareMode = mode;

    const pc = new this._RTCPeerConnection({
      iceServers: this.iceServers,
      bundlePolicy: 'max-bundle',
    });
    this.screenPC = pc;
    const vTrack = stream.getVideoTracks()[0];
    if (vTrack) {
      if ('contentHint' in vTrack) {
        // Use 'motion' in video mode and 'detail' in document mode to activate VP9 Screen Content Coding.
        try { vTrack.contentHint = mode === 'video' ? 'motion' : 'detail'; } catch {}
      }
      vTrack.onended = () => { this.stopScreenShare().catch(() => {}); };
      pc.addTrack(vTrack, stream);
      preferScreenShareCodecs(pc, 'send', mode);
    }
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitIceGatheringComplete(pc, 1500);

    let resp;
    try {
      resp = await this._api('/api/v1/media/video/publish', 'POST', {
        offer_sdp: pc.localDescription.sdp,
        source_kind: 'screen',
        screen_mode: mode,
        force: !!opts.force,
        preferred_region: this._effectivePreferredRegion(),
        region_auto: !this.preferredRegion,
      });
    } catch (err) {
      this._cleanupScreen();
      throw err;
    }
    const bitrateHints =
      mode === 'video'
        ? { minKbps: 550, startKbps: 1100, maxKbps: 2000 }
        : { minKbps: 650, startKbps: 1500, maxKbps: 3000 };
    const enhancedAnswerSdp = injectRemoteVideoBitrateHints(resp.answer_sdp, bitrateHints);
    try {
      await pc.setRemoteDescription({ type: 'answer', sdp: enhancedAnswerSdp });
    } catch {
      await pc.setRemoteDescription({ type: 'answer', sdp: resp.answer_sdp });
    }
    await tuneSenderBitrate(
      pc,
      'video',
      opts.maxBitrate || (mode === 'video' ? 2000000 : 3000000),
      {
        degradationPreference: mode === 'video' ? 'balanced' : 'maintain-resolution',
        maxFramerate: mode === 'video' ? 24 : 15,
        scaleResolutionDownBy: 1,
      }
    );

    // Publish system/tab audio over TyTalk's dedicated 128kbps stereo `music` track
    // (completely independent from microphone AEC/NS/VAD so muting mic never mutes shared audio!)
    let hasAudio = false;
    const extraAudioStream = opts.audioStream || null;
    const audioTrack =
      (extraAudioStream && typeof extraAudioStream.getAudioTracks === 'function'
        ? extraAudioStream.getAudioTracks()[0]
        : null) ||
      (typeof stream.getAudioTracks === 'function' ? stream.getAudioTracks()[0] : null);
    if (audioTrack && opts.shareAudio !== false) {
      try {
        let musicStream = extraAudioStream || new globalThis.MediaStream([audioTrack]);
        // For browser getDisplayMedia audio tracks, insert a GainNode (default 72% voice-priority headroom)
        // so the user can smoothly balance shared video/media volume against their microphone!
        if (!extraAudioStream && typeof globalThis.AudioContext !== 'undefined') {
          try {
            const ctx = new globalThis.AudioContext();
            const src = ctx.createMediaStreamSource(musicStream);
            const gain = ctx.createGain();
            gain.gain.value = this._screenAudioLevel;
            const dst = ctx.createMediaStreamDestination();
            src.connect(gain);
            gain.connect(dst);
            this._screenAudioCtx = ctx;
            this._screenAudioGain = gain;
            musicStream = dst.stream;
          } catch {
            // Fallback to raw MediaStream if AudioContext is unavailable
          }
        }
        await this.startMusic({ stream: musicStream, force: true });
        this.screenAudioActive = true;
        hasAudio = true;
      } catch {
        this.screenAudioActive = false;
      }
    } else {
      this.screenAudioActive = false;
    }

    this.screenActive = true;
    this._emit('screenChange', {
      active: true,
      slot: resp.slot,
      stream,
      hasAudio,
      mode,
    });
    return { ...resp, hasAudio, mode };
  }

  async stopScreenShare() {
    const hadScreenAudio = this.screenAudioActive;
    this._cleanupScreen();
    if (hadScreenAudio) {
      try {
        await this.stopMusic();
      } catch {}
    }
    try {
      await this._api('/api/v1/media/video/unpublish', 'POST', { source_kind: 'screen' });
    } catch {}
    this._emit('screenChange', { active: false, hasAudio: false });
  }

  setScreenAudioGain(gain) {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(gain) ? gain : 0.5));
    this._screenAudioLevel = clamped;
    if (this._screenAudioGain) {
      this._screenAudioGain.gain.value = clamped;
    }
  }

  _cleanupScreen() {
    this.screenActive = false;
    if (this._screenAudioCtx) {
      try { this._screenAudioCtx.close(); } catch {}
      this._screenAudioCtx = null;
    }
    this._screenAudioGain = null;
    if (this.screenAudioActive) {
      this.screenAudioActive = false;
      this._cleanupMusic();
    }
    if (this.screenPC) {
      try { this.screenPC.close(); } catch {}
      this.screenPC = null;
    }
    if (this.screenStream) {
      for (const t of this.screenStream.getTracks()) {
        try { t.stop(); } catch {}
      }
      this.screenStream = null;
    }
  }

  async kick(targetUid, reason = 'kicked_by_moderator') {
    return this._api('/api/v1/media/kick', 'POST', { uid: targetUid, reason });
  }

  async refreshRoom() {
    const data = await this._api('/api/v1/media/room', 'GET');
    if (data.grants) {
      this.grants = data.grants;
      this._emit('slots', { grants: this.grants, roomEpoch: data.room_epoch || this.roomEpoch });
    }
    return data;
  }

  _cleanupPublish() {
    this.speaking = false;
    this.micMuted = true;
    this.mySlot = -1;
    this.mySlotEpoch = 0;
    this.publishNodeId = '';
    this._micAnalyser = null;
    if (this.publishPC) {
      try { this.publishPC.close(); } catch {}
      this.publishPC = null;
    }
    if (this.micStream) {
      for (const t of this.micStream.getTracks()) {
        try { t.stop(); } catch {}
      }
      this.micStream = null;
    }
  }

  _readLevel(entry) {
    if (!entry) return 0;
    entry.analyser.getByteTimeDomainData(entry.data);
    let peak = 0;
    for (let i = 0; i < entry.data.length; i++) {
      const v = Math.abs(entry.data[i] - 128) / 128;
      if (v > peak) peak = v;
    }
    return Math.min(1, peak * 2.5);
  }

  _extractPairTelemetry(stats) {
    let rttMs = null;
    let icePath = '';
    const locals = new Map();
    let activePair = null;
    stats.forEach((r) => {
      if (r.type === 'local-candidate') locals.set(r.id, r);
      if (r.type === 'candidate-pair' && (r.nominated || r.selected || r.state === 'succeeded')) {
        if (!activePair || r.nominated || r.selected) activePair = r;
      }
    });
    if (activePair) {
      if (typeof activePair.currentRoundTripTime === 'number' && Number.isFinite(activePair.currentRoundTripTime)) {
        rttMs = Math.round(activePair.currentRoundTripTime * 1000);
      }
      const lc = locals.get(activePair.localCandidateId);
      if (lc) {
        const mode = lc.candidateType === 'relay' ? 'relay' : 'direct';
        const proto = (lc.relayProtocol || lc.protocol || 'udp').toLowerCase();
        icePath = `${mode}/${proto}`;
      }
    }
    return { rttMs, icePath };
  }

  /**
   * Dynamically aligns shared screen-audio (`source_kind === 'music'`) playout delay to live
   * screen video jitter-buffer + decode latency so video & audio stay lip-synced, while keeping
   * human voice (`mic`) slots at 0ms ultra-low latency.
   */
  _syncScreenAudioPlayoutDelay(measuredVideoPipelineMs = null) {
    if (!this._remoteAudioReceivers || this._remoteAudioReceivers.size === 0) return;
    const musicSlots = new Set();
    for (const g of this.grants || []) {
      if (g && g.source_kind === 'music' && Number.isInteger(g.slot)) {
        musicSlots.add(g.slot);
      }
    }
    const hasRemoteScreen = (this.videoTracks || []).some(
      (t) => t && (t.source_kind === 'screen' || t.slot === 0) && (!this.uid || t.uid !== this.uid),
    );
    let musicTargetMs = null;
    if (hasRemoteScreen) {
      const rawTarget = typeof measuredVideoPipelineMs === 'number' && Number.isFinite(measuredVideoPipelineMs) && measuredVideoPipelineMs > 0
        ? Math.max(100, Math.min(420, measuredVideoPipelineMs + 80))
        : (this._syncedMusicDelayMs > 0 ? this._syncedMusicDelayMs : 180);
      this._syncedMusicDelayMs = this._syncedMusicDelayMs > 0
        ? Math.round(this._syncedMusicDelayMs * 0.7 + rawTarget * 0.3)
        : Math.round(rawTarget);
      musicTargetMs = this._syncedMusicDelayMs;
    } else {
      this._syncedMusicDelayMs = 0;
    }
    for (const [slotIdx, receiver] of this._remoteAudioReceivers.entries()) {
      if (!receiver) continue;
      const target = musicSlots.has(slotIdx) ? musicTargetMs : null;
      if (this._appliedPlayoutDelayMs.get(slotIdx) === target) {
        continue;
      }
      if (setReceiverPlayoutDelay(receiver, target)) {
        this._appliedPlayoutDelayMs.set(slotIdx, target);
      } else {
        this._appliedPlayoutDelayMs.delete(slotIdx);
      }
    }
  }

  _startStatsPoller() {
    if (this._statsTimer) clearInterval(this._statsTimer);
    this._statsInflight = false;
    this._statsGen += 1;
    this._prevAudioTracks = new Map();
    this._netWin = emptyAudioWindow();
    this._netStatsTicks = 0;
    this._prevVidStats = { jbDelay: 0, jbCount: 0, decodeTime: 0, framesDecoded: 0 };
    this._statsWindow = [];
    this._statsTimer = setInterval(async () => {
      if (this._statsInflight) return;
      this._statsInflight = true;
      const gen = this._statsGen;
      try {
      let rxPackets = 0;
      let txPackets = 0;
      let packetsLost = 0;
      let rxBytes = 0;
      let txBytes = 0;
      let jitterMs = 0;
      let dJbDelay = 0;
      let dJbCount = 0;
      let fallbackJbDelay = 0;
      let fallbackJbCount = 0;
      let dConcealed = 0;
      let dTotalSamples = 0;
      let listenRttMs = null;
      let publishRttMs = null;
      let listenPath = '';
      let publishPath = '';
      if (this.listenPC && typeof this.listenPC.getStats === 'function') {
        try {
          const stats = await this.listenPC.getStats();
          if (gen !== this._statsGen) return;
          const pair = this._extractPairTelemetry(stats);
          listenRttMs = pair.rttMs;
          listenPath = pair.icePath;
          const seenAudioKeys = new Set();
          stats.forEach((r) => {
            if (r.type === 'inbound-rtp' && r.kind === 'audio') {
              const rx = r.packetsReceived || 0;
              const lost = Math.max(0, r.packetsLost || 0);
              rxPackets += rx;
              packetsLost += lost;
              rxBytes += r.bytesReceived || 0;
              if (r.jitter) jitterMs = Math.max(jitterMs, Math.round(r.jitter * 1000));
              const jbDelay = typeof r.jitterBufferDelay === 'number' ? r.jitterBufferDelay : 0;
              const jbCount = typeof r.jitterBufferEmittedCount === 'number' ? r.jitterBufferEmittedCount : 0;
              const concealed = typeof r.concealedSamples === 'number' ? r.concealedSamples : 0;
              const totalSamples = typeof r.totalSamplesReceived === 'number' ? r.totalSamplesReceived : 0;
              fallbackJbDelay += jbDelay;
              fallbackJbCount += jbCount;
              const key = String(r.id || r.ssrc || 'audio');
              seenAudioKeys.add(key);
              const prev = this._prevAudioTracks.get(key);
              let tRx = 0;
              let tLost = 0;
              let tJbCount = 0;
              let tJbDelay = 0;
              let tTotalSamples = 0;
              let tConcealed = 0;
              if (prev) {
                if (rx >= prev.rx) tRx = rx - prev.rx;
                tLost = lost - prev.lost;
                if (jbCount >= prev.jbCount && jbDelay >= prev.jbDelay) {
                  tJbCount = jbCount - prev.jbCount;
                  tJbDelay = jbDelay - prev.jbDelay;
                }
                if (totalSamples >= prev.totalSamples && concealed >= prev.concealed) {
                  tTotalSamples = totalSamples - prev.totalSamples;
                  tConcealed = concealed - prev.concealed;
                }
              } else {
                tRx = rx;
                tLost = lost;
                tJbCount = jbCount;
                tJbDelay = jbDelay;
                tTotalSamples = totalSamples;
                tConcealed = concealed;
              }
              dJbCount += tJbCount;
              dJbDelay += tJbDelay;
              dTotalSamples += tTotalSamples;
              dConcealed += tConcealed;
              // Loss and jitter travel as a pair. A JB/PLC-only window or a missing
              // counter must not replace a valid receiver report with apparent zeroes.
              const packetSample = Number.isFinite(r.packetsReceived) && Number.isFinite(r.packetsLost);
              if (packetSample && (!prev || prev.packetSample) && Number.isFinite(r.jitter) &&
                  r.jitter >= 0 && (!prev || rx >= prev.rx) && (tRx > 0 || tLost !== 0)) {
                // Late arrivals can reduce cumulative loss. Only offset losses
                // already observed on this track in this reporting window.
                const previousLoss = this._netWin.lossByTrack.get(key) ?? 0;
                const windowLoss = Math.max(0, previousLoss + tLost);
                this._netWin.lossByTrack.set(key, windowLoss);
                this._netWin.dRx += tRx;
                this._netWin.dLost += windowLoss - previousLoss;
                this._netWin.maxJitterMs = Math.max(this._netWin.maxJitterMs, Math.round(r.jitter * 1000));
              }
              this._netWin.dJbCount += tJbCount;
              this._netWin.dJbDelay += tJbDelay;
              this._netWin.dTotalSamples += tTotalSamples;
              this._netWin.dConcealed += tConcealed;
              this._prevAudioTracks.set(key, { rx, lost, jbDelay, jbCount, concealed, totalSamples, packetSample });
            }
          });
          // Keep per-track baseline intact across transient misses/errors; evict only if map exceeds 64 tracks
          if (this._prevAudioTracks.size > 64) {
            for (const k of this._prevAudioTracks.keys()) {
              if (!seenAudioKeys.has(k)) {
                this._prevAudioTracks.delete(k);
                if (this._prevAudioTracks.size <= 64) break;
              }
            }
          }
        } catch {}
      }
      if (gen !== this._statsGen) return;
      let videoPipelineMs = null;
      if (this.videoSubPC && typeof this.videoSubPC.getStats === 'function') {
        try {
          const stats = await this.videoSubPC.getStats();
          if (gen !== this._statsGen) return;
          let bestFrames = -1;
          let vJbDelay = 0;
          let vJbCount = 0;
          let vDecTime = 0;
          let vFrames = 0;
          stats.forEach((r) => {
            if (r.type === 'inbound-rtp' && r.kind === 'video') {
              rxPackets += r.packetsReceived || 0;
              packetsLost += Math.max(0, r.packetsLost || 0);
              rxBytes += r.bytesReceived || 0;
              const frames = r.framesDecoded || 0;
              if (frames > bestFrames && (r.packetsReceived || 0) > 0) {
                bestFrames = frames;
                vJbDelay = typeof r.jitterBufferDelay === 'number' ? r.jitterBufferDelay : 0;
                vJbCount = typeof r.jitterBufferEmittedCount === 'number' ? r.jitterBufferEmittedCount : 0;
                vDecTime = typeof r.totalDecodeTime === 'number' ? r.totalDecodeTime : 0;
                vFrames = frames;
              }
            }
          });
          if (bestFrames >= 0) {
            const dJbCountV = vJbCount - this._prevVidStats.jbCount;
            const dJbDelayV = vJbDelay - this._prevVidStats.jbDelay;
            const dFrames = vFrames - this._prevVidStats.framesDecoded;
            const dDec = vDecTime - this._prevVidStats.decodeTime;
            const jbMs = dJbCountV > 0 && dJbDelayV >= 0
              ? (dJbDelayV / dJbCountV) * 1000
              : (vJbCount > 0 ? (vJbDelay / vJbCount) * 1000 : 0);
            const decMs = dFrames > 0 && dDec >= 0
              ? (dDec / dFrames) * 1000
              : (vFrames > 0 ? (vDecTime / vFrames) * 1000 : 0);
            if (jbMs > 0 || decMs > 0) {
              videoPipelineMs = Math.round(jbMs + decMs);
            }
            this._prevVidStats = { jbDelay: vJbDelay, jbCount: vJbCount, decodeTime: vDecTime, framesDecoded: vFrames };
          }
        } catch {}
      }
      if (gen !== this._statsGen) return;
      this._syncScreenAudioPlayoutDelay(videoPipelineMs);
      for (const txPc of [this.publishPC, this.cameraPC, this.screenPC, this.musicPC]) {
        if (!txPc || typeof txPc.getStats !== 'function') continue;
        try {
          const stats = await txPc.getStats();
          if (gen !== this._statsGen) return;
          if (txPc === this.publishPC) {
            const pair = this._extractPairTelemetry(stats);
            publishRttMs = pair.rttMs;
            publishPath = pair.icePath;
          }
          stats.forEach((r) => {
            if (r.type === 'outbound-rtp') {
              txPackets += r.packetsSent || 0;
              txBytes += r.bytesSent || 0;
            }
          });
        } catch {}
      }
      if (gen !== this._statsGen) return;

      const now = Date.now();
      this._statsWindow.push({ ts: now, rxPackets, packetsLost, rxBytes, txBytes });
      while (this._statsWindow.length > 1 && now - this._statsWindow[0].ts > 3400) {
        this._statsWindow.shift();
      }
      const base = this._statsWindow[0];
      const dtSec = base && now > base.ts ? (now - base.ts) / 1000 : 0;
      const dRx = base ? Math.max(0, rxPackets - base.rxPackets) : 0;
      const dLost = base ? Math.max(0, packetsLost - base.packetsLost) : 0;
      const lossPct =
        dRx + dLost > 0 ? Math.min(100, Math.round((dLost / (dRx + dLost)) * 1000) / 10) : 0;
      const downKbps =
        dtSec >= 0.4 && base ? Math.max(0, Math.round(((rxBytes - base.rxBytes) * 8) / (dtSec * 1000))) : 0;
      const upKbps =
        dtSec >= 0.4 && base ? Math.max(0, Math.round(((txBytes - base.txBytes) * 8) / (dtSec * 1000))) : 0;

      const rttMs =
        listenRttMs != null && publishRttMs != null
          ? Math.max(listenRttMs, publishRttMs)
          : listenRttMs ?? publishRttMs;

      const networkQuality =
        (rttMs != null && rttMs >= 280) || lossPct >= 6
          ? 'poor'
          : (rttMs != null && rttMs >= 160) || lossPct >= 2.5
            ? 'fair'
            : (rttMs != null && rttMs >= 90) || lossPct >= 1
              ? 'good'
              : 'excellent';

      let jbDelayMs = 0;
      if (dJbCount > 0 && dJbDelay >= 0) {
        jbDelayMs = Math.round((dJbDelay / dJbCount) * 1000);
      } else if (fallbackJbCount > 0) {
        jbDelayMs = Math.round((fallbackJbDelay / fallbackJbCount) * 1000);
      }
      let concealmentPct = 0;
      if (dTotalSamples > 0 && dConcealed >= 0) {
        concealmentPct = Math.min(100, Math.round((dConcealed / dTotalSamples) * 1000) / 10);
      }

      // Report client-observed WebRTC audio telemetry over full 8-tick (~3.2s) window.
      // Only include audio loss/jitter/JB/PLC when the window actually received new audio samples
      // so server RTCP RR fallback is never masked by fake 0/0 defaults.
      if (!this.eventsDC || this.eventsDC.readyState !== 'open' || typeof this.eventsDC.send !== 'function') {
        this._netStatsTicks = 0;
        this._netWin = emptyAudioWindow();
      } else if (++this._netStatsTicks >= 8) {
        this._netStatsTicks = 0;
        const win = this._netWin;
        this._netWin = emptyAudioWindow();
        const hasNetAudioWindow = win.dRx + win.dLost > 0;
        const repLossPct =
          win.dRx + win.dLost > 0 ? Math.min(100, Math.round((win.dLost / (win.dRx + win.dLost)) * 1000) / 10) : 0;
        const netJbDelayMs =
          win.dJbCount > 0 && win.dJbDelay >= 0 ? Math.round((win.dJbDelay / win.dJbCount) * 1000) : 0;
        const netConcealmentPct =
          win.dTotalSamples > 0 && win.dConcealed >= 0
            ? Math.min(100, Math.round((win.dConcealed / win.dTotalSamples) * 1000) / 10)
            : 0;
        const dcPayload = {
          type: 'net_stats',
          listen_rtt_ms: typeof listenRttMs === 'number' ? listenRttMs : 0,
          publish_rtt_ms: typeof publishRttMs === 'number' ? publishRttMs : 0,
          has_audio_stats: hasNetAudioWindow,
          ice_path: listenPath || publishPath || '',
        };
        if (hasNetAudioWindow) {
          dcPayload.loss_pct = repLossPct;
          dcPayload.jitter_ms = win.maxJitterMs || 0;
        }
        if (win.dJbCount > 0) dcPayload.jb_delay_ms = netJbDelayMs;
        if (win.dTotalSamples > 0) dcPayload.concealment_pct = netConcealmentPct;
        try {
          this.eventsDC.send(JSON.stringify(dcPayload));
        } catch {}
      }

      const remoteLevels = {};
      for (const [slot, entry] of this._remoteAnalysers.entries()) {
        remoteLevels[slot] = this._readLevel(entry);
      }
      const micLevel = this.micMuted ? 0 : this._readLevel(this._micAnalyser);
      this._emit('stats', {
        rxPackets,
        txPackets,
        packetsLost,
        lossPct,
        upKbps,
        downKbps,
        rttMs,
        networkQuality,
        jitterMs,
        jbDelayMs,
        concealmentPct,
        listenRttMs,
        publishRttMs,
        listenPath,
        publishPath,
        micLevel,
        remoteLevels,
        listenState: this.listenPC ? this.listenPC.connectionState : 'closed',
        publishState: this.publishPC ? this.publishPC.connectionState : 'idle',
        videoState: this.videoSubPC ? this.videoSubPC.connectionState : 'idle',
      });
      } finally {
        if (gen === this._statsGen) {
          this._statsInflight = false;
        }
      }
    }, 400);
  }

  async leave() {
    this._leaving = true;
    this.eventsDC = null;
    this.videoSubscribed = false;
    this._clearAllDisconnectTimers();
    this._unbindNetworkOnlineListener();
    if (this._statsTimer) {
      clearInterval(this._statsTimer);
      this._statsTimer = null;
    }

    // Best-effort non-blocking unpublish so TyTalk SFU immediately drops our tracks for peers (<100ms)
    const wasMic = this.speaking;
    const wasMusic = this.musicActive;
    const wasCamera = this.cameraActive;
    const wasScreen = this.screenActive;
    const fireUnpublish = (path, sourceKind) => {
      if (!this.baseUrl || !this.roomToken) return;
      try {
        void this._fetch(`${this.baseUrl}${path}`, {
          method: 'POST',
          keepalive: true,
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${this.roomToken}`,
          },
          body: JSON.stringify({ source_kind: sourceKind }),
        }).catch(() => {});
      } catch {}
    };
    if (wasMic) fireUnpublish('/api/v1/media/unpublish', 'mic');
    if (wasMusic) fireUnpublish('/api/v1/media/unpublish', 'music');
    if (wasCamera) fireUnpublish('/api/v1/media/video/unpublish', 'camera');
    if (wasScreen) fireUnpublish('/api/v1/media/video/unpublish', 'screen');

    this._cleanupPublish();
    this._cleanupMusic();
    this._cleanupCamera();
    this._cleanupScreen();
    if (this.videoSubPC) {
      try { this.videoSubPC.close(); } catch {}
      this.videoSubPC = null;
    }
    if (this.listenPC) {
      try { this.listenPC.close(); } catch {}
      this.listenPC = null;
    }
    for (const el of this._audioEls) {
      try { el.srcObject = null; el.remove(); } catch {}
    }
    this._audioEls = [];
    this._remoteAudioBySlot.clear();
    this._remoteAudioReceivers.clear();
    this._appliedPlayoutDelayMs.clear();
    this._statsGen += 1;
    this._statsInflight = false;
    this._prevAudioTracks.clear();
    this._netStatsTicks = 0;
    this._netWin = emptyAudioWindow();
    this._remoteAnalysers.clear();
    this._remoteVideoStreams.clear();
    if (this._audioCtx) {
      // Never await AudioContext.close() synchronously — Android WebView can hang indefinitely on suspended contexts!
      const ctxToClose = this._audioCtx;
      this._audioCtx = null;
      try {
        void ctxToClose.close().catch(() => {});
      } catch {}
    }
    this._joined = false;
    this.listenNodeId = '';
    this.listenRegion = '';
    this._rerouteTargetRegion = '';
    this._emit('disconnected', {});
  }
}
