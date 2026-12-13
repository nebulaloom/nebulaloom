import { useCallback, useEffect, useMemo, useState } from 'react';
import type { BootstrapData, NavItem } from '../api';
import { usePreferredRtcPlugin } from './rtc-preference';

export type NavTier = 'core' | 'workspace' | 'admin';

const PINNED_STORAGE_KEY_V3 = 'nebulaloom_pinned_nav_routes_v3';
const LEGACY_PINNED_STORAGE_KEY_V2 = 'nebulaloom_pinned_nav_routes_v2';
const CHANGE_EVENT = 'nebulaloom:nav-pins-changed';

/** Built-in Workbench Home destination — now fully pinnable, reorderable & removable like every other item. */
export const CORE_HOME_NAV_ITEM: NavItem = {
  id: 'core-home',
  pluginId: 'core',
  label: '工作台',
  route: '/home',
  icon: 'home',
  order: -100,
};

/** Built-in Cross-Site Project Spaces destination (v2.0.0) — pinnable & reorderable. */
export const CORE_PROJECTS_NAV_ITEM: NavItem = {
  id: 'core-projects',
  pluginId: 'core',
  label: '项目空间',
  route: '/projects',
  icon: 'briefcase',
  order: -85,
};

/** Built-in platform/admin destinations — also fully pinnable & reorderable. */
export const BUILTIN_ADMIN_NAV_ITEMS: NavItem[] = [
  {
    id: 'core-studio',
    pluginId: 'core',
    label: '插件工坊',
    route: '/studio',
    icon: 'sparkles',
    order: 895,
  },
  {
    id: 'core-harness',
    pluginId: 'core',
    label: 'AI Studio',
    route: '/harness',
    icon: 'bot',
    order: 900,
  },
  {
    id: 'core-plugins',
    pluginId: 'core',
    label: '插件与安全',
    route: '/plugins',
    icon: 'shield',
    order: 910,
  },
  {
    id: 'core-settings',
    pluginId: 'core',
    label: '外观与设置',
    route: '/settings',
    icon: 'settings',
    order: 920,
  },
];

/** Routes strictly for platform/workspace admins & developers (hidden by default from ordinary members). */
export const PLATFORM_ADMIN_ONLY_ROUTES = new Set<string>([
  '/org',
  '/openclaw',
  '/integrations',
  '/studio',
  '/harness',
  '/plugins',
]);

/** Routes considered technical/admin tools — grouped under Admin & Developer when unpinned. */
export const ADMIN_DEV_ROUTES = new Set<string>([
  ...PLATFORM_ADMIN_ONLY_ROUTES,
  '/settings',
]);

export function isAdminOrDeveloperPrincipal(
  principal?: { roles?: string[]; isServerAdmin?: boolean; isGuest?: boolean; isExternal?: boolean } | null,
  authMode?: string
): boolean {
  if (authMode === 'local-single-user') return true;
  if (!principal) return false;
  if (principal.isServerAdmin) return true;
  if (principal.isExternal || principal.isGuest) return false;
  const roles = (principal.roles ?? []).map((r) => String(r).toLowerCase());
  return roles.some((r) => r === 'owner' || r === 'admin' || r === 'manager' || r === 'developer');
}

/**
 * Role-scoped view of admin/developer items: ordinary members keep personal `/settings`
 * without daily clutter from platform-construction tools (`/plugins`, `/studio`, `/harness`, `/org`, `/integrations`).
 */
export function filterAdminNavItemsForRole(
  adminItems: NavItem[],
  principal?: { roles?: string[]; isServerAdmin?: boolean; isGuest?: boolean; isExternal?: boolean } | null,
  authMode?: string
): NavItem[] {
  if (isAdminOrDeveloperPrincipal(principal, authMode)) {
    return adminItems;
  }
  return adminItems.filter((item) => !PLATFORM_ADMIN_ONLY_ROUTES.has(item.route));
}

