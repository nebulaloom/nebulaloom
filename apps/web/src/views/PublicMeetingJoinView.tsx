import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  LogIn,
  Mic,
  MicOff,
  Moon,
  QrCode,
  RefreshCw,
  Sun,
  Users,
  Video,
  VideoOff,
} from 'lucide-react';
import { resolveApiUrl } from '../lib/server-connection';
import {
  startGestureCameraCapture,
  startGestureMicCapture,
} from '../lib/media-permissions';
import { claimGestureCapture } from '../lib/tytalk-recovery';
import { useI18n } from '../i18n';
import { useTheme } from '../theme';
import { NebulaLoomLogo } from '../components/NebulaLoomLogo';
import { LocaleSelector } from '../components/LocaleSelector';
import { MeetingShareModal } from '../components/MeetingShareModal';
import { P2pRoomPanel, type P2pJoinSession } from '../components/P2pRoomPanel';
import { TytalkRoomPanel, type TytalkJoinSession } from '../components/TytalkRoomPanel';

interface PublicMeetingInfo {
  providerPluginId?: 'official.rtc-tytalk' | 'official.rtc-p2p';
  meetingId: string;
  roomId: string;
  roomName: string;
  hostName: string;
  status: 'active' | 'ended';
  callType: 'audio' | 'video';
  mode: 'call' | 'meeting';
  activeCount: number;
  maxMeshPeers?: number;
  publicJoinEnabled: boolean;
  shareToken: string;
  endReason?: string;
  createdAt: string;
}

const GUEST_NAME_KEY = 'nebulaloom_guest_meeting_name_v1';
const GUEST_ID_KEY = 'nebulaloom_guest_meeting_id_v1';

function readStoredGuestName(): string {
  try {
    return window.localStorage.getItem(GUEST_NAME_KEY) || '';
  } catch {
    return '';
  }
}

