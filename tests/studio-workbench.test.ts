import { describe, expect, it } from 'vitest';
import { createNebulaLoomServer } from '@nebulaloom/server';

describe('Plugin Studio Workbench: Real PGlite Sandbox, Live Local Env & Personal Install', () => {
  it('supports zero-code blueprint creation, interactive real-DB CRUD, IM card capture, live local env reads, visual meta edits, fork, and 1-click install', async () => {
    const bundle = await createNebulaLoomServer({
      enableAuthOrg: false,
      autoEnablePlugins: ['official.im', 'official.tasks', 'official.docs'],
    });
    try {
      // 1. Seed a REAL task & REAL doc in the local workspace so Live Env mode can read them
      const realTaskRes = await bundle.app.request('/api/plugins/official.tasks/actions/create_task', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '本机真实待办：完成 Q2 架构评审', priority: 'high' }),
      });
      expect(realTaskRes.status).toBe(200);

      // 2. Check Studio catalog exposes blueprints & quick enhancements
      const catRes = await bundle.app.request('/api/studio/catalog');
      expect(catRes.status).toBe(200);
      const cat = (await catRes.json()) as {
        blueprints: Array<{ id: string }>;
        quickEnhancements: Array<{ id: string }>;
        canInstallWorkspace: boolean;
      };
      expect(cat.blueprints.length).toBeGreaterThanOrEqual(6);
      expect(cat.blueprints.some((b) => b.id === 'team-weekly-digest')).toBe(true);
      expect(cat.quickEnhancements.length).toBeGreaterThanOrEqual(5);
      expect(cat.canInstallWorkspace).toBe(true);

      // 3. Create draft from the Live Data Digest blueprint (zero code!)
      const createRes = await bundle.app.request('/api/studio/drafts/blueprint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blueprintId: 'team-weekly-digest', name: '我的本机周报助手' }),
      });
      expect(createRes.status).toBe(201);
      const { draft } = (await createRes.json()) as {
        draft: { draftId: string; pluginId: string; name: string; status: string; lastTestReport?: { ok: boolean; passedCount: number } };
      };
      expect(draft.status).toBe('validated');
      expect(draft.lastTestReport?.ok).toBe(true);

      // 4. Boot interactive sandbox in LIVE LOCAL ENVIRONMENT mode (reads real local tasks!)
      const bootRes = await bundle.app.request(`/api/studio/drafts/${draft.draftId}/sandbox/boot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'live', allowLiveWrites: false }),
      });
      expect(bootRes.status).toBe(200);
      const booted = (await bootRes.json()) as {
        state: { mode: string; setupOk: boolean; tables: Array<{ tableName: string; rowCount: number }> };
        page: { schemaVersion: string; stats: Array<{ label: string; value: number | string }> };
      };
      expect(booted.state.setupOk).toBe(true);
      expect(booted.state.mode).toBe('live');
      expect(booted.page.schemaVersion).toBe('a2ui/page-v1');
      // First stat card should reflect the real local task we created!
      const openTasksStat = booted.page.stats.find((s) => s.label.includes('进行中待办'));
      expect(Number(openTasksStat?.value ?? 0)).toBeGreaterThanOrEqual(1);

      // 5. Submit createForm interactively in Live Mode (allowLiveWrites=false captures IM card safely!)
      const actRes = await bundle.app.request(`/api/studio/drafts/${draft.draftId}/sandbox/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'generate_digest',
          payload: { title: '周五联调周报', channelId: 'chn_general', notes: '本机真实数据已接入' },
          mode: 'live',
          allowLiveWrites: false,
          refreshPage: true,
        }),
      });
      expect(actRes.status).toBe(200);
      const actBody = (await actRes.json()) as {
        result: { openTasks: number; cardDelivered: boolean };
        state: {
          tables: Array<{ tableName: string; rowCount: number }>;
          capturedCards: Array<{ deliveredLive: boolean; card?: { title?: string } }>;
        };
        page: { items: Array<{ title: string }> };
      };
      expect(actBody.result.openTasks).toBeGreaterThanOrEqual(1);
      expect(actBody.page.items.some((i) => i.title === '周五联调周报')).toBe(true);
      // Real PGlite table row was persisted inside the sandbox session!
      const digestTable = actBody.state.tables.find((t) => t.tableName === 'digests');
      expect(digestTable?.rowCount).toBe(1);
      // IM interactive card was captured for live preview without spamming real chat
      expect(actBody.state.capturedCards.length).toBe(1);
      expect(actBody.state.capturedCards[0]?.deliveredLive).toBe(false);
      expect(actBody.state.capturedCards[0]?.card?.title).toContain('周五联调周报');

      // 6. Run automated test suite + custom assertion case
      const testRes = await bundle.app.request(`/api/studio/drafts/${draft.draftId}/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'live',
          customCases: [
            {
              id: 'tc_list',
              name: 'AI 工具 list_digests 可正常调用',
              kind: 'tool',
              target: 'list_digests',
              payload: {},
              expectOk: true,
              expectContains: 'digests',
            },
          ],
        }),
      });
      expect(testRes.status).toBe(200);
      const { report } = (await testRes.json()) as {
        report: { ok: boolean; checks: Array<{ id: string; status: string }> };
      };
      expect(report.ok).toBe(true);
      expect(report.checks.some((c) => c.id === 'crud_roundtrip' && c.status === 'pass')).toBe(true);
      expect(report.checks.some((c) => c.id === 'custom_tc_list' && c.status === 'pass')).toBe(true);

      // 7. Zero-code visual metadata update (rename without touching JS)
      const metaRes = await bundle.app.request(`/api/studio/drafts/${draft.draftId}/meta`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '团队实时周报中心', navLabel: '实时周报' }),
      });
      expect(metaRes.status).toBe(200);
      const metaBody = (await metaRes.json()) as { draft: { name: string } };
      expect(metaBody.draft.name).toBe('团队实时周报中心');

      // 8. 1-click install locally & verify immediately callable in live workspace
      const pubRes = await bundle.app.request(`/api/studio/drafts/${draft.draftId}/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ installScope: 'workspace' }),
      });
      expect(pubRes.status).toBe(200);
      const pubBody = (await pubRes.json()) as { record: { manifest: { id: string }; status: string } };
      expect(pubBody.record.status).toBe('enabled');

      const liveInvoke = await bundle.app.request(
        `/api/plugins/${encodeURIComponent(pubBody.record.manifest.id)}/actions/render_page`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tab: 'all', search: '' }),
        }
      );
      expect(liveInvoke.status).toBe(200);

      // 9. Fork/edit the installed plugin back in Studio
      const forkRes = await bundle.app.request('/api/studio/drafts/fork', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pluginId: pubBody.record.manifest.id, mode: 'fork' }),
      });
      expect(forkRes.status).toBe(201);
      const forkBody = (await forkRes.json()) as { draft: { pluginId: string; status: string } };
      expect(forkBody.draft.pluginId).not.toBe(pubBody.record.manifest.id);
      expect(forkBody.draft.status).toBe('validated');
    } finally {
      await bundle.pluginStudio.closeAllSandboxes();
      await bundle.kernel.close();
    }
  });

  it('allows non-admin members to self-install a private personal plugin isolated strictly to themselves', async () => {
    const bundle = await createNebulaLoomServer({
      enableAuthOrg: true,
      autoEnablePlugins: ['official.auth-org', 'official.im', 'official.tasks'],
    });
    try {
      // Bootstrap admin
      const setupRes = await bundle.app.request('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'password123', displayName: 'Admin' }),
      });
      expect(setupRes.status).toBe(200);
      const { session: adminSession } = (await setupRes.json()) as { session: { token: string } };
      const adminToken = adminSession.token;

      // Create two normal members: alice and bob
      const createMember = async (username: string) => {
        const uRes = await bundle.app.request('/api/plugins/official.auth-org/actions/create_user', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ username, displayName: username, password: 'password123', roles: ['member'] }),
        });
        expect(uRes.status).toBe(200);
        const login = await bundle.app.request('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password: 'password123' }),
        });
        expect(login.status).toBe(200);
        return ((await login.json()) as { session: { token: string } }).session.token;
      };

      const aliceToken = await createMember('alice');
      const bobToken = await createMember('bob');

      // Alice builds a CRM plugin from blueprint (zero code!)
      const bpRes = await bundle.app.request('/api/studio/drafts/blueprint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
        body: JSON.stringify({ blueprintId: 'crm-pipeline', name: 'Alice 专属客户跟进' }),
      });
      expect(bpRes.status).toBe(201);
      const { draft } = (await bpRes.json()) as { draft: { draftId: string; pluginId: string } };

      // Global workspace install is still blocked for non-admin Alice
      const globalFail = await bundle.app.request(`/api/studio/drafts/${draft.draftId}/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
        body: JSON.stringify({ installScope: 'workspace' }),
      });
      expect(globalFail.status).toBe(403);

      // Personal local install SUCCEEDS immediately for Alice!
      const personalOk = await bundle.app.request(`/api/studio/drafts/${draft.draftId}/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
        body: JSON.stringify({ installScope: 'personal' }),
      });
      expect(personalOk.status).toBe(200);
      const { record } = (await personalOk.json()) as { record: { installScope: string; ownerUserId: string; manifest: { id: string } } };
      expect(record.installScope).toBe('personal');
      expect(record.ownerUserId).toBeTruthy();

      // Alice sees it in her UI bootstrap & can run it immediately
      const aliceBoot = await bundle.app.request('/api/bootstrap', {
        headers: { Authorization: `Bearer ${aliceToken}` },
      });
      const aliceUi = (await aliceBoot.json()) as { navItems: Array<{ pluginId: string }> };
      expect(aliceUi.navItems.some((n) => n.pluginId === record.manifest.id)).toBe(true);

      const aliceCall = await bundle.app.request(`/api/plugins/${record.manifest.id}/actions/render_page`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
        body: JSON.stringify({}),
      });
      expect(aliceCall.status).toBe(200);

      // Bob CANNOT see Alice's personal plugin in bootstrap or invoke it!
      const bobBoot = await bundle.app.request('/api/bootstrap', {
        headers: { Authorization: `Bearer ${bobToken}` },
      });
      const bobUi = (await bobBoot.json()) as { navItems: Array<{ pluginId: string }> };
      expect(bobUi.navItems.some((n) => n.pluginId === record.manifest.id)).toBe(false);

      const bobCall = await bundle.app.request(`/api/plugins/${record.manifest.id}/actions/render_page`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobToken}` },
        body: JSON.stringify({}),
      });
      expect(bobCall.status).toBe(403);
    } finally {
      await bundle.pluginStudio.closeAllSandboxes();
      await bundle.kernel.close();
    }
  });
});
