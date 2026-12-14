import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Bot,
  Briefcase,
  Calendar,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Clock,
  FileSpreadsheet,
  FileText,
  FileType2,
  Mail,
  MessageSquare,
  Mic,
  Palette,
  Pin,
  PinOff,
  Puzzle,
  RefreshCw,
  ScanLine,
  Search,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Stamp,
  Table2,
  Users,
  Video,
  Webhook,
} from 'lucide-react';
import {
  apiRequest,
  invokePluginAction,
  listProjectsApi,
  type BootstrapData,
  type JoinedRemoteProject,
  type NavItem,
  type ProjectSummary,
} from '../api';
import { readHotCache, writeHotCache } from '../lib/client-cache';
import { getIntlLocaleTag, useI18n } from '../i18n';
import { useCategorizedNavigation } from '../lib/nav-preferences';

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

interface CalendarEventLite {
  id: string;
  title: string;
  startAt: string;
  endAt: string;
  allDay?: boolean;
  location?: string | null;
  status?: string;
}

function appTileVisual(icon: string, route: string): {
  Icon: typeof Puzzle;
  tint: string;
  ring: string;
} {
  if (icon === 'briefcase' || route === '/projects') {
    return { Icon: Briefcase, tint: 'bg-indigo-500/15 text-indigo-400', ring: 'hover:border-indigo-500/40' };
  }
  if (icon === 'message-square' || route === '/im') {
    return { Icon: MessageSquare, tint: 'bg-indigo-500/15 text-indigo-400', ring: 'hover:border-indigo-500/40' };
  }
  if (icon === 'book-open' || route === '/docs') {
    return { Icon: BookOpen, tint: 'bg-sky-500/15 text-sky-400', ring: 'hover:border-sky-500/40' };
  }
  if (icon === 'video' || icon === 'phone' || route === '/tytalk' || route === '/rtc-p2p') {
    return { Icon: Video, tint: 'bg-emerald-500/15 text-emerald-400', ring: 'hover:border-emerald-500/40' };
  }
  if (icon === 'check-square' || route.includes('tasks')) {
    return { Icon: CheckSquare, tint: 'bg-amber-500/15 text-amber-400', ring: 'hover:border-amber-500/40' };
  }
  if (icon === 'stamp' || route === '/oa') {
    return { Icon: Stamp, tint: 'bg-rose-500/15 text-rose-400', ring: 'hover:border-rose-500/40' };
  }
  if (icon === 'users' || route === '/org') {
    return { Icon: Users, tint: 'bg-violet-500/15 text-violet-400', ring: 'hover:border-violet-500/40' };
  }
  if (icon === 'webhook' || route === '/integrations') {
    return { Icon: Webhook, tint: 'bg-cyan-500/15 text-cyan-400', ring: 'hover:border-cyan-500/40' };
  }
  if (icon === 'bot' || route === '/openclaw' || route === '/harness') {
    return { Icon: Bot, tint: 'bg-violet-500/15 text-violet-400', ring: 'hover:border-violet-500/40' };
  }
  if (icon === 'workflow' || route === '/automation') {
    return { Icon: Sparkles, tint: 'bg-amber-500/15 text-amber-400', ring: 'hover:border-amber-500/40' };
  }
  if (icon === 'table-2' || route === '/base') {
    return { Icon: Table2, tint: 'bg-cyan-500/15 text-cyan-400', ring: 'hover:border-cyan-500/40' };
  }
  if (icon === 'calendar' || route === '/calendar') {
    return { Icon: Calendar, tint: 'bg-sky-500/15 text-sky-400', ring: 'hover:border-sky-500/40' };
  }
  if (icon === 'mic' || route === '/minutes') {
    return { Icon: Mic, tint: 'bg-rose-500/15 text-rose-400', ring: 'hover:border-rose-500/40' };
  }
  if (icon === 'mail' || route === '/mail') {
    return { Icon: Mail, tint: 'bg-indigo-500/15 text-indigo-400', ring: 'hover:border-indigo-500/40' };
  }
  if (icon === 'shield' || route === '/plugins') {
    return { Icon: Shield, tint: 'bg-slate-500/15 text-slate-300', ring: 'hover:border-slate-500/40' };
  }
  if (icon === 'palette' || route === '/settings') {
    return { Icon: Palette, tint: 'bg-teal-500/15 text-teal-400', ring: 'hover:border-teal-500/40' };
  }
  return { Icon: Puzzle, tint: 'bg-slate-500/15 text-slate-300', ring: 'hover:border-indigo-500/40' };
}

interface HomeDashboardSnapshot {
  tasks: TaskLite[];
  approvals: ApprovalLite[];
  docs: DocLite[];
  meetings: MeetingLite[];
  channels: ChannelLite[];
  todayEvents?: CalendarEventLite[];
  projects?: ProjectSummary[];
  remoteProjects?: JoinedRemoteProject[];
}

