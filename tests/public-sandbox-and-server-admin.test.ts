import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '../packages/server/src/app.js';

describe('Multi-User Public Sandbox, 1-Click Guest Try, Public Lobby & Server-Admin Separation', () => {
  const bundles: ServerBundle[] = [];
  const savedEnv: Record<string, string | undefined> = {};

  const setEnv = (vars: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(vars)) {
      if (!(k in savedEnv)) savedEnv[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };

  afterEach(async () => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    for (const key of Object.keys(savedEnv)) delete savedEnv[key];
    while (bundles.length > 0) {
      const b = bundles.pop()!;
      await b.kernel.close();
    }
  });

  const bootMultiUserServer = async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: [
        'official.auth-org',
        'official.im',
        'official.docs',
        'official.rtc-p2p',
        'official.rtc-tytalk',
      ],
    });
    bundles.push(bundle);

    const setupRes = await bundle.app.request('/api/auth/setup-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'admin',
        displayName: 'Platform Super Admin',
        password: 'super-secret-password',
      }),
    });
    expect(setupRes.status).toBe(200);
    const setupBody = (await setupRes.json()) as {
      session: { token: string; principal: { id: string; isServerAdmin?: boolean } };
    };
    expect(setupBody.session.principal.isServerAdmin).toBe(true);
    return { bundle, adminToken: setupBody.session.token, adminId: setupBody.session.principal.id };
  };

  it('keeps public signup, guest quick-try & lobby strictly disabled by default for private self-hosting', async () => {
    setEnv({
      NEBULALOOM_PUBLIC_SIGNUP: undefined,
      NEBULALOOM_GUEST_QUICK_TRY: undefined,
      NEBULALOOM_PUBLIC_LOBBY: undefined,
    });
    const { bundle, adminToken } = await bootMultiUserServer();

    const bootRes = await bundle.app.request('/api/bootstrap');
    const boot = (await bootRes.json()) as {
      publicSignupEnabled: boolean;
      guestQuickTryEnabled: boolean;
      publicLobby: unknown;
      demoBanner: unknown;
    };
    expect(boot.publicSignupEnabled).toBe(false);
    expect(boot.guestQuickTryEnabled).toBe(false);
    expect(boot.publicLobby).toBeNull();
    expect(boot.demoBanner).toBeNull();

    const regRes = await bundle.app.request('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'stranger', password: 'password123' }),
    });
    expect(regRes.status).toBe(403);

    const guestRes = await bundle.app.request('/api/auth/guest', { method: 'POST' });
    expect(guestRes.status).toBe(403);

    const lobbyRes = await bundle.app.request('/api/workspaces/join-lobby', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(lobbyRes.status).toBe(403);
  });

  it('provisions isolated personal sandboxes for public signup & guest try, enforces server-admin separation, supports public lobby & CF-Connecting-IP rate limiting', async () => {
    setEnv({
      NEBULALOOM_PUBLIC_SIGNUP: 'true',
      NEBULALOOM_GUEST_QUICK_TRY: 'true',
      NEBULALOOM_PUBLIC_LOBBY: 'true',
      NEBULALOOM_SIGNUP_RATE_LIMIT: '3',
    });
    const { bundle, adminToken } = await bootMultiUserServer();

    // 1. Public bootstrap advertises demo signup & guest quick-try
    const pubBootRes = await bundle.app.request('/api/bootstrap');
    const pubBoot = (await pubBootRes.json()) as {
      publicSignupEnabled: boolean;
      guestQuickTryEnabled: boolean;
      publicLobby: { id: string; name: string; joined: boolean } | null;
      demoBanner: string | null;
    };
    expect(pubBoot.publicSignupEnabled).toBe(true);
    expect(pubBoot.guestQuickTryEnabled).toBe(true);
    expect(pubBoot.publicLobby?.id).toBe('ws_public_lobby');
    expect(pubBoot.demoBanner).toBeTruthy();

    // 2. Visitor Alice registers publicly -> gets isolated personal sandbox as Workspace Admin (NOT Server Admin)
    const aliceRegRes = await bundle.app.request('/api/auth/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '203.0.113.10',
      },
      body: JSON.stringify({
        username: 'alice_demo',
        displayName: 'Alice Demo',
        password: 'alice-password',
      }),
    });
    expect(aliceRegRes.status).toBe(201);
    const aliceBody = (await aliceRegRes.json()) as {
      session: {
        token: string;
        principal: {
          id: string;
          workspaceId: string;
          roles: string[];
          permissions: string[];
          isServerAdmin: boolean;
          isGuest: boolean;
        };
      };
      workspace: { id: string; name: string; inviteCode?: string };
    };
    const aliceToken = aliceBody.session.token;
    expect(aliceBody.session.principal.isServerAdmin).toBe(false);
    expect(aliceBody.session.principal.isGuest).toBe(false);
    expect(aliceBody.session.principal.roles).toContain('admin');
    expect(aliceBody.session.principal.permissions).not.toContain('*');
    expect(aliceBody.session.principal.permissions).not.toContain('core.plugins.manage');
    expect(aliceBody.session.principal.permissions).toContain('org.users.manage');
    expect(aliceBody.session.principal.permissions).toContain('im.message.send');
    expect(aliceBody.workspace.id).not.toBe('ws_default');
    expect(aliceBody.workspace.inviteCode).toMatch(/^NL-/);

    // 3. Visitor Bob uses 1-click Guest Quick-Try -> gets separate isolated sandbox
    const bobGuestRes = await bundle.app.request('/api/auth/guest', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '203.0.113.11' },
    });
    expect(bobGuestRes.status).toBe(201);
    const bobBody = (await bobGuestRes.json()) as {
      session: {
        token: string;
        principal: { id: string; username: string; workspaceId: string; isServerAdmin: boolean; isGuest: boolean };
      };
      workspace: { id: string };
      credentials: { username: string; password: string };
    };
    const bobToken = bobBody.session.token;
    expect(bobBody.session.principal.isServerAdmin).toBe(false);
    expect(bobBody.session.principal.isGuest).toBe(true);
    expect(bobBody.credentials.username).toMatch(/^guest_/);
    expect(bobBody.workspace.id).not.toBe(aliceBody.workspace.id);
    expect(bobBody.workspace.id).not.toBe('ws_default');

    // 4. Server-Admin vs Workspace-Admin 95/5 privilege boundary:
    // (a) Global red-line actions MUST remain strictly blocked (403) for Workspace Admins
    const disablePluginRes = await bundle.app.request('/api/plugins/official.docs/disable', {
      method: 'POST',
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(disablePluginRes.status).toBe(403);

    const policyRes = await bundle.app.request('/api/workspaces/policy', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({ allowMemberCreateWorkspace: true }),
    });
    expect(policyRes.status).toBeGreaterThanOrEqual(400);

    const identityRes = await bundle.app.request('/api/instance/identity', {
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(identityRes.status).toBe(403);

    const modelMutateRes = await bundle.app.request('/api/harness/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({
        id: 'evil-model',
        name: 'Evil',
        provider: 'openai-compatible',
        model: 'gpt-x',
        apiKey: 'sk-123',
      }),
    });
    expect(modelMutateRes.status).toBe(403);

    // (b) Scoped sandbox audit logs: Alice sees ONLY her own / personal sandbox entries (zero admin/bob leaks)
    const auditRes = await bundle.app.request('/api/security/audit', {
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(auditRes.status).toBe(200);
    const aliceAuditBody = (await auditRes.json()) as {
      scope: string;
      entries: Array<{ actorId: string; workspaceId: string }>;
      chainVerification: { valid: boolean };
    };
    expect(aliceAuditBody.scope).toBe('sandbox');
    expect(aliceAuditBody.chainVerification.valid).toBe(true);
    for (const entry of aliceAuditBody.entries) {
      const ownedByAlice =
        entry.actorId === aliceBody.session.principal.id ||
        entry.workspaceId === aliceBody.workspace.id;
      expect(ownedByAlice).toBe(true);
    }

    // (c) Live SSRF egress firewall tester is open to authenticated sandbox users (zero network side effects)
    const egressTestRes = await bundle.app.request('/api/security/egress-test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data' }),
    });
    expect(egressTestRes.status).toBe(200);
    const egressTestBody = (await egressTestRes.json()) as { allowed: boolean };
    expect(egressTestBody.allowed).toBe(false);

    // (d) TyTalk config: Admin saves App ID; Alice gets masked read-only preview and CANNOT overwrite
    const adminSaveTytalk = await bundle.app.request(
      '/api/plugins/official.rtc-tytalk/actions/save_config',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          baseUrl: 'https://app.tytalk.cn',
          appId: 'app_1234567890abcd',
          appSecret: 'super-secret-tytalk-key',
        }),
      }
    );
    expect(adminSaveTytalk.status).toBe(200);

    const aliceReadTytalk = await bundle.app.request(
      '/api/plugins/official.rtc-tytalk/actions/get_config',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
        body: JSON.stringify({}),
      }
    );
    expect(aliceReadTytalk.status).toBe(200);
    const aliceTytalkCfg = (await aliceReadTytalk.json()) as {
      result: { appId: string; readOnlyPreview?: boolean; hasAppSecret: boolean };
    };
    expect(aliceTytalkCfg.result.readOnlyPreview).toBe(true);
    expect(aliceTytalkCfg.result.appId).toBe('app_****abcd');
    expect(aliceTytalkCfg.result.hasAppSecret).toBe(true);

    const aliceSaveTytalkFail = await bundle.app.request(
      '/api/plugins/official.rtc-tytalk/actions/save_config',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
        body: JSON.stringify({ baseUrl: 'https://evil.example', appId: 'hijack' }),
      }
    );
    expect(aliceSaveTytalkFail.status).toBe(403);

    const aliceSaveP2pFail = await bundle.app.request(
      '/api/plugins/official.rtc-p2p/actions/save_config',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
        body: JSON.stringify({ stunUrls: ['stun:evil.example:3478'] }),
      }
    );
    expect(aliceSaveP2pFail.status).toBe(403);

    // (e) AI Plugin Studio: Alice can author & validate her OWN draft; Bob CANNOT see/validate it;
    //     Alice CANNOT hot-install globally (/publish) or push to Hub (/publish-hub)!
    const aliceGenRes = await bundle.app.request('/api/studio/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ prompt: '做一个简单的团队投票插件' }),
    });
    expect(aliceGenRes.status).toBe(200);
    const aliceDraft = ((await aliceGenRes.json()) as { draft: { draftId: string; sandboxCompileOk: boolean } }).draft;
    expect(aliceDraft.draftId).toBeTruthy();

    const aliceListDrafts = await bundle.app.request('/api/studio/drafts', {
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(aliceListDrafts.status).toBe(200);
    const aliceDraftsBody = (await aliceListDrafts.json()) as { drafts: Array<{ draftId: string }> };
    expect(aliceDraftsBody.drafts.some((d) => d.draftId === aliceDraft.draftId)).toBe(true);

    const bobListDrafts = await bundle.app.request('/api/studio/drafts', {
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    expect(bobListDrafts.status).toBe(200);
    const bobDraftsBody = (await bobListDrafts.json()) as { drafts: Array<{ draftId: string }> };
    expect(bobDraftsBody.drafts.some((d) => d.draftId === aliceDraft.draftId)).toBe(false);

    const bobValidateAliceFail = await bundle.app.request(
      `/api/studio/drafts/${aliceDraft.draftId}/validate`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobToken}` },
        body: JSON.stringify({}),
      }
    );
    expect(bobValidateAliceFail.status).toBe(403);

    const alicePublishGlobalFail = await bundle.app.request(
      `/api/studio/drafts/${aliceDraft.draftId}/publish`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${aliceToken}` },
      }
    );
    expect(alicePublishGlobalFail.status).toBe(403);

    const alicePublishHubFail = await bundle.app.request(
      `/api/studio/drafts/${aliceDraft.draftId}/publish-hub`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
        body: JSON.stringify({}),
      }
    );
    expect(alicePublishHubFail.status).toBe(403);

    // Meanwhile Server Super Admin CAN read global audit logs & update global policy
    const adminAuditRes = await bundle.app.request('/api/security/audit', {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(adminAuditRes.status).toBe(200);
    const adminAuditBody = (await adminAuditRes.json()) as { scope: string };
    expect(adminAuditBody.scope).toBe('global');

    // 5. Cross-sandbox strict isolation:
    // Alice creates a message in her sandbox; Bob cannot read it or add Alice by username guess
    const aliceChRes = await bundle.app.request('/api/plugins/official.im/actions/list_channels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({}),
    });
    const aliceChData = (await aliceChRes.json()) as { result: { channels: Array<{ id: string }> } };
    const aliceChannelId = aliceChData.result.channels[0]!.id;

    const bobCrossRead = await bundle.app.request('/api/plugins/official.im/actions/list_messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({ channelId: aliceChannelId }),
    });
    expect(bobCrossRead.status).toBeGreaterThanOrEqual(400);

    const bobGuessAdd = await bundle.app.request(
      '/api/plugins/official.auth-org/actions/add_existing_member',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobToken}` },
        body: JSON.stringify({ username: 'alice_demo' }),
      }
    );
    expect(bobGuessAdd.status).toBeGreaterThanOrEqual(400);

    // 6. Invite-code collaboration & cross-workspace password protection:
    // Bob joins Alice's sandbox via invite code; Alice CANNOT reset Bob's password (since Bob owns another workspace)
    const bobJoinAlice = await bundle.app.request('/api/workspaces/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({ inviteCode: aliceBody.workspace.inviteCode }),
    });
    expect(bobJoinAlice.status).toBe(200);

    const aliceResetBob = await bundle.app.request(
      '/api/plugins/official.auth-org/actions/admin_reset_password',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
        body: JSON.stringify({ userId: bobBody.session.principal.id, newPassword: 'hijacked-password' }),
      }
    );
    expect(aliceResetBob.status).toBeGreaterThanOrEqual(400);

    // 7. Both Alice and Bob 1-click join the shared Public Lobby as regular members (NOT admin)
    const aliceLobby = await bundle.app.request('/api/workspaces/join-lobby', {
      method: 'POST',
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(aliceLobby.status).toBe(200);
    const aliceLobbyBody = (await aliceLobby.json()) as {
      workspace: { id: string };
      principal: { workspaceId: string; roles: string[] };
    };
    expect(aliceLobbyBody.workspace.id).toBe('ws_public_lobby');
    expect(aliceLobbyBody.principal.roles).toEqual(['member']);

    const bobLobby = await bundle.app.request('/api/workspaces/join-lobby', {
      method: 'POST',
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    expect(bobLobby.status).toBe(200);

    // Both can chat together in ws_public_lobby!
    const lobbyChRes = await bundle.app.request('/api/plugins/official.im/actions/list_channels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({}),
    });
    const lobbyChId = (
      (await lobbyChRes.json()) as { result: { channels: Array<{ id: string }> } }
    ).result.channels[0]!.id;

    const sendLobbyRes = await bundle.app.request('/api/plugins/official.im/actions/send_message', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ channelId: lobbyChId, text: 'Hello from public lobby!' }),
    });
    expect(sendLobbyRes.status).toBe(200);

    const bobReadLobby = await bundle.app.request('/api/plugins/official.im/actions/list_messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({ channelId: lobbyChId }),
    });
    expect(bobReadLobby.status).toBe(200);
    const lobbyMsgs = (
      (await bobReadLobby.json()) as { result: { messages: Array<{ text: string }> } }
    ).result.messages;
    expect(lobbyMsgs.some((m) => m.text === 'Hello from public lobby!')).toBe(true);

    // 8. Rate limit enforcement keyed by CF-Connecting-IP (limit = 3 per 10 min)
    for (let i = 0; i < 3; i++) {
      const r = await bundle.app.request('/api/auth/guest', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '198.51.100.42' },
      });
      expect(r.status).toBe(201);
    }
    const blocked = await bundle.app.request('/api/auth/guest', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.42' },
    });
    expect(blocked.status).toBe(429);

    // Different visitor IP is NOT blocked
    const otherIp = await bundle.app.request('/api/auth/guest', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.99' },
    });
    expect(otherIp.status).toBe(201);
  });
});
