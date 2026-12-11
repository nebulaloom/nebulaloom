import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('Phase A: Multi-Tenant Cloud Isolation (Workspace Plugins, BYOK Models & Storage Quotas)', () => {
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()?.kernel.close();
  });

  async function bootCloudServer(opts?: { maxWorkspaceStorageBytes?: number }) {
    const prevMode = process.env.NEBULALOOM_DEPLOYMENT_MODE;
    process.env.NEBULALOOM_DEPLOYMENT_MODE = 'cloud-multi-tenant';
    try {
      const bundle = await createNebulaLoomServer({
        maxWorkspaceStorageBytes: opts?.maxWorkspaceStorageBytes,
      });
      servers.push(bundle);

      // Enable multi-user auth-org & initialize server super admin first
      const localOwner = (await bundle.kernel.resolvePrincipal())!;
      await bundle.kernel.enablePlugin('official.auth-org', localOwner);
      const adminSess = await bundle.kernel.invokeAction<{ token: string }>(
        'official.auth-org',
        'setup_admin',
        { username: 'rootadmin', displayName: 'Server Admin', password: 'RootPassword123' },
        localOwner
      );

      // Publicly register Org A (alice) & Org B (bob) — neither is isServerAdmin!
      const aliceReg = await bundle.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'alice',
          displayName: 'Alice Org A',
          password: 'AlicePassword123',
        }),
      });
      expect(aliceReg.status).toBe(201);
      const aliceData = (await aliceReg.json()) as {
        session: { token: string; principal: { id: string; workspaceId: string; isServerAdmin?: boolean } };
        workspace: { id: string };
      };

      const bobReg = await bundle.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: 'bob',
          displayName: 'Bob Org B',
          password: 'BobPassword123',
        }),
      });
      expect(bobReg.status).toBe(201);
      const bobData = (await bobReg.json()) as {
        session: { token: string; principal: { id: string; workspaceId: string; isServerAdmin?: boolean } };
        workspace: { id: string };
      };

      expect(aliceData.session.principal.isServerAdmin).toBe(false);
      expect(bobData.session.principal.isServerAdmin).toBe(false);
      expect(aliceData.workspace.id).not.toBe(bobData.workspace.id);

      return {
        bundle,
        adminToken: adminSess.token,
        aliceToken: aliceData.session.token,
        aliceWs: aliceData.workspace.id,
        bobToken: bobData.session.token,
        bobWs: bobData.workspace.id,
        restoreEnv: () => {
          if (prevMode === undefined) delete process.env.NEBULALOOM_DEPLOYMENT_MODE;
          else process.env.NEBULALOOM_DEPLOYMENT_MODE = prevMode;
        },
      };
    } catch (err) {
      if (prevMode === undefined) delete process.env.NEBULALOOM_DEPLOYMENT_MODE;
      else process.env.NEBULALOOM_DEPLOYMENT_MODE = prevMode;
      throw err;
    }
  }

  it('Isolates per-workspace plugin enable/disable across Org A and Org B without affecting server state', async () => {
    const ctx = await bootCloudServer();
    try {
      const { bundle, aliceToken, aliceWs, bobToken, bobWs } = ctx;
      const aliceHeaders = { Authorization: `Bearer ${aliceToken}`, 'Content-Type': 'application/json' };
      const bobHeaders = { Authorization: `Bearer ${bobToken}`, 'Content-Type': 'application/json' };

      // 1. Alice (Org A admin, non-server-admin) disables official.oa-approval in Org A
      const disRes = await bundle.app.request('/api/workspaces/plugins/official.oa-approval/disable', {
        method: 'POST',
        headers: aliceHeaders,
        body: '{}',
      });
      expect(disRes.status).toBe(200);
      const disJson = (await disRes.json()) as {
        plugin: { status: string; serverStatus: string; workspaceEnabled: boolean };
      };
      expect(disJson.plugin.serverStatus).toBe('enabled');
      expect(disJson.plugin.workspaceEnabled).toBe(false);
      expect(disJson.plugin.status).toBe('disabled');

      // 2. Org A bootstrap hides /oa nav, OA slots, and OA AI tools; invoking OA action is blocked
      const bootA = (await (
        await bundle.app.request('/api/bootstrap', { headers: aliceHeaders })
      ).json()) as {
        deploymentMode: string;
        publicSignupEnabled: boolean;
        guestQuickTryEnabled: boolean;
        demoBanner: string | null;
        navItems: Array<{ pluginId: string }>;
        tools: Array<{ pluginId: string }>;
        plugins: Array<{ manifest: { id: string }; status: string; workspaceEnabled?: boolean }>;
      };
      expect(bootA.deploymentMode).toBe('cloud-multi-tenant');
      expect(bootA.publicSignupEnabled).toBe(true);
      expect(bootA.guestQuickTryEnabled).toBe(false);
      expect(bootA.demoBanner).toBeNull();
      expect(bootA.navItems.some((n) => n.pluginId === 'official.oa-approval')).toBe(false);
      expect(bootA.tools.some((t) => t.pluginId === 'official.oa-approval')).toBe(false);

      const blockedAction = await bundle.app.request(
        '/api/plugins/official.oa-approval/actions/list_approvals',
        { method: 'POST', headers: aliceHeaders, body: '{}' }
      );
      expect(blockedAction.status).toBe(403);

      // 3. Org B (Bob) is COMPLETELY unaffected — OA remains enabled in bootstrap, tools, and actions!
      const bootB = (await (
        await bundle.app.request('/api/bootstrap', { headers: bobHeaders })
      ).json()) as {
        navItems: Array<{ pluginId: string }>;
        tools: Array<{ pluginId: string }>;
      };
      expect(bootB.navItems.some((n) => n.pluginId === 'official.oa-approval')).toBe(true);
      expect(bootB.tools.some((t) => t.pluginId === 'official.oa-approval')).toBe(true);

      const okActionB = await bundle.app.request(
        '/api/plugins/official.oa-approval/actions/list_approvals',
        { method: 'POST', headers: bobHeaders, body: '{}' }
      );
      expect(okActionB.status).toBe(200);

      // 4. Essential core identity plugin cannot be disabled
      const coreDis = await bundle.app.request('/api/workspaces/plugins/official.auth-org/disable', {
        method: 'POST',
        headers: aliceHeaders,
        body: '{}',
      });
      expect(coreDis.status).toBe(400);

      // 5. Alice cannot directly modify Bob's workspace plugin state via kernel
      const alicePrincipal = (await bundle.kernel.resolvePrincipal(aliceToken))!;
      await expect(
        bundle.kernel.setWorkspacePluginState(bobWs, 'official.docs', { enabled: false }, alicePrincipal)
      ).rejects.toThrow(/禁止跨组织/);

      // 6. Regular non-admin member in Org A cannot toggle workspace plugins
      await bundle.kernel.invokeAction(
        'official.auth-org',
        'create_user',
        { username: 'alice_staff', displayName: 'Staff', password: 'StaffPassword123', roles: ['member'] },
        alicePrincipal
      );
      const staffLogin = await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'alice_staff', password: 'StaffPassword123' }),
      });
      const staffToken = ((await staffLogin.json()) as { session: { token: string } }).session.token;
      expect(staffToken).toBeTruthy();
      const staffToggle = await bundle.app.request('/api/workspaces/plugins/official.docs/disable', {
        method: 'POST',
        headers: { Authorization: `Bearer ${staffToken}`, 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(staffToggle.status).toBe(403);

      // 7. Re-enabling OA in Org A restores access cleanly
      const enRes = await bundle.app.request('/api/workspaces/plugins/official.oa-approval/enable', {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({ config: { autoNotifyChannel: true } }),
      });
      expect(enRes.status).toBe(200);
      expect(bundle.kernel.getWorkspacePluginConfig(aliceWs, 'official.oa-approval')).toEqual({
        autoNotifyChannel: true,
      });
      const okAfterEnable = await bundle.app.request(
        '/api/plugins/official.oa-approval/actions/list_approvals',
        { method: 'POST', headers: aliceHeaders, body: '{}' }
      );
      expect(okAfterEnable.status).toBe(200);
    } finally {
      ctx.restoreEnv();
    }
  });

  it('Isolates workspace-scoped BYOK AI models & encrypted Vault keys across organizations', async () => {
    const ctx = await bootCloudServer();
    try {
      const { bundle, aliceToken, aliceWs, bobToken, bobWs } = ctx;
      const aliceHeaders = { Authorization: `Bearer ${aliceToken}`, 'Content-Type': 'application/json' };
      const bobHeaders = { Authorization: `Bearer ${bobToken}`, 'Content-Type': 'application/json' };

      // 1. Alice & Bob both add a workspace BYOK model named "deepseek-chat" -> namespaced with zero collision!
      const saveA = await bundle.app.request('/api/harness/models', {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          id: 'deepseek-chat',
          name: 'Org A DeepSeek',
          provider: 'deepseek',
          model: 'deepseek-chat',
          apiKey: 'sk-alice-private-key-111',
          isDefault: true,
        }),
      });
      expect(saveA.status).toBe(200);
      const modelA = ((await saveA.json()) as { model: { id: string; workspaceId: string; scope: string; apiKeySecretRef: string } }).model;
      expect(modelA.workspaceId).toBe(aliceWs);
      expect(modelA.scope).toBe('workspace');
      expect(modelA.id).toBe(`${aliceWs}:deepseek-chat`);
      expect(modelA.apiKeySecretRef).toBe(`ws:${aliceWs}:model:${aliceWs}:deepseek-chat`);

      const saveB = await bundle.app.request('/api/harness/models', {
        method: 'POST',
        headers: bobHeaders,
        body: JSON.stringify({
          id: 'deepseek-chat',
          name: 'Org B DeepSeek',
          provider: 'deepseek',
          model: 'deepseek-chat',
          apiKey: 'sk-bob-private-key-222',
          isDefault: true,
        }),
      });
      expect(saveB.status).toBe(200);
      const modelB = ((await saveB.json()) as { model: { id: string; workspaceId: string } }).model;
      expect(modelB.workspaceId).toBe(bobWs);
      expect(modelB.id).toBe(`${bobWs}:deepseek-chat`);

      // 2. Model listings are strictly isolated per workspace
      const listA = ((await (await bundle.app.request('/api/harness/models', { headers: aliceHeaders })).json()) as {
        models: Array<{ id: string }>;
      }).models;
      expect(listA.some((m) => m.id === modelA.id)).toBe(true);
      expect(listA.some((m) => m.id === modelB.id)).toBe(false);

      const listB = ((await (await bundle.app.request('/api/harness/models', { headers: bobHeaders })).json()) as {
        models: Array<{ id: string }>;
      }).models;
      expect(listB.some((m) => m.id === modelB.id)).toBe(true);
      expect(listB.some((m) => m.id === modelA.id)).toBe(false);

      // 3. Cross-workspace test, delete, and key-borrow discovery are strictly denied (403)
      const crossTest = await bundle.app.request(
        `/api/harness/models/${encodeURIComponent(modelB.id)}/test`,
        { method: 'POST', headers: aliceHeaders }
      );
      expect(crossTest.status).toBe(403);

      const crossDel = await bundle.app.request(
        `/api/harness/models/${encodeURIComponent(modelB.id)}`,
        { method: 'DELETE', headers: aliceHeaders }
      );
      expect(crossDel.status).toBe(403);

      const crossDiscover = await bundle.app.request('/api/harness/models/discover', {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({ provider: 'deepseek', existingModelId: modelB.id }),
      });
      expect(crossDiscover.status).toBe(403);

      // 4. Alice can delete her own workspace model (and its Vault secret is scrubbed)
      const delOwn = await bundle.app.request(
        `/api/harness/models/${encodeURIComponent(modelA.id)}`,
        { method: 'DELETE', headers: aliceHeaders }
      );
      expect(delOwn.status).toBe(200);
      expect(await bundle.kernel.vault.getSecret('core:models', modelA.apiKeySecretRef)).toBeNull();
    } finally {
      ctx.restoreEnv();
    }
  });

  it('Enforces per-workspace storage quota (HTTP 413) independently per organization', async () => {
    const ctx = await bootCloudServer({ maxWorkspaceStorageBytes: 1024 });
    try {
      const { bundle, aliceToken, bobToken } = ctx;
      const aliceHeaders = { Authorization: `Bearer ${aliceToken}`, 'Content-Type': 'application/json' };
      const bobHeaders = { Authorization: `Bearer ${bobToken}`, 'Content-Type': 'application/json' };

      // 1. Org A uploads 700 bytes -> succeeds (201)
      const up1 = await bundle.app.request('/api/storage/upload', {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          filename: 'a1.bin',
          mimeType: 'application/octet-stream',
          dataBase64: Buffer.alloc(700, 1).toString('base64'),
        }),
      });
      expect(up1.status).toBe(201);

      const qA = (await (await bundle.app.request('/api/storage/quota', { headers: aliceHeaders })).json()) as {
        quota: { usedBytes: number; limitBytes: number; remainingBytes: number; fileCount: number };
      };
      expect(qA.quota.usedBytes).toBe(700);
      expect(qA.quota.limitBytes).toBe(1024);
      expect(qA.quota.remainingBytes).toBe(324);
      expect(qA.quota.fileCount).toBe(1);

      // 2. Org A uploads another 500 bytes (700 + 500 > 1024) -> rejected with 413 QuotaExceededError!
      const up2 = await bundle.app.request('/api/storage/upload', {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          filename: 'a2.bin',
          mimeType: 'application/octet-stream',
          dataBase64: Buffer.alloc(500, 2).toString('base64'),
        }),
      });
      expect(up2.status).toBe(413);

      // 3. Org B still has its own fresh 1024-byte quota -> 800-byte upload succeeds!
      const upB = await bundle.app.request('/api/storage/upload', {
        method: 'POST',
        headers: bobHeaders,
        body: JSON.stringify({
          filename: 'b1.bin',
          mimeType: 'application/octet-stream',
          dataBase64: Buffer.alloc(800, 3).toString('base64'),
        }),
      });
      expect(upB.status).toBe(201);
    } finally {
      ctx.restoreEnv();
    }
  });
});
