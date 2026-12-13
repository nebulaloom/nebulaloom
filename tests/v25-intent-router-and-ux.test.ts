import { describe, expect, it } from 'vitest';
import type { NavItem } from '../apps/web/src/api.ts';
import {
  clearPendingIntent,
  describeIntentForUser,
  loadPendingIntent,
  markIntentExecuted,
  resolveIntentFromInput,
  resolveIntentFromLocation,
  savePendingIntent,
  stripIntentParamsFromUrl,
  wasIntentRecentlyExecuted,
} from '../apps/web/src/lib/intent-router.ts';
import {
  filterAdminNavItemsForRole,
  isAdminOrDeveloperPrincipal,
  partitionNavItems,
} from '../apps/web/src/lib/nav-preferences.ts';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    size: () => map.size,
  };
}

describe('v2.5.0 Unified Intent Router', () => {
  it('resolves all 6 canonical intent kinds from QR payloads, links, and pasted codes', () => {
    const origin = 'https://app.nebulaloom.com';

    // 1. add_contact
    const contact1 = resolveIntentFromInput('nlc:@alice@openloom.tytalk.cn', origin);
    expect(contact1?.kind).toBe('add_contact');
    if (contact1?.kind === 'add_contact') {
      expect(contact1.handle).toBe('@alice@openloom.tytalk.cn');
    }
    const contact2 = resolveIntentFromInput('https://app.nebulaloom.com/?addContact=@bob@app.nebulaloom.com', origin);
    expect(contact2?.kind).toBe('add_contact');

    // 2. join_team
    const team1 = resolveIntentFromInput('nl-fed://openloom.tytalk.cn/NL-TEAM-1234', origin);
    expect(team1?.kind).toBe('join_team');
    if (team1?.kind === 'join_team') {
      expect(team1.domain).toBe('openloom.tytalk.cn');
    }

    // 3. join_project
    const proj1 = resolveIntentFromInput('https://app.nebulaloom.com/?projectInvite=PRJ-ABCD-5678', origin);
    expect(proj1?.kind).toBe('join_project');
    if (proj1?.kind === 'join_project') {
      expect(proj1.invite).toContain('PRJ-ABCD-5678');
    }
    const proj2 = resolveIntentFromInput('nl-proj://openloom.tytalk.cn/PRJ-9999-AAAA', origin);
    expect(proj2?.kind).toBe('join_project');

    // 4. join_meeting
    const meet1 = resolveIntentFromInput('https://app.nebulaloom.com/meet/room_demo_250', origin);
    expect(meet1?.kind).toBe('join_meeting');
    if (meet1?.kind === 'join_meeting') {
      expect(meet1.roomId).toBe('room_demo_250');
      expect(meet1.path).toBe('/meet/room_demo_250');
    }
    const meet2 = resolveIntentFromInput('/meet/rm-abc-1234', origin);
    expect(meet2?.kind).toBe('join_meeting');

    // 5. open_doc (public & workspace)
    const pubDoc = resolveIntentFromInput('https://app.nebulaloom.com/share/doc/shr_public_token_99', origin);
    expect(pubDoc?.kind).toBe('open_doc');
    if (pubDoc?.kind === 'open_doc') {
      expect(pubDoc.mode).toBe('public');
      expect(pubDoc.path).toBe('/share/doc/shr_public_token_99');
    }
    const wsDoc = resolveIntentFromInput('https://app.nebulaloom.com/docs?doc=doc_123456', origin);
    expect(wsDoc?.kind).toBe('open_doc');
    if (wsDoc?.kind === 'open_doc') {
      expect(wsDoc.mode).toBe('workspace');
      expect(wsDoc.tokenOrDocId).toBe('doc_123456');
      expect(wsDoc.path).toBe('/docs?doc=doc_123456');
    }

    // 6. connect_site
    const site1 = resolveIntentFromInput('nl-site://openloom.tytalk.cn', origin);
    expect(site1?.kind).toBe('connect_site');
    if (site1?.kind === 'connect_site') {
      expect(site1.serverUrl).toBe('https://openloom.tytalk.cn');
      expect(site1.domain).toBe('openloom.tytalk.cn');
    }
    const site2 = resolveIntentFromInput('https://app.nebulaloom.com/?connectSite=https://openloom.tytalk.cn', origin);
    expect(site2?.kind).toBe('connect_site');
  });

  it('strictly rejects malicious, arbitrary, credentialed, or oversized inputs', () => {
    const origin = 'https://app.nebulaloom.com';
    expect(resolveIntentFromInput('', origin)).toBeNull();
    expect(resolveIntentFromInput('javascript:alert(1)', origin)).toBeNull();
    expect(resolveIntentFromInput('data:text/html,<script>alert(1)</script>', origin)).toBeNull();
    expect(resolveIntentFromInput('https://evil.example.com/phishing', origin)).toBeNull();
    expect(resolveIntentFromInput('http://insecure.example.com/?connectSite=http://evil.com', origin)).toBeNull();
    expect(resolveIntentFromInput('https://user:pass@app.nebulaloom.com/meet/abc123', origin)).toBeNull();
    expect(resolveIntentFromInput('nl-site://user:pass@evil.com', origin)).toBeNull();
    expect(resolveIntentFromInput('a'.repeat(1025), origin)).toBeNull();
  });

  it('extracts location intents and strips only transient query parameters', () => {
    const loc = {
      href: 'https://test.nebulaloom.com/?projectInvite=PRJ-TEST-2500&keepMe=1',
      pathname: '/',
      search: '?projectInvite=PRJ-TEST-2500&keepMe=1',
      origin: 'https://test.nebulaloom.com',
    };
    const intent = resolveIntentFromLocation(loc);
    expect(intent?.kind).toBe('join_project');

    const url = new URL(loc.href);
    const mutated = stripIntentParamsFromUrl(url);
    expect(mutated).toBe(true);
    expect(url.searchParams.has('projectInvite')).toBe(false);
    expect(url.searchParams.get('keepMe')).toBe('1');
  });

  it('persists pending intent with localStorage fallback, enforces TTL, and guards duplicate execution', () => {
    const session = createMemoryStorage();
    const local = createMemoryStorage();
    const now = 1_700_000_000_000;
    const intent = resolveIntentFromInput('nl-proj://app.nebulaloom.com/PRJ-UNIT-1001', 'https://app.nebulaloom.com', now);
    expect(intent).not.toBeNull();

    savePendingIntent(intent, 'https://app.nebulaloom.com', { session, local });
    expect(loadPendingIntent('https://app.nebulaloom.com', now + 5_000, { session, local })?.kind).toBe('join_project');

    // Simulate OAuth cross-tab / new session where sessionStorage is empty but localStorage remains
    const emptySession = createMemoryStorage();
    expect(loadPendingIntent('https://app.nebulaloom.com', now + 10_000, { session: emptySession, local })?.kind).toBe('join_project');

    // TTL expiration (>30 min)
    expect(loadPendingIntent('https://app.nebulaloom.com', now + 31 * 60_000, { session, local })).toBeNull();

    // Clear removes from both stores
    savePendingIntent(intent, 'https://app.nebulaloom.com', { session, local });
    clearPendingIntent('https://app.nebulaloom.com', { session, local });
    expect(loadPendingIntent('https://app.nebulaloom.com', now + 1_000, { session, local })).toBeNull();

    // 60s idempotency dedupe guard
    const dedupeStore = createMemoryStorage();
    expect(wasIntentRecentlyExecuted(intent!.idempotencyKey, now, dedupeStore)).toBe(false);
    markIntentExecuted(intent!.idempotencyKey, now, dedupeStore);
    expect(wasIntentRecentlyExecuted(intent!.idempotencyKey, now + 15_000, dedupeStore)).toBe(true);
    expect(wasIntentRecentlyExecuted(intent!.idempotencyKey, now + 61_000, dedupeStore)).toBe(false);
  });

  it('produces plain-language bilingual descriptions with zero protocol jargon', () => {
    const samples = [
      resolveIntentFromInput('nlc:@alice@openloom.tytalk.cn', 'https://app.nebulaloom.com')!,
      resolveIntentFromInput('nl-fed://openloom.tytalk.cn/NL-TEAM-1234', 'https://app.nebulaloom.com')!,
      resolveIntentFromInput('nl-proj://openloom.tytalk.cn/PRJ-ABCD-5678', 'https://app.nebulaloom.com')!,
      resolveIntentFromInput('/meet/room_demo_250', 'https://app.nebulaloom.com')!,
      resolveIntentFromInput('/share/doc/shr_public_token_99', 'https://app.nebulaloom.com')!,
      resolveIntentFromInput('/docs?doc=doc_123456', 'https://app.nebulaloom.com')!,
      resolveIntentFromInput('nl-site://openloom.tytalk.cn', 'https://app.nebulaloom.com')!,
    ];

    const forbidden = /Ed25519|scrypt|A2UI|微内核|Microkernel|SameSite|official\.auth-org/i;
    for (const intent of samples) {
      const zh = describeIntentForUser(intent, (z) => z);
      const en = describeIntentForUser(intent, (_, e) => e);
      for (const copy of [zh, en]) {
        expect(copy.badge.length).toBeGreaterThan(0);
        expect(copy.title.length).toBeGreaterThan(0);
        expect(copy.actionLabel.length).toBeGreaterThan(0);
        const combined = `${copy.badge} ${copy.title} ${copy.subtitle} ${copy.actionLabel}`;
        expect(combined).not.toMatch(forbidden);
      }
    }
  });
});

