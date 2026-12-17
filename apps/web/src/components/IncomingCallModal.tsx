import { useEffect, useRef, useState } from 'react';
import { Phone, PhoneIncoming, PhoneOff, Video, Volume2, VolumeX } from 'lucide-react';
import { invokePluginAction } from '../api';
import { useI18n } from '../i18n';
import {
  startIncomingRingtone,
  unlockAudioGesture,
  type RingtoneHandle,
} from '../lib/call-ringtone';
import {
  startGestureCameraCapture,
  startGestureMicCapture,
  stopStreamTracks,
} from '../lib/media-permissions';
import type { P2pJoinSession } from './P2pRoomPanel';
import type { TytalkJoinSession } from './TytalkRoomPanel';

export interface IncomingCallInvite {
  inviteId: string;
  meetingId: string;
  roomId: string;
  roomName: string;
  channelId?: string | null;
  callType: 'audio' | 'video';
  mode?: 'call' | 'meeting';
  providerPluginId?: 'official.rtc-p2p' | 'official.rtc-tytalk' | string;
  inviterId: string;
  inviterName: string;
  calleeId: string;
  calleeName: string;
  status: string;
  createdAt: string;
}

export function IncomingCallModal({
  invite,
  onAccept,
  onAcceptP2p,
  onDismiss,
  onAnswering,
  onToast,
}: {
  invite: IncomingCallInvite | null;
  onAccept: (session: TytalkJoinSession) => void;
  onAcceptP2p?: (session: P2pJoinSession) => void;
  onDismiss: () => void;
  onAnswering?: (id: string | null) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l } = useI18n();
  const [busy, setBusy] = useState<'accept' | 'decline' | null>(null);
  const [ringMuted, setRingMuted] = useState(false);
  const ringRef = useRef<RingtoneHandle | null>(null);

  useEffect(() => {
    if (!invite) return;
    setRingMuted(false);
    const handle = startIncomingRingtone();
    ringRef.current = handle;
    return () => {
      handle.stop();
      if (ringRef.current === handle) {
        ringRef.current = null;
      }
    };
  }, [invite?.inviteId]);

  if (!invite) return null;

  const isVideo = invite.callType === 'video';
  const initials = invite.inviterName.trim().slice(-2).toUpperCase() || '?';

  const handleToggleRingMute = () => {
    const next = !ringMuted;
    setRingMuted(next);
    ringRef.current?.setMuted(next);
  };

  const handleRespond = async (decision: 'accept' | 'decline') => {
    // Stop ringing immediately on user click so zero audio tail overlaps with the live call
    ringRef.current?.stop();
    ringRef.current = null;
    // CRITICAL for macOS WKWebView (Tauri) & Safari: initiate getUserMedia SYNCHRONOUSLY inside
    // this click gesture before any `await` so the user gesture token is preserved!
    const preMicPromise = decision === 'accept' ? startGestureMicCapture() : undefined;
    const shouldPreCaptureCam =
      decision === 'accept' && isVideo && invite.mode !== 'meeting';
    const preCamPromise = shouldPreCaptureCam ? startGestureCameraCapture() : undefined;
    if (decision === 'accept') {
      onAnswering?.(invite.meetingId);
      unlockAudioGesture();
    }
    setBusy(decision);
    const providerPluginId = invite.providerPluginId || 'official.rtc-tytalk';
    try {
      const res = await invokePluginAction<{
        accepted: boolean;
        status?: string;
        session?: TytalkJoinSession | P2pJoinSession;
      }>(providerPluginId, 'respond_call', {
        inviteId: invite.inviteId,
        meetingId: invite.meetingId,
        decision,
      });
      if (res.result.status === 'busy') onToast(l('请先结束当前通话或会议', 'End your current call or meeting first.'));
      if (decision === 'accept' && res.result.accepted && res.result.session) {
        if (providerPluginId === 'official.rtc-p2p') {
          onAcceptP2p?.({
            ...(res.result.session as P2pJoinSession),
            preAcquiredMicPromise: preMicPromise,
            preAcquiredCamPromise: preCamPromise,
          });
        } else {
          onAccept({
            ...(res.result.session as TytalkJoinSession),
            preAcquiredMicPromise: preMicPromise,
            preAcquiredCamPromise: preCamPromise,
          });
        }
      } else {
        void preMicPromise?.then((r) => stopStreamTracks(r.stream));
        void preCamPromise?.then((r) => stopStreamTracks(r.stream));
        onDismiss();
      }
    } catch (err) {
      void preMicPromise?.then((r) => stopStreamTracks(r.stream));
      void preCamPromise?.then((r) => stopStreamTracks(r.stream));
      onToast(err instanceof Error ? err.message : String(err), 'error');
      onDismiss();
    } finally {
      if (decision === 'accept') onAnswering?.(null);
      setBusy(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="meeting-stage-dark relative w-full max-w-sm rounded-3xl border border-indigo-500/40 bg-slate-950/95 p-7 shadow-2xl text-center space-y-6">
        <button
          type="button"
          onClick={handleToggleRingMute}
          title={ringMuted ? l('取消铃声静音', 'Unmute ringtone') : l('静音铃声', 'Mute ringtone')}
          className="absolute top-4 right-4 p-2 rounded-full bg-slate-900/90 hover:bg-slate-800 border border-slate-700/80 text-slate-300 hover:text-white cursor-pointer transition"
        >
          {ringMuted ? <VolumeX className="w-4 h-4 text-rose-400" /> : <Volume2 className="w-4 h-4 text-emerald-400" />}
        </button>

        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-500/20 border border-indigo-400/30 text-indigo-300 text-xs font-medium">
          <PhoneIncoming className="w-3.5 h-3.5 animate-bounce" />
          {invite.providerPluginId === 'official.rtc-p2p'
            ? isVideo
              ? l('免费 P2P 视频通话邀请', 'Incoming Free P2P Video Call')
              : l('免费 P2P 语音通话邀请', 'Incoming Free P2P Voice Call')
            : isVideo
              ? l('视频通话邀请', 'Incoming Video Call')
              : l('语音通话邀请', 'Incoming Voice Call')}
        </div>

        <div className="flex flex-col items-center gap-3">
          <div className="relative">
            <span className="absolute -inset-3 rounded-full bg-indigo-500/25 animate-ping" />
            <span className="absolute -inset-1.5 rounded-full bg-emerald-500/20 animate-pulse" />
            <div className="keep-white relative w-20 h-20 rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-2xl font-bold text-white shadow-xl">
              {initials}
            </div>
          </div>
          <div>
            <div className="text-lg font-bold text-white">{invite.inviterName}</div>
            <div className="text-xs text-slate-400 mt-0.5 truncate max-w-[260px]">
              {invite.roomName}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-center gap-8 pt-2">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleRespond('decline')}
            className="flex flex-col items-center gap-1.5 group cursor-pointer disabled:opacity-50"
          >
            <span className="keep-white w-14 h-14 rounded-full bg-rose-600 group-hover:bg-rose-500 text-white flex items-center justify-center shadow-lg shadow-rose-600/30 transition">
              <PhoneOff className="w-6 h-6" />
            </span>
            <span className="text-xs text-rose-300 font-medium">{l('拒绝', 'Decline')}</span>
          </button>

          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleRespond('accept')}
            className="flex flex-col items-center gap-1.5 group cursor-pointer disabled:opacity-50"
          >
            <span className="keep-white w-14 h-14 rounded-full bg-emerald-600 group-hover:bg-emerald-500 text-white flex items-center justify-center shadow-lg shadow-emerald-600/30 transition">
              {isVideo ? <Video className="w-6 h-6" /> : <Phone className="w-6 h-6" />}
            </span>
            <span className="text-xs text-emerald-300 font-medium">
              {busy === 'accept' ? l('接入中…', 'Joining...') : l('接听', 'Accept')}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
