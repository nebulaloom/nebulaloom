import { useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Lock,
  PhoneCall,
  Play,
  QrCode,
  RefreshCw,
  Save,
  Settings,
  ShieldCheck,
  Square,
  Users,
  Video,
  Wifi,
} from 'lucide-react';
import { invokePluginAction } from '../api';
import { useI18n } from '../i18n';
import { MeetingShareModal } from '../components/MeetingShareModal';
import type { P2pJoinSession } from '../components/P2pRoomPanel';
import { probeIceServers, type IceProbeResult } from '../lib/webrtc-p2p-mesh';
import { startGestureCameraCapture, startGestureMicCapture, stopStreamTracks } from '../lib/media-permissions';

interface P2pConfigPublic {
  stunUrls: string[];
  turnUrls: string[];
  turnUsername: string;
  hasTurnCredential: boolean;
  maxMeshPeers: number;
}

interface P2pMeetingRecord {
  id: string;
  roomId: string;
  roomName: string;
  channelId: string | null;
  hostId: string;
  hostName: string;
  status: 'active' | 'ended';
  callType: 'audio' | 'video';
  mode: 'call' | 'meeting';
  endReason?: string | null;
  shareToken?: string | null;
  publicJoinEnabled?: boolean;
  participantCount: number;
  createdAt: string;
  endedAt?: string;
}

interface ChannelOption {
  id: string;
  name: string;
  type: 'direct' | 'group';
}

