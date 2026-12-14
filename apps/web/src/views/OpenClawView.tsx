import { installerUrl, setupCommand } from '../lib/channelSetup';
import { useEffect, useState } from 'react';
import {
  AlertTriangle,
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
  Shield,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { invokePluginAction } from '../api';
import { getActiveServerUrl } from '../lib/server-connection';
import { useI18n } from '../i18n';

type BotVisibility = 'private' | 'shared' | 'workspace';
type BotDmPolicy = 'shared' | 'owner_only' | 'managers' | 'allowlist' | 'all' | 'disabled';
type BotConnectionState = 'connected' | 'pending' | 'token_invalid' | 'disabled';

interface OpenClawAuthError {
  code: string;
  message: string;
  at: string | null;
}

interface OpenClawBotItem {
  id: string;
  name: string;
  handle: string;
  description: string;
  createdBy: string;
  ownerName: string;
  isOwner: boolean;
  canEdit: boolean;
  visibility: BotVisibility;
  sharedUserIds: string[];
  sharedCount: number;
  dmPolicy: BotDmPolicy;
  dmAllowUserIds: string[];
  dmAllowCount: number;
  canDirectChat: boolean;
  dmDeniedReason: string | null;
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
  connectionState?: BotConnectionState;
  lastAuthError?: OpenClawAuthError | null;
  messageCount: number;
  joinedGroups: Array<{ id: string; name: string }>;
  lastSeenAt: string | null;
  createdAt: string;
}

interface WorkspaceMemberLite {
  id: string;
  username: string;
  displayName: string;
  roles: string[];
  isBot?: boolean;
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
  const [members, setMembers] = useState<WorkspaceMemberLite[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [canCreate, setCanCreate] = useState(false);
  const [loading, setLoading] = useState(false);

  // Create bot form
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [handle, setHandle] = useState('');
  const [description, setDescription] = useState('');
  const [groupTriggerMode, setGroupTriggerMode] = useState<'mention' | 'all'>('mention');
  const [visibility, setVisibility] = useState<BotVisibility>('private');
  const [sharedUserIds, setSharedUserIds] = useState<string[]>([]);
  const [dmPolicy, setDmPolicy] = useState<BotDmPolicy>('shared');
  const [dmAllowUserIds, setDmAllowUserIds] = useState<string[]>([]);
  const [gatewayUrl, setGatewayUrl] = useState('');
  const [gatewayToken, setGatewayToken] = useState('');
  const [gatewayAgentId, setGatewayAgentId] = useState('main');
  const [gatewayProtocol, setGatewayProtocol] = useState<'auto' | 'openai-chat' | 'hooks-agent'>('auto');
  const [selectedInitialGroups, setSelectedInitialGroups] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // Inline sharing & DM permissions editor per bot
  const [editingAccessBotId, setEditingAccessBotId] = useState<string | null>(null);
  const [editVisibility, setEditVisibility] = useState<BotVisibility>('private');
  const [editSharedUserIds, setEditSharedUserIds] = useState<string[]>([]);
  const [editDmPolicy, setEditDmPolicy] = useState<BotDmPolicy>('shared');
  const [editDmAllowUserIds, setEditDmAllowUserIds] = useState<string[]>([]);
  const [savingAccess, setSavingAccess] = useState(false);

  // Confirmation modal when sharing bot to non-manager members whose DM would be blocked
  const [dmShareConfirm, setDmShareConfirm] = useState<{
    mode: 'create' | 'edit';
    botId?: string;
    dmPolicy: BotDmPolicy;
    blockedMembers: WorkspaceMemberLite[];
    resolution: 'switch_to_shared' | 'add_to_allowlist' | 'keep_policy';
  } | null>(null);

  // Newly minted one-time token banner
  const [freshToken, setFreshToken] = useState<{ botId: string; botName: string; token: string } | null>(null);
  const [expandedSnippetBotId, setExpandedSnippetBotId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [joinGroupDraft, setJoinGroupDraft] = useState<Record<string, string>>({});
  const [showBridgeLogs, setShowBridgeLogs] = useState(false);

  const serverOrigin =
    getActiveServerUrl() || (typeof window !== 'undefined' ? window.location.origin : 'https://app.nebulaloom.com');

  const loadAll = async () => {
    setLoading(true);
    try {
      const [botRes, chRes, candRes] = await Promise.all([
        invokePluginAction<{
          bots: OpenClawBotItem[];
          events: OpenClawEventItem[];
          canManage: boolean;
          canCreate?: boolean;
        }>('official.openclaw', 'list_bots'),
        invokePluginAction<{ channels: GroupChannelLite[] }>('official.im', 'list_channels').catch(
          () => null
        ),
        invokePluginAction<{ users: WorkspaceMemberLite[] }>('official.im', 'list_candidates').catch(
          () => null
        ),
      ]);
      setBots(botRes.result.bots ?? []);
      setEvents(botRes.result.events ?? []);
      setCanManage(Boolean(botRes.result.canManage));
      setCanCreate(
        botRes.result.canCreate !== undefined
          ? Boolean(botRes.result.canCreate)
          : Boolean(botRes.result.canManage)
      );
      if (chRes?.result.channels) {
        setGroups(
          chRes.result.channels.filter((c) => c.type === 'group' && !c.memberIds.includes('*'))
        );
      }
      if (candRes?.result.users) {
        setMembers(candRes.result.users.filter((u) => !u.isBot));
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

  const copyText = async (key: string, value: string) => {
    try { await navigator.clipboard.writeText(value); }
    catch { onToast(l('无法访问剪贴板，请手动复制', 'Clipboard unavailable. Copy manually.'), 'error'); return; }
    setCopiedKey(key);
    onToast(l('已复制到剪贴板', 'Copied to clipboard'));
    setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 2000);
  };

  const [revealedToken, setRevealedToken] = useState(false);
  const setupSteps = (
    <div className="space-y-2 text-xs text-slate-300">
      <a href={installerUrl} target="_blank" rel="noopener noreferrer" download="nebulaloom-setup.mjs" className="inline-block text-indigo-300 underline">
        {l('1. 下载接入助手（内含插件）', '1. Download setup assistant with plugin')}
      </a>
      <p>{l('2. 在运行 OpenClaw 的电脑上，进入下载目录，打开终端执行：','2. On the OpenClaw computer, open a terminal in the download folder and run:')}</p>
      <div className="flex flex-wrap gap-2 items-center"><code className="break-all bg-slate-950 rounded-lg p-2">{setupCommand(serverOrigin)}</code>
        <button type="button" className="text-indigo-300 underline" onClick={() => copyText('setup',setupCommand(serverOrigin))}>{copiedKey === 'setup' ? l('已复制','Copied') : l('复制命令','Copy command')}</button>
      </div>
      <p>{l('3. 核对插件来源和站点，按提示粘贴机器人令牌。不要发送到聊天框。助手会更新默认机器人，不会替换其他频道。','3. Check the plugin source and site. Paste the bot token only at the prompt, not in chat. This updates the default bot, not other channels.')}</p>
      <p className="text-slate-400">{l('已有 OpenLoom 通道且在线？无需重复安装。同一机器人请只连接一次。','Already online via OpenLoom? Do not connect the same bot twice.')}</p>
      <button type="button" className="text-emerald-300 underline" onClick={() => void loadAll()}>{l('刷新连接状态','Refresh connection')}</button>
    </div>
  );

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

  const isWorkspaceManager = (u: WorkspaceMemberLite) =>
    u.roles.includes('admin') || u.roles.includes('owner');

  const findSharedMembersBlockedFromDm = (
    selectedSharedIds: string[],
    policy: BotDmPolicy,
    allowIds: string[],
    ownerId?: string
  ): WorkspaceMemberLite[] => {
    if (policy !== 'managers' && policy !== 'owner_only') return [];
    const allowSet = new Set(allowIds);
    return selectedSharedIds
      .map((id) => members.find((m) => m.id === id))
      .filter((u): u is WorkspaceMemberLite => {
        if (!u) return false;
        if (ownerId && u.id === ownerId) return false;
        if (allowSet.has(u.id)) return false;
        if (policy === 'managers' && isWorkspaceManager(u)) return false;
        return true;
      });
  };

  const resolveBotConnectionState = (bot: OpenClawBotItem): BotConnectionState => {
    if (bot.connectionState) return bot.connectionState;
    if (!bot.enabled) return 'disabled';
    if (bot.online || bot.connectionMode === 'channel-stream' || bot.connectionMode === 'gateway-direct') {
      return 'connected';
    }
    return 'pending';
  };

  const submitCreateBot = async (overrideDmPolicy?: BotDmPolicy, overrideDmAllowIds?: string[]) => {
    if (!name.trim()) return;
    const effectiveDmPolicy = overrideDmPolicy ?? dmPolicy;
    const effectiveDmAllowIds = overrideDmAllowIds ?? dmAllowUserIds;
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
          visibility,
          sharedUserIds: visibility === 'shared' ? sharedUserIds : [],
          dmPolicy: effectiveDmPolicy,
          dmAllowUserIds:
            effectiveDmPolicy === 'allowlist' || effectiveDmPolicy === 'managers'
              ? effectiveDmAllowIds
              : [],
          gatewayUrl: gatewayUrl.trim() || undefined,
          gatewayToken: gatewayToken.trim() || undefined,
          gatewayAgentId: gatewayAgentId.trim() || 'main',
          gatewayProtocol,
          groupIds: selectedInitialGroups,
        }
      );
      setRevealedToken(false);
      setFreshToken({
        botId: res.result.bot.id,
        botName: res.result.bot.name,
        token: res.result.botToken,
      });
      setName('');
      setHandle('');
      setDescription('');
      setVisibility('private');
      setSharedUserIds([]);
      setDmPolicy('shared');
      setDmAllowUserIds([]);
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

  const handleCreateBot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    if (visibility === 'shared') {
      const blocked = findSharedMembersBlockedFromDm(sharedUserIds, dmPolicy, dmAllowUserIds);
      if (blocked.length > 0) {
        setDmShareConfirm({
          mode: 'create',
          dmPolicy,
          blockedMembers: blocked,
          resolution: 'switch_to_shared',
        });
        return;
      }
    }
    await submitCreateBot();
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
      setRevealedToken(false);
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

  const openAccessEditor = (bot: OpenClawBotItem) => {
    if (editingAccessBotId === bot.id) {
      setEditingAccessBotId(null);
      return;
    }
    setEditingAccessBotId(bot.id);
    setEditVisibility(bot.visibility ?? 'private');
    setEditSharedUserIds(bot.sharedUserIds ?? []);
    setEditDmPolicy(bot.dmPolicy === 'all' ? 'shared' : (bot.dmPolicy ?? 'shared'));
    setEditDmAllowUserIds(bot.dmAllowUserIds ?? []);
  };

  const commitSaveAccess = async (
    botId: string,
    overrideDmPolicy?: BotDmPolicy,
    overrideDmAllowIds?: string[]
  ) => {
    const effectiveDmPolicy = overrideDmPolicy ?? editDmPolicy;
    const effectiveDmAllowIds = overrideDmAllowIds ?? editDmAllowUserIds;
    setSavingAccess(true);
    try {
      await invokePluginAction('official.openclaw', 'update_bot', {
        botId,
        visibility: editVisibility,
        sharedUserIds: editVisibility === 'shared' ? editSharedUserIds : [],
        dmPolicy: effectiveDmPolicy,
        dmAllowUserIds:
          effectiveDmPolicy === 'allowlist' || effectiveDmPolicy === 'managers'
            ? effectiveDmAllowIds
            : [],
      });
      setEditingAccessBotId(null);
      await loadAll();
      onToast(l('已更新机器人共享范围与单聊权限', 'Updated bot sharing & DM permissions'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSavingAccess(false);
    }
  };

  const handleSaveAccess = async (bot: OpenClawBotItem) => {
    if (editVisibility === 'shared') {
      const blocked = findSharedMembersBlockedFromDm(
        editSharedUserIds,
        editDmPolicy,
        editDmAllowUserIds,
        bot.createdBy
      );
      if (blocked.length > 0) {
        setDmShareConfirm({
          mode: 'edit',
          botId: bot.id,
          dmPolicy: editDmPolicy,
          blockedMembers: blocked,
          resolution: 'switch_to_shared',
        });
        return;
      }
    }
    await commitSaveAccess(bot.id);
  };

  const handleConfirmDmShareModal = async () => {
    if (!dmShareConfirm) return;
    const snapshot = dmShareConfirm;
    setDmShareConfirm(null);
    const addedIds = snapshot.blockedMembers.map((u) => u.id);
    if (snapshot.mode === 'create') {
      if (snapshot.resolution === 'switch_to_shared') {
        setDmPolicy('shared');
        await submitCreateBot('shared', []);
      } else if (snapshot.resolution === 'add_to_allowlist') {
        const nextPolicy: BotDmPolicy =
          snapshot.dmPolicy === 'owner_only' ? 'allowlist' : snapshot.dmPolicy;
        const mergedAllow = Array.from(new Set([...dmAllowUserIds, ...addedIds]));
        setDmPolicy(nextPolicy);
        setDmAllowUserIds(mergedAllow);
        await submitCreateBot(nextPolicy, mergedAllow);
      } else {
        await submitCreateBot();
      }
      return;
    }
    if (snapshot.botId) {
      if (snapshot.resolution === 'switch_to_shared') {
        setEditDmPolicy('shared');
        setEditDmAllowUserIds([]);
        await commitSaveAccess(snapshot.botId, 'shared', []);
      } else if (snapshot.resolution === 'add_to_allowlist') {
        const nextPolicy: BotDmPolicy =
          snapshot.dmPolicy === 'owner_only' ? 'allowlist' : snapshot.dmPolicy;
        const mergedAllow = Array.from(new Set([...editDmAllowUserIds, ...addedIds]));
        setEditDmPolicy(nextPolicy);
        setEditDmAllowUserIds(mergedAllow);
        await commitSaveAccess(snapshot.botId, nextPolicy, mergedAllow);
      } else {
        await commitSaveAccess(snapshot.botId);
      }
    }
  };

  const formatVisibilityBadge = (bot: OpenClawBotItem) => {
    if (bot.visibility === 'private') return l('仅自己私有', 'Private');
    if (bot.visibility === 'shared') {
      return l(`共享给 ${bot.sharedCount} 人`, `Shared (${bot.sharedCount})`);
    }
    return l('全员共享', 'Workspace-wide');
  };

  const formatDmPolicyBadge = (bot: OpenClawBotItem) => {
    switch (bot.dmPolicy) {
      case 'disabled':
        return l('禁止单聊 · 仅群 @', 'DM Off · Group @only');
      case 'owner_only':
        return l('单聊：仅创建者', 'DM: Owner only');
      case 'managers':
        return bot.dmAllowCount > 0
          ? l(`单聊：管理员 + 白名单 (${bot.dmAllowCount})`, `DM: Admins + Allowlist (${bot.dmAllowCount})`)
          : l('单聊：创建者与管理员', 'DM: Owner & Admins');
      case 'allowlist':
        return l(`单聊：白名单 (${bot.dmAllowCount})`, `DM: Allowlist (${bot.dmAllowCount})`);
      case 'shared':
      case 'all':
        if (bot.visibility === 'private') {
          return l('单聊：仅自己（共享即开放）', 'DM: Owner (shared = DM)');
        }
        if (bot.visibility === 'shared') {
          return l('单聊：被共享成员均可单聊', 'DM: Shared members');
        }
        return l('单聊：全员可见成员', 'DM: All workspace members');
      default:
        return l('单聊受限', 'DM restricted');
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
                '每位成员都可接入多个属于自己的 OpenClaw，自由控制私有、共享给指定同事或全员，并精细限制谁可以发起 1对1 单聊（拉入群聊后群成员均可 @它 协作）。',
                'Every member can connect multiple OpenClaw bots, keep them private or share with specific teammates / workspace, and restrict who can 1-on-1 DM while allowing group @mentions.'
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
            {canCreate && (
              <button
                type="button"
                onClick={() => setShowCreate((v) => !v)}
                className="keep-white inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                {l('接入 OpenClaw 机器人', 'Connect OpenClaw Bot')}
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
                {revealedToken ? freshToken.token : 'ocl_••••••••••••••••'}
                <button type="button" className="ml-2 underline" onClick={() => setRevealedToken(!revealedToken)}>{revealedToken ? l('隐藏','Hide') : l('显示','Show')}</button>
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
                {l('高级：复制含令牌的配置片段', 'Advanced: copy config with token')}
              </button>
            </div>
            {setupSteps}
            {bots.some(b => b.id === freshToken.botId && resolveBotConnectionState(b) === 'connected') &&
              <p role="status" className="text-emerald-300 text-sm">{l('机器人已在线，可以开始私聊。','Bot online. Start a conversation.')}</p>}
          </div>
        )}

        {/* Create Bot Form */}
        {showCreate && canCreate && (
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

            {/* Sharing Scope & 1-on-1 DM Permission Controls */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-3">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
                <Shield className="w-3.5 h-3.5 text-emerald-400" />
                {l('共享范围与单聊权限控制', 'Sharing Scope & 1-on-1 DM Permissions')}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    {l('谁可以看到/使用此机器人（共享范围）', 'Visibility & Sharing Scope')}
                  </label>
                  <select
                    value={visibility}
                    onChange={(e) => {
                      const nextVis = e.target.value as BotVisibility;
                      setVisibility(nextVis);
                      if (nextVis !== 'private' && dmPolicy === 'owner_only') {
                        setDmPolicy('shared');
                      }
                    }}
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
                  >
                    <option value="private">{l('仅自己私有（我的专属 OpenClaw，默认）', 'Private to me only (Default)')}</option>
                    <option value="shared">{l('共享给指定同事（共享即支持单聊）', 'Share with selected members (shared = DM)')}</option>
                    <option value="workspace">{l('共享给全组织成员', 'Share with entire workspace')}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    {l('谁可以发起 1对1 单聊（群内全员始终可 @它）', '1-on-1 Direct Chat Permission (Group @always allowed)')}
                  </label>
                  <select
                    value={dmPolicy === 'all' ? 'shared' : dmPolicy}
                    onChange={(e) => setDmPolicy(e.target.value as BotDmPolicy)}
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
                  >
                    <option value="shared">{l('被共享成员即可单聊（推荐）', 'Shared members can DM (Recommended)')}</option>
                    <option value="owner_only">{l('仅创建者本人可单聊', 'Owner only')}</option>
                    <option value="managers">{l('仅创建者与管理员可单聊', 'Owner & workspace admins only')}</option>
                    <option value="allowlist">{l('仅指定白名单成员可单聊', 'Allowlisted members only')}</option>
                    <option value="disabled">{l('禁止单聊（仅限群聊 @使用）', 'Disabled (Group @mention only)')}</option>
                  </select>
                </div>
              </div>

              {visibility === 'shared' && members.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] text-slate-400">
                    {l('勾选允许访问/拉群使用该机器人的成员：', 'Select members to share this bot with:')}
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                    {members.map((u) => {
                      const checked = sharedUserIds.includes(u.id);
                      return (
                        <label
                          key={u.id}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] cursor-pointer ${
                            checked
                              ? 'bg-emerald-600/20 border-emerald-500/50 text-emerald-300'
                              : 'bg-slate-950 border-slate-800 text-slate-300'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSharedUserIds((prev) =>
                                checked ? prev.filter((id) => id !== u.id) : [...prev, u.id]
                              )
                            }
                            className="accent-emerald-500"
                          />
                          <span>{u.displayName}</span>
                          <span className="text-[10px] text-slate-500 font-mono">@{u.username}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {(dmPolicy === 'allowlist' || (dmPolicy === 'managers' && visibility !== 'private')) && members.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] text-slate-400">
                    {dmPolicy === 'managers'
                      ? l(
                          '额外单聊白名单成员（创建者与管理员默认可单聊，可额外勾选普通成员）：',
                          'Extra 1-on-1 DM allowlist (owner & admins already allowed):'
                        )
                      : l(
                          '勾选允许 1对1 单聊的白名单成员（创建者本人自动拥有权限）：',
                          'Select members allowed to 1-on-1 DM (owner is always allowed):'
                        )}
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                    {members.map((u) => {
                      const checked = dmAllowUserIds.includes(u.id);
                      return (
                        <label
                          key={u.id}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] cursor-pointer ${
                            checked
                              ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300'
                              : 'bg-slate-950 border-slate-800 text-slate-300'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setDmAllowUserIds((prev) =>
                                checked ? prev.filter((id) => id !== u.id) : [...prev, u.id]
                              )
                            }
                            className="accent-indigo-500"
                          />
                          <span>{u.displayName}</span>
                          <span className="text-[10px] text-slate-500 font-mono">@{u.username}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {visibility === 'shared' &&
                findSharedMembersBlockedFromDm(sharedUserIds, dmPolicy, dmAllowUserIds).length > 0 && (
                  <div className="rounded-lg border border-amber-500/35 bg-amber-950/25 px-3 py-2 text-[11px] text-amber-200 flex items-start gap-2">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                    <span>
                      {l(
                        '提示：当前单聊策略未包含部分已选共享成员，该成员将无法单聊（仅可在群聊中 @它）。点击创建时会弹出确认框，支持一键切换为「被共享即可单聊」策略。',
                        'Note: Under the current DM policy, some selected shared members will not be able to 1-on-1 DM. You can switch to "Shared members can DM" in one click on confirmation.'
                      )}
                    </span>
                  </div>
                )}

              <div className="text-[11px] text-slate-500">
                {l(
                  '说明：被共享成员默认可直接 1对1 单聊；机器人拉入任意群聊后，群内所有成员均可 @它 对话（不受共享范围限制）。',
                  'Note: Shared members can 1-on-1 DM by default. Once invited to any group chat, all group members can @mention the bot regardless of sharing scope.'
                )}
              </div>
            </div>

            {/* Optional Direct Gateway Push settings */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-3">
              <div className="text-[11px] font-semibold text-slate-300">
                {l(
                  '可选：直连 OpenClaw Gateway 地址（留空则默认使用 OpenClaw Channel WebSocket 长连接模式）',
                  'Optional: Direct OpenClaw Gateway URL (leave empty to use WebSocket Channel Stream)'
                )}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
                <div className="md:col-span-2">
                  <label className="block text-[10px] text-slate-400 mb-1">
                    {l('Gateway 地址', 'Gateway URL')}
                  </label>
                  <input
                    value={gatewayUrl}
                    onChange={(e) => setGatewayUrl(e.target.value)}
                    placeholder="http://127.0.0.1:18789"
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">
                    {l('Gateway Token', 'Gateway Token')}
                  </label>
                  <input
                    type="password"
                    value={gatewayToken}
                    onChange={(e) => setGatewayToken(e.target.value)}
                    placeholder={l('AES-256 加密存储', 'AES-256 encrypted')}
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
                  />
                </div>
                <div className="grid grid-cols-2 gap-1.5 min-w-0">
                  <div className="min-w-0">
                    <label className="block text-[10px] text-slate-400 mb-1">
                      {l('Agent ID', 'Agent ID')}
                    </label>
                    <input
                      value={gatewayAgentId}
                      onChange={(e) => setGatewayAgentId(e.target.value)}
                      placeholder="main"
                      title="OpenClaw Agent ID"
                      className="w-full min-w-0 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs font-mono text-white"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="block text-[10px] text-slate-400 mb-1">
                      {l('协议模式', 'Protocol')}
                    </label>
                    <select
                      value={gatewayProtocol}
                      onChange={(e) =>
                        setGatewayProtocol(e.target.value as 'auto' | 'openai-chat' | 'hooks-agent')
                      }
                      aria-label={l('OpenClaw 协议模式', 'OpenClaw Protocol Mode')}
                      className="w-full min-w-0 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs text-white"
                    >
                      <option value="auto">{l('自动 (Auto)', 'Auto')}</option>
                      <option value="openai-chat">/v1/chat</option>
                      <option value="hooks-agent">/hooks/agent</option>
                    </select>
                  </div>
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
            {canCreate && (
              <button
                type="button"
                onClick={() => setShowCreate(true)}
                className="keep-white inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                {l('接入我的第一个 OpenClaw', 'Connect My First OpenClaw Bot')}
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {bots.map((bot) => {
              const joinedSet = new Set(bot.joinedGroups.map((g) => g.id));
              const availableGroups = groups.filter((g) => !joinedSet.has(g.id));
              const snippetOpen = expandedSnippetBotId === bot.id;
              const connState = resolveBotConnectionState(bot);

              return (
                <div
                  key={bot.id}
                  className={`rounded-2xl border bg-slate-900/75 p-4 flex flex-col justify-between gap-4 ${
                    connState === 'token_invalid'
                      ? 'border-rose-500/45'
                      : 'border-slate-800'
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="keep-white w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500 to-cyan-500 flex items-center justify-center text-white shadow shrink-0">
                          <Bot className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <h3 className="text-sm font-bold text-white truncate">{bot.name}</h3>
                            <span className="text-[10px] font-mono text-indigo-300 bg-indigo-500/15 px-1.5 py-0.5 rounded">
                              @{bot.handle}
                            </span>
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded ${
                                bot.isOwner
                                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/25'
                                  : 'bg-slate-800 text-slate-300 border border-slate-700'
                              }`}
                            >
                              {bot.isOwner
                                ? l('我的接入', 'My Bot')
                                : l(`由 ${bot.ownerName} 共享`, `Shared by ${bot.ownerName}`)}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                            {bot.canEdit ? `${bot.id} · Token: ${bot.tokenPreview} · ` : ''}
                            {bot.messageCount} {l('条回复', 'replies')}
                          </div>
                          <div className="flex items-center gap-1.5 flex-wrap mt-1.5">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-800/90 border border-slate-700/80 text-[10px] text-slate-300">
                              <Users className="w-2.5 h-2.5 text-sky-400" />
                              {formatVisibilityBadge(bot)}
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] ${
                                bot.dmPolicy === 'disabled' || bot.dmPolicy === 'owner_only'
                                  ? 'bg-amber-500/10 border-amber-500/25 text-amber-300'
                                  : 'bg-slate-800/90 border-slate-700/80 text-slate-300'
                              }`}
                            >
                              <Lock className="w-2.5 h-2.5" />
                              {formatDmPolicyBadge(bot)}
                            </span>
                          </div>
                        </div>
                      </div>

                      <span
                        data-connection-state={connState}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0 ${
                          connState === 'disabled'
                            ? 'bg-slate-800 text-slate-400 border border-slate-700'
                            : connState === 'connected'
                              ? bot.connectionMode === 'gateway-direct'
                                ? 'bg-sky-500/20 text-sky-300 border border-sky-500/30'
                                : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                              : connState === 'token_invalid'
                                ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                                : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                        }`}
                      >
                        {connState === 'token_invalid' ? (
                          <AlertTriangle className="w-2.5 h-2.5" />
                        ) : (
                          <Radio className="w-2.5 h-2.5" />
                        )}
                        {connState === 'disabled'
                          ? l('已停用', 'Disabled')
                          : connState === 'connected'
                            ? bot.connectionMode === 'gateway-direct'
                              ? l('已连接 · Gateway', 'Connected · Gateway')
                              : l(`已连接 (${bot.streamConnections})`, `Connected (${bot.streamConnections})`)
                            : connState === 'token_invalid'
                              ? l('Token 失效', 'Token Invalid')
                              : l('待连接', 'Pending')}
                      </span>
                    </div>

                    {connState === 'token_invalid' && (
                      <div className="rounded-xl border border-rose-500/35 bg-rose-950/30 p-3 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2 min-w-0">
                            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                            <div className="space-y-0.5 min-w-0">
                              <div className="text-xs font-semibold text-rose-200">
                                {l('Token 失效，请重置或更新本地配置', 'Token Invalid — Reset or Update Config')}
                              </div>
                              <p className="text-[11px] text-rose-200/80 leading-relaxed break-words">
                                {bot.lastAuthError?.message ||
                                  l(
                                    '服务端拒绝了本地 OpenClaw 的连接凭证（HTTP 401 invalid_token），客户端已停止高频重试并切换为慢速退避。',
                                    'Server rejected the OpenClaw client token (HTTP 401 invalid_token). Rotate the token or update local openclaw.json.'
                                  )}
                              </p>
                              {bot.lastAuthError?.at && (
                                <div className="text-[10px] font-mono text-rose-300/70">
                                  {l('最近鉴权失败：', 'Last auth rejection: ')}{' '}
                                  {new Date(bot.lastAuthError.at).toLocaleString()}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                        {bot.canEdit && (
                          <div className="flex flex-wrap items-center gap-2 pl-6">
                            <button
                              type="button"
                              onClick={() => void handleRotateToken(bot)}
                              className="keep-white inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-[11px] font-medium text-white cursor-pointer"
                            >
                              <KeyRound className="w-3 h-3" />
                              {l('立即重置 Token', 'Reset Token Now')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setExpandedSnippetBotId(bot.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 cursor-pointer"
                            >
                              <Code2 className="w-3 h-3" />
                              {l('查看接入配置', 'View Setup Config')}
                            </button>
                          </div>
                        )}
                      </div>
                    )}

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
                          disabled={!bot.canEdit}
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

                    {bot.canEdit && editingAccessBotId === bot.id && (
                      <div className="rounded-xl bg-slate-950 border border-indigo-500/35 p-3.5 space-y-3 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-indigo-300 flex items-center gap-1.5">
                            <Shield className="w-3.5 h-3.5" />
                            {l('配置共享范围与单聊权限', 'Configure Sharing & DM Access')}
                          </span>
                          <button
                            type="button"
                            onClick={() => setEditingAccessBotId(null)}
                            className="text-slate-400 hover:text-white cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-[10px] text-slate-400 mb-1">
                              {l('共享范围', 'Visibility')}
                            </label>
                            <select
                              value={editVisibility}
                              onChange={(e) => {
                                const nextVis = e.target.value as BotVisibility;
                                setEditVisibility(nextVis);
                                if (nextVis !== 'private' && editDmPolicy === 'owner_only') {
                                  setEditDmPolicy('shared');
                                }
                              }}
                              className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-[11px] text-white"
                            >
                              <option value="private">{l('仅自己私有', 'Private to owner')}</option>
                              <option value="shared">{l('共享给指定成员（共享即单聊）', 'Selected members (shared = DM)')}</option>
                              <option value="workspace">{l('共享给全组织', 'Entire workspace')}</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] text-slate-400 mb-1">
                              {l('1对1 单聊权限', '1-on-1 DM Policy')}
                            </label>
                            <select
                              value={editDmPolicy === 'all' ? 'shared' : editDmPolicy}
                              onChange={(e) => setEditDmPolicy(e.target.value as BotDmPolicy)}
                              className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-[11px] text-white"
                            >
                              <option value="shared">{l('被共享成员均可单聊（推荐）', 'Shared members can DM (Recommended)')}</option>
                              <option value="owner_only">{l('仅创建者本人', 'Owner only')}</option>
                              <option value="managers">{l('仅创建者与管理员', 'Owner & Admins only')}</option>
                              <option value="allowlist">{l('指定白名单成员', 'Allowlist members')}</option>
                              <option value="disabled">{l('禁止单聊（仅群 @）', 'Disabled (Group @only)')}</option>
                            </select>
                          </div>
                        </div>
                        {editVisibility === 'shared' && members.length > 0 && (
                          <div className="space-y-1">
                            <div className="text-[10px] text-slate-400">
                              {l('共享成员列表：', 'Shared with:')}
                            </div>
                            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                              {members
                                .filter((u) => u.id !== bot.createdBy)
                                .map((u) => {
                                  const checked = editSharedUserIds.includes(u.id);
                                  return (
                                    <label
                                      key={u.id}
                                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                                        checked
                                          ? 'bg-emerald-600/20 border-emerald-500/50 text-emerald-300'
                                          : 'bg-slate-900 border-slate-800 text-slate-300'
                                      }`}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() =>
                                          setEditSharedUserIds((prev) =>
                                            checked ? prev.filter((id) => id !== u.id) : [...prev, u.id]
                                          )
                                        }
                                        className="accent-emerald-500"
                                      />
                                      <span>{u.displayName}</span>
                                    </label>
                                  );
                                })}
                            </div>
                          </div>
                        )}
                        {(editDmPolicy === 'allowlist' ||
                          (editDmPolicy === 'managers' && (editVisibility !== 'private' || editDmAllowUserIds.length > 0))) &&
                          members.length > 0 && (
                          <div className="space-y-1">
                            <div className="text-[10px] text-slate-400">
                              {editDmPolicy === 'managers'
                                ? l(
                                    '额外单聊白名单成员（创建者与管理员默认可单聊）：',
                                    'Extra DM allowlist (owner & admins always allowed):'
                                  )
                                : l(
                                    '单聊白名单成员（创建者自动包含）：',
                                    'DM allowlist (owner always included):'
                                  )}
                            </div>
                            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                              {members
                                .filter((u) => u.id !== bot.createdBy)
                                .map((u) => {
                                  const checked = editDmAllowUserIds.includes(u.id);
                                  return (
                                    <label
                                      key={u.id}
                                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] cursor-pointer ${
                                        checked
                                          ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300'
                                          : 'bg-slate-900 border-slate-800 text-slate-300'
                                      }`}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={() =>
                                          setEditDmAllowUserIds((prev) =>
                                            checked ? prev.filter((id) => id !== u.id) : [...prev, u.id]
                                          )
                                        }
                                        className="accent-indigo-500"
                                      />
                                      <span>{u.displayName}</span>
                                    </label>
                                  );
                                })}
                            </div>
                          </div>
                        )}
                        {editVisibility === 'shared' &&
                          findSharedMembersBlockedFromDm(
                            editSharedUserIds,
                            editDmPolicy,
                            editDmAllowUserIds,
                            bot.createdBy
                          ).length > 0 && (
                            <div className="rounded-lg border border-amber-500/35 bg-amber-950/25 px-2.5 py-2 text-[11px] text-amber-200 flex items-start gap-2">
                              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                              <span>
                                {l(
                                  '共享成员含非管理员，在当前单聊策略下将无法发起单聊；点击「保存权限」时可一键勾选加入单聊白名单。',
                                  'Some shared members are non-admins and cannot 1-on-1 DM under this policy; you can add them to the DM allowlist on save.'
                                )}
                              </span>
                            </div>
                          )}
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingAccessBotId(null)}
                            className="px-2.5 py-1 rounded-lg bg-slate-800 text-[11px] text-slate-300 cursor-pointer"
                          >
                            {l('取消', 'Cancel')}
                          </button>
                          <button
                            type="button"
                            disabled={savingAccess}
                            onClick={() => void handleSaveAccess(bot)}
                            className="keep-white px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-[11px] font-medium text-white cursor-pointer disabled:opacity-50"
                          >
                            {savingAccess ? l('保存中…', 'Saving...') : l('保存权限', 'Save Access')}
                          </button>
                        </div>
                      </div>
                    )}

                    {bot.canEdit && snippetOpen && (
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
                          <div>Preflight: GET {serverOrigin}/api/openclaw/v1/preflight</div>
                          <div>Stream WS: {serverOrigin.replace(/^http/, 'ws')}/ws/openclaw?token=ocl_...</div>
                          <div>Send API : POST {serverOrigin}/api/openclaw/v1/messages</div>
                          {setupSteps}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Card Footer Actions */}
                  <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-800">
                    {bot.canDirectChat ? (
                      <button
                        type="button"
                        onClick={() => void handleOpenDm(bot.id)}
                        className="keep-white inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white cursor-pointer"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        {l('立即单聊对话', 'Chat 1-on-1')}
                      </button>
                    ) : (
                      <span
                        title={bot.dmDeniedReason ?? undefined}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-800/80 border border-slate-700/80 text-[11px] text-slate-400"
                      >
                        <Lock className="w-3 h-3 text-amber-400" />
                        {l('仅限群聊 @使用', 'Group @mention only')}
                      </span>
                    )}

                    {bot.canEdit && (
                      <>
                        <button
                          type="button"
                          onClick={() => openAccessEditor(bot)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs cursor-pointer ${
                            editingAccessBotId === bot.id
                              ? 'bg-indigo-600/25 border border-indigo-500/40 text-indigo-300'
                              : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                          }`}
                        >
                          <Shield className="w-3.5 h-3.5" />
                          {l('共享与权限', 'Access')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setExpandedSnippetBotId(snippetOpen ? null : bot.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer"
                        >
                          <Code2 className="w-3.5 h-3.5" />
                          {l('接入指南', 'Connect')}
                        </button>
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

        {/* Owner/Admin collapsed bridge diagnostics (status & latency only, never chat content) */}
        {events.length > 0 && (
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
        {/* Sharing vs DM Policy Confirmation Modal */}
        {dmShareConfirm && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-4">
            <div className="w-full max-w-md rounded-2xl border border-amber-500/40 bg-slate-900 p-5 shadow-2xl space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0">
                    <AlertTriangle className="w-4 h-4 text-amber-400" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-white">
                      {l('共享成员单聊权限提示', 'Shared Member 1-on-1 DM Access')}
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      {dmShareConfirm.dmPolicy === 'managers'
                        ? l('当前单聊策略为「仅创建者与管理员」', 'Current DM policy: Owner & Admins only')
                        : l('当前单聊策略为「仅创建者本人」', 'Current DM policy: Owner only')}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setDmShareConfirm(null)}
                  className="text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="rounded-xl bg-slate-950/80 border border-slate-800 p-3 space-y-2 text-xs text-slate-300">
                <p className="leading-relaxed">
                  {l(
                    `以下共享成员（${dmShareConfirm.blockedMembers
                      .map((m) => m.displayName)
                      .join('、')}）在当前单聊策略下将无法单聊，是否一键切换为「被共享即可单聊」策略？`,
                    `The following shared member(s) (${dmShareConfirm.blockedMembers
                      .map((m) => m.displayName)
                      .join(', ')}) will not be able to 1-on-1 DM under the current policy. Switch to "Shared members can DM"?`
                  )}
                </p>
                <p className="text-[11px] text-slate-400">
                  {l(
                    '提示：拉入群聊后，群内所有成员均可正常 @该机器人，不受单聊策略限制。',
                    'Note: Once invited into a group chat, all group members can @mention the bot regardless of DM policy.'
                  )}
                </p>
              </div>

              <div className="space-y-2">
                <label
                  className={`flex items-start gap-2.5 rounded-xl border p-3 cursor-pointer ${
                    dmShareConfirm.resolution === 'switch_to_shared'
                      ? 'border-emerald-500/50 bg-emerald-950/25'
                      : 'border-slate-800 bg-slate-950/60'
                  }`}
                >
                  <input
                    type="radio"
                    name="dmShareResolution"
                    checked={dmShareConfirm.resolution === 'switch_to_shared'}
                    onChange={() =>
                      setDmShareConfirm((prev) =>
                        prev ? { ...prev, resolution: 'switch_to_shared' } : null
                      )
                    }
                    className="mt-0.5 accent-emerald-500"
                  />
                  <div className="space-y-0.5">
                    <div className="text-xs font-semibold text-emerald-200">
                      {l('一键切换为「被共享即可单聊」策略（推荐）', 'Switch to "Shared members can DM" (Recommended)')}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {l(
                        '所有被共享成员均可直接发起 1对1 单聊，后续新增共享成员也无需重复配置白名单。',
                        'Every shared member can 1-on-1 DM immediately without extra allowlist configuration.'
                      )}
                    </div>
                  </div>
                </label>

                <label
                  className={`flex items-start gap-2.5 rounded-xl border p-3 cursor-pointer ${
                    dmShareConfirm.resolution === 'add_to_allowlist'
                      ? 'border-indigo-500/50 bg-indigo-950/25'
                      : 'border-slate-800 bg-slate-950/60'
                  }`}
                >
                  <input
                    type="radio"
                    name="dmShareResolution"
                    checked={dmShareConfirm.resolution === 'add_to_allowlist'}
                    onChange={() =>
                      setDmShareConfirm((prev) =>
                        prev ? { ...prev, resolution: 'add_to_allowlist' } : null
                      )
                    }
                    className="mt-0.5 accent-indigo-500"
                  />
                  <div className="space-y-0.5">
                    <div className="text-xs font-semibold text-indigo-200">
                      {l(
                        `保留当前策略，仅将以上 ${dmShareConfirm.blockedMembers.length} 位成员加入单聊白名单`,
                        `Keep policy & add these ${dmShareConfirm.blockedMembers.length} member(s) to DM allowlist`
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {dmShareConfirm.dmPolicy === 'managers'
                        ? l(
                            '保留「创建者与管理员」策略，同时额外放行本次勾选的共享成员。',
                            'Keeps Owner & Admins policy while granting DM access to selected shared members.'
                          )
                        : l(
                            '切换为「白名单」策略，仅允许创建者与本次所选成员单聊。',
                            'Switches to Allowlist policy for owner and selected members only.'
                          )}
                    </div>
                  </div>
                </label>

                <label
                  className={`flex items-start gap-2.5 rounded-xl border p-2.5 cursor-pointer ${
                    dmShareConfirm.resolution === 'keep_policy'
                      ? 'border-amber-500/45 bg-amber-950/20'
                      : 'border-slate-800 bg-slate-950/60'
                  }`}
                >
                  <input
                    type="radio"
                    name="dmShareResolution"
                    checked={dmShareConfirm.resolution === 'keep_policy'}
                    onChange={() =>
                      setDmShareConfirm((prev) =>
                        prev ? { ...prev, resolution: 'keep_policy' } : null
                      )
                    }
                    className="mt-0.5 accent-amber-500"
                  />
                  <div className="text-[11px] text-slate-300">
                    {l('保持原策略不改（对方将无法单聊，仅可在群聊中 @它）', 'Keep current policy (cannot 1-on-1 DM, group @mention only)')}
                  </div>
                </label>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setDmShareConfirm(null)}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
                >
                  {l('返回修改', 'Back')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmDmShareModal()}
                  className="keep-white px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
                >
                  {dmShareConfirm.resolution === 'switch_to_shared'
                    ? l('一键切换策略并保存', 'Switch Policy & Save')
                    : dmShareConfirm.resolution === 'add_to_allowlist'
                      ? l('保存并加入单聊白名单', 'Save & Add to Allowlist')
                      : l('仅保存共享设置', 'Save Sharing Only')}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
