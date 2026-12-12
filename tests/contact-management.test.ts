import { afterEach, expect, it, vi } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';
import type { ContactRecord, FederationCapabilityV1, MessagingCapabilityV1 } from '@nebulaloom/protocol';

const nodes = new Map<string, ServerBundle>();
const offline = new Set<string>();
const requestIds: string[] = [];
afterEach(async () => {
  for (const node of nodes.values()) await node.kernel.close();
  nodes.clear();
  offline.clear();
  requestIds.length = 0;
  vi.unstubAllEnvs();
});

async function boot(domain = 'a.example') {
  vi.stubEnv('NEBULALOOM_DEPLOYMENT_MODE', 'cloud-multi-tenant');
  const bundle = await createNebulaLoomServer({ federationFetchFn: async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (offline.has(url.host)) return new Response(null, { status: 503 });
    if (typeof init?.body === 'string') {
      const event = JSON.parse(init.body);
      if (event.eventType === 'friend.request') requestIds.push(event.payload.requestId);
    }
    return nodes.get(url.host)!.app.request(url.pathname + url.search, init);
  } });
  nodes.set(domain, bundle);
  const { kernel } = bundle;
  const owner = (await kernel.resolvePrincipal())!;
  await kernel.enablePlugin('official.auth-org', owner);
  const admin = await kernel.invokeAction<{ token: string }>('official.auth-org', 'setup_admin',
    { username: 'adminroot', displayName: 'Admin', password: 'RootPassword123' }, owner);
  const config = await bundle.app.request('/api/federation/config', {
    method: 'PUT', headers: { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ publicDomain: domain, federationEnabled: true }),
  });
  expect(config.status).toBe(200);
  return async (username: string) => {
    const res = await bundle.app.request('/api/auth/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, displayName: username, password: 'UserPassword123' }),
    });
    expect(res.status).toBe(201);
    const data = await res.json() as { session: { token: string } };
    const principal = (await kernel.resolvePrincipal(data.session.token))!;
    const auth = (action: string, payload = {}) => kernel.invokeAction('official.auth-org', action, payload, principal);
    const im = (action: string, payload = {}) => kernel.invokeAction('official.im', action, payload, principal);
    const list = () => auth('list_contacts') as Promise<Record<'pendingIncoming'|'pendingOutgoing'|'accepted'|'outgoing'|'blocked', ContactRecord[]>>;
    const flush = () => bundle.app.request('/api/federation/outbox/flush', {
      method: 'POST', headers: { Authorization: `Bearer ${admin.token}` },
    });
    return { kernel, flush, workspaceId: principal.workspaceId, id: principal.id, auth, im, list, handle: `@${username}@${domain}` };
  };
}

type User = Awaited<ReturnType<Awaited<ReturnType<typeof boot>>>>;
async function connect(a: User, b: User) {
  await a.auth('request_contact', { handle: b.handle, note: 'intro' });
  const contactId = (await b.list()).pendingIncoming[0]!.id;
  await b.auth('respond_contact', { contactId, decision: 'accept' });
  return { contactId };
}

it('keeps outgoing compatible and remarks private, owner-only and distinct from request notes', async () => {
  const register = await boot();
  const a = await register('alice'), b = await register('bob');
  await a.auth('request_contact', { handle: b.handle, note: 'intro' });
  const { outgoing, pendingOutgoing, blocked } = await a.list();
  expect(outgoing).toEqual(pendingOutgoing);
  expect(blocked).toEqual([]);
  const ref = { contactId: outgoing[0]!.id };
  await expect(a.auth('respond_contact', ref)).rejects.toThrow();
  await b.auth('respond_contact', { contactId: (await b.list()).pendingIncoming[0]!.id });
  for (const action of ['set_contact_remark', 'block_contact', 'unblock_contact', 'remove_contact']) {
    await expect(b.auth(action, { ...ref, remark: 'forged' })).rejects.toThrow();
  }
  await a.auth('set_contact_remark', { ...ref, remark: '  私人  ' });
  expect((await a.list()).accepted[0]).toMatchObject({ remark: '私人', note: 'intro' });
  expect((await b.list()).accepted[0]!.remark).toBeFalsy();
  await a.auth('set_contact_remark', { ...ref, remark: '' });
  expect((await a.list()).accepted[0]!.remark).toBeFalsy();
});

