import { busyCallLabel, ringingLabel } from '../lib/call-availability';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Crown,
  LayoutGrid,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  MonitorOff,
  PhoneOff,
  QrCode,
  ShieldCheck,
  UserPlus,
  Users,
  Video,
  VideoOff,
  Volume2,
  Wifi,
  X,
} from 'lucide-react';
import { invokePluginAction } from '../api';
import { resolveApiUrl } from '../lib/server-connection';
import { useI18n } from '../i18n';
import { MeetingShareModal } from './MeetingShareModal';
import { ScreenSharePending } from './ScreenSharePickerModal';
import {
  activateAndroidAudioRoute,
  deactivateAndroidAudioRoute,
  hasAndroidNativeAudioRoute,
  setAndroidAudioRoute,
  subscribeAndroidAudioRoute,
  type AndroidAudioRouteState,
} from '../lib/android-audio-route';
import {
  hasAndroidNativeScreenShare,
  setActiveAndroidScreenAudioGain,
  startAndroidNativeScreenShare,
  type ScreenShareQualityMode,
} from '../lib/android-screen-share';
import { unlockAudioGesture } from '../lib/call-ringtone';
import {
  listDesktopScreenSources,
  requestDesktopScreenPermission,
  setActiveDesktopScreenAudioGain,
  startDesktopNativeScreenShare,
  type DesktopScreenSource,
} from '../lib/desktop-screen-share';
import {
  classifyMediaError,
  stopStreamTracks,
  type PreCapturedMediaResult,
} from '../lib/media-permissions';
import { subscribeRealtimeEvent } from '../lib/realtime-sync';
import { claimGestureCapture } from '../lib/tytalk-recovery';
import {
  WebRtcP2pMesh,
  type P2pCandidateType,
  type P2pIceServerConfig,
  type P2pNetLevel,
  type P2pRemoteMediaSnapshot,
  type P2pSignalEnvelope,
} from '../lib/webrtc-p2p-mesh';

export interface P2pPeerSummary {
  userId: string;
  displayName: string;
  username: string;
  isHost: boolean;
  joinedAt: number;
  lastSeenAt: number;
  micOn: boolean;
  cameraOn: boolean;
  screenOn: boolean;
  networkQuality?: {
    level: P2pNetLevel;
    rttMs?: number;
    lossPct?: number;
    candidateType?: P2pCandidateType;
    updatedAt: number;
  };
}

export interface P2pJoinSession {
  providerPluginId: 'official.rtc-p2p';
  meetingId: string;
  roomId: string;
  roomName: string;
  channelId?: string | null;
  mode?: 'call' | 'meeting';
  callType?: 'audio' | 'video';
  joinSource?: 'caller' | 'callee_accept' | 'meeting_join';
  initialMic?: 'on' | 'off';
  initialCamera?: 'on' | 'off';
  selfUserId: string;
  selfDisplayName: string;
  selfUsername?: string;
  hostId: string;
  hostName: string;
  isHost: boolean;
  shareToken?: string | null;
  publicJoinEnabled?: boolean;
  maxMeshPeers?: number;
  iceServers: P2pIceServerConfig[];
  peers: P2pPeerSummary[];
  pendingInvites?: Array<{
    inviteId: string;
    calleeId: string;
    calleeName: string;
    status: string;
  }>;
  preAcquiredMicPromise?: Promise<PreCapturedMediaResult>;
  preAcquiredCamPromise?: Promise<PreCapturedMediaResult>;
}

interface OrgCandidate {
  id: string;
  username: string;
  displayName: string;
  role?: string;
}

const AVATAR_GRADIENTS = [
  'from-indigo-500 to-violet-600',
  'from-emerald-500 to-teal-600',
  'from-sky-500 to-blue-600',
  'from-amber-500 to-orange-600',
  'from-rose-500 to-pink-600',
  'from-fuchsia-500 to-purple-600',
];

function avatarGradientFor(key: string): string {
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return AVATAR_GRADIENTS[hash % AVATAR_GRADIENTS.length] ?? AVATAR_GRADIENTS[0]!;
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function candidateBadgeLabel(type: P2pCandidateType | undefined, l: (zh: string, en: string) => string): string {
  switch (type) {
    case 'host':
      return l('局域网直连', 'LAN Direct');
    case 'srflx':
    case 'prflx':
      return l('P2P 直连', 'P2P Direct');
    case 'relay':
      return l('TURN 中继', 'TURN Relay');
    default:
      return l('WebRTC P2P', 'WebRTC P2P');
  }
}

function netColor(level: P2pNetLevel | undefined): string {
  switch (level) {
    case 'excellent':
      return 'text-emerald-400';
    case 'good':
      return 'text-lime-400';
    case 'fair':
      return 'text-amber-400';
    case 'poor':
      return 'text-rose-400';
    default:
      return 'text-slate-400';
  }
}

function MediaVideo({
  stream,
  muted,
  mirror,
  contain,
  className,
}: {
  stream: MediaStream | null;
  muted?: boolean;
  mirror?: boolean;
  contain?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    if (stream) {
      void el.play().catch(() => {});
    }
  }, [stream]);

  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted={Boolean(muted)}
      className={`${contain ? 'object-contain bg-black' : 'object-cover'} ${
        mirror ? '-scale-x-100' : ''
      } ${className ?? 'w-full h-full'}`}
    />
  );
}

function RemoteAudioPlayer({ stream }: { stream: MediaStream | null }) {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    if (stream) {
      void el.play().catch(() => {});
    }
  }, [stream]);
  return <audio ref={ref} autoPlay playsInline className="hidden" />;
}

