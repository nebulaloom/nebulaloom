import { useEffect, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Bot,
  Calendar,
  CheckSquare,
  FileSpreadsheet,
  FileText,
  FileType2,
  Mail,
  MessageSquare,
  Mic,
  Palette,
  Puzzle,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
  Stamp,
  Table2,
  Users,
  Video,
  Webhook,
} from 'lucide-react';
import { invokePluginAction, type BootstrapData, type NavItem } from '../api';
import { useI18n } from '../i18n';
import { usePreferredRtcPlugin } from '../lib/rtc-preference';

interface TaskLite {
  id: string;
  title: string;
  priority: string;
  status: string;
  assigneeName?: string | null;
}

interface ApprovalLite {
  id: string;
  title: string;
  status: string;
  applicantName: string;
  amount: number;
}

interface DocLite {
  id: string;
  title: string;
  docType?: 'richtext' | 'sheet' | 'pdf';
  version: number;
  updatedByName: string;
  updatedAt: string;
}

interface MeetingLite {
  id: string;
  roomId?: string;
  roomName: string;
  status: string;
  hostName: string;
  activeCount?: number;
}

interface ChannelLite {
  id: string;
  name: string;
  type: 'direct' | 'group';
  unreadCount?: number;
  lastMessage?: {
    senderName: string;
    preview: string;
    createdAt: string;
  };
}

function appTileVisual(icon: string, route: string): {
  Icon: typeof Puzzle;
  gradient: string;
  ring: string;
} {
  if (icon === 'message-square' || route === '/im') {
    return { Icon: MessageSquare, gradient: 'from-indigo-500 to-blue-600', ring: 'hover:border-indigo-500/50' };
  }
  if (icon === 'book-open' || route === '/docs') {
    return { Icon: BookOpen, gradient: 'from-sky-500 to-cyan-600', ring: 'hover:border-sky-500/50' };
  }
  if (icon === 'video' || route === '/tytalk') {
    return { Icon: Video, gradient: 'from-emerald-500 to-teal-600', ring: 'hover:border-emerald-500/50' };
  }
  if (icon === 'check-square' || route.includes('tasks')) {
    return { Icon: CheckSquare, gradient: 'from-amber-500 to-orange-600', ring: 'hover:border-amber-500/50' };
  }
  if (icon === 'stamp' || route === '/oa') {
    return { Icon: Stamp, gradient: 'from-rose-500 to-pink-600', ring: 'hover:border-rose-500/50' };
  }
  if (icon === 'users' || route === '/org') {
    return { Icon: Users, gradient: 'from-violet-500 to-purple-600', ring: 'hover:border-violet-500/50' };
  }
  if (icon === 'webhook' || route === '/integrations') {
    return { Icon: Webhook, gradient: 'from-cyan-500 to-indigo-600', ring: 'hover:border-cyan-500/50' };
  }
  if (icon === 'bot' || route === '/openclaw') {
    return { Icon: Bot, gradient: 'from-indigo-500 to-cyan-500', ring: 'hover:border-cyan-500/50' };
  }
  if (icon === 'workflow' || route === '/automation') {
    return { Icon: Sparkles, gradient: 'from-amber-500 to-indigo-600', ring: 'hover:border-amber-500/50' };
  }
  if (icon === 'table-2' || route === '/base') {
    return { Icon: Table2, gradient: 'from-cyan-500 to-blue-600', ring: 'hover:border-cyan-500/50' };
  }
  if (icon === 'calendar' || route === '/calendar') {
    return { Icon: Calendar, gradient: 'from-sky-500 to-indigo-600', ring: 'hover:border-sky-500/50' };
  }
  if (icon === 'mic' || route === '/minutes') {
    return { Icon: Mic, gradient: 'from-rose-500 to-orange-500', ring: 'hover:border-rose-500/50' };
  }
  if (icon === 'mail' || route === '/mail') {
    return { Icon: Mail, gradient: 'from-violet-500 to-indigo-600', ring: 'hover:border-violet-500/50' };
  }
  if (icon === 'phone' || route === '/rtc-p2p') {
    return { Icon: Video, gradient: 'from-emerald-500 to-cyan-600', ring: 'hover:border-emerald-500/50' };
  }
  if (icon === 'sparkles') {
    return { Icon: Sparkles, gradient: 'from-fuchsia-500 to-violet-600', ring: 'hover:border-fuchsia-500/50' };
  }
  return { Icon: Puzzle, gradient: 'from-slate-600 to-slate-700', ring: 'hover:border-indigo-500/50' };
}

