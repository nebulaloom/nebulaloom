import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  BookOpen,
  Bot,
  Building2,
  Calendar,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Globe,
  Home,
  LayoutGrid,
  LogOut,
  Mail,
  Menu,
  MessageSquare,
  Mic,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Phone,
  Pin,
  PinOff,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Server,
  Settings,
  Shield,
  Sparkles,
  Stamp,
  Sun,
  Sunset,
  Table2,
  Users,
  Video,
  Waves,
  Webhook,
  WifiOff,
  Workflow,
  X,
} from 'lucide-react';
import {
  apiRequest,
  connectRealtime,
  forceReconnectRealtime,
  getRealtimeStatus,
  invokePluginAction,
  isNativeClient,
  joinPublicLobbyApi,
  setActiveServerToken,
  subscribeRealtimeStatus,
  type BootstrapData,
  type RealtimeStatusSnapshot,
} from './api';
import {
  getActiveServerProfile,
  getActiveServerUrl,
  requiresServerOnboarding,
} from './lib/server-connection';
import {
  CLIENT_VERSION_TAG,
  GITHUB_RELEASES_URL,
  detectClientPlatform,
  evaluateServerClientCompatibility,
  setServerClientUpdateBaseUrl,
} from './lib/app-version';
import {
  clearClientCache,
  readHotCache,
  setActiveCacheWorkspaceId,
  writeHotCache,
} from './lib/client-cache';
import {
  checkForClientUpdates,
  isAndroidInAppUpdater,
  isTauriDesktop,
  resumePendingAndroidInstallIfAllowed,
  useDesktopUpdater,
} from './lib/desktop-updater';
import {
  handleTitlebarDoubleClick,
  initNativeDesktopShell,
  isMacDesktop,
  notifyDesktopActivity,
  syncDesktopWindowBadgeAndTitle,
  syncDesktopWindowTheme,
} from './lib/desktop-shell';
import {
  dismissNativeIncomingCall,
  ensureAndroidNotificationPermissionOnce,
  stopNativeBackgroundPushSession,
  subscribeNativePushActions,
  syncNativeBackgroundPushSession,
} from './lib/mobile-push';
import { DesktopUpdateBanner } from './components/DesktopUpdateBanner';
import { ClientUpdateStrip } from './components/ClientUpdateStrip';
import { ConnectionDiagnosticsModal } from './components/ConnectionDiagnosticsModal';
import { useI18n } from './i18n';
import { useTheme } from './theme';
import { ADMIN_DEV_ROUTES, useCategorizedNavigation } from './lib/nav-preferences';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { IncomingCallModal, type IncomingCallInvite } from './components/IncomingCallModal';
import { NotificationDrawer, type NotificationItem } from './components/NotificationDrawer';
import { NebulaLoomLogo } from './components/NebulaLoomLogo';
import type { P2pJoinSession } from './components/P2pRoomPanel';
import { ServerConnectionGate } from './components/ServerConnectionGate';
import type { TytalkJoinSession } from './components/TytalkRoomPanel';
import { WorkspaceSwitcherModal } from './components/WorkspaceSwitcherModal';
import { AuthGate } from './views/AuthGate';
import { HomeDashboardView } from './views/HomeDashboardView';

// Route-level code-splitting: keep cold boot ultra-fast (<500KB) and never pull 11MB Univer Sheets on startup!
const loadImView = () => import('./views/ImView').then((m) => ({ default: m.ImView }));
const loadDocsView = () => import('./views/DocsView').then((m) => ({ default: m.DocsView }));
const loadTasksView = () => import('./views/TasksView').then((m) => ({ default: m.TasksView }));
const loadTytalkView = () => import('./views/TytalkView').then((m) => ({ default: m.TytalkView }));

const ImView = lazy(loadImView);
const DocsView = lazy(loadDocsView);
const TasksView = lazy(loadTasksView);
const TytalkView = lazy(loadTytalkView);
const AutomationView = lazy(() => import('./views/AutomationView').then((m) => ({ default: m.AutomationView })));
const BaseView = lazy(() => import('./views/BaseView').then((m) => ({ default: m.BaseView })));
const CalendarView = lazy(() => import('./views/CalendarView').then((m) => ({ default: m.CalendarView })));
const CustomPluginView = lazy(() => import('./views/CustomPluginView').then((m) => ({ default: m.CustomPluginView })));
const HarnessAndStudioView = lazy(() => import('./views/HarnessAndStudioView').then((m) => ({ default: m.HarnessAndStudioView })));
const IntegrationsView = lazy(() => import('./views/IntegrationsView').then((m) => ({ default: m.IntegrationsView })));
const MailView = lazy(() => import('./views/MailView').then((m) => ({ default: m.MailView })));
const MinutesView = lazy(() => import('./views/MinutesView').then((m) => ({ default: m.MinutesView })));
const OaView = lazy(() => import('./views/OaView').then((m) => ({ default: m.OaView })));
const OpenClawView = lazy(() => import('./views/OpenClawView').then((m) => ({ default: m.OpenClawView })));
const OrgView = lazy(() => import('./views/OrgView').then((m) => ({ default: m.OrgView })));
const PluginsAndSecurityView = lazy(() => import('./views/PluginsAndSecurityView').then((m) => ({ default: m.PluginsAndSecurityView })));
const PublicMeetingJoinView = lazy(() => import('./views/PublicMeetingJoinView').then((m) => ({ default: m.PublicMeetingJoinView })));
const PublicSharedDocView = lazy(() => import('./views/PublicSharedDocView').then((m) => ({ default: m.PublicSharedDocView })));
const RtcP2pView = lazy(() => import('./views/RtcP2pView').then((m) => ({ default: m.RtcP2pView })));
const SettingsView = lazy(() => import('./views/SettingsView').then((m) => ({ default: m.SettingsView })));
const TytalkRoomPanel = lazy(() => import('./components/TytalkRoomPanel').then((m) => ({ default: m.TytalkRoomPanel })));
const P2pRoomPanel = lazy(() => import('./components/P2pRoomPanel').then((m) => ({ default: m.P2pRoomPanel })));
const WorkspaceCopilotDrawer = lazy(() => import('./components/WorkspaceCopilotDrawer').then((m) => ({ default: m.WorkspaceCopilotDrawer })));

function ViewLoadingFallback() {
  return (
    <div className="h-full w-full flex items-center justify-center p-8 text-slate-400 text-xs">
      <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-slate-900/70 border border-slate-800/80">
        <RefreshCw className="w-3.5 h-3.5 text-indigo-400 animate-spin" />
        <span>Loading...</span>
      </div>
    </div>
  );
}

function NavIcon({ name, className = 'w-4 h-4 shrink-0' }: { name: string; className?: string }) {
  if (name === 'message-square') return <MessageSquare className={className} />;
  if (name === 'stamp') return <Stamp className={className} />;
  if (name === 'users') return <Users className={className} />;
  if (name === 'video') return <Video className={className} />;
  if (name === 'phone') return <Phone className={className} />;
  if (name === 'check-square') return <CheckSquare className={className} />;
  if (name === 'book-open') return <BookOpen className={className} />;
  if (name === 'webhook') return <Webhook className={className} />;
  if (name === 'bot') return <Bot className={className} />;
  if (name === 'workflow') return <Workflow className={className} />;
  if (name === 'calendar') return <Calendar className={className} />;
  if (name === 'mail') return <Mail className={className} />;
  if (name === 'table-2') return <Table2 className={className} />;
  if (name === 'mic') return <Mic className={className} />;
  if (name === 'sparkles') return <Sparkles className={className} />;
  return <Puzzle className={className} />;
}

function ThemeModeIcon({ theme }: { theme: string }) {
  if (theme === 'light') return <Sun className="w-3.5 h-3.5 text-amber-400" />;
  if (theme === 'warm') return <Sunset className="w-3.5 h-3.5 text-amber-500" />;
  if (theme === 'ocean') return <Waves className="w-3.5 h-3.5 text-sky-400" />;
  return <Moon className="w-3.5 h-3.5 text-indigo-400" />;
}

function detectInitialRoute(): string {
  if (typeof window === 'undefined') return '/home';
  const path = window.location.pathname || '/';
  const search = window.location.search || '';
  if (path === '/' || path === '/index.html') return '/home';
  const knownPrefixes = [
    '/home',
    '/im',
    '/docs',
    '/calendar',
    '/mail',
    '/oa',
    '/rtc-p2p',
    '/tytalk',
    '/openclaw',
    '/automation',
    '/org',
    '/integrations',
    '/harness',
    '/plugins',
    '/settings',
    '/custom/',
  ];
  if (knownPrefixes.some((p) => path === p || path.startsWith(`${p}/`) || (p.endsWith('/') && path.startsWith(p)))) {
    return `${path}${search}`;
  }
  return '/home';
}

