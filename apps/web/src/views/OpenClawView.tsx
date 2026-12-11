import { useEffect, useState } from 'react';
import {
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Copy,
  KeyRound,
  Lock,
  MessageSquare,
  Plus,
  Power,
  Radio,
  RefreshCw,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { invokePluginAction } from '../api';
import { getActiveServerUrl } from '../lib/server-connection';
import { useI18n } from '../i18n';

interface OpenClawBotItem {
  id: string;
  name: string;
  handle: string;
  description: string;
  tokenPreview: string;
  groupTriggerMode: 'mention' | 'all';
  gatewayUrl: string;
  gatewayAgentId: string;
  gatewayProtocol: 'auto' | 'openai-chat' | 'hooks-agent';
  allowPrivateGateway: boolean;
  hasGatewayToken: boolean;
  enabled: boolean;
  streamConnections: number;
  online: boolean;
  connectionMode: 'channel-stream' | 'gateway-direct' | 'unconnected';
  messageCount: number;
  joinedGroups: Array<{ id: string; name: string }>;
  lastSeenAt: string | null;
  createdAt: string;
}

interface OpenClawEventItem {
  id: string;
  botId: string;
  botName: string;
  direction: string;
  channelId: string;
  ok: boolean;
  statusCode: number;
  latencyMs: number;
  summary: string;
  createdAt: string;
}

interface GroupChannelLite {
  id: string;
  type: 'direct' | 'group';
  name: string;
  memberIds: string[];
}

export function OpenClawView({
  realtimeTick,
  onNavigate,
  onToast,
}: {
  realtimeTick: number;
  onNavigate: (route: string) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, localizeText } = useI18n();
  const [bots, setBots] = useState<OpenClawBotItem[]>([]);
  const [events, setEvents] = useState<OpenClawEventItem[]>([]);
  const [groups, setGroups] = useState<GroupChannelLite[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [loading, setLoading] = useState(false);

  // Create bot form
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  const [description, setDescription] = useState('');
  const [groupTriggerMode, setGroupTriggerMode] = useState<'mention' | 'all'>('mention');
  const [gatewayUrl, setGatewayUrl] = useState('');
  const [gatewayToken, setGatewayToken] = useState('');
  const [gatewayAgentId, setGatewayAgentId] = useState('main');
  const [gatewayProtocol, setGatewayProtocol] = useState<'auto' | 'openai-chat' | 'hooks-agent'>('auto');
  const [selectedInitialGroups, setSelectedInitialGroups] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // Newly minted one-time token banner
  const [freshToken, setFreshToken] = useState<{ botId: string; botName: string; token: string } | null>(null);
  const [expandedSnippetBotId, setExpandedSnippetBotId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [joinGroupDraft, setJoinGroupDraft] = useState<Record<string, string>>({});
  const [showBridgeLogs, setShowBridgeLogs] = useState(false);

  const serverOrigin =
    getActiveServerUrl() || (typeof window !== 'undefined' ? window.location.origin : 'https://test.nebulaloom.com');

  const loadAll = async () => {
    setLoading(true);
    try {
      const [botRes, chRes] = await Promise.all([
        invokePluginAction<{
          bots: OpenClawBotItem[];
          events: OpenClawEventItem[];
          canManage: boolean;
        }>('official.openclaw', 'list_bots'),
        invokePluginAction<{ channels: GroupChannelLite[] }>('official.im', 'list_channels').catch(
          () => null
        ),
      ]);
      setBots(botRes.result.bots ?? []);
      setEvents(botRes.result.events ?? []);
      setCanManage(Boolean(botRes.result.canManage));
      if (chRes?.result.channels) {
        setGroups(
          chRes.result.channels.filter((c) => c.type === 'group' && !c.memberIds.includes('*'))
        );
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

  const copyText = (key: string, value: string) => {
    void navigator.clipboard?.writeText(value).catch(() => {});
    setCopiedKey(key);
    onToast(l('已复制到剪贴板', 'Copied to clipboard'));
    setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 2000);
  };

  const buildOpenClawConfigJson = (tokenValue: string) =>
    JSON.stringify(
      {
        channels: {
          nebulaloom: {
            enabled: true,
            serverUrl: serverOrigin,
            botToken: tokenValue,
            dmPolicy: 'open',
            groupPolicy: 'open',
          },
        },
      },
      null,
      2
    );

  const handleCreateBot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSubmitting(true);
    try {
      const res = await invokePluginAction<{ bot: OpenClawBotItem; botToken: string }>(
        'official.openclaw',
        'create_bot',
        {
          name: name.trim(),
          handle: handle.trim() || undefined,
          description: description.trim(),
          groupTriggerMode,
          gatewayUrl: gatewayUrl.trim() || undefined,
          gatewayToken: gatewayToken.trim() || undefined,
          gatewayAgentId: gatewayAgentId.trim() || 'main',
          gatewayProtocol,
          groupIds: selectedInitialGroups,
        }
      );
      setFreshToken({
        botId: res.result.bot.id,
        botName: res.result.bot.name,
        token: res.result.botToken,
      });
      setName('');
      setHandle('');
      setDescription('');
      setGatewayUrl('');
      setGatewayToken('');
      setSelectedInitialGroups([]);
      setShowCreate(false);
      await loadAll();
      onToast(l(`已创建 OpenClaw 机器人「${res.result.bot.name}」`, `Created bot "${res.result.bot.name}"`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenDm = async (botId: string) => {
    try {
      const res = await invokePluginAction<{ channel: { id: string } }>(
        'official.openclaw',
        'open_dm',
        { botId }
      );
      onNavigate(`/im?channel=${encodeURIComponent(res.result.channel.id)}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleJoinGroup = async (botId: string) => {
    const channelId = joinGroupDraft[botId];
    if (!channelId) return;
    try {
      await invokePluginAction('official.openclaw', 'join_group', { botId, channelId });
      setJoinGroupDraft((prev) => ({ ...prev, [botId]: '' }));
      await loadAll();
      onToast(l('已将 OpenClaw 机器人拉入群聊', 'Bot added to group chat'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleLeaveGroup = async (botId: string, channelId: string) => {
    try {
      await invokePluginAction('official.openclaw', 'leave_group', { botId, channelId });
      await loadAll();
      onToast(l('已将机器人移出该群聊', 'Bot removed from group'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleToggleTriggerMode = async (bot: OpenClawBotItem) => {
    const next = bot.groupTriggerMode === 'mention' ? 'all' : 'mention';
    try {
      await invokePluginAction('official.openclaw', 'update_bot', {
        botId: bot.id,
        groupTriggerMode: next,
      });
      await loadAll();
      onToast(
        next === 'all'
          ? l('已切换为响应群内全部消息', 'Switched to respond to all group messages')
          : l('已切换为仅 @机器人 或回复触发', 'Switched to @mention / reply trigger')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleToggleEnabled = async (bot: OpenClawBotItem) => {
    try {
      await invokePluginAction('official.openclaw', 'update_bot', {
        botId: bot.id,
        enabled: !bot.enabled,
      });
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleRotateToken = async (bot: OpenClawBotItem) => {
    try {
      const res = await invokePluginAction<{ bot: OpenClawBotItem; botToken: string }>(
        'official.openclaw',
        'rotate_token',
        { botId: bot.id }
      );
      setFreshToken({
        botId: res.result.bot.id,
        botName: res.result.bot.name,
        token: res.result.botToken,
      });
      await loadAll();
      onToast(l('已生成新的 Bot Token，请及时更新 OpenClaw 配置', 'Bot token rotated'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleDeleteBot = async (bot: OpenClawBotItem) => {
    try {
      await invokePluginAction('official.openclaw', 'delete_bot', { botId: bot.id });
      await loadAll();
      onToast(l(`已删除机器人「${bot.name}」`, `Deleted bot "${bot.name}"`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold text-white flex items-center gap-2">
                <Bot className="w-5 h-5 text-indigo-400" />
                {l('OpenClaw 频道与对话机器人', 'OpenClaw Channel & Bot Bridge')}
              </h1>
              <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                cap:openclaw/v1
              </span>
            </div>
            <p className="text-xs text-slate-400 max-w-2xl">
              {l(
                '将 NebulaLoom 接入你的 OpenClaw 作为原生 Channel：支持在通讯录中与 OpenClaw 机器人 1 对 1 单聊，也可拉入任意团队群聊按 @机器人 或全群模式协同对话。',
                'Connect OpenClaw to NebulaLoom as a native messaging channel: chat 1-on-1 with OpenClaw bots or add them to any team group chat via WebSocket stream or direct Gateway API.'
              )}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
              title={l('刷新状态', 'Refresh')}
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            {canManage && (
              <button
                type="button"
                onClick={() => setShowCreate((v) => !v)}
                className="keep-white inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                {l('新建 OpenClaw 机器人', 'New OpenClaw Bot')}
              </button>
            )}
          </div>
        </div>

        {/* One-time Fresh Bot Token & Ready-to-Paste openclaw.json */}
        {freshToken && (
          <div className="rounded-2xl border border-emerald-500/40 bg-emerald-950/25 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
                <KeyRound className="w-4 h-4" />
                {l(
                  `机器人「${freshToken.botName}」一次性 Bot Token（请立即复制保存）`,
                  `One-time Bot Token for "${freshToken.botName}" (copy now)`
                )}
              </div>
              <button
                type="button"
                onClick={() => setFreshToken(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="flex-1 min-w-[200px] px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-emerald-300 break-all">
                {freshToken.token}
              </code>
              <button
                type="button"
                onClick={() => copyText('fresh-token', freshToken.token)}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white cursor-pointer"
              >
                {copiedKey === 'fresh-token' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {l('复制 Token', 'Copy Token')}
              </button>
              <button
                type="button"
                onClick={() => copyText('fresh-cfg', buildOpenClawConfigJson(freshToken.token))}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
              >
                {copiedKey === 'fresh-cfg' ? <Check className="w-3.5 h-3.5" /> : <Code2 className="w-3.5 h-3.5" />}
                {l('复制 openclaw.json 配置', 'Copy openclaw.json')}
              </button>
            </div>
            <pre className="p-3 rounded-xl bg-slate-950/90 border border-slate-800 text-[11px] font-mono text-slate-300 overflow-x-auto">
              {buildOpenClawConfigJson(freshToken.token)}
            </pre>
            <div className="text-[11px] text-slate-400 font-mono">
              {l('安装 OpenClaw Channel 插件：', 'Install OpenClaw channel plugin: ')}{' '}
              <span className="text-indigo-300">
                openclaw plugins install ./extensions/openclaw-channel-nebulaloom
              </span>
            </div>
          </div>
        )}

        {/* Create Bot Form */}
        {showCreate && canManage && (
          <form
            onSubmit={handleCreateBot}
            className="rounded-2xl border border-indigo-500/40 bg-slate-900/90 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">
                {l('新建 OpenClaw 频道机器人', 'Create OpenClaw Channel Bot')}
              </h2>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  {l('机器人名称 *', 'Bot Name *')}
                </label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={l('如：OpenClaw 研发助手', 'e.g. OpenClaw Dev Assistant')}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  {l('@提及标识 Handle（可选）', '@Handle (optional)')}
                </label>
                <input
                  value={handle}
                  onChange={(e) => setHandle(e.target.value)}
                  placeholder="openclaw-dev"
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs font-mono text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  {l('群聊响应模式', 'Group Trigger Mode')}
                </label>
                <select
                  value={groupTriggerMode}
                  onChange={(e) => setGroupTriggerMode(e.target.value as 'mention' | 'all')}
                  className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
                >
                  <option value="mention">{l('仅 @机器人 或回复时触发（推荐）', '@Mention or reply only (Recommended)')}</option>
                  <option value="all">{l('响应群内全部消息', 'Respond to all group messages')}</option>
                </select>
              </div>
            </div>

            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={l('简介说明（如：负责代码评审、运维排障与日常问答）', 'Short bot description...')}
              className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
            />

            {/* Optional Direct Gateway Push settings */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-3">
              <div className="text-[11px] font-semibold text-slate-300">
                {l(
                  '可选：直连 OpenClaw Gateway 地址（留空则默认使用 OpenClaw Channel WebSocket 长连接模式）',
                  'Optional: Direct OpenClaw Gateway URL (leave empty to use WebSocket Channel Stream)'
                )}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
                <input
                  value={gatewayUrl}
                  onChange={(e) => setGatewayUrl(e.target.value)}
                  placeholder="http://127.0.0.1:18789"
                  className="md:col-span-2 rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs font-mono text-white"
                />
                <input
                  type="password"
                  value={gatewayToken}
                  onChange={(e) => setGatewayToken(e.target.value)}
                  placeholder={l('Gateway Token（AES-256 加密）', 'Gateway Token')}
                  className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
                />
                <div className="flex gap-1.5 min-w-0">
                  <input
                    value={gatewayAgentId}
                    onChange={(e) => setGatewayAgentId(e.target.value)}
                    placeholder="main"
                    title="OpenClaw Agent ID"
                    className="w-20 min-w-0 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs font-mono text-white shrink-0"
                  />
                  <select
                    value={gatewayProtocol}
                    onChange={(e) =>
                      setGatewayProtocol(e.target.value as 'auto' | 'openai-chat' | 'hooks-agent')
                    }
                    className="flex-1 min-w-0 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs text-white"
                  >
                    <option value="auto">Auto</option>
                    <option value="openai-chat">/v1/chat</option>
                    <option value="hooks-agent">/hooks/agent</option>
                  </select>
                </div>
              </div>
            </div>

            {groups.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] text-slate-400">
                  {l('创建后自动加入以下群聊（可选）：', 'Auto-join groups (optional):')}
                </div>
                <div className="flex flex-wrap gap-2">
                  {groups.map((g) => {
                    const checked = selectedInitialGroups.includes(g.id);
                    return (
                      <label
                        key={g.id}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs cursor-pointer ${
                          checked
                            ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300'
                            : 'bg-slate-950 border-slate-800 text-slate-300'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedInitialGroups((prev) =>
                              checked ? prev.filter((id) => id !== g.id) : [...prev, g.id]
                            )
                          }
                          className="accent-indigo-500"
                        />
                        <span>{localizeText(g.name)}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="keep-white px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                {submitting ? l('创建中…', 'Creating...') : l('创建并生成 Channel Token', 'Create & Mint Token')}
              </button>
            </div>
          </form>
        )}

        {/* Bots List */}
        {bots.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-10 text-center space-y-3">
            <Bot className="w-10 h-10 text-indigo-400 mx-auto opacity-80" />
            <div className="text-sm font-semibold text-white">
              {l('尚未创建 OpenClaw 频道机器人', 'No OpenClaw Bots Configured Yet')}
            </div>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              {l(
                '创建一个机器人后，即可在团队消息中像同事一样与 OpenClaw 单聊，或者把机器人拉入任意项目群中 @它 协同工作。',
                'Create a bot to start 1-on-1 DMs with OpenClaw or invite it into any team group chat.'
              )}
            </p>
            {canManage && (
              <button
                type="button"
                onClick={() => setShowCreate(true)}
                className="keep-white inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                {l('创建第一个 OpenClaw 机器人', 'Create First OpenClaw Bot')}
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {bots.map((bot) => {
              const joinedSet = new Set(bot.joinedGroups.map((g) => g.id));
              const availableGroups = groups.filter((g) => !joinedSet.has(g.id));
              const snippetOpen = expandedSnippetBotId === bot.id;

              return (
                <div
                  key={bot.id}
                  className="rounded-2xl border border-slate-800 bg-slate-900/75 p-4 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="keep-white w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500 to-cyan-500 flex items-center justify-center text-white shadow shrink-0">
                          <Bot className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h3 className="text-sm font-bold text-white truncate">{bot.name}</h3>
                            <span className="text-[10px] font-mono text-indigo-300 bg-indigo-500/15 px-1.5 py-0.5 rounded">
                              @{bot.handle}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                            {bot.id} · Token: {bot.tokenPreview} · {bot.messageCount}{' '}
                            {l('条回复', 'replies')}
                          </div>
                        </div>
                      </div>

                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0 ${
                          !bot.enabled
                            ? 'bg-slate-800 text-slate-400'
                            : bot.connectionMode === 'channel-stream'
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                              : bot.connectionMode === 'gateway-direct'
                                ? 'bg-sky-500/20 text-sky-300 border border-sky-500/30'
                                : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                        }`}
                      >
                        <Radio className="w-2.5 h-2.5" />
                        {!bot.enabled
                          ? l('已停用', 'Disabled')
                          : bot.connectionMode === 'channel-stream'
                            ? l(`Channel 在线 (${bot.streamConnections})`, `Stream Live (${bot.streamConnections})`)
                            : bot.connectionMode === 'gateway-direct'
                              ? l('Gateway 直连', 'Gateway Direct')
                              : l('等待接入', 'Waiting')}
                      </span>
                    </div>

                    {bot.description && (
                      <p className="text-xs text-slate-300 leading-relaxed">{bot.description}</p>
                    )}

                    {/* Joined Groups & Add-to-Group Picker */}
                    <div className="rounded-xl bg-slate-950/70 border border-slate-800/90 p-3 space-y-2">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-400 font-medium">
                          {l('已加入的群聊', 'Joined Groups')} ({bot.joinedGroups.length})
                        </span>
                        <button
                          type="button"
                          disabled={!canManage}
                          onClick={() => void handleToggleTriggerMode(bot)}
                          className="text-[10px] px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-indigo-300 cursor-pointer disabled:opacity-60"
                        >
                          {bot.groupTriggerMode === 'all'
                            ? l('触发：全群消息', 'Trigger: All msgs')
                            : l('触发：@机器人', 'Trigger: @mention')}
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {bot.joinedGroups.map((g) => (
                          <span
                            key={g.id}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-[11px] text-indigo-300"
                          >
                            <span># {localizeText(g.name)}</span>
                            <button
                              type="button"
                              onClick={() => void handleLeaveGroup(bot.id, g.id)}
                              className="text-indigo-400 hover:text-rose-400 cursor-pointer"
                              title={l('移出该群', 'Remove from group')}
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        ))}
                        {bot.joinedGroups.length === 0 && (
                          <span className="text-[11px] text-slate-500">
                            {l('暂未加入自定义群（在全员大厅中 @它 也可直接呼叫）', 'Not in custom groups yet')}
                          </span>
                        )}
                      </div>

                      {availableGroups.length > 0 && (
                        <div className="flex items-center gap-1.5 pt-1">
                          <select
                            value={joinGroupDraft[bot.id] ?? ''}
                            onChange={(e) =>
                              setJoinGroupDraft((prev) => ({ ...prev, [bot.id]: e.target.value }))
                            }
                            className="flex-1 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1 text-[11px] text-white"
                          >
                            <option value="">{l('选择要加入的群聊...', 'Select group to join...')}</option>
                            {availableGroups.map((g) => (
                              <option key={g.id} value={g.id}>
                                {localizeText(g.name)}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={!joinGroupDraft[bot.id]}
                            onClick={() => void handleJoinGroup(bot.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-[11px] font-medium text-white cursor-pointer disabled:opacity-40"
                          >
                            <UserPlus className="w-3 h-3" /> {l('拉入群', 'Add')}
                          </button>
                        </div>
                      )}
                    </div>

                    {snippetOpen && (
                      <div className="rounded-xl bg-slate-950 border border-slate-800 p-3 space-y-2 text-[11px]">
                        <div className="flex items-center justify-between text-slate-300 font-medium">
                          <span>{l('OpenClaw Channel 接入信息', 'OpenClaw Channel Connection Info')}</span>
                          <button
                            type="button"
                            onClick={() =>
                              copyText(
                                `cfg-${bot.id}`,
                                buildOpenClawConfigJson('<YOUR_BOT_TOKEN>')
                              )
                            }
                            className="text-indigo-400 hover:underline cursor-pointer"
                          >
                            {l('复制配置模板', 'Copy template')}
                          </button>
                        </div>
                        <div className="font-mono text-[10px] text-slate-400 space-y-1 break-all">
                          <div>Stream WS: {serverOrigin.replace(/^http/, 'ws')}/ws/openclaw?token=ocl_...</div>
                          <div>Send API : POST {serverOrigin}/api/openclaw/v1/messages</div>
                          <div>Extension: extensions/openclaw-channel-nebulaloom</div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Card Footer Actions */}
                  <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-800">
                    <button
                      type="button"
                      onClick={() => void handleOpenDm(bot.id)}
                      className="keep-white inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white cursor-pointer"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      {l('立即单聊对话', 'Chat 1-on-1')}
                    </button>

                    <button
                      type="button"
                      onClick={() => setExpandedSnippetBotId(snippetOpen ? null : bot.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                    >
                      <Code2 className="w-3.5 h-3.5" />
                      {l('接入指南', 'Connect')}
                    </button>

                    {canManage && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleRotateToken(bot)}
                          title={l('重新生成 Bot Token', 'Rotate Token')}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                        >
                          <KeyRound className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleToggleEnabled(bot)}
                          title={bot.enabled ? l('停用', 'Disable') : l('启用', 'Enable')}
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                        >
                          <Power className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteBot(bot)}
                          title={l('删除机器人', 'Delete Bot')}
                          className="ml-auto p-1.5 rounded-lg bg-rose-950/60 hover:bg-rose-900/60 text-rose-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Admin-only collapsed bridge diagnostics (status & latency only, never chat content) */}
        {canManage && events.length > 0 && (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 overflow-hidden">
            <button
              type="button"
              onClick={() => setShowBridgeLogs((v) => !v)}
              className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-800/40 transition cursor-pointer"
            >
              <div className="flex items-center gap-2 min-w-0">
                {showBridgeLogs ? (
                  <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                )}
                <Lock className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span className="text-xs font-semibold text-slate-200 truncate">
                  {l(
                    '桥接运行诊断日志（仅状态与耗时，不含聊天正文）',
                    'Bridge Diagnostics (Status & Latency Only · No Chat Content)'
                  )}
                </span>
                <span className="px-1.5 py-0.5 rounded-full bg-slate-800 text-[10px] text-slate-400 shrink-0">
                  {events.length}
                </span>
              </div>
              <span className="text-[11px] text-slate-400 shrink-0">
                {showBridgeLogs ? l('收起', 'Hide') : l('展开排查', 'Inspect')}
              </span>
            </button>
            {showBridgeLogs && (
              <div className="px-4 pb-4 pt-1 space-y-2 border-t border-slate-800/80">
                <div className="text-[11px] text-slate-500">
                  {l(
                    '隐私保护：仅展示你本人所在会话的连接状态与耗时，其他成员的私聊记录不会存储或展示。',
                    'Privacy protected: only status and latency for channels you belong to are shown. Other members’ chats are never exposed.'
                  )}
                </div>
                <div className="space-y-1.5 max-h-60 overflow-y-auto font-mono text-[11px]">
                  {events.map((ev) => (
                    <div
                      key={ev.id}
                      className="flex items-center justify-between gap-3 px-3 py-1.5 rounded-lg bg-slate-950/80 border border-slate-800/80"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] shrink-0 ${
                            ev.ok
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'bg-rose-500/20 text-rose-300'
                          }`}
                        >
                          {ev.direction}
                        </span>
                        <span className="text-white font-semibold shrink-0">{ev.botName}</span>
                        <span className="text-slate-400 truncate">{ev.summary}</span>
                      </div>
                      <span className="text-[10px] text-slate-500 shrink-0">
                        {ev.latencyMs > 0 ? `${ev.latencyMs}ms · ` : ''}
                        {new Date(ev.createdAt).toLocaleTimeString()}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