/** Default calm daily-driver routes (6 balanced essentials; EVERY item including /home can be moved or removed). */
export function getDefaultPinnedRoutes(activeRtcRoute: '/rtc-p2p' | '/tytalk'): string[] {
  return ['/home', '/im', '/docs', '/tasks', '/calendar', activeRtcRoute];
}

export function classifyNavTier(route: string): NavTier {
  if (ADMIN_DEV_ROUTES.has(route)) return 'admin';
  if (
    route === '/home' ||
    route === '/projects' ||
    route === '/im' ||
    route === '/docs' ||
    route === '/tasks' ||
    route === '/calendar' ||
    route === '/rtc-p2p' ||
    route === '/tytalk'
  ) {
    return 'core';
  }
  return 'workspace';
}

/** Merge plugin navItems with built-in core destinations (deduplicated by route). */
export function buildUnifiedNavCatalog(pluginNavItems: NavItem[]): NavItem[] {
  const seen = new Set<string>();
  const catalog: NavItem[] = [];

  const push = (item: NavItem) => {
    if (!item?.route || seen.has(item.route)) return;
    seen.add(item.route);
    catalog.push(item);
  };

  push(CORE_HOME_NAV_ITEM);
  push(CORE_PROJECTS_NAV_ITEM);
  for (const item of pluginNavItems) {
    push(item);
  }
  for (const item of BUILTIN_ADMIN_NAV_ITEMS) {
    push(item);
  }
  return catalog;
}

/** Pure helper: toggle pin state with NO forced minimum (allows removing every item including /home). */
export function computeNextPinnedToggle(current: string[], route: string): string[] {
  const unique = Array.from(new Set(current));
  if (unique.includes(route)) {
    return unique.filter((r) => r !== route);
  }
  return [...unique, route];
}

/** Pure helper: reorder a pinned route before/after another pinned route. */
export function computeReorderedRoutes(
  current: string[],
  fromRoute: string,
  toRoute: string,
  position: 'before' | 'after' = 'before'
): string[] {
  if (!fromRoute || !toRoute || fromRoute === toRoute) return Array.from(new Set(current));
  const list = Array.from(new Set(current));
  const fromIdx = list.indexOf(fromRoute);
  const targetIdx = list.indexOf(toRoute);
  if (fromIdx === -1 || targetIdx === -1) return list;

  const without = list.filter((r) => r !== fromRoute);
  const nextTargetIdx = without.indexOf(toRoute);
  const insertIdx = position === 'after' ? nextTargetIdx + 1 : nextTargetIdx;
  without.splice(insertIdx, 0, fromRoute);
  return without;
}

/** Pure helper: move a pinned route by relative delta (-1 up, +1 down, -Infinity top). */
export function computeMovedRoute(current: string[], route: string, delta: number): string[] {
  const list = Array.from(new Set(current));
  const idx = list.indexOf(route);
  if (idx === -1) return list;
  const target =
    delta === -Infinity
      ? 0
      : delta === Infinity
        ? list.length - 1
        : Math.max(0, Math.min(list.length - 1, idx + delta));
  if (target === idx) return list;
  const next = list.slice();
  const [item] = next.splice(idx, 1);
  next.splice(target, 0, item);
  return next;
}

/** Pure helper: partition unified catalog into ordered pinned items, unpinned workspace items & unpinned admin items. */
export function partitionNavItems(
  pluginNavItems: NavItem[],
  effectivePinnedRoutes: string[]
): {
  allNavItems: NavItem[];
  pinnedItems: NavItem[];
  moreWorkspaceItems: NavItem[];
  adminPluginItems: NavItem[];
} {
  const allNavItems = buildUnifiedNavCatalog(pluginNavItems);
  const byRoute = new Map(allNavItems.map((n) => [n.route, n]));

  const pinned: NavItem[] = [];
  const seenPinned = new Set<string>();
  for (const r of effectivePinnedRoutes) {
    const item = byRoute.get(r);
    if (item && !seenPinned.has(item.route)) {
      pinned.push(item);
      seenPinned.add(item.route);
    }
  }

  const moreWorkspace: NavItem[] = [];
  const adminPlugins: NavItem[] = [];
  for (const item of allNavItems) {
    if (seenPinned.has(item.route)) continue;
    if (ADMIN_DEV_ROUTES.has(item.route)) {
      adminPlugins.push(item);
    } else {
      moreWorkspace.push(item);
    }
  }

  return {
    allNavItems,
    pinnedItems: pinned,
    moreWorkspaceItems: moreWorkspace,
    adminPluginItems: adminPlugins,
  };
}

