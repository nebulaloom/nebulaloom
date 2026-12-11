import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';
import { signHttpRequest } from '@nebulaloom/security';

describe('Phase C: Cross-Site Encrypted Nebula Federation (2-Server Live E2E)', () => {
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()?.kernel.close();
  });

  async function invoke(
    bundle: ServerBundle,
    token: string,
    pluginId: string,
    action: string,
    payload: Record<string, unknown> = {}
  ) {
    const res = await bundle.app.request(`/api/plugins/${pluginId}/actions/${action}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const body = (await res.json()) as { result?: unknown; error?: string };
    return { status: res.status, body };
  }

  async function bootFederatedPair() {
    const prevMode = process.env.NEBULALOOM_DEPLOYMENT_MODE;
    process.env.NEBULALOOM_DEPLOYMENT_MODE = 'cloud-multi-tenant';

    const registry = new Map<string, ServerBundle>();
    const outageDomains = new Set<string>();

    const federationFetchFn: typeof fetch = async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const u = new URL(urlStr);
      const host = u.host.toLowerCase();
      if (outageDomains.has(host)) {
        return new Response(JSON.stringify({ error: 'Simulated 503 outage' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const target = registry.get(host);
      if (!target) {
        return new Response(JSON.stringify({ error: `Unknown host ${host}` }), {
          status: 502,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return target.app.request(`${u.pathname}${u.search}`, {
        method: init?.method ?? 'GET',
        headers: init?.headers,
        body: init?.body,
      });
    };

    const bootNode = async (domain: string, adminUser: string, memberUser: string, memberName: string) => {
      const bundle = await createNebulaLoomServer({ federationFetchFn });
      servers.push(bundle);
      registry.set(domain.toLowerCase(), bundle);

      const localOwner = (await bundle.kernel.resolvePrincipal())!;
      await bundle.kernel.enablePlugin('official.auth-org', localOwner);
      const adminSess = await bundle.kernel.invokeAction<{ token: string }>(
        'official.auth-org',
        'setup_admin',
        { username: adminUser, displayName: `Admin ${domain}`, password: 'RootPassword123' },
        localOwner
      );

      const regRes = await bundle.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: memberUser,
          displayName: memberName,
          password: 'UserPassword123',
        }),
      });
      expect(regRes.status).toBe(201);
      const regData = (await regRes.json()) as {
        session: { token: string; principal: { id: string; username: string } };
      };

      return {
        domain,
        bundle,
        adminToken: adminSess.token,
        userToken: regData.session.token,
        userId: regData.session.principal.id,
        username: regData.session.principal.username,
      };
    };

    try {
      const nodeA = await bootNode('node-a.example', 'admina', 'alice', 'Alice on A');
      const nodeB = await bootNode('node-b.example', 'adminb', 'bob', 'Bob on B');
      return {
        nodeA,
        nodeB,
        outageDomains,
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

  it('Enforces default-off discovery, Ed25519 signature, anti-replay, domain policy, and kill switch', async () => {
    const ctx = await bootFederatedPair();
    try {
      const { nodeA, nodeB } = ctx;

      // 1. Default OFF: discovery & user lookup return 404
      expect((await nodeB.bundle.app.request('/.well-known/nebulaloom-server')).status).toBe(404);
      expect((await nodeB.bundle.app.request('/api/federation/v1/users/bob')).status).toBe(404);

      // 2. Enable federation on both nodes via admin config API
      for (const node of [nodeA, nodeB]) {
        const res = await node.bundle.app.request('/api/federation/config', {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${node.adminToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ publicDomain: node.domain, federationEnabled: true }),
        });
        expect(res.status).toBe(200);
      }

      // Discovery now returns Ed25519 public key
      const wkRes = await nodeB.bundle.app.request('/.well-known/nebulaloom-server');
      expect(wkRes.status).toBe(200);
      const wkDoc = (await wkRes.json()) as { protocol: string; domain: string; publicKeyPem: string };
      expect(wkDoc.protocol).toBe('nebulaloom-fed/v1');
      expect(wkDoc.domain).toBe('node-b.example');
      expect(wkDoc.publicKeyPem).toContain('BEGIN PUBLIC KEY');

      // 3. Signature security tests against Server B's inbox
      const keyA = await nodeA.bundle.kernel.getInstancePrivateKeyPem();
      const rawBody = JSON.stringify({
        id: 'env_sec_1',
        eventType: 'friend.request',
        payload: {
          targetUsername: 'bob',
          fromUsername: 'alice',
          fromDisplayName: 'Alice on A',
          note: 'Security check',
        },
      });

      // 3a. Tampered body with valid headers -> 401
      const validHeaders = signHttpRequest({
        method: 'POST',
        path: '/api/federation/v1/inbox',
        body: rawBody,
        origin: 'node-a.example',
        privateKeyPem: keyA,
      });
      const tamperedRes = await nodeB.bundle.app.request('/api/federation/v1/inbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...validHeaders },
        body: rawBody.replace('Security check', 'Tampered body'),
      });
      expect(tamperedRes.status).toBe(401);

      // 3b. Expired timestamp (> 5 min old) -> 401
      const expiredHeaders = signHttpRequest({
        method: 'POST',
        path: '/api/federation/v1/inbox',
        body: rawBody,
        origin: 'node-a.example',
        privateKeyPem: keyA,
        timestampMs: Date.now() - 10 * 60_000,
      });
      const expiredRes = await nodeB.bundle.app.request('/api/federation/v1/inbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...expiredHeaders },
        body: rawBody,
      });
      expect(expiredRes.status).toBe(401);

      // 3c. Legitimate signed request succeeds (200), exact replay with same nonce -> 409!
      const okRes = await nodeB.bundle.app.request('/api/federation/v1/inbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...validHeaders },
        body: rawBody,
      });
      expect(okRes.status).toBe(200);

      const replayRes = await nodeB.bundle.app.request('/api/federation/v1/inbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...validHeaders },
        body: rawBody,
      });
      expect(replayRes.status).toBe(409);

      // 3d. Denylist domain policy -> 403
      await nodeB.bundle.app.request('/api/federation/config', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${nodeB.adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ denylistDomains: ['node-a.example'] }),
      });
      const freshHeaders = signHttpRequest({
        method: 'POST',
        path: '/api/federation/v1/inbox',
        body: rawBody,
        origin: 'node-a.example',
        privateKeyPem: keyA,
      });
      const blockedRes = await nodeB.bundle.app.request('/api/federation/v1/inbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...freshHeaders },
        body: rawBody,
      });
      expect(blockedRes.status).toBe(403);

      // 4. 1-click kill switch disables federation immediately
      await nodeB.bundle.app.request('/api/federation/config', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${nodeB.adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ federationEnabled: false, denylistDomains: [] }),
      });
      expect((await nodeB.bundle.app.request('/.well-known/nebulaloom-server')).status).toBe(404);
      expect((await nodeB.bundle.app.request('/api/federation/v1/users/bob')).status).toBe(404);
      const afterKillInbox = await nodeB.bundle.app.request('/api/federation/v1/inbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...freshHeaders },
        body: rawBody,
      });
      expect(afterKillInbox.status).toBe(404);
    } finally {
      ctx.restoreEnv();
    }
  });

  it('Completes full 2-server cross-site friend handshake, signed DM, Host-Authoritative group, and Outbox retry recovery', async () => {
    const ctx = await bootFederatedPair();
    try {
      const { nodeA, nodeB, outageDomains } = ctx;

      // Enable federation on both servers
      for (const node of [nodeA, nodeB]) {
        const res = await node.bundle.app.request('/api/federation/config', {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${node.adminToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ publicDomain: node.domain, federationEnabled: true }),
        });
        expect(res.status).toBe(200);
      }

      // 1. Alice looks up @bob@node-b.example remotely
      const lookup = await invoke(nodeA.bundle, nodeA.userToken, 'official.auth-org', 'lookup_handle', {
        handle: '@bob@node-b.example',
      });
      expect(lookup.status).toBe(200);
      expect(lookup.body.result).toMatchObject({
        found: true,
        isRemote: true,
        user: { username: 'bob', domain: 'node-b.example', displayName: 'Bob on B' },
      });

      // 2. Alice sends federated friend request -> Bob receives on Server B -> Bob accepts -> Alice auto-accepted on Server A
      const reqRes = await invoke(nodeA.bundle, nodeA.userToken, 'official.auth-org', 'request_contact', {
        handle: '@bob@node-b.example',
        note: 'Cross-site sync',
      });
      expect(reqRes.status).toBe(200);

      const bobContacts = (
        await invoke(nodeB.bundle, nodeB.userToken, 'official.auth-org', 'list_contacts')
      ).body.result as { pendingIncoming: Array<{ id: string; peerHandle: string }> };
      expect(bobContacts.pendingIncoming.length).toBe(1);
      expect(bobContacts.pendingIncoming[0]!.peerHandle).toBe('@alice@node-a.example');

      const acceptRes = await invoke(nodeB.bundle, nodeB.userToken, 'official.auth-org', 'respond_contact', {
        contactId: bobContacts.pendingIncoming[0]!.id,
        decision: 'accept',
      });
      expect(acceptRes.status).toBe(200);

      const aliceContacts = (
        await invoke(nodeA.bundle, nodeA.userToken, 'official.auth-org', 'list_contacts')
      ).body.result as { accepted: Array<{ peerHandle: string }> };
      expect(aliceContacts.accepted.some((c) => c.peerHandle === '@bob@node-b.example')).toBe(true);

      // 3. Cross-site signed DM: Alice -> Bob and Bob -> Alice
      const dmCreate = await invoke(nodeA.bundle, nodeA.userToken, 'official.im', 'create_external_direct', {
        peerHandle: '@bob@node-b.example',
      });
      expect(dmCreate.status).toBe(200);
      const dmChannelId = (dmCreate.body.result as { channel: { id: string } }).channel.id;

      await invoke(nodeA.bundle, nodeA.userToken, 'official.im', 'send_message', {
        channelId: dmChannelId,
        text: 'Hello across sites from A!',
      });

      const bobMsgs = await invoke(nodeB.bundle, nodeB.userToken, 'official.im', 'list_messages', {
        channelId: dmChannelId,
      });
      expect(bobMsgs.status).toBe(200);
      expect(
        (bobMsgs.body.result as { messages: Array<{ text: string }> }).messages.some(
          (m) => m.text === 'Hello across sites from A!'
        )
      ).toBe(true);

      await invoke(nodeB.bundle, nodeB.userToken, 'official.im', 'send_message', {
        channelId: dmChannelId,
        text: 'Reply across sites from B!',
      });

      const aliceMsgs = await invoke(nodeA.bundle, nodeA.userToken, 'official.im', 'list_messages', {
        channelId: dmChannelId,
      });
      expect(
        (aliceMsgs.body.result as { messages: Array<{ text: string }> }).messages.some(
          (m) => m.text === 'Reply across sites from B!'
        )
      ).toBe(true);

      // 4. Host-Authoritative Cross-Site Group: Alice creates on Node A, Bob receives invite & replies via group.message.submit
      const grpCreate = await invoke(nodeA.bundle, nodeA.userToken, 'official.im', 'create_external_group', {
        name: 'Cross-Site Supply Chain',
        peerHandles: ['@bob@node-b.example'],
      });
      expect(grpCreate.status).toBe(200);
      const extGrpId = (grpCreate.body.result as { channel: { id: string } }).channel.id;

      // Bob sees the invited group on Server B and submits a message to Host Node A
      const bobChs = (
        await invoke(nodeB.bundle, nodeB.userToken, 'official.im', 'list_channels')
      ).body.result as { channels: Array<{ id: string; isExternal?: boolean; hostDomain?: string }> };
      const bobMirrorGrp = bobChs.channels.find((c) => c.id === extGrpId);
      expect(bobMirrorGrp).toBeDefined();
      expect(bobMirrorGrp?.isExternal).toBe(true);
      expect(bobMirrorGrp?.hostDomain).toBe('node-a.example');

      await invoke(nodeB.bundle, nodeB.userToken, 'official.im', 'send_message', {
        channelId: extGrpId,
        text: 'Bob reporting from Node B',
      });

      // Host Server A sequenced and stored Bob's message
      const hostGrpMsgs = await invoke(nodeA.bundle, nodeA.userToken, 'official.im', 'list_messages', {
        channelId: extGrpId,
      });
      expect(
        (hostGrpMsgs.body.result as { messages: Array<{ text: string }> }).messages.some(
          (m) => m.text === 'Bob reporting from Node B'
        )
      ).toBe(true);

      // Alice replies on Host Server A -> delivered to Bob on Server B
      await invoke(nodeA.bundle, nodeA.userToken, 'official.im', 'send_message', {
        channelId: extGrpId,
        text: 'Alice ack from Host A',
      });
      const bobGrpMsgs = await invoke(nodeB.bundle, nodeB.userToken, 'official.im', 'list_messages', {
        channelId: extGrpId,
      });
      expect(
        (bobGrpMsgs.body.result as { messages: Array<{ text: string }> }).messages.some(
          (m) => m.text === 'Alice ack from Host A'
        )
      ).toBe(true);

      // 5. Reliable Outbox Retry Queue: simulate Node B outage (503) -> queued -> recover -> flush delivers cleanly!
      outageDomains.add('node-b.example');
      await invoke(nodeA.bundle, nodeA.userToken, 'official.im', 'send_message', {
        channelId: dmChannelId,
        text: 'Queued while B is offline',
      });

      const outboxBeforeRes = await nodeA.bundle.app.request('/api/federation/outbox', {
        headers: { Authorization: `Bearer ${nodeA.adminToken}` },
      });
      expect(outboxBeforeRes.status).toBe(200);
      const outboxBefore = (await outboxBeforeRes.json()) as {
        summary: { pending: number; delivered: number; dead: number };
      };
      expect(outboxBefore.summary.pending).toBeGreaterThanOrEqual(1);

      // Recover Node B and flush outbox on Node A
      outageDomains.delete('node-b.example');
      const flushRes = await nodeA.bundle.app.request('/api/federation/outbox/flush', {
        method: 'POST',
        headers: { Authorization: `Bearer ${nodeA.adminToken}` },
      });
      expect(flushRes.status).toBe(200);
      const flushData = (await flushRes.json()) as {
        result: { delivered: number; pending: number };
        summary: { pending: number };
      };
      expect(flushData.result.delivered).toBeGreaterThanOrEqual(1);
      expect(flushData.summary.pending).toBe(0);

      // Verify Bob received the queued message after recovery!
      const bobAfterRecovery = await invoke(nodeB.bundle, nodeB.userToken, 'official.im', 'list_messages', {
        channelId: dmChannelId,
      });
      expect(
        (bobAfterRecovery.body.result as { messages: Array<{ text: string }> }).messages.some(
          (m) => m.text === 'Queued while B is offline'
        )
      ).toBe(true);
    } finally {
      ctx.restoreEnv();
    }
  });
});