it('removes only the owner’s entry and allows reconnection', async () => {
  const register = await boot();
  const a = await register('alice'), b = await register('bob');
  const ref = await connect(a, b);
  await b.auth('remove_contact', ref);
  expect((await b.list()).accepted).toHaveLength(0);
  expect((await a.list()).accepted).toHaveLength(1);
  await b.auth('request_contact', { handle: a.handle });
  expect((await a.list()).accepted).toHaveLength(1);
  expect((await b.list()).accepted).toHaveLength(1);
});

it('enforces blocks across existing and new local DMs, not shared groups', async () => {
  const register = await boot();
  const a = await register('alice'), b = await register('bob');
  const ref = await connect(a, b);
  const dm = { peerHandle: b.handle };
  const { channel } = await a.im('create_external_direct', dm) as { channel: { id: string } };
  const group = await a.im('create_external_group', { name: 'Team', peerHandles: [b.handle] }) as { channel: { id: string } };
  const messaging = a.kernel.getCapability<MessagingCapabilityV1>('cap:messaging/v1')!;
  const pair = { userAId: a.id, userBId: b.id, workspaceId: a.workspaceId };
  const local = await messaging.createDirectChannel!(pair);
  await b.auth('block_contact', ref);
  expect((await b.list()).blocked[0]?.id).toBe(ref.contactId);
  await expect(b.auth('respond_contact', ref)).rejects.toThrow();
  await expect(b.auth('remove_contact', ref)).rejects.toThrow();
  const denied = { name: 'PermissionDeniedError' };
  await expect(a.auth('request_contact', { handle: b.handle })).rejects.toMatchObject(denied);
  await expect(a.im('create_external_direct', dm)).rejects.toMatchObject(denied);
  await expect(messaging.createDirectChannel!(pair)).rejects.toMatchObject(denied);
  for (const channelId of [local.id, channel.id]) {
    await expect(a.im('send_message', { channelId, text: 'no' })).rejects.toMatchObject(denied);
    await expect(messaging.sendTextMessage({ channelId, senderId: a.id, text: 'no' })).rejects.toMatchObject(denied);
  }
  await a.im('send_message', { channelId: group.channel.id, text: 'group is OK' });
  await b.auth('unblock_contact', ref);
  expect((await b.list()).blocked).toEqual([]);
  await a.auth('request_contact', { handle: b.handle });
  expect((await b.list()).pendingIncoming).toHaveLength(1);
});

it('rejects signed requests, late accepts and messages on blocked remote DMs', async () => {
  const a = await (await boot())('alice'), b = await (await boot('b.example'))('bob');
  const ref = await connect(a, b);
  const { channel } = await a.im('create_external_direct', { peerHandle: b.handle }) as { channel: { id: string } };
  const channelId = channel.id;
  await a.im('send_message', { channelId, text: 'before' });
  await b.auth('block_contact', ref);
  const fed = a.kernel.getCapability<FederationCapabilityV1>('cap:federation/v1')!;
  const event = { fromUsername: 'alice', targetUsername: 'bob', channelId, text: 'late' };
  for (const type of ['friend.request', 'friend.accept', 'dm.message']) {
    expect((await fed.deliverSignedEvent('b.example', type, event)).ok).toBe(false);
  }
  expect((await fed.deliverSignedEvent('b.example', 'group.message.deliver', { ...event, fromHandle: a.handle, targetUsernames: ['bob'] })).ok).toBe(false);
  await expect(a.auth('request_contact', { handle: b.handle })).rejects.toThrow();
  await expect(a.im('send_message', { channelId, text: 'after' })).rejects.toMatchObject({ name: 'PermissionDeniedError' });
  const sent = await a.im('list_messages', { channelId }) as { messages: { text: string }[] };
  expect(sent.messages.map(m => m.text)).toEqual(['before']);
  const history = await b.im('list_messages', { channelId }) as { messages: { text: string }[] };
  expect(history.messages.map(m => m.text)).toEqual(['before']);
  expect((await b.list()).blocked).toHaveLength(1);
  await b.auth('unblock_contact', ref);
  expect((await fed.deliverSignedEvent('b.example', 'friend.accept', event)).ok).toBe(false);
  expect((await b.list()).accepted).toHaveLength(0);
  await a.auth('request_contact', { handle: b.handle });
  expect((await b.list()).pendingIncoming).toHaveLength(1);
});