export function P2pRoomPanel({
  session,
  guestAccess,
  onClose,
  onToast,
}: {
  session: P2pJoinSession;
  guestAccess?: {
    shareToken: string;
    guestId: string;
    displayName: string;
  } | null;
  onClose: () => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l } = useI18n();
  const isGuestMode = Boolean(guestAccess);
  const [minimized, setMinimized] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [peers, setPeers] = useState<P2pPeerSummary[]>(() => session.peers ?? []);
  const [remoteMedia, setRemoteMedia] = useState<Map<string, P2pRemoteMediaSnapshot>>(
    () => new Map()
  );
  const [micOn, setMicOn] = useState(session.initialMic === 'on');
  const [cameraOn, setCameraOn] = useState(session.initialCamera === 'on');
  const [screenOn, setScreenOn] = useState(false);
  const [screenStarting, setScreenStarting] = useState(false);
  const [localCamStream, setLocalCamStream] = useState<MediaStream | null>(null);
  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null);
  const [mediaBanner, setMediaBanner] = useState<string | null>(null);
  const [showParticipants, setShowParticipants] = useState(false);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [shareTokenState, setShareTokenState] = useState<string | null>(
    session.shareToken ?? guestAccess?.shareToken ?? null
  );
  const [publicJoinEnabledState, setPublicJoinEnabledState] = useState<boolean>(
    session.publicJoinEnabled !== false
  );
  const [candidates, setCandidates] = useState<OrgCandidate[]>([]);
  const [selectedInviteIds, setSelectedInviteIds] = useState<string[]>([]);
  const [inviting, setInviting] = useState(false);
  const [pendingInvites, setPendingInvites] = useState(session.pendingInvites ?? []);
  const [localNet, setLocalNet] = useState<{
    level: P2pNetLevel;
    rttMs?: number;
    lossPct?: number;
    candidateType: P2pCandidateType;
  }>({ level: 'unknown', candidateType: 'unknown' });
  const [layoutMode, setLayoutMode] = useState<'auto' | 'grid'>('auto');

  // Desktop & Android Screen Share Picker state
  const [desktopPickerOpen, setDesktopPickerOpen] = useState(false);
  const [desktopSources, setDesktopSources] = useState<DesktopScreenSource[]>([]);
  const [desktopSupportsAudio, setDesktopSupportsAudio] = useState(false);
  const [shareQuality, setShareQuality] = useState<ScreenShareQualityMode>('document');
  const [shareAudio, setShareAudio] = useState(true);
  const [shareAudioGain, setShareAudioGain] = useState(0.5);
  const [androidPickerOpen, setAndroidPickerOpen] = useState(false);
  const [androidAudioRoute, setAndroidAudioRouteState] = useState<AndroidAudioRouteState | null>(null);

  const meshRef = useRef<WebRtcP2pMesh | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenAudioRef = useRef<MediaStream | null>(null);
  const screenStopFnRef = useRef<(() => Promise<void>) | null>(null);
  const pendingCapturesRef = useRef<{ mic: () => void; camera: () => void } | null>(null);
  const releaseMediaRef = useRef<(() => void) | null>(null);
  const closingRef = useRef(false);
  const micOnRef = useRef(micOn);
  const camOnRef = useRef(cameraOn);
  const screenOnRef = useRef(screenOn);
  micOnRef.current = micOn;
  camOnRef.current = cameraOn;
  screenOnRef.current = screenOn;

  const postPublicGuestApi = useCallback(
    async <T,>(suffix: string, payload: Record<string, unknown>, keepalive = false): Promise<T> => {
      if (!guestAccess) throw new Error('Missing guest access context');
      const url = resolveApiUrl(
        `/api/meet/public/${encodeURIComponent(guestAccess.shareToken)}/${suffix}`
      );
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestId: guestAccess.guestId, ...payload }),
        keepalive,
      });
      const data = (await res.json().catch(() => ({}))) as T;
      return data;
    },
    [guestAccess]
  );

  const reportMediaState = useCallback(
    (next: { micOn?: boolean; cameraOn?: boolean; screenOn?: boolean }) => {
      const payload = {
        micOn: next.micOn ?? micOnRef.current,
        cameraOn: next.cameraOn ?? camOnRef.current,
        screenOn: next.screenOn ?? screenOnRef.current,
      };
      if (guestAccess) {
        void postPublicGuestApi('media-state', payload).catch(() => {});
        return;
      }
      void invokePluginAction('official.rtc-p2p', 'report_media_state', {
        meetingId: session.meetingId,
        ...payload,
      }).catch(() => {});
    },
    [session.meetingId, guestAccess, postPublicGuestApi]
  );

  // Elapsed timer
  useEffect(() => {
    const t = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, []);

  // Android native audio routing
  useEffect(() => {
    if (!hasAndroidNativeAudioRoute()) return;
    const unsub = subscribeAndroidAudioRoute((st) => setAndroidAudioRouteState(st));
    void activateAndroidAudioRoute(
      'communication',
      session.callType === 'video' ? 'speaker' : 'auto'
    ).catch(() => {});
    return () => {
      unsub();
      void deactivateAndroidAudioRoute().catch(() => {});
    };
  }, [session.callType]);

  // Main WebRTC P2P Mesh + Direct Realtime Signaling subscription (zero event coalescing!)
  useEffect(() => {
    closingRef.current = false;
    setScreenStarting(false);
    unlockAudioGesture();

    const mesh = new WebRtcP2pMesh({
      selfUserId: session.selfUserId,
      iceServers: session.iceServers,
      sendSignal: async (toUserId, kind, data) => {
        if (closingRef.current) return;
        if (guestAccess) {
          await postPublicGuestApi('signal', { toUserId, kind, data });
          return;
        }
        await invokePluginAction('official.rtc-p2p', 'send_signal', {
          meetingId: session.meetingId,
          toUserId,
          kind,
          data,
        });
      },
      onRemoteUpdate: (snapshots) => {
        setRemoteMedia(new Map(snapshots));
      },
      onLocalStats: (summary) => {
        setLocalNet(summary);
        if (guestAccess) {
          void postPublicGuestApi('network-quality', {
            level: summary.level,
            rttMs: summary.rttMs,
            lossPct: summary.lossPct,
            candidateType: summary.candidateType,
          }).catch(() => {});
          return;
        }
        void invokePluginAction('official.rtc-p2p', 'report_network_quality', {
          meetingId: session.meetingId,
          level: summary.level,
          rttMs: summary.rttMs,
          lossPct: summary.lossPct,
          candidateType: summary.candidateType,
        }).catch(() => {});
      },
    });
    meshRef.current = mesh;
    const isCurrent = () => !closingRef.current && meshRef.current === mesh;

    // Keep latest peers in a ref so we NEVER call mesh.syncPeers inside a React state updater
    let latestPeers: P2pPeerSummary[] = session.peers ?? [];
    let lastSignalSeq = 0;
    let drainingSignals = false;
    const mountedAt = Date.now();

    const drainSignals = async () => {
      if (!isCurrent() || drainingSignals) return;
      drainingSignals = true;
      try {
        const result = guestAccess
          ? await postPublicGuestApi<{
              ok?: boolean;
              ended?: boolean;
              signals?: P2pSignalEnvelope[];
              latestSeq?: number;
              peers?: P2pPeerSummary[];
            }>('drain-signals', { afterSeq: lastSignalSeq })
          : (
              await invokePluginAction<{
                ok?: boolean;
                ended?: boolean;
                signals?: P2pSignalEnvelope[];
                latestSeq?: number;
                peers?: P2pPeerSummary[];
              }>('official.rtc-p2p', 'drain_signals', {
                meetingId: session.meetingId,
                afterSeq: lastSignalSeq,
              })
            ).result;
        if (!isCurrent()) return;
        if (result.ended) {
          onToast(l('通话或房间已结束', 'Call / room ended'));
          onClose();
          return;
        }
        if (typeof result.latestSeq === 'number' && result.latestSeq > lastSignalSeq) {
          lastSignalSeq = result.latestSeq;
        }
        if (Array.isArray(result.peers) && result.peers.length > 0) {
          latestPeers = result.peers;
          setPeers(result.peers);
          mesh.syncPeers(result.peers.map((x) => x.userId));
        }
        for (const sig of result.signals ?? []) {
          void mesh.handleSignal(sig);
        }
      } catch {
        // ignore transient drain failures
      } finally {
        drainingSignals = false;
      }
    };

    // Subscribe directly to realtime bus for authenticated org users (zero event coalescing!)
    const unsubRealtime = guestAccess
      ? () => {}
      : subscribeRealtimeEvent((ev) => {
      const p = (ev.payload ?? {}) as Record<string, unknown>;
      if (p.meetingId && p.meetingId !== session.meetingId) return;

      if (ev.topic === 'rtc.p2p.signal') {
        const sig = p as unknown as P2pSignalEnvelope;
        if (typeof sig.signalSeq === 'number' && sig.signalSeq > lastSignalSeq) {
          lastSignalSeq = sig.signalSeq;
        }
        void mesh.handleSignal(sig);
      } else if (ev.topic === 'rtc.p2p.peer_joined' && p.peer) {
        const joined = p.peer as P2pPeerSummary;
        const exists = latestPeers.some((x) => x.userId === joined.userId);
        latestPeers = exists
          ? latestPeers.map((x) => (x.userId === joined.userId ? joined : x))
          : [...latestPeers, joined];
        setPeers(latestPeers);
        mesh.syncPeers(latestPeers.map((x) => x.userId));
        setPendingInvites((prev) => prev.filter((i) => i.calleeId !== joined.userId));
      } else if (ev.topic === 'rtc.p2p.peer_left' && typeof p.userId === 'string') {
        const goneId = p.userId;
        mesh.removePeer(goneId);
        latestPeers = latestPeers.filter((x) => x.userId !== goneId);
        setPeers(latestPeers);
      } else if (ev.topic === 'rtc.p2p.roster' && Array.isArray(p.peers)) {
        const list = p.peers as P2pPeerSummary[];
        latestPeers = list;
        setPeers(list);
        mesh.syncPeers(list.map((x) => x.userId));
      } else if (ev.topic === 'rtc.p2p.media_state' && typeof p.userId === 'string') {
        setPeers((prev) =>
          prev.map((x) =>
            x.userId === p.userId
              ? {
                  ...x,
                  micOn: typeof p.micOn === 'boolean' ? p.micOn : x.micOn,
                  cameraOn: typeof p.cameraOn === 'boolean' ? p.cameraOn : x.cameraOn,
                  screenOn: typeof p.screenOn === 'boolean' ? p.screenOn : x.screenOn,
                }
              : x
          )
        );
      } else if (ev.topic === 'rtc.p2p.network' && typeof p.userId === 'string') {
        setPeers((prev) =>
          prev.map((x) =>
            x.userId === p.userId
              ? { ...x, networkQuality: p.networkQuality as P2pPeerSummary['networkQuality'] }
              : x
          )
        );
      } else if (
        ev.topic === 'rtc.call.answered' ||
        ev.topic === 'rtc.call.declined' ||
        ev.topic === 'rtc.call.missed' ||
        ev.topic === 'rtc.call.cancelled'
      ) {
        if (p.status === 'busy') onToast(busyCallLabel());
        setPendingInvites((prev) => prev.filter((i) => i.calleeId !== p.calleeId));
      }
    });

    // Claim both before awaiting either: the mic prompt may outlive the entire room.
    // An effect replay claims the same promises before the old releases run.
    const mic = claimGestureCapture(session.preAcquiredMicPromise);
    const camera = claimGestureCapture(session.preAcquiredCamPromise);
    pendingCapturesRef.current = { mic: mic.release, camera: camera.release };
    if (session.initialMic !== 'on') mic.release();
    if (session.initialCamera !== 'on') camera.release();

    // Once installed in a room ref, only the room stops the stream.
    const releaseMedia = () => {
      mic.release();
      camera.release();
      stopStreamTracks(micStreamRef.current);
      micStreamRef.current = null;
      stopStreamTracks(camStreamRef.current);
      camStreamRef.current = null;
      stopStreamTracks(screenStreamRef.current);
      screenStreamRef.current = null;
      stopStreamTracks(screenAudioRef.current);
      screenAudioRef.current = null;
      void screenStopFnRef.current?.().catch(() => {});
      screenStopFnRef.current = null;
    };
    releaseMediaRef.current = releaseMedia;

    const startInitialMedia = async (kind: 'microphone' | 'camera') => {
      const isMic = kind === 'microphone';
      const capture = isMic ? mic : camera;
      const ref = isMic ? micStreamRef : camStreamRef;
      const wanted = () => isCurrent() && !ref.current && (isMic ? micOnRef.current : camOnRef.current);
      try {
        let stream = await capture.stream();
        if (!wanted()) return capture.release();
        if (!stream) {
          stream = await navigator.mediaDevices.getUserMedia(isMic ? {
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
            video: false,
          } : {
            audio: false,
            video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24 } },
          });
          if (!wanted()) return stopStreamTracks(stream);
        }
        ref.current = stream;
        capture.handOff();
        if (isMic) {
          setMicOn(true);
          await mesh.setMicStream(stream);
        } else {
          setLocalCamStream(stream);
          setCameraOn(true);
          await mesh.setCameraStream(stream);
        }
      } catch (err) {
        capture.release();
        if (!isCurrent()) return;
        if (isMic) setMicOn(false);
        else setCameraOn(false);
        reportMediaState(isMic ? { micOn: false } : { cameraOn: false });
        const cls = classifyMediaError(err, kind, l);
        setMediaBanner(`${cls.title}：${cls.detail}`);
      }
    };

    void (async () => {
      if (session.initialMic === 'on') await startInitialMedia('microphone');
      if (isCurrent() && session.initialCamera === 'on') await startInitialMedia('camera');
      if (isCurrent()) {
        mesh.syncPeers(latestPeers.map((p) => p.userId));
        void drainSignals();
      }
    })();

    // Signal mailbox drain:
    // - Authenticated org users have real-time WS + 1.2s safety drain while establishing ICE/DTLS
    // - Unauthenticated Chrome guests pull adaptively (650ms during handshake / first 20s, 1.8s steady-state)
    let guestSteadyCounter = 0;
    const signalDrainTimer = setInterval(
      () => {
        if (closingRef.current) return;
        if (guestAccess) {
          const fastPhase = mesh.hasUnconnectedPeers() || Date.now() - mountedAt < 20_000;
          if (fastPhase || ++guestSteadyCounter % 3 === 0) {
            void drainSignals();
          }
          return;
        }
        if (mesh.hasUnconnectedPeers() || Date.now() - mountedAt < 10_000) {
          void drainSignals();
        }
      },
      guestAccess ? 650 : 1200
    );

    // Heartbeat every 15s (keeps presence alive + detects remote meeting end cleanly)
    const hbTimer = setInterval(() => {
      if (closingRef.current) return;
      const hbPromise = guestAccess
        ? postPublicGuestApi<{ ended?: boolean; peers?: P2pPeerSummary[] }>('heartbeat', {})
        : invokePluginAction<{ ended?: boolean; peers?: P2pPeerSummary[] }>(
            'official.rtc-p2p',
            'heartbeat',
            { meetingId: session.meetingId }
          ).then((r) => r.result);
      void hbPromise
        .then((res) => {
          if (closingRef.current || meshRef.current !== mesh) return;
          if (res.ended) {
            onToast(l('通话或房间已结束', 'Call / room ended'));
            onClose();
            return;
          }
          if (Array.isArray(res.peers)) {
            latestPeers = res.peers;
            setPeers(res.peers);
            mesh.syncPeers(res.peers.map((p) => p.userId));
          }
        })
        .catch(() => {});
    }, 15_000);

    const handleGuestPageHide = () => {
      if (!guestAccess || closingRef.current) return;
      closingRef.current = true;
      releaseMedia();
      void postPublicGuestApi('leave', {}, true).catch(() => {});
    };
    if (guestAccess) {
      window.addEventListener('pagehide', handleGuestPageHide);
    }

    return () => {
      if (guestAccess) {
        window.removeEventListener('pagehide', handleGuestPageHide);
      }
      closingRef.current = true;
      clearInterval(signalDrainTimer);
      clearInterval(hbTimer);
      unsubRealtime();
      releaseMedia();
      pendingCapturesRef.current = null;
      releaseMediaRef.current = null;
      mesh.close();
      meshRef.current = null;
    };
  }, [session.meetingId]);

  const handleToggleMic = async () => {
    const mesh = meshRef.current;
    if (!mesh || closingRef.current) return;
    setMediaBanner(null);
    if (micOn) {
      pendingCapturesRef.current?.mic();
      if (micStreamRef.current) {
        for (const t of micStreamRef.current.getAudioTracks()) t.enabled = false;
      }
      setMicOn(false);
      reportMediaState({ micOn: false });
      return;
    }

    try {
      const existing = micStreamRef.current;
      const liveTrack = existing?.getAudioTracks().find((t) => t.readyState === 'live');
      if (liveTrack) {
        liveTrack.enabled = true;
      } else {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        });
        if (closingRef.current || meshRef.current !== mesh || micStreamRef.current !== existing) {
          stopStreamTracks(stream);
          return;
        }
        micStreamRef.current = stream;
        await mesh.setMicStream(stream);
        if (closingRef.current || meshRef.current !== mesh) return;
      }
      setMicOn(true);
      reportMediaState({ micOn: true });
    } catch (err) {
      const cls = classifyMediaError(err, 'microphone', l);
      setMediaBanner(`${cls.title}：${cls.detail}`);
    }
  };

  const handleToggleCamera = async () => {
    const mesh = meshRef.current;
    if (!mesh || closingRef.current) return;
    setMediaBanner(null);
    if (cameraOn) {
      pendingCapturesRef.current?.camera();
      stopStreamTracks(camStreamRef.current);
      camStreamRef.current = null;
      setLocalCamStream(null);
      setCameraOn(false);
      await meshRef.current?.setCameraStream(null);
      reportMediaState({ cameraOn: false });
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24 } },
      });
      if (closingRef.current || meshRef.current !== mesh || camStreamRef.current) {
        stopStreamTracks(stream);
        return;
      }
      camStreamRef.current = stream;
      setLocalCamStream(stream);
      setCameraOn(true);
      await mesh.setCameraStream(stream);
      if (closingRef.current || meshRef.current !== mesh) return;
      reportMediaState({ cameraOn: true });
    } catch (err) {
      const cls = classifyMediaError(err, 'camera', l);
      setMediaBanner(`${cls.title}：${cls.detail}`);
    }
  };

  const stopScreenShare = async () => {
    const mesh = meshRef.current;
    const stopFn = screenStopFnRef.current;
    screenStopFnRef.current = null;
    void stopFn?.().catch(() => {});
    stopStreamTracks(screenStreamRef.current);
    stopStreamTracks(screenAudioRef.current);
    screenStreamRef.current = null;
    screenAudioRef.current = null;
    setLocalScreenStream(null);
    setScreenOn(false);
    await mesh?.setScreenShareStreams(null, null);
    if (closingRef.current || meshRef.current !== mesh) return;
    reportMediaState({ screenOn: false });
  };

  const startWebScreenShare = async (mesh: WebRtcP2pMesh) => {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      setMediaBanner(l('当前环境不支持浏览器屏幕共享', 'Screen sharing is not supported in this browser'));
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: shareQuality === 'video' ? 24 : 15 },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: shareAudio,
      });
      if (closingRef.current || meshRef.current !== mesh) {
        stopStreamTracks(stream);
        return;
      }
      const vTrack = stream.getVideoTracks()[0];
      if (vTrack) {
        try {
          (vTrack as MediaStreamTrack & { contentHint?: string }).contentHint =
            shareQuality === 'video' ? 'motion' : 'detail';
        } catch {
          // ignore
        }
        vTrack.onended = () => {
          if (screenStreamRef.current === stream) void stopScreenShare();
        };
      }
      screenStreamRef.current = stream;
      setLocalScreenStream(stream);
      setScreenOn(true);
      await mesh.setScreenShareStreams(stream, null);
      if (screenStreamRef.current === stream) reportMediaState({ screenOn: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/cancel|abort|denied/i.test(msg)) {
        setMediaBanner(msg);
      }
    }
  };

  const handleClickScreenShare = async () => {
    const mesh = meshRef.current;
    if (!mesh || closingRef.current || screenStarting) return;
    setMediaBanner(null);
    if (screenOn) {
      await stopScreenShare();
      return;
    }

    // 1. Android Native MediaProjection
    if (hasAndroidNativeScreenShare()) {
      setAndroidPickerOpen(true);
      return;
    }

    setScreenStarting(true);
    const isCurrent = () => !closingRef.current && meshRef.current === mesh;
    try {
      let desktop = await listDesktopScreenSources();
      if (!isCurrent()) return;
      if (!desktop.supported) {
        await startWebScreenShare(mesh);
        return;
      }
      if (!desktop.hasPermission) {
        await requestDesktopScreenPermission();
        if (!isCurrent()) return;
        desktop = await listDesktopScreenSources();
        if (!isCurrent()) return;
        if (!desktop.hasPermission) {
          setMediaBanner(
            l(
              '请先在 macOS 系统设置 → 隐私与安全性 → 录屏与系统录音 中授权 NebulaLoom',
              'Grant Screen Recording permission to NebulaLoom in macOS System Settings'
            )
          );
          return;
        }
      }
      setDesktopSources(desktop.sources);
      setDesktopSupportsAudio(desktop.supportsSystemAudio);
      setDesktopPickerOpen(true);
    } finally {
      if (isCurrent()) setScreenStarting(false);
    }
  };

  const handleStartNativeShare = async (source?: DesktopScreenSource) => {
    const mesh = meshRef.current;
    if (!mesh || closingRef.current || screenStarting || screenStreamRef.current) return;
    setDesktopPickerOpen(false);
    setAndroidPickerOpen(false);
    setScreenStarting(true);
    const isCurrent = () => !closingRef.current && meshRef.current === mesh;
    const controller = new AbortController();
    if (!source) screenStopFnRef.current = async () => controller.abort();
    try {
      let stopped = false;
      const options = {
        mode: shareQuality,
        shareAudio: shareAudio && (!source || desktopSupportsAudio),
        onStopped: () => {
          stopped = true;
          if (isCurrent()) void stopScreenShare();
        },
      };
      const s = source
        ? await startDesktopNativeScreenShare({ ...options, source })
        : await startAndroidNativeScreenShare({ ...options, signal: controller.signal });
      if (!isCurrent() || stopped) {
        await s.stop().catch(() => {});
        return;
      }
      if (source) setActiveDesktopScreenAudioGain(shareAudioGain);
      else setActiveAndroidScreenAudioGain(shareAudioGain);
      screenStreamRef.current = s.stream;
      screenAudioRef.current = s.audioStream ?? null;
      screenStopFnRef.current = s.stop;
      setLocalScreenStream(s.stream);
      setScreenOn(true);
      await mesh.setScreenShareStreams(s.stream, s.audioStream ?? null);
      if (screenStreamRef.current === s.stream) reportMediaState({ screenOn: true });
    } catch (err) {
      if (isCurrent()) setMediaBanner(err instanceof Error ? err.message : String(err));
    } finally {
      if (isCurrent()) setScreenStarting(false);
    }
  };

  const handleOpenInvite = async () => {
    setShowInviteModal(true);
    try {
      const res = await invokePluginAction<{ users: OrgCandidate[] }>('official.im', 'list_candidates');
      setCandidates(res.result.users ?? []);
    } catch {
      // ignore
    }
  };

  const handleSendInvites = async () => {
    if (selectedInviteIds.length === 0) return;
    setInviting(true);
    try {
      const res = await invokePluginAction<{
        invites: Array<{ inviteId: string; calleeId: string; calleeName: string; status: string }>;
        busyUserIds?: string[];
      }>('official.rtc-p2p', 'invite_call', {
        meetingId: session.meetingId,
        calleeIds: selectedInviteIds,
      });
      const added = res.result.invites ?? [];
      setPendingInvites((prev) => [...prev, ...added]);
      setSelectedInviteIds([]);
      setShowInviteModal(false);
      onToast(ringingLabel(added.map(i => i.calleeName), res.result.busyUserIds?.length));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setInviting(false);
    }
  };

  const handleLeave = async (endForAll = false) => {
    closingRef.current = true;
    releaseMediaRef.current?.();
    try {
      if (guestAccess) {
        await postPublicGuestApi('leave', {}, true);
      } else if (endForAll && session.isHost) {
        await invokePluginAction('official.rtc-p2p', 'end_meeting', {
          meetingId: session.meetingId,
        });
      } else {
        await invokePluginAction('official.rtc-p2p', 'leave_meeting', {
          meetingId: session.meetingId,
        });
      }
    } catch {
      // Always close local UI even on network hiccup
    } finally {
      onClose();
    }
  };

  // Build unified participant list (self + remote peers)
  const participantViews = useMemo(() => {
    const map = new Map<
      string,
      {
        userId: string;
        displayName: string;
        isSelf: boolean;
        isHost: boolean;
        micOn: boolean;
        cameraOn: boolean;
        screenOn: boolean;
        cameraStream: MediaStream | null;
        screenStream: MediaStream | null;
        audioStream: MediaStream | null;
        connectionState: string;
        netLevel: P2pNetLevel;
        rttMs?: number;
        lossPct?: number;
        candidateType: P2pCandidateType;
      }
    >();

    map.set(session.selfUserId, {
      userId: session.selfUserId,
      displayName: session.selfDisplayName,
      isSelf: true,
      isHost: session.isHost,
      micOn,
      cameraOn,
      screenOn,
      cameraStream: localCamStream,
      screenStream: localScreenStream,
      audioStream: null,
      connectionState: 'connected',
      netLevel: localNet.level,
      rttMs: localNet.rttMs,
      lossPct: localNet.lossPct,
      candidateType: localNet.candidateType,
    });

    for (const p of peers) {
      if (p.userId === session.selfUserId) continue;
      const snap = remoteMedia.get(p.userId);
      map.set(p.userId, {
        userId: p.userId,
        displayName: p.displayName,
        isSelf: false,
        isHost: p.isHost,
        micOn: p.micOn,
        cameraOn: p.cameraOn || Boolean(snap?.cameraStream),
        screenOn: p.screenOn || Boolean(snap?.screenStream),
        cameraStream: snap?.cameraStream ?? null,
        screenStream: snap?.screenStream ?? null,
        audioStream: snap?.audioStream ?? null,
        connectionState: snap?.connectionState ?? 'connecting',
        netLevel: snap?.netStats.level ?? p.networkQuality?.level ?? 'unknown',
        rttMs: snap?.netStats.rttMs ?? p.networkQuality?.rttMs,
        lossPct: snap?.netStats.lossPct ?? p.networkQuality?.lossPct,
        candidateType: snap?.netStats.candidateType ?? p.networkQuality?.candidateType ?? 'unknown',
      });
    }
    return Array.from(map.values());
  }, [
    peers,
    remoteMedia,
    session.selfUserId,
    session.selfDisplayName,
    session.isHost,
    micOn,
    cameraOn,
    screenOn,
    localCamStream,
    localScreenStream,
    localNet,
  ]);

  const activeScreenTile = useMemo(
    () => participantViews.find((p) => p.screenStream) ?? null,
    [participantViews]
  );

  // Remote audio players (always mounted even when minimized!)
  const remoteAudioEls = participantViews
    .filter((p) => !p.isSelf && p.audioStream)
    .map((p) => <RemoteAudioPlayer key={`aud_${p.userId}`} stream={p.audioStream} />);

  if (minimized) {
    return (
      <>
        {remoteAudioEls}
        <div className="fixed bottom-20 md:bottom-6 right-4 z-[65] flex items-center gap-3 px-4 py-2.5 rounded-2xl bg-slate-950/95 border border-emerald-500/40 shadow-2xl text-white backdrop-blur-md">
          <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
          <div className="min-w-0">
            <div className="text-xs font-semibold truncate max-w-[160px]">{session.roomName}</div>
            <div className="text-[10px] text-emerald-300">
              P2P · {formatDuration(elapsedSec)} · {participantViews.length} {l('人', '')}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleToggleMic()}
            className={`p-2 rounded-xl cursor-pointer transition ${
              micOn ? 'bg-slate-800 hover:bg-slate-700 text-white' : 'bg-rose-600/90 text-white'
            }`}
          >
            {micOn ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() => setMinimized(false)}
            className="p-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
            title={l('展开通话窗口', 'Expand call')}
          >
            <Maximize2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => void handleLeave(false)}
            className="p-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white cursor-pointer"
            title={l('挂断', 'Hang up')}
          >
            <PhoneOff className="w-4 h-4" />
          </button>
        </div>
      </>
    );
  }

  return (
    <div className="meeting-stage-dark fixed inset-0 z-[65] flex flex-col bg-[#080d1a] text-white select-none">
      {remoteAudioEls}

      {/* Top Header Bar */}
      <div
        className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-800/80 bg-slate-950/90 shrink-0"
        style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[11px] font-medium shrink-0">
            <ShieldCheck className="w-3.5 h-3.5" />
            {candidateBadgeLabel(localNet.candidateType, l)}
          </span>
          <span className="text-xs font-mono text-slate-300 shrink-0">
            {formatDuration(elapsedSec)}
          </span>
          <span className="text-sm font-semibold text-white truncate">{session.roomName}</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {localNet.rttMs !== undefined && (
            <span
              className={`hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 text-[11px] ${netColor(localNet.level)}`}
              title={`RTT ${localNet.rttMs}ms · Loss ${localNet.lossPct ?? 0}%`}
            >
              <Wifi className="w-3.5 h-3.5" />
              {localNet.rttMs}ms
            </span>
          )}
          {androidAudioRoute && (
            <button
              type="button"
              onClick={() =>
                void setAndroidAudioRoute(
                  androidAudioRoute.activeRoute === 'speaker' ? 'earpiece' : 'speaker'
                )
              }
              className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs text-slate-200 cursor-pointer flex items-center gap-1"
            >
              <Volume2 className="w-3.5 h-3.5 text-indigo-300" />
              {androidAudioRoute.activeRoute === 'speaker'
                ? l('扬声器', 'Speaker')
                : l('听筒', 'Earpiece')}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowShareModal(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-xs font-medium text-emerald-300 cursor-pointer"
            title={l('分享 Web 入会链接与二维码', 'Share Chrome link & QR code')}
          >
            <QrCode className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">{l('分享 / 二维码', 'Share / QR')}</span>
          </button>
          <button
            type="button"
            onClick={() => setLayoutMode((m) => (m === 'auto' ? 'grid' : 'auto'))}
            className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs text-slate-200 cursor-pointer"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            {layoutMode === 'auto' ? l('智能视图', 'Auto') : l('宫格视图', 'Grid')}
          </button>
          <button
            type="button"
            onClick={() => setMinimized(true)}
            className="p-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white cursor-pointer"
            title={l('最小化浮窗', 'Minimize')}
          >
            <Minimize2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Diagnostic / Permission Banner */}
      {mediaBanner && (
        <div className="mx-4 mt-3 px-3.5 py-2.5 rounded-xl bg-rose-950/90 border border-rose-500/40 text-rose-200 text-xs flex items-center justify-between gap-3">
          <span>{mediaBanner}</span>
          <button
            type="button"
            onClick={() => setMediaBanner(null)}
            className="p-1 rounded hover:bg-rose-900/70 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* P2P ICE / NAT Diagnostic Banner when remote peer is stalled or failed */}
      {(() => {
        const remoteSnaps = Array.from(remoteMedia.values());
        const failedOrStalled = remoteSnaps.find((s) => {
          const isConn =
            s.connectionState === 'connected' ||
            s.iceConnectionState === 'connected' ||
            s.iceConnectionState === 'completed';
          if (isConn) return false;
          return (
            s.connectionState === 'failed' ||
            s.iceConnectionState === 'failed' ||
            s.iceConnectionState === 'disconnected' ||
            Date.now() - s.createdAt > 9000
          );
        });
        if (!failedOrStalled) return null;
        const hasTurn = (session.iceServers ?? []).some((s) => {
          const list = Array.isArray(s.urls) ? s.urls : [s.urls];
          return list.some((u) => /^turns?:/i.test(String(u)));
        });
        return (
          <div className="mx-4 mt-3 px-3.5 py-2.5 rounded-xl bg-amber-950/85 border border-amber-500/40 text-amber-100 text-xs flex flex-wrap items-center justify-between gap-2">
            <span className="leading-relaxed">
              {hasTurn
                ? l(
                    `P2P 媒体通道尚未建立（ICE: ${failedOrStalled.iceConnectionState}），请检查 TURN 服务器连通性或点击右侧重试。`,
                    `P2P media not connected yet (ICE: ${failedOrStalled.iceConnectionState}). Check TURN reachability or retry.`
                  )
                : l(
                    `P2P 媒体直连超时（ICE: ${failedOrStalled.iceConnectionState}）。跨 4G/5G 蜂窝网或企业对称 NAT 仅靠 STUN 往往无法直连，请点击重试，或在「免费音视频 → ICE / TURN 配置」填入 TURN 中继服务器。`,
                    `P2P direct connection timed out (ICE: ${failedOrStalled.iceConnectionState}). Symmetric NAT / cellular networks require a TURN relay in Free P2P Calls → ICE / TURN settings.`
                  )}
            </span>
            <button
              type="button"
              onClick={() => {
                meshRef.current?.forceIceRestartAll();
                onToast(l('已重新发起 WebRTC ICE 穿透握手…', 'Retrying WebRTC ICE handshake...'));
              }}
              className="px-3 py-1 rounded-lg bg-amber-500/25 hover:bg-amber-500/35 border border-amber-400/40 text-amber-100 font-semibold shrink-0 cursor-pointer"
            >
              {l('重试连接', 'Retry ICE')}
            </button>
          </div>
        );
      })()}

      {/* Main Media Stage */}
      <div className="flex-1 min-h-0 flex overflow-hidden p-3 sm:p-4 gap-3">
        <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-3">
          {/* Active Screen Share Spotlight */}
          {activeScreenTile && layoutMode !== 'grid' ? (
            <>
              <div className="relative flex-1 min-h-0 rounded-2xl overflow-hidden bg-black border border-slate-800 flex items-center justify-center">
                <MediaVideo
                  stream={activeScreenTile.screenStream}
                  muted
                  contain
                  className="w-full h-full"
                />
                <div className="absolute top-3 left-3 px-2.5 py-1 rounded-lg bg-emerald-600/90 text-white text-xs font-medium flex items-center gap-1.5">
                  <Monitor className="w-3.5 h-3.5" />
                  {activeScreenTile.displayName} {l('正在共享屏幕', 'is sharing screen')}
                </div>
                {screenOn && (
                  <div className="absolute top-3 right-3 flex items-center gap-2 px-2.5 py-1 rounded-lg bg-slate-950/85 border border-slate-700 text-xs">
                    <Volume2 className="w-3.5 h-3.5 text-emerald-300" />
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={Math.round(shareAudioGain * 100)}
                      onChange={(e) => {
                        const g = Number(e.target.value) / 100;
                        setShareAudioGain(g);
                        setActiveDesktopScreenAudioGain(g);
                        setActiveAndroidScreenAudioGain(g);
                      }}
                      className="w-20 accent-emerald-400"
                    />
                    <span className="text-[11px] text-slate-300 w-8">
                      {Math.round(shareAudioGain * 100)}%
                    </span>
                  </div>
                )}
              </div>

              {/* Compact Bottom Strip of Participants */}
              <div className="flex items-center gap-2.5 overflow-x-auto pb-1 shrink-0">
                {participantViews.map((p) => (
                  <div
                    key={p.userId}
                    className="relative w-36 h-24 rounded-xl overflow-hidden bg-slate-900 border border-slate-800 shrink-0 flex items-center justify-center"
                  >
                    {p.cameraStream ? (
                      <MediaVideo stream={p.cameraStream} muted mirror={p.isSelf} />
                    ) : (
                      <div
                        className={`keep-white w-10 h-10 rounded-full bg-gradient-to-br ${avatarGradientFor(
                          p.userId
                        )} flex items-center justify-center text-sm font-bold text-white`}
                      >
                        {p.displayName.slice(-2).toUpperCase()}
                      </div>
                    )}
                    <div className="absolute bottom-1.5 left-1.5 right-1.5 flex items-center justify-between gap-1 px-1.5 py-0.5 rounded bg-black/65 text-[10px]">
                      <span className="truncate">
                        {p.displayName}
                        {p.isSelf ? l(' (我)', ' (You)') : ''}
                      </span>
                      {!p.micOn && <MicOff className="w-3 h-3 text-rose-400 shrink-0" />}
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            /* Adaptive Video / Voice Grid */
            <div
              className={`flex-1 min-h-0 grid gap-3 ${
                participantViews.length === 1
                  ? 'grid-cols-1 max-w-2xl mx-auto w-full'
                  : participantViews.length === 2
                    ? 'grid-cols-1 sm:grid-cols-2'
                    : participantViews.length <= 4
                      ? 'grid-cols-2'
                      : 'grid-cols-2 lg:grid-cols-3'
              }`}
            >
              {participantViews.map((p) => (
                <div
                  key={p.userId}
                  className="relative rounded-2xl overflow-hidden bg-slate-900/90 border border-slate-800 flex flex-col items-center justify-center min-h-[180px]"
                >
                  {p.cameraStream ? (
                    <MediaVideo stream={p.cameraStream} muted mirror={p.isSelf} />
                  ) : (
                    <div className="flex flex-col items-center gap-3 p-4">
                      <div
                        className={`keep-white w-20 h-20 rounded-full bg-gradient-to-br ${avatarGradientFor(
                          p.userId
                        )} flex items-center justify-center text-2xl font-bold text-white shadow-xl`}
                      >
                        {p.displayName.slice(-2).toUpperCase()}
                      </div>
                      <div className="text-xs text-slate-400">
                        {p.isSelf
                          ? p.micOn
                            ? l('语音在线 · P2P 加密直连', 'Voice active · P2P encrypted')
                            : l('已静音 · 点击下方麦克风发言', 'Muted · click mic to speak')
                          : p.connectionState === 'connected'
                            ? p.micOn
                              ? l('P2P 已连通 · 语音在线', 'P2P connected · Voice active')
                              : l('P2P 已连通 · 已静音', 'P2P connected · Muted')
                            : l('正在建立 P2P 直连…', 'Establishing P2P link...')}
                      </div>
                    </div>
                  )}

                  {/* Participant Badge Overlay */}
                  <div className="absolute bottom-3 left-3 flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-black/70 backdrop-blur-sm text-xs">
                    {p.micOn ? (
                      <Mic className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <MicOff className="w-3.5 h-3.5 text-rose-400" />
                    )}
                    {p.isHost && <Crown className="w-3.5 h-3.5 text-amber-400" />}
                    <span className="font-medium text-white">
                      {p.displayName}
                      {p.isSelf ? l('（我）', ' (You)') : ''}
                    </span>
                    {p.rttMs !== undefined && (
                      <span className={`text-[10px] ml-1 ${netColor(p.netLevel)}`}>
                        {p.rttMs}ms
                      </span>
                    )}
                  </div>
                </div>
              ))}

              {/* Pending Ringing Invite Tiles */}
              {pendingInvites.map((inv) => (
                <div
                  key={inv.inviteId}
                  className="relative rounded-2xl overflow-hidden bg-slate-900/60 border border-dashed border-indigo-500/40 flex flex-col items-center justify-center min-h-[180px] gap-2.5"
                >
                  <div className="keep-white w-16 h-16 rounded-full bg-indigo-600/30 border border-indigo-400/50 flex items-center justify-center text-lg font-bold text-indigo-200 animate-pulse">
                    {inv.calleeName.slice(-2).toUpperCase()}
                  </div>
                  <div className="text-sm font-medium text-slate-200">{inv.calleeName}</div>
                  <div className="text-xs text-indigo-300 animate-pulse">
                    {l('正在呼叫等待接听…', 'Ringing...')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Participants Side Drawer */}
        {showParticipants && (
          <div className="w-72 shrink-0 rounded-2xl bg-slate-950/95 border border-slate-800 p-4 flex flex-col gap-3 overflow-y-auto">
            <div className="flex items-center justify-between">
              <div className="text-sm font-semibold">
                {l('参会成员', 'Participants')} ({participantViews.length}/
                {session.maxMeshPeers ?? 8})
              </div>
              <button
                type="button"
                onClick={() => setShowParticipants(false)}
                className="p-1 rounded hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2">
              {participantViews.map((p) => (
                <div
                  key={p.userId}
                  className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-slate-900/80 border border-slate-800/70"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-white truncate flex items-center gap-1">
                      {p.displayName}
                      {p.isSelf && <span className="text-slate-400">{l('(我)', '(You)')}</span>}
                      {p.isHost && <Crown className="w-3 h-3 text-amber-400" />}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {candidateBadgeLabel(p.candidateType, l)}
                      {p.rttMs !== undefined ? ` · ${p.rttMs}ms` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {p.micOn ? (
                      <Mic className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <MicOff className="w-3.5 h-3.5 text-rose-400" />
                    )}
                    {p.cameraOn ? (
                      <Video className="w-3.5 h-3.5 text-sky-400" />
                    ) : (
                      <VideoOff className="w-3.5 h-3.5 text-slate-600" />
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Controls Dock — compact 6-column grid on mobile (zero clipping on 320-430px), spacious flex on sm+ */}
      <div
        className="px-2 sm:px-4 py-2.5 sm:py-3.5 border-t border-slate-800/80 bg-slate-950/95 shrink-0"
        style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
      >
        <div className="grid grid-cols-6 gap-1 sm:flex sm:items-center sm:justify-center sm:gap-5 max-w-2xl mx-auto">
          <button
            type="button"
            onClick={() => void handleToggleMic()}
            className="flex flex-col items-center gap-1 cursor-pointer group min-w-0"
          >
            <span
              className={`w-10 h-10 sm:w-12 sm:h-12 rounded-2xl flex items-center justify-center transition ${
                micOn
                  ? 'bg-slate-800 group-hover:bg-slate-700 text-white'
                  : 'bg-rose-600/25 border border-rose-500/50 text-rose-300'
              }`}
            >
              {micOn ? <Mic className="w-4 h-4 sm:w-5 sm:h-5" /> : <MicOff className="w-4 h-4 sm:w-5 sm:h-5" />}
            </span>
            <span className="text-[10px] sm:text-[11px] text-slate-300 truncate max-w-full">
              {micOn ? l('静音', 'Mute') : l('开麦', 'Unmute')}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void handleToggleCamera()}
            className="flex flex-col items-center gap-1 cursor-pointer group min-w-0"
          >
            <span
              className={`w-10 h-10 sm:w-12 sm:h-12 rounded-2xl flex items-center justify-center transition ${
                cameraOn
                  ? 'bg-indigo-600/30 border border-indigo-400/50 text-indigo-200'
                  : 'bg-slate-800 group-hover:bg-slate-700 text-slate-300'
              }`}
            >
              {cameraOn ? <Video className="w-4 h-4 sm:w-5 sm:h-5" /> : <VideoOff className="w-4 h-4 sm:w-5 sm:h-5" />}
            </span>
            <span className="text-[10px] sm:text-[11px] text-slate-300 truncate max-w-full">
              {cameraOn ? l('关视频', 'Stop') : l('视频', 'Cam')}
            </span>
          </button>

          <button
            type="button"
            disabled={screenStarting}
            onClick={() => void handleClickScreenShare()}
            className="flex flex-col items-center gap-1 cursor-pointer group min-w-0"
          >
            <span
              className={`w-10 h-10 sm:w-12 sm:h-12 rounded-2xl flex items-center justify-center transition ${
                screenOn
                  ? 'bg-emerald-600/30 border border-emerald-400/50 text-emerald-300'
                  : 'bg-slate-800 group-hover:bg-slate-700 text-slate-300'
              }`}
            >
              {screenOn ? <MonitorOff className="w-4 h-4 sm:w-5 sm:h-5" /> : <Monitor className="w-4 h-4 sm:w-5 sm:h-5" />}
            </span>
            <span className="text-[10px] sm:text-[11px] text-slate-300 truncate max-w-full">
              {screenOn ? l('停共享', 'Stop') : l('共享', 'Share')}
            </span>
          </button>

          {!isGuestMode ? (
            <button
              type="button"
              onClick={() => void handleOpenInvite()}
              className="flex flex-col items-center gap-1 cursor-pointer group min-w-0"
            >
              <span className="w-10 h-10 sm:w-12 sm:h-12 rounded-2xl bg-slate-800 group-hover:bg-slate-700 text-emerald-300 flex items-center justify-center transition">
                <UserPlus className="w-4 h-4 sm:w-5 sm:h-5" />
              </span>
              <span className="text-[10px] sm:text-[11px] text-slate-300 truncate max-w-full">
                {l('呼叫', 'Invite')}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setShowShareModal(true)}
              className="flex flex-col items-center gap-1 cursor-pointer group min-w-0"
            >
              <span className="w-10 h-10 sm:w-12 sm:h-12 rounded-2xl bg-slate-800 group-hover:bg-slate-700 text-emerald-300 flex items-center justify-center transition">
                <QrCode className="w-4 h-4 sm:w-5 sm:h-5" />
              </span>
              <span className="text-[10px] sm:text-[11px] text-slate-300 truncate max-w-full">
                {l('二维码', 'Share')}
              </span>
            </button>
          )}

          {!isGuestMode && (
            <button
              type="button"
              onClick={() => setShowShareModal(true)}
              className="hidden sm:flex flex-col items-center gap-1 cursor-pointer group min-w-0"
            >
              <span className="w-10 h-10 sm:w-12 sm:h-12 rounded-2xl bg-slate-800 group-hover:bg-slate-700 text-emerald-300 flex items-center justify-center transition">
                <QrCode className="w-4 h-4 sm:w-5 sm:h-5" />
              </span>
              <span className="text-[10px] sm:text-[11px] text-slate-300 truncate max-w-full">
                {l('分享', 'Share')}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowParticipants((s) => !s)}
            className="flex flex-col items-center gap-1 cursor-pointer group min-w-0"
          >
            <span className="relative w-10 h-10 sm:w-12 sm:h-12 rounded-2xl bg-slate-800 group-hover:bg-slate-700 text-slate-200 flex items-center justify-center transition">
              <Users className="w-4 h-4 sm:w-5 sm:h-5" />
              <span className="absolute -top-1 -right-1 px-1.5 py-0.2 rounded-full bg-indigo-500 text-[10px] font-bold text-white">
                {participantViews.length}
              </span>
            </span>
            <span className="text-[10px] sm:text-[11px] text-slate-300 truncate max-w-full">
              {l('成员', 'People')}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void handleLeave(false)}
            className="flex flex-col items-center gap-1 cursor-pointer group min-w-0"
          >
            <span className="keep-white w-11 h-10 sm:w-14 sm:h-12 rounded-2xl bg-rose-600 group-hover:bg-rose-500 text-white flex items-center justify-center shadow-lg shadow-rose-600/30 transition">
              <PhoneOff className="w-4 h-4 sm:w-5 sm:h-5" />
            </span>
            <span className="text-[10px] sm:text-[11px] text-rose-300 font-medium truncate max-w-full">
              {session.mode === 'call' ? l('挂断', 'End') : l('离开', 'Leave')}
            </span>
          </button>

          {session.isHost && session.mode === 'meeting' && (
            <button
              type="button"
              onClick={() => void handleLeave(true)}
              className="col-span-6 sm:col-span-1 mt-1 sm:mt-0 px-3 py-1.5 sm:py-2 rounded-xl bg-rose-950/80 hover:bg-rose-900 border border-rose-500/40 text-xs text-rose-200 cursor-pointer"
            >
              {l('结束全员房间', 'End for All')}
            </button>
          )}
        </div>
      </div>

      {/* Invite Members Modal */}
      {showInviteModal && (
        <div className="fixed inset-0 z-[75] flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-2xl bg-slate-950 border border-slate-800 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="text-sm font-semibold text-white">
                {l('呼叫成员加入免费 P2P 通话', 'Invite Members to Free P2P Call')}
              </div>
              <button
                type="button"
                onClick={() => setShowInviteModal(false)}
                className="p-1 rounded hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-64 overflow-y-auto space-y-1.5">
              {candidates
                .filter((c) => !participantViews.some((p) => p.userId === c.id))
                .map((c) => {
                  const checked = selectedInviteIds.includes(c.id);
                  return (
                    <label
                      key={c.id}
                      className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-900/70 hover:bg-slate-900 cursor-pointer"
                    >
                      <span className="text-xs text-white">
                        {c.displayName} <span className="text-slate-500">@{c.username}</span>
                      </span>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setSelectedInviteIds((prev) =>
                            e.target.checked ? [...prev, c.id] : prev.filter((x) => x !== c.id)
                          )
                        }
                        className="accent-indigo-500"
                      />
                    </label>
                  );
                })}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowInviteModal(false)}
                className="px-3.5 py-2 rounded-xl bg-slate-800 text-xs text-slate-300 cursor-pointer"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={inviting || selectedInviteIds.length === 0}
                onClick={() => void handleSendInvites()}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-xs font-medium text-white cursor-pointer"
              >
                {inviting
                  ? l('呼叫中…', 'Calling...')
                  : l(`发起呼叫 (${selectedInviteIds.length})`, `Ring (${selectedInviteIds.length})`)}
              </button>
            </div>
          </div>
        </div>
      )}

      {screenStarting && <ScreenSharePending />}

      {/* Desktop Native Window/Display Picker Modal */}
      {desktopPickerOpen && (
        <div className="fixed inset-0 z-[75] flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-2xl rounded-2xl bg-slate-950 border border-slate-800 p-5 space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between">
              <div className="text-sm font-semibold text-white">
                {l('选择要共享的窗口或屏幕', 'Choose Window or Display to Share')}
              </div>
              <button
                type="button"
                onClick={() => setDesktopPickerOpen(false)}
                className="p-1 rounded hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex items-center gap-4 flex-wrap text-xs text-slate-300">
              <div className="flex items-center gap-2">
                <span>{l('画质模式：', 'Mode:')}</span>
                <button
                  type="button"
                  onClick={() => setShareQuality('document')}
                  className={`px-2.5 py-1 rounded-lg cursor-pointer ${
                    shareQuality === 'document' ? 'bg-indigo-600 text-white' : 'bg-slate-800'
                  }`}
                >
                  {l('文档清晰', 'Document Crisp')}
                </button>
                <button
                  type="button"
                  onClick={() => setShareQuality('video')}
                  className={`px-2.5 py-1 rounded-lg cursor-pointer ${
                    shareQuality === 'video' ? 'bg-indigo-600 text-white' : 'bg-slate-800'
                  }`}
                >
                  {l('视频流畅', 'Video Smooth')}
                </button>
              </div>
              {desktopSupportsAudio && (
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={shareAudio}
                    onChange={(e) => setShareAudio(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  {l('同时共享电脑声音（默认 50% 音量）', 'Share system audio (50% default)')}
                </label>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 overflow-y-auto pr-1">
              {desktopSources.map((src) => (
                <button
                  key={src.id}
                  type="button"
                  onClick={() => void handleStartNativeShare(src)}
                  className="text-left rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 hover:border-indigo-500/60 p-2.5 space-y-2 cursor-pointer transition"
                >
                  {src.thumbnail ? (
                    <img
                      src={src.thumbnail}
                      alt={src.title}
                      className="w-full h-24 object-contain rounded-lg bg-black"
                    />
                  ) : (
                    <div className="w-full h-24 rounded-lg bg-slate-950 flex items-center justify-center text-slate-500">
                      <Monitor className="w-7 h-7" />
                    </div>
                  )}
                  <div className="text-xs font-medium text-white truncate">{src.title}</div>
                  <div className="text-[10px] text-slate-400 truncate">
                    {src.kind === 'display' ? l('整个屏幕', 'Display') : src.appName} · {src.width}×
                    {src.height}
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Android Native Screen Share Options Modal */}
      {androidPickerOpen && (
        <div className="fixed inset-0 z-[75] flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-slate-950 border border-slate-800 p-5 space-y-4">
            <div className="text-sm font-semibold text-white">
              {l('Android 屏幕共享设置', 'Android Screen Share')}
            </div>
            <div className="space-y-2 text-xs">
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShareQuality('document')}
                  className={`flex-1 py-2 rounded-xl cursor-pointer ${
                    shareQuality === 'document' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  {l('文档高清晰度', 'Crisp Text')}
                </button>
                <button
                  type="button"
                  onClick={() => setShareQuality('video')}
                  className={`flex-1 py-2 rounded-xl cursor-pointer ${
                    shareQuality === 'video' ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  {l('视频高帧率', 'Smooth Video')}
                </button>
              </div>
              <label className="flex items-center gap-2 text-slate-300 pt-1">
                <input
                  type="checkbox"
                  checked={shareAudio}
                  onChange={(e) => setShareAudio(e.target.checked)}
                  className="accent-emerald-500"
                />
                {l('同时共享手机媒体声音', 'Share device media audio')}
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAndroidPickerOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-slate-800 text-xs text-slate-300 cursor-pointer"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={() => void handleStartNativeShare()}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white cursor-pointer"
              >
                {l('开始共享', 'Start Sharing')}
              </button>
            </div>
          </div>
        </div>
      )}
      <MeetingShareModal
        open={showShareModal}
        providerPluginId="official.rtc-p2p"
        meetingId={session.meetingId}
        roomId={session.roomId}
        roomName={session.roomName}
        hostName={session.hostName}
        initialShareToken={shareTokenState}
        initialPublicJoinEnabled={publicJoinEnabledState}
        isGuestViewer={isGuestMode}
        onShareUpdated={(info) => {
          setShareTokenState(info.shareToken);
          setPublicJoinEnabledState(info.publicJoinEnabled);
        }}
        onClose={() => setShowShareModal(false)}
        onToast={onToast}
      />
    </div>
  );
}
