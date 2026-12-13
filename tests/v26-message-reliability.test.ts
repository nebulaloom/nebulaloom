import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';
import { signHttpRequest } from '@nebulaloom/security';
import {
  buildOutboxStorageKey,
  classifySendFailure,
  clearOutboxForScope,
  describeMessageDelivery,
  enqueueOutboxEntry,
  loadOutbox,
  mergeChannelMessagesWithOutbox,
  type OutboxEntry,
} from '../apps/web/src/lib/im-outbox.ts';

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
  };
}

describe('v2.6.0 Client Outbox, 10,000-Message Dedup & Honest Delivery State Machine', () => {
  it('merges 10,000 continuous messages + overlapping WS replays + outbox entries with zero drops and zero duplicates', () => {
    type Msg = {
      id: string;
      seq: number;
      clientMsgId?: string;
      createdAt: string;
      pending?: boolean;
      deliveryState?: 'sending' | 'queued_offline' | 'server_accepted';
    };

    const serverMsgs: Msg[] = [];
    const baseMs = 1_700_000_000_000;
    for (let i = 1; i <= 10_000; i++) {
      serverMsgs.push({
        id: `msg_${String(i).padStart(5, '0')}`,
        seq: i,
        clientMsgId: `cmsg_${i}`,
        createdAt: new Date(baseMs + i * 10).toISOString(),
        deliveryState: 'server_accepted',
      });
    }
    // Inject 500 overlapping WS replay duplicates out of order
    const withReplays: Msg[] = [
      ...serverMsgs,
      ...serverMsgs.slice(4_500, 5_000).reverse(),
      ...serverMsgs.slice(9_900, 10_000),
    ];
    // Outbox contains 2 already-confirmed messages + 3 still-unsent offline messages
    const outboxMsgs: Msg[] = [
      {
        id: 'cmsg_9999',
        clientMsgId: 'cmsg_9999',
        seq: Number.MAX_SAFE_INTEGER - 1,
        createdAt: new Date(baseMs + 99_990).toISOString(),
        pending: true,
        deliveryState: 'sending',
      },
      {
        id: 'cmsg_10000',
        clientMsgId: 'cmsg_10000',
        seq: Number.MAX_SAFE_INTEGER - 1,
        createdAt: new Date(baseMs + 100_000).toISOString(),
        deliveryState: 'queued_offline',
      },
      {
        id: 'cmsg_10001',
        clientMsgId: 'cmsg_10001',
        seq: Number.MAX_SAFE_INTEGER - 1,
        createdAt: new Date(baseMs + 100_010).toISOString(),
        deliveryState: 'queued_offline',
      },
      {
        id: 'cmsg_10002',
        clientMsgId: 'cmsg_10002',
        seq: Number.MAX_SAFE_INTEGER - 1,
        createdAt: new Date(baseMs + 100_020).toISOString(),
        deliveryState: 'queued_offline',
      },
      {
        id: 'cmsg_10003',
        clientMsgId: 'cmsg_10003',
        seq: Number.MAX_SAFE_INTEGER - 1,
        createdAt: new Date(baseMs + 100_030).toISOString(),
        deliveryState: 'queued_offline',
      },
    ];

    const { merged, confirmedClientIds } = mergeChannelMessagesWithOutbox(withReplays, outboxMsgs);
    expect(confirmedClientIds).toEqual(['cmsg_9999', 'cmsg_10000']);
    expect(merged.length).toBe(10_003);
    // Verify strict monotonic 1..10000 sequence with zero gaps/duplicates
    for (let i = 0; i < 10_000; i++) {
      expect(merged[i]!.seq).toBe(i + 1);
      expect(merged[i]!.id).toBe(`msg_${String(i + 1).padStart(5, '0')}`);
    }
    // Verify unsent outbox tail keeps exact FIFO ordering
    expect(merged.slice(10_000).map((m) => m.clientMsgId)).toEqual([
      'cmsg_10001',
      'cmsg_10002',
      'cmsg_10003',
    ]);
  });

  it('isolates persistent outbox per (server, workspace, user), recovers sending -> queued_offline on reload, and classifies failures honestly', () => {
    const store = createMemoryStorage();
    const scopeA = { serverUrl: 'https://app.nebulaloom.com', workspaceId: 'ws_1', userId: 'u_alice' };
    const scopeB = { serverUrl: 'https://openloom.tytalk.cn', workspaceId: 'ws_1', userId: 'u_alice' };
    expect(buildOutboxStorageKey(scopeA)).not.toBe(buildOutboxStorageKey(scopeB));

    const entry: OutboxEntry = {
      clientMsgId: 'cmsg_reload_1',
      channelId: 'chn_general',
      text: 'Hello offline',
      createdAt: new Date().toISOString(),
      status: 'sending',
      retryable: true,
      attempts: 1,
    };
    enqueueOutboxEntry(scopeA, entry, store);
    // Simulate reload: in-flight 'sending' safely becomes 'queued_offline' for idempotent retry
    const loadedA = loadOutbox(scopeA, Date.now(), store);
    expect(loadedA).toHaveLength(1);
    expect(loadedA[0]!.status).toBe('queued_offline');
    // Scope B sees zero entries from Scope A
    expect(loadOutbox(scopeB, Date.now(), store)).toEqual([]);
    clearOutboxForScope(scopeA, store);
    expect(loadOutbox(scopeA, Date.now(), store)).toEqual([]);

    // Failure classification matrix
    const netFail = classifySendFailure(new TypeError('Failed to fetch'), false);
    expect(netFail.reason).toBe('network_retryable');
    expect(netFail.retryable).toBe(true);
    expect(netFail.nextStatus).toBe('queued_offline');

    const permFail = classifySendFailure(new Error('HTTP 403: 权限已撤销，不属于该会话'), false);
    expect(permFail.reason).toBe('permission_revoked');
    expect(permFail.retryable).toBe(false);
    expect(permFail.nextStatus).toBe('failed');

    const peerReject = classifySendFailure(new Error('当前无法与对方私聊'), false);
    expect(peerReject.reason).toBe('rejected_by_peer');
    expect(peerReject.retryable).toBe(false);

    // Honest UI state labels (never disguising remote_queued as delivered!)
    const l = (z: string) => z;
    const rq = describeMessageDelivery(
      { deliveryState: 'remote_queued', deliveryErrorCode: 'remote_offline' },
      { isDirectChannel: true, readReceiptsEnabled: true, l }
    );
    expect(rq.kind).toBe('remote_queued');
    expect(rq.label).toContain('暂离线');

    const revoked = describeMessageDelivery(
      { deliveryState: 'failed', deliveryErrorCode: 'permission_revoked', retryable: false },
      { isDirectChannel: true, readReceiptsEnabled: true, l }
    );
    expect(revoked.kind).toBe('failed');
    expect(revoked.showRetry).toBe(false);
    expect(revoked.showDiscard).toBe(true);
  });
});

