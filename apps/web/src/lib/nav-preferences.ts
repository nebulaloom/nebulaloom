import { useCallback, useEffect, useMemo, useState } from 'react';
import type { BootstrapData, NavItem } from '../api';
import { usePreferredRtcPlugin } from './rtc-preference';

export type NavTier = 'core' | 'workspace' | 'admin';

const PINNED_STORAGE_KEY = 'nebulaloom_pinned_nav_routes_v2';
const CHANGE_EVENT = 'nebulaloom:nav-pins-changed';

/** Routes considered technical/admin tools — tucked cleanly into Admin & Developer by default. */
export const ADMIN_DEV_ROUTES = new Set<string>([
  '/org',
  '/openclaw',
  '/integrations',
  '/harness',
  '/plugins',
  '/settings',
]);

/** Default calm daily-driver routes (kept to 5 focused essentials + Home = 6 total). */
export function getDefaultPinnedRoutes(activeRtcRoute: '/rtc-p2p' | '/tytalk'): string[] {
  return ['/im', '/docs', '/tasks', '/calendar', activeRtcRoute];
}

export function classifyNavTier(route: string): NavTier {
  if (ADMIN_DEV_ROUTES.has(route)) return 'admin';
  if (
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

export function readCustomPinnedRoutes(): string[] | null {
  try {
    const raw = window.localStorage.getItem(PINNED_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is string => typeof x === 'string' && x.startsWith('/'));
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function writeCustomPinnedRoutes(routes: string[] | null): void {
  try {
    if (routes === null) {
      window.localStorage.removeItem(PINNED_STORAGE_KEY);
    } else {
      window.localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(Array.from(new Set(routes))));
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
  /** Pinned primary items shown directly in the slim rail, expanded sidebar top, and Workbench quick bar */
  pinnedItems: NavItem[];
  /** Secondary workspace apps (Base, Minutes, Approvals, Mail, Automation, alternate RTC, custom plugins) */
  moreWorkspaceItems: NavItem[];
  /** Admin & developer plugins (Org & RBAC, OpenClaw, Bots & Webhooks) — paired with AI Studio, Plugins, Settings */
  adminPluginItems: NavItem[];
  /** Whether the user has customized their pinned set */
  isCustomized: boolean;
  isPinned: (route: string) => boolean;
  togglePin: (route: string) => void;
  resetPins: () => void;
}

export function useCategorizedNavigation(bootstrap: BootstrapData | null): CategorizedNavigation {
  const { activeRtcPlugin } = usePreferredRtcPlugin(
    bootstrap ?? ({ plugins: [] } as unknown as BootstrapData)
  );
  const activeRtcRoute: '/rtc-p2p' | '/tytalk' =
    activeRtcPlugin === 'official.rtc-p2p' ? '/rtc-p2p' : '/tytalk';

  const [customPins, setCustomPins] = useState<string[] | null>(readCustomPinnedRoutes);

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

  const pinnedSet = useMemo(() => new Set(effectivePinnedRoutes), [effectivePinnedRoutes]);

  const { pinnedItems, moreWorkspaceItems, adminPluginItems } = useMemo(() => {
    const navItems = bootstrap?.navItems ?? [];
    const byRoute = new Map(navItems.map((n) => [n.route, n]));

    // Preserve logical order of pinned routes first, then any extra pinned items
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
    for (const item of navItems) {
      if (seenPinned.has(item.route)) continue;
      if (ADMIN_DEV_ROUTES.has(item.route)) {
        adminPlugins.push(item);
      } else {
        moreWorkspace.push(item);
      }
    }

    return {
      pinnedItems: pinned,
      moreWorkspaceItems: moreWorkspace,
      adminPluginItems: adminPlugins,
    };
  }, [bootstrap?.navItems, effectivePinnedRoutes]);

  const isPinned = useCallback((route: string) => pinnedSet.has(route), [pinnedSet]);

  const togglePin = useCallback(
    (route: string) => {
      const base = customPins ?? getDefaultPinnedRoutes(activeRtcRoute);
      const next = base.includes(route)
        ? base.filter((r) => r !== route)
        : [...base, route];
      setCustomPins(next);
      writeCustomPinnedRoutes(next);
    },
    [customPins, activeRtcRoute]
  );

  const resetPins = useCallback(() => {
    setCustomPins(null);
    writeCustomPinnedRoutes(null);
  }, []);

  return {
    activeRtcRoute,
    pinnedItems,
    moreWorkspaceItems,
    adminPluginItems,
    isCustomized: customPins !== null,
    isPinned,
    togglePin,
    resetPins,
  };
}
