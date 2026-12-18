import { busyCallLabel, ringingLabel } from '../lib/call-availability';
import { matchesRtcEnd } from '../lib/realtime-sync';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bluetooth,
  Check,
  Copy,
  Crown,
  FolderOpen,
  Grid,
  Headphones,
  Info,
  LayoutPanelTop,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  MonitorOff,
  MonitorUp,
  PhoneForwarded,
  PhoneOff,
  Pin,
  PinOff,
  Presentation,
  QrCode,
  RefreshCw,
  Search,
  Settings,
  UserPlus,
  Users,
  Video,
  VideoOff,
  Volume1,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from 'lucide-react';
import { buildAuthHeaders, invokePluginAction, resolveApiUrl, subscribeRealtimeEvent } from '../api';
import { useI18n } from '../i18n';
import {
  hasAndroidNativeScreenShare,
  isAndroidNativeApp,
  setActiveAndroidScreenAudioGain,
  startAndroidNativeScreenShare,
} from '../lib/android-screen-share';
import {
  activateAndroidAudioRoute,
  deactivateAndroidAudioRoute,
  hasAndroidNativeAudioRoute,
  setAndroidAudioRoute,
  subscribeAndroidAudioRoute,
  type AndroidAudioRoute,
  type AndroidAudioRouteState,
} from '../lib/android-audio-route';
import {
  setActiveDesktopScreenAudioGain,
  startDesktopNativeScreenShare,
} from '../lib/desktop-screen-share';
import { startOutgoingRingback } from '../lib/call-ringtone';
import { handleTitlebarDoubleClick, isMacDesktop } from '../lib/desktop-shell';
import { isTauriDesktop } from '../lib/desktop-updater';
import {
  ScreenSharePickerModal,
  type ScreenShareSelection,
} from './ScreenSharePickerModal';
import {
  MeetingFilesDrawer,
  type MeetingSharedFile,
  type MeetingStagePresentation,
} from './MeetingFilesDrawer';
import { MeetingShareModal } from './MeetingShareModal';
import { MeetingStageDocViewer } from './MeetingStageDocViewer';
import {
  classifyMediaError,
  openNativePrivacySettings,
  repairMacosMediaPermissions,
  type ClassifiedMediaError,
  type PreCapturedMediaResult,
} from '../lib/media-permissions';
import {
  TytalkRoom,
  type ICEServerConfig,
  type RoomStats,
  type SlotGrant,
  type VideoTrackInfo,
  type NetworkQualityLevel,
} from '@tytalk/sdk';
import {
  audioGrants,
  claimGestureCapture,
  isListenAuthError,
  LISTEN_GRACE_MS,
  listenRouting,
  videoTracks,
  watchTytalkListen,
} from '../lib/tytalk-recovery';

export interface NebulaMeetingPolicyView {
  planCode: string;
  planName: string;
  unlimited: boolean;
  timerActive: boolean;
  groupThreshold: number;
  maxDurationSec: number;
  remainingSec?: number;
  expiresAtMs?: number;
  quotaMode?: 'daily_fair_use' | 'monthly_commercial';
  billingPromptsSuppressed?: boolean;
  dailyUsedMinutes?: number;
  dailyLimitMinutes?: number;
  dailyResetsAt?: string;
  monthlyUsedMinutes?: number;
  monthlyFreeMinutes?: number;
  upgradeUrl?: string;
}

export interface TytalkJoinSession {
  provider: 'tytalk';
  meetingId: string;
  baseUrl: string;
  roomId: string;
  roomName: string;
  roomToken: string;
  uid: string;
  role: string;
  slotCount: number;
  iceServers: ICEServerConfig[];
  channelId?: string | null;
  callType?: 'audio' | 'video';
  mode?: 'call' | 'meeting';
  joinSource?: 'caller' | 'callee_accept' | 'meeting_host' | 'manual_join';
  initialMic?: 'on' | 'off';
  initialCamera?: 'on' | 'off';
  initialParticipants?: RemoteMediaState[];
  meetingPolicy?: NebulaMeetingPolicyView;
  shareToken?: string | null;
  publicJoinEnabled?: boolean;
  /** In-memory only: pre-acquired media promises started synchronously inside the user's click gesture */
  preAcquiredMicPromise?: Promise<PreCapturedMediaResult>;
  preAcquiredCamPromise?: Promise<PreCapturedMediaResult>;
}

interface ParticipantNetworkQuality {
  level: NetworkQualityLevel;
  rttMs?: number | null;
  lossPct?: number;
  upKbps?: number;
  downKbps?: number;
  updatedAt?: number;
}

interface RemoteMediaState {
  uid: string;
  userId: string;
  displayName: string;
  role?: 'moderator' | 'speaker';
  speaking: boolean;
  micMuted: boolean;
  joinedAt?: number;
  updatedAt?: number;
  reconnecting?: boolean;
  network?: ParticipantNetworkQuality;
}

interface CallInviteStatus {
  inviteId: string;
  meetingId: string;
  calleeId: string;
  calleeName: string;
  inviterName: string;
  status: 'ringing' | 'accepted' | 'declined' | 'busy' | 'missed' | 'cancelled';
  createdAt: string;
}

interface OrgCandidate {
  id: string;
  username: string;
  displayName: string;
  roles: string[];
}

interface ParticipantView {
  uid: string;
  displayName: string;
  isSelf: boolean;
  reconnecting?: boolean;
  isHost: boolean;
  audioActive: boolean;
  micMuted: boolean;
  audioLevel: number;
  cameraTrack?: VideoTrackInfo;
  cameraStream: MediaStream | null;
  network?: ParticipantNetworkQuality;
}

const AVATAR_GRADIENTS = [
  'from-indigo-500 to-violet-600',
  'from-emerald-500 to-teal-600',
  'from-sky-500 to-blue-600',
  'from-amber-500 to-orange-600',
  'from-rose-500 to-pink-600',
  'from-cyan-500 to-indigo-600',
];

function cleanDisplayName(uid: string): string {
  // Turns "daxing-a1b2" or "daxing-45a7-a" -> "daxing", keeps clean names readable
  const trimmed = uid.replace(/-[a-f0-9]{4}(?:-[a-f0-9]+)?$/i, '').replace(/-[a-z0-9]{4,6}$/i, '');
  return trimmed || uid;
}

function avatarGradientFor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return AVATAR_GRADIENTS[hash % AVATAR_GRADIENTS.length]!;
}

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function getNetworkQualityMeta(
  level: NetworkQualityLevel | undefined,
  l: (zh: string, en: string) => string
) {
  if (level === 'excellent') {
    return {
      bars: 4,
      label: l('流畅', 'Smooth'),
      barClass: 'bg-emerald-400',
      textClass: 'text-emerald-400',
      badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    };
  }
  if (level === 'good') {
    return {
      bars: 3,
      label: l('良好', 'Good'),
      barClass: 'bg-emerald-400',
      textClass: 'text-emerald-400',
      badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    };
  }
  if (level === 'fair') {
    return {
      bars: 2,
      label: l('波动', 'Fair'),
      barClass: 'bg-amber-400',
      textClass: 'text-amber-400',
      badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    };
  }
  if (level === 'poor') {
    return {
      bars: 1,
      label: l('较差', 'Poor'),
      barClass: 'bg-rose-500',
      textClass: 'text-rose-400',
      badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    };
  }
  return {
    bars: 0,
    label: l('测速中', 'Checking'),
    barClass: 'bg-slate-500',
    textClass: 'text-slate-400',
    badgeClass: 'bg-slate-800 text-slate-300 border-slate-700',
  };
}

