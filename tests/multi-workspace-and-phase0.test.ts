import { describe, expect, it } from 'vitest';
import { GLOBAL_WORKSPACE_ID } from '@nebulaloom/protocol';
import {
  generateSigningKeyPair,
  NonceReplayGuard,
  signHttpRequest,
  verifyHttpRequestSignature,
} from '@nebulaloom/security';
import { createNebulaLoomServer } from '@nebulaloom/server';

describe('Phase 0 & Phase 1: Ed25519 HTTP Signing, Instance Identity & Multi-Workspace Isolation', () => {
  it('Verifies Ed25519 HTTP request signatures and blocks tampering, expired skew, and nonce replay', () => {
    const pair = generateSigningKeyPair();
    const guard = new NonceReplayGuard(60_000, 100);
    const body = JSON.stringify({ event: 'contact.request', from: '@alice@a.test' });
    const now = 1_750_000_000_000;

    const headers = signHttpRequest({
      method: 'POST',
      path: '/api/federation/v1/inbox',
      body,
      origin: 'a.test',
      privateKeyPem: pair.privateKeyPem,
      timestampMs: now,
      nonce: 'nonce_1234567890',
    });

    // 1. Valid request passes
    const ok = verifyHttpRequestSignature({
      method: 'POST',
      path: '/api/federation/v1/inbox',
      body,
      headers,
      trustedPublicKeyPem: pair.publicKeyPem,
      nowMs: now + 5_000,
      nonceGuard: guard,
    });
    expect(ok.valid).toBe(true);
    expect(ok.origin).toBe('a.test');

    // 2. Replayed nonce is rejected immediately
    const replay = verifyHttpRequestSignature({
      method: 'POST',
      path: '/api/federation/v1/inbox',
      body,
      headers,
      trustedPublicKeyPem: pair.publicKeyPem,
      nowMs: now + 6_000,
      nonceGuard: guard,
    });
    expect(replay.valid).toBe(false);
    expect(replay.reason).toContain('Replayed');

    // 3. Body tampering fails cryptographic verification
    const tampered = verifyHttpRequestSignature({
      method: 'POST',
      path: '/api/federation/v1/inbox',
      body: JSON.stringify({ event: 'contact.request', from: '@mallory@a.test' }),
      headers,
      trustedPublicKeyPem: pair.publicKeyPem,
      nowMs: now + 5_000,
    });
    expect(tampered.valid).toBe(false);

    // 4. Timestamp outside +-5 min skew window fails
    const stale = verifyHttpRequestSignature({
      method: 'POST',
      path: '/api/federation/v1/inbox',
      body,
      headers,
      trustedPublicKeyPem: pair.publicKeyPem,
      nowMs: now + 10 * 60_000,
    });
    expect(stale.valid).toBe(false);
    expect(stale.reason).toContain('Timestamp');
  });

  it('Enforces instance identity default-off .well-known, configurable workspace creation policy, strict multi-workspace data isolation, invite join/rotation & global realtime delivery', async () => {
    const server = await createNebulaLoomServer({
      autoEnablePlugins: [
        'official.auth-org',
        'official.im',
        'official.docs',
        'official.oa-approval',
        'official.tasks',
      ],
    });
    const { app, kernel } = server;

    const req = async (
      path: string,
      opts: { method?: string; token?: string; workspaceId?: string; body?: unknown } = {}
    ) => {
      const headers: Record<string, string> = {};
      if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;
      if (opts.workspaceId) headers['X-NebulaLoom-Workspace'] = opts.workspaceId;
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await app.request(path, {
        method: opts.method ?? 'GET',
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return { status: res.status, json };
    };

    try {
      // 1. Default intranet safety: federation .well-known MUST return 404 by default
      const wkBefore = await req('/.well-known/nebulaloom-federation.json');
      expect(wkBefore.status).toBe(404);

      // 2. Setup super admin in ws_default
      const setup = await req('/api/auth/setup-admin', {
        method: 'POST',
        body: { username: 'admin', displayName: '超级管理员', password: 'password123' },
      });
      expect(setup.status).toBe(200);
      const adminToken = (setup.json.session as { token: string }).token;

      // Verify instance Ed25519 identity persists & toggles .well-known cleanly
      const idRes = await req('/api/instance/identity', { token: adminToken });
      expect(idRes.status).toBe(200);
      const identity = idRes.json.identity as { publicKeyPem: string; federationEnabled: boolean };
      expect(identity.publicKeyPem).toContain('BEGIN PUBLIC KEY');
      expect(identity.federationEnabled).toBe(false);

      await req('/api/instance/identity', {
        method: 'PUT',
        token: adminToken,
        body: { publicDomain: 'acme.nebulaloom.test', federationEnabled: true },
      });
      const wkEnabled = await req('/.well-known/nebulaloom-federation.json');
      expect(wkEnabled.status).toBe(200);
      expect(wkEnabled.json.protocol).toBe('nebulaloom-fed/v1');
      expect(wkEnabled.json.domain).toBe('acme.nebulaloom.test');

      await req('/api/instance/identity', {
        method: 'PUT',
        token: adminToken,
        body: { federationEnabled: false },
      });
      expect((await req('/.well-known/nebulaloom-federation.json')).status).toBe(404);

      // 3. Create two regular members (alice & bob) in ws_default
      const createAlice = await req('/api/plugins/official.auth-org/actions/create_user', {
        method: 'POST',
        token: adminToken,
        body: { username: 'alice', displayName: '爱丽丝', password: 'password123', roles: ['member'] },
      });
      expect(createAlice.status).toBe(200);
      const aliceId = (createAlice.json.result as { user: { id: string } }).user.id;

      const createBob = await req('/api/plugins/official.auth-org/actions/create_user', {
        method: 'POST',
        token: adminToken,
        body: { username: 'bob', displayName: '鲍勃', password: 'password123', roles: ['member'] },
      });
      expect(createBob.status).toBe(200);
      const bobId = (createBob.json.result as { user: { id: string } }).user.id;

      // Seed a secret message & OA approval in ws_default
      await req('/api/plugins/official.im/actions/send_message', {
        method: 'POST',
        token: adminToken,
        body: { channelId: 'chn_general', text: 'ws_default 绝密消息 999' },
      });
      await req('/api/plugins/official.oa-approval/actions/create_approval', {
        method: 'POST',
        token: adminToken,
        body: { title: '默认团队采购审批', amount: 8888, reason: '默认团队专用' },
      });

      // Login as alice & bob
      const aliceLogin = await req('/api/auth/login', {
        method: 'POST',
        body: { username: 'alice', password: 'password123' },
      });
      const aliceToken = (aliceLogin.json.session as { token: string }).token;

      const bobLogin = await req('/api/auth/login', {
        method: 'POST',
        body: { username: 'bob', password: 'password123' },
      });
      const bobToken = (bobLogin.json.session as { token: string }).token;

      // 4. Default policy: regular member alice CANNOT create a workspace yet
      const deniedCreate = await req('/api/workspaces', {
        method: 'POST',
        token: aliceToken,
        body: { name: 'Team Beta' },
      });
      expect(deniedCreate.status).toBe(400);

      // Admin enables allowMemberCreateWorkspace = true
      const policyRes = await req('/api/workspaces/policy', {
        method: 'PUT',
        token: adminToken,
        body: { allowMemberCreateWorkspace: true },
      });
      expect(policyRes.status).toBe(200);
      expect((policyRes.json.policy as { allowMemberCreateWorkspace: boolean }).allowMemberCreateWorkspace).toBe(true);

      // 5. Now alice creates Team Beta & automatically becomes its admin!
      const betaCreate = await req('/api/workspaces', {
        method: 'POST',
        token: aliceToken,
        body: { name: '创新实验室 Beta', description: '独立业务孵化团队' },
      });
      expect(betaCreate.status).toBe(201);
      const betaWs = betaCreate.json.workspace as { id: string; name: string; inviteCode: string };
      const betaPrincipal = betaCreate.json.principal as { workspaceId: string; roles: string[] };
      expect(betaWs.id).not.toBe('ws_default');
      expect(betaWs.inviteCode).toMatch(/^(NL|OL)-/);
      expect(betaPrincipal.workspaceId).toBe(betaWs.id);
      expect(betaPrincipal.roles).toContain('admin');

      // Inbox is a read-only projection: no message bodies, impersonation, or session changes.
      const inboxPath = '/api/inbox/unread';
      expect((await req(inboxPath)).status).toBe(401);
      const inbox = await req(inboxPath, {token: aliceToken});
      expect(inbox.status).toBe(200);
      expect(inbox.json.items).toEqual(expect.arrayContaining([expect.objectContaining({
        workspaceId: 'ws_default', channelId: 'chn_general', unreadCount: expect.any(Number),
      })]));
      expect(JSON.stringify(inbox.json)).not.toContain('绝密消息');
      expect(JSON.stringify(inbox.json)).not.toContain(betaWs.inviteCode);
      expect((await req('/api/workspaces',{token:aliceToken})).json.activeWorkspaceId).toBe(betaWs.id);
      await req('/api/plugins/official.im/actions/send_message',{method:'POST',token:aliceToken,
        body:{channelId:`chn_general_${betaWs.id}`,text:'Beta only'}});
      const bobInbox = await req(inboxPath+'?workspaceId='+betaWs.id,{token:bobToken});
      expect(bobInbox.status).toBe(200);
      expect(JSON.stringify(bobInbox.json)).not.toContain(betaWs.id);

      const waiting = req(inboxPath+'?waitMs=3000',{token:aliceToken});
      await new Promise(resolve=>setTimeout(resolve,80));
      const posted = await req('/api/plugins/official.im/actions/send_message',{method:'POST',token:bobToken,body:{channelId:'chn_general',text:'remote update only'}});
      expect(posted.status).toBe(200);
      const next=await waiting;
      expect(next.json.watch).toBe(true);
      expect(JSON.stringify(next.json)).not.toContain('remote update only');
      const count=(data:typeof next)=> (data.json.items as {channelId:string;unreadCount:number}[]).find(i=>i.channelId==='chn_general')!.unreadCount;
      expect(count(next)).toBe(count(inbox)+1);
      expect((await req(inboxPath+'?waitMs=invalid',{token:bobToken})).status).toBe(400);

      // 6. Strict Multi-Workspace Isolation Verification inside Team Beta
      // 6a. IM: Team Beta has its OWN general channel; ws_default's chn_general is NOT visible AND 403-blocked!
      const betaChannels = await req('/api/plugins/official.im/actions/list_channels', {
        method: 'POST',
        token: aliceToken,
        body: {},
      });
      expect(betaChannels.status).toBe(200);
      const chList = (betaChannels.json.result as { channels: Array<{ id: string }> }).channels;
      expect(chList.map((c) => c.id)).toContain(`chn_general_${betaWs.id}`);
      expect(chList.map((c) => c.id)).not.toContain('chn_general');

      // Even as admin of Team Beta, trying to read ws_default's chn_general MUST return 403!
      const crossRead = await req('/api/plugins/official.im/actions/list_messages', {
        method: 'POST',
        token: aliceToken,
        body: { channelId: 'chn_general' },
      });
      expect(crossRead.status).toBe(403);

      // 6b. Docs: Team Beta lazily initializes its own space & does NOT see ws_default's spaces
      const betaSpaces = await req('/api/plugins/official.docs/actions/list_spaces', {
        method: 'POST',
        token: aliceToken,
        body: {},
      });
      expect(betaSpaces.status).toBe(200);
      const spcIds = (betaSpaces.json.result as { spaces: Array<{ id: string }> }).spaces.map((s) => s.id);
      expect(spcIds).toContain(`spc_default_${betaWs.id}`);
      expect(spcIds).not.toContain('spc_eng');

      // 6c. OA & Directory: Team Beta sees 0 ws_default approvals and ONLY alice in its directory
      const betaOa = await req('/api/plugins/official.oa-approval/actions/list_approvals', {
        method: 'POST',
        token: aliceToken,
        body: {},
      });
      expect((betaOa.json.result as { approvals: unknown[] }).approvals).toHaveLength(0);

      const betaOrg = await req('/api/plugins/official.auth-org/actions/list_org_state', {
        method: 'POST',
        token: aliceToken,
        body: {},
      });
      const betaUsers = (betaOrg.json.result as { users: Array<{ username: string }> }).users;
      expect(betaUsers.map((u) => u.username)).toEqual(['alice']);

      // 7. Switching alice back to ws_default restores member role & ws_default data cleanly
      const swBack = await req('/api/workspaces/ws_default/switch', {
        method: 'POST',
        token: aliceToken,
      });
      expect(swBack.status).toBe(200);
      expect((swBack.json.principal as { workspaceId: string; roles: string[] }).workspaceId).toBe('ws_default');
      expect((swBack.json.principal as { roles: string[] }).roles).toEqual(['member']);

      // Multi-tab header override (X-NebulaLoom-Workspace) cleanly resolves Team Beta while session stays in ws_default
      const multiTabBoot = await req('/api/bootstrap', {
        token: aliceToken,
        workspaceId: betaWs.id,
      });
      expect(multiTabBoot.status).toBe(200);
      expect((multiTabBoot.json.principal as { workspaceId: string; roles: string[] }).workspaceId).toBe(betaWs.id);
      expect((multiTabBoot.json.principal as { roles: string[] }).roles).toContain('admin');

      // 8. Bob joins Team Beta via invite code, and rotating invite code invalidates the old code
      const bobJoin = await req('/api/workspaces/join', {
        method: 'POST',
        token: bobToken,
        body: { inviteCode: betaWs.inviteCode },
      });
      expect(bobJoin.status).toBe(200);
      expect((bobJoin.json.principal as { workspaceId: string; roles: string[] }).workspaceId).toBe(betaWs.id);
      expect((bobJoin.json.principal as { roles: string[] }).roles).toEqual(['member']);

      // Rotate invite code as Team Beta admin (alice via X-NebulaLoom-Workspace)
      const rotated = await req(`/api/workspaces/${betaWs.id}/invite-code`, {
        method: 'POST',
        token: aliceToken,
        workspaceId: betaWs.id,
      });
      expect(rotated.status).toBe(200);
      expect(rotated.json.inviteCode).not.toBe(betaWs.inviteCode);

      // Old invite code is now rejected
      const oldJoin = await req('/api/workspaces/join', {
        method: 'POST',
        token: adminToken,
        body: { inviteCode: betaWs.inviteCode },
      });
      expect(oldJoin.status).toBe(400);

      // 9. __global__ realtime events deliver to targetUserIds across workspaces without leaking to others
      const cursorBefore = kernel.getRealtimeCursor().latestSeq;
      kernel.broadcastRealtime({
        topic: 'contact.request',
        pluginId: 'core',
        workspaceId: GLOBAL_WORKSPACE_ID,
        targetUserIds: [aliceId],
        payload: { from: '@external@partner.io' },
        timestamp: new Date().toISOString(),
      });

      const aliceEvents = await req(`/api/events/since?afterEventSeq=${cursorBefore}`, {
        token: aliceToken, // currently active in ws_default
      });
      expect(
        (aliceEvents.json.events as Array<{ topic: string }>).some((e) => e.topic === 'contact.request')
      ).toBe(true);

      const bobEvents = await req(`/api/events/since?afterEventSeq=${cursorBefore}`, {
        token: bobToken, // currently active in betaWs, NOT in targetUserIds
      });
      expect(
        (bobEvents.json.events as Array<{ topic: string }>).some((e) => e.topic === 'contact.request')
      ).toBe(false);
      expect(bobId).toBeTruthy();
    } finally {
      await kernel.close();
    }
  });
});