export function readCustomPinnedRoutes(storage?: Pick<Storage, 'getItem'>): string[] | null {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!store) return null;

    const rawV3 = store.getItem(PINNED_STORAGE_KEY_V3);
    if (rawV3 !== null) {
      const parsed = JSON.parse(rawV3);
      if (Array.isArray(parsed)) {
        return Array.from(
          new Set(parsed.filter((x): x is string => typeof x === 'string' && x.startsWith('/')))
        );
      }
    }

    // Transparent upgrade from v2 (where /home was implicitly fixed above custom pins)
    const rawV2 = store.getItem(LEGACY_PINNED_STORAGE_KEY_V2);
    if (rawV2 !== null) {
      const parsed = JSON.parse(rawV2);
      if (Array.isArray(parsed)) {
        const cleaned = parsed.filter(
          (x): x is string => typeof x === 'string' && x.startsWith('/')
        );
        return Array.from(new Set(cleaned.includes('/home') ? cleaned : ['/home', ...cleaned]));
      }
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function writeCustomPinnedRoutes(routes: string[] | null): void {
  try {
    if (routes === null) {
      window.localStorage.removeItem(PINNED_STORAGE_KEY_V3);
      window.localStorage.removeItem(LEGACY_PINNED_STORAGE_KEY_V2);
    } else {
      window.localStorage.setItem(
        PINNED_STORAGE_KEY_V3,
        JSON.stringify(Array.from(new Set(routes)))
      );
    }
  } catch {
    // ignore storage errors
  }
  try {
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT));
  } catch {
    // ignore
  }
}

export interface CategorizedNavigation {
  /** Active meeting route based on user's chosen RTC engine preference */
  activeRtcRoute: '/rtc-p2p' | '/tytalk';
  /** Complete unified navigation catalog (Home + enabled plugins + AI Studio/Plugins/Settings) */
  allNavItems: NavItem[];
  /** Pinned primary items shown directly in the slim rail, expanded sidebar, mobile quick tabs & Workbench */
  pinnedItems: NavItem[];
  /** Unpinned workspace apps (includes Home if unpinned, plus Base, Minutes, Approvals, Mail, Automation, custom plugins) */
  moreWorkspaceItems: NavItem[];
  /** Unpinned Admin & Developer destinations (Org, OpenClaw, Bots, AI Studio, Plugins, Settings) */
  adminPluginItems: NavItem[];
  /** Role-filtered Admin & Developer destinations (ordinary members only see personal Settings) */
  visibleAdminItems: NavItem[];
  /** Whether current user holds workspace/server admin or developer role */
  isAdminOrDev: boolean;
  /** Whether the user has customized their pinned list or order */
  isCustomized: boolean;
  isPinned: (route: string) => boolean;
  togglePin: (route: string) => void;
  pinRoute: (route: string) => void;
  unpinRoute: (route: string) => void;
  reorderPinned: (fromRoute: string, toRoute: string, position?: 'before' | 'after') => void;
  movePin: (route: string, delta: number) => void;
  movePinToTop: (route: string) => void;
  setPinnedRoutes: (routes: string[]) => void;
  resetPins: () => void;
}

