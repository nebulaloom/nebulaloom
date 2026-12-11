import { describe, expect, it } from 'vitest';
import type { NavItem } from '../apps/web/src/api.ts';
import {
  buildUnifiedNavCatalog,
  computeMovedRoute,
  computeNextPinnedToggle,
  computeReorderedRoutes,
  getDefaultPinnedRoutes,
  partitionNavItems,
  readCustomPinnedRoutes,
} from '../apps/web/src/lib/nav-preferences.ts';

const SAMPLE_PLUGINS: NavItem[] = [
  { id: 'im-chat', pluginId: 'official.im', label: '团队消息', route: '/im', icon: 'message-square', order: 10 },
  { id: 'docs-wiki', pluginId: 'official.docs', label: '知识库文档', route: '/docs', icon: 'book-open', order: 20 },
  { id: 'tasks-board', pluginId: 'official.tasks', label: '待办与看板', route: '/tasks', icon: 'check-square', order: 30 },
  { id: 'team-calendar', pluginId: 'official.calendar', label: '团队日历', route: '/calendar', icon: 'calendar', order: 40 },
  { id: 'tytalk-rtc', pluginId: 'official.rtc-tytalk', label: 'TyTalk 会议', route: '/tytalk', icon: 'video', order: 50 },
  { id: 'oa-approvals', pluginId: 'official.oa-approval', label: 'OA 审批', route: '/oa', icon: 'stamp', order: 60 },
  { id: 'org-directory', pluginId: 'official.auth-org', label: '组织与权限', route: '/org', icon: 'users', order: 70 },
];

describe('Sidebar Navigation Customization (Full Unpin, Unified Catalog & Reordering)', () => {
  it('includes Workbench (/home) and built-in admin/dev pages in one unified catalog', () => {
    const catalog = buildUnifiedNavCatalog(SAMPLE_PLUGINS);
    const routes = catalog.map((i) => i.route);
    expect(routes[0]).toBe('/home');
    expect(routes).toContain('/im');
    expect(routes).toContain('/oa');
    expect(routes).toContain('/harness');
    expect(routes).toContain('/plugins');
    expect(routes).toContain('/settings');
  });

  it('defaults to 6 calm routes starting with /home and lets users remove EVERY item including /home down to 0', () => {
    const defaults = getDefaultPinnedRoutes('/tytalk');
    expect(defaults).toEqual(['/home', '/im', '/docs', '/tasks', '/calendar', '/tytalk']);

    // Unpin /home -> moves cleanly into moreWorkspaceItems so it stays accessible in "More"
    const withoutHome = computeNextPinnedToggle(defaults, '/home');
    expect(withoutHome).not.toContain('/home');
    const partWithoutHome = partitionNavItems(SAMPLE_PLUGINS, withoutHome);
    expect(partWithoutHome.pinnedItems.map((i) => i.route)).not.toContain('/home');
    expect(partWithoutHome.moreWorkspaceItems[0]?.route).toBe('/home');

    // Unpin every single remaining item -> allowed all the way down to 0
    let curr = defaults;
    for (const r of defaults) {
      curr = computeNextPinnedToggle(curr, r);
    }
    expect(curr).toEqual([]);
    const emptyPart = partitionNavItems(SAMPLE_PLUGINS, curr);
    expect(emptyPart.pinnedItems).toEqual([]);
    expect(emptyPart.moreWorkspaceItems.map((i) => i.route)).toContain('/home');
    expect(emptyPart.adminPluginItems.map((i) => i.route)).toEqual(
      expect.arrayContaining(['/org', '/harness', '/plugins', '/settings'])
    );
  });

  it('allows pinning Admin & built-in pages (AI Studio, Plugins, Settings) and preserving custom order', () => {
    let routes = getDefaultPinnedRoutes('/tytalk');
    routes = computeNextPinnedToggle(routes, '/harness');
    routes = computeNextPinnedToggle(routes, '/settings');
    routes = computeMovedRoute(routes, '/harness', -Infinity); // move AI Studio to very top

    const part = partitionNavItems(SAMPLE_PLUGINS, routes);
    expect(part.pinnedItems[0]?.route).toBe('/harness');
    expect(part.pinnedItems[part.pinnedItems.length - 1]?.route).toBe('/settings');
    expect(part.adminPluginItems.map((i) => i.route)).not.toContain('/harness');
    expect(part.adminPluginItems.map((i) => i.route)).not.toContain('/settings');
    expect(part.adminPluginItems.map((i) => i.route)).toContain('/plugins');
  });

  it('supports drag-and-drop before/after placement and step up/down movement', () => {
    const base = ['/home', '/im', '/docs', '/tasks', '/tytalk'];

    expect(computeReorderedRoutes(base, '/tytalk', '/home', 'before')).toEqual([
      '/tytalk',
      '/home',
      '/im',
      '/docs',
      '/tasks',
    ]);
    expect(computeReorderedRoutes(base, '/home', '/docs', 'after')).toEqual([
      '/im',
      '/docs',
      '/home',
      '/tasks',
      '/tytalk',
    ]);
    expect(computeMovedRoute(base, '/docs', -1)).toEqual([
      '/home',
      '/docs',
      '/im',
      '/tasks',
      '/tytalk',
    ]);
    expect(computeMovedRoute(base, '/docs', 1)).toEqual([
      '/home',
      '/im',
      '/tasks',
      '/docs',
      '/tytalk',
    ]);
  });

  it('migrates legacy v2 storage by prepending /home while respecting explicit v3 empty arrays', () => {
    const v2Store = {
      getItem: (k: string) =>
        k === 'nebulaloom_pinned_nav_routes_v2' ? JSON.stringify(['/im', '/oa']) : null,
    };
    expect(readCustomPinnedRoutes(v2Store)).toEqual(['/home', '/im', '/oa']);

    const v3EmptyStore = {
      getItem: (k: string) =>
        k === 'nebulaloom_pinned_nav_routes_v3' ? JSON.stringify([]) : null,
    };
    expect(readCustomPinnedRoutes(v3EmptyStore)).toEqual([]);
  });
});