export function HomeDashboardView({
  bootstrap,
  realtimeTick,
  isActive = true,
  imUnreadTotal = 0,
  onNavigate,
  onOpenSearch,
  onOpenScan,
}: {
  bootstrap: BootstrapData;
  realtimeTick: number;
  isActive?: boolean;
  imUnreadTotal?: number;
  onNavigate: (route: string) => void;
  onOpenSearch: () => void;
  onOpenScan?: () => void;
}) {
  const { locale, isZh, l, localizeNavLabel, localizeText } = useI18n();
  const currentUserId = bootstrap.principal?.id;
  const cachedSnap = readHotCache<HomeDashboardSnapshot>('home:dashboard', currentUserId);
  const {
    activeRtcRoute,
    pinnedItems,
    moreWorkspaceItems,
    visibleAdminItems,
    isAdminOrDev,
    isCustomized,
    isPinned,
    togglePin,
    reorderPinned,
    resetPins,
  } = useCategorizedNavigation(bootstrap);

  const [tasks, setTasks] = useState<TaskLite[]>(() => cachedSnap?.tasks ?? []);
  const [approvals, setApprovals] = useState<ApprovalLite[]>(() => cachedSnap?.approvals ?? []);
  const [docs, setDocs] = useState<DocLite[]>(() => cachedSnap?.docs ?? []);
  const [meetings, setMeetings] = useState<MeetingLite[]>(() => cachedSnap?.meetings ?? []);
  const [channels, setChannels] = useState<ChannelLite[]>(() => cachedSnap?.channels ?? []);
  const [todayEvents, setTodayEvents] = useState<CalendarEventLite[]>(() => cachedSnap?.todayEvents ?? []);
  const [projects, setProjects] = useState<ProjectSummary[]>(() => cachedSnap?.projects ?? []);
  const [remoteProjects, setRemoteProjects] = useState<JoinedRemoteProject[]>(() => cachedSnap?.remoteProjects ?? []);
  const [loading, setLoading] = useState(!cachedSnap);
  const [inboxTab, setInboxTab] = useState<'unread' | 'projects' | 'tasks' | 'approvals'>('unread');
  const [showAllApps, setShowAllApps] = useState(false);
  const [showAdminTools, setShowAdminTools] = useState(false);
  const [editingPins, setEditingPins] = useState(false);
  const dirtyWhileHiddenRef = useRef(false);
  const hasLoadedOnceRef = useRef(false);

  const dismissStorageKey = `nebulaloom_onboarding_loop_dismissed_v29:${bootstrap.principal?.workspaceId ?? 'ws_default'}:${bootstrap.principal?.id ?? 'anon'}`;
  const [firstValueLoop, setFirstValueLoop] = useState<{
    status?: 'ok' | 'unavailable';
    projectCreated: boolean;
    aiProposalCreated: boolean;
    aiProposalApproved: boolean;
    aiExecutionVerified: boolean;
    completedSteps: number;
    totalSteps: number;
    completed: boolean;
    targetProjectId?: string | null;
    nextStep?: 'create_project' | 'generate_ai_proposal' | 'approve_proposal' | 'verify_execution' | 'completed';
    nextActionRoute?: string;
    elapsedSeconds?: number | null;
    withinTenMinutes?: boolean | null;
  } | null>(null);
  const [onboardingDismissed, setOnboardingDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(dismissStorageKey) === '1';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      setOnboardingDismissed(localStorage.getItem(dismissStorageKey) === '1');
    } catch {
      setOnboardingDismissed(false);
    }
  }, [dismissStorageKey]);

  const isEnabled = (pluginId: string) =>
    bootstrap.plugins.some((p) => p.manifest.id === pluginId && p.status === 'enabled');

  const loadDashboard = async () => {
    setLoading(true);
    try {
      const now = new Date();
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).toISOString();
      const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).toISOString();
      const [imRes, tasksRes, oaRes, docsRes, rtcRes, p2pRes, projectsRes, loopRes, calRes] = await Promise.all([
        isEnabled('official.im')
          ? invokePluginAction<{ channels: ChannelLite[] }>('official.im', 'list_channels').catch(() => null)
          : null,
        isEnabled('official.tasks')
          ? invokePluginAction<{ tasks: TaskLite[] }>('official.tasks', 'list_tasks').catch(() => null)
          : null,
        isEnabled('official.oa-approval')
          ? invokePluginAction<{ approvals: ApprovalLite[] }>('official.oa-approval', 'list_approvals').catch(() => null)
          : null,
        isEnabled('official.docs')
          ? invokePluginAction<{ docs: DocLite[] }>('official.docs', 'list_docs').catch(() => null)
          : null,
        isEnabled('official.rtc-tytalk')
          ? invokePluginAction<{ meetings: MeetingLite[] }>('official.rtc-tytalk', 'list_meetings').catch(() => null)
          : null,
        isEnabled('official.rtc-p2p')
          ? invokePluginAction<{ meetings: MeetingLite[] }>('official.rtc-p2p', 'list_meetings').catch(() => null)
          : null,
        listProjectsApi('active').catch(() => null),
        apiRequest<{
          ok: boolean;
          enabled: boolean;
          loop: {
            status?: 'ok' | 'unavailable';
            projectCreated: boolean;
            aiProposalCreated: boolean;
            aiProposalApproved: boolean;
            aiExecutionVerified: boolean;
            completedSteps: number;
            totalSteps: number;
            completed: boolean;
            targetProjectId?: string | null;
            nextStep?: 'create_project' | 'generate_ai_proposal' | 'approve_proposal' | 'verify_execution' | 'completed';
            nextActionRoute?: string;
            elapsedSeconds?: number | null;
            withinTenMinutes?: boolean | null;
          } | null;
        }>('/api/onboarding/first-value-loop').catch(() => null),
        isEnabled('official.calendar')
          ? invokePluginAction<{ events: CalendarEventLite[] }>('official.calendar', 'list_events', {
              fromIso: startOfToday,
              toIso: endOfToday,
            }).catch(() => null)
          : null,
      ]);

      const nextChannels = imRes?.result?.channels ?? channels;
      const nextTasks = tasksRes?.result?.tasks ?? tasks;
      const nextApprovals = oaRes?.result?.approvals ?? approvals;
      const nextDocs = docsRes?.result?.docs ?? docs;
      const nextTodayEvents = (calRes?.result?.events ?? todayEvents).filter((ev) => ev.status !== 'cancelled');
      const nextProjects = projectsRes?.projects ?? projects;
      const nextRemoteProjects = projectsRes?.remoteProjects ?? remoteProjects;
      if (loopRes) {
        setFirstValueLoop(loopRes.enabled ? loopRes.loop : null);
      }
      const mergedMeetings: MeetingLite[] = [
        ...(p2pRes?.result?.meetings ?? []),
        ...(rtcRes?.result?.meetings ?? []),
      ];
      if (imRes?.result?.channels) setChannels(nextChannels);
      if (tasksRes?.result?.tasks) setTasks(nextTasks);
      if (oaRes?.result?.approvals) setApprovals(nextApprovals);
      if (docsRes?.result?.docs) setDocs(nextDocs);
      if (calRes?.result?.events) setTodayEvents(nextTodayEvents);
      if (projectsRes) {
        setProjects(nextProjects);
        setRemoteProjects(nextRemoteProjects);
      }
      setMeetings(mergedMeetings);
      writeHotCache<HomeDashboardSnapshot>(
        'home:dashboard',
        {
          channels: nextChannels,
          tasks: nextTasks,
          approvals: nextApprovals,
          docs: nextDocs,
          meetings: mergedMeetings,
          todayEvents: nextTodayEvents,
          projects: nextProjects,
          remoteProjects: nextRemoteProjects,
        },
        currentUserId
      );
      hasLoadedOnceRef.current = true;
      dirtyWhileHiddenRef.current = false;
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isActive) {
      dirtyWhileHiddenRef.current = true;
      return;
    }
    void loadDashboard();
  }, [realtimeTick]);

  useEffect(() => {
    if (isActive && (!hasLoadedOnceRef.current || dirtyWhileHiddenRef.current)) {
      void loadDashboard();
    }
  }, [isActive]);

  const hour = new Date().getHours();
  const greeting =
    hour < 12
      ? l('早安', 'Good morning')
      : hour < 18
        ? l('下午好', 'Good afternoon')
        : l('晚上好', 'Good evening');

  const dateLabel = new Date().toLocaleDateString(getIntlLocaleTag(locale), {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  });

  const openTasks = tasks.filter((t) => t.status !== 'done');
  const pendingApprovals = approvals.filter((a) => a.status === 'pending');
  const activeMeetings = meetings.filter((m) => m.status === 'active');
  const effectiveUnread =
    imUnreadTotal || channels.reduce((sum, c) => sum + (c.unreadCount ?? 0), 0);

  const badgeForRoute = (route: string): number => {
    if (route === '/im') return effectiveUnread;
    if (route === '/oa') return pendingApprovals.length;
    if (route === '/tasks') return openTasks.length;
    if (route === '/tytalk' || route === '/rtc-p2p') return activeMeetings.length;
    return 0;
  };

  const labelForItem = (item: NavItem) => {
    if (item.route === '/tytalk') {
      return localizeNavLabel(item.id, item.label);
    }
    if (item.route === activeRtcRoute && isPinned(item.route)) {
      return l('会议', 'Meetings');
    }
    return localizeNavLabel(item.id, item.label);
  };

  const pinnedTiles = pinnedItems.filter((item) => item.route !== '/home');
  const moreWorkspaceTiles = moreWorkspaceItems.filter((item) => item.route !== '/home');

  const renderAppTile = (
    item: { id: string; label: string; route: string; icon: string },
    opts?: {
      pinnable?: boolean;
      muted?: boolean;
      prevRoute?: string;
      nextRoute?: string;
    }
  ) => {
    const { Icon, tint, ring } = appTileVisual(item.icon, item.route);
    const badge = badgeForRoute(item.route);
    const pinned = isPinned(item.route);
    const canReorder = Boolean(opts?.pinnable && editingPins && pinned);
    return (
      <div
        key={item.id}
        className={`group relative rounded-xl border border-slate-800/90 ${
          opts?.muted ? 'bg-slate-900/40' : 'bg-slate-900/70'
        } ${ring} transition`}
      >
        <button
          type="button"
          onClick={() => (editingPins && opts?.pinnable ? togglePin(item.route) : onNavigate(item.route))}
          className="w-full px-3 py-2.5 flex items-center gap-2.5 text-left cursor-pointer"
        >
          <div className={`w-8 h-8 rounded-lg ${tint} flex items-center justify-center shrink-0`}>
            <Icon className="w-4 h-4" />
          </div>
          <span
            className={`text-xs font-medium text-slate-200 truncate flex-1 ${
              editingPins && opts?.pinnable ? (canReorder ? 'pr-14' : 'pr-6') : ''
            }`}
          >
            {item.label}
          </span>
          {badge > 0 && !editingPins && (
            <span className="keep-white min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-[10px] font-bold text-white flex items-center justify-center shrink-0">
              {badge > 99 ? '99+' : badge}
            </span>
          )}
        </button>
        {opts?.pinnable && editingPins && (
          <div className="absolute top-1.5 right-1.5 flex items-center gap-0.5">
            {canReorder && (
              <>
                <button
                  type="button"
                  disabled={!opts?.prevRoute}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (opts?.prevRoute) reorderPinned(item.route, opts.prevRoute, 'before');
                  }}
                  title={l('前移一位', 'Move left')}
                  className="p-1 rounded-md border border-slate-700 bg-slate-800 text-slate-300 hover:text-white disabled:opacity-30 transition cursor-pointer"
                >
                  <ArrowLeft className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  disabled={!opts?.nextRoute}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (opts?.nextRoute) reorderPinned(item.route, opts.nextRoute, 'after');
                  }}
                  title={l('后移一位', 'Move right')}
                  className="p-1 rounded-md border border-slate-700 bg-slate-800 text-slate-300 hover:text-white disabled:opacity-30 transition cursor-pointer"
                >
                  <ArrowRight className="w-3 h-3" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                togglePin(item.route);
              }}
              title={pinned ? l('从左侧导航移出', 'Unpin from sidebar') : l('固定到左侧导航', 'Pin to sidebar')}
              className={`p-1 rounded-md border text-[10px] transition cursor-pointer ${
                pinned
                  ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300 hover:bg-rose-500/20 hover:text-rose-300'
                  : 'bg-slate-800 border-slate-700 text-slate-400 hover:text-indigo-300'
              }`}
            >
              {pinned ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
            </button>
          </div>
        )}
      </div>
    );
  };

  const totalProjectsCount = projects.length + remoteProjects.length;
  const totalExtraCount = moreWorkspaceTiles.length + visibleAdminItems.length;

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden">
      <div className="p-3 sm:p-6 max-w-5xl mx-auto space-y-4 sm:space-y-5">
        {/* 1. Compact Greeting & Inline Live Status Strip */}
        <section className="rounded-2xl border border-slate-800/90 bg-slate-900/70 px-4 sm:px-5 py-4 space-y-3.5 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[11px] text-slate-400">{dateLabel}</div>
              <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight mt-0.5 truncate">
                {isZh
                  ? `${greeting}，${bootstrap.principal?.displayName}`
                  : `${greeting}, ${bootstrap.principal?.displayName}`}
              </h1>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {isEnabled('official.im') && (
                <button
                  type="button"
                  onClick={() => onNavigate('/im')}
                  className="keep-white inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white shadow-sm cursor-pointer"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  {l('发消息', 'Chat')}
                </button>
              )}
              {(isEnabled('official.rtc-p2p') || isEnabled('official.rtc-tytalk')) && (
                <button
                  type="button"
                  onClick={() => onNavigate(activeRtcRoute)}
                  className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-2 rounded-xl bg-emerald-600/15 hover:bg-emerald-600/25 border border-emerald-500/35 text-xs font-semibold text-emerald-400 cursor-pointer"
                >
                  <Video className="w-3.5 h-3.5" />
                  {activeRtcRoute === '/tytalk'
                    ? l('TyTalk 会议', 'TyTalk Meet')
                    : l('开会议', 'Meet')}
                </button>
              )}
              {onOpenScan && (
                <button
                  type="button"
                  onClick={onOpenScan}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800/80 hover:bg-slate-700/80 border border-slate-700/80 text-xs font-semibold text-indigo-300 cursor-pointer"
                >
                  <ScanLine className="w-3.5 h-3.5" />
                  {l('扫一扫', 'Scan')}
                </button>
              )}
              <button
                type="button"
                onClick={onOpenSearch}
                title={l('全局搜索 (⌘K)', 'Quick Search (⌘K)')}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800/80 hover:bg-slate-700/80 border border-slate-700/80 text-xs font-medium text-slate-300 hover:text-white cursor-pointer"
              >
                <Search className="w-3.5 h-3.5 text-slate-400" />
                <span className="hidden sm:inline">{l('搜索', 'Search')}</span>
                <kbd className="hidden md:inline-block px-1 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] text-slate-400 font-mono">
                  ⌘K
                </kbd>
              </button>
              <button
                type="button"
                onClick={() => void loadDashboard()}
                disabled={loading}
                title={l('刷新工作台', 'Refresh')}
                className="p-2 rounded-xl bg-slate-800/70 hover:bg-slate-700/80 text-slate-400 hover:text-white cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {/* Inline Clickable Metrics (replaces giant 4-box KPI wall) */}
          <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => onNavigate('/im')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950/60 hover:bg-slate-800/80 border border-slate-800/80 text-slate-300 transition cursor-pointer"
            >
              <MessageSquare className="w-3.5 h-3.5 text-indigo-400" />
              <span>{l('未读消息', 'Unread')}</span>
              <span className={`font-semibold ${effectiveUnread > 0 ? 'text-rose-400' : 'text-slate-400'}`}>
                {effectiveUnread}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('/projects')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950/60 hover:bg-slate-800/80 border border-slate-800/80 text-slate-300 transition cursor-pointer"
            >
              <Briefcase className="w-3.5 h-3.5 text-indigo-400" />
              <span>{l('我的项目', 'Projects')}</span>
              <span className={`font-semibold ${totalProjectsCount > 0 ? 'text-indigo-300' : 'text-slate-400'}`}>
                {totalProjectsCount}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('/tasks')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950/60 hover:bg-slate-800/80 border border-slate-800/80 text-slate-300 transition cursor-pointer"
            >
              <CheckSquare className="w-3.5 h-3.5 text-amber-400" />
              <span>{l('进行中待办', 'Open Tasks')}</span>
              <span className={`font-semibold ${openTasks.length > 0 ? 'text-amber-400' : 'text-slate-400'}`}>
                {openTasks.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('/oa')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950/60 hover:bg-slate-800/80 border border-slate-800/80 text-slate-300 transition cursor-pointer"
            >
              <Stamp className="w-3.5 h-3.5 text-rose-400" />
              <span>{l('待审批', 'Approvals')}</span>
              <span className={`font-semibold ${pendingApprovals.length > 0 ? 'text-rose-400' : 'text-slate-400'}`}>
                {pendingApprovals.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('/docs')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950/60 hover:bg-slate-800/80 border border-slate-800/80 text-slate-300 transition cursor-pointer"
            >
              <BookOpen className="w-3.5 h-3.5 text-sky-400" />
              <span>{l('文档', 'Docs')}</span>
              <span className="font-semibold text-slate-300">{docs.length}</span>
            </button>
          </div>
        </section>

        {/* Per-User Causal 10-Minute First-Value Closed Loop Guide (Local-Only, Recomputable, Auto-Hides When Done) */}
        {firstValueLoop &&
          firstValueLoop.status !== 'unavailable' &&
          !firstValueLoop.completed &&
          !onboardingDismissed &&
          !bootstrap.principal?.isExternal && (
          <section className="rounded-2xl border border-indigo-500/30 bg-indigo-950/20 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="inline-flex items-center gap-1 font-semibold text-indigo-200 shrink-0">
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                {l(
                  `10 分钟体验可信 AI 协作闭环 (${firstValueLoop.completedSteps}/${firstValueLoop.totalSteps})：`,
                  `10-Min AI Collaboration Loop (${firstValueLoop.completedSteps}/${firstValueLoop.totalSteps}):`
                )}
              </span>
              {[
                [l('1. 建项目', '1. Create Project'), firstValueLoop.projectCreated],
                [l('2. AI 提案', '2. AI Proposal'), firstValueLoop.aiProposalCreated],
                [l('3. 人工审批', '3. Approve'), firstValueLoop.aiProposalApproved],
                [l('4. 结果核验', '4. Verify'), firstValueLoop.aiExecutionVerified],
              ].map(([label, done]) => (
                <span
                  key={String(label)}
                  className={`px-2 py-0.5 rounded-full border text-[11px] ${
                    done
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                      : 'border-slate-700 bg-slate-900/80 text-slate-300'
                  }`}
                >
                  {done ? '✓ ' : ''}
                  {label}
                </span>
              ))}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => onNavigate(firstValueLoop.nextActionRoute || '/projects?create=1')}
                className="keep-white inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer"
              >
                {firstValueLoop.nextStep === 'create_project'
                  ? l('创建首个项目', 'Create First Project')
                  : firstValueLoop.nextStep === 'generate_ai_proposal'
                    ? l('生成 AI 提案', 'Generate AI Proposal')
                    : firstValueLoop.nextStep === 'approve_proposal'
                      ? l('审批并核验', 'Approve Proposal')
                      : l('查看核验结果', 'View Verification')}{' '}
                <ArrowRight className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setOnboardingDismissed(true);
                  try {
                    localStorage.setItem(dismissStorageKey, '1');
                  } catch {}
                }}
                className="text-[11px] text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                {l('暂不提示', 'Dismiss')}
              </button>
            </div>
          </section>
        )}

        {/* 2. Content FIRST (Above the Fold): Today's Focus + Recent Docs */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left 7 Cols: Actionable Unified Inbox */}
          <div className="lg:col-span-7 rounded-2xl border border-slate-800/90 bg-slate-900/70 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex items-center rounded-xl bg-slate-950/90 border border-slate-800 p-1 text-xs overflow-x-auto no-scrollbar max-w-full">
                <button
                  type="button"
                  onClick={() => setInboxTab('unread')}
                  className={`px-2.5 sm:px-3 py-1 rounded-lg font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                    inboxTab === 'unread' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {l('最近会话', 'Chats')}
                  {effectiveUnread > 0 ? ` (${effectiveUnread})` : ''}
                </button>
                <button
                  type="button"
                  onClick={() => setInboxTab('projects')}
                  className={`px-2.5 sm:px-3 py-1 rounded-lg font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                    inboxTab === 'projects' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {l('我的项目', 'Projects')} ({totalProjectsCount})
                </button>
                <button
                  type="button"
                  onClick={() => setInboxTab('tasks')}
                  className={`px-2.5 sm:px-3 py-1 rounded-lg font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                    inboxTab === 'tasks' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {l('我的待办', 'Tasks')} ({openTasks.length})
                </button>
                <button
                  type="button"
                  onClick={() => setInboxTab('approvals')}
                  className={`px-2.5 sm:px-3 py-1 rounded-lg font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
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
                      : inboxTab === 'projects'
                        ? '/projects'
                        : inboxTab === 'tasks'
                          ? '/tasks'
                          : '/oa'
                  )
                }
                className="text-xs text-indigo-400 hover:underline inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                {l('全部', 'All')} <ArrowRight className="w-3 h-3 shrink-0" />
              </button>
            </div>

            {inboxTab === 'unread' && (
              <div className="space-y-1.5">
                {channels.slice(0, 6).map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => onNavigate(`/im?channel=${encodeURIComponent(ch.id)}`)}
                    className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-slate-950/55 hover:bg-slate-800/80 border border-slate-800/70 text-left transition cursor-pointer"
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
                  <div className="text-xs text-slate-500 py-8 text-center">
                    {l('暂无会话记录', 'No conversations yet')}
                  </div>
                )}
              </div>
            )}

            {inboxTab === 'projects' && (
              <div className="space-y-1.5">
                {projects.slice(0, 5).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => onNavigate(`/projects?projectId=${encodeURIComponent(p.id)}`)}
                    className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-slate-950/55 hover:bg-slate-800/80 border border-slate-800/70 text-left transition cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-white truncate">{p.name}</div>
                      <div className="text-[11px] text-slate-400 truncate mt-0.5">
                        {p.counts.memberCount} {l('成员', 'members')} · {p.counts.docCount} {l('资料', 'docs')} · {p.counts.taskCount} {l('待办', 'tasks')}
                      </div>
                    </div>
                    <ArrowRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  </button>
                ))}
                {remoteProjects.slice(0, Math.max(0, 6 - Math.min(projects.length, 5))).map((rp) => (
                  <button
                    key={rp.id}
                    type="button"
                    onClick={() => onNavigate('/projects')}
                    className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-slate-950/55 hover:bg-slate-800/80 border border-slate-800/70 text-left transition cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-white truncate">{rp.remoteProjectName}</span>
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-indigo-500/15 text-indigo-300 shrink-0">
                          {l('外部协作', 'Partner')}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 truncate mt-0.5">{rp.remoteDomain}</div>
                    </div>
                    <ArrowRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                  </button>
                ))}
                {totalProjectsCount === 0 && (
                  <div className="text-xs text-slate-500 py-8 text-center space-y-2">
                    <div>{l('暂无协作项目', 'No active projects yet')}</div>
                    <button
                      type="button"
                      onClick={() => onNavigate('/projects')}
                      className="px-3 py-1.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/35 text-indigo-300 font-medium cursor-pointer"
                    >
                      {l('去创建或加入项目', 'Create or Join Project')}
                    </button>
                  </div>
                )}
              </div>
            )}

            {inboxTab === 'tasks' && (
              <div className="space-y-1.5">
                {openTasks.slice(0, 6).map((t) => {
                  const statusLabel =
                    t.status === 'in_progress'
                      ? l('进行中', 'In Progress')
                      : t.status === 'done'
                        ? l('已完成', 'Done')
                        : l('待处理', 'To Do');
                  const prioLabel =
                    t.priority === 'urgent'
                      ? l('紧急', 'Urgent')
                      : t.priority === 'high'
                        ? l('高优', 'High')
                        : t.priority === 'low'
                          ? l('低优', 'Low')
                          : l('普通', 'Medium');
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onNavigate(`/tasks?task=${encodeURIComponent(t.id)}`)}
                      className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-slate-950/55 hover:bg-slate-800/80 border border-slate-800/70 text-left transition cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-white truncate">
                          {localizeText(t.title)}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {prioLabel} · {statusLabel}
                          {t.assigneeName ? ` · ${localizeText(t.assigneeName)}` : ''}
                        </div>
                      </div>
                      <ArrowRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    </button>
                  );
                })}
                {openTasks.length === 0 && (
                  <div className="text-xs text-slate-500 py-8 text-center">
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
                    className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl bg-slate-950/55 hover:bg-slate-800/80 border border-slate-800/70 text-left transition cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-white truncate">{a.title}</div>
                      <div className="text-[11px] text-slate-400">
                        {localizeText(a.applicantName)}
                        {typeof a.amount === 'number' && a.amount > 0 ? ` · ¥${a.amount}` : ''}
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[10px] font-medium shrink-0">
                      {l('待审批', 'Pending')}
                    </span>
                  </button>
                ))}
                {pendingApprovals.length === 0 && (
                  <div className="text-xs text-slate-500 py-8 text-center">
                    {l('暂无待处理审批单', 'No pending approvals')}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right 5 Cols: Active Meetings + Recent Docs */}
          <div className="lg:col-span-5 space-y-4">
            {activeMeetings.length > 0 && (
              <div className="rounded-2xl border border-emerald-500/35 bg-emerald-950/20 p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-semibold text-emerald-400 flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                    {l('正在进行的会议', 'Live Meetings')} ({activeMeetings.length})
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate(activeRtcRoute)}
                    className="text-[11px] text-emerald-400 hover:underline cursor-pointer"
                  >
                    {l('查看全部', 'All')}
                  </button>
                </div>
                {activeMeetings.slice(0, 3).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onNavigate(activeRtcRoute)}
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

            {isEnabled('official.calendar') && (
              <div className="rounded-2xl border border-slate-800/90 bg-slate-900/70 p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-white flex items-center gap-1.5">
                    <Calendar className="w-4 h-4 text-sky-400" />
                    {l('今日日程', "Today's Schedule")} ({todayEvents.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() => onNavigate('/calendar')}
                    className="text-xs text-indigo-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                  >
                    {l('日历', 'Calendar')} <ArrowRight className="w-3 h-3" />
                  </button>
                </div>
                {todayEvents.length === 0 ? (
                  <div className="text-xs text-slate-500 py-4 text-center">
                    {l('今日暂无日程安排', 'No events scheduled today')}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {todayEvents.slice(0, 4).map((ev) => {
                      const timeLabel = ev.allDay
                        ? l('全天', 'All day')
                        : `${new Date(ev.startAt).toLocaleTimeString(getIntlLocaleTag(locale), { hour: '2-digit', minute: '2-digit' })} – ${new Date(ev.endAt).toLocaleTimeString(getIntlLocaleTag(locale), { hour: '2-digit', minute: '2-digit' })}`;
                      return (
                        <button
                          key={ev.id}
                          type="button"
                          onClick={() => onNavigate('/calendar')}
                          className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/55 hover:bg-slate-800/80 border border-slate-800/70 text-left transition cursor-pointer"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-medium text-white truncate">
                              {localizeText(ev.title)}
                            </div>
                            <div className="text-[10px] text-slate-400 inline-flex items-center gap-1 mt-0.5 truncate">
                              <Clock className="w-2.5 h-2.5 text-sky-400 shrink-0" />
                              <span>{timeLabel}</span>
                              {ev.location ? <span>· {ev.location}</span> : null}
                            </div>
                          </div>
                          <ArrowRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <div className="rounded-2xl border border-slate-800/90 bg-slate-900/70 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <BookOpen className="w-4 h-4 text-sky-400" />
                  {l('最近文档', 'Recent Docs')}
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
                <div className="text-xs text-slate-500 py-8 text-center">
                  {l('暂无文档，去知识库新建一篇吧', 'No docs yet')}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {docs.slice(0, 6).map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => onNavigate(`/docs?doc=${encodeURIComponent(d.id)}`)}
                      className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950/55 hover:bg-slate-800/80 border border-slate-800/70 text-left transition cursor-pointer"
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

        {/* 3. Calm Customizable Pinned Apps (5-6 essentials by default; progressive disclosure for the rest) */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs font-semibold text-slate-400">
              {l('常用应用', 'Pinned Apps')}
            </h2>
            <div className="flex items-center gap-3">
              {editingPins && isCustomized && (
                <button
                  type="button"
                  onClick={resetPins}
                  className="text-xs text-slate-400 hover:text-white cursor-pointer"
                >
                  {l('恢复默认', 'Reset')}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const next = !editingPins;
                  setEditingPins(next);
                  if (next) setShowAllApps(true);
                }}
                className={`text-xs inline-flex items-center gap-1 cursor-pointer ${
                  editingPins ? 'text-indigo-400 font-medium' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <SlidersHorizontal className="w-3 h-3" />
                {editingPins ? l('完成自定义', 'Done') : l('自定义常用', 'Customize')}
              </button>
              <button
                type="button"
                onClick={() => setShowAllApps((v) => !v)}
                className="text-xs text-indigo-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                {showAllApps
                  ? l('收起更多应用', 'Hide extra apps')
                  : l(`展开全部应用 (+${totalExtraCount})`, `All Apps (+${totalExtraCount})`)}
                {showAllApps ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          {pinnedTiles.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/40 px-4 py-5 text-center text-xs text-slate-400">
              {l('暂无固定常用应用，点击上方「自定义常用」即可自由勾选并排序', 'No pinned apps yet. Click Customize above to add and sort any app.')}
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2.5">
              {pinnedTiles.map((item, idx) =>
                renderAppTile(
                  { id: item.id, label: labelForItem(item), route: item.route, icon: item.icon },
                  {
                    pinnable: true,
                    prevRoute: idx > 0 ? pinnedTiles[idx - 1]?.route : undefined,
                    nextRoute: idx < pinnedTiles.length - 1 ? pinnedTiles[idx + 1]?.route : undefined,
                  }
                )
              )}
            </div>
          )}

          {showAllApps && (
            <div className="pt-2 space-y-4">
              {moreWorkspaceTiles.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] font-medium text-slate-500">
                    {l('更多办公应用', 'More Workspace Apps')}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2.5">
                    {moreWorkspaceTiles.map((item) =>
                      renderAppTile(
                        {
                          id: item.id,
                          label: localizeNavLabel(item.id, item.label),
                          route: item.route,
                          icon: item.icon,
                        },
                        { pinnable: true }
                      )
                    )}
                  </div>
                </div>
              )}

              {visibleAdminItems.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setShowAdminTools((v) => !v)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-300 cursor-pointer"
                    >
                      <span>
                        {isAdminOrDev
                          ? l(`管理与开发者工具 (${visibleAdminItems.length})`, `Admin & Developer Tools (${visibleAdminItems.length})`)
                          : l('个人与偏好', 'Preferences')}
                      </span>
                      {isAdminOrDev && (
                        showAdminTools || editingPins ? (
                          <ChevronUp className="w-3 h-3" />
                        ) : (
                          <ChevronDown className="w-3 h-3" />
                        )
                      )}
                    </button>
                    {isAdminOrDev && (
                      <button
                        type="button"
                        onClick={() => onNavigate('/plugins')}
                        className="text-[11px] text-indigo-400 hover:underline cursor-pointer"
                      >
                        {l('管理插件', 'Manage Plugins')} →
                      </button>
                    )}
                  </div>
                  {(!isAdminOrDev || showAdminTools || editingPins) && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2.5">
                      {visibleAdminItems.map((item) =>
                        renderAppTile(
                          {
                            id: item.id,
                            label: localizeNavLabel(item.id, item.label),
                            route: item.route,
                            icon: item.icon,
                          },
                          { pinnable: true, muted: true }
                        )
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
