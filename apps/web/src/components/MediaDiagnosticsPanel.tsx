import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Mic,
  RefreshCw,
  Settings,
  ShieldCheck,
  Video,
  Volume2,
  Wrench,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n';
import { startIncomingRingtone } from '../lib/call-ringtone';
import { isMacDesktop } from '../lib/desktop-shell';
import { isTauriDesktop } from '../lib/desktop-updater';
import {
  classifyMediaError,
  openNativePrivacySettings,
  repairMacosMediaPermissions,
  stopStreamTracks,
  type ClassifiedMediaError,
} from '../lib/media-permissions';

export function MediaDiagnosticsPanel({
  open,
  onClose,
  onToast,
}: {
  open: boolean;
  onClose: () => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l } = useI18n();
  const desktop = isTauriDesktop();
  const macDesktop = isMacDesktop();

  const [micStatus, setMicStatus] = useState<'idle' | 'testing' | 'ok' | 'error'>('idle');
  const [micErr, setMicErr] = useState<ClassifiedMediaError | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [micDevices, setMicDevices] = useState<MediaDeviceInfo[]>([]);

  const [camStatus, setCamStatus] = useState<'idle' | 'testing' | 'ok' | 'error'>('idle');
  const [camErr, setCamErr] = useState<ClassifiedMediaError | null>(null);
  const [camDevices, setCamDevices] = useState<MediaDeviceInfo[]>([]);

  const [repairing, setRepairing] = useState(false);
  const [testingSpeaker, setTestingSpeaker] = useState(false);

  const micStreamRef = useRef<MediaStream | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const levelTimerRef = useRef<number | null>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);

  const stopAll = () => {
    if (levelTimerRef.current !== null) {
      window.clearInterval(levelTimerRef.current);
      levelTimerRef.current = null;
    }
    stopStreamTracks(micStreamRef.current);
    micStreamRef.current = null;
    stopStreamTracks(camStreamRef.current);
    camStreamRef.current = null;
    if (videoElRef.current) {
      videoElRef.current.srcObject = null;
    }
    if (audioCtxRef.current) {
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      void ctx.close().catch(() => {});
    }
    setMicLevel(0);
  };

  const refreshDeviceList = async () => {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      const list = await navigator.mediaDevices.enumerateDevices();
      setMicDevices(list.filter((d) => d.kind === 'audioinput'));
      setCamDevices(list.filter((d) => d.kind === 'videoinput'));
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!open) {
      stopAll();
      setMicStatus('idle');
      setCamStatus('idle');
      setMicErr(null);
      setCamErr(null);
      return;
    }
    void refreshDeviceList();
    return () => stopAll();
  }, [open]);

  if (!open) return null;

  const handleTestMic = async () => {
    if (levelTimerRef.current !== null) {
      window.clearInterval(levelTimerRef.current);
      levelTimerRef.current = null;
    }
    stopStreamTracks(micStreamRef.current);
    micStreamRef.current = null;
    setMicStatus('testing');
    setMicErr(null);
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('navigator.mediaDevices.getUserMedia is not available');
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      micStreamRef.current = stream;
      setMicStatus('ok');
      await refreshDeviceList();

      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctor) {
        const ctx = new Ctor();
        audioCtxRef.current = ctx;
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        levelTimerRef.current = window.setInterval(() => {
          analyser.getByteTimeDomainData(data);
          let peak = 0;
          for (let i = 0; i < data.length; i++) {
            const v = Math.abs(data[i]! - 128) / 128;
            if (v > peak) peak = v;
          }
          setMicLevel(Math.min(100, Math.round(peak * 260)));
        }, 60);
      }
    } catch (err) {
      setMicStatus('error');
      setMicErr(classifyMediaError(err, 'microphone', l));
    }
  };

  const handleTestCam = async () => {
    stopStreamTracks(camStreamRef.current);
    camStreamRef.current = null;
    setCamStatus('testing');
    setCamErr(null);
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('navigator.mediaDevices.getUserMedia is not available');
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
      camStreamRef.current = stream;
      setCamStatus('ok');
      await refreshDeviceList();
      if (videoElRef.current) {
        videoElRef.current.srcObject = stream;
        void videoElRef.current.play().catch(() => {});
      }
    } catch (err) {
      setCamStatus('error');
      setCamErr(classifyMediaError(err, 'camera', l));
    }
  };

  const handleTestSpeaker = () => {
    if (testingSpeaker) return;
    setTestingSpeaker(true);
    const ring = startIncomingRingtone();
    window.setTimeout(() => {
      ring.stop();
      setTestingSpeaker(false);
    }, 1500);
  };

  const handleRepairMacPermissions = async () => {
    setRepairing(true);
    try {
      const res = await repairMacosMediaPermissions();
      if (res.ok) {
        onToast(
          l(
            '已重置 macOS 旧授权缓存，正在重新申请麦克风与摄像头权限（若未弹窗请重启一次 App）',
            'Reset stale macOS TCC permissions — requesting access again'
          )
        );
        await handleTestMic();
      } else {
        onToast(res.message, 'error');
      }
    } finally {
      setRepairing(false);
    }
  };

  const anyPermissionBlocked = Boolean(micErr?.isPermissionDenied || camErr?.isPermissionDenied);

  return (
    <div
      className="fixed inset-0 z-[65] flex items-center justify-center bg-black/65 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            {l('音视频设备与权限自检', 'Audio / Video & Permission Diagnostics')}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {anyPermissionBlocked && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-950/40 p-3.5 space-y-2.5">
              <div className="flex items-start gap-2 text-xs text-amber-200">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <div className="font-semibold">
                    {micErr?.title || camErr?.title}
                  </div>
                  <div className="text-amber-200/85 leading-relaxed">
                    {micErr?.detail || camErr?.detail}
                  </div>
                </div>
              </div>
              {desktop && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {macDesktop && (
                    <button
                      type="button"
                      disabled={repairing}
                      onClick={() => void handleRepairMacPermissions()}
                      className="keep-white inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                    >
                      <Wrench className="w-3.5 h-3.5" />
                      {repairing
                        ? l('正在重置授权…', 'Resetting...')
                        : l('一键修复 macOS 权限并重试', 'One-Click Repair macOS Permissions')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void openNativePrivacySettings(micErr?.isPermissionDenied ? 'microphone' : 'camera')
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer"
                  >
                    <Settings className="w-3.5 h-3.5" />
                    {l('打开系统隐私设置', 'Open Privacy Settings')}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Microphone Check */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Mic className="w-4 h-4 text-emerald-400" />
                {l('麦克风检测', 'Microphone Test')}
                {micStatus === 'ok' && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />}
              </div>
              <button
                type="button"
                onClick={() => void handleTestMic()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white cursor-pointer keep-white"
              >
                <RefreshCw className={`w-3 h-3 ${micStatus === 'testing' ? 'animate-spin' : ''}`} />
                {micStatus === 'ok' ? l('重新检测', 'Re-test') : l('检测麦克风', 'Test Mic')}
              </button>
            </div>
            <div className="h-2.5 rounded-full bg-slate-900 border border-slate-800 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-emerald-500 to-cyan-400 transition-all duration-75"
                style={{ width: `${micLevel}%` }}
              />
            </div>
            <div className="text-[11px] text-slate-400">
              {micStatus === 'ok'
                ? l(
                    `麦克风正常（检测到 ${micDevices.length} 个输入设备）—— 对着麦克风说话可见上方音量条跳动`,
                    `Microphone OK (${micDevices.length} input(s)) — speak to see live volume`
                  )
                : micErr
                  ? `${micErr.title}：${micErr.rawMessage}`
                  : l('点击「检测麦克风」验证系统授权与拾音音量', 'Click "Test Mic" to verify permission and input level')}
            </div>
          </div>

          {/* Camera Check */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Video className="w-4 h-4 text-indigo-400" />
                {l('摄像头检测', 'Camera Test')}
                {camStatus === 'ok' && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />}
              </div>
              <button
                type="button"
                onClick={() => void handleTestCam()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
              >
                <Video className="w-3 h-3" />
                {camStatus === 'ok' ? l('重新检测', 'Re-test') : l('检测摄像头', 'Test Camera')}
              </button>
            </div>
            <div className="relative h-36 rounded-xl bg-black border border-slate-800 overflow-hidden flex items-center justify-center">
              <video
                ref={videoElRef}
                autoPlay
                playsInline
                muted
                className={`w-full h-full object-cover -scale-x-100 ${camStatus === 'ok' ? '' : 'hidden'}`}
              />
              {camStatus !== 'ok' && (
                <span className="text-xs text-slate-500">
                  {camErr
                    ? `${camErr.title}`
                    : l(
                        `已识别 ${camDevices.length} 个视频设备，点击「检测摄像头」开启本地预览`,
                        `${camDevices.length} camera(s) found — click "Test Camera" to preview`
                      )}
                </span>
              )}
            </div>
          </div>

          {/* Speaker / Ringtone Check */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Volume2 className="w-4 h-4 text-cyan-400" />
                {l('扬声器与来电铃声试听', 'Speaker & Ringtone Test')}
              </div>
              <div className="text-[11px] text-slate-400">
                {l('试听 1.5 秒来电铃声，确认声音输出正常', 'Play a 1.5s sample ringtone to verify audio output')}
              </div>
            </div>
            <button
              type="button"
              disabled={testingSpeaker}
              onClick={handleTestSpeaker}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-50 shrink-0"
            >
              <Volume2 className="w-3.5 h-3.5" />
              {testingSpeaker ? l('正在播放…', 'Playing...') : l('试听铃声', 'Test Ring')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