export function HomeDashboardView({
  bootstrap,
  realtimeTick,
  imUnreadTotal = 0,
  onNavigate,
  onOpenSearch,
}: {
  bootstrap: BootstrapData;
  realtimeTick: number;
  imUnreadTotal?: number;
  onNavigate: (route: string) => void;
  onOpenSearch: () => void;
}) {
  const { locale, l, localizeNavLabel, localizeText } = useI18n();
  const { activeRtcPlugin } = usePreferredRtcPlugin(bootstrap);
  const [tasks, setTasks] = useState<TaskLite[]>([]);
  const [approvals, setApprovals] = useState<ApprovalLite[]>([]);
  const [docs, setDocs] = useState<DocLite[]>([]);
  const [meetings, setMeetings] = useState<MeetingLite[]>([]);
  const [channels, setChannels] = useState<ChannelLite[]>([]);
  const [inboxTab, setInboxTab] = useState<'unread' | 'tasks' | 'approvals'>('unread');
  const [loading, setLoading] = useState(false);

  const isEnabled = (id: string) =>
    bootstrap.plugins.some((p) => p.manifest.id === id && p.status === 'enabled');

  const loadDashboard = async () => {
    setLoading(true);
    try {
      const [cRes, tRes, aRes, dRes, mRes, p2pRes] = await Promise.all([
        isEnabled('official.im')
          ? invokePluginAction<{ channels: ChannelLite[] }>('official.im', 'list_channels').catch(() => null)
          : Promise.resolve(null),
        isEnabled('official.tasks')
          ? invokePluginAction<{ tasks: TaskLite[] }>('official.tasks', 'list_tasks').catch(() => null)
          : Promise.resolve(null),
        isEnabled('official.oa-approval')
          ? invokePluginAction<{ approvals: ApprovalLite[] }>('official.oa-approval', 'list_approvals').catch(() => null)
          : Promise.resolve(null),
        isEnabled('official.docs')
          ? invokePluginAction<{ docs: DocLite[] }>('official.docs', 'list_docs').catch(() => null)
          : Promise.resolve(null),
        isEnabled('official.rtc-tytalk')
          ? invokePluginAction<{ meetings: MeetingLite[] }>('official.rtc-tytalk', 'list_meetings').catch(() => null)
          : Promise.resolve(null),
        isEnabled('official.rtc-p2p')
          ? invokePluginAction<{ meetings: MeetingLite[] }>('official.rtc-p2p', 'list_meetings').catch(() => null)
          : Promise.resolve(null),
      ]);
      if (cRes?.result.channels) setChannels(cRes.result.channels);
      if (tRes?.result.tasks) setTasks(tRes.result.tasks);
      if (aRes?.result.approvals) setApprovals(aRes.result.approvals);
      if (dRes?.result.docs) setDocs(dRes.result.docs);
      const combinedMeetings = [
        ...(p2pRes?.result.meetings ?? []),
        ...(mRes?.result.meetings ?? []),
      ];
      if (mRes || p2pRes) setMeetings(combinedMeetings);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDashboard();
  }, [realtimeTick]);

  const hour = new Date().getHours();
  const greeting =
    hour < 12
      ? l('早安', 'Good morning')
      : hour < 18
        ? l('下午好', 'Good afternoon')
        : l('晚上好', 'Good evening');

  const dateLabel = new Date().toLocaleDateString(locale === 'en' ? 'en-US' : 'zh-CN', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });

  const openTasks = tasks.filter((t) => t.status !== 'done');
  const pendingApprovals = approvals.filter((a) => a.status === 'pending');
  const activeMeetings = meetings.filter((m) => m.status === 'active');
  const unreadChannels = channels.filter((c) => (c.unreadCount ?? 0) > 0);
  const effectiveUnread =
    imUnreadTotal || channels.reduce((sum, c) => sum + (c.unreadCount ?? 0), 0);

  // Dynamically compose Modular App Launcher tiles from all enabled plugin nav items + platform core apps
  const pluginAppTiles: Array<{
    id: string;
    label: string;
    route: string;
    icon: string;
    badge?: number;
    category: 'plugin' | 'platform';
  }> = [
    ...bootstrap.navItems.map((item: NavItem) => ({
      id: item.id,
      label: localizeNavLabel(item.id, item.label),
      route: item.route,
      icon: item.icon,
      badge:
        item.route === '/im'
          ? effectiveUnread
          : item.route === '/oa'
            ? pendingApprovals.length
            : item.route === '/tytalk' || item.route === '/rtc-p2p'
              ? activeMeetings.length
              : item.route === '/custom/official.tasks'
                ? openTasks.length
                : 0,
      category: 'plugin' as const,
    })),
  ];

  return (
    <div className="h-full overflow-y-auto">
      <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-6">
        {/* Compact Executive Hero Header */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/75 p-5 sm:p-6 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-sm">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <span>{dateLabel}</span>
              <span className="text-slate-600">·</span>
              <span className="inline-flex items-center gap-1 text-emerald-400">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                {bootstrap.plugins.filter((p) => p.status === 'enabled').length}{' '}
                {l('个模块在线', 'modules active')}
              </span>
            </div>
            <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
              {greeting}，{bootstrap.principal?.displayName}
            </h1>
            <p className="text-xs text-slate-400">
              {effectiveUnread > 0 || pendingApprovals.length > 0 || openTasks.length > 0
                ? l(
                    `当前有 ${effectiveUnread} 条未读消息、${pendingApprovals.length} 条待处理审批与 ${openTasks.length} 项进行中任务。`,
                    `You have ${effectiveUnread} unread message(s), ${pendingApprovals.length} pending approval(s), and ${openTasks.length} open task(s).`
                  )
                : l(
                    '所有消息与待办均已处理完毕，随时可从下方工作台启动任意业务插件。',
                    'All caught up — launch any enabled workspace plugin below.'
                  )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {isEnabled('official.im') && (
              <button
                type="button"
                onClick={() => onNavigate('/im')}
                className="keep-white inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white shadow-sm cursor-pointer"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                {l('团队消息', 'Chat')}
              </button>
            )}
            {(isEnabled('official.rtc-p2p') || isEnabled('official.rtc-tytalk')) && (
              <button
                type="button"
                onClick={() =>
                  onNavigate(activeRtcPlugin === 'official.rtc-p2p' ? '/rtc-p2p' : '/tytalk')
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600/15 hover:bg-emerald-600/25 border border-emerald-500/35 text-xs font-semibold text-emerald-400 cursor-pointer"
              >
                <Video className="w-3.5 h-3.5" />
                {activeRtcPlugin === 'official.rtc-p2p'
                  ? l('免费音视频', 'Free Call')
                  : l('发起会议', 'Meet')}
              </button>
            )}
            <button
              type="button"
              onClick={onOpenSearch}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-950/80 border border-slate-800 hover:border-slate-700 text-xs text-slate-300 cursor-pointer"
            >
              <Search className="w-3.5 h-3.5 text-indigo-400" />
              <span className="hidden sm:inline">{l('搜索', 'Search')}</span>
              <kbd className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 font-mono">⌘K</kbd>
            </button>
            <button
              type="button"
              onClick={() => void loadDashboard()}
              disabled={loading}
              title={l('刷新工作台', 'Refresh Workbench')}
              className="p-2 rounded-xl bg-slate-800/80 hover:bg-slate-700 text-slate-300 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </section>

        {/* 4 Live Operational KPI Strip */}
        <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <button
            type="button"
            onClick={() => onNavigate('/im')}
            className="text-left rounded-2xl border border-slate-800 bg-slate-900/70 hover:border-indigo-500/50 p-4 transition cursor-pointer relative overflow-hidden"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400">{l('未读消息', 'Unread Messages')}</span>
              <MessageSquare className="w-4 h-4 text-indigo-400" />
            </div>
            <div className="text-2xl font-bold text-white mt-2">{effectiveUnread}</div>
            <div className="text-[11px] text-slate-500 mt-1">
              {l(`${unreadChannels.length} 个会话待查看`, `${unreadChannels.length} active threads`)}
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('/oa')}
            className="text-left rounded-2xl border border-slate-800 bg-slate-900/70 hover:border-amber-500/50 p-4 transition cursor-pointer"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400">{l('待处理审批', 'Pending Approvals')}</span>
              <Stamp className="w-4 h-4 text-amber-400" />
            </div>
            <div className="text-2xl font-bold text-amber-400 mt-2">{pendingApprovals.length}</div>
            <div className="text-[11px] text-slate-500 mt-1">
              {l(`共 ${approvals.length} 条审批单`, `${approvals.length} total requests`)}
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('/custom/official.tasks')}
            className="text-left rounded-2xl border border-slate-800 bg-slate-900/70 hover:border-sky-500/50 p-4 transition cursor-pointer"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400">{l('进行中待办', 'Open Tasks')}</span>
              <CheckSquare className="w-4 h-4 text-sky-400" />
            </div>
            <div className="text-2xl font-bold text-sky-400 mt-2">{openTasks.length}</div>
            <div className="text-[11px] text-slate-500 mt-1">
              {l(`共 ${tasks.length} 条任务`, `${tasks.length} total tasks`)}
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigate(activeMeetings.length > 0 ? '/tytalk' : '/docs')}
            className="text-left rounded-2xl border border-slate-800 bg-slate-900/70 hover:border-emerald-500/50 p-4 transition cursor-pointer"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-400">
                {activeMeetings.length > 0
                  ? l('进行中会议', 'Live Meetings')
                  : l('知识库文档', 'Knowledge Docs')}
              </span>
              {activeMeetings.length > 0 ? (
                <Video className="w-4 h-4 text-emerald-400" />
              ) : (
                <BookOpen className="w-4 h-4 text-emerald-400" />
              )}
            </div>
            <div className="text-2xl font-bold text-emerald-400 mt-2">
              {activeMeetings.length > 0 ? activeMeetings.length : docs.length}
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              {activeMeetings.length > 0
                ? l('点击立即查看并加入', 'Tap to join live call')
                : l('文档 / 表格 / PDF 协同', 'Docs, Sheets & PDFs')}
            </div>
          </button>
        </section>

        {/* Dynamic Modular Plugin App Grid */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              {l('组织应用工作台（随安装插件自动扩展）', 'Modular App Launcher')}
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('/plugins')}
              className="text-xs text-indigo-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              {l('管理与安装更多插件', 'Manage Plugins')} <ArrowRight className="w-3 h-3" />
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
            {pluginAppTiles.map((tile) => {
              const { Icon, gradient, ring } = appTileVisual(tile.icon, tile.route);
              return (
                <button
                  key={tile.id}
                  type="button"
                  onClick={() => onNavigate(tile.route)}
                  className={`group relative rounded-2xl border border-slate-800 bg-slate-900/65 ${ring} p-3.5 flex flex-col items-center justify-center gap-2.5 text-center transition hover:-translate-y-0.5 cursor-pointer`}
                >
                  {tile.badge && tile.badge > 0 ? (
                    <span className="keep-white absolute top-2 right-2 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-[10px] font-bold text-white flex items-center justify-center shadow-sm">
                      {tile.badge > 99 ? '99+' : tile.badge}
                    </span>
                  ) : null}
                  <div
                    className={`keep-white w-11 h-11 rounded-2xl bg-gradient-to-br ${gradient} flex items-center justify-center text-white shadow-md group-hover:scale-105 transition`}
                  >
                    <Icon className="w-5 h-5" />
                  </div>
                  <span className="text-xs font-medium text-slate-200 truncate max-w-full">
                    {tile.label}
                  </span>
                </button>
              );
            })}

            {/* Built-in Platform Core Tiles */}
            <button
              type="button"
              onClick={() => onNavigate('/harness')}
              className="group relative rounded-2xl border border-slate-800 bg-slate-900/65 hover:border-violet-500/50 p-3.5 flex flex-col items-center justify-center gap-2.5 text-center transition hover:-translate-y-0.5 cursor-pointer"
            >
              {bootstrap.pendingApprovals.length > 0 && (
                <span className="keep-white absolute top-2 right-2 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-500 text-[10px] font-bold text-slate-950 flex items-center justify-center">
                  {bootstrap.pendingApprovals.length}
                </span>
              )}
              <div className="keep-white w-11 h-11 rounded-2xl bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center text-white shadow-md group-hover:scale-105 transition">
                <Bot className="w-5 h-5" />
              </div>
              <span className="text-xs font-medium text-slate-200 truncate max-w-full">
                AI Studio
              </span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('/plugins')}
              className="group rounded-2xl border border-slate-800 bg-slate-900/65 hover:border-indigo-500/50 p-3.5 flex flex-col items-center justify-center gap-2.5 text-center transition hover:-translate-y-0.5 cursor-pointer"
            >
              <div className="keep-white w-11 h-11 rounded-2xl bg-gradient-to-br from-slate-600 to-slate-800 flex items-center justify-center text-white shadow-md group-hover:scale-105 transition">
                <Shield className="w-5 h-5" />
              </div>
              <span className="text-xs font-medium text-slate-200 truncate max-w-full">
                {l('插件中心', 'Plugins')}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('/settings')}
              className="group rounded-2xl border border-slate-800 bg-slate-900/65 hover:border-emerald-500/50 p-3.5 flex flex-col items-center justify-center gap-2.5 text-center transition hover:-translate-y-0.5 cursor-pointer"
            >
              <div className="keep-white w-11 h-11 rounded-2xl bg-gradient-to-br from-teal-500 to-emerald-600 flex items-center justify-center text-white shadow-md group-hover:scale-105 transition">
                <Palette className="w-5 h-5" />
              </div>
              <span className="text-xs font-medium text-slate-200 truncate max-w-full">
                {l('外观与设置', 'Settings')}
              </span>
            </button>
          </div>
        </section>

        {/* 2-Column Live Operational Workspace */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left 7 Cols: Actionable Unified Inbox (Unread Chats / Open Tasks / Pending Approvals) */}
          <div className="lg:col-span-7 rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex flex-wrap rounded-xl bg-slate-950/90 border border-slate-800 p-1 text-xs">
                <button
                  type="button"
                  onClick={() => setInboxTab('unread')}
                  className={`px-3 py-1 rounded-lg font-medium transition cursor-pointer ${
                    inboxTab === 'unread' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {l('最近会话', 'Chats')}
                  {effectiveUnread > 0 ? ` (${effectiveUnread})` : ''}
                </button>
                <button
                  type="button"
                  onClick={() => setInboxTab('tasks')}
                  className={`px-3 py-1 rounded-lg font-medium transition cursor-pointer ${
                    inboxTab === 'tasks' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {l('待办任务', 'Tasks')} ({openTasks.length})
                </button>
                <button
                  type="button"
                  onClick={() => setInboxTab('approvals')}
                  className={`px-3 py-1 rounded-lg font-medium transition cursor-pointer ${
                    inboxTab === 'approvals' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {l('待审批', 'Approvals')} ({pendingApprovals.length})
                </button>
              </div>

              <button
                type="button"
                onClick={() =>
                  onNavigate(
                    inboxTab === 'unread'
                      ? '/im'
                      : inboxTab === 'tasks'
                        ? '/custom/official.tasks'
                        : '/oa'
                  )
                }
                className="text-xs text-indigo-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                {l('进入全部', 'View all')} <ArrowRight className="w-3 h-3" />
              </button>
            </div>

            {inboxTab === 'unread' && (
              <div className="space-y-1.5">
                {channels.slice(0, 6).map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => onNavigate('/im')}
                    className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-slate-950/60 hover:bg-slate-800/80 border border-slate-800/80 text-left transition cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-white truncate">
                          {localizeText(ch.name)}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-800 text-slate-400 shrink-0">
                          {ch.type === 'direct' ? l('单聊', 'DM') : l('群聊', 'Group')}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 truncate mt-0.5">
                        {ch.lastMessage
                          ? `${localizeText(ch.lastMessage.senderName)}: ${localizeText(ch.lastMessage.preview)}`
                          : l('暂无消息', 'No messages yet')}
                      </div>
                    </div>
                    {(ch.unreadCount ?? 0) > 0 && (
                      <span className="keep-white px-2 py-0.5 rounded-full bg-rose-500 text-white text-[10px] font-bold shrink-0">
                        {ch.unreadCount}
                      </span>
                    )}
                  </button>
                ))}
                {channels.length === 0 && (
                  <div className="text-xs text-slate-500 py-6 text-center">
                    {l('暂无会话记录', 'No conversations yet')}
                  </div>
                )}
              </div>
            )}

            {inboxTab === 'tasks' && (
              <div className="space-y-1.5">
                {openTasks.slice(0, 6).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onNavigate('/custom/official.tasks')}
                    className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-slate-950/60 hover:bg-slate-800/80 border border-slate-800/80 text-left transition cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-white truncate">
                        {localizeText(t.title)}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {(t.priority || 'normal').toUpperCase()} · {t.status}
                        {t.assigneeName ? ` · ${localizeText(t.assigneeName)}` : ''}
                      </div>
                    </div>
                    <ArrowRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  </button>
                ))}
                {openTasks.length === 0 && (
                  <div className="text-xs text-slate-500 py-6 text-center">
                    {l('所有待办均已完成', 'All tasks completed')}
                  </div>
                )}
              </div>
            )}

            {inboxTab === 'approvals' && (
              <div className="space-y-1.5">
                {pendingApprovals.slice(0, 6).map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => onNavigate('/oa')}
                    className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-slate-950/60 hover:bg-slate-800/80 border border-slate-800/80 text-left transition cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-white truncate">{a.title}</div>
                      <div className="text-[11px] text-slate-400">
                        {a.applicantName} · ¥{a.amount}
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[10px] font-medium shrink-0">
                      {l('待审批', 'Pending')}
                    </span>
                  </button>
                ))}
                {pendingApprovals.length === 0 && (
                  <div className="text-xs text-slate-500 py-6 text-center">
                    {l('暂无待处理审批单', 'No pending approvals')}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right 5 Cols: Recent Collaborative Docs & Live Meetings */}
          <div className="lg:col-span-5 space-y-4">
            {activeMeetings.length > 0 && (
              <div className="rounded-2xl border border-emerald-500/35 bg-emerald-950/20 p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-semibold text-emerald-400 flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                    {l('正在进行的会议/通话', 'Active Calls & Meetings')} ({activeMeetings.length})
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('/tytalk')}
                    className="text-[11px] text-emerald-400 hover:underline cursor-pointer"
                  >
                    {l('查看全部', 'All')}
                  </button>
                </div>
                {activeMeetings.slice(0, 3).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onNavigate('/tytalk')}
                    className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/60 hover:bg-slate-900 border border-slate-800 text-left cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-white truncate">{m.roomName}</div>
                      <div className="text-[11px] text-slate-400">
                        {m.hostName}
                        {typeof m.activeCount === 'number' ? ` · ${m.activeCount} ${l('人在线', 'online')}` : ''}
                      </div>
                    </div>
                    <span className="keep-white px-2.5 py-1 rounded-lg bg-emerald-600 text-[11px] font-medium text-white shrink-0">
                      {l('加入', 'Join')}
                    </span>
                  </button>
                ))}
              </div>
            )}

            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <BookOpen className="w-4 h-4 text-sky-400" />
                  {l('最近知识库文档', 'Recent Knowledge Docs')}
                </h3>
                <button
                  type="button"
                  onClick={() => onNavigate('/docs')}
                  className="text-xs text-indigo-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  {l('知识库', 'Open')} <ArrowRight className="w-3 h-3" />
                </button>
              </div>
              {docs.length === 0 ? (
                <div className="text-xs text-slate-500 py-6 text-center">
                  {l('暂无文档，去知识库新建一篇吧', 'No docs yet')}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {docs.slice(0, 6).map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => onNavigate(`/docs?doc=${encodeURIComponent(d.id)}`)}
                      className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/60 hover:bg-slate-800/80 border border-slate-800/80 text-left transition cursor-pointer"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {d.docType === 'sheet' ? (
                          <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                        ) : d.docType === 'pdf' ? (
                          <FileType2 className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                        ) : (
                          <FileText className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-white truncate">
                            {localizeText(d.title)}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            v{d.version} · {localizeText(d.updatedByName)}
                          </div>
                        </div>
                      </div>
                      <ArrowRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