describe('v2.5.0 Role-Scoped Navigation (Calm Default for Ordinary Members)', () => {
  const SAMPLE_PLUGINS: NavItem[] = [
    { id: 'im-chat', pluginId: 'official.im', label: '团队消息', route: '/im', icon: 'message-square', order: 10 },
    { id: 'docs-wiki', pluginId: 'official.docs', label: '知识库文档', route: '/docs', icon: 'book-open', order: 20 },
    { id: 'org-directory', pluginId: 'official.auth-org', label: '组织与权限', route: '/org', icon: 'users', order: 70 },
    { id: 'openclaw-bridge', pluginId: 'official.openclaw', label: 'OpenClaw', route: '/openclaw', icon: 'bot', order: 80 },
    { id: 'integrations-bots', pluginId: 'official.integrations', label: '机器人与集成', route: '/integrations', icon: 'webhook', order: 85 },
  ];

  it('hides platform construction routes from ordinary members, guests, and external collaborators while keeping personal /settings', () => {
    const part = partitionNavItems(SAMPLE_PLUGINS, ['/home', '/im', '/docs']);

    // Ordinary member
    const memberAdmin = filterAdminNavItemsForRole(
      part.adminPluginItems,
      { roles: ['member'], isServerAdmin: false },
      'multi-user'
    );
    expect(memberAdmin.map((i) => i.route)).toEqual(['/settings']);
    expect(isAdminOrDeveloperPrincipal({ roles: ['member'] }, 'multi-user')).toBe(false);

    // Quick-try guest (even if guest has owner role in sandbox, isGuest hides platform clutter!)
    const guestAdmin = filterAdminNavItemsForRole(
      part.adminPluginItems,
      { roles: ['owner'], isGuest: true },
      'multi-user'
    );
    expect(guestAdmin.map((i) => i.route)).toEqual(['/settings']);

    // External partner
    const extAdmin = filterAdminNavItemsForRole(
      part.adminPluginItems,
      { roles: ['collaborator'], isExternal: true },
      'multi-user'
    );
    expect(extAdmin.map((i) => i.route)).toEqual(['/settings']);
  });

  it('keeps full admin/developer catalog available for workspace admins, owners, server admins, and local single-user mode', () => {
    const part = partitionNavItems(SAMPLE_PLUGINS, ['/home', '/im', '/docs']);
    const expectedAdminRoutes = ['/org', '/openclaw', '/integrations', '/studio', '/harness', '/plugins', '/settings'];

    const ownerAdmin = filterAdminNavItemsForRole(
      part.adminPluginItems,
      { roles: ['owner'], isServerAdmin: false },
      'multi-user'
    );
    expect(ownerAdmin.map((i) => i.route)).toEqual(expect.arrayContaining(expectedAdminRoutes));

    const serverAdmin = filterAdminNavItemsForRole(
      part.adminPluginItems,
      { roles: ['member'], isServerAdmin: true },
      'multi-user'
    );
    expect(serverAdmin.map((i) => i.route)).toEqual(expect.arrayContaining(expectedAdminRoutes));

    const localSingle = filterAdminNavItemsForRole(part.adminPluginItems, null, 'local-single-user');
    expect(localSingle.map((i) => i.route)).toEqual(expect.arrayContaining(expectedAdminRoutes));
  });
});
