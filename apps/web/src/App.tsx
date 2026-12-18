import { busyCallLabel, incomingDisposition } from './lib/call-availability';
import { stopStreamTracks } from './lib/media-permissions';
import { matchesRtcEnd } from './lib/realtime-sync';
import {useSiteAlerts} from './lib/useSiteAlerts';
import { Suspense, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpToLine,
  Bell,
  BookOpen,
  Bot,
  Briefcase,
  Building2,
  Calendar,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Download,
  GripVertical,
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
  RotateCcw,
  Search,
  ScanLine,
  Server,
  Settings,
  Shield,
  SlidersHorizontal,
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
  clearLoggingOut,
  projectInviteFromSearch,
  teamInviteFromSearch,
  connectRealtime,
  forceReconnectRealtime,
  getRealtimeStatus,
  getActiveServerToken,
  invokePluginAction,
  isLoggingOutNow,
  isNativeClient,
  joinPublicLobbyApi,
  markLoggingOut,
  resolveApiUrl,
  setActiveServerToken,
  stopRealtimeSyncEngine,
  subscribeRealtimeStatus,
  subscribeSessionExpired,
  type BootstrapData,
  type RealtimeStatusSnapshot,
} from './api';
import {
  getActiveServerProfile,
  getActiveServerUrl,
  requiresServerOnboarding,
  saveServerProfile,
  setActiveServerId,
} from './lib/server-connection';
import {
  clearPendingIntent,
  loadPendingIntent,
  markIntentExecuted,
  resolveIntentFromLocation,
  savePendingIntent,
  stripIntentParamsFromUrl,
  wasIntentRecentlyExecuted,
  type UserIntent,
} from './lib/intent-router';
import {
  CLIENT_VERSION_TAG,
  GITHUB_RELEASES_URL,
  detectClientPlatform,
  evaluateServerClientCompatibility,
  setServerClientUpdateSources,
} from './lib/app-version';
import {
  clearClientCache,
  readHotCache,
  setActiveCacheWorkspaceId,
  writeHotCache,
} from './lib/client-cache';
import { nativeOAuthCoordinator } from './lib/native-oauth';
import {
  checkForClientUpdates,
  checkForClientUpdatesIfStale,
  isAndroidInAppUpdater,
  isTauriDesktop,
  reopenDesktopUpdateBanner,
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
import { PLAY_BUILD, PLAY_URL } from './lib/distribution';
import { ForcePasswordChangeGate } from './components/ForcePasswordChangeGate';
import { ConnectionDiagnosticsModal } from './components/ConnectionDiagnosticsModal';
import { useI18n } from './i18n';
import { useTheme } from './theme';
import { useCategorizedNavigation } from './lib/nav-preferences';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { IncomingCallModal, type IncomingCallInvite } from './components/IncomingCallModal';
import { notificationTarget, mentionsMe } from './lib/inbox';
import { TeamInbox } from './components/TeamInbox';
import { NotificationDrawer, type NotificationItem } from './components/NotificationDrawer';
import { NebulaLoomLogo } from './components/NebulaLoomLogo';
import { LocaleSelector } from './components/LocaleSelector';
import type { P2pJoinSession } from './components/P2pRoomPanel';
import { ServerConnectionGate } from './components/ServerConnectionGate';
import type { TytalkJoinSession } from './components/TytalkRoomPanel';
import { ScanDialog } from './components/ScanDialog';
import { TeamInviteDialog } from './components/TeamInviteDialog';
import { WorkspaceSwitcherModal } from './components/WorkspaceSwitcherModal';
import { AuthGate } from './views/AuthGate';
import { HomeDashboardView } from './views/HomeDashboardView';
import { lazyWithRetry } from './lib/lazy-retry';

// Route-level code-splitting: keep cold boot ultra-fast (<500KB) and never pull 11MB Univer Sheets on startup!
// Uses lazyWithRetry so already-open tabs seamlessly auto-reload if a new build changes chunk hashes.
const loadImView = () => import('./views/ImView').then((m) => ({ default: m.ImView }));
const loadDocsView = () => import('./views/DocsView').then((m) => ({ default: m.DocsView }));
const loadTasksView = () => import('./views/TasksView').then((m) => ({ default: m.TasksView }));
const loadTytalkView = () => import('./views/TytalkView').then((m) => ({ default: m.TytalkView }));

const ImView = lazyWithRetry(loadImView);
const DocsView = lazyWithRetry(loadDocsView);
const TasksView = lazyWithRetry(loadTasksView);
const TytalkView = lazyWithRetry(loadTytalkView);
const AutomationView = lazyWithRetry(() => import('./views/AutomationView').then((m) => ({ default: m.AutomationView })));
const BaseView = lazyWithRetry(() => import('./views/BaseView').then((m) => ({ default: m.BaseView })));
const CalendarView = lazyWithRetry(() => import('./views/CalendarView').then((m) => ({ default: m.CalendarView })));
const CustomPluginView = lazyWithRetry(() => import('./views/CustomPluginView').then((m) => ({ default: m.CustomPluginView })));
const HarnessAndStudioView = lazyWithRetry(() => import('./views/HarnessAndStudioView').then((m) => ({ default: m.HarnessAndStudioView })));
const PluginStudioWorkbenchView = lazyWithRetry(() => import('./views/PluginStudioWorkbenchView').then((m) => ({ default: m.PluginStudioWorkbenchView })));
const IntegrationsView = lazyWithRetry(() => import('./views/IntegrationsView').then((m) => ({ default: m.IntegrationsView })));
const MailView = lazyWithRetry(() => import('./views/MailView').then((m) => ({ default: m.MailView })));
const MinutesView = lazyWithRetry(() => import('./views/MinutesView').then((m) => ({ default: m.MinutesView })));
const OaView = lazyWithRetry(() => import('./views/OaView').then((m) => ({ default: m.OaView })));
const OpenClawView = lazyWithRetry(() => import('./views/OpenClawView').then((m) => ({ default: m.OpenClawView })));
const OrgView = lazyWithRetry(() => import('./views/OrgView').then((m) => ({ default: m.OrgView })));
const ProjectsView = lazyWithRetry(() => import('./views/ProjectsView').then((m) => ({ default: m.ProjectsView })));
const PluginsAndSecurityView = lazyWithRetry(() => import('./views/PluginsAndSecurityView').then((m) => ({ default: m.PluginsAndSecurityView })));
const PublicMeetingJoinView = lazyWithRetry(() => import('./views/PublicMeetingJoinView').then((m) => ({ default: m.PublicMeetingJoinView })));
const PublicSharedDocView = lazyWithRetry(() => import('./views/PublicSharedDocView').then((m) => ({ default: m.PublicSharedDocView })));
const RtcP2pView = lazyWithRetry(() => import('./views/RtcP2pView').then((m) => ({ default: m.RtcP2pView })));
const SettingsView = lazyWithRetry(() => import('./views/SettingsView').then((m) => ({ default: m.SettingsView })));
const TytalkRoomPanel = lazyWithRetry(() => import('./components/TytalkRoomPanel').then((m) => ({ default: m.TytalkRoomPanel })));
const P2pRoomPanel = lazyWithRetry(() => import('./components/P2pRoomPanel').then((m) => ({ default: m.P2pRoomPanel })));
const WorkspaceCopilotDrawer = lazyWithRetry(() => import('./components/WorkspaceCopilotDrawer').then((m) => ({ default: m.WorkspaceCopilotDrawer })));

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
  if (name === 'home') return <Home className={className} />;
  if (name === 'briefcase') return <Briefcase className={className} />;
  if (name === 'shield') return <Shield className={className} />;
  if (name === 'settings') return <Settings className={className} />;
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
    '/minutes', '/tasks',
    '/home',
    '/projects',
    '/im',
    '/docs',
    '/base',
    '/calendar',
    '/mail',
    '/oa',
    '/rtc-p2p',
    '/tytalk',
    '/openclaw',
    '/automation',
    '/org',
    '/integrations',
    '/studio',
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
    let periodicTimer: number | undefined;
    const supportsAutoUpdate = isTauriDesktop() || isAndroidInAppUpdater();
    if (supportsAutoUpdate) {
      timer = window.setTimeout(() => {
        void checkForClientUpdates({ silent: true });
      }, 1200);
      // Periodically re-check every 2 hours while app remains open
      periodicTimer = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          void checkForClientUpdatesIfStale(2 * 60 * 60_000);
        }
      }, 2 * 60 * 60_000);
    }
    const onVisChange = () => {
      if (document.visibilityState === 'visible') {
        void resumePendingAndroidInstallIfAllowed();
        if (supportsAutoUpdate) {
          void checkForClientUpdatesIfStale(30 * 60_000);
        }
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      cleanupShell();
      document.removeEventListener('visibilitychange', onVisChange);
      if (timer !== undefined) window.clearTimeout(timer);
      if (periodicTimer !== undefined) window.clearInterval(periodicTimer);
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
  const { locale, isEn, brandName, toggleLocale, l, localizeNavLabel, localizeText } = useI18n();
  const { effectiveTheme, cycleQuickTheme } = useTheme();
  const desktopUpdater = useDesktopUpdater();
  const macDesktop = isMacDesktop();
  const hasDesktopUpdateBadge =
    desktopUpdater.supported &&
    (desktopUpdater.status === 'available' ||
      desktopUpdater.status === 'downloading' ||
      desktopUpdater.status === 'installing' ||
      desktopUpdater.status === 'permission-required' ||
      desktopUpdater.status === 'installer-launched' ||
      desktopUpdater.status === 'ready-to-relaunch');
  const [bootstrap, setBootstrap] = useState<BootstrapData | null>(() => {
    if (requiresServerOnboarding()) return null;
    const cached = normalizeBootstrapData(readHotCache<BootstrapData>('bootstrap'));
    // Never flash a stale logged-out AuthGate from hot cache before live /api/bootstrap validates the session
    if (cached && cached.authMode === 'multi-user' && !cached.principal) {
      return null;
    }
    return cached;
  });
  const {
    pinnedItems: pinnedNavItems,
    moreWorkspaceItems,
    visibleAdminItems,
    isAdminOrDev,
    isCustomized: navPinsCustomized,
    isPinned: isNavPinned,
    togglePin: toggleNavPin,
    unpinRoute: unpinNavRoute,
    reorderPinned: reorderNavPinned,
    movePin: moveNavPin,
    movePinToTop: moveNavPinToTop,
    resetPins: resetNavPins,
    activeRtcRoute,
  } = useCategorizedNavigation(bootstrap);
  const [navEditMode, setNavEditMode] = useState(false);
  const [draggingNavRoute, setDraggingNavRoute] = useState<string | null>(null);
  const [dragOverNav, setDragOverNav] = useState<{
    route: string;
    position: 'before' | 'after';
  } | null>(null);
  const [dragOverMoreZone, setDragOverMoreZone] = useState(false);
  const [navContextMenu, setNavContextMenu] = useState<{
    route: string;
    label: string;
    pinned: boolean;
    x: number;
    y: number;
  } | null>(null);
  const [serverGateOpen, setServerGateOpen] = useState<boolean>(() => requiresServerOnboarding());
  const [connectionError, setConnectionError] = useState<string>('');
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState<string>('');
  const [sessionExpiredModal, setSessionExpiredModal] = useState<{ reason: string } | null>(null);
  const sessionExpiredModalRef = useRef<{ reason: string } | null>(null);
  sessionExpiredModalRef.current = sessionExpiredModal;
  const [lastKnownUsername, setLastKnownUsername] = useState<string>('');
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
  const bootstrapRequestIdRef = useRef(0);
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
  const [scanOpen, setScanOpen] = useState(false);
  const [scanInitialIntent, setScanInitialIntent] = useState<UserIntent | null>(null);
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);
  const intentScopeKey = getActiveServerUrl() || (typeof window !== 'undefined' ? window.location.origin : 'default');
  const [pendingIntent, setPendingIntent] = useState<UserIntent | null>(() => {
    if (typeof window === 'undefined') return null;
    return resolveIntentFromLocation() ?? loadPendingIntent(intentScopeKey);
  });
  const rememberPendingIntent = (next: UserIntent | null) => {
    setPendingIntent(next);
    if (next) savePendingIntent(next, intentScopeKey);
    else clearPendingIntent(intentScopeKey);
  };
  const inviteKey = `nebulaloom_pending_fed_join:${getActiveServerUrl()}`;
  const [pendingFedJoin, setPendingFedJoin] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const fromUrl = teamInviteFromSearch(window.location.search);
    try { return fromUrl || window.sessionStorage.getItem(inviteKey); } catch { return fromUrl; }
  });
  const rememberInvite = (value: string) => {
    setPendingFedJoin(value.trim() || null);
    try {
      if (value.trim()) window.sessionStorage.setItem(inviteKey, value.trim());
      else window.sessionStorage.removeItem(inviteKey);
    } catch { /* in-memory state still works without storage */ }
  };
  const clearInvitation = (dismiss = true) => {
    if (dismiss) setPendingFedJoin(null);
    try { window.sessionStorage.removeItem(inviteKey); } catch { /* storage unavailable */ }
  };
  const projectInviteKey = `nebulaloom_pending_project_invite:${getActiveServerUrl()}`;
  const redirectedProjectInviteRef = useRef<string | null>(null);
  const [pendingProjectInvite, setPendingProjectInvite] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const fromUrl = projectInviteFromSearch(window.location.search);
    try { return fromUrl || window.sessionStorage.getItem(projectInviteKey); } catch { return fromUrl; }
  });
  const rememberProjectInvite = (value: string) => {
    setPendingProjectInvite(value.trim() || null);
    try {
      if (value.trim()) window.sessionStorage.setItem(projectInviteKey, value.trim());
      else window.sessionStorage.removeItem(projectInviteKey);
    } catch { /* in-memory state still works without storage */ }
  };
  const clearProjectInvite = () => {
    redirectedProjectInviteRef.current = null;
    setPendingProjectInvite(null);
    try { window.sessionStorage.removeItem(projectInviteKey); } catch { /* storage unavailable */ }
  };
  // App-level native OAuth success listener: mounted once at root so AuthGate remounts never lose completion
  useEffect(() => {
    if (!isNativeClient()) return;
    nativeOAuthCoordinator.ensureNativeListeners();
    return nativeOAuthCoordinator.subscribeAuthSuccess(() => {
      clearLoggingOut();
      setSessionExpiredNotice('');
      void loadBootstrap();
    });
  }, []);

  // Capture incoming URL intents once on mount, persist across login/OAuth, and strip transient query params
  useEffect(() => {
    const url = new URL(window.location.href);
    const incomingIntent = resolveIntentFromLocation();
    const incomingTeam = teamInviteFromSearch(url.search);
    const incomingProj = projectInviteFromSearch(url.search);
    if (incomingIntent) {
      rememberPendingIntent(incomingIntent);
    }
    if (incomingTeam) rememberInvite(incomingTeam);
    if (incomingProj) rememberProjectInvite(incomingProj);
    if (stripIntentParamsFromUrl(url)) {
      try {
        window.history.replaceState(window.history.state, '', url);
      } catch {
        // ignore restricted history environments
      }
    }
  }, []);
  // Resume persisted pending intent automatically once signed in (with 60s idempotency dedupe guard)
  useEffect(() => {
    if (!bootstrap?.principal || bootstrap.principal.mustChangePassword) return;
    if (pendingIntent) {
      if (wasIntentRecentlyExecuted(pendingIntent.idempotencyKey)) {
        rememberPendingIntent(null);
        return;
      }
      markIntentExecuted(pendingIntent.idempotencyKey);
      const next = pendingIntent;
      rememberPendingIntent(null);
      if (next.kind === 'join_team') {
        rememberInvite(next.invite);
        return;
      }
      if (next.kind === 'join_project') {
        redirectedProjectInviteRef.current = next.invite.trim();
        rememberProjectInvite(next.invite);
        navigateTo('/projects');
        return;
      }
      if (next.kind === 'add_contact' || next.kind === 'connect_site') {
        setScanInitialIntent(next);
        setScanOpen(true);
        return;
      }
      if (next.kind === 'join_meeting') {
        if (next.path.startsWith('/meet/')) window.location.assign(next.path);
        else navigateTo(next.path);
        return;
      }
      if (next.kind === 'open_doc') {
        if (next.mode === 'public' && next.path.startsWith('/share/doc/')) window.location.assign(next.path);
        else navigateTo(next.path);
        return;
      }
    }
    if (pendingProjectInvite && redirectedProjectInviteRef.current !== pendingProjectInvite) {
      redirectedProjectInviteRef.current = pendingProjectInvite;
      const curBase = route.split('?')[0] ?? route;
      if (curBase !== '/projects') {
        navigateTo('/projects');
      }
    }
  }, [pendingIntent, pendingProjectInvite, bootstrap?.principal?.id, bootstrap?.principal?.mustChangePassword]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [imUnreadTotal, setImUnreadTotal] = useState(0);
  const [activeTytalkSession, setActiveTytalkSession] = useState<TytalkJoinSession | null>(null);
  const [activeP2pSession, setActiveP2pSession] = useState<P2pJoinSession | null>(null);
  const activeTytalkSessionRef = useRef<TytalkJoinSession | null>(null);
  const activeP2pSessionRef = useRef<P2pJoinSession | null>(null);
  activeTytalkSessionRef.current = activeTytalkSession;
  activeP2pSessionRef.current = activeP2pSession;
  const [incomingCall, setIncomingCall] = useState<IncomingCallInvite | null>(null);
  const ringingRef = useRef<IncomingCallInvite | null>(null);
  const answeringRef = useRef<string | null>(null);
  ringingRef.current = incomingCall;
  const currentMeetingIds = () => [activeTytalkSessionRef.current?.meetingId, activeP2pSessionRef.current?.meetingId];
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
    if (currentMeetingIds().some(Boolean)) {
      showToast(l('请先结束当前通话或会议', 'End your current call or meeting first.'));
      return;
    }
    setQuickCreateOpen(false);
    setStartingQuickMeeting(true);
    try {
      const res = await invokePluginAction<{ session: TytalkJoinSession }>(
        'official.rtc-tytalk',
        'start_meeting',
        { channelId: null }
      );
      if (res.result?.session) {
        enterCall(res.result.session);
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

  const triggerSessionExpiredPrompt = (reason: string) => {
    const cleanReason =
      reason ||
      l(
        '当前登录凭证已过期或已被撤销 (HTTP 401)，请重新登录或切换账号。',
        'Your session has expired or been revoked (HTTP 401). Please sign in again.'
      );
    // Halt realtime polling immediately and suppress cascading error toasts
    stopRealtimeSyncEngine();
    setToast(null);
    setConnDiagOpen(false);
    setSessionExpiredModal((prev) => prev ?? { reason: cleanReason });
  };

  // Global 401 interceptor: unify all 401 responses into a single clear "Session Expired" dialog
  // with a 1-click "Re-login / Switch Account" button instead of cascading error toasts.
  useEffect(() => {
    return subscribeSessionExpired((reason) => {
      if (isLoggingOutNow()) {
        return;
      }
      if (!bootstrap?.principal) {
        // Already on or heading to AuthGate
        setActiveServerToken(null);
        clearClientCache();
        setSessionExpiredNotice(reason);
        return;
      }
      triggerSessionExpiredPrompt(reason);
    });
  }, [bootstrap?.principal?.id]);

  // When realtime sync detects HTTP 401 / WS 4401 (auth_expired), verify once against /api/bootstrap
  // and immediately surface the unified "Session Expired" dialog instead of stranding the user.
  const authRecoveryInFlightRef = useRef(false);
  useEffect(() => {
    if (rtStatus.lastErrorCode !== 'auth_expired') return;
    if (!bootstrap || bootstrap.authMode !== 'multi-user' || !bootstrap.principal) return;
    if (sessionExpiredModalRef.current || authRecoveryInFlightRef.current) return;
    authRecoveryInFlightRef.current = true;
    const token = getActiveServerToken();
    const hdrs: Record<string, string> = { Accept: 'application/json' };
    if (token) hdrs['Authorization'] = `Bearer ${token}`;
    void fetch(resolveApiUrl('/api/bootstrap'), {
      method: 'GET',
      credentials: 'include',
      headers: hdrs,
    })
      .then(async (res) => {
        if (res.status === 401) {
          triggerSessionExpiredPrompt(
            rtStatus.lastError ||
              l(
                '登录已过期或凭证已被撤销 (HTTP 401)，请重新登录或切换账号',
                'Session expired or revoked (HTTP 401) — please sign in again'
              )
          );
          return;
        }
        if (!res.ok) return;
        const rawData = (await res.json().catch(() => null)) as BootstrapData | null;
        const data = normalizeBootstrapData(rawData);
        if (data && data.authMode === 'multi-user' && !data.principal) {
          triggerSessionExpiredPrompt(
            rtStatus.lastError ||
              l(
                '登录已过期或凭证已被撤销 (HTTP 401)，请重新登录或切换账号',
                'Session expired or revoked (HTTP 401) — please sign in again'
              )
          );
        } else if (data?.principal) {
          setBootstrap(data);
          void forceReconnectRealtime();
        }
      })
      .catch(() => {
        // Pure network error — keep offline diagnostics retryable without falsely claiming session expired
      })
      .finally(() => {
        authRecoveryInFlightRef.current = false;
      });
  }, [rtStatus.lastErrorCode, bootstrap?.principal?.id]);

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
        setNavEditMode(false);
        setNavContextMenu(null);
        setProfileMenuOpen(false);
        setQuickCreateOpen(false);
        setConnDiagOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const showToast = (msg: string, tone: 'info' | 'error' = 'info') => {
    // Suppress cascading error toasts once the unified Session Expired dialog is displayed
    if (tone === 'error' && sessionExpiredModalRef.current) {
      return;
    }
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

  const siteAlerts = useSiteAlerts(!serverGateOpen && !sessionExpiredModal && !bootstrap?.principal?.mustChangePassword
    ? bootstrap?.principal?.id : undefined, () => showToast(l('其他站点有新消息，请查看消息中心。','New messages on another site. Open Inbox.')));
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

  // The same gate covers live WS, reconnect, pending invites and an old native
  // answer action. Do not start a ringtone or pre-capture over an active call.
  const receiveInvite = (inv: IncomingCallInvite, nativeAnswer = false) => {
    const disposition = incomingDisposition(inv.meetingId, currentMeetingIds(),
      answeringRef.current ?? ringingRef.current?.meetingId);
    if (disposition !== 'ring') {
      dismissNativeIncomingCall(inv.inviteId, inv.meetingId);
      if (disposition === 'busy') {
        const provider = inv.providerPluginId === 'official.rtc-p2p' ? 'official.rtc-p2p' : 'official.rtc-tytalk';
        void invokePluginAction(provider, 'respond_call', {
          inviteId: inv.inviteId, meetingId: inv.meetingId, decision: 'busy',
        }).catch(() => {});
        const id = `busy:${inv.inviteId}`;
        setNotifications(prev => prev.some(item => item.id === id) ? prev : [{
          id, topic: 'rtc.call.busy_missed', title: l('忙线时的未接来电', 'Missed while busy'),
          body: inv.inviterName, route: notificationTarget('/im', inv.channelId), read: false,
          timestamp: new Date().toISOString(),
        }, ...prev.slice(0, 49)]);
      }
      return false;
    }
    if (answeringRef.current || (!nativeAnswer && ringingRef.current?.inviteId === inv.inviteId)) return false;
    if (!nativeAnswer) {
      ringingRef.current = inv;
      setIncomingCall(inv);
    }
    return true;
  };

  const enterCall = (session: TytalkJoinSession | P2pJoinSession) => {
    const isP2p = 'providerPluginId' in session && session.providerPluginId === 'official.rtc-p2p';
    const active = currentMeetingIds();
    if (active.some(Boolean)) {
      void session.preAcquiredMicPromise?.then(r => stopStreamTracks(r.stream));
      void session.preAcquiredCamPromise?.then(r => stopStreamTracks(r.stream));
      if (!active.includes(session.meetingId)) {
        void invokePluginAction(isP2p ? 'official.rtc-p2p' : 'official.rtc-tytalk', 'leave_meeting',
          { meetingId: session.meetingId }).catch(() => {});
        showToast(l('请先结束当前通话或会议', 'End your current call or meeting first.'));
      }
      return;
    }
    if (isP2p) {
      activeP2pSessionRef.current = session as P2pJoinSession;
      setActiveP2pSession(activeP2pSessionRef.current);
    } else {
      activeTytalkSessionRef.current = session as TytalkJoinSession;
      setActiveTytalkSession(activeTytalkSessionRef.current);
    }
    const pending = ringingRef.current;
    if (pending) {
      setIncomingCall(null);
      ringingRef.current = null;
      if (pending.meetingId !== session.meetingId) receiveInvite(pending);
    }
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
        for (const invite of res.result.invites ?? []) {
          receiveInvite({ ...invite, providerPluginId: invite.providerPluginId || pid });
        }
      } catch {
        // RTC plugin may be disabled
      }
    }
  };

  const loadBootstrap = async () => {
    const reqId = ++bootstrapRequestIdRef.current;
    if (requiresServerOnboarding()) {
      setBootstrap(null);
      setServerGateOpen(true);
      return;
    }
    try {
      setConnectionError('');
      const rawData = await apiRequest<BootstrapData>('/api/bootstrap');
      if (reqId !== bootstrapRequestIdRef.current || isLoggingOutNow()) {
        return;
      }
      const data = normalizeBootstrapData(rawData);
      if (!data) {
        throw new Error(
          l(
            '服务器返回了空的初始化配置，请检查服务器地址是否正确',
            'Server returned an empty bootstrap payload. Please check the server URL.'
          )
        );
      }
      setServerClientUpdateSources(data);
      if (isTauriDesktop() || isAndroidInAppUpdater()) {
        const compat = evaluateServerClientCompatibility(data);
        if (compat.tier === 'update_recommended' || compat.tier === 'incompatible_too_old') {
          void checkForClientUpdatesIfStale(60_000, true);
        }
      }
      if (data.authMode === 'multi-user' && !data.principal) {
        setActiveServerToken(null);
        clearClientCache();
        setBootstrap(data);
      } else {
        setSessionExpiredNotice('');
        if (data.principal?.username) {
          setLastKnownUsername(data.principal.username);
        }
        if (data.principal?.workspaceId) {
          setActiveCacheWorkspaceId(data.principal.workspaceId);
        }
        setBootstrap(data);
        writeHotCache('bootstrap', data);
      }
      setRoute((cur) => {
        const base = cur.split('?')[0] ?? cur;
        if (
          base === '/home' ||
          base === '/projects' ||
          base === '/studio' ||
          base === '/harness' ||
          base === '/plugins' ||
          base === '/settings'
        ) {
          return cur;
        }
        const exists = data.navItems.some((n) => n.route === base);
        return exists ? cur : '/home';
      });
      if (data.principal && !data.principal.mustChangePassword) {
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
        workspaceId: bootstrap.principal?.workspaceId,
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
        if (!receiveInvite(inv, true)) return;
        answeringRef.current = inv.meetingId;
        const targetPlugin = inv.providerPluginId === 'official.rtc-p2p' ? 'official.rtc-p2p' : 'official.rtc-tytalk';
        setIncomingCall(null);
        void invokePluginAction<{ accepted: boolean; status?: string; session?: TytalkJoinSession | P2pJoinSession }>(
          targetPlugin,
          'respond_call',
          {
            inviteId: inv.inviteId,
            meetingId: inv.meetingId,
            decision: 'accept',
          }
        )
          .then((res) => {
            if (res.result.status === 'busy') showToast(l('请先结束当前通话或会议', 'End your current call or meeting first.'));
            if (res.result.accepted && res.result.session) {
              if (targetPlugin === 'official.rtc-p2p') {
                enterCall({
                  ...(res.result.session as P2pJoinSession),
                  joinSource: 'callee_accept',
                  initialMic: 'on',
                  initialCamera: inv.callType === 'video' && inv.mode !== 'meeting' ? 'on' : 'off',
                });
              } else {
                enterCall({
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
          }).finally(() => { answeringRef.current = null; });
      }
    });
    return () => {
      window.clearTimeout(bgSyncTimer);
      unsubscribeNativeActions();
    };
  }, [bootstrap?.principal?.id, bootstrap?.principal?.workspaceId, bootstrap?.instanceFingerprint, serverGeneration]);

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
        if (!receiveInvite(p as unknown as IncomingCallInvite)) return;
      } else if (ev.topic === 'rtc.call.busy_missed') {
        if (p.calleeId !== currentUserId) return;
        const id = `busy:${ev.eventSeq ?? ev.timestamp}:${p.inviterId}`;
        setNotifications(prev => prev.some(item => item.id === id) ? prev : [{
          id, topic: ev.topic, title: l('忙线时的未接来电', 'Missed while busy'),
          body: `${String(p.inviterName ?? '')} · ${p.callType === 'video' ? l('视频通话', 'Video call') : l('语音通话', 'Voice call')}`,
          route: notificationTarget('/im', p.channelId), read: false,
          timestamp: ev.timestamp ?? new Date().toISOString(),
        }, ...prev.slice(0, 49)]);
        return;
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
        const endedMeetingId = p.meetingId ?? p.id;
        setIncomingCall((cur) => (cur && cur.meetingId === endedMeetingId ? null : cur));
        const reason = typeof p.endReason === 'string' ? p.endReason : undefined;
        const endMsg =
          reason === 'peer_timeout'
            ? l('对方网络连接超时，通话已结束', 'Peer connection timed out — call ended')
            : reason === 'peer_left'
            ? l('对方已离开，通话已结束', 'Peer left — call ended')
            : reason === 'call_busy'
              ? busyCallLabel()
            : reason === 'call_declined'
              ? l('对方已拒绝接听', 'Call declined')
              : reason === 'call_missed'
                ? l('对方暂未接听，通话已结束', 'No answer — call ended')
                : reason === 'all_left'
                  ? l('所有成员已离开，会议已自动结束', 'All participants left — meeting ended')
                  : reason === 'creator_ended'
                    ? l('主持人已结束会议', 'Host ended the meeting')
                    : reason === 'group_duration_limit' || reason === 'free_tier_duration_limit'
                      ? l(
                          '本次多人会议已达 60 分钟上限并自动结束，可随时重开新会议继续',
                          'Group meeting reached the 60-minute limit and ended — start a new meeting to continue'
                        )
                      : l('通话或会议已结束', 'Call / meeting ended');
        if (ev.topic === 'rtc.p2p.ended') {
          setActiveP2pSession((cur) => {
            if (cur && matchesRtcEnd(cur, p)) {
              showToast(endMsg);
              return null;
            }
            return cur;
          });
        } else {
          setActiveTytalkSession((cur) => {
            if (cur && matchesRtcEnd(cur, p)) {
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
        ev.topic === 'im.message.updated' ||
        ev.topic === 'im.channel.pref.updated'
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
        ev.topic !== 'im.channel.pref.updated' &&
        ev.topic !== 'im.settings.updated' &&
        ev.topic !== 'im.bot.status' &&
        ev.topic !== 'openclaw.bot.status' &&
        ev.topic !== 'rtc.call.invited'
      ) {
        const eventActorId = String(
          p.actorId ?? p.updatedBy ?? p.senderId ?? p.authorId ?? p.createdBy ?? p.applicantId ?? ''
        );
        const isSelfOriginated = Boolean(eventActorId && currentUserId && eventActorId === currentUserId);
        let title = ev.topic;
        let body = '';
        let targetRoute = '/home';
        if (ev.topic === 'im.message.created' || ev.topic === 'im.message') {
          title = l('收到新的群聊/私聊消息', 'New Team Message');
          body = `${String(p.senderName ?? '')}${p.text ? `: ${String(p.text)}` : ''}`.trim();
          targetRoute = '/im';
        } else if (ev.topic === 'im.card.updated') {
          title = l('会话卡片状态已更新', 'Chat Card Updated');
          const card = p.card as { header?: { title?: string; badge?: string } } | undefined;
          body = [card?.header?.title, card?.header?.badge].filter(Boolean).join(' · ');
          targetRoute = '/im';
        } else if (ev.topic === 'rtc.call.incoming') {
          title = l('收到语音/视频通话呼叫', 'Incoming Call');
          body = `${String(p.inviterName ?? '')} · ${String(p.roomName ?? '')}`;
          targetRoute = p.channelId ? '/im' : '/tytalk';
        } else if (ev.topic === 'rtc.tytalk.ended' || ev.topic === 'rtc.p2p.ended') {
          title = l('通话或会议已结束', 'Call / Meeting Ended');
          body = String(p.roomName ?? '');
          targetRoute = p.channelId
            ? '/im'
            : ev.topic === 'rtc.p2p.ended'
              ? '/rtc-p2p'
              : '/tytalk';
        } else if (ev.topic === 'oa.approval') {
          title = l('OA 审批状态更新', 'Approval Workflow Update');
          body = String(p.title ?? p.approvalId ?? '');
          targetRoute = '/oa';
        } else if (ev.topic === 'tasks.updated') {
          title = l('协同待办看板有更新', 'Task Board Updated');
          body = `${String(p.action ?? 'update')} · ${String(p.taskId ?? '')}`;
          targetRoute = '/tasks';
        } else if (ev.topic === 'docs.comment' || ev.topic === 'docs.updated') {
          title = l('知识库文档协同动态', 'Knowledge Base Activity');
          body = `${String(p.action ?? 'update')} · ${String(p.docId ?? '')}`;
          targetRoute = p.docId ? `/docs?doc=${encodeURIComponent(String(p.docId))}` : '/docs';
        } else if (ev.topic === 'rtc.tytalk.started') {
          title = l('新的视频会议已发起', 'Meeting Started');
          body = String(p.roomName ?? '');
          targetRoute = '/tytalk';
        } else if (ev.topic === 'kernel.plugin.changed') {
          title = l('插件运行状态变更', 'Plugin Lifecycle Changed');
          body = `${String(p.pluginId ?? '')} → ${String(p.status ?? '')}`;
          targetRoute = '/plugins';
        }
        if (!isSelfOriginated) {
          setNotifications((prev) => [
            {
              id: `ntf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              topic: ev.topic,
              title,
              body,
              route: notificationTarget(targetRoute, p.channelId),
              mentioned: mentionsMe(p.mentions, bootstrap.principal!),
              read: false,
              timestamp: new Date().toISOString(),
            },
            ...prev.slice(0, 49),
          ]);
        }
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
            ? String(p.text || l('[收到一条新消息/卡片]', '[New message]'))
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
    }, {
      userId: currentUserId,
      onDuplicateRtcOutcome: (id, ended) => {
        if (ringingRef.current?.meetingId === id) {
          dismissNativeIncomingCall(ringingRef.current.inviteId, id);
          setIncomingCall(cur => cur?.meetingId === id ? null : cur);
        }
        if (ended) {
          setActiveTytalkSession(cur => cur?.meetingId === id ? null : cur);
          setActiveP2pSession(cur => cur?.meetingId === id ? null : cur);
        }
      },
      isMeetingActiveAuthoritative: (meetingId: string) =>
        activeTytalkSessionRef.current?.meetingId === meetingId ||
        activeP2pSessionRef.current?.meetingId === meetingId,
    });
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
    if (scanOpen) { setScanOpen(false); setScanInitialIntent(null); return; }
    if (quickCreateOpen) { setQuickCreateOpen(false); return; }
    if (connDiagOpen) { setConnDiagOpen(false); return; }
    if (navContextMenu) { setNavContextMenu(null); return; }
    if (searchOpen) { setSearchOpen(false); return; }
    if (copilotOpen) { setCopilotOpen(false); return; }
    if (notifOpen) { setNotifOpen(false); return; }
    if (workspaceModalOpen) { setWorkspaceModalOpen(false); return; }
    if (mobileDrawerOpen) { setMobileDrawerOpen(false); setNavEditMode(false); return; }
    if (appsLauncherOpen) { setAppsLauncherOpen(false); setNavEditMode(false); return; }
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
        ? l('工作台', 'Home')
        : baseRoute === '/projects'
          ? l('项目空间', 'Projects')
          : baseRoute === '/studio'
          ? l('插件工坊', 'Plugin Studio')
          : baseRoute === '/harness'
            ? 'AI Studio'
          : baseRoute === '/plugins'
            ? l('插件与安全', 'Plugins')
            : baseRoute === '/settings'
              ? l('偏好设置', 'Settings')
              : (() => {
                  const found = bootstrap?.navItems.find((n) => n.route === baseRoute);
                  return found ? localizeNavLabel(found.id, found.label) : brandName;
                })();
    void syncDesktopWindowBadgeAndTitle({ sectionTitle: section, unreadCount: imUnreadTotal + siteAlerts.count });
  }, [route, bootstrap?.navItems, imUnreadTotal, siteAlerts.count, locale]);

  const activeServerProfile = getActiveServerProfile();
  const activeServerUrl = getActiveServerUrl();
  const nativeClient = isNativeClient();

  if (serverGateOpen) {
    return (
      <ServerConnectionGate
        reason={connectionError || undefined}
        canDismiss={Boolean(bootstrap && (!nativeClient || activeServerUrl))}
        onConnected={() => {
          nativeOAuthCoordinator.invalidate('server_changed');
          rememberPendingIntent(null);
          clearInvitation();
          clearProjectInvite();
          setScanOpen(false);
          setScanInitialIntent(null);
          setWorkspaceModalOpen(false);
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
      <div className="nl-entry-viewport bg-slate-950 flex flex-col items-center justify-center gap-4 text-slate-400 text-sm">
        <NebulaLoomLogo size={48} className="animate-pulse" />
        <div>{l('正在连接工作空间...', 'Connecting to workspace...')}</div>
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
        noticeBanner={sessionExpiredNotice || null}
        invitation={pendingFedJoin || ''}
        pendingIntent={pendingIntent}
        onClearPendingIntent={() => {
          rememberPendingIntent(null);
          clearInvitation();
          clearProjectInvite();
        }}
        onInvitation={rememberInvite}
        initialUsername={lastKnownUsername || undefined}
        turnstile={bootstrap.turnstile}
        oauthProviders={bootstrap.oauthProviders}
        emailVerificationRequired={Boolean(bootstrap.emailVerificationRequired)}
        onAuthenticated={() => {
          nativeOAuthCoordinator.invalidate('other_auth');
          clearLoggingOut();
          setSessionExpiredNotice('');
          void loadBootstrap();
        }}
        onSwitchServer={() => {
          nativeOAuthCoordinator.invalidate('server_changed');
          setServerGateOpen(true);
        }}
      />
    );
  }

  /**
   * Local-first, failure-proof sign-out:
   * Immediately wipes local credentials, disconnects realtime WS/polling, clears caches,
   * and transitions synchronously to AuthGate in 0ms without depending on server availability
   * or HTTP status (never throws or shows error toasts even if offline or server returns 401/500).
   */
  const handleLogout = (options?: { notice?: string; openServerGate?: boolean }) => {
    // 0. Guard against in-flight 401 polling storms & stale loadBootstrap races during intentional sign-out
    markLoggingOut(4500);
    bootstrapRequestIdRef.current += 1;
    rememberPendingIntent(null);
    clearInvitation();
    clearProjectInvite();
    setScanOpen(false);
    setScanInitialIntent(null);
    setNotifications([]);
    setNotifOpen(false);
    setLastKnownUsername('');
    siteAlerts.reset();
    const oldToken = getActiveServerToken();
    const logoutUrl = resolveApiUrl('/api/auth/logout');
    const bootstrapUrl = resolveApiUrl('/api/bootstrap');

    // 1. Synchronous, guaranteed local cleanup & immediate transition to AuthGate
    stopRealtimeSyncEngine();
    void stopNativeBackgroundPushSession().catch(() => {});
    setActiveServerToken(null);
    clearClientCache();
    setProfileMenuOpen(false);
    setConnDiagOpen(false);
    setSearchOpen(false);
    setCopilotOpen(false);
    setQuickCreateOpen(false);
    setActiveTytalkSession(null);
    setActiveP2pSession(null);
    setIncomingCall(null);
    setSessionExpiredModal(null);
    setToast(null);
    setConnectionError('');
    setSessionExpiredNotice(options?.notice ?? '');
    setMountedTabs({ '/home': true });
    setRoute('/home');
    if (
      typeof window !== 'undefined' &&
      (window.location.protocol === 'http:' || window.location.protocol === 'https:') &&
      (window.location.pathname !== '/' || window.location.search !== '' || window.location.hash !== '')
    ) {
      try {
        window.history.replaceState({}, '', '/');
      } catch {
        // ignore history error
      }
    }
    setServerGeneration((g) => g + 1);

    if (options?.openServerGate) {
      setServerGateOpen(true);
    }

    setBootstrap((prev) => ({
      ...(prev ?? {
        safeMode: false,
        instanceFingerprint: '',
        requiresSetupAdmin: false,
        workspaces: [],
        activeWorkspace: null,
        canCreateWorkspace: false,
        allowMemberCreateWorkspace: false,
        navItems: [],
        slots: {},
        declaredPermissions: [],
        plugins: [],
        capabilities: [],
        models: [],
        pendingApprovals: [],
        tools: [],
        devLicenseHelperAvailable: false,
      }),
      authMode: 'multi-user',
      principal: null,
    }));

    // 2. Best-effort background server revocation -> silent AuthGate metadata refresh (100% non-blocking & error-free)
    void fetch(logoutUrl, {
      method: 'POST',
      credentials: 'include',
      headers: oldToken ? { Authorization: `Bearer ${oldToken}` } : undefined,
    })
      .catch(() => {})
      .finally(() => {
        if (options?.openServerGate) return;
        void fetch(bootstrapUrl, {
          method: 'GET',
          credentials: 'include',
        })
          .then(async (res) => {
            if (!res.ok) return;
            const raw = (await res.json().catch(() => null)) as BootstrapData | null;
            const next = normalizeBootstrapData(raw);
            if (next) {
              setBootstrap((cur) => {
                // Never overwrite if the user already logged back in while background refresh was in flight
                if (cur?.principal) return cur;
                return {
                  ...next,
                  authMode: next.authMode === 'local-single-user' ? 'local-single-user' : 'multi-user',
                  principal: next.authMode === 'local-single-user' ? next.principal : null,
                };
              });
            }
          })
          .catch(() => {});
      });
  };

  if (bootstrap.authMode === 'multi-user' && bootstrap.principal?.mustChangePassword) {
    return (
      <ForcePasswordChangeGate
        principal={bootstrap.principal}
        onCompleted={() => {
          showToast(l('新密码已生效，欢迎回到工作台', 'New password saved. Welcome back!'));
          void loadBootstrap();
        }}
        onLogout={() => handleLogout()}
      />
    );
  }

  const navigateTo = (nextRoute: string) => {
    const base = nextRoute.split('?')[0] ?? '/home';
    if (base === '/home' || base === '/im' || base === '/docs') {
      setMountedTabs((prev) => (prev[base] ? prev : { ...prev, [base]: true }));
    }
    setRoute(nextRoute);
    if (
      typeof window !== 'undefined' &&
      (window.location.protocol === 'http:' || window.location.protocol === 'https:') &&
      window.location.pathname + window.location.search !== nextRoute
    ) {
      try {
        window.history.replaceState({}, '', nextRoute);
      } catch {
        // ignore restricted history environments
      }
    }
    setMobileDrawerOpen(false);
    setAppsLauncherOpen(false);
    setProfileMenuOpen(false);
  };

  const [routePath, routeQuery] = route.split('?');
  const routeParams = new URLSearchParams(routeQuery ?? '');
  const isCustomRoute = (routePath ?? '').startsWith('/custom/');
  const customPluginId = isCustomRoute ? (routePath ?? '').slice('/custom/'.length) : '';
  const unreadNotifCount = notifications.filter((n) => !n.read).length + siteAlerts.count;

  const currentNavTitle = (() => {
    if (routePath === '/home') return l('工作台', 'Home');
    if (routePath === '/projects') return l('项目空间', 'Project Spaces');
    if (routePath === '/studio') return l('零代码插件工坊', 'Plugin Studio');
    if (routePath === '/harness') return l('AI 助手', 'AI Studio');
    if (routePath === '/plugins') return l('插件与安全中心', 'Plugins & Security');
    if (routePath === '/settings') return l('外观与偏好设置', 'Settings');
    const found = bootstrap.navItems.find((n) => n.route === routePath);
    return found ? localizeNavLabel(found.id, found.label) : brandName;
  })();

  const isMoreWorkspaceActive = moreWorkspaceItems.some((item) => item.route === routePath);
  const isAdminRouteActive = visibleAdminItems.some((item) => item.route === routePath);
  const isOverflowRouteActive = !pinnedNavItems.some((item) => item.route === routePath);

  const shortRailLabel = (itemId: string, routeVal: string, fallback: string) => {
    if (routeVal === '/home') return l('工作台', 'Home');
    if (routeVal === '/projects') return l('项目', 'Projects');
    if (routeVal === '/im') return l('消息', 'Chat');
    if (routeVal === '/docs') return l('文档', 'Docs');
    if (routeVal === '/tasks') return l('待办', 'Tasks');
    if (routeVal === '/calendar') return l('日历', 'Cal');
    if (routeVal === '/tytalk') return 'TyTalk';
    if (routeVal === '/rtc-p2p') return l('音视频', 'Calls');
    if (routeVal === '/base') return l('表格', 'Tables');
    if (routeVal === '/minutes') return l('纪要', 'Notes');
    if (routeVal === '/oa') return l('审批', 'Approve');
    if (routeVal === '/mail') return l('邮箱', 'Mail');
    if (routeVal === '/automation') return l('自动化', 'Auto');
    if (routeVal === '/openclaw') return 'Claw';
    if (routeVal === '/integrations') return l('机器人', 'Bots');
    if (routeVal === '/org') return l('组织', 'People');
    if (routeVal === '/studio') return l('工坊', 'Studio');
    if (routeVal === '/harness') return 'AI';
    if (routeVal === '/plugins') return l('插件', 'Plugins');
    if (routeVal === '/settings') return l('设置', 'Settings');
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

  const badgeForNavRoute = (
    routeVal: string
  ): { count: number; tone: 'rose' | 'amber' } | null => {
    if (routeVal === '/im' && imUnreadTotal > 0) {
      return { count: imUnreadTotal, tone: 'rose' };
    }
    if (routeVal === '/harness' && bootstrap.pendingApprovals.length > 0) {
      return { count: bootstrap.pendingApprovals.length, tone: 'amber' };
    }
    return null;
  };

  const overflowBadge = !isNavPinned('/im') && imUnreadTotal > 0
    ? { count: imUnreadTotal, tone: 'rose' as const }
    : !isNavPinned('/harness') && bootstrap.pendingApprovals.length > 0
      ? { count: bootstrap.pendingApprovals.length, tone: 'amber' as const }
      : null;

  const handleNavDragStart = (e: React.DragEvent, routeVal: string) => {
    setDraggingNavRoute(routeVal);
    setDragOverNav(null);
    setDragOverMoreZone(false);
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData('text/plain', routeVal);
    } catch {
      // ignore restricted webview dataTransfer
    }
  };

  const handleNavDragOver = (e: React.DragEvent, targetRoute: string) => {
    if (!draggingNavRoute || draggingNavRoute === targetRoute) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    const position: 'before' | 'after' =
      e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    if (dragOverNav?.route !== targetRoute || dragOverNav?.position !== position) {
      setDragOverNav({ route: targetRoute, position });
    }
  };

  const handleNavDrop = (e: React.DragEvent, targetRoute: string) => {
    e.preventDefault();
    const fromRoute = draggingNavRoute || e.dataTransfer.getData('text/plain');
    const pos = dragOverNav?.route === targetRoute ? dragOverNav.position : 'before';
    if (fromRoute && fromRoute !== targetRoute) {
      reorderNavPinned(fromRoute, targetRoute, pos);
    }
    setDraggingNavRoute(null);
    setDragOverNav(null);
    setDragOverMoreZone(false);
  };

  const handleNavDragEnd = () => {
    setDraggingNavRoute(null);
    setDragOverNav(null);
    setDragOverMoreZone(false);
  };

  const openNavContextMenu = (
    e: React.MouseEvent,
    item: { id: string; route: string; label: string },
    pinned: boolean
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const menuWidth = 208;
    const menuHeight = pinned ? 260 : 140;
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuWidth - 8));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuHeight - 8));
    setNavContextMenu({
      route: item.route,
      label: displaySidebarLabel(item),
      pinned,
      x,
      y,
    });
  };

  const mobilePinnedSlice = pinnedNavItems.slice(0, 4);
  const mobileQuickTabs: Array<{
    route: string;
    label: string;
    icon: string;
    badge?: number;
    badgeTone?: 'rose' | 'amber';
  }> = [
    ...mobilePinnedSlice.map((item) => {
      const b = badgeForNavRoute(item.route);
      return {
        route: item.route,
        label: shortRailLabel(item.id, item.route, item.label),
        icon: item.icon,
        badge: b?.count,
        badgeTone: b?.tone,
      };
    }),
    {
      route: '__more__',
      label: l('更多', 'More'),
      icon: '__more__',
      badge:
        !mobilePinnedSlice.some((i) => i.route === '/im') && imUnreadTotal > 0
          ? imUnreadTotal
          : !mobilePinnedSlice.some((i) => i.route === '/harness') &&
              bootstrap.pendingApprovals.length > 0
            ? bootstrap.pendingApprovals.length
            : undefined,
      badgeTone:
        !mobilePinnedSlice.some((i) => i.route === '/im') && imUnreadTotal > 0
          ? 'rose'
          : 'amber',
    },
  ];
  const isMobileMoreActive =
    mobileDrawerOpen || !mobilePinnedSlice.some((item) => item.route === routePath);

  const scanTrigger = bootstrap.principal && (
    <button type="button" onClick={() => { setScanInitialIntent(null); setScanOpen(true); }}
      aria-label={l('扫一扫与我的名片', 'Scan QR and my card')} title={l('扫一扫与我的名片', 'Scan QR and my card')}
      className="shrink-0 rounded-lg p-1.5 bg-slate-800/80 md:bg-transparent text-indigo-300 hover:bg-slate-800 cursor-pointer">
      <ScanLine size={17} />
    </button>
  );
  const userInitials = (bootstrap.principal?.displayName || 'U').trim().slice(-2).toUpperCase();

  return (
    <div className="nebulaloom-viewport-shell w-full flex flex-col md:flex-row bg-slate-950 text-slate-100 overflow-hidden">
      {/* ==================== Mobile Top Header Bar (< 768px) ==================== */}
      <header className="md:hidden safe-pt shrink-0 border-b border-slate-800 bg-slate-900/95 relative z-30">
        <div className="h-12 px-2.5 sm:px-3 flex items-center justify-between gap-1.5 sm:gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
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
            {hasDesktopUpdateBadge && (
              <button
                type="button"
                onClick={reopenDesktopUpdateBanner}
                title={l(
                  `发现新版本 ${desktopUpdater.latestTag || ''}，点击查看更新摘要并开始更新`,
                  `New version ${desktopUpdater.latestTag || ''} available — tap to view highlights & update`
                )}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-emerald-500/45 bg-emerald-500/15 text-emerald-300 text-[10px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
              >
                <Download className="w-3 h-3 shrink-0" />
                <span>
                  {desktopUpdater.status === 'downloading'
                    ? `${desktopUpdater.percent}%`
                    : desktopUpdater.status === 'ready-to-relaunch'
                      ? l('重启', 'Restart')
                      : l('更新', 'Update')}
                </span>
              </button>
            )}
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
            {scanTrigger}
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
              title={l('消息中心', 'Inbox')}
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
                    <span className="text-sm font-bold text-white">{brandName}</span>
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
              <LocaleSelector align="left" compact className="flex justify-center" />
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
              <div className="px-2 pt-1 pb-1.5 flex items-center justify-between gap-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                <span>
                  {l(`常用导航 (${pinnedNavItems.length})`, `Pinned (${pinnedNavItems.length})`)}
                </span>
                <div className="flex items-center gap-2 normal-case font-medium">
                  {navPinsCustomized && (
                    <button
                      type="button"
                      onClick={resetNavPins}
                      className="text-[11px] text-slate-400 hover:text-white cursor-pointer"
                    >
                      {l('恢复默认', 'Reset')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setNavEditMode((v) => !v)}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] cursor-pointer ${
                      navEditMode
                        ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300'
                        : 'border-slate-700 text-slate-300 hover:text-white'
                    }`}
                  >
                    <SlidersHorizontal className="w-3 h-3" />
                    <span>{navEditMode ? l('完成', 'Done') : l('编辑排序', 'Edit')}</span>
                  </button>
                </div>
              </div>

              {pinnedNavItems.length === 0 ? (
                <div className="px-3 py-3 rounded-xl border border-dashed border-slate-800 text-[11px] text-slate-500 text-center">
                  {l('左侧常用已清空，点下方「+」可添加任意应用', 'No pinned apps. Tap + below to add any app.')}
                </div>
              ) : (
                pinnedNavItems.map((item, idx) => {
                  const label = displaySidebarLabel(item);
                  const badge = badgeForNavRoute(item.route);
                  return (
                    <div key={item.id} className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          if (!navEditMode) navigateTo(item.route);
                        }}
                        className={`flex-1 min-w-0 flex items-center justify-between px-3 py-2.5 rounded-xl text-xs font-medium cursor-pointer ${
                          routePath === item.route
                            ? 'bg-indigo-600 text-white'
                            : 'text-slate-300 hover:bg-slate-800'
                        }`}
                      >
                        <span className="inline-flex items-center gap-2.5 min-w-0">
                          <NavIcon name={item.icon} />
                          <span className="truncate">{label}</span>
                        </span>
                        {!navEditMode && badge && (
                          <span
                            className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                              badge.tone === 'rose'
                                ? 'keep-white bg-rose-500 text-white'
                                : 'bg-amber-500 text-slate-950'
                            }`}
                          >
                            {badge.count > 99 ? '99+' : badge.count}
                          </span>
                        )}
                      </button>
                      {navEditMode && (
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => moveNavPin(item.route, -1)}
                            title={l('上移', 'Move up')}
                            className="p-1.5 rounded-lg bg-slate-800/80 text-slate-300 hover:text-white disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === pinnedNavItems.length - 1}
                            onClick={() => moveNavPin(item.route, 1)}
                            title={l('下移', 'Move down')}
                            className="p-1.5 rounded-lg bg-slate-800/80 text-slate-300 hover:text-white disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => unpinNavRoute(item.route)}
                            title={l('移出常用导航', 'Remove from pinned')}
                            className="p-1.5 rounded-lg bg-rose-500/15 text-rose-400 hover:bg-rose-500/25 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {moreWorkspaceItems.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => setSidebarMoreOpen((v) => !v)}
                    className="w-full flex items-center justify-between px-2 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500 hover:text-slate-300 cursor-pointer"
                  >
                    <span>
                      {l(`更多办公应用 (${moreWorkspaceItems.length})`, `More Apps (${moreWorkspaceItems.length})`)}
                    </span>
                    {navEditMode || sidebarMoreOpen || isMoreWorkspaceActive ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                  </button>
                  {(navEditMode || sidebarMoreOpen || isMoreWorkspaceActive) &&
                    moreWorkspaceItems.map((item) => {
                      const label = localizeNavLabel(item.id, item.label);
                      const badge = badgeForNavRoute(item.route);
                      return (
                        <div key={item.id} className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => (navEditMode ? toggleNavPin(item.route) : navigateTo(item.route))}
                            className={`flex-1 min-w-0 flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium cursor-pointer ${
                              routePath === item.route
                                ? 'bg-indigo-600 text-white'
                                : 'text-slate-300 hover:bg-slate-800'
                            }`}
                          >
                            <span className="inline-flex items-center gap-2.5 min-w-0">
                              <NavIcon name={item.icon} />
                              <span className="truncate">{label}</span>
                            </span>
                            {!navEditMode && badge && (
                              <span className="keep-white px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[10px] font-bold shrink-0">
                                {badge.count > 99 ? '99+' : badge.count}
                              </span>
                            )}
                          </button>
                          {navEditMode && (
                            <button
                              type="button"
                              onClick={() => toggleNavPin(item.route)}
                              title={l('添加到常用导航', 'Pin to navigation')}
                              className="p-1.5 rounded-lg bg-indigo-600/20 text-indigo-300 hover:bg-indigo-600/30 cursor-pointer shrink-0"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                </>
              )}

              {visibleAdminItems.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => setSidebarAdminOpen((v) => !v)}
                    className="w-full flex items-center justify-between px-2 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500 hover:text-slate-300 cursor-pointer"
                  >
                    <span>
                      {isAdminOrDev
                        ? l(`管理与开发者 (${visibleAdminItems.length})`, `Admin & Dev (${visibleAdminItems.length})`)
                        : l('个人与偏好', 'Preferences')}
                    </span>
                    {navEditMode || sidebarAdminOpen || isAdminRouteActive || !isAdminOrDev ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                  </button>
                  {(navEditMode || sidebarAdminOpen || isAdminRouteActive || !isAdminOrDev) &&
                    visibleAdminItems.map((item) => {
                      const label = localizeNavLabel(item.id, item.label);
                      const badge = badgeForNavRoute(item.route);
                      return (
                        <div key={item.id} className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => (navEditMode ? toggleNavPin(item.route) : navigateTo(item.route))}
                            className={`flex-1 min-w-0 flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium cursor-pointer ${
                              routePath === item.route
                                ? 'bg-indigo-600 text-white'
                                : 'text-slate-300 hover:bg-slate-800'
                            }`}
                          >
                            <span className="inline-flex items-center gap-2.5 min-w-0">
                              <NavIcon name={item.icon} />
                              <span className="truncate">{label}</span>
                            </span>
                            {!navEditMode && badge && (
                              <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[10px] font-bold shrink-0">
                                {badge.count}
                              </span>
                            )}
                          </button>
                          {navEditMode && (
                            <button
                              type="button"
                              onClick={() => toggleNavPin(item.route)}
                              title={l('添加到常用导航', 'Pin to navigation')}
                              className="p-1.5 rounded-lg bg-indigo-600/20 text-indigo-300 hover:bg-indigo-600/30 cursor-pointer shrink-0"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })}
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
            title={brandName}
          >
            <NebulaLoomLogo size={32} className="shadow-md rounded-xl group-hover:scale-105 transition shrink-0" />
            {sidebarExpanded && (
              <div className="min-w-0 text-left">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-bold text-white tracking-tight truncate">{brandName}</span>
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

        {/* Navigation Destinations (Fully Removable, Pinnable & Drag-Sortable) */}
        <nav
          className={`flex-1 py-2.5 overflow-y-auto ${
            sidebarExpanded ? 'px-2.5 space-y-1' : 'px-1.5 space-y-1.5 flex flex-col items-center'
          }`}
        >
          {sidebarExpanded ? (
            <>
              <div className="px-2 pt-0.5 pb-1 flex items-center justify-between gap-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                <span>
                  {l(`常用导航 (${pinnedNavItems.length})`, `Pinned (${pinnedNavItems.length})`)}
                </span>
                <div className="flex items-center gap-1.5 normal-case font-medium">
                  {navPinsCustomized && (
                    <button
                      type="button"
                      onClick={resetNavPins}
                      title={l('恢复默认菜单顺序', 'Reset default sidebar')}
                      className="text-[10px] text-slate-400 hover:text-indigo-400 cursor-pointer"
                    >
                      {l('重置', 'Reset')}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setNavEditMode((v) => !v)}
                    className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] transition cursor-pointer ${
                      navEditMode
                        ? 'bg-indigo-600/20 text-indigo-300'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/80'
                    }`}
                  >
                    <SlidersHorizontal className="w-2.5 h-2.5" />
                    <span>{navEditMode ? l('完成', 'Done') : l('排序', 'Edit')}</span>
                  </button>
                </div>
              </div>

              {pinnedNavItems.length === 0 ? (
                <div className="px-2.5 py-3 rounded-xl border border-dashed border-slate-800 text-[11px] text-slate-500 text-center">
                  {l('已清空，点击下方任意应用固定回来', 'Empty — pin any app below')}
                </div>
              ) : (
                pinnedNavItems.map((item, idx) => {
                  const label = displaySidebarLabel(item);
                  const badge = badgeForNavRoute(item.route);
                  const isDragging = draggingNavRoute === item.route;
                  const dropBefore =
                    dragOverNav?.route === item.route && dragOverNav.position === 'before';
                  const dropAfter =
                    dragOverNav?.route === item.route && dragOverNav.position === 'after';
                  return (
                    <div
                      key={item.id}
                      draggable
                      onDragStart={(e) => handleNavDragStart(e, item.route)}
                      onDragOver={(e) => handleNavDragOver(e, item.route)}
                      onDrop={(e) => handleNavDrop(e, item.route)}
                      onDragEnd={handleNavDragEnd}
                      onContextMenu={(e) => openNavContextMenu(e, item, true)}
                      className={`group relative flex items-center ${isDragging ? 'opacity-40' : ''}`}
                    >
                      {dropBefore && (
                        <div className="pointer-events-none absolute -top-0.5 left-2 right-2 h-0.5 rounded-full bg-indigo-500 z-20" />
                      )}
                      {dropAfter && (
                        <div className="pointer-events-none absolute -bottom-0.5 left-2 right-2 h-0.5 rounded-full bg-indigo-500 z-20" />
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          if (!navEditMode) navigateTo(item.route);
                        }}
                        title={
                          navEditMode
                            ? l('拖拽可调顺序', 'Drag to reorder')
                            : `${localizeNavLabel(item.id, item.label)} · ${l('拖拽排序 / 右键更多操作', 'Drag to sort / Right-click')}`
                        }
                        className={`w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-xs font-medium transition cursor-pointer ${
                          routePath === item.route
                            ? 'bg-indigo-600 text-white shadow-sm'
                            : 'text-slate-300 hover:bg-slate-800/80'
                        }`}
                      >
                        <span
                          className={`inline-flex items-center gap-2 min-w-0 ${
                            navEditMode ? 'pr-16' : 'pr-5'
                          }`}
                        >
                          <GripVertical
                            className={`w-3 h-3 shrink-0 cursor-grab transition ${
                              navEditMode
                                ? 'text-slate-400'
                                : 'opacity-0 group-hover:opacity-60 text-slate-400'
                            }`}
                          />
                          <NavIcon name={item.icon} />
                          <span className="truncate">{label}</span>
                        </span>
                        {!navEditMode && badge && (
                          <span
                            className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold shrink-0 group-hover:opacity-0 transition ${
                              badge.tone === 'rose'
                                ? 'keep-white bg-rose-500 text-white'
                                : 'bg-amber-500 text-slate-950'
                            }`}
                          >
                            {badge.count > 99 ? '99+' : badge.count}
                          </span>
                        )}
                      </button>

                      {navEditMode ? (
                        <div className="absolute right-1 flex items-center gap-0.5">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={(e) => {
                              e.stopPropagation();
                              moveNavPin(item.route, -1);
                            }}
                            title={l('上移', 'Move up')}
                            className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-700/80 disabled:opacity-25 cursor-pointer"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === pinnedNavItems.length - 1}
                            onClick={(e) => {
                              e.stopPropagation();
                              moveNavPin(item.route, 1);
                            }}
                            title={l('下移', 'Move down')}
                            className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-700/80 disabled:opacity-25 cursor-pointer"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              unpinNavRoute(item.route);
                            }}
                            title={l('移出左侧栏', 'Remove from sidebar')}
                            className="p-1 rounded-md text-rose-400 hover:text-rose-200 hover:bg-rose-500/20 cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            unpinNavRoute(item.route);
                          }}
                          title={l('从左侧栏移出', 'Remove from sidebar')}
                          className="opacity-0 group-hover:opacity-100 absolute right-1.5 p-1 rounded-md text-slate-400 hover:text-rose-400 hover:bg-slate-700/80 transition cursor-pointer"
                        >
                          <PinOff className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  );
                })
              )}

              {moreWorkspaceItems.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => setSidebarMoreOpen((v) => !v)}
                    className="w-full flex items-center justify-between px-2 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500 hover:text-slate-300 cursor-pointer"
                  >
                    <span>
                      {l(`更多办公应用 (${moreWorkspaceItems.length})`, `More Apps (${moreWorkspaceItems.length})`)}
                    </span>
                    {navEditMode || sidebarMoreOpen || isMoreWorkspaceActive ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                  </button>
                  {(navEditMode || sidebarMoreOpen || isMoreWorkspaceActive) &&
                    moreWorkspaceItems.map((item) => {
                      const label = localizeNavLabel(item.id, item.label);
                      const badge = badgeForNavRoute(item.route);
                      return (
                        <div
                          key={item.id}
                          onContextMenu={(e) => openNavContextMenu(e, item, false)}
                          className="group relative flex items-center"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              navEditMode ? toggleNavPin(item.route) : navigateTo(item.route)
                            }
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
                            {!navEditMode && badge && (
                              <span className="keep-white px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[10px] font-bold shrink-0 group-hover:opacity-0">
                                {badge.count > 99 ? '99+' : badge.count}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleNavPin(item.route);
                            }}
                            title={l('固定到左侧常用', 'Pin to sidebar')}
                            className={`${
                              navEditMode
                                ? 'opacity-100 text-indigo-400 bg-indigo-500/15'
                                : 'opacity-0 group-hover:opacity-100 text-slate-400 hover:text-indigo-400 hover:bg-slate-700/80'
                            } absolute right-1.5 p-1 rounded-md transition cursor-pointer`}
                          >
                            {navEditMode ? <Plus className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
                          </button>
                        </div>
                      );
                    })}
                </>
              )}

              {visibleAdminItems.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => setSidebarAdminOpen((v) => !v)}
                    className="w-full flex items-center justify-between px-2 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500 hover:text-slate-300 cursor-pointer"
                  >
                    <span>
                      {isAdminOrDev
                        ? l(`管理与开发者 (${visibleAdminItems.length})`, `Admin & Dev (${visibleAdminItems.length})`)
                        : l('个人与偏好', 'Preferences')}
                    </span>
                    {navEditMode || sidebarAdminOpen || isAdminRouteActive || !isAdminOrDev ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                  </button>
                  {(navEditMode || sidebarAdminOpen || isAdminRouteActive || !isAdminOrDev) &&
                    visibleAdminItems.map((item) => {
                      const label = localizeNavLabel(item.id, item.label);
                      const badge = badgeForNavRoute(item.route);
                      return (
                        <div
                          key={item.id}
                          onContextMenu={(e) => openNavContextMenu(e, item, false)}
                          className="group relative flex items-center"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              navEditMode ? toggleNavPin(item.route) : navigateTo(item.route)
                            }
                            title={label}
                            className={`w-full flex items-center justify-between px-3 py-1.5 rounded-xl text-xs font-medium transition cursor-pointer ${
                              routePath === item.route
                                ? 'bg-indigo-600 text-white'
                                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/80'
                            }`}
                          >
                            <span className="inline-flex items-center gap-2.5 min-w-0 pr-5">
                              <NavIcon name={item.icon} />
                              <span className="truncate">{label}</span>
                            </span>
                            {!navEditMode && badge && (
                              <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[10px] font-bold shrink-0 group-hover:opacity-0">
                                {badge.count}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleNavPin(item.route);
                            }}
                            title={l('固定到左侧常用', 'Pin to sidebar')}
                            className={`${
                              navEditMode
                                ? 'opacity-100 text-indigo-400 bg-indigo-500/15'
                                : 'opacity-0 group-hover:opacity-100 text-slate-400 hover:text-indigo-400 hover:bg-slate-700/80'
                            } absolute right-1.5 p-1 rounded-md transition cursor-pointer`}
                          >
                            {navEditMode ? <Plus className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
                          </button>
                        </div>
                      );
                    })}
                </>
              )}
            </>
          ) : (
            <>
              {/* Calm Slim Rail: All Pinned Items (default 6 including Workbench; every item drag-sortable & removable!) */}
              {pinnedNavItems.map((item) => {
                const active = routePath === item.route;
                const fullLabel = displaySidebarLabel(item);
                const badge = badgeForNavRoute(item.route);
                const isDragging = draggingNavRoute === item.route;
                const dropBefore =
                  dragOverNav?.route === item.route && dragOverNav.position === 'before';
                const dropAfter =
                  dragOverNav?.route === item.route && dragOverNav.position === 'after';
                return (
                  <div
                    key={item.id}
                    draggable
                    onDragStart={(e) => handleNavDragStart(e, item.route)}
                    onDragOver={(e) => handleNavDragOver(e, item.route)}
                    onDrop={(e) => handleNavDrop(e, item.route)}
                    onDragEnd={handleNavDragEnd}
                    onContextMenu={(e) => openNavContextMenu(e, item, true)}
                    className={`relative ${isDragging ? 'opacity-35 scale-95' : ''} transition-transform`}
                  >
                    {dropBefore && (
                      <div className="pointer-events-none absolute -top-1 left-1 right-1 h-0.5 rounded-full bg-indigo-500 shadow-[0_0_6px_rgba(99,102,241,0.8)] z-20" />
                    )}
                    {dropAfter && (
                      <div className="pointer-events-none absolute -bottom-1 left-1 right-1 h-0.5 rounded-full bg-indigo-500 shadow-[0_0_6px_rgba(99,102,241,0.8)] z-20" />
                    )}
                    <button
                      type="button"
                      onClick={() => navigateTo(item.route)}
                      title={`${fullLabel} · ${l('拖拽排序 / 右键移出', 'Drag to sort / Right-click')}`}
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
                      {badge && (
                        <span
                          className={`absolute top-1 right-1.5 min-w-[16px] h-4 px-1 rounded-full text-[9px] font-bold flex items-center justify-center shadow ${
                            badge.tone === 'rose'
                              ? 'keep-white bg-rose-500 text-white'
                              : 'bg-amber-500 text-slate-950'
                          }`}
                        >
                          {badge.count > 99 ? '99+' : badge.count}
                        </span>
                      )}
                    </button>
                  </div>
                );
              })}

              {/* Permanent "More" Trigger + Drop-to-Remove Target */}
              <button
                type="button"
                onClick={() => {
                  setAppsLauncherOpen((v) => {
                    const next = !v;
                    if (!next) setNavEditMode(false);
                    return next;
                  });
                  setProfileMenuOpen(false);
                }}
                onDragOver={(e) => {
                  if (!draggingNavRoute) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  setDragOverNav(null);
                  if (!dragOverMoreZone) setDragOverMoreZone(true);
                }}
                onDragLeave={() => setDragOverMoreZone(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  const fromRoute = draggingNavRoute || e.dataTransfer.getData('text/plain');
                  if (fromRoute) {
                    const removed = pinnedNavItems.find((i) => i.route === fromRoute);
                    unpinNavRoute(fromRoute);
                    if (removed) {
                      showToast(
                        l(
                          `已将「${displaySidebarLabel(removed)}」移入「更多」`,
                          `Moved "${displaySidebarLabel(removed)}" to More`
                        )
                      );
                    }
                  }
                  handleNavDragEnd();
                }}
                title={
                  dragOverMoreZone
                    ? l('松开以移出左侧栏', 'Drop to remove from sidebar')
                    : l('更多应用与导航排序', 'More Apps & Customize Sidebar')
                }
                className={`relative w-14 py-2 rounded-xl flex flex-col items-center justify-center gap-1 transition cursor-pointer ${
                  dragOverMoreZone
                    ? 'bg-rose-500/20 text-rose-400 ring-1 ring-rose-500/60 scale-105'
                    : appsLauncherOpen || isOverflowRouteActive
                      ? 'bg-indigo-600/20 text-indigo-400 ring-1 ring-indigo-500/40'
                      : 'text-slate-400 hover:bg-slate-800/70 hover:text-slate-100'
                }`}
              >
                {dragOverMoreZone ? (
                  <PinOff className="w-[18px] h-[18px]" />
                ) : (
                  <LayoutGrid className="w-[18px] h-[18px]" />
                )}
                <span className="text-[10px] font-medium leading-none">
                  {dragOverMoreZone ? l('移出', 'Remove') : l('更多', 'More')}
                </span>
                {!dragOverMoreZone && overflowBadge && (
                  <span
                    className={`absolute top-1 right-1.5 min-w-[16px] h-4 px-1 rounded-full text-[9px] font-bold flex items-center justify-center shadow ${
                      overflowBadge.tone === 'rose'
                        ? 'keep-white bg-rose-500 text-white'
                        : 'bg-amber-500 text-slate-950'
                    }`}
                  >
                    {overflowBadge.count > 99 ? '99+' : overflowBadge.count}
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

        {/* Floating Grouped More Apps & Navigation Organizer Popover (when in Slim Rail mode) */}
        {appsLauncherOpen && !sidebarExpanded && (
          <>
            <div
              className="fixed inset-0 z-30"
              onClick={() => {
                setAppsLauncherOpen(false);
                setNavEditMode(false);
              }}
            />
            <div className="absolute left-[76px] top-14 z-40 w-[348px] max-w-[calc(100vw-92px)] max-h-[calc(100vh-5rem)] overflow-y-auto rounded-2xl border border-slate-700/80 bg-slate-900/98 backdrop-blur-xl shadow-2xl p-4 space-y-3.5">
              {/* Popover Header: Title + Edit/Sort Toggle + Reset */}
              <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-800/80">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white">
                    {navEditMode
                      ? l('自定义左侧导航', 'Customize Sidebar')
                      : l('更多应用与导航', 'Apps & Navigation')}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    {navEditMode
                      ? l('拖拽或点箭头排序，点 × 可移出任意项', 'Drag or use arrows to sort, × removes any item')
                      : l('点任意应用直达，或编辑左侧固定菜单', 'Click to open, or customize sidebar order')}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {navPinsCustomized && (
                    <button
                      type="button"
                      onClick={resetNavPins}
                      title={l('恢复默认左侧菜单', 'Reset default sidebar')}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-700/80 text-[11px] text-slate-300 hover:text-white hover:bg-slate-800 transition cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>{l('重置', 'Reset')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setNavEditMode((v) => !v)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                      navEditMode
                        ? 'keep-white bg-indigo-600 text-white hover:bg-indigo-500'
                        : 'bg-indigo-600/15 border border-indigo-500/35 text-indigo-300 hover:bg-indigo-600/25'
                    }`}
                  >
                    <SlidersHorizontal className="w-3 h-3" />
                    <span>{navEditMode ? l('完成', 'Done') : l('编辑排序', 'Edit')}</span>
                  </button>
                </div>
              </div>

              {/* Edit Mode: Explicit Ordered Pinned List (Drag, Up/Down, Remove ANY item) */}
              {navEditMode && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-400">
                      {l(`已固定在左侧 (${pinnedNavItems.length})`, `Pinned to Sidebar (${pinnedNavItems.length})`)}
                    </span>
                  </div>
                  {pinnedNavItems.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-700/80 bg-slate-950/40 px-3 py-4 text-center text-[11px] text-slate-400">
                      {l(
                        '左侧导航栏已清空，点击下方任意应用的「+」即可添加回去',
                        'Sidebar is empty. Click + on any app below to pin it back.'
                      )}
                    </div>
                  ) : (
                    <div className="space-y-1">
                      {pinnedNavItems.map((item, idx) => {
                        const label = displaySidebarLabel(item);
                        const isDragging = draggingNavRoute === item.route;
                        const dropBefore =
                          dragOverNav?.route === item.route && dragOverNav.position === 'before';
                        const dropAfter =
                          dragOverNav?.route === item.route && dragOverNav.position === 'after';
                        return (
                          <div
                            key={item.id}
                            draggable
                            onDragStart={(e) => handleNavDragStart(e, item.route)}
                            onDragOver={(e) => handleNavDragOver(e, item.route)}
                            onDrop={(e) => handleNavDrop(e, item.route)}
                            onDragEnd={handleNavDragEnd}
                            className={`relative flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border border-slate-800 bg-slate-950/65 text-xs transition ${
                              isDragging ? 'opacity-40' : 'hover:border-slate-700'
                            }`}
                          >
                            {dropBefore && (
                              <div className="pointer-events-none absolute -top-0.5 left-2 right-2 h-0.5 rounded-full bg-indigo-500 z-20" />
                            )}
                            {dropAfter && (
                              <div className="pointer-events-none absolute -bottom-0.5 left-2 right-2 h-0.5 rounded-full bg-indigo-500 z-20" />
                            )}
                            <div className="flex items-center gap-2 min-w-0">
                              <GripVertical className="w-3.5 h-3.5 text-slate-500 shrink-0 cursor-grab" />
                              <NavIcon name={item.icon} className="w-3.5 h-3.5 shrink-0 text-indigo-400" />
                              <span className="truncate font-medium text-slate-200">{label}</span>
                            </div>
                            <div className="flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => moveNavPin(item.route, -1)}
                                title={l('上移一位', 'Move up')}
                                className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-25 cursor-pointer"
                              >
                                <ArrowUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === pinnedNavItems.length - 1}
                                onClick={() => moveNavPin(item.route, 1)}
                                title={l('下移一位', 'Move down')}
                                className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-25 cursor-pointer"
                              >
                                <ArrowDown className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => unpinNavRoute(item.route)}
                                title={l('从左侧移出', 'Remove from sidebar')}
                                className="p-1 rounded-md text-slate-400 hover:text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Unpinned Workspace Apps */}
              {moreWorkspaceItems.length > 0 && (
                <div className={`space-y-2 ${navEditMode ? 'pt-2 border-t border-slate-800/80' : ''}`}>
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-400">
                      {navEditMode
                        ? l('可添加的办公应用（点击固定到左侧）', 'Workspace Apps (click to pin)')
                        : l('更多办公应用', 'More Workspace Apps')}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {moreWorkspaceItems.map((item) => {
                      const active = routePath === item.route;
                      const label = localizeNavLabel(item.id, item.label);
                      const badge = badgeForNavRoute(item.route);
                      return (
                        <div
                          key={item.id}
                          onContextMenu={(e) => openNavContextMenu(e, item, false)}
                          className="group relative flex items-center"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              navEditMode ? toggleNavPin(item.route) : navigateTo(item.route)
                            }
                            className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-xl border text-left text-xs font-medium transition cursor-pointer ${
                              navEditMode
                                ? 'bg-slate-950/60 border-slate-800 hover:border-indigo-500/50 hover:bg-indigo-500/10 text-slate-200'
                                : active
                                  ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300'
                                  : 'bg-slate-950/60 border-slate-800 hover:border-slate-700 text-slate-200'
                            }`}
                          >
                            <NavIcon name={item.icon} className="w-3.5 h-3.5 shrink-0 text-indigo-400" />
                            <span className="truncate pr-5">{label}</span>
                            {!navEditMode && badge && (
                              <span className="keep-white ml-auto px-1.5 py-0.2 rounded-full bg-rose-500 text-white text-[9px] font-bold shrink-0 group-hover:opacity-0">
                                {badge.count > 99 ? '99+' : badge.count}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleNavPin(item.route);
                            }}
                            title={l('固定到左侧导航', 'Pin to sidebar')}
                            className={`${
                              navEditMode
                                ? 'opacity-100 text-indigo-400 bg-indigo-500/15'
                                : 'opacity-35 group-hover:opacity-100 text-slate-400 hover:text-indigo-400 hover:bg-slate-800'
                            } absolute right-1.5 p-1 rounded-md transition cursor-pointer`}
                          >
                            {navEditMode ? <Plus className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Unpinned Admin & Developer Tools (Role-scoped & collapsed by default for calm UX) */}
              {visibleAdminItems.length > 0 && (
                <div className="pt-2 border-t border-slate-800/80 space-y-2">
                  <button
                    type="button"
                    onClick={() => setSidebarAdminOpen((v) => !v)}
                    className="w-full flex items-center justify-between text-left cursor-pointer group"
                  >
                    <span className="text-[11px] font-semibold text-slate-400 group-hover:text-slate-200">
                      {isAdminOrDev
                        ? navEditMode
                          ? l(`管理与开发者 (${visibleAdminItems.length}，可固定)`, `Admin & Dev (${visibleAdminItems.length}, pinnable)`)
                          : l(`管理与开发者 (${visibleAdminItems.length})`, `Admin & Developer (${visibleAdminItems.length})`)
                        : l('个人与偏好', 'Preferences')}
                    </span>
                    {isAdminOrDev && (
                      navEditMode || sidebarAdminOpen || isAdminRouteActive ? (
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                      )
                    )}
                  </button>
                  {(!isAdminOrDev || navEditMode || sidebarAdminOpen || isAdminRouteActive) && (
                  <div className="grid grid-cols-2 gap-1.5">
                    {visibleAdminItems.map((item) => {
                      const active = routePath === item.route;
                      const label = localizeNavLabel(item.id, item.label);
                      const badge = badgeForNavRoute(item.route);
                      return (
                        <div
                          key={item.id}
                          onContextMenu={(e) => openNavContextMenu(e, item, false)}
                          className="group relative flex items-center"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              navEditMode ? toggleNavPin(item.route) : navigateTo(item.route)
                            }
                            className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-xl border text-left text-xs font-medium transition cursor-pointer ${
                              navEditMode
                                ? 'bg-slate-950/50 border-slate-800/80 hover:border-indigo-500/50 hover:bg-indigo-500/10 text-slate-200'
                                : active
                                  ? 'bg-indigo-600/20 border-indigo-500/50 text-indigo-300'
                                  : 'bg-slate-950/50 border-slate-800/80 hover:border-slate-700 text-slate-300'
                            }`}
                          >
                            <NavIcon
                              name={item.icon}
                              className={`w-3.5 h-3.5 shrink-0 ${
                                item.route === '/harness' ? 'text-violet-400' : 'text-slate-400'
                              }`}
                            />
                            <span className="truncate pr-5">{label}</span>
                            {!navEditMode && badge && (
                              <span className="ml-auto px-1.5 py-0.2 rounded-full bg-amber-500 text-slate-950 text-[9px] font-bold shrink-0 group-hover:opacity-0">
                                {badge.count}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleNavPin(item.route);
                            }}
                            title={l('固定到左侧导航', 'Pin to sidebar')}
                            className={`${
                              navEditMode
                                ? 'opacity-100 text-indigo-400 bg-indigo-500/15'
                                : 'opacity-35 group-hover:opacity-100 text-slate-400 hover:text-indigo-400 hover:bg-slate-800'
                            } absolute right-1.5 p-1 rounded-md transition cursor-pointer`}
                          >
                            {navEditMode ? <Plus className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                  )}
                </div>
              )}

              {moreWorkspaceItems.length === 0 && visibleAdminItems.length === 0 && (
                <div className="py-3 text-center text-[11px] text-slate-400">
                  {l('全部应用均已固定在左侧导航栏', 'All apps are currently pinned to the sidebar')}
                </div>
              )}

              {!navEditMode && (
                <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between gap-2 text-[10px] text-slate-500">
                  <span>{l('左侧图标支持直接拖拽排序、右键移出', 'Drag rail icons to sort · Right-click to remove')}</span>
                </div>
              )}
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
                onClick={() => {
                  setProfileMenuOpen(false);
                  if (hasDesktopUpdateBadge) {
                    reopenDesktopUpdateBanner();
                  } else {
                    navigateTo('/settings');
                  }
                }}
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
          className="hidden md:flex h-12 px-3 lg:px-4 border-b border-slate-800/90 bg-slate-900/60 backdrop-blur items-center justify-between gap-3 shrink-0 min-w-0 relative z-30"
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

          {scanTrigger}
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
            {hasDesktopUpdateBadge && (
              <button
                type="button"
                onClick={reopenDesktopUpdateBanner}
                title={l(
                  `发现客户端新版本 ${desktopUpdater.latestTag || ''}，点击查看更新摘要并立即更新`,
                  `New version ${desktopUpdater.latestTag || ''} available — click to view highlights & update`
                )}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-emerald-500/45 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-[11px] font-semibold transition cursor-pointer whitespace-nowrap shrink-0"
              >
                <Download className="w-3 h-3 shrink-0" />
                <span>
                  {desktopUpdater.status === 'downloading'
                    ? l(`下载中 ${desktopUpdater.percent}%`, `Downloading ${desktopUpdater.percent}%`)
                    : desktopUpdater.status === 'ready-to-relaunch'
                      ? l('重启完成更新', 'Restart to Apply')
                      : l(`新版本 ${desktopUpdater.latestTag || ''}`, `Update ${desktopUpdater.latestTag || ''}`)}
                </span>
              </button>
            )}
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
            <LocaleSelector align="right" compact />
            <button
              type="button"
              onClick={() => setNotifOpen(true)}
              title={l('消息中心', 'Inbox')}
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
                      href={PLAY_BUILD ? PLAY_URL : bootstrap.clientUpdateBaseUrl || GITHUB_RELEASES_URL}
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
          if (!PLAY_BUILD && compat.tier === 'update_recommended' && !compatBannerDismissed) {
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

        {/* Personal 0-Workspace Account Onboarding Banner */}
        {bootstrap.principal?.workspaceId === '__personal__' && (
          <div className="px-3 sm:px-4 py-2 bg-cyan-950/70 border-b border-cyan-500/35 flex flex-wrap items-center justify-between gap-2 text-xs text-cyan-100 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <Building2 className="w-4 h-4 text-cyan-300 shrink-0" />
              <span className="truncate">
                {l(
                  '创建自己的团队，或使用邀请链接加入已有团队。',
                  'Create a team or use an invitation link to join one.'
                )}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setWorkspaceModalOpen(true)}
              className="px-3 py-1 rounded-lg bg-cyan-500/25 hover:bg-cyan-500/35 border border-cyan-400/40 text-cyan-100 font-semibold cursor-pointer shrink-0"
            >
              {l('创建或加入组织', 'Create / Join Org')}
            </button>
          </div>
        )}

        {/* Public Demo Banner (shown only on public sandbox servers when enabled) */}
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
              key={activeTytalkSession.meetingId}
              session={activeTytalkSession}
              lastRealtimeEvent={lastRealtimeEvent}
              currentUserId={bootstrap.principal?.id}
              onClose={() => {
                setActiveTytalkSession((cur) => cur === activeTytalkSession ? null : cur);
                setRealtimeTick((t) => t + 1);
              }}
              onToast={showToast}
            />
          </Suspense>
        )}
        {activeP2pSession && (
          <Suspense fallback={null}>
            <P2pRoomPanel
              key={activeP2pSession.meetingId}
              session={activeP2pSession}
              onClose={() => {
                setActiveP2pSession((cur) => cur === activeP2pSession ? null : cur);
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
                onOpenScan={() => { setScanInitialIntent(null); setScanOpen(true); }}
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
                onJoinTytalkSession={enterCall}
                onJoinP2pSession={enterCall}
                onUnreadTotalChange={(n) => setImUnreadTotal(n)}
                onNavigate={(r) => navigateTo(r)}
                onToast={showToast}
              />
            </div>
          )}
          {routePath === '/projects' && (
            <ProjectsView
              key={`projects-${serverGeneration}-${bootstrap.principal?.workspaceId ?? 'ws_default'}-${bootstrap.principal?.id ?? 'anon'}`}
              bootstrap={bootstrap}
              initialProjectId={routeParams.get('projectId') ?? routeParams.get('project') ?? undefined}
              initialTab={(routeParams.get('tab') as 'chat' | 'docs' | 'tasks' | 'members' | 'ai' | null) ?? undefined}
              autoOpenCreate={routeParams.get('create') === '1'}
              initialProjectInvite={pendingProjectInvite}
              onClearProjectInvite={clearProjectInvite}
              onNavigate={(r) => navigateTo(r)}
              onToast={showToast}
            />
          )}
          {routePath === '/oa' && (
            <OaView
              key={`oa-${serverGeneration}-${bootstrap.principal?.workspaceId ?? 'ws_default'}`}
              principal={bootstrap.principal}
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
                onNavigate={(r) => navigateTo(r)}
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
              onJoinSession={enterCall}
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
              onJoinSession={enterCall}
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
              initialMinuteId={routeParams.get('id') ?? undefined}
              bootstrap={bootstrap}
              realtimeTick={realtimeTick}
              onNavigate={(r) => navigateTo(r)}
              onToast={showToast}
            />
          )}
          {(routePath === '/tasks' || (isCustomRoute && customPluginId === 'official.tasks')) && (
            <TasksView
              initialTaskId={routeParams.get('task') || undefined}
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
              initialMessageId={routeParams.get('msg') ?? undefined}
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
          {routePath === '/studio' && (
            <PluginStudioWorkbenchView
              bootstrap={bootstrap}
              onRefreshBootstrap={async () => {
                await loadBootstrap();
              }}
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
              initialTab={routeParams.get('tab') ?? undefined}
              onRefresh={() => void loadBootstrap()}
              onNavigate={(r) => navigateTo(r)}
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
          invite={activeP2pSession || activeTytalkSession ? null : incomingCall}
          onAnswering={(id) => { answeringRef.current = id; }}
          onAccept={(session) => {
            dismissNativeIncomingCall(incomingCall?.inviteId, incomingCall?.meetingId);
            setIncomingCall(null);
            enterCall(session);
          }}
          onAcceptP2p={(session) => {
            dismissNativeIncomingCall(incomingCall?.inviteId, incomingCall?.meetingId);
            setIncomingCall(null);
            enterCall(session);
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
                onClick={() => { setQuickCreateOpen(false); navigateTo('/projects'); }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl hover:bg-indigo-500/15 text-left text-xs font-semibold text-indigo-300 cursor-pointer"
              >
                <Briefcase className="w-4 h-4 text-indigo-400 shrink-0" />
                <span>{l('项目协作空间', 'Project Spaces')}</span>
              </button>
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
                <span>{l('打开知识库文档', 'Open Docs')}</span>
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

        {scanOpen && bootstrap.principal && (
          <ScanDialog key={`${serverGeneration}:${bootstrap.principal.id}:${bootstrap.principal.workspaceId}:${scanInitialIntent?.idempotencyKey ?? 'manual'}`}
            principal={bootstrap.principal} home={bootstrap.localDomain}
            initialIntent={scanInitialIntent}
            onClose={() => { setScanOpen(false); setScanInitialIntent(null); }}
            onTeam={invite => { setScanOpen(false); setScanInitialIntent(null); setPendingFedJoin(invite); }}
            onProject={invite => { setScanOpen(false); setScanInitialIntent(null); rememberProjectInvite(invite); navigateTo('/projects'); }}
            onMeeting={path => {
              setScanOpen(false);
              setScanInitialIntent(null);
              if (path.startsWith('/meet/')) window.location.assign(path);
              else navigateTo(path);
            }}
            onOpenDoc={(path, mode) => {
              setScanOpen(false);
              setScanInitialIntent(null);
              if (mode === 'public' && path.startsWith('/share/doc/')) window.location.assign(path);
              else navigateTo(path);
            }}
            onConnectSite={(serverUrl, domain) => {
              setScanOpen(false);
              setScanInitialIntent(null);
              try {
                const profile = saveServerProfile({ name: domain, url: serverUrl });
                setActiveServerId(profile.id);
                rememberPendingIntent(null);
                clearInvitation();
                clearProjectInvite();
                setWorkspaceModalOpen(false);
                stopRealtimeSyncEngine();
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
                setServerGeneration((g) => g + 1);
                showToast(l(`正在连接到站点 ${domain}`, `Connecting to ${domain}`));
              } catch (err) {
                showToast(err instanceof Error ? err.message : l('切换站点失败', 'Failed to switch site'), 'error');
              }
            }}
            onSuccess={message => { setScanOpen(false); setScanInitialIntent(null); showToast(message); }} />
        )}
        <WorkspaceSwitcherModal
          key={String(workspaceModalOpen)}
          open={workspaceModalOpen}
          bootstrap={bootstrap}
          onClose={() => setWorkspaceModalOpen(false)}
          onWorkspaceSwitched={handleWorkspaceSwitched}
          onRefreshBootstrap={() => void loadBootstrap()}
          onToast={showToast}
        />

        {pendingFedJoin && bootstrap.principal && (
          <TeamInviteDialog key={bootstrap.principal.id + pendingFedJoin}
            invite={pendingFedJoin} principal={bootstrap.principal} home={bootstrap.localDomain}
            onCancel={() => clearInvitation()} onJoined={() => { clearInvitation(false); void loadBootstrap(); }}
            onEntered={(id, message) => { clearInvitation(); handleWorkspaceSwitched(id, message); }} />
        )}

        <NotificationDrawer
          open={notifOpen}
          teamInbox={bootstrap.authMode === 'multi-user' && bootstrap.principal && bootstrap.workspaces?.length > 0 ? (
            <TeamInbox key={`${serverGeneration}:${bootstrap.principal.id}:${bootstrap.principal.workspaceId}`}
              alerts={siteAlerts} bootstrap={bootstrap} inCall={Boolean(activeP2pSession || activeTytalkSession)}
              enter={(route, workspaceId, siteChanged) => {
                if (siteChanged) {
                  stopRealtimeSyncEngine();
                  void stopNativeBackgroundPushSession();
                  clearClientCache();
                  clearInvitation();
                  setWorkspaceModalOpen(false);
                  setScanOpen(false);
                }
                if (workspaceId) {
                  handleWorkspaceSwitched(workspaceId);
                  setBootstrap(null);
                }
                navigateTo(route);
                setNotifOpen(false);
              }} />
          ) : null}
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
          <div className="fixed bottom-20 md:bottom-5 right-3 md:right-5 left-3 md:left-auto z-[60] pointer-events-none flex justify-end md:max-w-md">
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
        onLogout={() => handleLogout()}
        onToast={showToast}
        onClose={() => setConnDiagOpen(false)}
      />

      {sessionExpiredModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="session-expired-title"
          className="fixed inset-0 z-[80] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-amber-500/40 bg-slate-900 p-6 shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center shrink-0">
                <AlertCircle className="w-5 h-5 text-amber-400" />
              </div>
              <div className="min-w-0">
                <h2 id="session-expired-title" className="text-base font-bold text-white">
                  {l('登录已过期', 'Session Expired')}
                </h2>
                <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                  {sessionExpiredModal.reason}
                </p>
              </div>
            </div>

            <div className="rounded-xl bg-slate-950/75 border border-slate-800 px-3.5 py-2.5 text-[11px] text-slate-400 leading-relaxed">
              {l(
                '重新登录将清理本地失效凭证并断开旧连接，你在服务端的消息、文档与数据均完整保留。',
                'Signing in again clears the stale local credential cleanly. All your server messages, docs, and data remain intact.'
              )}
            </div>

            <div className="flex flex-col sm:flex-row gap-2 pt-1">
              <button
                type="button"
                onClick={() =>
                  handleLogout({
                    notice: l(
                      '登录已过期，请重新登录或切换账号',
                      'Your session expired — please sign in again or switch account'
                    ),
                  })
                }
                className="keep-white flex-1 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer shadow"
              >
                <LogOut className="w-3.5 h-3.5 shrink-0" />
                <span>{l('重新登录 / 切换账号', 'Sign In Again / Switch Account')}</span>
              </button>
              {(nativeClient || activeServerUrl) && (
                <button
                  type="button"
                  onClick={() => handleLogout({ openServerGate: true })}
                  className="py-2.5 px-3.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer whitespace-nowrap"
                >
                  {l('切换服务器', 'Switch Server')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== Desktop Sidebar Right-Click Context Menu ==================== */}
      {navContextMenu && (
        <div
          className="fixed inset-0 z-[75]"
          onClick={() => setNavContextMenu(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setNavContextMenu(null);
          }}
        >
          <div
            style={{ left: navContextMenu.x, top: navContextMenu.y }}
            onClick={(e) => e.stopPropagation()}
            className="fixed w-52 rounded-xl border border-slate-700/90 bg-slate-900/98 backdrop-blur-xl shadow-2xl p-1.5 text-xs text-slate-200 space-y-0.5"
          >
            <div className="px-2.5 py-1 text-[10px] font-semibold text-slate-400 truncate border-b border-slate-800/80 mb-1">
              {navContextMenu.label}
            </div>
            {navContextMenu.pinned ? (
              (() => {
                const idx = pinnedNavItems.findIndex((i) => i.route === navContextMenu.route);
                return (
                  <>
                    <button
                      type="button"
                      disabled={idx <= 0}
                      onClick={() => {
                        moveNavPinToTop(navContextMenu.route);
                        setNavContextMenu(null);
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-slate-800 disabled:opacity-35 text-left cursor-pointer"
                    >
                      <ArrowUpToLine className="w-3.5 h-3.5 text-slate-400" />
                      <span>{l('移到最前', 'Move to Top')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={idx <= 0}
                      onClick={() => {
                        moveNavPin(navContextMenu.route, -1);
                        setNavContextMenu(null);
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-slate-800 disabled:opacity-35 text-left cursor-pointer"
                    >
                      <ArrowUp className="w-3.5 h-3.5 text-slate-400" />
                      <span>{l('上移一位', 'Move Up')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={idx === -1 || idx >= pinnedNavItems.length - 1}
                      onClick={() => {
                        moveNavPin(navContextMenu.route, 1);
                        setNavContextMenu(null);
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-slate-800 disabled:opacity-35 text-left cursor-pointer"
                    >
                      <ArrowDown className="w-3.5 h-3.5 text-slate-400" />
                      <span>{l('下移一位', 'Move Down')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        unpinNavRoute(navContextMenu.route);
                        showToast(
                          l(
                            `已将「${navContextMenu.label}」移入「更多」`,
                            `Moved "${navContextMenu.label}" to More`
                          )
                        );
                        setNavContextMenu(null);
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-rose-500/15 text-rose-400 text-left cursor-pointer"
                    >
                      <PinOff className="w-3.5 h-3.5" />
                      <span>{l('从左侧栏移出', 'Remove from Sidebar')}</span>
                    </button>
                  </>
                );
              })()
            ) : (
              <button
                type="button"
                onClick={() => {
                  toggleNavPin(navContextMenu.route);
                  showToast(
                    l(
                      `已将「${navContextMenu.label}」固定到左侧栏`,
                      `Pinned "${navContextMenu.label}" to sidebar`
                    )
                  );
                  setNavContextMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-indigo-500/15 text-indigo-300 text-left cursor-pointer"
              >
                <Pin className="w-3.5 h-3.5" />
                <span>{l('固定到左侧导航', 'Pin to Sidebar')}</span>
              </button>
            )}
            <div className="my-1 border-t border-slate-800/80" />
            <button
              type="button"
              onClick={() => {
                setNavContextMenu(null);
                setNavEditMode(true);
                if (!sidebarExpanded) setAppsLauncherOpen(true);
              }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-slate-800 text-left cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-indigo-400" />
              <span>{l('自定义左侧导航...', 'Customize Navigation...')}</span>
            </button>
            {navPinsCustomized && (
              <button
                type="button"
                onClick={() => {
                  resetNavPins();
                  setNavContextMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white text-left cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{l('恢复默认菜单', 'Reset to Default')}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* ==================== Mobile Bottom Navigation Bar (< 768px) ==================== */}
      <nav className="md:hidden safe-pb shrink-0 border-t border-slate-800 bg-slate-900/95">
        <div
          className="grid h-14 px-1"
          style={{ gridTemplateColumns: `repeat(${mobileQuickTabs.length}, minmax(0, 1fr))` }}
        >
          {mobileQuickTabs.map((tab) => {
            const active = tab.route === '__more__' ? isMobileMoreActive : routePath === tab.route;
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
                  {tab.icon === '__more__' ? (
                    <LayoutGrid className="w-4 h-4" />
                  ) : (
                    <NavIcon name={tab.icon} className="w-4 h-4" />
                  )}
                  {tab.badge && tab.badge > 0 ? (
                    <span
                      className={`absolute -top-1.5 -right-2.5 min-w-[14px] h-3.5 px-1 rounded-full text-[9px] font-bold flex items-center justify-center ${
                        tab.badgeTone === 'amber'
                          ? 'bg-amber-500 text-slate-950'
                          : 'keep-white bg-rose-500 text-white'
                      }`}
                    >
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