export function useCategorizedNavigation(bootstrap: BootstrapData | null): CategorizedNavigation {
  const { activeRtcPlugin } = usePreferredRtcPlugin(
    bootstrap ?? ({ plugins: [] } as unknown as BootstrapData)
  );
  const activeRtcRoute: '/rtc-p2p' | '/tytalk' =
    activeRtcPlugin === 'official.rtc-p2p' ? '/rtc-p2p' : '/tytalk';

  const [customPins, setCustomPins] = useState<string[] | null>(() => readCustomPinnedRoutes());

  useEffect(() => {
    const sync = () => setCustomPins(readCustomPinnedRoutes());
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const effectivePinnedRoutes = useMemo(
    () => customPins ?? getDefaultPinnedRoutes(activeRtcRoute),
    [customPins, activeRtcRoute]
  );

  const { allNavItems, pinnedItems, moreWorkspaceItems, adminPluginItems } = useMemo(
    () => partitionNavItems(bootstrap?.navItems ?? [], effectivePinnedRoutes),
    [bootstrap?.navItems, effectivePinnedRoutes]
  );

  const pinnedSet = useMemo(
    () => new Set(pinnedItems.map((i) => i.route)),
    [pinnedItems]
  );

  // Use the currently rendered visible pinned order as the mutation baseline
  // so up/down and drag-drop indexes always match what the user sees on screen.
  const visiblePinnedRoutes = useMemo(
    () => pinnedItems.map((i) => i.route),
    [pinnedItems]
  );

  const commitPins = useCallback((next: string[]) => {
    const unique = Array.from(new Set(next));
    setCustomPins(unique);
    writeCustomPinnedRoutes(unique);
  }, []);

  const isPinned = useCallback((route: string) => pinnedSet.has(route), [pinnedSet]);

  const togglePin = useCallback(
    (route: string) => {
      commitPins(computeNextPinnedToggle(visiblePinnedRoutes, route));
    },
    [visiblePinnedRoutes, commitPins]
  );

  const pinRoute = useCallback(
    (route: string) => {
      if (visiblePinnedRoutes.includes(route)) return;
      commitPins([...visiblePinnedRoutes, route]);
    },
    [visiblePinnedRoutes, commitPins]
  );

  const unpinRoute = useCallback(
    (route: string) => {
      if (!visiblePinnedRoutes.includes(route)) return;
      commitPins(visiblePinnedRoutes.filter((r) => r !== route));
    },
    [visiblePinnedRoutes, commitPins]
  );

  const reorderPinned = useCallback(
    (fromRoute: string, toRoute: string, position: 'before' | 'after' = 'before') => {
      const next = computeReorderedRoutes(visiblePinnedRoutes, fromRoute, toRoute, position);
      commitPins(next);
    },
    [visiblePinnedRoutes, commitPins]
  );

  const movePin = useCallback(
    (route: string, delta: number) => {
      const next = computeMovedRoute(visiblePinnedRoutes, route, delta);
      commitPins(next);
    },
    [visiblePinnedRoutes, commitPins]
  );

  const movePinToTop = useCallback(
    (route: string) => {
      const next = computeMovedRoute(visiblePinnedRoutes, route, -Infinity);
      commitPins(next);
    },
    [visiblePinnedRoutes, commitPins]
  );

  const setPinnedRoutes = useCallback(
    (routes: string[]) => {
      commitPins(routes);
    },
    [commitPins]
  );

  const resetPins = useCallback(() => {
    setCustomPins(null);
    writeCustomPinnedRoutes(null);
  }, []);

  const isAdminOrDev = useMemo(
    () => isAdminOrDeveloperPrincipal(bootstrap?.principal, bootstrap?.authMode),
    [bootstrap?.principal, bootstrap?.authMode]
  );

  const visibleAdminItems = useMemo(
    () => filterAdminNavItemsForRole(adminPluginItems, bootstrap?.principal, bootstrap?.authMode),
    [adminPluginItems, bootstrap?.principal, bootstrap?.authMode]
  );

  return {
    activeRtcRoute,
    allNavItems,
    pinnedItems,
    moreWorkspaceItems,
    adminPluginItems,
    visibleAdminItems,
    isAdminOrDev,
    isCustomized: customPins !== null,
    isPinned,
    togglePin,
    pinRoute,
    unpinRoute,
    reorderPinned,
    movePin,
    movePinToTop,
    setPinnedRoutes,
    resetPins,
  };
}