describe('v2.6.0 Backend Durable Idempotency, Mute/DND, Revocation-Aware Federation Outbox & Storage URL Refresh', () => {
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

  it('enforces DB-backed clientMsgId idempotency, per-channel mute DND, storage signed-URL refresh, and CSP', async () => {
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);

    const localOwner = (await bundle.kernel.resolvePrincipal())!;
    await bundle.kernel.enablePlugin('official.auth-org', localOwner);
    const adminSess = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'setup_admin',
      { username: 'admin', displayName: 'Admin', password: 'RootPassword123' },
      localOwner
    );
    const createdUser = await invoke(bundle, adminSess.token, 'official.auth-org', 'create_user', {
      username: 'member1',
      displayName: 'Member One',
      password: 'MemberPassword123',
      roles: ['member'],
    });
    expect(createdUser.status).toBe(200);
    const memberLoginRes = await bundle.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'member1', password: 'MemberPassword123' }),
    });
    expect(memberLoginRes.status).toBe(200);
    // Verify CSP header includes static.cloudflareinsights.com
    expect(memberLoginRes.headers.get('content-security-policy')).toContain(
      'https://static.cloudflareinsights.com'
    );
    const memberToken = ((await memberLoginRes.json()) as { session: { token: string } }).session.token;

    // 1. Durable DB-backed clientMsgId idempotency: repeated sends with same clientMsgId produce strictly 1 row
    const cid = 'cmsg_durable_idempotent_001';
    const send1 = await invoke(bundle, adminSess.token, 'official.im', 'send_message', {
      channelId: 'chn_general',
      text: 'Exactly once message',
      clientMsgId: cid,
    });
    expect(send1.status).toBe(200);
    const msg1 = (send1.body.result as { messageId: string; seq: number; message: { clientMsgId?: string; deliveryState?: string } });
    expect(msg1.message.clientMsgId).toBe(cid);
    expect(msg1.message.deliveryState).toBe('server_accepted');

    const send2 = await invoke(bundle, adminSess.token, 'official.im', 'send_message', {
      channelId: 'chn_general',
      text: 'Exactly once message',
      clientMsgId: cid,
    });
    expect(send2.status).toBe(200);
    const msg2 = send2.body.result as { messageId: string; seq: number };
    expect(msg2.messageId).toBe(msg1.messageId);
    expect(msg2.seq).toBe(msg1.seq);

    const listRes = await invoke(bundle, adminSess.token, 'official.im', 'list_messages', {
      channelId: 'chn_general',
    });
    const msgs = (listRes.body.result as { messages: Array<{ id: string; text?: string }> }).messages.filter(
      (m) => m.text === 'Exactly once message'
    );
    expect(msgs).toHaveLength(1);

    // 2. Per-channel mute / DND excludes muted channel from totalUnreadCount while preserving per-channel state
    const beforeMute = await invoke(bundle, memberToken, 'official.im', 'list_channels');
    const beforeData = beforeMute.body.result as { totalUnreadCount: number; channels: Array<{ id: string; muted?: boolean }> };
    expect(beforeData.totalUnreadCount).toBeGreaterThanOrEqual(1);

    const muteRes = await invoke(bundle, memberToken, 'official.im', 'set_channel_mute', {
      channelId: 'chn_general',
      muted: true,
    });
    expect(muteRes.status).toBe(200);

    const afterMute = await invoke(bundle, memberToken, 'official.im', 'list_channels');
    const afterData = afterMute.body.result as { totalUnreadCount: number; channels: Array<{ id: string; muted?: boolean }> };
    expect(afterData.totalUnreadCount).toBe(0);
    expect(afterData.channels.find((c) => c.id === 'chn_general')?.muted).toBe(true);

    // 3. Historical attachment signed-URL refresh (workspace-scoped!)
    const upRes = await bundle.app.request('/api/storage/upload', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adminSess.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        filename: 'proof.txt',
        mimeType: 'text/plain',
        dataBase64: Buffer.from('v26-attachment-body', 'utf8').toString('base64'),
      }),
    });
    expect(upRes.status).toBe(201);
    const uploadedId = ((await upRes.json()) as { file: { id: string } }).file.id;

    // Unauthenticated refresh rejected
    const anonRefresh = await bundle.app.request(`/api/storage/files/${uploadedId}/refresh-url`, {
      method: 'POST',
    });
    expect(anonRefresh.status).toBe(401);

    // Authenticated workspace member gets fresh valid signed URL that downloads 200 without auth header
    const refreshRes = await bundle.app.request(`/api/storage/files/${uploadedId}/refresh-url`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    expect(refreshRes.status).toBe(200);
    const refreshed = (await refreshRes.json()) as { ok: boolean; url: string };
    expect(refreshed.ok).toBe(true);
    expect(refreshed.url).toContain('?sig=');

    const dlRes = await bundle.app.request(refreshed.url);
    expect(dlRes.status).toBe(200);
    expect(await dlRes.text()).toBe('v26-attachment-body');
  });

  it('tracks honest cross-site delivery states, deduplicates retried inbox envelopes, recovers offline peers, and blocks retries after revocation', async () => {
    const prevMode = process.env.NEBULALOOM_DEPLOYMENT_MODE;
    process.env.NEBULALOOM_DEPLOYMENT_MODE = 'cloud-multi-tenant';

    const registry = new Map<string, ServerBundle>();
    const outageDomains = new Set<string>();

    const federationFetchFn: typeof fetch = async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const u = new URL(urlStr);
      const host = u.host.toLowerCase();
      if (outageDomains.has(host)) {
        return new Response(JSON.stringify({ error: 'Simulated peer outage' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const target = registry.get(host);
      if (!target) return new Response('Not found', { status: 502 });
      return target.app.request(`${u.pathname}${u.search}`, {
        method: init?.method ?? 'GET',
        headers: init?.headers,
        body: init?.body,
      });
    };

    try {
      const bootNode = async (domain: string, adminUser: string, memberUser: string) => {
        const bundle = await createNebulaLoomServer({ federationFetchFn });
        servers.push(bundle);
        registry.set(domain, bundle);
        const owner = (await bundle.kernel.resolvePrincipal())!;
        await bundle.kernel.enablePlugin('official.auth-org', owner);
        const adminSess = await bundle.kernel.invokeAction<{ token: string }>(
          'official.auth-org',
          'setup_admin',
          { username: adminUser, displayName: `Admin ${domain}`, password: 'RootPassword123' },
          owner
        );
        const regRes = await bundle.app.request('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: memberUser, displayName: memberUser, password: 'UserPassword123' }),
        });
        const reg = (await regRes.json()) as { session: { token: string; principal: { id: string } } };
        await bundle.app.request('/api/federation/config', {
          method: 'PUT',
          headers: { Authorization: `Bearer ${adminSess.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ publicDomain: domain, federationEnabled: true }),
        });
        return { domain, bundle, adminToken: adminSess.token, userToken: reg.session.token, userId: reg.session.principal.id };
      };

      const nodeA = await bootNode('rel-a.example', 'admina', 'alice');
      const nodeB = await bootNode('rel-b.example', 'adminb', 'bob');

      // Establish accepted cross-site contact between alice@rel-a.example and bob@rel-b.example
      const reqRes = await invoke(nodeA.bundle, nodeA.userToken, 'official.auth-org', 'request_contact', {
        handle: '@bob@rel-b.example',
      });
      expect(reqRes.status).toBe(200);
      const bobContacts = await invoke(nodeB.bundle, nodeB.userToken, 'official.auth-org', 'list_contacts');
      const incomingId = (bobContacts.body.result as { pendingIncoming: Array<{ id: string }> }).pendingIncoming[0]!.id;
      await invoke(nodeB.bundle, nodeB.userToken, 'official.auth-org', 'respond_contact', {
        contactId: incomingId,
        decision: 'accept',
      });

      const dmStart = await invoke(nodeA.bundle, nodeA.userToken, 'official.im', 'create_external_direct', {
        peerHandle: '@bob@rel-b.example',
      });
      expect(dmStart.status).toBe(200);
      const dmChannelId = (dmStart.body.result as { channel: { id: string } }).channel.id;

      // Scenario A: Peer online -> remote_accepted & inbound retry of same envelope.id deduplicates cleanly
      const m1 = await invoke(nodeA.bundle, nodeA.userToken, 'official.im', 'send_message', {
        channelId: dmChannelId,
        text: 'Online cross-site hello',
        clientMsgId: 'cmsg_cross_1',
      });
      expect(m1.status).toBe(200);
      expect((m1.body.result as { message: { deliveryState?: string } }).message.deliveryState).toBe('remote_accepted');

      // Replay exact same envelope.id with a fresh nonce directly to Node B inbox -> must deduplicate!
      const bobChannelsRes = await invoke(nodeB.bundle, nodeB.userToken, 'official.im', 'list_channels');
      const bobDmId = (bobChannelsRes.body.result as { channels: Array<{ id: string; isExternal?: boolean }> }).channels.find(
        (c) => c.isExternal
      )!.id;
      const keyA = await nodeA.bundle.kernel.getInstancePrivateKeyPem();
      const dupEnvelope = JSON.stringify({
        id: 'fob_stable_dedup_test',
        eventType: 'dm.message',
        payload: {
          channelId: bobDmId,
          targetUsername: 'bob',
          fromUsername: 'alice',
          fromDisplayName: 'alice',
          text: 'Idempotent federated body',
        },
      });
      for (let attempt = 0; attempt < 2; attempt++) {
        const headers = signHttpRequest({
          method: 'POST',
          path: '/api/federation/v1/inbox',
          body: dupEnvelope,
          origin: 'rel-a.example',
          privateKeyPem: keyA,
        });
        const r = await nodeB.bundle.app.request('/api/federation/v1/inbox', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: dupEnvelope,
        });
        expect(r.status).toBe(200);
        const jb = (await r.json()) as { alreadyAccepted?: boolean };
        if (attempt === 1) expect(jb.alreadyAccepted).toBe(true);
      }
      const bobMsgs1 = await invoke(nodeB.bundle, nodeB.userToken, 'official.im', 'list_messages', {
        channelId: bobDmId,
      });
      expect(
        (bobMsgs1.body.result as { messages: Array<{ text?: string }> }).messages.filter(
          (m) => m.text === 'Idempotent federated body'
        )
      ).toHaveLength(1);

      // Scenario B: Peer offline -> honest remote_queued -> peer recovers -> flush transitions to remote_accepted
      outageDomains.add('rel-b.example');
      const m2 = await invoke(nodeA.bundle, nodeA.userToken, 'official.im', 'send_message', {
        channelId: dmChannelId,
        text: 'Queued while B offline',
        clientMsgId: 'cmsg_cross_2',
      });
      expect(m2.status).toBe(200);
      const m2Msg = (m2.body.result as { message: { id: string; deliveryState?: string; deliveryErrorCode?: string } }).message;
      expect(m2Msg.deliveryState).toBe('remote_queued');
      expect(m2Msg.deliveryErrorCode).toBe('remote_offline');

      // Bring Node B back online and flush outbox on Node A
      outageDomains.delete('rel-b.example');
      const flushOkRes = await nodeA.bundle.app.request('/api/federation/outbox/flush', {
        method: 'POST',
        headers: { Authorization: `Bearer ${nodeA.adminToken}` },
      });
      expect(flushOkRes.status).toBe(200);
      const flushOkData = (await flushOkRes.json()) as { result: { delivered: number } };
      expect(flushOkData.result.delivered).toBe(1);

      // Verify Alice's local message updated from remote_queued -> remote_accepted
      const aliceAfterRecovery = await invoke(nodeA.bundle, nodeA.userToken, 'official.im', 'list_messages', {
        channelId: dmChannelId,
      });
      const updatedM2 = (aliceAfterRecovery.body.result as { messages: Array<{ id: string; deliveryState?: string }> }).messages.find(
        (m) => m.id === m2Msg.id
      );
      expect(updatedM2?.deliveryState).toBe('remote_accepted');

      // Scenario C: Peer offline -> Alice blocks Bob BEFORE peer recovers -> flush MUST intercept and NEVER deliver!
      outageDomains.add('rel-b.example');
      const m3 = await invoke(nodeA.bundle, nodeA.userToken, 'official.im', 'send_message', {
        channelId: dmChannelId,
        text: 'Must be blocked after revocation',
        clientMsgId: 'cmsg_cross_3',
      });
      expect(m3.status).toBe(200);
      const m3Msg = (m3.body.result as { message: { id: string; deliveryState?: string } }).message;
      expect(m3Msg.deliveryState).toBe('remote_queued');

      // Alice blocks Bob before Node B recovers
      const aliceContacts = await invoke(nodeA.bundle, nodeA.userToken, 'official.auth-org', 'list_contacts');
      const bobContactId = (aliceContacts.body.result as { accepted: Array<{ id: string; peerHandle: string }> }).accepted.find(
        (c) => c.peerHandle.toLowerCase() === '@bob@rel-b.example'
      )!.id;
      const blockRes = await invoke(nodeA.bundle, nodeA.userToken, 'official.auth-org', 'block_contact', {
        contactId: bobContactId,
      });
      expect(blockRes.status).toBe(200);

      // Bring Node B back online and flush outbox -> revocation guard MUST intercept!
      outageDomains.delete('rel-b.example');
      const flushBlockedRes = await nodeA.bundle.app.request('/api/federation/outbox/flush', {
        method: 'POST',
        headers: { Authorization: `Bearer ${nodeA.adminToken}` },
      });
      expect(flushBlockedRes.status).toBe(200);
      const flushBlockedData = (await flushBlockedRes.json()) as {
        result: { delivered: number; dead: number };
      };
      expect(flushBlockedData.result.delivered).toBe(0);
      expect(flushBlockedData.result.dead).toBe(1);

      // Verify Bob NEVER received the revoked queued message
      const bobMsgsFinal = await invoke(nodeB.bundle, nodeB.userToken, 'official.im', 'list_messages', {
        channelId: bobDmId,
      });
      expect(
        (bobMsgsFinal.body.result as { messages: Array<{ text?: string }> }).messages.some(
          (m) => m.text === 'Must be blocked after revocation'
        )
      ).toBe(false);

      // Verify Alice's local message honestly reflects failed / permission_revoked
      const aliceFinal = await invoke(nodeA.bundle, nodeA.userToken, 'official.im', 'list_messages', {
        channelId: dmChannelId,
      });
      const updatedM3 = (aliceFinal.body.result as { messages: Array<{ id: string; deliveryState?: string; deliveryErrorCode?: string }> }).messages.find(
        (m) => m.id === m3Msg.id
      );
      expect(updatedM3?.deliveryState).toBe('failed');
      expect(updatedM3?.deliveryErrorCode).toBe('permission_revoked');
    } finally {
      if (prevMode === undefined) delete process.env.NEBULALOOM_DEPLOYMENT_MODE;
      else process.env.NEBULALOOM_DEPLOYMENT_MODE = prevMode;
    }
  });
});