it('does not accept a signed unsolicited friend.accept or downgrade accepted peers on retry', async () => {
  const a = await (await boot())('alice'), b = await (await boot('b.example'))('bob');
  const fed = a.kernel.getCapability<FederationCapabilityV1>('cap:federation/v1')!;
  const event = { fromUsername: 'alice', targetUsername: 'bob' };
  expect((await fed.deliverSignedEvent('b.example', 'friend.accept', event)).ok).toBe(false);
  await connect(a, b);
  await fed.deliverSignedEvent('b.example', 'friend.request', event);
  expect((await b.list()).accepted).toHaveLength(1);
});

it('denies self-approval of outgoing requests', async () => {
  const register = await boot();
  const a = await register('alice'), b = await register('bob');
  await a.auth('request_contact', { handle: b.handle });
  await expect(a.auth('respond_contact', { contactId: (await a.list()).pendingOutgoing[0]!.id })).rejects.toThrow();
});

it('does not apply an old acceptance to a different, newer outgoing request', async () => {
  const a = await (await boot())('alice'), b = await (await boot('b.example'))('bob');
  await a.auth('request_contact', { handle: b.handle });
  const ref = { contactId: (await a.list()).outgoing[0]!.id };
  await a.auth('block_contact', ref);
  await a.auth('unblock_contact', ref);
  await a.auth('request_contact', { handle: b.handle });
  const fed = b.kernel.getCapability<FederationCapabilityV1>('cap:federation/v1')!;
  expect(requestIds[0]).toBeTruthy();
  expect(requestIds[0]).not.toBe(requestIds[1]);
  const stale = await fed.deliverSignedEvent('a.example', 'friend.accept', {
    targetUsername: 'alice', fromUsername: 'bob', requestId: requestIds[0],
  });
  expect(stale.ok).toBe(false);
  expect((await a.list()).outgoing).toHaveLength(1);
  await b.auth('respond_contact', { contactId: (await b.list()).pendingIncoming[0]!.id });
  expect((await a.list()).accepted).toHaveLength(1);
});

it('refuses queued cross-site DMs on recovery but still delivers shared group messages', async () => {
  const a = await (await boot())('alice'), b = await (await boot('b.example'))('bob');
  const ref = await connect(a, b);
  const direct = await a.im('create_external_direct', { peerHandle: b.handle }) as { channel: { id: string } };
  const group = await a.im('create_external_group', { name: 'Joint', peerHandles: [b.handle] }) as { channel: { id: string } };
  const channelId = direct.channel.id;
  await a.im('send_message', { channelId, text: 'before' });
  offline.add('b.example');
  await a.im('send_message', { channelId, text: 'queued' });
  await b.auth('block_contact', ref);
  offline.clear();
  const flush = await a.flush();
  expect(flush.status).toBe(200);
  expect(await flush.json()).toMatchObject({ summary: { pending: 0, dead: 1 } });
  const history = await b.im('list_messages', { channelId }) as { messages: { text: string }[] };
  expect(history.messages.map(m => m.text)).toEqual(['before']);
  await a.im('send_message', { channelId: group.channel.id, text: 'still shared' });
  const shared = await b.im('list_messages', { channelId: group.channel.id }) as { messages: { text: string }[] };
  expect(shared.messages.map(m => m.text)).toContain('still shared');
});