function getOrCreateGuestId(): string {
  try {
    const existing = window.localStorage.getItem(GUEST_ID_KEY);
    if (existing && /^gst_[a-zA-Z0-9_-]{6,32}$/.test(existing)) return existing;
    const next = `gst_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
    window.localStorage.setItem(GUEST_ID_KEY, next);
    return next;
  } catch {
    return `gst_${Math.random().toString(36).slice(2, 12)}`;
  }
}

export function PublicMeetingJoinView({ token }: { token: string }) {
  const { l, brandName, localizeText } = useI18n();
  const { effectiveTheme, cycleQuickTheme } = useTheme();
  const [info, setInfo] = useState<PublicMeetingInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [displayName, setDisplayName] = useState<string>(readStoredGuestName);
  const [micOn, setMicOn] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [joining, setJoining] = useState(false);
  const [activeTytalkSession, setActiveTytalkSession] = useState<TytalkJoinSession | null>(null);
  const [activeP2pSession, setActiveP2pSession] = useState<P2pJoinSession | null>(null);
  const [activeGuest, setActiveGuest] = useState<{
    shareToken: string;
    guestId: string;
    displayName: string;
  } | null>(null);
  const [leftNotice, setLeftNotice] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [toast, setToast] = useState<{ msg: string; tone: 'info' | 'error' } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const pendingJoinRef = useRef<AbortController | null>(null);

  const showToast = (msg: string, tone: 'info' | 'error' = 'info') => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setToast({ msg, tone });
    toastTimerRef.current = window.setTimeout(
      () => {
        setToast((cur) => (cur?.msg === msg ? null : cur));
        toastTimerRef.current = null;
      },
      tone === 'error' ? 5000 : 3500
    );
  };

  const loadMeetingInfo = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(resolveApiUrl(`/api/meet/public/${encodeURIComponent(token)}`));
      const data = (await res.json().catch(() => ({}))) as {
        meeting?: PublicMeetingInfo;
        error?: string;
      };
      if (!res.ok || !data.meeting) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setInfo(data.meeting);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setJoining(false);
    void loadMeetingInfo();
    return () => {
      pendingJoinRef.current?.abort();
      pendingJoinRef.current = null;
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, [token]);

  // A successful HTTP response only schedules a render. Keep the captures guarded
  // until the room has mounted and claimed the same promises in its own effect.
  useEffect(() => {
    if (activeGuest && (activeP2pSession || activeTytalkSession)) pendingJoinRef.current = null;
  }, [activeGuest, activeP2pSession, activeTytalkSession]);

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pendingJoinRef.current || !info || info.status !== 'active' || !info.publicJoinEnabled) return;
    const cleanName = displayName.trim() || l('Chrome 访客', 'Chrome Guest');
    try {
      window.localStorage.setItem(GUEST_NAME_KEY, cleanName);
    } catch {
      // ignore
    }

    const attempt = new AbortController();
    pendingJoinRef.current = attempt;
    setJoining(true);
    try {
      // Preserve the click gesture, and guard each result before starting the next request.
      const preAcquiredMicPromise = micOn ? startGestureMicCapture() : undefined;
      attempt.signal.addEventListener('abort', claimGestureCapture(preAcquiredMicPromise).release);
      const preAcquiredCamPromise = cameraOn ? startGestureCameraCapture() : undefined;
      attempt.signal.addEventListener('abort', claimGestureCapture(preAcquiredCamPromise).release);
      const guestId = getOrCreateGuestId();
      const res = await fetch(
        resolveApiUrl(`/api/meet/public/${encodeURIComponent(token)}/join`),
        {
          method: 'POST',
          signal: attempt.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            displayName: cleanName,
            guestId,
            initialMic: micOn ? 'on' : 'off',
            initialCamera: cameraOn ? 'on' : 'off',
          }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        providerPluginId?: 'official.rtc-tytalk' | 'official.rtc-p2p';
        guestId?: string;
        displayName?: string;
        session?: TytalkJoinSession | P2pJoinSession;
        error?: string;
      };
      if (attempt.signal.aborted) return;
      if (!res.ok || data.ok === false || data.error || !data.session) {
        const fallback = res.ok ? l('无法加入该会议', 'Unable to join meeting') : `HTTP ${res.status}`;
        throw new Error(data.error || fallback);
      }
      setLeftNotice(false);
      setActiveGuest({
        shareToken: token,
        guestId: data.guestId || guestId,
        displayName: data.displayName || cleanName,
      });
      const isP2p =
        data.providerPluginId === 'official.rtc-p2p' ||
        (data.session as P2pJoinSession).providerPluginId === 'official.rtc-p2p' ||
        info.providerPluginId === 'official.rtc-p2p';
      if (isP2p) {
        setActiveP2pSession({
          ...(data.session as P2pJoinSession),
          preAcquiredMicPromise,
          preAcquiredCamPromise,
        });
      } else {
        setActiveTytalkSession({
          ...(data.session as TytalkJoinSession),
          preAcquiredMicPromise,
          preAcquiredCamPromise,
        });
      }
    } catch (err) {
      if (attempt.signal.aborted) return;
      attempt.abort();
      pendingJoinRef.current = null;
      showToast(err instanceof Error ? err.message : String(err), 'error');
      void loadMeetingInfo();
    }
    setJoining(false);
  };

  return (
    <div className="min-h-[100dvh] bg-slate-950 text-slate-100 flex flex-col">
      {/* Top Floating Toast */}
      {toast && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[90] max-w-[92vw] px-4 py-2.5 rounded-2xl border shadow-2xl text-xs font-medium flex items-center gap-2 backdrop-blur-xl bg-slate-900/95 border-slate-700 text-slate-100">
          {toast.tone === 'error' ? (
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          )}
          <span>{toast.msg}</span>
        </div>
      )}

      {/* Active In-Room Experience (TyTalk SFU or Free WebRTC P2P) */}
      {activeP2pSession && activeGuest ? (
        <P2pRoomPanel
          session={activeP2pSession}
          guestAccess={activeGuest}
          onClose={() => {
            setActiveP2pSession(null);
            setActiveGuest(null);
            setLeftNotice(true);
            void loadMeetingInfo();
          }}
          onToast={showToast}
        />
      ) : activeTytalkSession && activeGuest ? (
        <TytalkRoomPanel
          session={activeTytalkSession}
          currentUserId={activeGuest.guestId}
          guestAccess={activeGuest}
          onClose={() => {
            setActiveTytalkSession(null);
            setActiveGuest(null);
            setLeftNotice(true);
            void loadMeetingInfo();
          }}
          onToast={showToast}
        />
      ) : (
        <>
          {/* Minimal Brand Header */}
          <header className="h-14 px-4 sm:px-6 border-b border-slate-800/90 bg-slate-900/80 backdrop-blur flex items-center justify-between gap-3 sticky top-0 z-20">
            <a href="/" className="flex items-center gap-2.5 min-w-0">
              <NebulaLoomLogo size={30} />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-bold text-white">{brandName}</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                    {info?.providerPluginId === 'official.rtc-p2p' ? 'Free P2P RTC' : 'TyTalk RTC'}
                  </span>
                </div>
              </div>
            </a>

            <div className="flex items-center gap-1.5 shrink-0">
              {info && info.status === 'active' && info.publicJoinEnabled && (
                <button
                  type="button"
                  onClick={() => setShareOpen(true)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer"
                >
                  <QrCode className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="hidden sm:inline">{l('二维码', 'QR Code')}</span>
                </button>
              )}
              <button
                type="button"
                onClick={cycleQuickTheme}
                title={l('切换主题', 'Switch Theme')}
                className="p-2 rounded-lg bg-slate-800/70 hover:bg-slate-700 text-slate-300 cursor-pointer"
              >
                {effectiveTheme === 'light' ? (
                  <Sun className="w-4 h-4 text-amber-400" />
                ) : (
                  <Moon className="w-4 h-4 text-indigo-300" />
                )}
              </button>
              <LocaleSelector align="right" compact />
              <a
                href="/"
                className="hidden sm:inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/40 text-xs font-medium text-indigo-300"
              >
                {l('打开工作台', 'Open Workspace')}
              </a>
            </div>
          </header>

          {/* Centered Pre-Join Card */}
          <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
            <div className="w-full max-w-md">
              {loading ? (
                <div className="rounded-2xl border border-slate-800 bg-slate-900/75 p-10 flex flex-col items-center justify-center gap-3 text-slate-400 text-sm">
                  <Loader2 className="w-7 h-7 text-indigo-400 animate-spin" />
                  <div>{l('正在加载会议信息...', 'Loading meeting info...')}</div>
                </div>
              ) : error || !info ? (
                <div className="rounded-2xl border border-rose-500/30 bg-slate-900/80 p-8 text-center space-y-4 shadow-2xl">
                  <div className="w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center mx-auto">
                    <AlertCircle className="w-6 h-6 text-rose-400" />
                  </div>
                  <div className="space-y-1">
                    <h1 className="text-base font-bold text-white">
                      {l('无法加入该会议', 'Unable to Open Meeting')}
                    </h1>
                    <p className="text-xs text-slate-400">
                      {error || l('会议链接无效或已失效', 'Invalid or expired meeting link')}
                    </p>
                  </div>
                  <div className="flex items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void loadMeetingInfo()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      {l('重试', 'Retry')}
                    </button>
                    <a
                      href="/"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white"
                    >
                      {l('返回 NebulaLoom', 'Back to NebulaLoom')}
                    </a>
                  </div>
                </div>
              ) : info.status === 'ended' ? (
                <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-8 text-center space-y-4 shadow-2xl">
                  <div className="w-12 h-12 rounded-2xl bg-slate-800 border border-slate-700 flex items-center justify-center mx-auto">
                    <VideoOff className="w-6 h-6 text-slate-400" />
                  </div>
                  <div className="space-y-1.5">
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-800 text-[11px] text-slate-400">
                      {l('会议已结束', 'Meeting Ended')}
                    </div>
                    <h1 className="text-lg font-bold text-white">{localizeText(info.roomName)}</h1>
                    <p className="text-xs text-slate-400">
                      {l(`发起人：${localizeText(info.hostName)} · 会议号 ${info.roomId}`, `Host: ${localizeText(info.hostName)} · Room ${info.roomId}`)}
                    </p>
                  </div>
                  <div className="pt-2 flex items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => void loadMeetingInfo()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      {l('刷新状态', 'Refresh')}
                    </button>
                    <a
                      href="/"
                      className="keep-white inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white"
                    >
                      {l('体验 NebulaLoom 工作台', 'Try NebulaLoom')}
                    </a>
                  </div>
                </div>
              ) : !info.publicJoinEnabled ? (
                <div className="rounded-2xl border border-amber-500/30 bg-slate-900/80 p-8 text-center space-y-4 shadow-2xl">
                  <div className="w-12 h-12 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center mx-auto">
                    <AlertCircle className="w-6 h-6 text-amber-400" />
                  </div>
                  <div className="space-y-1">
                    <h1 className="text-base font-bold text-white">
                      {l('主持人已关闭外部链接入会', 'Public Guest Link Disabled')}
                    </h1>
                    <p className="text-xs text-slate-400">
                      {l(
                        '请联系会议主持人开启外部浏览器链接权限，或登录组织账号后通过会议号加入。',
                        'Ask the host to enable browser link access, or sign in to join with the Room ID.'
                      )}
                    </p>
                  </div>
                  <a
                    href="/"
                    className="keep-white inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white"
                  >
                    {l('前往登录工作台', 'Sign In to Workspace')}
                  </a>
                </div>
              ) : (
                <form
                  onSubmit={handleJoin}
                  className="rounded-2xl border border-slate-800 bg-slate-900/85 p-6 space-y-5 shadow-2xl"
                >
                  {leftNotice && (
                    <div className="rounded-xl bg-slate-800/80 border border-slate-700 px-3.5 py-2 text-xs text-slate-300 flex items-center justify-between">
                      <span>{l('你已离开会议，可随时重新加入', 'You left the meeting — rejoin anytime')}</span>
                      <button
                        type="button"
                        onClick={() => setLeftNotice(false)}
                        className="text-slate-400 hover:text-white text-[11px] cursor-pointer"
                      >
                        ×
                      </button>
                    </div>
                  )}

                  {/* Meeting Identity */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[11px] font-medium text-emerald-300">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                        {l('会议进行中', 'Live Meeting')}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                        <Users className="w-3.5 h-3.5 text-emerald-400" />
                        {l(`${info.activeCount} 人在线`, `${info.activeCount} online`)}
                      </span>
                    </div>
                    <h1 className="text-xl font-bold text-white tracking-tight">
                      {localizeText(info.roomName)}
                    </h1>
                    <div className="text-xs text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span>
                        {l('发起人：', 'Host: ')}
                        <strong className="text-slate-200 font-medium">{localizeText(info.hostName)}</strong>
                      </span>
                      <span className="text-slate-600">·</span>
                      <span className="font-mono text-[11px] text-slate-400">{info.roomId}</span>
                    </div>
                  </div>

                  {/* Guest Display Name */}
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-slate-300">
                      {l('你的入会昵称', 'Your Display Name')}
                    </label>
                    <input
                      type="text"
                      maxLength={32}
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder={l('输入姓名或昵称（如：王小明）', 'Enter your name (e.g. Alex)')}
                      className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                    />
                  </div>

                  {/* Pre-Join Media Toggles */}
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => setMicOn((v) => !v)}
                      className={`flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-medium transition cursor-pointer ${
                        micOn
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                          : 'bg-slate-950/80 border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      {micOn ? <Mic className="w-4 h-4" /> : <MicOff className="w-4 h-4 text-rose-400" />}
                      <span>{micOn ? l('入会开启麦克风', 'Mic On') : l('入会静音', 'Mic Muted')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCameraOn((v) => !v)}
                      className={`flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-medium transition cursor-pointer ${
                        cameraOn
                          ? 'bg-indigo-500/15 border-indigo-500/40 text-indigo-300'
                          : 'bg-slate-950/80 border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      {cameraOn ? (
                        <Video className="w-4 h-4" />
                      ) : (
                        <VideoOff className="w-4 h-4 text-slate-400" />
                      )}
                      <span>{cameraOn ? l('入会开启视频', 'Camera On') : l('摄像头关闭', 'Camera Off')}</span>
                    </button>
                  </div>

                  {/* Primary Join CTA */}
                  <button
                    type="submit"
                    disabled={joining}
                    className="keep-white w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-sm font-semibold text-white shadow-lg shadow-emerald-600/20 flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 transition"
                  >
                    {joining ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <LogIn className="w-4 h-4" />
                    )}
                    {joining
                      ? l('正在进入会议...', 'Joining Meeting...')
                      : l('直接进入会议（无需登录）', 'Join Meeting Directly')}
                  </button>

                  <p className="text-[11px] text-center text-slate-500 leading-relaxed">
                    {info.providerPluginId === 'official.rtc-p2p'
                      ? l(
                          '由免费 WebRTC P2P 端到端加密引擎驱动 · 零服务费，支持 Chrome / Safari / Edge 浏览器语音、视频与屏幕共享',
                          'Powered by Free WebRTC P2P · Zero-cost end-to-end encrypted voice, video & screen share directly in Chrome / Safari / Edge'
                        )
                      : l(
                          '由 TyTalk 实时音视频引擎驱动 · 支持 Chrome / Safari / Edge 浏览器高清语音、视频与 1080p 屏幕共享',
                          'Powered by TyTalk Cloud RTC · HD voice, Simulcast video & 1080p screen share directly in Chrome / Safari / Edge'
                        )}
                  </p>
                </form>
              )}
            </div>
          </main>

          {info && (
            <MeetingShareModal
              open={shareOpen}
              providerPluginId={info.providerPluginId || 'official.rtc-tytalk'}
              meetingId={info.meetingId}
              roomId={info.roomId}
              roomName={info.roomName}
              hostName={info.hostName}
              initialShareToken={info.shareToken}
              initialPublicJoinEnabled={info.publicJoinEnabled}
              isGuestViewer={true}
              onClose={() => setShareOpen(false)}
              onToast={showToast}
            />
          )}
        </>
      )}
    </div>
  );
}