export function RtcP2pView({
  canConfigure,
  realtimeTick,
  onJoinSession,
  onToast,
}: {
  canConfigure: boolean;
  realtimeTick: number;
  onJoinSession: (session: P2pJoinSession) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, localizeText } = useI18n();
  const [meetings, setMeetings] = useState<P2pMeetingRecord[]>([]);
  const [channels, setChannels] = useState<ChannelOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);

  // Quick start form
  const [roomName, setRoomName] = useState('');
  const [callType, setCallType] = useState<'audio' | 'video'>('audio');
  const [shareChannelId, setShareChannelId] = useState('');

  // ICE / STUN / TURN Config
  const [showConfig, setShowConfig] = useState(false);
  const [config, setConfig] = useState<P2pConfigPublic | null>(null);
  const [stunInput, setStunInput] = useState('');
  const [turnInput, setTurnInput] = useState('');
  const [turnUserInput, setTurnUserInput] = useState('');
  const [turnCredInput, setTurnCredInput] = useState('');
  const [maxPeersInput, setMaxPeersInput] = useState(8);
  const [savingConfig, setSavingConfig] = useState(false);

  // Live ICE/NAT probe
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<IceProbeResult | null>(null);
  const [shareTarget, setShareTarget] = useState<P2pMeetingRecord | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [mRes, cfgRes, chRes] = await Promise.all([
        invokePluginAction<{ meetings: P2pMeetingRecord[] }>('official.rtc-p2p', 'list_meetings'),
        invokePluginAction<{ config: P2pConfigPublic }>('official.rtc-p2p', 'get_config'),
        invokePluginAction<{ channels: ChannelOption[] }>('official.im', 'list_channels').catch(
          () => null
        ),
      ]);
      setMeetings(mRes.result.meetings ?? []);
      const c = cfgRes.result.config;
      setConfig(c);
      setStunInput((c.stunUrls ?? []).join('\n'));
      setTurnInput((c.turnUrls ?? []).join('\n'));
      setTurnUserInput(c.turnUsername ?? '');
      setMaxPeersInput(c.maxMeshPeers ?? 8);
      if (chRes?.result?.channels) {
        setChannels(chRes.result.channels);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [realtimeTick]);

  const handleStartRoom = async () => {
    setStarting(true);
    const preCamPromise = callType === 'video' ? startGestureCameraCapture() : undefined;
    try {
      const res = await invokePluginAction<{ session: P2pJoinSession }>(
        'official.rtc-p2p',
        'start_meeting',
        {
          roomName: roomName.trim() || undefined,
          callType,
          channelId: shareChannelId || undefined,
        }
      );
      setRoomName('');
      onJoinSession({
        ...res.result.session,
        preAcquiredCamPromise: preCamPromise,
      });
      void loadAll();
    } catch (err) {
      void preCamPromise?.then((r) => stopStreamTracks(r.stream));
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setStarting(false);
    }
  };

  const handleJoin = async (meetingId: string) => {
    const preMicPromise = startGestureMicCapture();
    try {
      const res = await invokePluginAction<{ session: P2pJoinSession }>(
        'official.rtc-p2p',
        'join_meeting',
        { meetingId }
      );
      // Meeting join starts muted unless session requests mic on
      if (res.result.session.initialMic !== 'on') {
        void preMicPromise.then((r) => stopStreamTracks(r.stream));
        onJoinSession(res.result.session);
      } else {
        onJoinSession({
          ...res.result.session,
          preAcquiredMicPromise: preMicPromise,
        });
      }
    } catch (err) {
      void preMicPromise.then((r) => stopStreamTracks(r.stream));
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleEnd = async (meetingId: string) => {
    try {
      await invokePluginAction('official.rtc-p2p', 'end_meeting', { meetingId });
      onToast(l('已结束该免费 P2P 房间', 'P2P room ended'));
      void loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingConfig(true);
    try {
      const res = await invokePluginAction<{ config: P2pConfigPublic }>(
        'official.rtc-p2p',
        'save_config',
        {
          stunUrls: stunInput,
          turnUrls: turnInput,
          turnUsername: turnUserInput.trim(),
          turnCredential: turnCredInput.trim() || undefined,
          maxMeshPeers: maxPeersInput,
        }
      );
      setConfig(res.result.config);
      setTurnCredInput('');
      onToast(l('WebRTC ICE / STUN / TURN 配置已保存', 'WebRTC ICE configuration saved'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleProbeIce = async () => {
    setProbing(true);
    setProbeResult(null);
    try {
      const urls = (config?.stunUrls ?? []).map((u) => ({ urls: u }));
      const result = await probeIceServers(urls.length > 0 ? urls : [{ urls: 'stun:stun.cloudflare.com:3478' }]);
      setProbeResult(result);
    } finally {
      setProbing(false);
    }
  };

  const activeMeetings = meetings.filter((m) => m.status === 'active');
  const pastMeetings = meetings.filter((m) => m.status === 'ended').slice(0, 12);

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="max-w-5xl mx-auto space-y-6">
        {/* Hero Banner */}
        <div className="rounded-2xl border border-emerald-500/25 bg-gradient-to-br from-emerald-950/35 via-slate-900/80 to-indigo-950/35 p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 text-xs font-medium">
              <ShieldCheck className="w-3.5 h-3.5" />
              {l('零外部服务费用 · WebRTC 端到端加密直连', 'Zero Server Cost · Encrypted WebRTC P2P')}
            </div>
            <h1 className="text-xl font-bold text-white">
              {l('免费音视频通话与屏幕共享（P2P）', 'Free WebRTC P2P Voice, Video & Screen Share')}
            </h1>
            <p className="text-xs text-slate-300 leading-relaxed max-w-2xl">
              {l(
                '直接复用本机信令总线，无需购买任何第三方云端音视频服务或中转服务器。适用于 1v1 通话与 8 人以内小型团队实时语音、视频与屏幕共享（如需超大型会议可同时启用 TyTalk 引擎自由切换）。',
                'Uses NebulaLoom built-in realtime signaling with zero third-party media bills. Ideal for 1-on-1 calls and small teams (up to 8 peers) with optional self-hosted TURN.'
              )}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleProbeIce()}
              disabled={probing}
              className="px-3 py-2 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Activity className={`w-3.5 h-3.5 text-emerald-400 ${probing ? 'animate-spin' : ''}`} />
              {probing ? l('探测中…', 'Probing...') : l('检测 NAT / STUN', 'Test STUN/NAT')}
            </button>
            <button
              type="button"
              onClick={() => setShowConfig((s) => !s)}
              className="px-3 py-2 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 flex items-center gap-1.5 cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
              {l('ICE / TURN 配置', 'ICE / TURN')}
            </button>
          </div>
        </div>

        {/* Live STUN / NAT Diagnostic Result */}
        {probeResult && (
          <div
            className={`rounded-xl border p-4 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
              probeResult.hasSrflx || probeResult.hasRelay
                ? 'border-emerald-500/35 bg-emerald-950/25 text-emerald-200'
                : 'border-amber-500/35 bg-amber-950/25 text-amber-200'
            }`}
          >
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <div>
                <div className="font-semibold">
                  {probeResult.hasSrflx
                    ? l(
                        `公网 STUN 穿透探测成功（耗时 ${probeResult.elapsedMs}ms）`,
                        `Public STUN NAT traversal ready (${probeResult.elapsedMs}ms)`
                      )
                    : probeResult.hasHost
                      ? l(
                          `已发现局域网直连候选（耗时 ${probeResult.elapsedMs}ms），公网跨网建议检查 UDP/STUN 或配置 TURN`,
                          `LAN candidates ready (${probeResult.elapsedMs}ms); configure TURN for strict firewalls`
                        )
                      : probeResult.error || l('未收集到可用 ICE 候选地址', 'No ICE candidates gathered')}
                </div>
                <div className="text-[11px] opacity-80 mt-0.5">
                  Host: {probeResult.hasHost ? '✓' : '✗'} · STUN (srflx):{' '}
                  {probeResult.hasSrflx ? `✓${probeResult.publicReflexiveIp ? ` (${probeResult.publicReflexiveIp})` : ''}` : '✗'}{' '}
                  · TURN (relay): {probeResult.hasRelay ? '✓' : l('未配置（可选）', 'Not configured')} ·{' '}
                  {l(`共 ${probeResult.candidates.length} 条候选`, `${probeResult.candidates.length} candidates`)}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ICE / STUN / TURN Configuration Panel */}
        {showConfig && config && (
          <form
            onSubmit={(e) => void handleSaveConfig(e)}
            className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  {l('WebRTC ICE / STUN / TURN 配置', 'WebRTC ICE / STUN / TURN Settings')}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  {l(
                    '默认已内置国内外高可用免费公共 STUN，常规宽带/4G/5G 均可直接打通；若处于对称型企业严格防火墙内，可填写自建 coturn 服务器。',
                    'Preloaded with reliable public STUN servers. Add optional self-hosted coturn credentials for strict corporate symmetric NATs.'
                  )}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="text-xs text-slate-300 font-medium">
                  {l('STUN 服务器列表（每行一个）', 'STUN Servers (one per line)')}
                </label>
                <textarea
                  rows={4}
                  disabled={!canConfigure}
                  value={stunInput}
                  onChange={(e) => setStunInput(e.target.value)}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs font-mono text-slate-200 focus:outline-none focus:border-indigo-500 disabled:opacity-60"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs text-slate-300 font-medium">
                  {l('自建 TURN 中继列表（可选，每行一个）', 'Optional Self-Hosted TURN Servers')}
                </label>
                <textarea
                  rows={4}
                  disabled={!canConfigure}
                  placeholder="turn:turn.example.com:3478&#10;turns:turn.example.com:5349"
                  value={turnInput}
                  onChange={(e) => setTurnInput(e.target.value)}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs font-mono text-slate-200 focus:outline-none focus:border-indigo-500 disabled:opacity-60"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label className="text-xs text-slate-300">
                  {l('TURN 用户名（可选）', 'TURN Username')}
                </label>
                <input
                  type="text"
                  disabled={!canConfigure}
                  value={turnUserInput}
                  onChange={(e) => setTurnUserInput(e.target.value)}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-slate-200 disabled:opacity-60"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-slate-300">
                  {l('TURN 密钥（AES-256-GCM 加密存储）', 'TURN Credential (Encrypted)')}
                </label>
                <input
                  type="password"
                  disabled={!canConfigure}
                  placeholder={
                    config.hasTurnCredential
                      ? l('已安全保存，留空则保持不变', 'Saved (leave blank to keep)')
                      : l('可选填', 'Optional')
                  }
                  value={turnCredInput}
                  onChange={(e) => setTurnCredInput(e.target.value)}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-slate-200 disabled:opacity-60"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-slate-300">
                  {l('单房间 Mesh 人数上限 (2-12)', 'Max Mesh Peers (2-12)')}
                </label>
                <input
                  type="number"
                  min={2}
                  max={12}
                  disabled={!canConfigure}
                  value={maxPeersInput}
                  onChange={(e) => setMaxPeersInput(Number(e.target.value) || 8)}
                  className="w-full rounded-xl bg-slate-950 border border-slate-800 px-3 py-2 text-xs text-slate-200 disabled:opacity-60"
                />
              </div>
            </div>

            {canConfigure ? (
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingConfig}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  {savingConfig ? l('保存中…', 'Saving...') : l('保存配置', 'Save Config')}
                </button>
              </div>
            ) : (
              <div className="rounded-xl bg-indigo-950/50 border border-indigo-500/30 px-3.5 py-2 text-xs text-indigo-200">
                {l(
                  '当前为公开体验环境（只读预览），已内置高可用公网 STUN 节点并开放上方「检测 NAT / STUN」实时探测；自部署实例后可自由配置自建 coturn 与人数上限。',
                  'Public sandbox read-only preview: public STUN servers are preloaded and live NAT probing is enabled; self-hosted deployments unlock custom TURN editing.'
                )}
              </div>
            )}
          </form>
        )}

        {/* Quick Start Room Card */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
          <div className="text-sm font-semibold text-white flex items-center gap-2">
            <PhoneCall className="w-4 h-4 text-emerald-400" />
            {l('立即开启免费 P2P 音视频房间', 'Start Instant Free P2P Room')}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <input
              type="text"
              placeholder={l('输入会议/通话主题（可选）', 'Room title (optional)')}
              value={roomName}
              onChange={(e) => setRoomName(e.target.value)}
              className="md:col-span-5 rounded-xl bg-slate-950 border border-slate-800 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
            />
            <select
              value={shareChannelId}
              onChange={(e) => setShareChannelId(e.target.value)}
              className="md:col-span-3 rounded-xl bg-slate-950 border border-slate-800 px-3 py-2.5 text-xs text-slate-200 focus:outline-none focus:border-emerald-500"
            >
              <option value="">{l('仅创建会议（不发群通知）', 'Create meeting only (no channel notice)')}</option>
              {channels.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  {ch.type === 'direct' ? '💬 ' : '👥 '}
                  {localizeText(ch.name)}
                </option>
              ))}
            </select>
            <div className="md:col-span-2 flex rounded-xl bg-slate-950 border border-slate-800 p-1">
              <button
                type="button"
                onClick={() => setCallType('audio')}
                className={`flex-1 rounded-lg text-xs font-medium py-1.5 cursor-pointer transition ${
                  callType === 'audio' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                {l('语音', 'Audio')}
              </button>
              <button
                type="button"
                onClick={() => setCallType('video')}
                className={`flex-1 rounded-lg text-xs font-medium py-1.5 cursor-pointer transition ${
                  callType === 'video' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                {l('视频', 'Video')}
              </button>
            </div>
            <button
              type="button"
              disabled={starting}
              onClick={() => void handleStartRoom()}
              className="md:col-span-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-medium py-2.5 px-4 flex items-center justify-center gap-1.5 cursor-pointer transition"
            >
              <Play className="w-4 h-4" />
              {starting ? l('创建中…', 'Starting...') : l('立即开启', 'Start')}
            </button>
          </div>
        </div>

        {/* Active P2P Rooms */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                <Wifi className="w-4 h-4 text-emerald-400" />
                {l('进行中的免费 P2P 房间', 'Active Free P2P Rooms')} ({activeMeetings.length})
              </h2>
              <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                <Lock className="w-3 h-3" />
                {l('仅显示与你相关的房间', 'Scoped to your rooms')}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void loadAll()}
              className="text-xs text-slate-400 hover:text-white flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              {l('刷新', 'Refresh')}
            </button>
          </div>

          {activeMeetings.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-500">
              {l(
                '当前暂无进行中的 P2P 房间。可在上方一键发起，或在任意单聊/群聊顶部直接点击语音/视频呼叫！',
                'No active P2P rooms yet. Start one above or click Call directly in any IM chat!'
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {activeMeetings.map((m) => (
                <div
                  key={m.id}
                  className="rounded-2xl border border-emerald-500/25 bg-slate-900/75 p-4 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse shrink-0" />
                      <span className="text-sm font-semibold text-white truncate">{m.roomName}</span>
                    </div>
                    <div className="text-xs text-slate-400 flex items-center gap-2 flex-wrap">
                      <span>{l(`发起人：${m.hostName}`, `Host: ${m.hostName}`)}</span>
                      <span className="inline-flex items-center gap-1 text-emerald-300">
                        <Users className="w-3 h-3" />
                        {m.participantCount} {l('人在线', 'online')}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        {m.callType === 'video' ? (
                          <Video className="w-3 h-3 text-indigo-300" />
                        ) : (
                          <PhoneCall className="w-3 h-3 text-emerald-300" />
                        )}
                        {m.callType === 'video' ? l('视频', 'Video') : l('语音', 'Audio')}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setShareTarget(m)}
                      className="p-2 rounded-xl bg-slate-800 hover:bg-emerald-600/25 border border-slate-700 hover:border-emerald-500/40 text-emerald-300 cursor-pointer"
                      title={l('分享 Web 入会链接与二维码', 'Share link & QR code')}
                    >
                      <QrCode className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleJoin(m.id)}
                      className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer"
                    >
                      {l('加入', 'Join')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleEnd(m.id)}
                      className="p-2 rounded-xl bg-slate-800 hover:bg-rose-600/80 text-slate-300 hover:text-white cursor-pointer"
                      title={l('结束房间', 'End room')}
                    >
                      <Square className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Personal Past Rooms History (collapsed by default) */}
        {pastMeetings.length > 0 && (
          <div className="rounded-2xl border border-slate-800/80 bg-slate-900/40 overflow-hidden">
            <button
              type="button"
              onClick={() => setShowHistory((v) => !v)}
              className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/40 transition cursor-pointer"
            >
              <div className="flex items-center gap-2 min-w-0">
                {showHistory ? (
                  <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                )}
                <span className="text-xs font-semibold text-slate-300 truncate">
                  {l(
                    `我参与的最近通话与会议记录（${pastMeetings.length}）`,
                    `My Recent Calls & Meetings (${pastMeetings.length})`
                  )}
                </span>
                <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-slate-500">
                  <Lock className="w-3 h-3" />
                  {l('仅展示你发起、受邀或所属群聊的记录', 'Only your own & shared-group records')}
                </span>
              </div>
              <span className="text-[11px] text-slate-400 shrink-0">
                {showHistory ? l('收起', 'Hide') : l('展开查看', 'Show')}
              </span>
            </button>
            {showHistory && (
              <div className="divide-y divide-slate-800/70 border-t border-slate-800/70">
                {pastMeetings.map((m) => (
                  <div key={m.id} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <div className="text-slate-200 font-medium truncate">{m.roomName}</div>
                      <div className="text-[11px] text-slate-500">
                        {m.hostName} · {new Date(m.createdAt).toLocaleString()}
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded-md bg-slate-800 text-slate-400 shrink-0">
                      {l('已结束', 'Ended')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      {shareTarget && (
        <MeetingShareModal
          open={Boolean(shareTarget)}
          providerPluginId="official.rtc-p2p"
          meetingId={shareTarget.id}
          roomId={shareTarget.roomId}
          roomName={shareTarget.roomName}
          hostName={shareTarget.hostName}
          initialShareToken={shareTarget.shareToken}
          initialPublicJoinEnabled={shareTarget.publicJoinEnabled !== false}
          onShareUpdated={(updated) => {
            setMeetings((prev) =>
              prev.map((m) =>
                m.id === updated.meetingId
                  ? {
                      ...m,
                      shareToken: updated.shareToken,
                      publicJoinEnabled: updated.publicJoinEnabled,
                    }
                  : m
              )
            );
          }}
          onClose={() => setShareTarget(null)}
          onToast={onToast}
        />
      )}
      </div>
    </div>
  );
}
