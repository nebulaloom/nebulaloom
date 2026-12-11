import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  Hash,
  Lock,
  LogIn,
  Play,
  QrCode,
  Radio,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Video,
  X,
} from 'lucide-react';
import { invokePluginAction } from '../api';
import { readHotCache, writeHotCache } from '../lib/client-cache';
import { MediaDiagnosticsPanel } from '../components/MediaDiagnosticsPanel';
import { MeetingShareModal } from '../components/MeetingShareModal';
import type { TytalkJoinSession } from '../components/TytalkRoomPanel';
import { useI18n } from '../i18n';

interface TytalkCloudEntitlementView {
  plan_code: string;
  plan_name: string;
  monthly_price_cny?: number;
  monthly_free_minutes: number;
  monthly_used_minutes: number;
  monthly_remaining_minutes: number;
  monthly_voice_minutes?: number;
  monthly_music_minutes?: number;
  monthly_video_hd_minutes?: number;
  monthly_screen_1080p_minutes?: number;
  max_participants_per_room: number;
  max_listeners: number;
  credit_balance_usd: number;
  quota_exhausted: boolean;
  claimed: boolean;
  verification_status?: string;
  verified_free_minutes?: number;
  quota_mode?: 'daily_fair_use' | 'monthly_commercial';
  daily_limit_minutes?: number;
  daily_used_minutes?: number;
  daily_remaining_minutes?: number;
  daily_resets_at?: string;
  billing_prompts_suppressed?: boolean;
}

interface TytalkConfigState {
  mode?: 'auto_cloud' | 'custom';
  baseUrl: string;
  appId: string;
  hasAppSecret: boolean;
  defaultProfile: string;
  defaultSlotCount: number;
  tenantId?: string;
  planCode?: string;
  planName?: string;
  quotaMode?: 'daily_fair_use' | 'monthly_commercial';
  billingPromptsSuppressed?: boolean;
  claimUrl?: string;
  consoleUrl?: string;
  upgradeUrl?: string;
  entitlement?: TytalkCloudEntitlementView | null;
  groupLimitEnabled?: boolean;
  groupLimitThreshold?: number;
  groupLimitMinutes?: number;
  provisionError?: string;
}

interface TytalkMeetingRecord {
  id: string;
  channelId: string | null;
  roomId: string;
  roomName: string;
  slotCount: number;
  baseUrl: string;
  hostId: string;
  hostName: string;
  status: 'active' | 'ended';
  activeCount?: number;
  canEnd?: boolean;
  shareToken?: string | null;
  publicJoinEnabled?: boolean;
  createdAt: string;
}