function detectPublicShareToken(): string | null {
  if (typeof window === 'undefined') return null;
  const m = /^\/share\/doc\/([^/?#]+)/.exec(window.location.pathname);
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}

function detectPublicMeetingToken(): string | null {
  if (typeof window === 'undefined') return null;
  const m = /^\/meet\/([^/?#]+)/.exec(window.location.pathname);
  return m?.[1] ? decodeURIComponent(m[1]) : null;
}

export function App() {
  useEffect(() => {
    const cleanupShell = initNativeDesktopShell();
    let timer: number | undefined;
    if (isTauriDesktop() || isAndroidInAppUpdater()) {
      timer = window.setTimeout(() => {
        void checkForClientUpdates({ silent: true });
      }, 1200);
    }
    const onVisChange = () => {
      if (document.visibilityState === 'visible') {
        void resumePendingAndroidInstallIfAllowed();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      cleanupShell();
      document.removeEventListener('visibilitychange', onVisChange);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, []);

  const publicShareToken = detectPublicShareToken();
  if (publicShareToken) {
    return (
      <>
        <Suspense fallback={<ViewLoadingFallback />}>
          <PublicSharedDocView token={publicShareToken} />
        </Suspense>
        <DesktopUpdateBanner />
      </>
    );
  }

  const publicMeetingToken = detectPublicMeetingToken();
  if (publicMeetingToken) {
    return (
      <Suspense fallback={<ViewLoadingFallback />}>
        <PublicMeetingJoinView token={publicMeetingToken} />
      </Suspense>
    );
  }

  return (
    <>
      <AuthenticatedWorkspaceApp />
      <DesktopUpdateBanner />
    </>
  );
}

function normalizeBootstrapData(raw: BootstrapData | null): BootstrapData | null {
  if (!raw || typeof raw !== 'object') return null;
  const principal = raw.principal
    ? {
        ...raw.principal,
        roles: Array.isArray(raw.principal.roles) ? raw.principal.roles : [],
        permissions: Array.isArray(raw.principal.permissions) ? raw.principal.permissions : [],
      }
    : null;
  return {
    ...raw,
    principal,
    workspaces: Array.isArray(raw.workspaces) ? raw.workspaces : [],
    activeWorkspace: raw.activeWorkspace ?? null,
    canCreateWorkspace: Boolean(raw.canCreateWorkspace),
    allowMemberCreateWorkspace: Boolean(raw.allowMemberCreateWorkspace),
    navItems: Array.isArray(raw.navItems) ? raw.navItems : [],
    slots: raw.slots && typeof raw.slots === 'object' ? raw.slots : {},
    declaredPermissions: Array.isArray(raw.declaredPermissions) ? raw.declaredPermissions : [],
    plugins: Array.isArray(raw.plugins) ? raw.plugins : [],
    capabilities: Array.isArray(raw.capabilities) ? raw.capabilities : [],
    models: Array.isArray(raw.models) ? raw.models : [],
    pendingApprovals: Array.isArray(raw.pendingApprovals) ? raw.pendingApprovals : [],
    tools: Array.isArray(raw.tools) ? raw.tools : [],
  };
}

function AuthenticatedWorkspaceApp() {
  const { locale, toggleLocale, l, localizeNavLabel, localizeText } = useI18n();
  const { effectiveTheme, cycleQuickTheme } = useTheme();
  const desktopUpdater = useDesktopUpdater();
  const macDesktop = isMacDesktop();
  const hasDesktopUpdateBadge =
    desktopUpdater.supported &&
    (desktopUpdater.status === 'available' || desktopUpdater.status === 'ready-to-relaunch');
  const [bootstrap, setBootstrap] = useState<BootstrapData | null>(() =>
    requiresServerOnboarding() ? null : normalizeBootstrapData(readHotCache<BootstrapData>('bootstrap'))
  );
  const {
    pinnedItems: pinnedNavItems,
    moreWorkspaceItems,
    adminPluginItems,
    isCustomized: navPinsCustomized,
    isPinned: isNavPinned,
    togglePin: toggleNavPin,
    resetPins: resetNavPins,
    activeRtcRoute,
  } = useCategorizedNavigation(bootstrap);
  const [serverGateOpen, setServerGateOpen] = useState<boolean>(() => requiresServerOnboarding());
  const [connectionError, setConnectionError] = useState<string>('');
  const [serverGeneration, setServerGeneration] = useState<number>(0);
  const [route, setRoute] = useState<string>(() => detectInitialRoute());
  const routeRef = useRef(route);
  routeRef.current = route;
  const [mountedTabs, setMountedTabs] = useState<Record<string, boolean>>(() => {
    const initial = detectInitialRoute().split('?')[0] ?? '/home';
    return { [initial]: true };
  });
  // Sleek slim icon rail by default on desktop (more workspace for IM/Docs/Sheets); expandable with ⌘B
  const [sidebarExpanded, setSidebarExpanded] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('nebulaloom_sidebar_expanded_v1') === '1';
    } catch {
      return false;
    }
  });
  const toggleSidebarExpanded = () => {
    setSidebarExpanded((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('nebulaloom_sidebar_expanded_v1', next ? '1' : '0');
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
    setAppsLauncherOpen(false);
  };
  const [sidebarMoreOpen, setSidebarMoreOpen] = useState(false);
  const [sidebarAdminOpen, setSidebarAdminOpen] = useState(false);
  const [appsLauncherOpen, setAppsLauncherOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [realtimeTick, setRealtimeTick] = useState(0);
  const [lastRealtimeEvent, setLastRealtimeEvent] = useState<{
    topic: string;
    payload: unknown;
    seq: number;
  } | null>(null);
  const realtimeSeqRef = useRef(0);
  const realtimeTickTimerRef = useRef<number | null>(null);
  const scheduleCoarseRealtimeTick = () => {
    if (realtimeTickTimerRef.current !== null) return;
    realtimeTickTimerRef.current = window.setTimeout(() => {
      realtimeTickTimerRef.current = null;
      setRealtimeTick((t) => t + 1);
    }, 240);
  };
  const mountedTabsRef = useRef(mountedTabs);
  mountedTabsRef.current = mountedTabs;
  const unreadRefreshTimerRef = useRef<number | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [compatBannerDismissed, setCompatBannerDismissed] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [imUnreadTotal, setImUnreadTotal] = useState(0);
  const [activeTytalkSession, setActiveTytalkSession] = useState<TytalkJoinSession | null>(null);
  const [activeP2pSession, setActiveP2pSession] = useState<P2pJoinSession | null>(null);
  const [incomingCall, setIncomingCall] = useState<IncomingCallInvite | null>(null);
  const [toast, setToast] = useState<{ msg: string; tone: 'info' | 'error' } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [rtStatus, setRtStatus] = useState<RealtimeStatusSnapshot>(() => getRealtimeStatus());
  const [showConnPill, setShowConnPill] = useState(false);
  const [connDiagOpen, setConnDiagOpen] = useState(false);
  const [quickCreateOpen, setQuickCreateOpen] = useState(false);
  const [startingQuickMeeting, setStartingQuickMeeting] = useState(false);
  const lastAndroidBackPressRef = useRef(0);

  const handleQuickStartTytalkMeeting = async () => {
    if (startingQuickMeeting) return;
    setQuickCreateOpen(false);
    setStartingQuickMeeting(true);
    try {
      const res = await invokePluginAction<{ session: TytalkJoinSession }>(
        'official.rtc-tytalk',
        'start_meeting',
        { channelId: null }
      );
      if (res.result?.session) {
        setActiveTytalkSession(res.result.session);
        showToast(
          l('TyTalk 会议已创建，点击顶部「分享 / 二维码」即可邀请外部 Chrome 入会', 'TyTalk meeting started — tap Share / QR to invite guests')
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
      navigateTo('/tytalk');
    } finally {
      setStartingQuickMeeting(false);
    }
  };

  const handleConnPillClick = () => {
    setConnDiagOpen(true);
    void forceReconnectRealtime().then((res) => {
      if (res.ok) {
        showToast(res.message);
        void loadBootstrap();
      } else if (res.message) {
        showToast(res.message, 'error');
      }
    });
  };

  useEffect(() => {
    return subscribeRealtimeStatus((snap) => setRtStatus(snap));
  }, []);

  // Only show the subtle connection pill if disconnected/degraded for >2.5s (avoids brief flicker on normal switches)
  useEffect(() => {
    const degraded =
      rtStatus.checking ||
      rtStatus.state === 'reconnecting' ||
      rtStatus.state === 'degraded_http' ||
      rtStatus.state === 'offline';
    if (!degraded) {
      setShowConnPill(false);
      return;
    }
    const delay = rtStatus.state === 'offline' || rtStatus.checking ? 400 : 2500;
    const t = window.setTimeout(() => setShowConnPill(true), delay);
    return () => window.clearTimeout(t);
  }, [rtStatus.state, rtStatus.checking]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setCopilotOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        setRoute('/settings');
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleSidebarExpanded();
      } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && ['1', '2', '3', '4', '5'].includes(e.key)) {
        const routeMap: Record<string, string> = {
          '1': '/home',
          '2': '/im',
          '3': '/docs',
          '4': '/tytalk',
          '5': '/harness',
        };
        const target = routeMap[e.key];
        if (target) {
          e.preventDefault();
          if (target === '/home' || target === '/im' || target === '/docs') {
            setMountedTabs((prev) => (prev[target] ? prev : { ...prev, [target]: true }));
          }
          setRoute(target);
        }
      } else if (e.key === 'Escape') {
        setSearchOpen(false);
        setCopilotOpen(false);
        setNotifOpen(false);
        setWorkspaceModalOpen(false);
        setMobileDrawerOpen(false);
        setAppsLauncherOpen(false);
        setProfileMenuOpen(false);
        setQuickCreateOpen(false);
        setConnDiagOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const showToast = (msg: string, tone: 'info' | 'error' = 'info') => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ msg, tone });
    toastTimerRef.current = window.setTimeout(
      () => {
        setToast((cur) => (cur?.msg === msg ? null : cur));
        toastTimerRef.current = null;
      },
      tone === 'error' ? 6000 : 4000
    );
  };

  const refreshImUnreadTotal = async () => {
    try {
      const res = await invokePluginAction<{ totalUnreadCount?: number }>(
        'official.im',
        'list_channels'
      );
      if (typeof res.result.totalUnreadCount === 'number') {
        setImUnreadTotal(res.result.totalUnreadCount);
      }
    } catch {
      // IM plugin may be disabled or user lacks permission
    }
  };

  const scheduleUnreadRefresh = () => {
    // Once ImView is mounted (keep-alive), it tracks unread counts incrementally in 0ms without HTTP polling
    if (mountedTabsRef.current['/im']) return;
    if (unreadRefreshTimerRef.current !== null) return;
    unreadRefreshTimerRef.current = window.setTimeout(() => {
      unreadRefreshTimerRef.current = null;
      void refreshImUnreadTotal();
    }, 1200);
  };

  const refreshPendingIncomingCalls = async (enabledIds?: Set<string>) => {
    const pluginsToCheck = ['official.rtc-p2p', 'official.rtc-tytalk'].filter(
      (id) => !enabledIds || enabledIds.has(id)
    );
    for (const pid of pluginsToCheck) {
      try {
        const res = await invokePluginAction<{ invites?: IncomingCallInvite[] }>(
          pid,
          'list_pending_incoming_calls'
        );
        const first = res.result.invites?.[0] ?? null;
        if (first) {
          setIncomingCall((cur) =>
            cur ?? { ...first, providerPluginId: first.providerPluginId || pid }
          );
          return;
        }
      } catch {
        // RTC plugin may be disabled
      }
    }
  };

  const loadBootstrap = async () => {
    if (requiresServerOnboarding()) {
      setBootstrap(null);
      setServerGateOpen(true);
      return;
    }
    try {
      setConnectionError('');
      const rawData = await apiRequest<BootstrapData>('/api/bootstrap');
      const data = normalizeBootstrapData(rawData);
      if (!data) {
        throw new Error(
          l(
            '服务器返回了空的初始化配置，请检查服务器地址是否正确',
            'Server returned an empty bootstrap payload. Please check the server URL.'
          )
        );
      }
      if (data.principal?.workspaceId) {
        setActiveCacheWorkspaceId(data.principal.workspaceId);
      }
      setServerClientUpdateBaseUrl(data.clientUpdateBaseUrl ?? null);
      setBootstrap(data);
      writeHotCache('bootstrap', data);
      setRoute((cur) => {
        const base = cur.split('?')[0] ?? cur;
        if (base === '/home' || base === '/harness' || base === '/plugins' || base === '/settings') {
          return cur;
        }
        const exists = data.navItems.some((n) => n.route === base);
        return exists ? cur : '/home';
      });
      if (data.principal) {
        if (data.plugins.some((p) => p.manifest.id === 'official.im' && p.status === 'enabled')) {
          void refreshImUnreadTotal();
        }
        const enabledSet = new Set(
          data.plugins.filter((p) => p.status === 'enabled').map((p) => p.manifest.id)
        );
        if (enabledSet.has('official.rtc-p2p') || enabledSet.has('official.rtc-tytalk')) {
          void refreshPendingIncomingCalls(enabledSet);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setConnectionError(msg);
      if (!bootstrap) {
        setServerGateOpen(true);
      } else {
        showToast(msg, 'error');
      }
    }
  };

  const handleWorkspaceSwitched = (nextWorkspaceId: string, toastMessage?: string) => {
    setActiveCacheWorkspaceId(nextWorkspaceId);
    setNotifications([]);
    setImUnreadTotal(0);
    setLastRealtimeEvent(null);
    setActiveTytalkSession(null);
    setActiveP2pSession(null);
    setIncomingCall(null);
    setMountedTabs({ '/home': true });
    setRoute('/home');
    setServerGeneration((g) => g + 1);
    if (toastMessage) {
      showToast(toastMessage);
    }
  };

  useEffect(() => {
    if (!serverGateOpen) {
      void loadBootstrap();
    }
  }, [serverGeneration, serverGateOpen]);

  useEffect(() => {
    if (!bootstrap?.principal) return;
    const currentUserId = bootstrap.principal.id;
    // Defer native Android FGS startup slightly so the post-login workspace paints first frame cleanly
    const bgSyncTimer = window.setTimeout(() => {
      void syncNativeBackgroundPushSession({
        userId: currentUserId,
        instanceId: bootstrap.instanceFingerprint,
        lastEventSeq: getRealtimeStatus().lastEventSeq,
      });
      void ensureAndroidNotificationPermissionOnce();
    }, 1200);
    const unsubscribeNativeActions = subscribeNativePushActions((action) => {
      if (action.type === 'open_route' && action.route) {
        const base = action.route.split('?')[0] ?? '/home';
        if (base === '/home' || base === '/im' || base === '/docs') {
          setMountedTabs((prev) => (prev[base] ? prev : { ...prev, [base]: true }));
        }
        setRoute(action.route);
        return;
      }
      if (action.type === 'answer_call' && action.invite?.inviteId) {
        const inv = action.invite as IncomingCallInvite;
        const targetPlugin = inv.providerPluginId || 'official.rtc-tytalk';
        setIncomingCall(null);
        void invokePluginAction<{ accepted: boolean; session?: TytalkJoinSession | P2pJoinSession }>(
          targetPlugin,
          'respond_call',
          {
            inviteId: inv.inviteId,
            meetingId: inv.meetingId,
            decision: 'accept',
          }
        )
          .then((res) => {
            if (res.result.accepted && res.result.session) {
              if (targetPlugin === 'official.rtc-p2p') {
                setActiveP2pSession({
                  ...(res.result.session as P2pJoinSession),
                  joinSource: 'callee_accept',
                  initialMic: 'on',
                  initialCamera: inv.callType === 'video' && inv.mode !== 'meeting' ? 'on' : 'off',
                });
              } else {
                setActiveTytalkSession({
                  ...(res.result.session as TytalkJoinSession),
                  joinSource: 'callee_accept',
                  initialMic: 'on',
                  initialCamera: inv.callType === 'video' && inv.mode !== 'meeting' ? 'on' : 'off',
                });
              }
            }
          })
          .catch((err) => {
            showToast(err instanceof Error ? err.message : String(err), 'error');
          });
      }
    });
    return () => {
      window.clearTimeout(bgSyncTimer);
      unsubscribeNativeActions();
    };
  }, [bootstrap?.principal?.id, bootstrap?.instanceFingerprint, serverGeneration]);

  useEffect(() => {
    if (!bootstrap?.principal) return;
    const currentUserId = bootstrap.principal.id;
    const disconnect = connectRealtime((ev) => {
      // Ignore internal transport control frames
      if (
        ev.topic === 'ws.pong' ||
        ev.topic === 'ws.connected' ||
        ev.topic === 'ws.replay' ||
        ev.topic === 'ws.resync_required'
      ) {
        return;
      }

      if (ev.topic === 'kernel.plugin.changed') {
        void loadBootstrap();
      } else {
        const nextSeq = ++realtimeSeqRef.current;
        setLastRealtimeEvent({ topic: ev.topic, payload: ev.payload, seq: nextSeq });
        // Only increment coarse-grained realtimeTick for events that actually require non-incremental views to resync;
        // fine-grained IM/Docs/Presence events are patched incrementally in-place with ZERO HTTP refetch storms!
        if (
          ev.topic === 'ws.reconnected' ||
          ev.topic === 'oa.approval' ||
          ev.topic === 'tasks.updated' ||
          ev.topic === 'docs.updated' ||
          ev.topic === 'rtc.tytalk.started' ||
          ev.topic === 'rtc.tytalk.ended' ||
          ev.topic === 'rtc.p2p.started' ||
          ev.topic === 'rtc.p2p.ended' ||
          ev.topic === 'automation.run.updated' ||
          ev.topic === 'base.updated' ||
          ev.topic === 'calendar.updated' ||
          ev.topic === 'minutes.updated' ||
          ev.topic === 'mail.updated' ||
          ev.topic === 'openclaw.bot.status'
        ) {
          scheduleCoarseRealtimeTick();
        }
      }

      const p = (ev.payload ?? {}) as Record<string, unknown>;

      // Handle global incoming/cancelled/missed call ringing events on ANY page
      if (ev.topic === 'rtc.call.incoming' && p.inviteId && p.calleeId === currentUserId) {
        setActiveTytalkSession((curSession) => {
          if (curSession && curSession.meetingId === p.meetingId) {
            return curSession;
          }
          setIncomingCall(p as unknown as IncomingCallInvite);
          return curSession;
        });
      } else if (
        ev.topic === 'rtc.call.cancelled' ||
        ev.topic === 'rtc.call.missed' ||
        ev.topic === 'rtc.call.answered' ||
        ev.topic === 'rtc.call.declined'
      ) {
        setIncomingCall((cur) =>
          cur && (cur.inviteId === p.inviteId || cur.meetingId === p.meetingId) ? null : cur
        );
      } else if (ev.topic === 'rtc.tytalk.ended' || ev.topic === 'rtc.p2p.ended') {
        const endedMeetingId = p.id ?? p.meetingId;
        setIncomingCall((cur) => (cur && cur.meetingId === endedMeetingId ? null : cur));
        const reason = typeof p.endReason === 'string' ? p.endReason : undefined;
        const endMsg =
          reason === 'peer_left'
            ? locale === 'en'
              ? 'Peer left — call ended'
              : '对方已离开，通话已结束'
            : reason === 'call_declined'
              ? locale === 'en'
                ? 'Call declined'
                : '对方已拒绝接听'
              : reason === 'call_missed'
                ? locale === 'en'
                  ? 'No answer — call ended'
                  : '对方暂未接听，通话已结束'
                : reason === 'all_left'
                  ? locale === 'en'
                    ? 'All participants left — meeting ended'
                    : '所有成员已离开，会议已自动结束'
                  : reason === 'creator_ended'
                    ? locale === 'en'
                      ? 'Host ended the meeting'
                      : '主持人已结束会议'
                    : locale === 'en'
                      ? 'Call / meeting ended'
                      : '通话或会议已结束';
        if (ev.topic === 'rtc.p2p.ended') {
          setActiveP2pSession((cur) => {
            if (cur && (cur.meetingId === endedMeetingId || cur.roomId === p.roomId)) {
              showToast(endMsg);
              return null;
            }
            return cur;
          });
        } else {
          setActiveTytalkSession((cur) => {
            if (cur && (cur.meetingId === endedMeetingId || cur.roomId === p.roomId)) {
              showToast(endMsg);
              return null;
            }
            return cur;
          });
        }
      } else if (ev.topic === 'ws.reconnected') {
        void refreshPendingIncomingCalls();
        scheduleUnreadRefresh();
      } else if (
        ev.topic === 'im.message.created' ||
        ev.topic === 'im.messages.read' ||
        ev.topic === 'im.message.updated'
      ) {
        if (ev.topic === 'im.message.created' && p.senderId && p.senderId !== currentUserId && !mountedTabsRef.current['/im']) {
          setImUnreadTotal((n) => n + 1);
        }
        scheduleUnreadRefresh();
      }

      // Feed notable real-time events into Notification Center
      if (
        ev.topic !== 'docs.presence' &&
        ev.topic !== 'docs.live_patch' &&
        ev.topic !== 'ws.connected' &&
        ev.topic !== 'ws.reconnected' &&
        ev.topic !== 'ws.pong' &&
        ev.topic !== 'rtc.tytalk.participants' &&
        ev.topic !== 'rtc.tytalk.roster' &&
        ev.topic !== 'rtc.tytalk.media_state' &&
        ev.topic !== 'rtc.tytalk.network' &&
        ev.topic !== 'rtc.p2p.signal' &&
        ev.topic !== 'rtc.p2p.peer_joined' &&
        ev.topic !== 'rtc.p2p.peer_left' &&
        ev.topic !== 'rtc.p2p.roster' &&
        ev.topic !== 'rtc.p2p.media_state' &&
        ev.topic !== 'rtc.p2p.network' &&
        ev.topic !== 'rtc.meeting.file_shared' &&
        ev.topic !== 'rtc.meeting.file_removed' &&
        ev.topic !== 'rtc.meeting.stage_doc_changed' &&
        ev.topic !== 'rtc.meeting.stage_doc_sync' &&
        ev.topic !== 'im.messages.read' &&
        ev.topic !== 'im.settings.updated' &&
        ev.topic !== 'im.bot.status' &&
        ev.topic !== 'openclaw.bot.status' &&
        ev.topic !== 'rtc.call.invited'
      ) {
        let title = ev.topic;
        let body = '';
        let targetRoute = '/home';
        if (ev.topic === 'im.message.created' || ev.topic === 'im.message') {
          title = locale === 'en' ? 'New Team Message' : '收到新的群聊/私聊消息';
          body = `${String(p.senderName ?? '')}${p.text ? `: ${String(p.text)}` : ''}`.trim();
          targetRoute = '/im';
        } else if (ev.topic === 'im.card.updated') {
          title = locale === 'en' ? 'Chat Card Updated' : '会话卡片状态已更新';
          const card = p.card as { header?: { title?: string; badge?: string } } | undefined;
          body = [card?.header?.title, card?.header?.badge].filter(Boolean).join(' · ');
          targetRoute = '/im';
        } else if (ev.topic === 'rtc.call.incoming') {
          title = locale === 'en' ? 'Incoming Call' : '收到语音/视频通话呼叫';
          body = `${String(p.inviterName ?? '')} · ${String(p.roomName ?? '')}`;
          targetRoute = p.channelId ? '/im' : '/tytalk';
        } else if (ev.topic === 'rtc.tytalk.ended' || ev.topic === 'rtc.p2p.ended') {
          title = locale === 'en' ? 'Call / Meeting Ended' : '通话或会议已结束';
          body = String(p.roomName ?? '');
          targetRoute = p.channelId
            ? '/im'
            : ev.topic === 'rtc.p2p.ended'
              ? '/rtc-p2p'
              : '/tytalk';
        } else if (ev.topic === 'oa.approval') {
          title = locale === 'en' ? 'Approval Workflow Update' : 'OA 审批状态更新';
          body = String(p.title ?? p.approvalId ?? '');
          targetRoute = '/oa';
        } else if (ev.topic === 'tasks.updated') {
          title = locale === 'en' ? 'Task Board Updated' : '协同待办看板有更新';
          body = `${String(p.action ?? 'update')} · ${String(p.taskId ?? '')}`;
          targetRoute = '/tasks';
        } else if (ev.topic === 'docs.comment' || ev.topic === 'docs.updated') {
          title = locale === 'en' ? 'Knowledge Base Activity' : '知识库文档协同动态';
          body = `${String(p.action ?? 'update')} · ${String(p.docId ?? '')}`;
          targetRoute = p.docId ? `/docs?doc=${encodeURIComponent(String(p.docId))}` : '/docs';
        } else if (ev.topic === 'rtc.tytalk.started') {
          title = locale === 'en' ? 'Meeting Started' : '新的视频会议已发起';
          body = String(p.roomName ?? '');
          targetRoute = '/tytalk';
        } else if (ev.topic === 'kernel.plugin.changed') {
          title = locale === 'en' ? 'Plugin Lifecycle Changed' : '插件运行状态变更';
          body = `${String(p.pluginId ?? '')} → ${String(p.status ?? '')}`;
          targetRoute = '/plugins';
        }
        setNotifications((prev) => [
          {
            id: `ntf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            topic: ev.topic,
            title,
            body,
            route: targetRoute,
            read: false,
            timestamp: new Date().toISOString(),
          },
          ...prev.slice(0, 49),
        ]);
        const isStaleReplay =
          Boolean(ev.replayed) &&
          typeof ev.timestamp === 'string' &&
          Date.now() - Date.parse(ev.timestamp) > 45_000;
        if (
          !isStaleReplay &&
          ((ev.topic === 'im.message.created' && p.senderId !== currentUserId) ||
            ev.topic === 'rtc.call.incoming' ||
            ev.topic === 'oa.approval')
        ) {
          const onChatView = (routeRef.current.split('?')[0] ?? '') === '/im';
          const isIncomingMessage = ev.topic === 'im.message.created';
          const notifTitle = isIncomingMessage
            ? String(p.senderName || title)
            : title;
          const notifBody = isIncomingMessage
            ? String(p.text || (locale === 'en' ? '[New message]' : '[收到一条新消息/卡片]'))
            : body;
          void notifyDesktopActivity({
            title: notifTitle,
            body: notifBody,
            route: targetRoute,
            channelId: typeof p.channelId === 'string' ? p.channelId : undefined,
            urgent: ev.topic === 'rtc.call.incoming',
            allowForeground: isIncomingMessage ? !onChatView : ev.topic === 'oa.approval',
          });
        }
      }
    }, { userId: currentUserId });
    return disconnect;
  }, [bootstrap?.principal?.id, locale, serverGeneration]);

  // Idle-prefetch the 4 core daily-driver route chunks right after first paint so tab switching feels 0ms-instant!
  useEffect(() => {
    if (!bootstrap?.principal) return;
    const warm = () => {
      void loadImView();
      void loadTytalkView();
      void loadTasksView();
      void loadDocsView();
    };
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
      .requestIdleCallback;
    if (typeof ric === 'function') {
      const id = ric(warm, { timeout: 2000 });
      return () => {
        (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(id);
      };
    }
    const t = window.setTimeout(warm, 900);
    return () => window.clearTimeout(t);
  }, [bootstrap?.principal?.id]);

  // Native Android hardware/gesture Back Button handler: closes overlays -> pops mobile chat -> returns Home -> double-back minimize
  const androidBackHandlerRef = useRef<() => void>(() => {});
  androidBackHandlerRef.current = () => {
    if (quickCreateOpen) { setQuickCreateOpen(false); return; }
    if (connDiagOpen) { setConnDiagOpen(false); return; }
    if (searchOpen) { setSearchOpen(false); return; }
    if (copilotOpen) { setCopilotOpen(false); return; }
    if (notifOpen) { setNotifOpen(false); return; }
    if (workspaceModalOpen) { setWorkspaceModalOpen(false); return; }
    if (mobileDrawerOpen) { setMobileDrawerOpen(false); return; }
    if (appsLauncherOpen) { setAppsLauncherOpen(false); return; }
    if (profileMenuOpen) { setProfileMenuOpen(false); return; }

    const backEv = new CustomEvent('nebulaloom:android-back', { cancelable: true });
    window.dispatchEvent(backEv);
    if (backEv.defaultPrevented) return;

    const currentBase = routeRef.current.split('?')[0] ?? '/home';
    if (currentBase !== '/home') {
      setRoute('/home');
      return;
    }
    const now = Date.now();
    if (now - lastAndroidBackPressRef.current < 2000) {
      const w = window as Window & {
        Capacitor?: { Plugins?: { App?: { minimizeApp?: () => Promise<void>; exitApp?: () => void } } };
      };
      if (w.Capacitor?.Plugins?.App?.minimizeApp) {
        void w.Capacitor.Plugins.App.minimizeApp().catch(() => {});
      } else {
        w.Capacitor?.Plugins?.App?.exitApp?.();
      }
      return;
    }
    lastAndroidBackPressRef.current = now;
    showToast(l('再按一次返回桌面', 'Press back again to minimize'));
  };

  useEffect(() => {
    let disposed = false;
    let removeHandle: (() => void) | null = null;
    try {
      const w = window as Window & {
        Capacitor?: {
          isNativePlatform?: () => boolean;
          Plugins?: {
            App?: {
              addListener?: (
                eventName: 'backButton',
                cb: () => void
              ) => Promise<{ remove: () => void }> | { remove: () => void };
            };
          };
        };
      };
      const appPlugin = w.Capacitor?.isNativePlatform?.() ? w.Capacitor.Plugins?.App : undefined;
      if (appPlugin?.addListener) {
        const res = appPlugin.addListener('backButton', () => androidBackHandlerRef.current());
        if (res && typeof (res as { remove?: unknown }).remove === 'function') {
          removeHandle = () => (res as { remove: () => void }).remove();
        } else if (res && typeof (res as Promise<{ remove: () => void }>).then === 'function') {
          void (res as Promise<{ remove: () => void }>)
            .then((resolved) => {
              if (disposed) resolved?.remove?.();
              else removeHandle = () => resolved?.remove?.();
            })
            .catch(() => {});
        }
      }
    } catch {
      // ignore non-Capacitor platforms
    }
    return () => {
      disposed = true;
      removeHandle?.();
    };
  }, []);

  useEffect(() => {
    void syncDesktopWindowTheme(effectiveTheme);
  }, [effectiveTheme]);

  useEffect(() => {
    const baseRoute = route.split('?')[0] ?? '/home';
    const section =
      baseRoute === '/home'
        ? l('工作台', 'Workbench')
        : baseRoute === '/harness'
          ? 'AI Studio'
          : baseRoute === '/plugins'
            ? l('插件与安全', 'Plugins')
            : baseRoute === '/settings'
              ? l('偏好设置', 'Settings')
              : (() => {
                  const found = bootstrap?.navItems.find((n) => n.route === baseRoute);
                  return found ? localizeNavLabel(found.id, found.label) : 'NebulaLoom';
                })();
    void syncDesktopWindowBadgeAndTitle({ sectionTitle: section, unreadCount: imUnreadTotal });
  }, [route, bootstrap?.navItems, imUnreadTotal, locale]);

  const activeServerProfile = getActiveServerProfile();
  const activeServerUrl = getActiveServerUrl();
  const nativeClient = isNativeClient();

  if (serverGateOpen) {
    return (
      <ServerConnectionGate
        reason={connectionError || undefined}
        canDismiss={Boolean(bootstrap && (!nativeClient || activeServerUrl))}
        onConnected={() => {
          void stopNativeBackgroundPushSession();
          clearClientCache();
          setConnectionError('');
          setBootstrap(null);
          setRoute('/home');
          setMountedTabs({ '/home': true });
          setNotifications([]);
          setImUnreadTotal(0);
          setActiveTytalkSession(null);
          setActiveP2pSession(null);
          setIncomingCall(null);
          setServerGateOpen(false);
          setServerGeneration((g) => g + 1);
        }}
        onCancel={() => setServerGateOpen(false)}
      />
    );
  }

  if (!bootstrap) {
    return (
      <div className="min-h-[100dvh] bg-slate-950 flex flex-col items-center justify-center gap-4 p-6 text-slate-400 text-sm safe-pt safe-pb">
        <NebulaLoomLogo size={48} className="animate-pulse" />
        <div>{l('正在连接 NebulaLoom 微内核...', 'Connecting to NebulaLoom Microkernel...')}</div>
        {activeServerUrl && (
          <div className="text-xs font-mono text-slate-500">{activeServerUrl}</div>
        )}
        <button
          type="button"
          onClick={() => setServerGateOpen(true)}
          className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-indigo-300 cursor-pointer"
        >
          {l('切换服务器地址', 'Switch Server')}
        </button>
        <div className="w-full max-w-sm pt-2">
          <ClientUpdateStrip />
        </div>
      </div>
    );
  }

  if (bootstrap.authMode === 'multi-user' && !bootstrap.principal) {
    return (
      <AuthGate
        requiresSetupAdmin={bootstrap.requiresSetupAdmin}
        publicSignupEnabled={Boolean(bootstrap.publicSignupEnabled)}
        guestQuickTryEnabled={Boolean(bootstrap.guestQuickTryEnabled)}
        demoBanner={bootstrap.demoBanner ? localizeText(bootstrap.demoBanner) : null}
        onAuthenticated={() => void loadBootstrap()}
        onSwitchServer={() => setServerGateOpen(true)}
      />
    );
  }

  const handleLogout = async () => {
    setProfileMenuOpen(false);
    void stopNativeBackgroundPushSession();
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore offline logout error and clear local token
    } finally {
      setActiveServerToken(null);
      clearClientCache();
      setMountedTabs({ '/home': true });
    }
    await loadBootstrap();
  };

  const navigateTo = (nextRoute: string) => {
    const base = nextRoute.split('?')[0] ?? '/home';
    if (base === '/home' || base === '/im' || base === '/docs') {
      setMountedTabs((prev) => (prev[base] ? prev : { ...prev, [base]: true }));
    }
    setRoute(nextRoute);
    setMobileDrawerOpen(false);
    setAppsLauncherOpen(false);
    setProfileMenuOpen(false);
  };

  const [routePath, routeQuery] = route.split('?');
  const routeParams = new URLSearchParams(routeQuery ?? '');
  const isCustomRoute = (routePath ?? '').startsWith('/custom/');
  const customPluginId = isCustomRoute ? (routePath ?? '').slice('/custom/'.length) : '';
  const unreadNotifCount = notifications.filter((n) => !n.read).length;

  const currentNavTitle = (() => {
    if (routePath === '/home') return l('工作台', 'Workbench');
    if (routePath === '/harness') return 'AI Harness / Studio';
    if (routePath === '/plugins') return l('插件与安全中心', 'Plugins & Security');
    if (routePath === '/settings') return l('外观与偏好设置', 'Themes & Settings');
    const found = bootstrap.navItems.find((n) => n.route === routePath);
    return found ? localizeNavLabel(found.id, found.label) : 'NebulaLoom';
  })();

  const isMoreWorkspaceActive = moreWorkspaceItems.some((item) => item.route === routePath);
  const isAdminRouteActive =
    ADMIN_DEV_ROUTES.has(routePath ?? '') ||
    adminPluginItems.some((item) => item.route === routePath);
  const isOverflowRouteActive = isMoreWorkspaceActive || isAdminRouteActive;

  const shortRailLabel = (itemId: string, routeVal: string, fallback: string) => {
    if (routeVal === '/im') return l('消息', 'Chat');
    if (routeVal === '/docs') return l('文档', 'Docs');
    if (routeVal === '/tasks') return l('待办', 'Tasks');
    if (routeVal === '/calendar') return l('日历', 'Cal');
    if (routeVal === '/tytalk') return 'TyTalk';
    if (routeVal === '/rtc-p2p') return 'P2P';
    if (routeVal === '/base') return l('表格', 'Base');
    if (routeVal === '/minutes') return l('纪要', 'Notes');
    if (routeVal === '/oa') return l('审批', 'OA');
    if (routeVal === '/mail') return l('邮箱', 'Mail');
    if (routeVal === '/automation') return l('自动', 'Flow');
    return localizeNavLabel(itemId, fallback).slice(0, 4);
  };

  const displaySidebarLabel = (item: { id: string; route: string; label: string }) => {
    if (item.route === '/tytalk') {
      return localizeNavLabel(item.id, item.label);
    }
    if (item.route === activeRtcRoute && isNavPinned(item.route)) {
      return l('会议', 'Meetings');
    }
    return localizeNavLabel(item.id, item.label);
  };

  const hasImNav = bootstrap.navItems.some((n) => n.route === '/im');
  const hasDocsNav = bootstrap.navItems.some((n) => n.route === '/docs');
  const hasTasksNav = bootstrap.navItems.some((n) => n.route === '/tasks');
  const mobileQuickTabs: Array<{
    route: string;
    label: string;
    icon: 'home' | 'im' | 'docs' | 'tasks' | 'more';
    badge?: number;
  }> = [
    { route: '/home', label: l('工作台', 'Home'), icon: 'home' },
    ...(hasImNav
      ? [{ route: '/im', label: l('消息', 'Chat'), icon: 'im' as const, badge: imUnreadTotal }]
      : []),
    ...(hasDocsNav ? [{ route: '/docs', label: l('文档', 'Docs'), icon: 'docs' as const }] : []),
    ...(hasTasksNav ? [{ route: '/tasks', label: l('待办', 'Tasks'), icon: 'tasks' as const }] : []),
    { route: '__more__', label: l('更多', 'More'), icon: 'more' },
  ];

  const userInitials = (bootstrap.principal?.displayName || 'U').trim().slice(-2).toUpperCase();

  return (
    <div className="nebulaloom-viewport-shell w-full flex flex-col md:flex-row bg-slate-950 text-slate-100 overflow-hidden">
      {/* ==================== Mobile Top Header Bar (< 768px) ==================== */}
      <header className="md:hidden safe-pt shrink-0 border-b border-slate-800 bg-slate-900/95">
        <div className="h-12 px-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              aria-label={l('打开导航菜单', 'Open menu')}
              className="p-1.5 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-200 cursor-pointer shrink-0"
            >
              <Menu className="w-4 h-4" />
            </button>
            <NebulaLoomLogo size={26} />
            <div className="min-w-0">
              <div className="text-xs font-bold text-white truncate">{currentNavTitle}</div>
              {bootstrap.authMode === 'multi-user' ? (
                <button
                  type="button"
                  onClick={() => setWorkspaceModalOpen(true)}
                  className="inline-flex items-center gap-1 text-[10px] text-indigo-300 hover:text-indigo-200 truncate max-w-[140px] cursor-pointer"
                >
                  <Building2 className="w-2.5 h-2.5 shrink-0" />
                  <span className="truncate">
                    {bootstrap.activeWorkspace?.name ? localizeText(bootstrap.activeWorkspace.name) : l('默认团队', 'Default Team')}
                  </span>
                  <ChevronDown className="w-2.5 h-2.5 shrink-0" />
                </button>
              ) : (
                activeServerProfile && (
                  <div className="text-[9px] font-mono text-slate-400 truncate">
                    {activeServerProfile.name}
                  </div>
                )
              )}
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {showConnPill && (
              <button
                type="button"
                onClick={handleConnPillClick}
                title={rtStatus.lastError || l('点击查看原因并立即重测重连', 'Tap to inspect reason & reconnect')}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[10px] font-medium cursor-pointer whitespace-nowrap shrink-0 ${
                  rtStatus.checking
                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                    : rtStatus.state === 'offline'
                      ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                      : rtStatus.state === 'degraded_http'
                        ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                        : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                }`}
              >
                {rtStatus.state === 'offline' && !rtStatus.checking ? (
                  <WifiOff className="w-3 h-3 shrink-0" />
                ) : (
                  <RefreshCw className="w-3 h-3 shrink-0 animate-spin" />
                )}
                <span>
                  {rtStatus.checking
                    ? l('检测中', 'Testing')
                    : rtStatus.state === 'offline'
                      ? l('离线', 'Offline')
                      : rtStatus.state === 'degraded_http'
                        ? l('兼容同步', 'HTTP')
                        : l('重连中', 'Syncing')}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setQuickCreateOpen((v) => !v)}
              title={l('快速创建（会议 / 待办 / 文档）', 'Quick Create')}
              className="p-1.5 rounded-lg bg-indigo-600/20 border border-indigo-500/35 text-indigo-300 cursor-pointer shrink-0"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              title={l('全局搜索', 'Search')}
              className="p-1.5 rounded-lg bg-slate-800/80 text-slate-300 cursor-pointer"
            >
              <Search className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setNotifOpen(true)}
              title={l('通知', 'Inbox')}
              className="relative p-1.5 rounded-lg bg-slate-800/80 text-slate-300 cursor-pointer"
            >
              <Bell className="w-4 h-4" />
              {unreadNotifCount > 0 && (
                <span className="keep-white absolute -top-0.5 -right-0.5 min-w-[14px] h-3.5 px-1 rounded-full bg-rose-500 text-[9px] font-bold text-white flex items-center justify-center">
                  {unreadNotifCount > 9 ? '9+' : unreadNotifCount}
                </span>
              )}
            </button>
            {(nativeClient || activeServerUrl) && (
              <button
                type="button"
                onClick={() => setServerGateOpen(true)}
                title={l('切换服务器', 'Switch Server')}
                className="p-1.5 rounded-lg bg-slate-800/80 text-indigo-300 cursor-pointer"
              >
                <Server className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* ==================== Mobile Slide-Over Navigation Drawer (< 768px) ==================== */}
      {mobileDrawerOpen && (
        <div className="md:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-black/65 backdrop-blur-xs"
            onClick={() => setMobileDrawerOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[82vw] h-full bg-slate-900 border-r border-slate-800 flex flex-col safe-pt safe-pb shadow-2xl">
            <div className="h-14 px-3.5 border-b border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <NebulaLoomLogo size={32} />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-bold text-white">NebulaLoom</span>
                    <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-slate-800 text-slate-300 border border-slate-700">
                      {CLIENT_VERSION_TAG}
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-400 truncate">
                    {activeServerProfile?.name ||
                      (bootstrap.authMode === 'local-single-user'
                        ? l('个人零配置模式', 'Personal Mode')
                        : l('企业多账号模式', 'Enterprise RBAC'))}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileDrawerOpen(false)}
                className="p-1.5 rounded-lg bg-slate-800 text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

              <button
                type="button"
                onClick={() => {
                  setMobileDrawerOpen(false);
                  setWorkspaceModalOpen(true);
                }}
                className="mx-3 mt-2.5 px-3 py-2 rounded-xl bg-indigo-500/12 border border-indigo-500/30 flex items-center justify-between gap-2 text-left cursor-pointer"
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  <Building2 className="w-4 h-4 text-indigo-400 shrink-0" />
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold text-white truncate">
                      {bootstrap.activeWorkspace?.name ? localizeText(bootstrap.activeWorkspace.name) : l('默认团队', 'Default Team')}
                    </span>
                    <span className="block text-[10px] text-slate-400 truncate">
                      {l(
                        `${bootstrap.workspaces?.length || 1} 个团队 · 点击切换或新建`,
                        `${bootstrap.workspaces?.length || 1} teams · Switch or create`
                      )}
                    </span>
                  </span>
                </span>
                <ChevronDown className="w-3.5 h-3.5 text-indigo-300 shrink-0" />
              </button>

            <div className="px-3 pt-2.5 grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={cycleQuickTheme}
                className="flex items-center justify-center gap-1 py-1.5 rounded-lg bg-slate-950/80 border border-slate-800 text-[11px] text-slate-300 cursor-pointer"
              >
                <ThemeModeIcon theme={effectiveTheme} />
                <span>{l('主题', 'Theme')}</span>
              </button>
              <button
                type="button"
                onClick={toggleLocale}
                className="flex items-center justify-center gap-1 py-1.5 rounded-lg bg-slate-950/80 border border-slate-800 text-[11px] font-mono text-slate-300 cursor-pointer"
              >
                <Globe className="w-3 h-3 text-indigo-400" />
                <span>{locale === 'en' ? '中文' : 'EN'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileDrawerOpen(false);
                  setServerGateOpen(true);
                }}
                className="flex items-center justify-center gap-1 py-1.5 rounded-lg bg-slate-950/80 border border-slate-800 text-[11px] text-indigo-300 cursor-pointer"
              >
                <Server className="w-3 h-3" />
                <span>{l('服务器', 'Server')}</span>
              </button>
            </div>

            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              <button
                type="button"
                onClick={() => navigateTo('/home')}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium cursor-pointer ${
                  routePath === '/home' ? 'bg-indigo-600 text-white' : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                <Home className="w-4 h-4 shrink-0" />
                <span>{l('工作台', 'Workbench')}</span>
              </button>
              <div className="px-2 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                {l('常用工作', 'Essentials')}
              </div>
              {pinnedNavItems.map((item) => {
                const label = displaySidebarLabel(item);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigateTo(item.route)}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-medium cursor-pointer ${
                      routePath === item.route
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2.5 min-w-0">
                      <NavIcon name={item.icon} />
                      <span className="truncate">{label}</span>
                    </span>
                    {item.route === '/im' && imUnreadTotal > 0 && (
                      <span className="keep-white px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[10px] font-bold">
                        {imUnreadTotal > 99 ? '99+' : imUnreadTotal}
                      </span>
                    )}
                  </button>
                );
              })}

              {moreWorkspaceItems.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => setSidebarMoreOpen((v) => !v)}
                    className="w-full flex items-center justify-between px-2 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500 hover:text-slate-300 cursor-pointer"
                  >
                    <span>
                      {l(`更多应用 (${moreWorkspaceItems.length})`, `More Apps (${moreWorkspaceItems.length})`)}
                    </span>
                    {sidebarMoreOpen || isMoreWorkspaceActive ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                  </button>
                  {(sidebarMoreOpen || isMoreWorkspaceActive) &&
                    moreWorkspaceItems.map((item) => {
                      const label = localizeNavLabel(item.id, item.label);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => navigateTo(item.route)}
                          className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium cursor-pointer ${
                            routePath === item.route
                              ? 'bg-indigo-600 text-white'
                              : 'text-slate-300 hover:bg-slate-800'
                          }`}
                        >
                          <span className="inline-flex items-center gap-2.5 min-w-0">
                            <NavIcon name={item.icon} />
                            <span className="truncate">{label}</span>
                          </span>
                        </button>
                      );
                    })}
                </>
              )}

              <button
                type="button"
                onClick={() => setSidebarAdminOpen((v) => !v)}
                className="w-full flex items-center justify-between px-2 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500 hover:text-slate-300 cursor-pointer"
              >
                <span>{l('管理与开发者', 'Admin & Dev')}</span>
                {sidebarAdminOpen || isAdminRouteActive ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
              </button>
              {(sidebarAdminOpen || isAdminRouteActive) && (
                <>
                  {adminPluginItems.map((item) => {
                    const label = localizeNavLabel(item.id, item.label);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => navigateTo(item.route)}
                        className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium cursor-pointer ${
                          routePath === item.route
                            ? 'bg-indigo-600 text-white'
                            : 'text-slate-300 hover:bg-slate-800'
                        }`}
                      >
                        <NavIcon name={item.icon} />
                        <span className="truncate">{label}</span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => navigateTo('/harness')}
                    className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium cursor-pointer ${
                      routePath === '/harness' ? 'bg-indigo-600 text-white' : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Bot className="w-4 h-4 shrink-0" />
                      <span>AI Studio</span>
                    </span>
                    {bootstrap.pendingApprovals.length > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[10px] font-bold">
                        {bootstrap.pendingApprovals.length}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateTo('/plugins')}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium cursor-pointer ${
                      routePath === '/plugins' ? 'bg-indigo-600 text-white' : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <Shield className="w-4 h-4 shrink-0" />
                    <span>{l('插件与安全', 'Plugins')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateTo('/settings')}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium cursor-pointer ${
                      routePath === '/settings' ? 'bg-indigo-600 text-white' : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <Settings className="w-4 h-4 shrink-0" />
                    <span>{l('外观与设置', 'Settings')}</span>
                  </button>
                </>
              )}
            </nav>

            <div className="p-3 border-t border-slate-800 bg-slate-950/50 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white truncate">
                  {bootstrap.principal?.displayName}
                </div>
                <div className="text-[10px] text-slate-400 font-mono truncate">
                  @{bootstrap.principal?.username}
                </div>
              </div>
              {bootstrap.authMode === 'multi-user' && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileDrawerOpen(false);
                    void handleLogout();
                  }}
                  className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                  title={l('退出登录', 'Sign Out')}
                >
                  <LogOut className="w-4 h-4" />
                </button>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* ==================== Desktop Primary App Rail / Expandable Sidebar (>= 768px) ==================== */}
      <aside
        className={`hidden md:flex relative z-30 ${
          sidebarExpanded ? 'w-56' : macDesktop ? 'w-[78px]' : 'w-[72px]'
        } border-r border-slate-800 bg-slate-900/95 flex-col shrink-0 transition-all duration-150 select-none`}
      >
        {/* macOS Overlay Traffic-Light Clearance + Draggable Strip */}
        {macDesktop && (
          <div
            data-tauri-drag-region
            onDoubleClick={(e) => void handleTitlebarDoubleClick(e)}
            className="h-9 shrink-0 w-full"
          />
        )}

        {/* Brand Emblem Header */}
        <div
          className={`h-12 border-b border-slate-800/90 flex items-center ${
            sidebarExpanded ? 'px-3' : 'justify-center px-2'
          }`}
        >
          <button
            type="button"
            onClick={() => navigateTo('/home')}
            className="flex items-center gap-2.5 min-w-0 cursor-pointer group"
            title="NebulaLoom"
          >
            <NebulaLoomLogo size={32} className="shadow-md rounded-xl group-hover:scale-105 transition shrink-0" />
            {sidebarExpanded && (
              <div className="min-w-0 text-left">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-bold text-white tracking-tight truncate">NebulaLoom</span>
                  <span className="text-[9px] font-mono px-1.5 py-0.2 rounded bg-slate-800 text-slate-300 border border-slate-700 shrink-0">
                    {CLIENT_VERSION_TAG}
                  </span>
                </div>
                <div className="text-[10px] text-slate-400 truncate">
                  {bootstrap.authMode === 'local-single-user'
                    ? l('个人模式', 'Personal')
                    : l('企业多账号', 'Enterprise')}
                </div>
              </div>
            )}
          </button>
        </div>

        {/* Navigation Destinations */}
        <nav
          className={`flex-1 py-2.5 overflow-y-auto ${
            sidebarExpanded ? 'px-2.5 space-y-1' : 'px-1.5 space-y-1.5 flex flex-col items-center'
          }`}
        >
          {/* 1. Workbench Home */}
          <button
            type="button"
            onClick={() => navigateTo('/home')}
            title={l('工作台首页', 'Workbench Home')}
            className={
              sidebarExpanded
                ? `w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium transition cursor-pointer ${
                    routePath === '/home'
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'text-slate-300 hover:bg-slate-800/80'
                  }`
                : `relative w-14 py-2 rounded-xl flex flex-col items-center justify-center gap-1 transition cursor-pointer ${
                    routePath === '/home'
                      ? 'bg-indigo-600/20 text-indigo-400 ring-1 ring-indigo-500/40'
                      : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-100'
                  }`
            }
          >
            <Home className={sidebarExpanded ? 'w-4 h-4 shrink-0' : 'w-[18px] h-[18px]'} />
            <span className={sidebarExpanded ? 'truncate' : 'text-[10px] font-medium leading-none'}>
              {l('工作台', 'Home')}
            </span>
          </button>

          {sidebarExpanded ? (
            <>
              <div className="px-2 pt-3 pb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                <span>{l('常用工作', 'Essentials')}</span>
                {navPinsCustomized && (
                  <button
                    type="button"
                    onClick={resetNavPins}
                    className="text-[10px] font-normal normal-case text-indigo-400 hover:underline cursor-pointer"
                  >
                    {l('恢复默认', 'Reset')}
                  </button>
                )}
              </div>
              {pinnedNavItems.map((item) => {
                const label = displaySidebarLabel(item);
                return (
                  <div key={item.id} className="group relative flex items-center">
                    <button
                      type="button"
                      onClick={() => navigateTo(item.route)}
                      title={localizeNavLabel(item.id, item.label)}
                      className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium transition cursor-pointer ${
                        routePath === item.route
                          ? 'bg-indigo-600 text-white shadow-sm'
                          : 'text-slate-300 hover:bg-slate-800/80'
                      }`}
                    >
                      <span className="inline-flex items-center gap-2.5 min-w-0">
                        <NavIcon name={item.icon} />
                        <span className="truncate">{label}</span>
                      </span>
                      {item.route === '/im' && imUnreadTotal > 0 && (
                        <span className="keep-white px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[10px] font-bold shrink-0">
                          {imUnreadTotal > 99 ? '99+' : imUnreadTotal}
                        </span>
                      )}
                    </button>
                    {pinnedNavItems.length > 2 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleNavPin(item.route);
                        }}
                        title={l('从常用区移入「更多应用」', 'Unpin to More Apps')}
                        className="opacity-0 group-hover:opacity-100 absolute right-1.5 p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-700/80 transition cursor-pointer"
                      >
                        <PinOff className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                );
              })}

              {moreWorkspaceItems.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => setSidebarMoreOpen((v) => !v)}
                    className="w-full flex items-center justify-between px-2 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500 hover:text-slate-300 cursor-pointer"
                  >
                    <span>
                      {l(`更多应用 (${moreWorkspaceItems.length})`, `More Apps (${moreWorkspaceItems.length})`)}
                    </span>
                    {sidebarMoreOpen || isMoreWorkspaceActive ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                  </button>
                  {(sidebarMoreOpen || isMoreWorkspaceActive) &&
                    moreWorkspaceItems.map((item) => {
                      const label = localizeNavLabel(item.id, item.label);
                      return (
                        <div key={item.id} className="group relative flex items-center">
                          <button
                            type="button"
                            onClick={() => navigateTo(item.route)}
                            title={label}
                            className={`w-full flex items-center justify-between px-3 py-1.5 rounded-xl text-xs font-medium transition cursor-pointer ${
                              routePath === item.route
                                ? 'bg-indigo-600 text-white shadow-sm'
                                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/80'
                            }`}
                          >
                            <span className="inline-flex items-center gap-2.5 min-w-0 pr-5">
                              <NavIcon name={item.icon} />
                              <span className="truncate">{label}</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleNavPin(item.route);
                            }}
                            title={l('固定到常用工作', 'Pin to Essentials')}
                            className="opacity-0 group-hover:opacity-100 absolute right-1.5 p-1 rounded-md text-slate-400 hover:text-indigo-400 hover:bg-slate-700/80 transition cursor-pointer"
                          >
                            <Pin className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })}
                </>
              )}

              <button
                type="button"
                onClick={() => setSidebarAdminOpen((v) => !v)}
                className="w-full flex items-center justify-between px-2 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500 hover:text-slate-300 cursor-pointer"
              >
                <span>{l('管理与开发者', 'Admin & Dev')}</span>
                {sidebarAdminOpen || isAdminRouteActive ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
              </button>
              {(sidebarAdminOpen || isAdminRouteActive) && (
                <>
                  {adminPluginItems.map((item) => {
                    const label = localizeNavLabel(item.id, item.label);
                    return (
                      <div key={item.id} className="group relative flex items-center">
                        <button
                          type="button"
                          onClick={() => navigateTo(item.route)}
                          title={label}
                          className={`w-full flex items-center gap-2.5 px-3 py-1.5 rounded-xl text-xs font-medium transition cursor-pointer ${
                            routePath === item.route
                              ? 'bg-indigo-600 text-white'
                              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/80'
                          }`}
                        >
                          <NavIcon name={item.icon} />
                          <span className="truncate pr-5">{label}</span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleNavPin(item.route);
                          }}
                          title={l('固定到常用工作', 'Pin to Essentials')}
                          className="opacity-0 group-hover:opacity-100 absolute right-1.5 p-1 rounded-md text-slate-400 hover:text-indigo-400 hover:bg-slate-700/80 transition cursor-pointer"
                        >
                          <Pin className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => navigateTo('/harness')}
                    className={`w-full flex items-center justify-between px-3 py-1.5 rounded-xl text-xs font-medium transition cursor-pointer ${
                      routePath === '/harness'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/80'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2.5">
                      <Bot className="w-4 h-4 shrink-0" />
                      <span>AI Studio</span>
                    </span>
                    {bootstrap.pendingApprovals.length > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[10px] font-bold">
                        {bootstrap.pendingApprovals.length}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateTo('/plugins')}
                    className={`w-full flex items-center gap-2.5 px-3 py-1.5 rounded-xl text-xs font-medium transition cursor-pointer ${
                      routePath === '/plugins'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/80'
                    }`}
                  >
                    <Shield className="w-4 h-4 shrink-0" />
                    <span className="truncate">{l('插件与安全', 'Plugins')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateTo('/settings')}
                    className={`w-full flex items-center gap-2.5 px-3 py-1.5 rounded-xl text-xs font-medium transition cursor-pointer ${
                      routePath === '/settings'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/80'
                    }`}
                  >
                    <Settings className="w-4 h-4 shrink-0" />
                    <span className="truncate">{l('外观与设置', 'Settings')}</span>
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              {/* Calm Slim Rail: Only Pinned Essentials (default 5: Chat, Docs, Tasks, Calendar, Meet) */}
              {pinnedNavItems.map((item) => {
                const active = routePath === item.route;
                const fullLabel = displaySidebarLabel(item);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigateTo(item.route)}
                    title={fullLabel}
                    className={`relative w-14 py-2 rounded-xl flex flex-col items-center justify-center gap-1 transition cursor-pointer ${
                      active
                        ? 'bg-indigo-600/20 text-indigo-400 ring-1 ring-indigo-500/40'
                        : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-100'
                    }`}
                  >
                    <NavIcon name={item.icon} className="w-[18px] h-[18px]" />
                    <span className="text-[10px] font-medium leading-none truncate max-w-[52px]">
                      {shortRailLabel(item.id, item.route, item.label)}
                    </span>
                    {item.route === '/im' && imUnreadTotal > 0 && (
                      <span className="keep-white absolute top-1 right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-rose-500 text-[9px] font-bold text-white flex items-center justify-center shadow">
                        {imUnreadTotal > 99 ? '99+' : imUnreadTotal}
                      </span>
                    )}
                  </button>
                );
              })}

              {/* Single Grouped "More" Popover (Secondary Workspace Apps + Admin & Dev tools) */}
              <button
                type="button"
                onClick={() => {
                  setAppsLauncherOpen((v) => !v);
                  setProfileMenuOpen(false);
                }}
                title={l('更多应用与管理', 'More Apps & Admin')}
                className={`relative w-14 py-2 rounded-xl flex flex-col items-center justify-center gap-1 transition cursor-pointer ${
                  appsLauncherOpen || isOverflowRouteActive
                    ? 'bg-indigo-600/20 text-indigo-400 ring-1 ring-indigo-500/40'
                    : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-100'
                }`}
              >
                <LayoutGrid className="w-[18px] h-[18px]" />
                <span className="text-[10px] font-medium leading-none">{l('更多', 'More')}</span>
                {bootstrap.pendingApprovals.length > 0 && (
                  <span className="absolute top-1 right-1.5 min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-[9px] font-bold text-slate-950 flex items-center justify-center">
                    {bootstrap.pendingApprovals.length}
                  </span>
                )}
              </button>
            </>
          )}
        </nav>

        {/* Bottom Rail Avatar Profile Trigger */}
        <div
          className={`p-2 border-t border-slate-800/90 flex ${
            sidebarExpanded ? 'items-center justify-between gap-2' : 'justify-center'
          }`}
        >
          <button
            type="button"
            onClick={() => {
              setProfileMenuOpen((v) => !v);
              setAppsLauncherOpen(false);
            }}
            title={bootstrap.principal?.displayName || 'Profile'}
            className={`relative flex items-center gap-2 rounded-xl hover:bg-slate-800/80 transition cursor-pointer ${
              sidebarExpanded ? 'flex-1 min-w-0 p-1.5' : 'p-1'
            }`}
          >
            <div className="relative shrink-0">
              <div className="keep-white w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-xs font-bold text-white shadow">
                {userInitials}
              </div>
              {hasDesktopUpdateBadge && (
                <span
                  title={l(`有新版本 ${desktopUpdater.latestTag}`, `Update ${desktopUpdater.latestTag} available`)}
                  className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-400 ring-2 ring-slate-900 animate-pulse"
                />
              )}
            </div>
            {sidebarExpanded && (
              <div className="min-w-0 text-left">
                <div className="text-xs font-semibold text-white truncate">
                  {bootstrap.principal?.displayName}
                </div>
                <div className="text-[10px] font-mono text-slate-400 truncate">
                  @{bootstrap.principal?.username}
                </div>
              </div>
            )}
          </button>
        </div>

        {/* Floating Grouped More Apps & Admin Popover (when in Slim Rail mode) */}
        {appsLauncherOpen && !sidebarExpanded && (
          <>
            <div
              className="fixed inset-0 z-30"
              onClick={() => setAppsLauncherOpen(false)}
            />
            <div className="absolute left-[76px] top-16 z-40 w-80 max-h-[calc(100vh-6rem)] overflow-y-auto rounded-2xl border border-slate-700/80 bg-slate-900/98 backdrop-blur-xl shadow-2xl p-4 space-y-4">
              {moreWorkspaceItems.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-400">
                      {l('更多办公应用（悬停可固定到左侧）', 'More Apps (hover to pin)')}
                    </span>
                    {navPinsCustomized && (
                      <button
                        type="button"
                        onClick={resetNavPins}
                        className="text-[11px] text-indigo-400 hover:underline cursor-pointer"
                      >
                        {l('恢复默认', 'Reset')}
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {moreWorkspaceItems.map((item) => {
                      const active = routePath === item.route;
                      const label = localizeNavLabel(item.id, item.label);
                      return (
                        <div key={item.id} className="group relative flex items-center">
                          <button
                            type="button"
                            onClick={() => navigateTo(item.route)}
                            className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-xl border text-left text-xs font-medium transition cursor-pointer ${
                              active
                                ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300'
                                : 'bg-slate-950/60 border-slate-800 hover:border-slate-700 text-slate-200'
                            }`}
                          >
                            <NavIcon name={item.icon} className="w-3.5 h-3.5 shrink-0 text-indigo-400" />
                            <span className="truncate pr-4">{label}</span>
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleNavPin(item.route);
                            }}
                            title={l('固定到左侧导航', 'Pin to sidebar')}
                            className="opacity-0 group-hover:opacity-100 absolute right-1.5 p-1 rounded-md text-slate-400 hover:text-indigo-400 hover:bg-slate-800 transition cursor-pointer"
                          >
                            <Pin className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="pt-2 border-t border-slate-800/90 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-400">
                    {l('管理与开发者', 'Admin & Developer')}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {adminPluginItems.map((item) => {
                    const active = routePath === item.route;
                    const label = localizeNavLabel(item.id, item.label);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => navigateTo(item.route)}
                        className={`flex items-center gap-2 px-2.5 py-2 rounded-xl border text-left text-xs font-medium transition cursor-pointer ${
                          active
                            ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300'
                            : 'bg-slate-950/50 border-slate-800/80 hover:border-slate-700 text-slate-300'
                        }`}
                      >
                        <NavIcon name={item.icon} className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                        <span className="truncate">{label}</span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => navigateTo('/harness')}
                    className={`flex items-center gap-2 px-2.5 py-2 rounded-xl border text-left text-xs font-medium transition cursor-pointer ${
                      routePath === '/harness'
                        ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300'
                        : 'bg-slate-950/50 border-slate-800/80 hover:border-slate-700 text-slate-300'
                    }`}
                  >
                    <Bot className="w-3.5 h-3.5 shrink-0 text-violet-400" />
                    <span className="truncate">AI Studio</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateTo('/plugins')}
                    className={`flex items-center gap-2 px-2.5 py-2 rounded-xl border text-left text-xs font-medium transition cursor-pointer ${
                      routePath === '/plugins'
                        ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300'
                        : 'bg-slate-950/50 border-slate-800/80 hover:border-slate-700 text-slate-300'
                    }`}
                  >
                    <Shield className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                    <span className="truncate">{l('插件与安全', 'Plugins')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigateTo('/settings')}
                    className={`flex items-center gap-2 px-2.5 py-2 rounded-xl border text-left text-xs font-medium transition cursor-pointer ${
                      routePath === '/settings'
                        ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300'
                        : 'bg-slate-950/50 border-slate-800/80 hover:border-slate-700 text-slate-300'
                    }`}
                  >
                    <Settings className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                    <span className="truncate">{l('外观与设置', 'Settings')}</span>
                  </button>
                </div>
              </div>
            </div>
          </>
        )}

        {/* Floating User Profile & Quick Preferences Popover */}
        {profileMenuOpen && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setProfileMenuOpen(false)} />
            <div
              className={`absolute ${
                sidebarExpanded ? 'left-[228px]' : macDesktop ? 'left-[82px]' : 'left-[76px]'
              } bottom-3 z-40 w-64 max-w-[calc(100vw-6rem)] rounded-2xl border border-slate-700/80 bg-slate-900/98 backdrop-blur-xl shadow-2xl p-3.5 space-y-3`}
            >
              <div className="flex items-center gap-2.5 pb-2.5 border-b border-slate-800">
                <div className="keep-white w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-xs font-bold text-white shrink-0">
                  {userInitials}
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-white truncate">
                    {bootstrap.principal?.displayName}
                  </div>
                  <div className="text-[10px] font-mono text-slate-400 truncate">
                    @{bootstrap.principal?.username} · [{(bootstrap.principal?.roles ?? []).join(', ')}]
                  </div>
                </div>
              </div>

              <div className="space-y-1">
                {bootstrap.authMode === 'multi-user' && (
                  <button
                    type="button"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      setWorkspaceModalOpen(true);
                    }}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <Building2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                      <span className="truncate">
                        {bootstrap.activeWorkspace?.name ? localizeText(bootstrap.activeWorkspace.name) : l('默认团队', 'Default Team')}
                      </span>
                    </span>
                    <span className="text-[10px] text-indigo-400 shrink-0">
                      {l('团队', 'Teams')}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => navigateTo('/settings')}
                  className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5 text-indigo-400" />
                  {l('外观主题与账号设置', 'Themes & Account Settings')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    setServerGateOpen(true);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <Server className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="truncate">
                      {activeServerProfile?.name || l('切换组织服务器', 'Switch Server')}
                    </span>
                  </span>
                  <span className="text-[10px] text-indigo-400 shrink-0">{l('切换', 'Switch')}</span>
                </button>
                {bootstrap.authMode === 'local-single-user' && (
                  <button
                    type="button"
                    onClick={() => navigateTo('/plugins')}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 text-xs text-indigo-300 cursor-pointer"
                  >
                    <Users className="w-3.5 h-3.5" />
                    {l('启用账号插件切换企业模式', 'Enable Multi-User Mode')}
                  </button>
                )}
                {bootstrap.authMode === 'multi-user' && (
                  <button
                    type="button"
                    onClick={() => void handleLogout()}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl hover:bg-rose-950/60 text-xs text-rose-400 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    {l('退出登录', 'Sign Out')}
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => navigateTo('/settings')}
                className="w-full pt-2.5 border-t border-slate-800 flex items-center justify-between gap-2 text-[10px] font-mono text-slate-400 hover:text-indigo-300 transition cursor-pointer"
                title={l('查看客户端/服务端版本与检查更新', 'View client/server versions & check for updates')}
              >
                <span className="truncate">
                  {detectClientPlatform(locale)} · {CLIENT_VERSION_TAG}
                </span>
                <span className={`shrink-0 ${hasDesktopUpdateBadge ? 'text-emerald-400 font-semibold' : 'text-indigo-400'}`}>
                  {desktopUpdater.status === 'ready-to-relaunch'
                    ? l('重启生效 →', 'Restart →')
                    : hasDesktopUpdateBadge
                      ? l(`升级 ${desktopUpdater.latestTag} →`, `Update ${desktopUpdater.latestTag} →`)
                      : l('检查更新 →', 'Updates →')}
                </span>
              </button>
            </div>
          </>
        )}
      </aside>

      {/* ==================== Main Workspace Column (Slim Top Command Bar + Active View) ==================== */}
      <main className="flex-1 flex flex-col min-w-0 relative overflow-hidden">
        {/* Desktop Slim Top Command Bar (>= 768px) */}
        <header
          data-tauri-drag-region
          onDoubleClick={(e) => void handleTitlebarDoubleClick(e)}
          className="hidden md:flex h-12 px-3 lg:px-4 border-b border-slate-800/90 bg-slate-900/60 backdrop-blur items-center justify-between gap-3 shrink-0 min-w-0"
        >
          <div
            data-tauri-drag-region
            className="flex items-center gap-2 min-w-0 shrink overflow-hidden"
          >
            <button
              type="button"
              onClick={toggleSidebarExpanded}
              aria-expanded={sidebarExpanded}
              title={
                sidebarExpanded
                  ? l('收起侧边栏 (⌘B)', 'Collapse Sidebar (⌘B)')
                  : l('展开侧边栏 (⌘B)', 'Expand Sidebar (⌘B)')
              }
              className="p-1.5 -ml-1 rounded-lg hover:bg-slate-800/80 text-slate-400 hover:text-white transition cursor-pointer shrink-0"
            >
              {sidebarExpanded ? (
                <PanelLeftClose className="w-4 h-4" />
              ) : (
                <PanelLeftOpen className="w-4 h-4" />
              )}
            </button>
            <span className="h-4 w-px bg-slate-800 shrink-0" aria-hidden="true" />
            <span data-tauri-drag-region className="text-sm font-semibold text-white truncate">
              {currentNavTitle}
            </span>
            {bootstrap.authMode === 'multi-user' && (
              <button
                type="button"
                onClick={() => setWorkspaceModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30 text-[11px] font-medium text-indigo-200 cursor-pointer shrink-0 max-w-[175px]"
                title={l('点击切换团队、创建新团队或邀请码加入', 'Switch, create, or join a team workspace')}
              >
                <Building2 className="w-3 h-3 text-indigo-400 shrink-0" />
                <span className="truncate">
                  {bootstrap.activeWorkspace?.name ? localizeText(bootstrap.activeWorkspace.name) : l('默认团队', 'Default Team')}
                </span>
                <ChevronDown className="w-3 h-3 text-indigo-300/80 shrink-0" />
              </button>
            )}
            {(nativeClient || activeServerProfile) && (
              <button
                type="button"
                onClick={() => setServerGateOpen(true)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-800/80 hover:bg-slate-700 text-[10px] font-mono text-slate-300 cursor-pointer shrink-0 max-w-[140px]"
                title={l('点击切换自部署服务器', 'Click to switch server')}
              >
                <Server className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                <span className="truncate">{activeServerProfile?.name || activeServerUrl || 'Local'}</span>
              </button>
            )}
          </div>

          {/* Center Clickable Global Search Pill */}
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="flex-1 min-w-[150px] max-w-sm flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-slate-950/80 border border-slate-800 hover:border-slate-700 text-xs text-slate-400 transition cursor-pointer"
          >
            <span className="inline-flex items-center gap-2 truncate">
              <Search className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span className="truncate">
                {l('搜索消息、文档、审批、同事...', 'Search messages, docs, people...')}
              </span>
            </span>
            <kbd className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 font-mono shrink-0">
              ⌘K
            </kbd>
          </button>

          {/* Global Quick Create (+) Trigger */}
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => setQuickCreateOpen((v) => !v)}
              title={l('快速发起会议、新建待办或文档', 'Quick Create: Meeting, Task, Doc')}
              className="keep-white inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white transition cursor-pointer shadow-xs whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden lg:inline">{l('新建', 'New')}</span>
            </button>
          </div>

          {/* Global AI Knowledge Copilot Trigger (⌘J) */}
          <button
            type="button"
            onClick={() => setCopilotOpen(true)}
            title={l('打开全局 AI 知识助手 (⌘J)', 'Open Workspace AI Copilot (⌘J)')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-gradient-to-r from-indigo-600/25 to-violet-600/25 border border-indigo-500/40 hover:border-indigo-400 text-xs font-medium text-indigo-200 transition cursor-pointer shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5 text-violet-300 shrink-0" />
            <span className="hidden sm:inline">{l('AI 助手', 'Copilot')}</span>
            <kbd className="hidden md:inline text-[10px] px-1 py-0.5 rounded bg-indigo-950/80 text-indigo-300 font-mono">
              ⌘J
            </kbd>
          </button>

          {/* Right Quick Utility Controls */}
          <div className="flex items-center gap-1.5 shrink-0">
            {showConnPill && (
              <button
                type="button"
                onClick={handleConnPillClick}
                title={
                  rtStatus.lastError ||
                  l(
                    '点击查看断线原因并立即实测重连',
                    'Click to inspect disconnect reason & reconnect now'
                  )
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                  rtStatus.checking
                    ? 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/40 text-amber-300'
                    : rtStatus.state === 'offline'
                      ? 'bg-rose-500/15 hover:bg-rose-500/25 border-rose-500/40 text-rose-300'
                      : rtStatus.state === 'degraded_http'
                        ? 'bg-sky-500/15 hover:bg-sky-500/25 border-sky-500/40 text-sky-300'
                        : 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/40 text-amber-300'
                }`}
              >
                {rtStatus.state === 'offline' && !rtStatus.checking ? (
                  <WifiOff className="w-3 h-3 shrink-0" />
                ) : (
                  <RefreshCw className="w-3 h-3 shrink-0 animate-spin" />
                )}
                <span>
                  {rtStatus.checking
                    ? l('正在检测重连...', 'Testing...')
                    : rtStatus.state === 'offline'
                      ? l('离线 · 点击诊断重连', 'Offline · Diagnose')
                      : rtStatus.state === 'degraded_http'
                        ? l('兼容同步中 · 详情', 'HTTP Sync · Details')
                        : l('重连中 · 详情', 'Reconnecting · Details')}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={cycleQuickTheme}
              title={l('快速切换页面主题', 'Cycle Theme')}
              className="p-1.5 rounded-lg bg-slate-950/70 hover:bg-slate-800 border border-slate-800 text-slate-300 cursor-pointer"
            >
              <ThemeModeIcon theme={effectiveTheme} />
            </button>
            <button
              type="button"
              onClick={toggleLocale}
              title={l('Switch to English', '切换为简体中文')}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-950/70 hover:bg-slate-800 border border-slate-800 text-[11px] font-mono text-slate-300 cursor-pointer"
            >
              <Globe className="w-3 h-3 text-indigo-400" />
              <span>{locale === 'en' ? '中文' : 'EN'}</span>
            </button>
            <button
              type="button"
              onClick={() => setNotifOpen(true)}
              title={l('实时通知中心', 'Notifications')}
              className="relative p-1.5 rounded-lg bg-slate-950/70 hover:bg-slate-800 border border-slate-800 text-slate-300 cursor-pointer"
            >
              <Bell className="w-3.5 h-3.5 text-indigo-400" />
              {unreadNotifCount > 0 && (
                <span className="keep-white absolute -top-1 -right-1 min-w-[15px] h-[15px] px-1 rounded-full bg-rose-500 text-white text-[9px] font-bold flex items-center justify-center">
                  {unreadNotifCount > 9 ? '9+' : unreadNotifCount}
                </span>
              )}
            </button>
          </div>
        </header>

        {/* RFC-005 Server-Client Version Compatibility Handshake (3 Tiers) */}
        {(() => {
          const compat = evaluateServerClientCompatibility(bootstrap);
          if (compat.tier === 'incompatible_too_old') {
            return (
              <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/90 backdrop-blur-md p-4">
                <div className="w-full max-w-md rounded-2xl border border-rose-500/50 bg-slate-900 p-6 space-y-4 shadow-2xl text-slate-100">
                  <div className="flex items-center gap-2.5 text-rose-400 font-semibold text-base">
                    <AlertCircle className="w-5 h-5 shrink-0" />
                    <span>{l('当前客户端版本过旧，请先升级', 'Client Update Required')}</span>
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    {l(
                      `当前服务器（Core v${compat.coreVersion}，Protocol v${compat.protocolVersion}）要求客户端最低版本为 v${compat.minClientVersion}，您当前运行的是 v${compat.clientVersion}。为避免协议错配或数据异常，请先升级客户端，或切换连接至其他兼容服务器。`,
                      `This server (Core v${compat.coreVersion}, Protocol v${compat.protocolVersion}) requires client >= v${compat.minClientVersion}, while you are running v${compat.clientVersion}. Please update your client or switch servers.`
                    )}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <a
                      href={bootstrap.clientUpdateBaseUrl || GITHUB_RELEASES_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="flex-1 text-center rounded-xl bg-indigo-600 hover:bg-indigo-500 px-4 py-2 text-xs font-semibold text-white"
                    >
                      {l('前往下载最新版客户端', 'Download Latest Client')}
                    </a>
                    <button
                      type="button"
                      onClick={() => setServerGateOpen(true)}
                      className="rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-3.5 py-2 text-xs text-slate-200 cursor-pointer"
                    >
                      {l('切换服务器', 'Switch Server')}
                    </button>
                  </div>
                </div>
              </div>
            );
          }
          if (compat.tier === 'update_recommended' && !compatBannerDismissed) {
            return (
              <div className="px-3 sm:px-4 py-1.5 bg-amber-950/60 border-b border-amber-500/30 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-100 shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="truncate">
                    {l(
                      `服务器已升级至 Core v${compat.coreVersion}，建议升级客户端至 v${compat.recommendedClientVersion} 以获得全部新特性（当前 v${compat.clientVersion}）`,
                      `Server is running Core v${compat.coreVersion}; updating client to v${compat.recommendedClientVersion} is recommended (current v${compat.clientVersion})`
                    )}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => navigateTo('/settings')}
                    className="px-2 py-0.5 rounded-md bg-amber-500/25 hover:bg-amber-500/35 text-amber-100 font-semibold cursor-pointer"
                  >
                    {l('检查更新', 'Check Update')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setCompatBannerDismissed(true)}
                    className="p-0.5 rounded hover:bg-amber-900/60 text-amber-300 cursor-pointer"
                    title={l('关闭提示', 'Dismiss')}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          }
          return null;
        })()}

        {/* Public Demo Banner (shown only on public sandbox servers like test.nebulaloom.com) */}
        {bootstrap.demoBanner && (
          <div className="px-3 sm:px-4 py-1.5 bg-indigo-950/60 border-b border-indigo-500/25 flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 text-[11px] text-indigo-100 shrink-0">
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              <Sparkles className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              <span className="truncate">{localizeText(bootstrap.demoBanner)}</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {bootstrap.publicLobby && !bootstrap.publicLobby.joined && (
                <button
                  type="button"
                  onClick={() => {
                    void joinPublicLobbyApi()
                      .then((res) => {
                        handleWorkspaceSwitched(
                          res.workspace.id,
                          l(
                            `已加入并切换至「${res.workspace.name}」`,
                            `Joined "${localizeText(res.workspace.name)}"`
                          )
                        );
                      })
                      .catch((err) => showToast(err instanceof Error ? err.message : String(err), 'error'));
                  }}
                  className="keep-white px-2 py-0.5 rounded-md bg-sky-600/80 hover:bg-sky-500 text-white font-semibold cursor-pointer whitespace-nowrap"
                >
                  {l('加入体验大厅', 'Join Lobby')}
                </button>
              )}
              <button
                type="button"
                onClick={() => setWorkspaceModalOpen(true)}
                className="px-2 py-0.5 rounded-md bg-slate-800/80 hover:bg-slate-700 text-indigo-200 cursor-pointer whitespace-nowrap"
              >
                {l('邀请 / 切团队', 'Invite / Switch')}
              </button>
            </div>
          </div>
        )}

        {/* Active Call / Meeting Stage (Global overlay or floating capsule) */}
        {activeTytalkSession && (
          <Suspense fallback={null}>
            <TytalkRoomPanel
              session={activeTytalkSession}
              lastRealtimeEvent={lastRealtimeEvent}
              currentUserId={bootstrap.principal?.id}
              onClose={() => {
                setActiveTytalkSession(null);
                setRealtimeTick((t) => t + 1);
              }}
              onToast={showToast}
            />
          </Suspense>
        )}
        {activeP2pSession && (
          <Suspense fallback={null}>
            <P2pRoomPanel
              session={activeP2pSession}
              onClose={() => {
                setActiveP2pSession(null);
                setRealtimeTick((t) => t + 1);
              }}
              onToast={showToast}
            />
          </Suspense>
        )}

        {/* Active View Canvas (Keep-Alive for Primary Views: /home, /im, /docs -> 0ms instant tab switches!) */}
        <div className="flex-1 min-h-0 overflow-hidden relative">
          <Suspense fallback={<ViewLoadingFallback />}>
          {(mountedTabs['/home'] || routePath === '/home') && (
            <div className={routePath === '/home' ? 'h-full w-full flex flex-col min-h-0' : 'hidden'}>
              <HomeDashboardView
                key={`home-${serverGeneration}-${bootstrap.principal?.workspaceId ?? 'ws_default'}-${bootstrap.principal?.id ?? 'anon'}`}
                bootstrap={bootstrap}
                realtimeTick={realtimeTick}
                isActive={routePath === '/home'}
                imUnreadTotal={imUnreadTotal}
                onNavigate={(r) => navigateTo(r)}
                onOpenSearch={() => setSearchOpen(true)}
              />
            </div>
          )}
          {(mountedTabs['/im'] || routePath === '/im') && (
            <div className={routePath === '/im' ? 'h-full w-full flex flex-col min-h-0' : 'hidden'}>
              <ImView
                key={`im-${serverGeneration}-${bootstrap.principal?.workspaceId ?? 'ws_default'}-${bootstrap.principal?.id ?? 'anon'}`}
                bootstrap={bootstrap}
                initialChannelId={routeParams.get('channel') ?? undefined}
                isActive={routePath === '/im'}
                realtimeTick={realtimeTick}
                lastRealtimeEvent={lastRealtimeEvent}
                onJoinTytalkSession={(s) => setActiveTytalkSession(s)}
                onJoinP2pSession={(s) => setActiveP2pSession(s)}
                onUnreadTotalChange={(n) => setImUnreadTotal(n)}
                onNavigate={(r) => navigateTo(r)}
                onToast={showToast}
              />
            </div>
          )}
          {routePath === '/oa' && (
            <OaView
              key={`oa-${serverGeneration}-${bootstrap.principal?.workspaceId ?? 'ws_default'}`}
              realtimeTick={realtimeTick}
              onToast={showToast}
            />
          )}
          {(mountedTabs['/docs'] || routePath === '/docs') && (
            <div className={routePath === '/docs' ? 'h-full w-full flex flex-col min-h-0' : 'hidden'}>
              <DocsView
                key={`docs-${serverGeneration}-${bootstrap.principal?.workspaceId ?? 'ws_default'}-${bootstrap.principal?.id ?? 'anon'}`}
                initialDocId={routeParams.get('doc') ?? undefined}
                currentUserId={bootstrap.principal?.id}
                isActive={routePath === '/docs'}
                realtimeTick={realtimeTick}
                lastRealtimeEvent={lastRealtimeEvent}
                onToast={showToast}
              />
            </div>
          )}
          {routePath === '/rtc-p2p' && (
            <RtcP2pView
              key={`p2p-${serverGeneration}-${bootstrap.principal?.workspaceId ?? 'ws_default'}`}
              canConfigure={Boolean(
                bootstrap.principal?.isServerAdmin !== false &&
                  ((bootstrap.principal?.permissions ?? []).includes('*') ||
                    (bootstrap.principal?.permissions ?? []).includes('rtc.p2p.configure'))
              )}
              realtimeTick={realtimeTick}
              onJoinSession={(s) => setActiveP2pSession(s)}
              onToast={showToast}
            />
          )}
          {routePath === '/tytalk' && (
            <TytalkView
              key={`tytalk-${serverGeneration}-${bootstrap.principal?.workspaceId ?? 'ws_default'}`}
              canConfigure={Boolean(
                bootstrap.principal?.isServerAdmin !== false &&
                  ((bootstrap.principal?.permissions ?? []).includes('*') ||
                    (bootstrap.principal?.permissions ?? []).includes('rtc.tytalk.configure'))
              )}
              canViewConfig={Boolean(
                (bootstrap.principal?.permissions ?? []).includes('*') ||
                  (bootstrap.principal?.permissions ?? []).includes('rtc.tytalk.configure') ||
                  (bootstrap.principal?.permissions ?? []).includes('rtc.meeting.start')
              )}
              realtimeTick={realtimeTick}
              onJoinSession={(s) => setActiveTytalkSession(s)}
              onToast={showToast}
            />
          )}
          {routePath === '/integrations' && (
            <IntegrationsView
              key={`int-${serverGeneration}-${bootstrap.principal?.workspaceId ?? 'ws_default'}`}
              onToast={showToast}
            />
          )}
          {routePath === '/openclaw' && (
            <OpenClawView
              key={`claw-${serverGeneration}-${bootstrap.principal?.workspaceId ?? 'ws_default'}`}
              realtimeTick={realtimeTick}
              onNavigate={(r) => navigateTo(r)}
              onToast={showToast}
            />
          )}
          {routePath === '/automation' && (
            <AutomationView
              key={`auto-${serverGeneration}-${bootstrap.principal?.workspaceId ?? 'ws_default'}`}
              bootstrap={bootstrap}
              realtimeTick={realtimeTick}
              onToast={showToast}
            />
          )}
          {routePath === '/base' && (
            <BaseView
              key={`base-${serverGeneration}-${bootstrap.principal?.workspaceId ?? 'ws_default'}`}
              bootstrap={bootstrap}
              realtimeTick={realtimeTick}
              onNavigate={(r) => navigateTo(r)}
              onToast={showToast}
            />
          )}
          {routePath === '/calendar' && (
            <CalendarView
              key={`cal-${serverGeneration}-${bootstrap.principal?.workspaceId ?? 'ws_default'}`}
              bootstrap={bootstrap}
              realtimeTick={realtimeTick}
              onNavigate={(r) => navigateTo(r)}
              onToast={showToast}
            />
          )}
          {routePath === '/minutes' && (
            <MinutesView
              key={`min-${serverGeneration}-${bootstrap.principal?.workspaceId ?? 'ws_default'}`}
              bootstrap={bootstrap}
              realtimeTick={realtimeTick}
              onNavigate={(r) => navigateTo(r)}
              onToast={showToast}
            />
          )}
          {(routePath === '/tasks' || (isCustomRoute && customPluginId === 'official.tasks')) && (
            <TasksView
              key={`tasks-${serverGeneration}-${bootstrap.principal?.workspaceId ?? 'ws_default'}`}
              bootstrap={bootstrap}
              realtimeTick={realtimeTick}
              autoOpenCreate={routeParams.get('new') === '1'}
              onNavigate={(r) => navigateTo(r)}
              onToast={showToast}
            />
          )}
          {routePath === '/mail' && (
            <MailView
              key={`mail-${serverGeneration}-${bootstrap.principal?.workspaceId ?? 'ws_default'}`}
              bootstrap={bootstrap}
              realtimeTick={realtimeTick}
              onNavigate={(r) => navigateTo(r)}
              onToast={showToast}
            />
          )}
          {routePath === '/org' && (
            <OrgView
              key={`org-${serverGeneration}-${bootstrap.principal?.workspaceId ?? 'ws_default'}`}
              bootstrap={bootstrap}
              realtimeTick={realtimeTick}
              onRefreshBootstrap={() => void loadBootstrap()}
              onNavigate={(r) => navigateTo(r)}
              onToast={showToast}
            />
          )}
          {routePath === '/harness' && (
            <HarnessAndStudioView
              bootstrap={bootstrap}
              onRefresh={() => void loadBootstrap()}
              onNavigate={(r) => navigateTo(r)}
              onToast={showToast}
            />
          )}
          {routePath === '/plugins' && (
            <PluginsAndSecurityView
              bootstrap={bootstrap}
              onRefresh={() => void loadBootstrap()}
              onToast={showToast}
            />
          )}
          {routePath === '/settings' && (
            <SettingsView
              bootstrap={bootstrap}
              onRefreshBootstrap={() => {
                setServerGeneration((g) => g + 1);
                void loadBootstrap();
              }}
              onSwitchServer={() => setServerGateOpen(true)}
              onNavigate={(r) => navigateTo(r)}
              onToast={showToast}
            />
          )}
          {isCustomRoute && customPluginId !== 'official.tasks' && (
            <CustomPluginView
              pluginId={customPluginId}
              realtimeTick={realtimeTick}
              onToast={showToast}
            />
          )}
          </Suspense>
        </div>

        {/* Global Incoming Call Ringing Overlay */}
        <IncomingCallModal
          invite={incomingCall}
          onAccept={(session) => {
            dismissNativeIncomingCall(incomingCall?.inviteId, incomingCall?.meetingId);
            setIncomingCall(null);
            setActiveTytalkSession(session);
          }}
          onAcceptP2p={(session) => {
            dismissNativeIncomingCall(incomingCall?.inviteId, incomingCall?.meetingId);
            setIncomingCall(null);
            setActiveP2pSession(session);
          }}
          onDismiss={() => {
            dismissNativeIncomingCall(incomingCall?.inviteId, incomingCall?.meetingId);
            setIncomingCall(null);
          }}
          onToast={showToast}
        />

        <GlobalSearchModal
          open={searchOpen}
          navItems={bootstrap.navItems}
          onClose={() => setSearchOpen(false)}
          onNavigate={(r) => navigateTo(r)}
          onQuickStartMeeting={
            bootstrap.plugins.some((p) => p.manifest.id === 'official.rtc-tytalk' && p.status === 'enabled')
              ? () => void handleQuickStartTytalkMeeting()
              : undefined
          }
          onOpenDiagnostics={() => setConnDiagOpen(true)}
          onCycleTheme={cycleQuickTheme}
          onToggleLocale={toggleLocale}
          onOpenWorkspaces={
            bootstrap.authMode === 'multi-user' ? () => setWorkspaceModalOpen(true) : undefined
          }
        />

        {quickCreateOpen && (
          <div
            className="fixed inset-0 z-[65] bg-black/35"
            onClick={() => setQuickCreateOpen(false)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="fixed top-14 right-3 sm:right-6 w-64 rounded-2xl border border-slate-700/90 bg-slate-900/98 backdrop-blur-xl shadow-2xl p-2 space-y-1 text-slate-100"
            >
              <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                {l('快速发起', 'Quick Create')}
              </div>
              {bootstrap.plugins.some((p) => p.manifest.id === 'official.rtc-tytalk' && p.status === 'enabled') && (
                <button
                  type="button"
                  disabled={startingQuickMeeting}
                  onClick={() => void handleQuickStartTytalkMeeting()}
                  className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl hover:bg-emerald-500/15 text-left text-xs font-semibold text-emerald-300 cursor-pointer disabled:opacity-50"
                >
                  <Video className="w-4 h-4 shrink-0" />
                  <span>{startingQuickMeeting ? l('正在建房...', 'Starting...') : l('发起即时 TyTalk 会议', 'Instant TyTalk Meeting')}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => { setQuickCreateOpen(false); navigateTo('/im'); }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl hover:bg-slate-800 text-left text-xs text-slate-200 cursor-pointer"
              >
                <MessageSquare className="w-4 h-4 text-indigo-400 shrink-0" />
                <span>{l('发消息 / 建群聊', 'Team Chat')}</span>
              </button>
              <button
                type="button"
                onClick={() => { setQuickCreateOpen(false); navigateTo('/tasks?new=1'); }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl hover:bg-slate-800 text-left text-xs text-slate-200 cursor-pointer"
              >
                <CheckSquare className="w-4 h-4 text-amber-400 shrink-0" />
                <span>{l('新建待办任务', 'New Task')}</span>
              </button>
              <button
                type="button"
                onClick={() => { setQuickCreateOpen(false); navigateTo('/docs'); }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl hover:bg-slate-800 text-left text-xs text-slate-200 cursor-pointer"
              >
                <BookOpen className="w-4 h-4 text-sky-400 shrink-0" />
                <span>{l('打开知识库文档', 'Knowledge Docs')}</span>
              </button>
              <button
                type="button"
                onClick={() => { setQuickCreateOpen(false); navigateTo('/calendar'); }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl hover:bg-slate-800 text-left text-xs text-slate-200 cursor-pointer"
              >
                <Calendar className="w-4 h-4 text-violet-400 shrink-0" />
                <span>{l('预约团队日程', 'Schedule Event')}</span>
              </button>
              <div className="border-t border-slate-800 my-1" />
              <button
                type="button"
                onClick={() => { setQuickCreateOpen(false); setConnDiagOpen(true); }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl hover:bg-slate-800 text-left text-xs text-slate-300 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>{l('网络与实时连接诊断', 'Connection Diagnostics')}</span>
              </button>
            </div>
          </div>
        )}

        {copilotOpen && (
          <Suspense fallback={null}>
            <WorkspaceCopilotDrawer
              open={copilotOpen}
              onClose={() => setCopilotOpen(false)}
              onNavigate={(r) => navigateTo(r)}
              onToast={showToast}
            />
          </Suspense>
        )}

        <WorkspaceSwitcherModal
          open={workspaceModalOpen}
          bootstrap={bootstrap}
          onClose={() => setWorkspaceModalOpen(false)}
          onWorkspaceSwitched={handleWorkspaceSwitched}
          onRefreshBootstrap={() => void loadBootstrap()}
          onToast={showToast}
        />

        <NotificationDrawer
          open={notifOpen}
          items={notifications}
          onClose={() => setNotifOpen(false)}
          onMarkAllRead={() =>
            setNotifications((prev) => prev.map((n) => ({ ...n, read: true })))
          }
          onClear={() => setNotifications([])}
          onClickItem={(item) => {
            setNotifications((prev) =>
              prev.map((n) => (n.id === item.id ? { ...n, read: true } : n))
            );
            navigateTo(item.route);
            setNotifOpen(false);
          }}
        />

        {toast && (
          <div className="fixed top-14 left-1/2 -translate-x-1/2 z-[60] pointer-events-none px-4 w-full max-w-xl flex justify-center">
            <div
              role={toast.tone === 'error' ? 'alert' : 'status'}
              aria-live={toast.tone === 'error' ? 'assertive' : 'polite'}
              className={`pointer-events-auto flex items-center gap-2.5 pl-3.5 pr-2 py-2.5 rounded-2xl border text-xs font-medium shadow-2xl backdrop-blur-xl max-w-full ${
                toast.tone === 'error'
                  ? 'bg-rose-950/95 border-rose-500/50 text-rose-200'
                  : 'bg-slate-900/95 border-slate-700/90 text-slate-100'
              }`}
            >
              {toast.tone === 'error' ? (
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              )}
              <span className="leading-snug break-words">{toast.msg}</span>
              <button
                type="button"
                onClick={() => {
                  if (toastTimerRef.current !== null) {
                    window.clearTimeout(toastTimerRef.current);
                    toastTimerRef.current = null;
                  }
                  setToast(null);
                }}
                aria-label={l('关闭提示', 'Dismiss')}
                className={`p-1 rounded-lg transition cursor-pointer shrink-0 ${
                  toast.tone === 'error'
                    ? 'text-rose-300/80 hover:text-rose-100 hover:bg-rose-500/20'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800'
                }`}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </main>

      <ConnectionDiagnosticsModal
        open={connDiagOpen}
        status={rtStatus}
        canSwitchServer={Boolean(nativeClient || activeServerUrl)}
        canLogout={bootstrap.authMode === 'multi-user'}
        onRefreshBootstrap={loadBootstrap}
        onSwitchServer={() => setServerGateOpen(true)}
        onLogout={() => void handleLogout()}
        onToast={showToast}
        onClose={() => setConnDiagOpen(false)}
      />

      {/* ==================== Mobile Bottom Navigation Bar (< 768px) ==================== */}
      <nav className="md:hidden safe-pb shrink-0 border-t border-slate-800 bg-slate-900/95">
        <div
          className="grid h-14 px-1"
          style={{ gridTemplateColumns: `repeat(${mobileQuickTabs.length}, minmax(0, 1fr))` }}
        >
          {mobileQuickTabs.map((tab) => {
            const active =
              tab.route === '__more__' ? mobileDrawerOpen || isOverflowRouteActive : routePath === tab.route;
            return (
              <button
                key={tab.route}
                type="button"
                onClick={() => {
                  if (tab.route === '__more__') setMobileDrawerOpen(true);
                  else navigateTo(tab.route);
                }}
                className={`relative flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition cursor-pointer ${
                  active ? 'text-indigo-400' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <span className="relative">
                  {tab.icon === 'home' && <Home className="w-4 h-4" />}
                  {tab.icon === 'im' && <MessageSquare className="w-4 h-4" />}
                  {tab.icon === 'docs' && <BookOpen className="w-4 h-4" />}
                  {tab.icon === 'tasks' && <CheckSquare className="w-4 h-4" />}
                  {tab.icon === 'more' && <LayoutGrid className="w-4 h-4" />}
                  {tab.badge && tab.badge > 0 ? (
                    <span className="keep-white absolute -top-1.5 -right-2.5 min-w-[14px] h-3.5 px-1 rounded-full bg-rose-500 text-[9px] font-bold text-white flex items-center justify-center">
                      {tab.badge > 99 ? '99+' : tab.badge}
                    </span>
                  ) : null}
                </span>
                <span className="truncate max-w-full px-1">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