function formatKbps(kbps?: number): string {
  if (kbps == null || !Number.isFinite(kbps) || kbps <= 0) return '0 kbps';
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(1)} Mbps`;
  return `${Math.round(kbps)} kbps`;
}

function formatNetworkTooltip(
  displayName: string,
  net: ParticipantNetworkQuality | undefined,
  l: (zh: string, en: string) => string
): string {
  const meta = getNetworkQualityMeta(net?.level, l);
  if (!net) return `${displayName} · ${l('网络检测中', 'Checking network')}`;
  const parts = [`${displayName}`, `${l('网络', 'Network')}${meta.label}`];
  if (net.rttMs != null) parts.push(`${l('延迟', 'RTT')} ${Math.round(net.rttMs)}ms`);
  if (net.lossPct != null) parts.push(`${l('丢包', 'Loss')} ${net.lossPct.toFixed(1)}%`);
  return parts.join(' · ');
}

function SignalBars({
  level,
  size = 'md',
}: {
  level?: NetworkQualityLevel;
  size?: 'sm' | 'md';
}) {
  const activeBars =
    level === 'excellent' ? 4 : level === 'good' ? 3 : level === 'fair' ? 2 : level === 'poor' ? 1 : 0;
  const activeClass =
    level === 'excellent' || level === 'good'
      ? 'bg-emerald-400'
      : level === 'fair'
        ? 'bg-amber-400'
        : level === 'poor'
          ? 'bg-rose-500'
          : 'bg-slate-500';
  const dimClass = 'bg-slate-600/55';
  const heights = size === 'sm' ? ['h-1.5', 'h-2', 'h-2.5', 'h-3'] : ['h-1.5', 'h-2', 'h-2.5', 'h-3.5'];
  const barWidth = size === 'sm' ? 'w-[2.5px]' : 'w-[3px]';
  return (
    <span
      className={`inline-flex items-end ${size === 'sm' ? 'gap-[1.5px] h-3' : 'gap-[2px] h-3.5'} shrink-0`}
      aria-hidden="true"
    >
      {heights.map((h, idx) => (
        <span
          key={idx}
          className={`${barWidth} ${h} rounded-[1px] transition-colors ${
            idx < activeBars ? activeClass : dimClass
          }`}
        />
      ))}
    </span>
  );
}

function StreamVideo({
  stream,
  muted = true,
  mirror = false,
  className = '',
}: {
  stream: MediaStream | null;
  muted?: boolean;
  mirror?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    const tryPlay = () => {
      void el.play().catch(() => {});
    };
    const tracks = stream?.getVideoTracks?.() ?? [];
    if (stream) {
      tryPlay();
      // Virtual SFU video slots start muted until the peer turns on camera/screen;
      // re-trigger play() on track unmute so Safari / macOS WKWebView / Android render frame 1 immediately!
      for (const track of tracks) {
        track?.addEventListener?.('unmute', tryPlay);
      }
    }
    return () => {
      for (const track of tracks) {
        track?.removeEventListener?.('unmute', tryPlay);
      }
      el.srcObject = null;
    };
  }, [stream]);

  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted={muted}
      onLoadedMetadata={(e) => void e.currentTarget.play().catch(() => {})}
      onCanPlay={(e) => void e.currentTarget.play().catch(() => {})}
      className={`${className} ${mirror ? '-scale-x-100' : ''}`}
    />
  );
}

export function TytalkRoomPanel({
  session,
  lastRealtimeEvent,
  currentUserId,
  guestAccess,
  onClose,
  onToast,
}: {
  session: TytalkJoinSession;
  lastRealtimeEvent?: { topic: string; payload: unknown; seq: number } | null;
  currentUserId?: string;
  guestAccess?: { shareToken: string; guestId: string; displayName: string };
  onClose: () => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, localizeText } = useI18n();
  const isGuest = Boolean(guestAccess);
  const macDesktop = isMacDesktop();
  const roomRef = useRef<TytalkRoom | null>(null);
  // Tie native capture to one room and one gesture. Late OS callbacks must
  // not unpublish another share or close the next meeting's device session.
  const nativeShareRef = useRef<{ room: TytalkRoom; stop?: () => Promise<void> } | null>(null);
  const releaseNativeShare = (room: TytalkRoom | null) => {
    const active = nativeShareRef.current;
    if (!active || active.room !== room) return;
    nativeShareRef.current = null;
    void active.stop?.().catch(() => {});
  };
  const [status, setStatus] = useState<'connecting' | 'connected' | 'error'>('connecting');
  const [errorMsg, setErrorMsg] = useState('');
  const [minimized, setMinimized] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [meetingPolicy, setMeetingPolicy] = useState<NebulaMeetingPolicyView | null>(
    session.meetingPolicy ?? null
  );
  const warnedDurationRef = useRef<{ m5: boolean; m1: boolean }>({ m5: false, m1: false });

  // Meeting UI layout controls
  const [layoutMode, setLayoutMode] = useState<'gallery' | 'speaker'>('gallery');
  const [pinnedUid, setPinnedUid] = useState<string | null>(null);
  const [showParticipants, setShowParticipants] = useState(false);
  const [showFilesDrawer, setShowFilesDrawer] = useState(false);
  const [filesDrawerPresentDefault, setFilesDrawerPresentDefault] = useState(false);
  const [meetingFiles, setMeetingFiles] = useState<MeetingSharedFile[]>([]);
  const [activeStageDoc, setActiveStageDoc] = useState<MeetingStagePresentation | null>(null);
  const [stageViewPreference, setStageViewPreference] = useState<'auto' | 'screen' | 'doc'>('auto');
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [inviteQuery, setInviteQuery] = useState('');
  const [inviteCandidates, setInviteCandidates] = useState<OrgCandidate[]>([]);
  const [selectedInviteIds, setSelectedInviteIds] = useState<string[]>([]);
  const [callInvites, setCallInvites] = useState<CallInviteStatus[]>([]);
  const [invitingBusy, setInvitingBusy] = useState(false);
  const [showTelemetry, setShowTelemetry] = useState(false);
  const [showLeaveMenu, setShowLeaveMenu] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [activeShareToken, setActiveShareToken] = useState<string | null>(
    guestAccess?.shareToken ?? session.shareToken ?? null
  );
  const [activePublicJoinEnabled, setActivePublicJoinEnabled] = useState<boolean>(
    session.publicJoinEnabled !== false
  );
  const [copiedId, setCopiedId] = useState(false);

  // Media state
  const [speaking, setSpeaking] = useState(false);
  const [micMuted, setMicMuted] = useState(true);
  const [cameraActive, setCameraActive] = useState(false);
  const [screenActive, setScreenActive] = useState(false);
  const [screenAudioActive, setScreenAudioActive] = useState(false);
  const [screenAudioGain, setScreenAudioGain] = useState(0.5);
  const [remoteMusicVolume, setRemoteMusicVolume] = useState(1.0);
  const [refreshingVideo, setRefreshingVideo] = useState(false);
  const [showScreenPicker, setShowScreenPicker] = useState(false);
  const [localCamStream, setLocalCamStream] = useState<MediaStream | null>(null);
  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null);
  const [grants, setGrants] = useState<SlotGrant[]>([]);
  const [peerMediaStates, setPeerMediaStates] = useState<Record<string, RemoteMediaState>>(() => {
    const initial: Record<string, RemoteMediaState> = {};
    for (const st of session.initialParticipants ?? []) {
      if (st?.uid) initial[st.uid] = st;
    }
    return initial;
  });
  const [videoMeta, setVideoMeta] = useState<VideoTrackInfo[]>([]);
  const [remoteStreams, setRemoteStreams] = useState<Record<number, MediaStream>>({});
  const [stats, setStats] = useState<RoomStats | null>(null);
  const [nodeId, setNodeId] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [mediaAlert, setMediaAlert] = useState<{
    kind: 'microphone' | 'camera';
    info: ClassifiedMediaError;
  } | null>(null);
  const [repairingPerms, setRepairingPerms] = useState(false);
  const [audioRouteState, setAudioRouteState] = useState<AndroidAudioRouteState | null>(null);
  const [inspectedNetUid, setInspectedNetUid] = useState<string | null>(null);
  const [weakNetBanner, setWeakNetBanner] = useState<{
    kind: 'self' | 'peer';
    key: string;
    name: string;
    rttMs?: number | null;
    lossPct?: number;
  } | null>(null);
  const [dismissedWeakKey, setDismissedWeakKey] = useState<string | null>(null);

  const leftReportedRef = useRef(false);
  const remoteClosedRef = useRef(false);
  const [recovery, setRecovery] = useState<'offline' | 'reconnecting' | 'connected'>('reconnecting');
  const recoveryRef = useRef(recovery);
  const joinDeadlineRef = useRef(0);
  const discardCapturesRef = useRef<(() => void) | null>(null);
  const canBeatRef = useRef<(() => boolean) | null>(null);
  const beatRef = useRef<(() => void) | null>(null);
  const [manualRetry, setManualRetry] = useState(false);
  const [joinAttempt, setJoinAttempt] = useState(0);
  const reconnectNow = async () => {
    const room = roomRef.current;
    if (remoteClosedRef.current || manualRetry) return;
    if (status === 'error') {
      setErrorMsg('');
      setStatus('connecting');
      setJoinAttempt(n => n + 1);
      return;
    }
    if (!room) return;
    setManualRetry(true);
    try {
      const ok = await room.reconnect();
      if (roomRef.current !== room || remoteClosedRef.current) return;
      if (ok) await room.unlockAudio().catch(() => {});
      else if (recoveryRef.current !== 'connected') {
        onToast(l('连接尚未恢复，请检查网络后重试', 'Still disconnected. Check your network and retry.'), 'error');
      }
    } finally {
      if (roomRef.current === room) setManualRetry(false);
    }
  };
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const lastReportedMicRef = useRef<string>('');
  const lastNetReportRef = useRef<{ level?: NetworkQualityLevel; at: number }>({ at: 0 });
  const desktopClient = isTauriDesktop();
  const androidAudioRouteSupported = hasAndroidNativeAudioRoute();

  // Manage Android native Bluetooth / Speaker / Earpiece audio routing for the call lifecycle
  useEffect(() => {
    if (!androidAudioRouteSupported) return;
    let cancelled = false;
    const unsubscribe = subscribeAndroidAudioRoute((st) => {
      if (!cancelled) setAudioRouteState(st);
    });
    void activateAndroidAudioRoute('communication', 'auto').then((st) => {
      if (!cancelled && st) setAudioRouteState(st);
    });
    return () => {
      cancelled = true;
      unsubscribe();
      void deactivateAndroidAudioRoute();
    };
  }, [androidAudioRouteSupported, session.meetingId]);

  const handleCycleAndroidAudioRoute = async () => {
    if (!androidAudioRouteSupported) return;
    const cur = audioRouteState?.activeRoute ?? 'speaker';
    let next: AndroidAudioRoute;
    if (audioRouteState?.hasBluetooth) {
      next = cur === 'bluetooth' ? 'speaker' : 'bluetooth';
    } else if (audioRouteState?.hasWired) {
      next = cur === 'wired' ? 'speaker' : 'wired';
    } else {
      next = cur === 'speaker' ? 'earpiece' : 'speaker';
    }
    const updated = await setAndroidAudioRoute(next);
    if (updated) {
      setAudioRouteState(updated);
      const label =
        updated.activeRoute === 'bluetooth'
          ? updated.bluetoothName || l('蓝牙耳机', 'Bluetooth')
          : updated.activeRoute === 'wired'
            ? l('有线耳机', 'Headset')
            : updated.activeRoute === 'earpiece'
              ? l('听筒', 'Earpiece')
              : l('扬声器', 'Speaker');
      onToast(l(`声音已切换至：${label}`, `Audio output: ${label}`));
    }
  };

  // Authoritative media startup policy decided by official.rtc-tytalk:
  // - Caller (start_call) & Callee accepting a ring (respond_call: accept): initialMic = 'on'
  // - Manually joining a shared meeting/call from chat card or room ID (join_meeting): initialMic = 'off'
  const shouldAutoUnmuteMic =
    session.initialMic === 'on' ||
    (session.initialMic === undefined && session.mode === 'call');
  const shouldAutoStartCamera =
    session.initialCamera === 'on' ||
    (session.initialCamera === undefined &&
      session.mode === 'call' &&
      session.callType === 'video');

  const syncLocalMicFromRoom = (room: TytalkRoom | null, forceReport = false) => {
    if (!room) {
      setSpeaking(false);
      setMicMuted(true);
      return;
    }
    if (roomRef.current !== room || remoteClosedRef.current) return;
    const audioTracks = room.micStream?.getAudioTracks?.() ?? [];
    const hasLiveTrack =
      audioTracks.length === 0 || audioTracks.some((t) => t?.readyState === 'live');
    const actualSpeaking = Boolean(room.speaking && hasLiveTrack);
    const hasEnabledTrack =
      audioTracks.length === 0 || audioTracks.some((t) => t?.readyState === 'live' && t.enabled);
    const actualMuted = !actualSpeaking || Boolean(room.micMuted) || !hasEnabledTrack;

    setSpeaking(actualSpeaking);
    setMicMuted(actualMuted);

    const key = `${actualSpeaking ? 1 : 0}:${actualMuted ? 1 : 0}`;
    if (forceReport || lastReportedMicRef.current !== key) {
      lastReportedMicRef.current = key;
      const reportPromise = guestAccess
        ? fetch(
            resolveApiUrl(`/api/meet/public/${encodeURIComponent(guestAccess.shareToken)}/media-state`),
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                guestId: guestAccess.guestId,
                uid: session.uid,
                displayName: guestAccess.displayName,
                speaking: actualSpeaking,
                micMuted: actualMuted,
              }),
            }
          ).then(async (r) => ({ result: (await r.json().catch(() => ({}))) as { mediaStates?: RemoteMediaState[] } }))
        : invokePluginAction<{ mediaStates?: RemoteMediaState[] }>(
            'official.rtc-tytalk',
            'update_media_state',
            {
              meetingId: session.meetingId,
              uid: session.uid,
              speaking: actualSpeaking,
              micMuted: actualMuted,
            }
          );
      void reportPromise
        .then((res) => {
          if (roomRef.current !== room || remoteClosedRef.current) return;
          const list = res.result.mediaStates;
          if (Array.isArray(list)) {
            const next: Record<string, RemoteMediaState> = {};
            for (const st of list) {
              if (st?.uid) next[st.uid] = st;
            }
            setPeerMediaStates(next);
          }
        })
        .catch(() => {});
    }
  };

  const formatEndReasonToast = (reason?: string) => {
    if (reason === 'peer_timeout') return l('对方网络连接超时，通话已结束', 'Peer connection timed out — call ended');
    if (reason === 'peer_left') return l('对方已离开，通话已结束', 'Peer left — call ended');
    if (reason === 'call_busy') return busyCallLabel();
    if (reason === 'call_declined') return l('对方已拒绝接听', 'Call declined');
    if (reason === 'call_missed') return l('对方暂未接听，通话已结束', 'No answer — call ended');
    if (reason === 'all_left') {
      return l('所有成员已离开，会议已自动结束', 'All participants left — meeting ended');
    }
    if (reason === 'creator_ended') return l('主持人已结束会议', 'Host ended the meeting');
    if (reason === 'free_tier_duration_limit') {
      const mins = meetingPolicy?.maxDurationSec
        ? Math.max(1, Math.round(meetingPolicy.maxDurationSec / 60))
        : 60;
      return l(
        `本次多人会议已连续满 ${mins} 分钟并自动结束，如需继续请重新发起新会议`,
        `Group meeting reached the ${mins}-minute continuous limit — start a new meeting to continue`
      );
    }
    if (reason === 'room_ttl_expired') {
      return l('会议房间已达预设时长上限并自动结束', 'Meeting room reached its configured time limit');
    }
    return l('通话或会议已结束', 'Call / meeting ended');
  };

  const closeFromRemoteEnd = (reason?: string) => {
    if (!mountedRef.current || remoteClosedRef.current) return;
    remoteClosedRef.current = true;
    leftReportedRef.current = true;
    setShowLeaveMenu(false);
    discardCapturesRef.current?.();
    releaseNativeShare(roomRef.current);
    if (roomRef.current) {
      const r = roomRef.current;
      roomRef.current = null;
      void r.leave().catch(() => {});
    }
    onToast(formatEndReasonToast(reason));
    onClose();
  };

  const reportLeaveToServer = async (quiet = false) => {
    if (leftReportedRef.current) return;
    leftReportedRef.current = true;
    try {
      if (guestAccess) {
        await fetch(
          resolveApiUrl(`/api/meet/public/${encodeURIComponent(guestAccess.shareToken)}/leave`),
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ guestId: guestAccess.guestId }),
          }
        );
        return;
      }
      const res = await invokePluginAction<{ autoEnded?: boolean }>(
        'official.rtc-tytalk',
        'leave_meeting',
        { meetingId: session.meetingId, roomId: session.roomId }
      );
      if (!quiet && res.result.autoEnded) {
        onToast(
          l('所有参会人已离开，会议已自动结束', 'All participants left — meeting ended automatically')
        );
      }
    } catch {
      // ignore if already ended by creator
    }
  };

  const loadCallInvites = async () => {
    try {
      const res = await invokePluginAction<{ invites: CallInviteStatus[] }>(
        'official.rtc-tytalk',
        'list_call_invites',
        { meetingId: session.meetingId }
      );
      setCallInvites(res.result.invites ?? []);
    } catch {
      // ignore
    }
  };

  const loadInviteCandidates = async () => {
    try {
      const res = await invokePluginAction<{ users: OrgCandidate[] }>(
        'official.im',
        'list_candidates'
      );
      setInviteCandidates((res.result.users ?? []).filter((u) => u.id !== currentUserId));
    } catch {
      // ignore
    }
  };

  const loadMeetingFiles = async () => {
    try {
      const res = await invokePluginAction<{
        files?: MeetingSharedFile[];
        activeStage?: MeetingStagePresentation | null;
      }>('official.rtc-tytalk', 'list_meeting_files', { meetingId: session.meetingId });
      setMeetingFiles(Array.isArray(res.result.files) ? res.result.files : []);
      setActiveStageDoc(res.result.activeStage ?? null);
    } catch {
      // ignore if older server or offline
    }
  };

  const handleStartStagePresentation = async (file: MeetingSharedFile) => {
    try {
      const res = await invokePluginAction<{ stage: MeetingStagePresentation }>(
        'official.rtc-tytalk',
        'start_stage_presentation',
        { meetingId: session.meetingId, fileId: file.id }
      );
      setActiveStageDoc(res.result.stage);
      setStageViewPreference('doc');
      onToast(l(`正在投屏演示：${file.title}`, `Presenting: ${file.title}`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleSyncStagePresentation = (patch: {
    page?: number;
    scrollPct?: number;
    sheetIndex?: number;
    zoom?: number;
  }) => {
    const fileId = activeStageDoc?.fileId;
    if (!fileId) return;
    setActiveStageDoc((prev) =>
      prev && prev.fileId === fileId ? { ...prev, ...patch, updatedAt: Date.now() } : prev
    );
    void invokePluginAction('official.rtc-tytalk', 'sync_stage_presentation', {
      meetingId: session.meetingId,
      fileId,
      ...patch,
    }).catch(() => {});
  };

  const handleStopStagePresentation = async () => {
    try {
      await invokePluginAction('official.rtc-tytalk', 'stop_stage_presentation', {
        meetingId: session.meetingId,
      });
      setActiveStageDoc(null);
      onToast(l('已结束文档共享演示', 'Stopped document presentation'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  useEffect(() => {
    if (isGuest) return;
    void loadCallInvites();
    void loadMeetingFiles();
  }, [session.meetingId, isGuest]);

  void lastRealtimeEvent;
  const handleRealtimeRef = useRef<(ev: { topic: string; payload: unknown }) => void>(() => {});
  handleRealtimeRef.current = ({ topic, payload }) => {
    const p = (payload ?? {}) as Record<string, unknown>;
    if (topic === 'rtc.tytalk.ended' && matchesRtcEnd(session, p)) {
      closeFromRemoteEnd(typeof p.endReason === 'string' ? p.endReason : undefined);
      return;
    }
    if (topic === 'rtc.tytalk.roster' && p.meetingId === session.meetingId && Array.isArray(p.participants)) {
      const next: Record<string, RemoteMediaState> = {};
      for (const st of p.participants as RemoteMediaState[]) {
        if (st?.uid) next[st.uid] = st;
      }
      setPeerMediaStates(next);
      return;
    }
    if (topic === 'rtc.tytalk.media_state' && p.meetingId === session.meetingId && p.state) {
      const st = p.state as RemoteMediaState;
      if (st?.uid) {
        setPeerMediaStates((prev) => ({
          ...prev,
          [st.uid]: { ...st, reconnecting: prev[st.uid]?.reconnecting, network: st.network ?? prev[st.uid]?.network },
        }));
      }
      return;
    }
    if (topic === 'rtc.tytalk.network' && p.meetingId === session.meetingId && typeof p.uid === 'string' && p.network) {
      const net = p.network as ParticipantNetworkQuality;
      const uid = p.uid;
      setPeerMediaStates((prev) => {
        const existing = prev[uid];
        if (existing) {
          return { ...prev, [uid]: { ...existing, network: net } };
        }
        return {
          ...prev,
          [uid]: {
            uid,
            userId: typeof p.userId === 'string' ? p.userId : '',
            displayName: typeof p.displayName === 'string' ? p.displayName : cleanDisplayName(uid),
            speaking: false,
            micMuted: true,
            network: net,
          },
        };
      });
      return;
    }
    if (topic === 'rtc.meeting.file_shared' && p.meetingId === session.meetingId && p.file) {
      const sharedFile = p.file as MeetingSharedFile;
      setMeetingFiles((prev) => [sharedFile, ...prev.filter((item) => item.id !== sharedFile.id)]);
      if (sharedFile.sharedById && sharedFile.sharedById !== currentUserId) {
        onToast(
          l(
            `${sharedFile.sharedByName} 共享了文件：${sharedFile.title}`,
            `${sharedFile.sharedByName} shared: ${sharedFile.title}`
          )
        );
      }
      return;
    }
    if (topic === 'rtc.meeting.file_removed' && p.meetingId === session.meetingId && typeof p.fileId === 'string') {
      const removedId = p.fileId;
      setMeetingFiles((prev) => prev.filter((item) => item.id !== removedId));
      return;
    }
    if (topic === 'rtc.meeting.stage_doc_changed' && p.meetingId === session.meetingId) {
      const nextStage = (p.stage ?? null) as MeetingStagePresentation | null;
      setActiveStageDoc(nextStage);
      if (nextStage) {
        setStageViewPreference('doc');
        if (nextStage.presenterId !== currentUserId) {
          onToast(
            l(
              `${nextStage.presenterName} 正在主舞台演示：${nextStage.title}`,
              `${nextStage.presenterName} is presenting: ${nextStage.title}`
            )
          );
        }
      }
      return;
    }
    if (topic === 'rtc.meeting.stage_doc_sync' && p.meetingId === session.meetingId) {
      const syncFileId = typeof p.fileId === 'string' ? p.fileId : '';
      setActiveStageDoc((prev) => {
        if (!prev || (syncFileId && prev.fileId !== syncFileId)) return prev;
        return {
          ...prev,
          page: typeof p.page === 'number' ? p.page : prev.page,
          scrollPct: typeof p.scrollPct === 'number' ? p.scrollPct : prev.scrollPct,
          sheetIndex: typeof p.sheetIndex === 'number' ? p.sheetIndex : prev.sheetIndex,
          zoom: typeof p.zoom === 'number' ? p.zoom : prev.zoom,
          updatedAt: typeof p.updatedAt === 'number' ? p.updatedAt : Date.now(),
        };
      });
      return;
    }
    if (topic === 'ws.reconnected') {
      void loadMeetingFiles();
      beatRef.current?.();
      return;
    }
    if (
      (topic === 'rtc.call.invited' ||
        topic === 'rtc.call.answered' ||
        topic === 'rtc.call.declined' ||
        topic === 'rtc.call.missed' ||
        topic === 'rtc.call.cancelled') &&
      p.meetingId === session.meetingId
    ) {
      void loadCallInvites();
      if (topic === 'rtc.call.declined' && p.status === 'busy') {
        onToast(busyCallLabel());
      } else if (topic === 'rtc.call.declined' && p.calleeName) {
        onToast(l(`${String(p.calleeName)} 已拒绝接听`, `${String(p.calleeName)} declined the call`));
      } else if (topic === 'rtc.call.missed' && p.calleeName) {
        onToast(l(`${String(p.calleeName)} 暂未接听`, `${String(p.calleeName)} did not answer`));
      } else if (topic === 'rtc.call.answered' && p.calleeName) {
        onToast(
          l(`${String(p.calleeName)} 已接听并加入通话`, `${String(p.calleeName)} answered and joined`)
        );
      }
    }
  };

  useEffect(() => {
    if (isGuest) return;
    return subscribeRealtimeEvent((ev) => handleRealtimeRef.current(ev));
  }, [isGuest]);

  const handleDispatchCallInvites = async () => {
    if (selectedInviteIds.length === 0) return;
    setInvitingBusy(true);
    try {
      const res = await invokePluginAction<{ invites: CallInviteStatus[]; busyUserIds?: string[] }>(
        'official.rtc-tytalk',
        'invite_to_call',
        { meetingId: session.meetingId, calleeIds: selectedInviteIds }
      );
      setSelectedInviteIds([]);
      setShowInviteModal(false);
      void loadCallInvites();
      const invitedNames = (res.result.invites ?? []).map((i) => i.calleeName);
      onToast(ringingLabel(invitedNames, res.result.busyUserIds?.length));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setInvitingBusy(false);
    }
  };

  const handleCancelInvite = async (inviteId: string) => {
    try {
      await invokePluginAction('official.rtc-tytalk', 'cancel_call_invite', { inviteId });
      void loadCallInvites();
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!showLeaveMenu && !showTelemetry) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowLeaveMenu(false);
        setShowTelemetry(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showLeaveMenu, showTelemetry]);

  useEffect(() => {
    const timer = window.setInterval(() => setElapsedSec((s) => s + 1), 1000);
    // Keep server-side participant presence alive & detect remote end even if mobile WebSocket slept
    let cancelled = false;
    let sent = 0;
    let received = 0;
    const beat = () => {
      if (cancelled || remoteClosedRef.current || !canBeatRef.current?.()) return;
      const sequence = ++sent;
      const reconnecting = recoveryRef.current !== 'connected';
      const hbPromise = guestAccess
        ? fetch(
            resolveApiUrl(`/api/meet/public/${encodeURIComponent(guestAccess.shareToken)}/heartbeat`),
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                guestId: guestAccess.guestId,
                uid: session.uid,
                displayName: guestAccess.displayName,
                reconnecting,
              }),
            }
          ).then(async (r) => ({
            result: (await r.json().catch(() => ({}))) as {
              activeCount: number;
              ended: boolean;
              endReason?: string;
              mediaStates?: RemoteMediaState[];
              meetingPolicy?: NebulaMeetingPolicyView;
            },
          }))
        : invokePluginAction<{
            activeCount: number;
            ended: boolean;
            endReason?: string;
            mediaStates?: RemoteMediaState[];
            meetingPolicy?: NebulaMeetingPolicyView;
          }>('official.rtc-tytalk', 'meeting_heartbeat', {
            reconnecting,
            meetingId: session.meetingId,
            uid: session.uid,
          });
      void hbPromise
        .then((res) => {
          if (cancelled || remoteClosedRef.current || sequence <= received) return;
          received = sequence;
          if (res.result.meetingPolicy) {
            const mp = res.result.meetingPolicy;
            setMeetingPolicy(mp);
            if (mp.timerActive && typeof mp.remainingSec === 'number') {
              if (mp.remainingSec <= 300 && mp.remainingSec > 60 && !warnedDurationRef.current.m5) {
                warnedDurationRef.current.m5 = true;
                onToast(
                  l(
                    '多人会议本次时长剩余不足 5 分钟，结束后可随时重开新会议继续',
                    'Under 5 minutes left in this group session — start a new meeting anytime to continue'
                  )
                );
              } else if (mp.remainingSec <= 60 && mp.remainingSec > 0 && !warnedDurationRef.current.m1) {
                warnedDurationRef.current.m1 = true;
                onToast(
                  l(
                    '多人会议将在 1 分钟内自动结束，结束后可重开新会议继续',
                    'Group meeting will end in under 1 minute — start a new meeting to continue'
                  ),
                  'error'
                );
              }
            }
          }
          if (res.result.ended) {
            closeFromRemoteEnd(res.result.endReason);
            return;
          }
          if (Array.isArray(res.result.mediaStates)) {
            const next: Record<string, RemoteMediaState> = {};
            for (const st of res.result.mediaStates) {
              if (st?.uid) next[st.uid] = st;
            }
            setPeerMediaStates(next);
          }
        })
        .catch(() => {});
    };
    beatRef.current = beat;
    const hbTimer = window.setInterval(beat, 3_000);
    const onResume = () => {
      if (document.visibilityState === 'visible') beat();
    };
    const onOnline = () => beat();
    const onUnload = () => {
      if (!leftReportedRef.current) {
        leftReportedRef.current = true;
        if (guestAccess) {
          void fetch(
            resolveApiUrl(`/api/meet/public/${encodeURIComponent(guestAccess.shareToken)}/leave`),
            {
              method: 'POST',
              keepalive: true,
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ guestId: guestAccess.guestId }),
            }
          ).catch(() => {});
        } else {
          void fetch(resolveApiUrl('/api/plugins/official.rtc-tytalk/actions/leave_meeting'), {
            method: 'POST',
            keepalive: true,
            credentials: 'include',
            headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ meetingId: session.meetingId, roomId: session.roomId }),
          }).catch(() => {});
        }
      }
    };
    window.addEventListener('beforeunload', onUnload);
    window.addEventListener('focus', onOnline);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      cancelled = true;
      beatRef.current = null;
      window.clearInterval(timer);
      window.clearInterval(hbTimer);
      window.removeEventListener('beforeunload', onUnload);
      window.removeEventListener('focus', onOnline);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [session.roomId, session.meetingId, session.roomToken, joinAttempt]);

  useEffect(() => {
    let cancelled = false;
    const routing = listenRouting();
    const room = new TytalkRoom({
      fetch: routing.fetch,
      baseUrl: session.baseUrl,
      roomToken: session.roomToken,
      uid: session.uid,
      slotCount: session.slotCount || 8,
      iceServers: session.iceServers || [],
      screenAudioVolume: 0.5,
      screenAudioPlaybackVolume: remoteMusicVolume,
      connectStuckTimeoutMs: 5500,
      autoReconnect: true,
      reconnectMaxAttempts: 7,
    });
    routing.bind(room);
    roomRef.current = room;
    const isCurrent = () => !cancelled && !remoteClosedRef.current && roomRef.current === room;
    // No lease renewal before a successful join. Initial failures may be retried
    // within the same bounded window, never with the previous gesture's tracks.
    const mic = claimGestureCapture(joinAttempt === 0 ? session.preAcquiredMicPromise : undefined);
    const camera = claimGestureCapture(joinAttempt === 0 ? session.preAcquiredCamPromise : undefined);
    const discardCaptures = () => { mic.release(); camera.release(); };
    discardCapturesRef.current = discardCaptures;
    if (!shouldAutoUnmuteMic) mic.release();
    if (!shouldAutoStartCamera) camera.release();
    if (!joinDeadlineRef.current) joinDeadlineRef.current = Date.now() + LISTEN_GRACE_MS;
    let cameraToPublish: MediaStream | undefined;
    recoveryRef.current = 'reconnecting';
    setRecovery('reconnecting');
    const fail = (auth: boolean) => {
      if (cancelled || remoteClosedRef.current) return;
      handleLeave(true);
      onToast(auth
        ? l('会议凭证已失效，请重新加入会议', 'Meeting credentials expired. Please rejoin the meeting.')
        : l('音频连接超时或重试已用尽，请重新加入会议', 'Audio connection failed. Please rejoin the meeting.'), 'error');
    };
    const listener = watchTytalkListen(room, state => {
      if (!isCurrent()) return;
      recoveryRef.current = state;
      setRecovery(state);
      if (state !== 'offline') beatRef.current?.();
    }, fail, joinDeadlineRef.current);
    canBeatRef.current = () => isCurrent() && listener.canBeat();
    room.addEventListener('reconnected', (ev) => {
      if (!isCurrent()) return;
      if ((ev as CustomEvent).detail.side === 'listen') {
        setNodeId(room.listenNodeId);
        setGrants(audioGrants(room.grants));
        void room.unlockAudio().catch(() => {});
      }
    });

    room.addEventListener('slots', (ev) => {
      if (!isCurrent()) return;
      const detail = (ev as CustomEvent<{ grants?: SlotGrant[] }>).detail;
      setGrants(audioGrants(detail?.grants));
      // Ensure remote <audio> playback is never left paused when a peer begins speaking
      void room.unlockAudio().catch(() => {});
    });
    room.addEventListener('speakingChange', () => {
      syncLocalMicFromRoom(room);
    });
    room.addEventListener('muteChange', () => {
      syncLocalMicFromRoom(room);
    });
    room.addEventListener('cameraChange', (ev) => {
      if (!isCurrent()) return;
      const detail = (ev as CustomEvent<{ active: boolean; stream?: MediaStream }>).detail;
      if (detail?.active && detail.stream && detail.stream === cameraToPublish) camera.handOff();
      setCameraActive(Boolean(detail?.active));
      setLocalCamStream(detail?.active ? (detail.stream ?? null) : null);
    });
    room.addEventListener('musicChange', ({ detail }) => {
      if (isCurrent() && !detail.active) setScreenAudioActive(false);
    });
    room.addEventListener('screenChange', ({ detail }) => {
      if (!isCurrent()) return;
      if (!detail.active) releaseNativeShare(room);
      setScreenActive(Boolean(detail?.active));
      if (detail?.active) {
        setStageViewPreference('screen');
      }
      const hasAud = Boolean(detail?.active && detail?.hasAudio);
      setScreenAudioActive(hasAud);
      if (hasAud) {
        setScreenAudioGain(0.5);
      }
      setLocalScreenStream(detail?.active ? (detail.stream ?? null) : null);
    });
    room.addEventListener('videoReset', () => {
      if (!isCurrent()) return;
      setRemoteStreams({});
      setVideoMeta([]);
    });
    room.addEventListener('videoTracks', (ev) => {
      if (!isCurrent()) return;
      const detail = (ev as CustomEvent<{ tracks?: VideoTrackInfo[] }>).detail;
      // CRITICAL: NEVER prune `remoteStreams` here!
      // TyTalk SFU allocates permanent virtual recvonly video slots (vslot_0..vslot_4) once at
      // `subscribeVideo()` time and reuses them for future cameras & screen shares without re-firing `ontrack`.
      // `videoMeta` alone controls which slots are currently visible; `remoteStreams` only resets on `videoReset`.
      setVideoMeta(videoTracks(detail?.tracks));
    });
    room.addEventListener('videoTrack', (ev) => {
      if (!isCurrent()) return;
      const detail = (ev as CustomEvent<{ slot: number; stream: MediaStream }>).detail;
      if (detail?.stream && Number.isSafeInteger(detail.slot) && detail.slot >= 0 && typeof detail.stream.getVideoTracks === 'function') {
        setRemoteStreams((prev) => ({ ...prev, [detail.slot]: detail.stream }));
      }
    });
    room.addEventListener('stats', (ev) => {
      if (!isCurrent()) return;
      setStats((ev as CustomEvent<RoomStats>).detail);
    });
    room.addEventListener('ended', (ev) => {
      if (cancelled || roomRef.current !== room) return;
      const detail = (ev as CustomEvent<{ reason?: string }>).detail;
      closeFromRemoteEnd(detail?.reason);
    });
    room.addEventListener('publishGrantRevoked', (ev) => {
      if (!isCurrent()) return;
      const detail = (ev as CustomEvent<{ uid?: string }>).detail;
      if (detail?.uid && detail.uid === session.uid) {
        syncLocalMicFromRoom(room);
        onToast(
          l('主持人或管理员已收回您的发言/推流权限', 'Your speaking/publishing permission was revoked'),
          'error'
        );
      }
    });
    room.addEventListener('error', (ev) => {
      if (!isCurrent()) return;
      const detail = (ev as CustomEvent<{ side?: string; status?: number; message?: string }>).detail;
      if (detail?.side !== 'listen' && isListenAuthError(detail)) {
        syncLocalMicFromRoom(room);
        onToast(
          l(
            `当前无发言/推流权限 (${detail.status})${detail.message ? `：${detail.message}` : ''}`,
            `Publish permission denied (${detail.status})${detail.message ? `: ${detail.message}` : ''}`
          ),
          'error'
        );
      }
    });

    (async () => {
      try {
        await room.unlockAudio().catch(() => {});
        if (!isCurrent()) return;
        const joined = await room.join();
        if (!isCurrent() || !listener.joined()) return;
        joinDeadlineRef.current = 0;
        setNodeId(joined.node_id || '');
        setStatus('connected');
        if (recoveryRef.current !== 'connected') beatRef.current?.();
        // Subscribe to video signaling in parallel so audio startup is NEVER delayed by video ICE!
        void room.subscribeVideo({ videoSlots: 5 }).catch(() => {});

        if (shouldAutoUnmuteMic) {
          try {
            const stream = await mic.stream();
            if (!isCurrent()) return;
            await room.startSpeaking(stream ? { stream } : undefined);
            if (!isCurrent()) return;
            if (stream && room.micStream === stream) mic.handOff();
            else mic.release();
            setMediaAlert((cur) => (cur?.kind === 'microphone' ? null : cur));
            syncLocalMicFromRoom(room, true);
          } catch (micErr) {
            mic.release();
            if (!isCurrent()) return;
            syncLocalMicFromRoom(room, true);
            const classified = classifyMediaError(micErr, 'microphone', l);
            setMediaAlert({ kind: 'microphone', info: classified });
            onToast(l(`${classified.title}：${classified.detail}`, `${classified.title}: ${classified.detail}`), 'error');
          }
        } else {
          syncLocalMicFromRoom(room, true);
        }

        if (isCurrent() && shouldAutoStartCamera) {
          try {
            const stream = await camera.stream();
            if (!isCurrent()) return;
            if (room.cameraActive) {
              camera.release();
              return;
            }
            cameraToPublish = stream;
            await room.startCamera(stream ? { stream, takeOwnership: true, simulcast: true } : { simulcast: true });
            if (!isCurrent()) return;
            // A concurrent manual start may have won without taking this stream.
            camera.release();
            setMediaAlert((cur) => (cur?.kind === 'camera' ? null : cur));
          } catch (camErr) {
            camera.release();
            if (!isCurrent()) return;
            const classified = classifyMediaError(camErr, 'camera', l);
            setMediaAlert((cur) => cur ?? { kind: 'camera', info: classified });
            onToast(l(`${classified.title}：${classified.detail}`, `${classified.title}: ${classified.detail}`), 'error');
          }
        }
      } catch (err) {
        if (!isCurrent()) return;
        if (isListenAuthError(err)) return fail(true);
        discardCaptures();
        roomRef.current = null;
        void room.leave().catch(() => {});
        setStatus('error');
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    })();

    return () => {
      cancelled = true;
      listener.stop();
      canBeatRef.current = null;
      discardCapturesRef.current = null;
      discardCaptures();
      releaseNativeShare(room);
      if (roomRef.current === room) {
        roomRef.current = null;
        void room.leave().catch(() => {});
      }
    };
  }, [session.roomToken, session.roomId, session.baseUrl, joinAttempt]);

  // Unified Mic Button: 1-click turn on mic or instant mute/unmute, always synced to real SDK track state
  const handleToggleMic = async () => {
    const room = roomRef.current;
    if (!room || status !== 'connected') return;
    setBusyAction('mic');
    try {
      await room.unlockAudio().catch(() => {});
      if (roomRef.current !== room) return;
      if (!room.speaking) {
        await room.startSpeaking();
      } else {
        room.setMuted(!room.micMuted);
      }
      setMediaAlert((cur) => (cur?.kind === 'microphone' ? null : cur));
      syncLocalMicFromRoom(room);
    } catch (err) {
      if (roomRef.current !== room) return;
      syncLocalMicFromRoom(room, true);
      const classified = classifyMediaError(err, 'microphone', l);
      setMediaAlert({ kind: 'microphone', info: classified });
      onToast(l(`${classified.title}：${classified.detail}`, `${classified.title}: ${classified.detail}`), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleCamera = async () => {
    const room = roomRef.current;
    if (!room || status !== 'connected') return;
    setBusyAction('cam');
    try {
      if (!room.cameraActive) {
        await room.startCamera({ simulcast: true });
        setMediaAlert((cur) => (cur?.kind === 'camera' ? null : cur));
      } else {
        await room.stopCamera();
      }
    } catch (err) {
      if (roomRef.current !== room) return;
      const classified = classifyMediaError(err, 'camera', l);
      setMediaAlert({ kind: 'camera', info: classified });
      onToast(l(`${classified.title}：${classified.detail}`, `${classified.title}: ${classified.detail}`), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRepairMediaPermissions = async () => {
    setRepairingPerms(true);
    try {
      const targetKind = mediaAlert?.kind ?? 'microphone';
      const res = await repairMacosMediaPermissions();
      if (res.ok) {
        onToast(
          l(
            '已重置 macOS 旧权限缓存，正在重新请求授权（若系统仍未弹窗，请重启一次桌面客户端）',
            'Reset stale macOS TCC cache — re-requesting access (relaunch app if prompt does not appear)'
          )
        );
        setMediaAlert(null);
        if (targetKind === 'camera') {
          await handleToggleCamera();
        } else {
          await handleToggleMic();
        }
      } else {
        onToast(res.message, 'error');
      }
    } finally {
      setRepairingPerms(false);
    }
  };

  const handleToggleScreen = async () => {
    const room = roomRef.current;
    if (!room || status !== 'connected') return;
    if (!room.screenActive) {
      setShowScreenPicker(true);
      return;
    }
    setBusyAction('screen');
    try {
      // End OS capture immediately, not after a possibly slow unpublish request.
      const stopped = room.stopScreenShare();
      releaseNativeShare(room);
      await stopped;
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleUpdateScreenAudioGain = (nextGain: number) => {
    const clamped = Math.max(0, Math.min(1, nextGain));
    setScreenAudioGain(clamped);
    setActiveAndroidScreenAudioGain(clamped);
    setActiveDesktopScreenAudioGain(clamped);
    roomRef.current?.setScreenAudioVolume(clamped);
  };

  const handleUpdateRemoteMusicVolume = (nextVol: number) => {
    const clamped = Math.max(0, Math.min(1, nextVol));
    setRemoteMusicVolume(clamped);
    roomRef.current?.setScreenAudioPlaybackVolume(clamped);
  };

  const handleRefreshRemoteVideo = async () => {
    const room = roomRef.current;
    if (!room || refreshingVideo) return;
    setRefreshingVideo(true);
    try {
      await room.refreshVideo();
      onToast(l('已刷新视频订阅', 'Refreshed video stream'));
    } catch {
      // ignore transient reconnect errors
    } finally {
      setRefreshingVideo(false);
    }
  };

  const handleConfirmScreenShare = async (selection: ScreenShareSelection) => {
    const room = roomRef.current;
    if (!room || status !== 'connected' || room.screenActive || nativeShareRef.current) return;
    const desktop = !selection.useSystemFallback && selection.desktopSource;
    const android = !desktop && isAndroidNativeApp();
    const session: { room: TytalkRoom; stop?: () => Promise<void> } = { room };
    const controller = new AbortController();
    let publishing = false;
    const isCurrent = () => roomRef.current === room && !remoteClosedRef.current;
    setBusyAction('screen');
    try {
      let native;
      if (desktop || android) {
        if (android && !hasAndroidNativeScreenShare()) {
          throw new Error(l(
            '当前 Android 客户端版本暂未包含原生屏幕共享插件，请在「设置 → 检查更新」更新至最新版本后重试',
            'Please update your Android app to the latest version for native screen sharing'
          ));
        }
        if (android) session.stop = async () => controller.abort();
        nativeShareRef.current = session;
        const capture = {
          mode: selection.mode,
          shareAudio: selection.shareAudio,
          onStopped: () => {
            if (!isCurrent() || nativeShareRef.current !== session) return;
            nativeShareRef.current = null;
            if (publishing) void room.stopScreenShare().catch(() => {});
          },
        };
        native = desktop
          ? await startDesktopNativeScreenShare({ ...capture, source: desktop })
          : await startAndroidNativeScreenShare({ ...capture, signal: controller.signal });
        session.stop = native.stop;
        if (!isCurrent() || nativeShareRef.current !== session) {
          await native.stop().catch(() => {});
          return;
        }
      }
      // Without a native bridge this call must stay in the click gesture.
      publishing = true;
      const res = await room.startScreenShare({
        mode: selection.mode,
        stream: native?.stream,
        audioStream: native?.audioStream,
        audio: selection.shareAudio && (!native || native.hasAudio),
        audioVolume: 0.5,
      });
      if (!isCurrent() || !room.screenActive) return;
      setShowScreenPicker(false);
      if (selection.shareAudio && !res.hasAudio) {
        onToast(l('正在共享画面，未共享声音。请检查系统授权或伴音占用。',
          'Video only. Check audio permissions or an existing music stream.'), 'error');
      } else if (desktop) {
        onToast(res.hasAudio
          ? l(`正在共享「${desktop.title}」（含电脑声音）`, `Sharing "${desktop.title}" with audio`)
          : l(`正在共享「${desktop.title}」`, `Sharing "${desktop.title}"`));
      } else if (android) {
        onToast(res.hasAudio
          ? l('正在共享您的手机屏幕（含应用声音，支持横竖屏自适应）', 'Sharing Android screen with audio')
          : l('正在共享您的手机屏幕（支持横竖屏自适应）', 'Sharing Android screen'));
      } else {
        onToast(res.hasAudio
          ? l('正在共享您的屏幕（含系统/标签页声音）', 'Sharing screen with audio')
          : l('正在共享您的屏幕', 'Sharing your screen'));
      }
    } catch (err) {
      if (nativeShareRef.current === session) releaseNativeShare(room);
      if (isCurrent() && !(err instanceof Error && err.name === 'AbortError')) {
        onToast(err instanceof Error ? err.message : String(err), 'error');
      }
    } finally {
      if (isCurrent()) setBusyAction(null);
    }
  };

  const handleLeave = (quiet = false) => {
    if (remoteClosedRef.current) {
      onClose();
      return;
    }
    remoteClosedRef.current = true;
    setShowLeaveMenu(false);
    // Close overlay instantaneously (0ms) so mobile/Android users can NEVER get trapped by slow network/AudioContext!
    const room = roomRef.current;
    roomRef.current = null;
    discardCapturesRef.current?.();
    releaseNativeShare(room);
    if (room) {
      void room.leave().catch(() => {});
    }
    void reportLeaveToServer(quiet);
    onClose();
  };

  const handleEndMeeting = () => {
    if (remoteClosedRef.current) {
      onClose();
      return;
    }
    remoteClosedRef.current = true;
    leftReportedRef.current = true;
    setShowLeaveMenu(false);
    const room = roomRef.current;
    roomRef.current = null;
    discardCapturesRef.current?.();
    releaseNativeShare(room);
    if (room) {
      void room.leave().catch(() => {});
    }
    // Always exit UI immediately; execute end_meeting in background (falling back to leave_meeting if already ended)
    void invokePluginAction('official.rtc-tytalk', 'end_meeting', {
      roomId: session.roomId,
      meetingId: session.meetingId,
    }).catch(() =>
      invokePluginAction('official.rtc-tytalk', 'leave_meeting', {
        meetingId: session.meetingId,
        roomId: session.roomId,
      }).catch(() => {})
    );
    onClose();
  };

  const handleCopyRoomId = () => {
    void navigator.clipboard?.writeText(session.roomId).catch(() => {});
    setCopiedId(true);
    onToast(l(`已复制会议号：${session.roomId}`, `Copied Room ID: ${session.roomId}`));
    setTimeout(() => setCopiedId(false), 2000);
  };

  // ONLY real active remote screen shares (strictly matched against `videoMeta`, NEVER empty receiver slots!)
  const activeRemoteScreen = useMemo(() => {
    const track = videoMeta.find((t) => {
      if (t.source_kind !== 'screen' || !t.uid || t.uid === session.uid) return false;
      return Boolean(remoteStreams[t.slot] ?? roomRef.current?.getVideoStream(t.slot));
    });
    if (!track) return null;
    const stream = remoteStreams[track.slot] ?? roomRef.current?.getVideoStream(track.slot) ?? null;
    if (!stream) return null;
    return { track, stream };
  }, [videoMeta, remoteStreams, session.uid]);

  const activeScreenStage = localScreenStream
    ? {
        uid: session.uid,
        label: l(
          `${cleanDisplayName(session.uid)}（我）正在共享屏幕`,
          `${cleanDisplayName(session.uid)} (You) is sharing screen`
        ),
        stream: localScreenStream,
      }
    : activeRemoteScreen
      ? {
          uid: activeRemoteScreen.track.uid,
          label: l(
            `${cleanDisplayName(activeRemoteScreen.track.uid)} 正在共享屏幕`,
            `${cleanDisplayName(activeRemoteScreen.track.uid)} is sharing screen`
          ),
          stream: activeRemoteScreen.stream,
        }
      : null;

  // Build unified participant cards: Self + every real remote peer (from audio grants or active videoMeta)
  const selfNetwork = useMemo<ParticipantNetworkQuality | undefined>(() => {
    if (status !== 'connected' || !stats?.networkQuality) return undefined;
    return {
      level: stats.networkQuality,
      rttMs: stats.rttMs ?? stats.listenRttMs ?? null,
      lossPct: stats.lossPct ?? 0,
      upKbps: stats.upKbps ?? 0,
      downKbps: stats.downKbps ?? 0,
    };
  }, [status, stats]);

  // Periodically share our lightweight network quality grade with peers in this room (ephemeral, zero DB write)
  useEffect(() => {
    if (status !== 'connected' || !selfNetwork) return;
    const now = Date.now();
    const prev = lastNetReportRef.current;
    const levelChanged = prev.level !== selfNetwork.level;
    if (!levelChanged && now - prev.at < 8000) return;
    lastNetReportRef.current = { level: selfNetwork.level, at: now };
    if (guestAccess) {
      void fetch(
        resolveApiUrl(`/api/meet/public/${encodeURIComponent(guestAccess.shareToken)}/media-state`),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            guestId: guestAccess.guestId,
            uid: session.uid,
            displayName: guestAccess.displayName,
            network: {
              level: selfNetwork.level,
              rttMs: selfNetwork.rttMs ?? null,
              lossPct: selfNetwork.lossPct ?? 0,
              upKbps: selfNetwork.upKbps ?? 0,
              downKbps: selfNetwork.downKbps ?? 0,
            },
          }),
        }
      ).catch(() => {});
      return;
    }
    void invokePluginAction('official.rtc-tytalk', 'update_network_quality', {
      meetingId: session.meetingId,
      uid: session.uid,
      level: selfNetwork.level,
      rttMs: selfNetwork.rttMs ?? null,
      lossPct: selfNetwork.lossPct ?? 0,
      upKbps: selfNetwork.upKbps ?? 0,
      downKbps: selfNetwork.downKbps ?? 0,
    }).catch(() => {});
  }, [status, session.meetingId, session.uid, selfNetwork]);

  const participants = useMemo<ParticipantView[]>(() => {
    const map = new Map<string, ParticipantView>();
    const freshPeerNet = (st?: RemoteMediaState): ParticipantNetworkQuality | undefined => {
      if (!st?.network) return undefined;
      if (st.network.updatedAt && Date.now() - st.network.updatedAt > 45_000) return undefined;
      return st.network;
    };

    const selfMicLive = speaking && !micMuted;
    map.set(session.uid, {
      uid: session.uid,
      displayName: guestAccess?.displayName || cleanDisplayName(session.uid),
      isSelf: true,
      isHost: session.role === 'moderator',
      audioActive: selfMicLive,
      micMuted: !selfMicLive,
      audioLevel: selfMicLive ? (stats?.micLevel ?? 0) : 0,
      cameraStream: cameraActive ? localCamStream : null,
      network: selfNetwork,
    });

    // 1. Seed ALL remote participants from the server-authoritative room roster first
    //    (so muted joiners in shared group meetings appear immediately without needing to unmute!)
    const seenUserIds = new Set<string>(currentUserId ? [currentUserId] : []);
    const sortedRoster = Object.values(peerMediaStates).sort(
      (a, b) => (a.joinedAt ?? 0) - (b.joinedAt ?? 0)
    );
    for (const st of sortedRoster) {
      if (!st.uid || st.uid === session.uid) continue;
      if (st.userId && seenUserIds.has(st.userId)) continue;
      if (st.userId) seenUserIds.add(st.userId);
      const isMuted = !st.speaking || st.micMuted;
      map.set(st.uid, {
        uid: st.uid,
        displayName: st.displayName || cleanDisplayName(st.uid),
        isSelf: false,
        isHost: st.role === 'moderator',
        audioActive: !isMuted,
        micMuted: isMuted,
        audioLevel: 0,
        cameraStream: null,
        network: freshPeerNet(st),
      });
    }

    // 2. Overlay live SFU audio slot grants & audio levels
    for (const g of grants) {
      if (!g.uid || g.uid === session.uid) continue;
      const reported = peerMediaStates[g.uid];
      const peerMuted = reported ? reported.micMuted : false;
      const peerAudioLive = !peerMuted;
      const existing = map.get(g.uid);
      const level = peerAudioLive ? (stats?.remoteLevels?.[g.slot] ?? 0) : 0;
      if (existing) {
        existing.audioActive = peerAudioLive;
        existing.micMuted = peerMuted;
        existing.audioLevel = Math.max(existing.audioLevel, level);
        if (!existing.network) existing.network = freshPeerNet(reported);
      } else {
        map.set(g.uid, {
          uid: g.uid,
          displayName: reported?.displayName || cleanDisplayName(g.uid),
          isSelf: false,
          isHost: reported?.role === 'moderator',
          audioActive: peerAudioLive,
          micMuted: peerMuted,
          audioLevel: level,
          cameraStream: null,
          network: freshPeerNet(reported),
        });
      }
    }

    // 3. Overlay active camera streams declared by TyTalk video signaling (`videoMeta`)
    for (const t of videoMeta) {
      if (!t.uid || t.uid === session.uid || t.source_kind !== 'camera') continue;
      const stream = remoteStreams[t.slot] ?? roomRef.current?.getVideoStream(t.slot) ?? null;
      const reported = peerMediaStates[t.uid];
      const existing = map.get(t.uid);
      if (existing) {
        existing.cameraTrack = t;
        existing.cameraStream = stream;
        if (!existing.network) existing.network = freshPeerNet(reported);
      } else {
        const peerMuted = reported ? reported.micMuted : true;
        map.set(t.uid, {
          uid: t.uid,
          displayName: reported?.displayName || cleanDisplayName(t.uid),
          isSelf: false,
          isHost: reported?.role === 'moderator',
          audioActive: !peerMuted,
          micMuted: peerMuted,
          audioLevel: 0,
          cameraTrack: t,
          cameraStream: stream,
          network: freshPeerNet(reported),
        });
      }
    }

    for (const peer of map.values()) {
      peer.reconnecting = peer.isSelf ? recovery !== 'connected' : peerMediaStates[peer.uid]?.reconnecting;
      if (peer.reconnecting) {
        peer.network = undefined;
        peer.audioActive = false;
        peer.audioLevel = 0;
      }
    }
    return [...map.values()];
  }, [
    recovery,
    session.uid,
    session.role,
    currentUserId,
    speaking,
    micMuted,
    cameraActive,
    localCamStream,
    grants,
    peerMediaStates,
    videoMeta,
    remoteStreams,
    stats,
    selfNetwork,
  ]);

  // Debounced (>4s) gentle weak-network notice so users understand whether self or peer is lagging
  const weakNetCandidate = useMemo(() => {
    if (status !== 'connected') return null;
    if (selfNetwork?.level === 'poor') {
      return {
        kind: 'self' as const,
        key: 'self',
        name: '',
        rttMs: selfNetwork.rttMs,
        lossPct: selfNetwork.lossPct,
      };
    }
    const sharerUid = activeScreenStage?.uid;
    const poorPeer =
      participants.find(
        (p) =>
          !p.isSelf &&
          p.network?.level === 'poor' &&
          (p.uid === sharerUid || p.audioActive || Boolean(p.cameraStream) || participants.length <= 2)
      ) ?? null;
    if (poorPeer && poorPeer.network) {
      return {
        kind: 'peer' as const,
        key: `peer:${poorPeer.uid}`,
        name: poorPeer.displayName,
        rttMs: poorPeer.network.rttMs,
        lossPct: poorPeer.network.lossPct,
      };
    }
    return null;
  }, [status, selfNetwork, participants, activeScreenStage?.uid]);

  const weakNetKey = weakNetCandidate?.key ?? '';
  useEffect(() => {
    if (!weakNetKey) {
      setWeakNetBanner(null);
      setDismissedWeakKey(null);
      return;
    }
    const timer = window.setTimeout(() => {
      if (weakNetCandidate) {
        setWeakNetBanner(weakNetCandidate);
      }
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [weakNetKey]);

  // Keep visible weak-network banner metrics fresh while network stays poor
  useEffect(() => {
    if (weakNetBanner && weakNetCandidate && weakNetBanner.key === weakNetCandidate.key) {
      setWeakNetBanner(weakNetCandidate);
    }
  }, [weakNetCandidate]);

  // Play gentle outgoing ringback tone while caller is waiting for peer(s) to answer
  const isWaitingForFirstAnswer =
    status === 'connected' &&
    participants.length <= 1 &&
    callInvites.some((i) => i.status === 'ringing');

  useEffect(() => {
    if (!isWaitingForFirstAnswer) return;
    const handle = startOutgoingRingback();
    return () => handle.stop();
  }, [isWaitingForFirstAnswer]);

  const isMicOn = speaking && !micMuted;
  const isDirectOneOnOneCall =
    Boolean(session.channelId?.startsWith('chn_dm_')) ||
    (session.mode === 'call' &&
      participants.length <= 2 &&
      !callInvites.some((i) => i.status === 'ringing'));

  const interruptedPeers = participants.filter(p => !p.isSelf && p.reconnecting);
  const recoveryNotice = status === 'error'
    ? l('入会失败，请尽快重试', 'Could not join. Retry now.')
    : status === 'connecting' ? l('正在加入会议…', 'Joining…')
    : recovery === 'offline' ? l('网络已断开，等待网络恢复', 'Offline — waiting for network')
    : recovery === 'reconnecting' ? l('正在重新连接音视频…', 'Reconnecting media…')
    : interruptedPeers.length
      ? l(`${interruptedPeers.map(p => p.displayName).join('、')} 网络中断，正在重连`,
          `${interruptedPeers.map(p => p.displayName).join(', ')} disconnected, reconnecting`)
      : '';

  // ==================== Floating Mini Capsule (Minimized Mode) ====================
  if (minimized) {
    return (
      <div className="fixed bottom-5 right-5 z-50 rounded-2xl border border-slate-700/90 bg-slate-900/95 backdrop-blur-xl shadow-2xl overflow-hidden w-80">
        {activeScreenStage && (
          <div className="relative h-32 bg-black border-b border-slate-800">
            <StreamVideo stream={activeScreenStage.stream} className="w-full h-full object-contain" />
            <span className="absolute bottom-1.5 left-2 px-2 py-0.5 rounded bg-black/70 text-[10px] text-emerald-300">
              {activeScreenStage.label}
            </span>
          </div>
        )}
        {!activeScreenStage && activeStageDoc && (
          <button
            type="button"
            onClick={() => setMinimized(false)}
            className="w-full px-3.5 py-2 border-b border-slate-800 bg-emerald-500/10 hover:bg-emerald-500/15 flex items-center gap-2 text-left cursor-pointer"
          >
            <Presentation className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span className="text-[11px] text-emerald-200 truncate">
              {l(`正在演示：${activeStageDoc.title}`, `Presenting: ${activeStageDoc.title}`)}
            </span>
          </button>
        )}
        <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <SignalBars level={selfNetwork?.level} size="sm" />
              <span className="text-xs font-semibold text-white truncate">{localizeText(session.roomName)}</span>
            </div>
            <div className="text-[11px] font-mono text-slate-400 mt-0.5">
              {recoveryNotice || `${formatDuration(elapsedSec)} · ${l(`${participants.length} 人在线`, `${participants.length} online`)}`}
              {selfNetwork?.rttMs != null ? ` · ${Math.round(selfNetwork.rttMs)}ms` : ''}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={() => void handleToggleMic()}
              title={isMicOn ? l('静音', 'Mute') : l('开启麦克风', 'Unmute Mic')}
              className={`p-2 rounded-full cursor-pointer transition ${
                isMicOn
                  ? 'bg-slate-800 hover:bg-slate-700 text-emerald-400'
                  : 'bg-rose-500/20 hover:bg-rose-500/30 text-rose-300'
              }`}
            >
              {isMicOn ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
            </button>
            <button
              onClick={() => setMinimized(false)}
              title={l('回到会议室', 'Return to Meeting')}
              className="p-2 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => void handleLeave()}
              title={l('离开会议', 'Leave Meeting')}
              className="p-2 rounded-full bg-rose-600 hover:bg-rose-500 text-white cursor-pointer"
            >
              <PhoneOff className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ==================== Participant Tile Renderer ====================
  const renderParticipantTile = (p: ParticipantView, size: 'large' | 'normal' | 'strip' = 'normal') => {
    const isSpeakingNow = p.audioActive && p.audioLevel > 0.04;
    const isPinned = pinnedUid === p.uid;
    const initial = p.displayName.slice(0, 2).toUpperCase();
    const grad = avatarGradientFor(p.displayName);

    return (
      <div
        key={p.uid}
        className={`group relative rounded-2xl overflow-hidden bg-slate-900 border transition-all flex items-center justify-center ${
          isSpeakingNow
            ? 'border-emerald-400 ring-2 ring-emerald-400/40'
            : 'border-slate-800 hover:border-slate-700'
        } ${
          size === 'strip'
            ? 'h-28 w-44 shrink-0'
            : size === 'large'
              ? 'w-full h-full min-h-[340px]'
              : 'w-full aspect-video min-h-[180px]'
        }`}
      >
        {p.cameraStream ? (
          <StreamVideo
            stream={p.cameraStream}
            mirror={p.isSelf}
            className="w-full h-full object-cover bg-black"
          />
        ) : (
          <div className="flex flex-col items-center justify-center gap-2.5 p-4 select-none">
            <div className="relative">
              {isSpeakingNow && (
                <span className="absolute -inset-2 rounded-full bg-emerald-400/20 animate-ping" />
              )}
              <div
                className={`relative rounded-full bg-gradient-to-br ${grad} flex items-center justify-center font-bold text-white shadow-xl ${
                  size === 'strip'
                    ? 'w-11 h-11 text-sm'
                    : size === 'large'
                      ? 'w-24 h-24 text-2xl'
                      : 'w-16 h-16 text-lg'
                }`}
              >
                {initial}
              </div>
            </div>
            {size !== 'strip' && (
              <div className="text-xs text-slate-400">
                {p.reconnecting ? l('正在重连…', 'Reconnecting…') : p.isSelf && !isMicOn
                  ? l('已静音 · 点击下方麦克风发言', 'Muted · Click mic below to speak')
                  : !p.isSelf && p.micMuted
                    ? l('对方已静音', 'Muted')
                    : isSpeakingNow
                      ? l('正在发言...', 'Speaking...')
                      : l('语音在线 · 摄像头未开启', 'Audio connected · Camera off')}
              </div>
            )}
          </div>
        )}

        {p.reconnecting && (
          <span className="absolute top-2 left-2 z-10 rounded-lg bg-amber-950/95 px-2 py-1 text-xs text-amber-100">
            {l('网络中断 · 重连中', 'Disconnected · Reconnecting')}
          </span>
        )}
        {/* Top-right hover controls: Pin & ABR quality */}
        <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5 opacity-0 group-hover:opacity-100 transition-opacity">
          {p.cameraTrack && (
            <select
              onClick={(e) => e.stopPropagation()}
              onChange={(e) =>
                roomRef.current?.setVideoLayer(
                  p.uid,
                  e.target.value as 'auto' | 'f' | 'h' | 'q'
                )
              }
              className="rounded-lg bg-black/70 backdrop-blur border border-white/15 text-[10px] px-2 py-1 text-slate-200 cursor-pointer"
            >
              <option value="auto">{l('清晰度：自动', 'Quality: Auto')}</option>
              <option value="f">{l('超清', 'HD')}</option>
              <option value="h">{l('标清', 'SD')}</option>
              <option value="q">{l('流畅', 'Smooth')}</option>
            </select>
          )}
          <button
            onClick={() => {
              setPinnedUid(isPinned ? null : p.uid);
              if (!isPinned) setLayoutMode('speaker');
            }}
            title={isPinned ? l('取消固定主画面', 'Unpin') : l('固定为主画面', 'Pin to Stage')}
            className="p-1.5 rounded-lg bg-black/65 hover:bg-black/85 border border-white/10 text-slate-200 cursor-pointer"
          >
            {isPinned ? <PinOff className="w-3.5 h-3.5 text-amber-300" /> : <Pin className="w-3.5 h-3.5" />}
          </button>
        </div>

        {/* Bottom-left name pill + live signal bars */}
        <div className="absolute bottom-2.5 left-2.5 max-w-[88%] flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-black/65 backdrop-blur-md text-xs text-white">
          {p.micMuted ? (
            <MicOff className="w-3 h-3 text-rose-400 shrink-0" />
          ) : (
            <Mic className={`w-3 h-3 shrink-0 ${isSpeakingNow ? 'text-emerald-400' : 'text-slate-300'}`} />
          )}
          {p.isHost && <Crown className="w-3 h-3 text-amber-400 shrink-0" />}
          <span className="truncate font-medium">
            {p.displayName}
            {p.isSelf ? l('（我）', ' (You)') : ''}
          </span>
          {p.network && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setInspectedNetUid((cur) => (cur === p.uid ? null : p.uid));
              }}
              title={formatNetworkTooltip(p.displayName, p.network, l)}
              className="ml-0.5 pl-1 border-l border-white/15 inline-flex items-center gap-1 cursor-pointer hover:opacity-100 opacity-90 shrink-0"
            >
              <SignalBars level={p.network.level} size="sm" />
              {p.network.level === 'poor' && size !== 'strip' && (
                <span className="text-[10px] text-rose-300 font-medium">{l('弱网', 'Weak')}</span>
              )}
            </button>
          )}
        </div>
        {inspectedNetUid === p.uid && p.network && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute bottom-11 left-2.5 z-20 rounded-xl border border-slate-700/90 bg-slate-950/95 backdrop-blur-md px-2.5 py-1.5 text-[11px] text-slate-200 shadow-xl flex items-center gap-2"
          >
            <SignalBars level={p.network.level} size="sm" />
            <span className={`font-medium ${getNetworkQualityMeta(p.network.level, l).textClass}`}>
              {getNetworkQualityMeta(p.network.level, l).label}
            </span>
            {p.network.rttMs != null && (
              <span className="font-mono text-slate-300">{Math.round(p.network.rttMs)}ms</span>
            )}
            {p.network.lossPct != null && (
              <span className="font-mono text-slate-400">
                {l('丢包', 'Loss')} {p.network.lossPct.toFixed(1)}%
              </span>
            )}
            <button
              type="button"
              onClick={() => setInspectedNetUid(null)}
              className="text-slate-500 hover:text-white cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>
    );
  };

  // Determine main stage layout (Screen Share > Speaker View > Adaptive Gallery)
  const speakerTarget =
    participants.find((p) => p.uid === pinnedUid) ??
    participants.find((p) => p.cameraStream) ??
    participants.find((p) => p.audioActive && p.audioLevel > 0.04) ??
    participants[0];

  const galleryGridClass =
    participants.length <= 1
      ? 'grid-cols-1 max-w-2xl mx-auto w-full'
      : participants.length === 2
        ? 'grid-cols-1 md:grid-cols-2 max-w-5xl mx-auto w-full'
        : participants.length <= 4
          ? 'grid-cols-1 sm:grid-cols-2 max-w-5xl mx-auto w-full'
          : 'grid-cols-2 lg:grid-cols-3 max-w-6xl mx-auto w-full';

  const rtt = selfNetwork?.rttMs ?? stats?.listenRttMs ?? null;
  const selfNetMeta = getNetworkQualityMeta(
    status === 'error' ? 'poor' : selfNetwork?.level,
    l
  );
  const sharerParticipant = activeScreenStage
    ? participants.find((p) => p.uid === activeScreenStage.uid)
    : undefined;

  return (
    <div
      onPointerDown={() => void roomRef.current?.unlockAudio().catch(() => {})}
      className={`meeting-stage-dark fixed inset-0 z-50 bg-[#0b0f19] text-slate-100 flex flex-col select-none ${
        macDesktop ? '' : 'safe-pt'
      }`}
    >
      {/* Top Minimal Meeting Header */}
      <header
        data-tauri-drag-region={macDesktop ? '' : undefined}
        onDoubleClick={macDesktop ? (e) => void handleTitlebarDoubleClick(e) : undefined}
        className={`h-14 ${macDesktop ? 'pl-[84px] pr-3 sm:pr-5' : 'px-3 sm:px-5'} border-b border-slate-800/80 bg-slate-950/70 backdrop-blur flex items-center justify-between gap-2 sm:gap-4 shrink-0 min-w-0`}
      >
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1 overflow-visible">
          <div className="relative shrink-0">
            <button
              onClick={() => setShowTelemetry((v) => !v)}
              title={formatNetworkTooltip(l('本端', 'You'), selfNetwork, l)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs cursor-pointer"
            >
              <SignalBars level={status === 'error' ? 'poor' : selfNetwork?.level} size="md" />
              {status === 'connected' && selfNetwork && (
                <span className={`hidden sm:inline font-medium ${selfNetMeta.textClass}`}>
                  {selfNetMeta.label}
                </span>
              )}
              {status === 'connected' && rtt != null && (
                <span className="font-mono text-[11px] text-slate-400">{Math.round(rtt)}ms</span>
              )}
              <span className="text-slate-600 hidden sm:inline">·</span>
              <span className="font-mono text-slate-300">
                {status === 'connected' ? formatDuration(elapsedSec) : status === 'error' ? l('断开', 'Offline') : l('连接中', 'Joining')}
              </span>
            </button>
            {showTelemetry && (
              <div className="absolute left-0 top-10 z-40 w-80 max-w-[90vw] rounded-2xl border border-slate-700/90 bg-slate-900/98 backdrop-blur-xl p-3.5 shadow-2xl space-y-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-2 font-semibold text-white">
                    <SignalBars level={status === 'error' ? 'poor' : selfNetwork?.level} size="md" />
                    <span>{l('通话网络质量', 'Call Network Quality')}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded-md border text-[10px] font-medium ${selfNetMeta.badgeClass}`}
                    >
                      {status === 'error' ? l('已断开', 'Disconnected') : selfNetMeta.label}
                    </span>
                  </div>
                  <button
                    onClick={() => setShowTelemetry(false)}
                    className="p-0.5 rounded text-slate-400 hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* 3 Plain-Language User Metrics */}
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-xl bg-slate-950/80 border border-slate-800 px-2.5 py-2">
                    <div className="text-[10px] text-slate-400">{l('综合状态', 'Status')}</div>
                    <div className={`mt-0.5 text-sm font-semibold ${selfNetMeta.textClass}`}>
                      {status === 'error' ? l('断开', 'Down') : selfNetMeta.label}
                    </div>
                  </div>
                  <div className="rounded-xl bg-slate-950/80 border border-slate-800 px-2.5 py-2">
                    <div className="text-[10px] text-slate-400">{l('网络延迟', 'Latency')}</div>
                    <div className="mt-0.5 text-sm font-semibold font-mono text-slate-100">
                      {rtt != null ? `${Math.round(rtt)} ms` : '—'}
                    </div>
                  </div>
                  <div className="rounded-xl bg-slate-950/80 border border-slate-800 px-2.5 py-2">
                    <div className="text-[10px] text-slate-400">{l('近期丢包', 'Loss (3s)')}</div>
                    <div
                      className={`mt-0.5 text-sm font-semibold font-mono ${
                        (selfNetwork?.lossPct ?? 0) >= 5
                          ? 'text-rose-400'
                          : (selfNetwork?.lossPct ?? 0) >= 1.5
                            ? 'text-amber-400'
                            : 'text-slate-100'
                      }`}
                    >
                      {selfNetwork?.lossPct != null ? `${selfNetwork.lossPct.toFixed(1)}%` : '0.0%'}
                    </div>
                  </div>
                </div>

                {/* Compact Live Throughput Row */}
                <div className="flex items-center justify-between text-[11px] text-slate-400 px-1">
                  <span>
                    ↑ {l('上行', 'Up')} <span className="font-mono text-slate-200">{formatKbps(selfNetwork?.upKbps)}</span>
                  </span>
                  <span>
                    ↓ {l('下行', 'Down')} <span className="font-mono text-slate-200">{formatKbps(selfNetwork?.downKbps)}</span>
                  </span>
                </div>

                {/* Peer Network Overview (helps participants immediately tell whose side is lagging) */}
                {participants.some((p) => !p.isSelf && p.network) && (
                  <div className="border-t border-slate-800 pt-2 space-y-1.5">
                    <div className="text-[10px] font-medium text-slate-400">
                      {l('其他参会人网络', 'Participants Network')}
                    </div>
                    <div className="space-y-1 max-h-28 overflow-y-auto">
                      {participants
                        .filter((p) => !p.isSelf)
                        .map((p) => {
                          const pm = getNetworkQualityMeta(p.network?.level, l);
                          return (
                            <div
                              key={p.uid}
                              className="flex items-center justify-between gap-2 text-[11px] px-2 py-1 rounded-lg bg-slate-950/60"
                            >
                              <span className="truncate text-slate-200">{p.displayName}</span>
                              <span className="inline-flex items-center gap-1.5 shrink-0">
                                <SignalBars level={p.network?.level} size="sm" />
                                <span className={pm.textClass}>{pm.label}</span>
                                {p.network?.rttMs != null && (
                                  <span className="font-mono text-[10px] text-slate-400">
                                    {Math.round(p.network.rttMs)}ms
                                  </span>
                                )}
                              </span>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                )}

                {/* Folded Technical Diagnostics for Admins / Troubleshooting */}
                <details className="border-t border-slate-800 pt-2 text-[11px] text-slate-400">
                  <summary className="cursor-pointer select-none inline-flex items-center gap-1 text-slate-400 hover:text-slate-200">
                    <Info className="w-3 h-3 text-indigo-400" />
                    {l('更多技术诊断', 'Technical Diagnostics')}
                  </summary>
                  <div className="mt-2 space-y-1 font-mono text-[10px] text-slate-400">
                    <div className="truncate">
                      {l('服务集群：', 'Cluster: ')}
                      {session.baseUrl}
                    </div>
                    <div>
                      {l('媒体节点：', 'Media Node: ')}
                      {nodeId || l('自动调度中', 'Auto-routing')}
                    </div>
                    <div>
                      {l('WebRTC：', 'WebRTC: ')}
                      {stats?.listenState ?? status} / {stats?.publishState ?? 'standby'}
                    </div>
                    <button
                      onClick={() => void roomRef.current?.subscribeVideo({ videoSlots: 5 }).catch(() => {})}
                      className="mt-1.5 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer font-sans"
                    >
                      <RefreshCw className="w-3 h-3" /> {l('重新拉取远端媒体流', 'Resubscribe Remote Streams')}
                    </button>
                  </div>
                </details>
              </div>
            )}
          </div>

          <div className="min-w-0 flex items-center gap-2">
            <div className="text-sm font-semibold text-white truncate">{localizeText(session.roomName)}</div>
            {meetingPolicy?.timerActive && typeof meetingPolicy.remainingSec === 'number' && (
              <span
                title={l(
                  `多人会议单次连续最长 ${Math.max(1, Math.round((meetingPolicy.maxDurationSec || 3600) / 60))} 分钟，到期后可重新发起新会议继续`,
                  `Group sessions run up to ${Math.max(1, Math.round((meetingPolicy.maxDurationSec || 3600) / 60))} minutes continuously; start a new meeting anytime to continue`
                )}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-mono shrink-0 ${
                  meetingPolicy.remainingSec <= 300
                    ? 'bg-rose-500/20 border-rose-500/40 text-rose-200'
                    : 'bg-amber-500/15 border-amber-500/35 text-amber-200'
                }`}
              >
                <span>⏱ {formatDuration(meetingPolicy.remainingSec)}</span>
              </span>
            )}
          </div>

          <button
            onClick={handleCopyRoomId}
            className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-[11px] font-mono text-slate-400 hover:text-white cursor-pointer"
            title={l('复制会议号邀请同事加入', 'Copy Room ID to invite colleagues')}
          >
            {copiedId ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
            {session.roomId}
          </button>

          {(activeShareToken || !isGuest) && (
            <button
              type="button"
              onClick={() => setShowShareModal(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-[11px] font-medium text-emerald-300 cursor-pointer shrink-0"
              title={l('分享 Web 入会链接与二维码（Chrome 免登录入会）', 'Share Chrome Web link & QR code')}
            >
              <QrCode className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">{l('分享 / 二维码', 'Share / QR')}</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {androidAudioRouteSupported && (
            <button
              type="button"
              onClick={() => void handleCycleAndroidAudioRoute()}
              title={
                audioRouteState?.activeRoute === 'bluetooth'
                  ? audioRouteState.bluetoothName || l('当前使用蓝牙音频，点击切换', 'Bluetooth active — tap to switch')
                  : audioRouteState?.activeRoute === 'wired'
                    ? l('当前使用有线耳机，点击切换', 'Headset active — tap to switch')
                    : audioRouteState?.activeRoute === 'earpiece'
                      ? l('当前使用听筒，点击切换扬声器', 'Earpiece active — tap for speaker')
                      : l('当前使用扬声器，点击切换音频输出', 'Speaker active — tap to switch')
              }
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer whitespace-nowrap ${
                audioRouteState?.activeRoute === 'bluetooth'
                  ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                  : audioRouteState?.activeRoute === 'wired'
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-200'
              }`}
            >
              {audioRouteState?.activeRoute === 'bluetooth' ? (
                <Bluetooth className="w-3.5 h-3.5 shrink-0" />
              ) : audioRouteState?.activeRoute === 'wired' ? (
                <Headphones className="w-3.5 h-3.5 shrink-0" />
              ) : audioRouteState?.activeRoute === 'earpiece' ? (
                <Volume1 className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <Volume2 className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="max-w-[72px] truncate">
                {audioRouteState?.activeRoute === 'bluetooth'
                  ? audioRouteState.bluetoothName || l('蓝牙', 'BT')
                  : audioRouteState?.activeRoute === 'wired'
                    ? l('耳机', 'Headset')
                    : audioRouteState?.activeRoute === 'earpiece'
                      ? l('听筒', 'Earpiece')
                      : l('扬声器', 'Speaker')}
              </span>
            </button>
          )}
          {!activeScreenStage && !activeStageDoc && (
            <button
              onClick={() => setLayoutMode((m) => (m === 'gallery' ? 'speaker' : 'gallery'))}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs text-slate-200 cursor-pointer whitespace-nowrap"
            >
              {layoutMode === 'gallery' ? (
                <>
                  <LayoutPanelTop className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span className="hidden sm:inline">{l('演讲者视图', 'Speaker View')}</span>
                </>
              ) : (
                <>
                  <Grid className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span className="hidden sm:inline">{l('宫格视图', 'Gallery View')}</span>
                </>
              )}
            </button>
          )}
          <button
            onClick={() => setMinimized(true)}
            className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs text-slate-200 cursor-pointer whitespace-nowrap"
            title={l('收起为右下角小窗，继续使用消息与文档', 'Minimize to floating capsule')}
          >
            <Minimize2 className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">{l('小窗悬浮', 'Minimize')}</span>
          </button>
        </div>
      </header>

      <div className="flex items-center justify-between gap-2 px-3 py-1 bg-slate-950/80 text-xs shrink-0">
        <span role="status" title={recoveryNotice} className="min-w-0 truncate text-amber-300">{recoveryNotice}</span>
        <button type="button" onClick={() => void reconnectNow()} disabled={manualRetry || status === 'connecting'}
          className="shrink-0 inline-flex gap-1.5 items-center rounded-lg bg-slate-800 px-3 py-2 text-slate-100 hover:bg-slate-700 disabled:opacity-60">
          <RefreshCw className={`w-3.5 h-3.5 ${manualRetry ? 'animate-spin' : ''}`} />
          {manualRetry ? l('正在重连…', 'Reconnecting…') : l('立即重连', 'Reconnect now')}
        </button>
      </div>
      {/* Main Content Stage + Optional Participants Sidebar */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        <div className="flex-1 flex flex-col min-w-0 p-5 overflow-y-auto">
          {status === 'error' && (
            <div className="mb-4 rounded-xl bg-rose-950/70 border border-rose-500/40 px-4 py-3 text-xs text-rose-200">
              {l('无法建立 TyTalk 音视频连接：', 'Failed to establish TyTalk connection: ')}
              {errorMsg}
            </div>
          )}

          {/* Actionable Media Permission / Device Recovery Banner */}
          {mediaAlert && (
            <div className="mb-4 rounded-2xl border border-amber-500/45 bg-amber-950/50 px-4 py-3 text-xs text-amber-100 shadow-lg space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-1 min-w-0">
                    <div className="font-semibold text-amber-200">{mediaAlert.info.title}</div>
                    <div className="text-amber-100/85 leading-relaxed">{mediaAlert.info.detail}</div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setMediaAlert(null)}
                  className="p-1 rounded-lg text-amber-300/70 hover:text-white cursor-pointer shrink-0"
                  title={l('关闭提示', 'Dismiss')}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2 pl-6">
                {mediaAlert.info.isPermissionDenied && macDesktop && (
                  <button
                    type="button"
                    disabled={repairingPerms}
                    onClick={() => void handleRepairMediaPermissions()}
                    className="keep-white inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                  >
                    <Wrench className="w-3.5 h-3.5" />
                    {repairingPerms
                      ? l('正在重置授权…', 'Resetting...')
                      : l('一键修复 macOS 权限并重试', 'One-Click Repair macOS Permissions')}
                  </button>
                )}
                {mediaAlert.info.isPermissionDenied && desktopClient && (
                  <button
                    type="button"
                    onClick={() => void openNativePrivacySettings(mediaAlert.kind)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 cursor-pointer"
                  >
                    <Settings className="w-3.5 h-3.5" />
                    {l('打开系统隐私设置', 'Open System Privacy Settings')}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (mediaAlert.kind === 'camera') void handleToggleCamera();
                    else void handleToggleMic();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white cursor-pointer keep-white"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  {mediaAlert.kind === 'camera'
                    ? l('重试开启视频', 'Retry Camera')
                    : l('重试开启麦克风', 'Retry Mic')}
                </button>
              </div>
            </div>
          )}

          {/* Live Ringing Invite Banner inside active call */}
          {callInvites.some((i) => i.status === 'ringing') && (
            <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-indigo-500/40 bg-indigo-950/40 px-3.5 py-2 text-xs">
              <span className="inline-flex items-center gap-1.5 text-indigo-300 font-medium">
                <span className="w-2 h-2 rounded-full bg-indigo-400 animate-ping" />
                {l('正在呼叫成员：', 'Ringing:')}
              </span>
              {callInvites
                .filter((i) => i.status === 'ringing')
                .map((inv) => (
                  <span
                    key={inv.inviteId}
                    className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-900 border border-indigo-400/30 text-slate-200"
                  >
                    <span>{inv.calleeName}</span>
                    <button
                      type="button"
                      onClick={() => void handleCancelInvite(inv.inviteId)}
                      className="text-slate-400 hover:text-rose-400 cursor-pointer"
                      title={l('取消呼叫', 'Cancel ring')}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
            </div>
          )}

          {/* Gentle Debounced Weak-Network Banner (appears only after >=4s sustained poor network) */}
          {weakNetBanner && dismissedWeakKey !== weakNetBanner.key && (
            <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-950/45 px-3.5 py-2 text-xs text-amber-100">
              <div className="flex items-center gap-2 min-w-0">
                <SignalBars level="poor" size="sm" />
                <span className="truncate">
                  {weakNetBanner.kind === 'self'
                    ? l(
                        `当前网络较差${
                          weakNetBanner.rttMs != null || weakNetBanner.lossPct != null
                            ? `（${[
                                weakNetBanner.rttMs != null ? `延迟 ${Math.round(weakNetBanner.rttMs)}ms` : '',
                                weakNetBanner.lossPct != null ? `丢包 ${weakNetBanner.lossPct.toFixed(1)}%` : '',
                              ]
                                .filter(Boolean)
                                .join(' · ')}）`
                            : ''
                        }，建议切换更稳网络或关闭摄像头保语音`,
                        `Your network is unstable${
                          weakNetBanner.rttMs != null ? ` (${Math.round(weakNetBanner.rttMs)}ms)` : ''
                        }. Consider switching Wi-Fi/5G or turning off video.`
                      )
                    : l(
                        `对方（${weakNetBanner.name}）网络波动，画面或声音可能短暂卡顿`,
                        `${weakNetBanner.name}'s network is unstable — audio or video may briefly lag.`
                      )}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setDismissedWeakKey(weakNetBanner.key)}
                className="text-amber-300/75 hover:text-white cursor-pointer shrink-0"
                title={l('暂不提示', 'Dismiss')}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {activeScreenStage && activeStageDoc && (
            <div className="mb-2.5 flex items-center justify-center">
              <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-900/95 border border-slate-700/80 shadow-lg text-xs">
                <button
                  type="button"
                  onClick={() => setStageViewPreference('doc')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg font-medium transition cursor-pointer ${
                    stageViewPreference !== 'screen'
                      ? 'keep-white bg-emerald-600 text-white'
                      : 'text-slate-300 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  <Presentation className="w-3.5 h-3.5" />
                  <span>{l(`文档演示：${activeStageDoc.title}`, `Doc: ${activeStageDoc.title}`)}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStageViewPreference('screen')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg font-medium transition cursor-pointer ${
                    stageViewPreference === 'screen'
                      ? 'keep-white bg-indigo-600 text-white'
                      : 'text-slate-300 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  <MonitorUp className="w-3.5 h-3.5" />
                  <span>{l('屏幕共享画面', 'Screen Share')}</span>
                </button>
              </div>
            </div>
          )}

          {activeStageDoc && (!activeScreenStage || stageViewPreference !== 'screen') ? (
            /* Main-Stage Synced Document / Sheet / PDF / Media Presentation */
            <div className="flex-1 flex flex-col gap-3 min-h-0">
              <MeetingStageDocViewer
                stage={activeStageDoc}
                currentUserId={currentUserId}
                isHost={session.role === 'moderator'}
                onSync={handleSyncStagePresentation}
                onStop={() => void handleStopStagePresentation()}
                onOpenDrawer={() => {
                  setShowParticipants(false);
                  setFilesDrawerPresentDefault(true);
                  setShowFilesDrawer(true);
                }}
              />
              {/* Compact Participant Filmstrip */}
              <div className="flex items-center gap-2.5 overflow-x-auto pb-1">
                {participants.map((p) => renderParticipantTile(p, 'strip'))}
              </div>
            </div>
          ) : activeScreenStage ? (
            /* Screen Share Focus Stage (Feishu / DingTalk Screen Share Mode) */
            <div className="flex-1 flex flex-col gap-3 min-h-0">
              <div className="flex-1 relative rounded-2xl border border-indigo-500/40 bg-black overflow-hidden min-h-[300px]">
                <StreamVideo
                  stream={activeScreenStage.stream}
                  className="w-full h-full object-contain bg-black"
                />
                <div className="absolute top-3 left-3 flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-600/90 text-xs font-medium text-white shadow-lg">
                    <MonitorUp className="w-3.5 h-3.5" /> {activeScreenStage.label}
                  </div>
                  {localScreenStream && screenAudioActive && (
                    <div
                      className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-black/75 border border-white/15 text-[11px] text-slate-100 shadow-lg backdrop-blur-md"
                      title={l(
                        '调节共享画面声音音量（默认 50%，避免压过人声说话；您的麦克风保持独立在线）',
                        'Adjust shared screen audio level (50% default so your voice stays clear)'
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => handleUpdateScreenAudioGain(screenAudioGain > 0 ? 0 : 0.5)}
                        className="text-emerald-300 hover:text-white cursor-pointer"
                        title={
                          screenAudioGain > 0
                            ? l('静音共享声音', 'Mute shared audio')
                            : l('恢复共享声音 (50%)', 'Restore shared audio (50%)')
                        }
                      >
                        {screenAudioGain <= 0 ? (
                          <VolumeX className="w-3.5 h-3.5 text-rose-300" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                      <span className="hidden sm:inline text-slate-300">{l('共享声', 'Audio')}</span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={Math.round(screenAudioGain * 100)}
                        onChange={(e) => handleUpdateScreenAudioGain(Number(e.target.value) / 100)}
                        className="w-16 sm:w-20 accent-emerald-400 cursor-pointer h-1"
                        aria-label={l('共享声音音量', 'Shared audio volume')}
                      />
                      <span className="w-7 text-right tabular-nums text-[10px] text-slate-300">
                        {Math.round(screenAudioGain * 100)}%
                      </span>
                    </div>
                  )}
                  {!localScreenStream &&
                    activeRemoteScreen &&
                    grants.some((g) => g.source_kind === 'music' && g.uid !== session.uid) && (
                      <div
                        className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-black/75 border border-white/15 text-[11px] text-slate-100 shadow-lg backdrop-blur-md"
                        title={l(
                          '独立调节对方共享画面声音（不影响听大家说话）',
                          'Adjust remote shared screen audio independently from voices'
                        )}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateRemoteMusicVolume(remoteMusicVolume > 0 ? 0 : 1.0)
                          }
                          className="text-emerald-300 hover:text-white cursor-pointer"
                          title={
                            remoteMusicVolume > 0
                              ? l('静音对方共享声音', 'Mute shared audio')
                              : l('恢复对方共享声音', 'Restore shared audio')
                          }
                        >
                          {remoteMusicVolume <= 0 ? (
                            <VolumeX className="w-3.5 h-3.5 text-rose-300" />
                          ) : (
                            <Volume2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <span className="hidden sm:inline text-slate-300">
                          {l('共享声', 'Audio')}
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={5}
                          value={Math.round(remoteMusicVolume * 100)}
                          onChange={(e) =>
                            handleUpdateRemoteMusicVolume(Number(e.target.value) / 100)
                          }
                          className="w-16 sm:w-20 accent-emerald-400 cursor-pointer h-1"
                          aria-label={l('对方共享声音音量', 'Remote shared audio volume')}
                        />
                        <span className="w-7 text-right tabular-nums text-[10px] text-slate-300">
                          {Math.round(remoteMusicVolume * 100)}%
                        </span>
                      </div>
                    )}
                  {!localScreenStream && activeRemoteScreen && (
                    <button
                      type="button"
                      disabled={refreshingVideo}
                      onClick={() => void handleRefreshRemoteVideo()}
                      title={l(
                        '若画面短暂卡顿或花屏，点击立刻刷新关键帧',
                        'Refresh video keyframe if stream looks blocky or frozen'
                      )}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/75 hover:bg-slate-800/90 border border-white/15 text-[11px] text-slate-200 shadow-lg backdrop-blur-md cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`w-3 h-3 text-indigo-300 ${refreshingVideo ? 'animate-spin' : ''}`}
                      />
                      <span>{l('刷新画面', 'Refresh')}</span>
                    </button>
                  )}
                  {sharerParticipant?.network &&
                    (sharerParticipant.network.level === 'poor' || sharerParticipant.network.level === 'fair') && (
                      <div
                        title={formatNetworkTooltip(sharerParticipant.displayName, sharerParticipant.network, l)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-black/75 border border-amber-500/40 text-[11px] text-amber-200 shadow-lg"
                      >
                        <SignalBars level={sharerParticipant.network.level} size="sm" />
                        <span>
                          {sharerParticipant.isSelf
                            ? l('本端网络波动', 'Your network is fluctuating')
                            : l('共享端网络波动', 'Sharer network fluctuating')}
                        </span>
                      </div>
                    )}
                </div>
              </div>
              {/* Compact Participant Filmstrip */}
              <div className="flex items-center gap-2.5 overflow-x-auto pb-1">
                {participants.map((p) => renderParticipantTile(p, 'strip'))}
              </div>
            </div>
          ) : layoutMode === 'speaker' && speakerTarget ? (
            /* Speaker Focus View */
            <div className="flex-1 flex flex-col gap-3 min-h-0 max-w-6xl mx-auto w-full">
              <div className="flex-1 min-h-0">{renderParticipantTile(speakerTarget, 'large')}</div>
              {participants.length > 1 && (
                <div className="flex items-center gap-2.5 overflow-x-auto pb-1">
                  {participants
                    .filter((p) => p.uid !== speakerTarget.uid)
                    .map((p) => renderParticipantTile(p, 'strip'))}
                </div>
              )}
            </div>
          ) : (
            /* Clean Adaptive Gallery Grid (Zero empty black boxes!) */
            <div className="flex-1 flex items-center justify-center">
              <div className={`grid gap-4 ${galleryGridClass}`}>
                {participants.map((p) => renderParticipantTile(p, 'normal'))}
              </div>
            </div>
          )}
        </div>

        {/* Collapsible Right Participants Drawer */}
        {showParticipants && (
          <aside className="absolute inset-y-0 right-0 z-20 w-72 max-w-[85vw] shadow-2xl lg:static lg:shadow-none border-l border-slate-800 bg-slate-950/95 flex flex-col shrink-0">
            <div className="h-12 px-4 border-b border-slate-800 flex items-center justify-between">
              <span className="text-xs font-semibold text-white">
                {l(`参会成员 (${participants.length})`, `Participants (${participants.length})`)}
              </span>
              <button
                onClick={() => setShowParticipants(false)}
                className="p-1 rounded text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {participants.map((p) => (
                <div
                  key={p.uid}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-900/80 border border-slate-800"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className={`w-8 h-8 rounded-full bg-gradient-to-br ${avatarGradientFor(
                        p.displayName
                      )} flex items-center justify-center text-xs font-bold text-white shrink-0`}
                    >
                      {p.displayName.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-white truncate flex items-center gap-1">
                        {p.displayName}
                        {p.isSelf && <span className="text-[10px] text-slate-400">{l('(我)', '(You)')}</span>}
                        {p.isHost && <Crown className="w-3 h-3 text-amber-400 shrink-0" />}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {p.reconnecting ? l('正在重连…', 'Reconnecting…') : p.cameraStream
                          ? l('视频已开启', 'Camera on')
                          : p.audioActive
                            ? l('语音在线', 'Audio on')
                            : l('静音中', 'Muted')}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {p.network && (
                      <span
                        title={formatNetworkTooltip(p.displayName, p.network, l)}
                        className="inline-flex items-center px-1"
                      >
                        <SignalBars level={p.network.level} size="sm" />
                      </span>
                    )}
                    {p.micMuted ? (
                      <MicOff className="w-3.5 h-3.5 text-rose-400" />
                    ) : (
                      <Mic className="w-3.5 h-3.5 text-emerald-400" />
                    )}
                    {p.cameraStream ? (
                      <Video className="w-3.5 h-3.5 text-indigo-400" />
                    ) : (
                      <VideoOff className="w-3.5 h-3.5 text-slate-600" />
                    )}
                  </div>
                </div>
              ))}
            </div>
          </aside>
        )}

        {/* Collapsible Right Meeting Files & Knowledge Docs Drawer */}
        {showFilesDrawer && (
          <MeetingFilesDrawer
            meetingId={session.meetingId}
            channelId={session.channelId}
            currentUserId={currentUserId}
            isHost={session.role === 'moderator'}
            files={meetingFiles}
            activeStage={activeStageDoc}
            defaultPresentMode={filesDrawerPresentDefault}
            onClose={() => setShowFilesDrawer(false)}
            onFileShared={(file, stage) => {
              setMeetingFiles((prev) => [file, ...prev.filter((item) => item.id !== file.id)]);
              if (stage) {
                setActiveStageDoc(stage);
                setStageViewPreference('doc');
              }
            }}
            onFileRemoved={(fileId, stageCleared) => {
              setMeetingFiles((prev) => prev.filter((item) => item.id !== fileId));
              if (stageCleared) {
                setActiveStageDoc((cur) => (cur?.fileId === fileId ? null : cur));
              }
            }}
            onStartStage={(file) => void handleStartStagePresentation(file)}
            onToast={onToast}
          />
        )}
      </div>

      {/* Centered Bottom Meeting Control Dock */}
      <footer
        className={`min-h-[76px] sm:min-h-20 py-2 sm:py-2.5 safe-pb px-1.5 sm:px-6 border-t border-slate-800/80 bg-slate-950/90 backdrop-blur grid ${
          isGuest ? 'grid-cols-5' : 'grid-cols-7'
        } gap-0.5 sm:flex sm:items-center sm:justify-center sm:gap-5 shrink-0 relative overflow-visible z-20`}
      >
        {/* 1. Unified Mic Toggle */}
        <button
          disabled={status !== 'connected' || busyAction !== null}
          onClick={() => void handleToggleMic()}
          className="min-w-0 flex flex-col items-center justify-center gap-1 group cursor-pointer disabled:opacity-40"
        >
          <span
            className={`w-10 h-10 sm:w-11 sm:h-11 rounded-xl sm:rounded-2xl flex items-center justify-center transition ${
              isMicOn
                ? 'bg-slate-800 group-hover:bg-slate-700 text-emerald-400 border border-emerald-500/30'
                : 'bg-rose-500/20 group-hover:bg-rose-500/30 text-rose-300 border border-rose-500/40'
            }`}
          >
            {isMicOn ? <Mic className="w-[18px] h-[18px] sm:w-5 sm:h-5" /> : <MicOff className="w-[18px] h-[18px] sm:w-5 sm:h-5" />}
          </span>
          <span className="text-[10px] sm:text-[11px] leading-tight text-slate-300 whitespace-nowrap max-w-full truncate">
            <span className="sm:hidden">{isMicOn ? l('静音', 'Mute') : l('开麦', 'Unmute')}</span>
            <span className="hidden sm:inline">{isMicOn ? l('静音', 'Mute') : l('解除静音', 'Unmute')}</span>
          </span>
        </button>

        {/* 2. Camera Toggle */}
        <button
          disabled={status !== 'connected' || busyAction !== null}
          onClick={() => void handleToggleCamera()}
          className="min-w-0 flex flex-col items-center justify-center gap-1 group cursor-pointer disabled:opacity-40"
        >
          <span
            className={`w-10 h-10 sm:w-11 sm:h-11 rounded-xl sm:rounded-2xl flex items-center justify-center transition ${
              cameraActive
                ? 'bg-indigo-600 group-hover:bg-indigo-500 text-white'
                : 'bg-slate-800 group-hover:bg-slate-700 text-slate-200 border border-slate-700'
            }`}
          >
            {cameraActive ? <Video className="w-[18px] h-[18px] sm:w-5 sm:h-5" /> : <VideoOff className="w-[18px] h-[18px] sm:w-5 sm:h-5" />}
          </span>
          <span className="text-[10px] sm:text-[11px] leading-tight text-slate-300 whitespace-nowrap max-w-full truncate">
            <span className="sm:hidden">{cameraActive ? l('关视频', 'Stop') : l('视频', 'Video')}</span>
            <span className="hidden sm:inline">{cameraActive ? l('关闭视频', 'Stop Video') : l('开启视频', 'Start Video')}</span>
          </span>
        </button>

        {/* 3. Screen Share Toggle */}
        <button
          disabled={status !== 'connected' || busyAction !== null}
          onClick={() => void handleToggleScreen()}
          className="min-w-0 flex flex-col items-center justify-center gap-1 group cursor-pointer disabled:opacity-40"
        >
          <span
            className={`w-10 h-10 sm:w-11 sm:h-11 rounded-xl sm:rounded-2xl flex items-center justify-center transition ${
              screenActive
                ? 'bg-emerald-600 group-hover:bg-emerald-500 text-white shadow-lg shadow-emerald-600/30'
                : 'bg-slate-800 group-hover:bg-slate-700 text-emerald-300 border border-slate-700'
            }`}
          >
            {screenActive ? <MonitorOff className="w-[18px] h-[18px] sm:w-5 sm:h-5" /> : <MonitorUp className="w-[18px] h-[18px] sm:w-5 sm:h-5" />}
          </span>
          <span className="text-[10px] sm:text-[11px] leading-tight text-slate-300 whitespace-nowrap max-w-full truncate">
            <span className="sm:hidden">{screenActive ? l('停共享', 'Stop') : l('共享', 'Share')}</span>
            <span className="hidden sm:inline">
              {screenActive
                ? screenAudioActive
                  ? l('停止共享(含声)', 'Stop(Audio)')
                  : l('停止共享', 'Stop Share')
                : l('共享屏幕', 'Share Screen')}
            </span>
          </span>
        </button>

        {/* 3.5 In-Meeting File Sharing & Document Presentation (workspace members only) */}
        {!isGuest && (
          <button
            type="button"
            onClick={() => {
              setShowParticipants(false);
              setFilesDrawerPresentDefault(false);
              setShowFilesDrawer((v) => !v);
            }}
            className="min-w-0 flex flex-col items-center justify-center gap-1 group cursor-pointer"
          >
            <span
              className={`relative w-10 h-10 sm:w-11 sm:h-11 rounded-xl sm:rounded-2xl flex items-center justify-center transition ${
                showFilesDrawer || activeStageDoc
                  ? 'bg-emerald-600 group-hover:bg-emerald-500 text-white shadow-lg shadow-emerald-600/25'
                  : 'bg-slate-800 group-hover:bg-slate-700 text-indigo-300 border border-slate-700'
              }`}
            >
              {activeStageDoc ? <Presentation className="w-[18px] h-[18px] sm:w-5 sm:h-5" /> : <FolderOpen className="w-[18px] h-[18px] sm:w-5 sm:h-5" />}
              {meetingFiles.length > 0 && (
                <span className="absolute -top-1 -right-1 px-1.5 py-0.2 rounded-full bg-indigo-500 text-[10px] font-bold text-white">
                  {meetingFiles.length}
                </span>
              )}
            </span>
            <span className="text-[10px] sm:text-[11px] leading-tight text-slate-300 whitespace-nowrap max-w-full truncate">
              <span className="sm:hidden">{activeStageDoc ? l('演示', 'Live') : l('文件', 'Files')}</span>
              <span className="hidden sm:inline">{activeStageDoc ? l('文档演示', 'Doc Live') : l('文件共享', 'Files')}</span>
            </span>
          </button>
        )}

        {/* 4. Invite / Ring More Members Mid-Call (workspace members only) */}
        {!isGuest && (
          <button
            type="button"
            onClick={() => {
              setShowInviteModal((v) => !v);
              void loadInviteCandidates();
              void loadCallInvites();
            }}
            className="min-w-0 flex flex-col items-center justify-center gap-1 group cursor-pointer"
          >
            <span
              className={`relative w-10 h-10 sm:w-11 sm:h-11 rounded-xl sm:rounded-2xl flex items-center justify-center transition ${
                showInviteModal
                  ? 'bg-emerald-600 text-white'
                  : 'bg-slate-800 group-hover:bg-slate-700 text-emerald-300 border border-slate-700'
              }`}
            >
              <PhoneForwarded className="w-[18px] h-[18px] sm:w-5 sm:h-5" />
              {callInvites.filter((i) => i.status === 'ringing').length > 0 && (
                <span className="absolute -top-1 -right-1 w-3 h-3 rounded-full bg-amber-400 animate-ping" />
              )}
            </span>
            <span className="text-[10px] sm:text-[11px] leading-tight text-slate-300 whitespace-nowrap max-w-full truncate">
              <span className="sm:hidden">{l('呼叫', 'Call')}</span>
              <span className="hidden sm:inline">{l('呼叫成员', 'Invite')}</span>
            </span>
          </button>
        )}

        {/* 5. Participants Toggle */}
        <button
          onClick={() => {
            setShowFilesDrawer(false);
            setShowParticipants((v) => !v);
          }}
          className="min-w-0 flex flex-col items-center justify-center gap-1 group cursor-pointer"
        >
          <span
            className={`relative w-10 h-10 sm:w-11 sm:h-11 rounded-xl sm:rounded-2xl flex items-center justify-center transition ${
              showParticipants
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-800 group-hover:bg-slate-700 text-slate-200 border border-slate-700'
            }`}
          >
            <Users className="w-[18px] h-[18px] sm:w-5 sm:h-5" />
            <span className="absolute -top-1 -right-1 px-1.5 py-0.2 rounded-full bg-indigo-500 text-[10px] font-bold text-white">
              {participants.length}
            </span>
          </span>
          <span className="text-[10px] sm:text-[11px] leading-tight text-slate-300 whitespace-nowrap max-w-full truncate">
            {l('参会人', 'People')}
          </span>
        </button>

        <div className="hidden sm:block h-8 w-px bg-slate-800 mx-1" />

        {/* 6. Leave / End Meeting (1-Tap Hangup for 1-on-1 Calls; Clean Top-Level Sheet for Group Meetings) */}
        <div className="relative min-w-0 flex items-center justify-center">
          <button
            type="button"
            onClick={() => {
              if (isDirectOneOnOneCall) {
                if (session.role === 'moderator') {
                  handleEndMeeting();
                } else {
                  handleLeave();
                }
              } else if (session.role === 'moderator') {
                setShowLeaveMenu((v) => !v);
              } else {
                handleLeave();
              }
            }}
            className="min-w-0 flex flex-col items-center justify-center gap-1 group cursor-pointer"
          >
            <span className="w-10 h-10 sm:w-14 sm:h-11 rounded-xl sm:rounded-2xl bg-rose-600 group-hover:bg-rose-500 text-white flex items-center justify-center shadow-lg shadow-rose-600/30 transition">
              <PhoneOff className="w-[18px] h-[18px] sm:w-5 sm:h-5" />
            </span>
            <span className="text-[10px] sm:text-[11px] leading-tight text-rose-300 font-medium whitespace-nowrap max-w-full truncate">
              <span className="sm:hidden">
                {isDirectOneOnOneCall ? l('挂断', 'End') : l('离开', 'Leave')}
              </span>
              <span className="hidden sm:inline">
                {isDirectOneOnOneCall
                  ? l('挂断', 'Hang Up')
                  : session.role === 'moderator'
                    ? l('结束/离开', 'End / Leave')
                    : l('离开会议', 'Leave')}
              </span>
            </span>
          </button>
        </div>
      </footer>

      {/* Host Leave / End Action Sheet (Rendered OUTSIDE backdrop-blur footer so fixed touch overlay works cleanly on Android/iOS/Desktop) */}
      {showLeaveMenu && session.role === 'moderator' && (
        <div
          className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-4 safe-pb"
          onClick={() => setShowLeaveMenu(false)}
        >
          <div
            className="w-full max-w-xs rounded-2xl border border-slate-700/90 bg-slate-900 p-3.5 shadow-2xl space-y-2"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-1 pb-1 text-center text-xs font-semibold text-slate-300">
              {l('选择退出方式', 'Choose how to exit')}
            </div>
            <button
              type="button"
              onClick={handleEndMeeting}
              className="keep-white w-full py-2.5 px-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white cursor-pointer transition"
            >
              {l('结束全员会议', 'End for Everyone')}
            </button>
            <button
              type="button"
              onClick={() => handleLeave()}
              className="w-full py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer transition"
            >
              {l('仅离开会议', 'Leave Only')}
            </button>
            <button
              type="button"
              onClick={() => setShowLeaveMenu(false)}
              className="w-full py-2 px-3 rounded-xl bg-transparent hover:bg-slate-800/60 text-xs text-slate-400 cursor-pointer transition"
            >
              {l('取消', 'Cancel')}
            </button>
          </div>
        </div>
      )}

      {/* In-Call Invite / Ring Members Modal */}
      {showInviteModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/65 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[80vh]">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <UserPlus className="w-4 h-4 text-emerald-400" />
                {l('呼叫其他成员加入通话', 'Invite & Ring Members')}
              </div>
              <button
                type="button"
                onClick={() => setShowInviteModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3.5 space-y-3 overflow-y-auto">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={inviteQuery}
                  onChange={(e) => setInviteQuery(e.target.value)}
                  placeholder={l('搜索同事姓名或用户名...', 'Search colleague...')}
                  className="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-white"
                />
              </div>

              <div className="space-y-1.5 max-h-64 overflow-y-auto">
                {inviteCandidates
                  .filter((u) => {
                    const q = inviteQuery.trim().toLowerCase();
                    if (!q) return true;
                    return (
                      u.displayName.toLowerCase().includes(q) ||
                      u.username.toLowerCase().includes(q)
                    );
                  })
                  .map((u) => {
                    const checked = selectedInviteIds.includes(u.id);
                    const latestInv = callInvites.find((i) => i.calleeId === u.id);
                    return (
                      <label
                        key={u.id}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/70 hover:bg-slate-800/80 border border-slate-800 cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSelectedInviteIds((prev) =>
                                checked ? prev.filter((id) => id !== u.id) : [...prev, u.id]
                              )
                            }
                            className="accent-emerald-500"
                          />
                          <span className="min-w-0">
                            <span className="block text-xs font-medium text-white truncate">
                              {u.displayName}
                            </span>
                            <span className="block text-[10px] font-mono text-slate-500">
                              @{u.username}
                            </span>
                          </span>
                        </span>
                        {latestInv && (
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full shrink-0 ${
                              latestInv.status === 'ringing'
                                ? 'bg-amber-500/20 text-amber-300'
                                : latestInv.status === 'accepted'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {latestInv.status === 'ringing'
                              ? l('振铃中…', 'Ringing...')
                              : latestInv.status === 'accepted'
                                ? l('已接听', 'Joined')
                                : latestInv.status === 'busy'
                                  ? l('忙线中', 'Busy')
                                : latestInv.status === 'declined'
                                  ? l('已拒绝', 'Declined')
                                  : l('未接听', 'Missed')}
                          </span>
                        )}
                      </label>
                    );
                  })}
                {inviteCandidates.length === 0 && (
                  <div className="text-center py-6 text-xs text-slate-500">
                    {l('暂无其他可呼叫的组织成员', 'No other colleagues available')}
                  </div>
                )}
              </div>
            </div>
            <div className="px-4 py-3 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-400">
                {l(`已选 ${selectedInviteIds.length} 人`, `${selectedInviteIds.length} selected`)}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowInviteModal(false)}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
                >
                  {l('取消', 'Cancel')}
                </button>
                <button
                  type="button"
                  disabled={selectedInviteIds.length === 0 || invitingBusy}
                  onClick={() => void handleDispatchCallInvites()}
                  className="keep-white inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-45"
                >
                  <PhoneForwarded className="w-3.5 h-3.5" />
                  {invitingBusy ? l('呼叫中…', 'Calling...') : l('立即呼叫', 'Ring Now')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Screen & Window Picker Modal (with 1-click switch to Document/File Sharing) */}
      <ScreenSharePickerModal
        open={showScreenPicker}
        busy={busyAction === 'screen'}
        onClose={() => setShowScreenPicker(false)}
        onStart={(sel) => void handleConfirmScreenShare(sel)}
        onOpenFileShare={() => {
          setShowScreenPicker(false);
          setShowParticipants(false);
          setFilesDrawerPresentDefault(true);
          setShowFilesDrawer(true);
        }}
      />

      {/* Web Link & QR Code Share Modal */}
      <MeetingShareModal
        open={showShareModal}
        meetingId={session.meetingId}
        roomId={session.roomId}
        roomName={session.roomName}
        initialShareToken={activeShareToken}
        initialPublicJoinEnabled={activePublicJoinEnabled}
        isGuestViewer={isGuest}
        onShareUpdated={(info) => {
          setActiveShareToken(info.shareToken);
          setActivePublicJoinEnabled(info.publicJoinEnabled);
        }}
        onClose={() => setShowShareModal(false)}
        onToast={onToast}
      />
    </div>
  );
}