export function TytalkView({
  canConfigure = true,
  canViewConfig = true,
  realtimeTick = 0,
  onJoinSession,
  onToast,
}: {
  canConfigure?: boolean;
  canViewConfig?: boolean;
  realtimeTick?: number;
  onJoinSession: (session: TytalkJoinSession) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, localizeText } = useI18n();
  const cachedTytalk = readHotCache<{
    config: TytalkConfigState;
    meetings: TytalkMeetingRecord[];
    channels: Array<{ id: string; name: string }>;
  }>('tytalk:view');
  const [config, setConfig] = useState<TytalkConfigState>(
    () =>
      cachedTytalk?.config ?? {
        mode: 'auto_cloud',
        baseUrl: 'https://api.tytalk.cc',
        appId: '',
        hasAppSecret: false,
        defaultProfile: 'av_meeting',
        defaultSlotCount: 8,
        groupLimitEnabled: true,
        groupLimitThreshold: 2,
        groupLimitMinutes: 60,
      }
  );
  const [appSecretInput, setAppSecretInput] = useState('');
  const [showConfigDrawer, setShowConfigDrawer] = useState(false);
  const [showMediaDiag, setShowMediaDiag] = useState(false);
  const [sharingMeeting, setSharingMeeting] = useState<TytalkMeetingRecord | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [meetings, setMeetings] = useState<TytalkMeetingRecord[]>(() => cachedTytalk?.meetings ?? []);
  const [channels, setChannels] = useState<Array<{ id: string; name: string }>>(
    () => cachedTytalk?.channels ?? []
  );
  const [selectedChannelId, setSelectedChannelId] = useState('');
  const [roomName, setRoomName] = useState('');
  const [joinRoomIdInput, setJoinRoomIdInput] = useState('');
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message?: string;
    error?: string;
    latencyMs?: number;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  const loadAll = async () => {
    try {
      const [cfgRes, mtgRes, chRes] = await Promise.all([
        invokePluginAction<TytalkConfigState>('official.rtc-tytalk', 'get_config'),
        invokePluginAction<{ meetings: TytalkMeetingRecord[] }>('official.rtc-tytalk', 'list_meetings'),
        invokePluginAction<{ channels: Array<{ id: string; name: string }> }>(
          'official.im',
          'list_channels'
        ).catch(() => null),
      ]);
      setConfig(cfgRes.result);
      setMeetings(mtgRes.result.meetings);
      const nextChannels = chRes?.result.channels?.length ? chRes.result.channels : channels;
      if (chRes?.result.channels?.length) {
        setChannels(nextChannels);
      }
      writeHotCache('tytalk:view', {
        config: cfgRes.result,
        meetings: mtgRes.result.meetings,
        channels: nextChannels,
      });
      // Auto-expand config ONLY if admin hasn't configured credentials yet
      if (canConfigure && (!cfgRes.result.appId || !cfgRes.result.hasAppSecret)) {
        setShowConfigDrawer(true);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  useEffect(() => {
    void loadAll();
  }, [realtimeTick]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await invokePluginAction<TytalkConfigState>(
        'official.rtc-tytalk',
        'save_config',
        {
          mode: config.mode ?? 'custom',
          baseUrl: config.baseUrl,
          appId: config.appId,
          appSecret: appSecretInput || undefined,
          defaultProfile: config.defaultProfile,
          defaultSlotCount: config.defaultSlotCount,
          groupLimitEnabled: config.groupLimitEnabled,
          groupLimitMinutes: config.groupLimitMinutes,
        }
      );
      setConfig(res.result);
      setAppSecretInput('');
      onToast(
        l(
          'TyTalk 服务配置已保存（App Secret 已通过 AES-256-GCM 加密托管）',
          'TyTalk settings saved (App Secret encrypted with AES-256-GCM)'
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleAutoProvision = async () => {
    setBusy(true);
    try {
      const res = await invokePluginAction<TytalkConfigState>(
        'official.rtc-tytalk',
        'auto_provision',
        {}
      );
      setConfig(res.result);
      onToast(
        l(
          '已自动初始化 TyTalk 云端会议通道（1 对 1 不限时 · 多人会议单次最长 60 分钟）',
          'TyTalk Cloud meeting channel ready (unlimited 1v1 · 60-min group sessions)'
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshEntitlement = async () => {
    setBusy(true);
    try {
      const res = await invokePluginAction<TytalkConfigState>(
        'official.rtc-tytalk',
        'refresh_entitlement',
        {}
      );
      setConfig(res.result);
      onToast(l('已同步最新 TyTalk 服务状态', 'Synced latest TyTalk service status'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    setBusy(true);
    try {
      const res = await invokePluginAction<{
        ok: boolean;
        latencyMs: number;
        message?: string;
        error?: string;
      }>('official.rtc-tytalk', 'test_connection');
      setTestResult(res.result);
      onToast(
        res.result.ok
          ? res.result.message || l('TyTalk 连接正常', 'TyTalk connection OK')
          : res.result.error || l('连接失败', 'Connection failed'),
        res.result.ok ? 'info' : 'error'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleStartMeeting = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await invokePluginAction<{ session: TytalkJoinSession }>(
        'official.rtc-tytalk',
        'start_meeting',
        {
          roomName: roomName.trim() || undefined,
          channelId: selectedChannelId || null,
        }
      );
      setRoomName('');
      await loadAll();
      onJoinSession(res.result.session);
      onToast(
        selectedChannelId
          ? l('会议已发起，入会邀请卡片已同步发送至群聊', 'Meeting started and invite card sent to chat')
          : l('TyTalk 会议已创建，可复制房间号邀请成员加入', 'TyTalk meeting created — share the room ID to invite others')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleJoinById = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = joinRoomIdInput.trim();
    if (!target) return;
    setBusy(true);
    try {
      const res = await invokePluginAction<{ session: TytalkJoinSession }>(
        'official.rtc-tytalk',
        'join_meeting',
        { roomId: target }
      );
      setJoinRoomIdInput('');
      onJoinSession(res.result.session);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleJoinExisting = async (m: TytalkMeetingRecord) => {
    setBusy(true);
    try {
      const res = await invokePluginAction<{ session: TytalkJoinSession }>(
        'official.rtc-tytalk',
        'join_meeting',
        { roomId: m.roomId, meetingId: m.id }
      );
      onJoinSession(res.result.session);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleEndExisting = async (m: TytalkMeetingRecord) => {
    try {
      await invokePluginAction('official.rtc-tytalk', 'end_meeting', {
        roomId: m.roomId,
        meetingId: m.id,
      });
      await loadAll();
      onToast(l(`会议「${m.roomName}」已结束`, `Meeting "${m.roomName}" ended`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const activeMeetings = meetings.filter((m) => m.status === 'active');
  const historyMeetings = meetings.filter((m) => m.status !== 'active');

  return (
    <div className="p-4 md:p-6 max-w-5xl mx-auto space-y-6 overflow-y-auto h-full">
      {/* Clean Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Video className="w-5 h-5 text-emerald-400" />
            <h2 className="text-xl font-bold text-white">{l('视频会议', 'Video Meetings')}</h2>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
              TyTalk RTC
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            {l(
              '默认语音静音入会、不弹多余黑屏窗口；支持一键开关麦、按需开启高清视频、1080p 屏幕共享与右下角小窗悬浮。',
              'Join cleanly muted with avatar tiles (zero blank black boxes); one-click mic toggle, on-demand HD video, 1080p screen share, and floating mini-capsule.'
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setShowMediaDiag(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-800 bg-slate-900 hover:bg-slate-800 text-xs font-medium text-slate-200 cursor-pointer transition whitespace-nowrap shrink-0"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            {l('设备与权限自检', 'Device & Permission Check')}
          </button>

          {(canConfigure || canViewConfig) && (
            <button
              onClick={() => setShowConfigDrawer((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-medium cursor-pointer transition whitespace-nowrap shrink-0 ${
                showConfigDrawer
                  ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300'
                  : 'bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-300'
              }`}
            >
              <Settings2 className="w-3.5 h-3.5 shrink-0" /> {l('服务接入配置', 'Server Settings')}
              {config.hasAppSecret && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
            </button>
          )}
        </div>
      </div>

      {/* TyTalk Service Status & Continuous Session Policy Bar (zero billing prompts) */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/75 px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1 w-full">
          <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0 mt-0.5">
            <Cloud className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-white">
                {config.mode === 'custom'
                  ? l('TyTalk 自部署集群', 'TyTalk Self-Hosted Cluster')
                  : l('TyTalk 云端实时音视频', 'TyTalk Cloud Real-Time Meetings')}
              </span>
              {config.hasAppSecret && (
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  {config.mode === 'custom'
                    ? l('已连接', 'Connected')
                    : l('已就绪 · 开箱即用', 'Ready · Out of the Box')}
                </span>
              )}
              {config.entitlement?.quota_exhausted && (
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                  {l('今日公平使用额度暂满 · 次日自动重置', 'Daily Fair-Use Cap Reached · Resets Daily')}
                </span>
              )}
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                <span className="text-slate-300">
                  {config.mode === 'custom' && config.groupLimitEnabled === false
                    ? l('自部署集群 · 会议时长不限', 'Self-hosted cluster · Unlimited session duration')
                    : l(
                        `1 对 1 不限时 · ${(config.groupLimitThreshold ?? 2) + 1} 人及以上会议单次最长 ${config.groupLimitMinutes ?? 60} 分钟（到期可重开新会议继续）`,
                        `1v1 unlimited · ${(config.groupLimitThreshold ?? 2) + 1}+ users up to ${config.groupLimitMinutes ?? 60} min per session (start a new room to continue)`
                      )}
                </span>
                {config.entitlement?.max_participants_per_room ? (
                  <span>
                    {l('单房上限：', 'Room Cap: ')}
                    <strong className="text-slate-200">
                      {l(
                        `${config.entitlement.max_participants_per_room} 人`,
                        `${config.entitlement.max_participants_per_room} users`
                      )}
                    </strong>
                  </span>
                ) : null}
              </div>
              {config.provisionError && !config.hasAppSecret && (
                <div className="text-[11px] text-amber-300/90">
                  {`${l('云端通道初始化暂未完成：', 'Cloud channel initialization pending: ')}${config.provisionError}`}
                </div>
              )}
              {config.entitlement &&
                typeof config.entitlement.daily_limit_minutes === 'number' &&
                config.entitlement.daily_limit_minutes > 0 &&
                (config.entitlement.quota_exhausted ||
                  (config.entitlement.daily_used_minutes ?? 0) >=
                    config.entitlement.daily_limit_minutes * 0.7) && (
                  <div className="space-y-1 pt-0.5">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-slate-400">
                      <span>
                        {l('今日公平使用池：', 'Today Fair-Use Pool: ')}
                        <strong className="text-slate-200 font-mono">
                          {Number(config.entitlement.daily_used_minutes ?? 0).toLocaleString()} /{' '}
                          {Number(config.entitlement.daily_limit_minutes).toLocaleString()} {l('分钟', 'min')}
                        </strong>
                      </span>
                      <span>
                        {l('每日自动重置', 'Auto-resets daily')}
                      </span>
                    </div>
                    <div className="w-full max-w-md h-1.5 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          config.entitlement.quota_exhausted ? 'bg-amber-500' : 'bg-emerald-500'
                        }`}
                        style={{
                          width: `${Math.min(
                            100,
                            Math.round(
                              ((config.entitlement.daily_used_minutes ?? 0) /
                                config.entitlement.daily_limit_minutes) *
                                100
                            )
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                )}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0 sm:justify-end">
          {config.hasAppSecret && config.mode !== 'custom' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRefreshEntitlement()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-200 cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className="w-3 h-3 shrink-0" /> {l('刷新状态', 'Sync Status')}
            </button>
          )}
          {canConfigure && (!config.hasAppSecret || config.mode === 'custom') && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleAutoProvision()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-[11px] font-semibold text-white cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <Sparkles className="w-3 h-3 shrink-0" />{' '}
              {l('一键初始化云端通道', 'Auto-Connect TyTalk Cloud')}
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Admin Server Config Drawer (read-only preview + live connectivity test in public sandbox) */}
      {(canConfigure || canViewConfig) && showConfigDrawer && (
        <form
          onSubmit={(e) => {
            if (!canConfigure) {
              e.preventDefault();
              onToast(
                l(
                  '公开体验环境已预配共享 TyTalk 集群；自部署实例可自由修改并保存配置',
                  'Shared TyTalk cluster is preconfigured in public sandbox; self-hosted admins can edit freely'
                ),
                'info'
              );
              return;
            }
            void handleSaveConfig(e);
          }}
          className="rounded-2xl border border-indigo-500/40 bg-slate-900/90 p-5 space-y-3.5 shadow-xl"
        >
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold text-white flex items-center gap-2">
              <Settings2 className="w-4 h-4 text-indigo-400" />
              {canConfigure
                ? l('TyTalk 集群与 App 凭证（管理员）', 'TyTalk Cluster & App Credentials (Admin)')
                : l('TyTalk 集群与 App 凭证（只读预览）', 'TyTalk Cluster & Credentials (Read-Only Preview)')}
            </div>
            <button
              type="button"
              onClick={() => setShowConfigDrawer(false)}
              className="p-1 rounded text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {!canConfigure && (
            <div className="rounded-xl bg-indigo-950/60 border border-indigo-500/35 px-3.5 py-2.5 text-xs text-indigo-200">
              {l(
                '当前为公开体验环境，已预配共享 TyTalk 集群供免费试用（App ID 已脱敏保护）。你可以点击下方「测试集群连通性」验证链路，自部署实例后可自由修改并保存自己的 TyTalk 凭证。',
                'Public sandbox preview: a shared TyTalk cluster is preconfigured (App ID masked). You can test cluster connectivity live below; self-hosted deployments unlock full editing.'
              )}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                {l('TyTalk 控制面地址', 'TyTalk Control Plane URL')}
              </label>
              <input
                required
                readOnly={!canConfigure}
                value={config.baseUrl}
                onChange={(e) => setConfig({ ...config, baseUrl: e.target.value, mode: 'custom' })}
                placeholder="https://api.tytalk.cc"
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs font-mono text-white read-only:opacity-70"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                {l('默认语音麦位数 (Slot Count)', 'Default Voice Slots (Slot Count)')}
              </label>
              <input
                type="number"
                min={2}
                max={16}
                readOnly={!canConfigure}
                value={config.defaultSlotCount}
                onChange={(e) => setConfig({ ...config, defaultSlotCount: Number(e.target.value) })}
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white read-only:opacity-70"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">X-App-Id</label>
              <input
                readOnly={!canConfigure}
                value={config.appId}
                onChange={(e) => setConfig({ ...config, appId: e.target.value })}
                placeholder={l('输入 TyTalk App ID', 'Enter TyTalk App ID')}
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs font-mono text-white read-only:opacity-70"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                {l('X-App-Secret（留空保留原密钥）', 'X-App-Secret (leave blank to keep existing)')}
              </label>
              <input
                type="password"
                readOnly={!canConfigure}
                value={appSecretInput}
                onChange={(e) => setAppSecretInput(e.target.value)}
                placeholder={
                  config.hasAppSecret
                    ? l('已通过 AES-256 加密托管', 'Encrypted with AES-256')
                    : l('输入 App Secret', 'Enter App Secret')
                }
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs font-mono text-white read-only:opacity-70"
              />
            </div>
          </div>

          {canConfigure && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-slate-950/70 border border-slate-800 px-3.5 py-2.5 text-xs">
              <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.groupLimitEnabled !== false}
                  onChange={(e) => setConfig({ ...config, groupLimitEnabled: e.target.checked })}
                />
                <span>
                  {l(
                    '多人会议连续时长保护（3 人及以上单次默认最长 60 分钟，到期可重开新会议继续）',
                    'Group meeting continuous session limit (60 min for 3+ users; start a new room to continue)'
                  )}
                </span>
              </label>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleAutoProvision()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-[11px] text-emerald-300 cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="w-3 h-3" />
                {l('自动初始化/重置 TyTalk 云端凭证', 'Auto-Connect / Reset Cloud')}
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={busy || !canConfigure}
              title={
                canConfigure
                  ? undefined
                  : l('公开体验环境仅支持只读预览，私有部署可保存修改', 'Read-only in public sandbox; editable on self-hosted instances')
              }
              className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {canConfigure ? l('保存配置', 'Save Settings') : l('保存配置（私有部署可用）', 'Save (Self-Hosted)')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleTest()}
              className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer disabled:opacity-50"
            >
              {l('测试集群连通性', 'Test Cluster Connectivity')}
            </button>
            <a
              href={config.claimUrl || config.consoleUrl || 'https://console.tytalk.cc'}
              target="_blank"
              rel="noreferrer"
              className="text-xs text-indigo-400 hover:underline ml-auto"
            >
              {l('打开 TyTalk Cloud 控制台 ↗', 'Open TyTalk Cloud Console ↗')}
            </a>
          </div>

          {testResult && (
            <div
              className={`rounded-lg px-3 py-2 text-xs font-mono border ${
                testResult.ok
                  ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
                  : 'bg-rose-950/60 border-rose-500/40 text-rose-300'
              }`}
            >
              {testResult.ok
                ? `✅ (${testResult.latencyMs}ms) ${testResult.message}`
                : `❌ (${testResult.latencyMs}ms) ${testResult.error}`}
            </div>
          )}
        </form>
      )}

      {/* Hero Action Cards (Meeting Launcher) */}
      <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
        <form
          onSubmit={handleStartMeeting}
          className="md:col-span-3 rounded-2xl border border-indigo-500/30 bg-gradient-to-br from-indigo-950/50 via-slate-900 to-slate-900 p-5 space-y-4 shadow-lg"
        >
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-indigo-600 flex items-center justify-center shadow-lg shadow-indigo-600/30">
              <Radio className="w-5 h-5 text-white" />
            </div>
            <div>
              <div className="text-sm font-bold text-white">{l('发起快速会议', 'New Instant Meeting')}</div>
              <div className="text-[11px] text-slate-400">
                {l('创建实时会议并推送邀请卡片到选定群聊', 'Launch a real-time room and send an invite card to chat')}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              value={roomName}
              onChange={(e) => setRoomName(e.target.value)}
              placeholder={l('会议主题（留空自动命名）', 'Meeting topic (optional)')}
              className="rounded-xl bg-slate-950/90 border border-slate-700 px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-indigo-500"
            />
            <select
              value={selectedChannelId}
              onChange={(e) => setSelectedChannelId(e.target.value)}
              className="rounded-xl bg-slate-950/90 border border-slate-700 px-3 py-2.5 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
            >
              <option value="">{l('仅创建会议（不发群通知）', 'Create meeting only (no channel notice)')}</option>
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  {l('通知：', 'Notify: ')}{localizeText(c.name)}
                </option>
              ))}
            </select>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50 shadow"
          >
            {l('立即发起并进入会议室', 'Start & Join Meeting')}
          </button>
        </form>

        <form
          onSubmit={handleJoinById}
          className="md:col-span-2 rounded-2xl border border-slate-800 bg-slate-900/70 p-5 flex flex-col justify-between space-y-4"
        >
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-emerald-600/20 border border-emerald-500/30 flex items-center justify-center">
              <LogIn className="w-5 h-5 text-emerald-400" />
            </div>
            <div>
              <div className="text-sm font-bold text-white">{l('通过会议号加入', 'Join by Room ID')}</div>
              <div className="text-[11px] text-slate-400">
                {l('输入同事分享的 Room ID 秒速入会', 'Enter a shared Room ID to join instantly')}
              </div>
            </div>
          </div>

          <div className="relative">
            <Hash className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              required
              value={joinRoomIdInput}
              onChange={(e) => setJoinRoomIdInput(e.target.value)}
              placeholder={l('输入会议号（如 rm_xxx）', 'Enter Room ID (e.g. rm_xxx)')}
              className="w-full pl-8 pr-3 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
            />
          </div>

          <button
            type="submit"
            disabled={busy}
            className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
          >
            {l('加入会议', 'Join Meeting')}
          </button>
        </form>
      </div>

      {/* Active Ongoing Meetings */}
      {activeMeetings.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="text-xs font-semibold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />{' '}
              {l(`进行中的会议（${activeMeetings.length}）`, `Active Meetings (${activeMeetings.length})`)}
            </div>
            <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
              <Lock className="w-3 h-3" />
              {l('仅显示你发起、受邀或所属群聊的会议', 'Only meetings you host, joined, or share a group with')}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {activeMeetings.map((m) => (
              <div
                key={m.id}
                className="rounded-2xl border border-emerald-500/30 bg-emerald-950/15 p-4 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-white truncate">{localizeText(m.roomName)}</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">
                    {l('发起人：', 'Host: ')}{localizeText(m.hostName)}
                    {typeof m.activeCount === 'number' && (
                      <span className="ml-1.5 text-emerald-300">
                        · {l(`${m.activeCount} 人在线`, `${m.activeCount} online`)}
                      </span>
                    )}
                    {' · '}
                    <span className="font-mono">{m.roomId}</span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setSharingMeeting(m)}
                    title={l('分享 Chrome Web 链接与二维码', 'Share Chrome link & QR code')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-800/90 hover:bg-slate-700 border border-slate-700 text-xs text-emerald-300 cursor-pointer"
                  >
                    <QrCode className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">{l('分享', 'Share')}</span>
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => void handleJoinExisting(m)}
                    className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" /> {l('加入', 'Join')}
                  </button>
                  {m.canEnd && (
                    <button
                      onClick={() => void handleEndExisting(m)}
                      title={l('结束会议（仅创建者可见）', 'End meeting (Host only)')}
                      className="p-2 rounded-xl bg-rose-950/70 hover:bg-rose-900/70 border border-rose-500/30 text-rose-300 cursor-pointer"
                    >
                      <Square className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Personal Meeting History (collapsed by default to keep workspace clean & private) */}
      {historyMeetings.length > 0 && (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/50 overflow-hidden">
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
                  `我参与的最近会议记录（${historyMeetings.length}）`,
                  `My Recent Meetings (${historyMeetings.length})`
                )}
              </span>
              <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-slate-500">
                <Lock className="w-3 h-3" />
                {l('仅自己可见相关记录', 'Scoped to your meetings')}
              </span>
            </div>
            <span className="text-[11px] text-slate-400 shrink-0">
              {showHistory ? l('收起', 'Hide') : l('展开查看', 'Show')}
            </span>
          </button>
          {showHistory && (
            <div className="divide-y divide-slate-800/80 border-t border-slate-800/80">
              {historyMeetings.map((m) => (
                <div key={m.id} className="px-4 py-3 flex items-center justify-between gap-4 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-200 truncate">{localizeText(m.roomName)}</div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {l('发起人：', 'Host: ')}{localizeText(m.hostName)} · {new Date(m.createdAt).toLocaleString()}
                    </div>
                  </div>
                  <span className="px-2 py-0.5 rounded-full bg-slate-800 text-[10px] text-slate-400 shrink-0">
                    {l('已结束', 'Ended')}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <MediaDiagnosticsPanel
        open={showMediaDiag}
        onClose={() => setShowMediaDiag(false)}
        onToast={onToast}
      />
      {sharingMeeting && (
        <MeetingShareModal
          open={Boolean(sharingMeeting)}
          meetingId={sharingMeeting.id}
          roomId={sharingMeeting.roomId}
          roomName={sharingMeeting.roomName}
          hostName={sharingMeeting.hostName}
          initialShareToken={sharingMeeting.shareToken}
          initialPublicJoinEnabled={sharingMeeting.publicJoinEnabled !== false}
          onShareUpdated={(info) => {
            setMeetings((prev) =>
              prev.map((item) =>
                item.id === info.meetingId
                  ? {
                      ...item,
                      shareToken: info.shareToken,
                      publicJoinEnabled: info.publicJoinEnabled,
                    }
                  : item
              )
            );
            setSharingMeeting((cur) =>
              cur && cur.id === info.meetingId
                ? {
                    ...cur,
                    shareToken: info.shareToken,
                    publicJoinEnabled: info.publicJoinEnabled,
                  }
                : cur
            );
          }}
          onClose={() => setSharingMeeting(null)}
          onToast={onToast}
        />
      )}
    </div>
  );
}
