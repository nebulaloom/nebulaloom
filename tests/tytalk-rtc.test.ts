import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';
import { createRtcEventGuard } from '../apps/web/src/lib/realtime-sync.js';

describe('NebulaLoom Official TyTalk RTC Plugin Integration', () => {
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    vi.unstubAllGlobals();
    while (servers.length > 0) await servers.pop()?.kernel.close();
  });

  it('Encrypts App Secret in Secret Vault, creates TyTalk room, mints per-user tokens, pushes/updates IM A2UI meeting card, and closes room', async () => {
    const capturedCalls: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      capturedCalls.push({ url, headers, body });

      if (url.endsWith('/readyz')) {
        return new Response(JSON.stringify({ ok: true, nodes: 2 }), { status: 200 });
      }
      if (url.endsWith('/api/v1/sdk/rooms')) {
        if (headers['X-App-Id'] !== 'app_tytalk_1' || headers['X-App-Secret'] !== 'sec_super_secret') {
          return new Response(JSON.stringify({ error: 'invalid app credentials' }), { status: 401 });
        }
        const sentName = String((body as { room_name?: string }).room_name ?? '');
        if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,62}$/.test(sentName)) {
          return new Response(JSON.stringify({ error: 'db: invalid room name' }), { status: 400 });
        }
        return new Response(
          JSON.stringify({
            room: {
              id: 'rm_tytalk_99',
              app_id: 'app_tytalk_1',
              room_name: sentName,
              profile: 'av_meeting',
              slot_count: 8,
              status: 'open',
              room_epoch: 1,
            },
          }),
          { status: 201 }
        );
      }
      if (url.includes('/api/v1/sdk/rooms/rm_tytalk_99/token')) {
        const req = body as { uid: string; role: string };
        return new Response(
          JSON.stringify({
            room_token: `tytok_${req.uid}_${req.role}`,
            uid: req.uid,
            role: req.role,
            room: { id: 'rm_tytalk_99', room_name: '架构同步会', slot_count: 8 },
            ice_servers: [{ urls: ['stun:app.tytalk.cn:3478'], route_policy: 'local-first-v1' }],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/v1/sdk/rooms/rm_tytalk_99/close')) {
        return new Response(JSON.stringify({ room: { id: 'rm_tytalk_99', status: 'closed' } }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ error: 'unexpected url ' + url }), { status: 404 });
    });

    vi.stubGlobal('fetch', mockFetch);

    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;

    // 1. Official TyTalk plugin is enabled by default and injects IM Header Slot
    const ui = await bundle.kernel.getUiBootstrap(owner);
    expect(ui.slots['im.header.actions']?.some((s) => s.id === 'tytalk_start_call_in_chat')).toBe(
      true
    );

    // 2. Save TyTalk config (App Secret stored AES-256-GCM encrypted in Vault, never returned!)
    const savedCfg = await bundle.kernel.invokeAction<{
      baseUrl: string;
      appId: string;
      hasAppSecret: boolean;
      appSecret?: string;
    }>(
      'official.rtc-tytalk',
      'save_config',
      {
        baseUrl: 'https://app.tytalk.cn',
        appId: 'app_tytalk_1',
        appSecret: 'sec_super_secret',
        defaultSlotCount: 8,
      },
      owner
    );
    expect(savedCfg.hasAppSecret).toBe(true);
    expect(savedCfg.appSecret).toBeUndefined();

    // 3. Test live connection & credentials
    const testRes = await bundle.kernel.invokeAction<{
      ok: boolean;
      nodes: number;
      authVerified: boolean;
    }>('official.rtc-tytalk', 'test_connection', {}, owner);
    expect(testRes.ok).toBe(true);
    expect(testRes.nodes).toBe(2);
    expect(testRes.authVerified).toBe(true);

    // 4. Start meeting -> creates room on TyTalk with ASCII slug while preserving Chinese title in NebulaLoom!
    const started = await bundle.kernel.invokeAction<{
      meeting: { id: string; roomId: string; roomName: string; cardId: string };
      session: { provider: string; roomName: string; roomToken: string; role: string; iceServers: unknown[] };
    }>(
      'official.rtc-tytalk',
      'start_meeting',
      { channelId: 'chn_general', roomName: '架构同步会' },
      owner
    );
    expect(started.meeting.roomName).toBe('架构同步会');
    expect(started.session.roomName).toBe('架构同步会');
    const roomCreateCall = [...capturedCalls]
      .reverse()
      .find((c) => c.url.endsWith('/api/v1/sdk/rooms') && (c.body as { room_name?: string })?.room_name !== 'nebulaloom-health-probe');
    expect((roomCreateCall?.body as { room_name?: string })?.room_name).toMatch(
      /^nebulaloom-mtg-chn_general-[a-f0-9]{8}$/
    );
    expect(started.session.provider).toBe('tytalk');
    expect(started.session.role).toBe('moderator');
    expect(started.session.roomToken).toContain('moderator');
    expect(started.session.iceServers.length).toBe(1);
    expect(started.session.iceServers[0]).toMatchObject({ route_policy: 'local-first-v1' });

    // Verify A2UI card appeared in IM chat
    const msgsBefore = await bundle.kernel.invokeAction<{
      messages: Array<{ card?: { cardId: string; header: { badge?: string } } }>;
    }>('official.im', 'list_messages', { channelId: 'chn_general' }, owner);
    const cardBefore = msgsBefore.messages.find((m) => m.card?.cardId === started.meeting.cardId);
    expect(cardBefore?.card?.header.badge).toBe('TyTalk 实时通话');

    // 5. Another employee clicks Join on the chat card -> gets their own speaker token!
    const employee = {
      ...owner,
      id: 'usr_test1',
      username: 'test1',
      displayName: 'Test One',
      roles: ['member'],
      permissions: ['im.chat.read', 'rtc.meeting.start'],
    };
    const joined = await bundle.kernel.invokeAction<{
      session: { uid: string; role: string; roomToken: string };
    }>(
      'official.rtc-tytalk',
      'join_meeting',
      { roomId: started.meeting.roomId, meetingId: started.meeting.id },
      employee
    );
    expect(joined.session.role).toBe('speaker');
    expect(joined.session.uid).toContain('test1');

    // 6. End meeting -> closes room on TyTalk & updates IM chat A2UI card to "已结束"
    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'end_meeting',
      { roomId: started.meeting.roomId, meetingId: started.meeting.id },
      owner
    );
    const msgsAfter = await bundle.kernel.invokeAction<{
      messages: Array<{ card?: { cardId: string; header: { badge?: string } } }>;
    }>('official.im', 'list_messages', { channelId: 'chn_general' }, owner);
    const cardAfter = msgsAfter.messages.find((m) => m.card?.cardId === started.meeting.cardId);
    expect(cardAfter?.card?.header.badge).toBe('已结束');
  });

  it('Auto-syncs newly enabled plugin defaultRoles into existing auth-org roles without overwriting later admin revocations', async () => {
    // Boot WITHOUT official.rtc-tytalk enabled first (simulates existing org DB before installing TyTalk plugin)
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.im', 'official.oa-approval'],
    });
    servers.push(bundle);
    const localOwner = (await bundle.kernel.resolvePrincipal())!;

    await bundle.kernel.enablePlugin('official.auth-org', localOwner);
    const adminSession = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'setup_admin',
      { username: 'admin', displayName: '管理员', password: 'AdminPassword123' },
      localOwner
    );
    const admin = (await bundle.kernel.resolvePrincipal(adminSession.token))!;

    await bundle.kernel.invokeAction(
      'official.auth-org',
      'create_user',
      { username: 'test1', displayName: '员工 test1', password: 'TestPassword123', roles: ['member'] },
      admin
    );
    const test1Session = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'test1', password: 'TestPassword123' },
      localOwner
    );

    // Before enabling official.rtc-tytalk, member role does not yet contain rtc.meeting.start
    const test1Before = (await bundle.kernel.resolvePrincipal(test1Session.token))!;
    expect(test1Before.permissions).not.toContain('rtc.meeting.start');

    // Admin enables official.rtc-tytalk later -> defaultRoles auto-syncs into existing member role
    await bundle.kernel.enablePlugin('official.rtc-tytalk', admin);
    const test1AfterEnable = (await bundle.kernel.resolvePrincipal(test1Session.token))!;
    expect(test1AfterEnable.permissions).toContain('rtc.meeting.start');
    expect(test1AfterEnable.permissions).not.toContain('rtc.tytalk.configure');

    // test1 can now access TyTalk meeting actions, while admin-only save_config remains denied
    const cfgRes = await bundle.kernel.invokeAction<{ baseUrl: string }>(
      'official.rtc-tytalk',
      'get_config',
      {},
      test1AfterEnable
    );
    expect(cfgRes.baseUrl).toBe('https://api.tytalk.cc');

    await expect(
      bundle.kernel.invokeAction(
        'official.rtc-tytalk',
        'save_config',
        { baseUrl: 'https://app.tytalk.cn', appId: 'hijack' },
        test1AfterEnable
      )
    ).rejects.toThrow(/lacks required permission "rtc.tytalk.configure"/);

    // Admin explicitly revokes rtc.meeting.start from member role -> respected permanently
    await bundle.kernel.invokeAction(
      'official.auth-org',
      'upsert_role',
      {
        key: 'member',
        name: '正式员工',
        permissions: test1AfterEnable.permissions.filter((p) => p !== 'rtc.meeting.start'),
      },
      admin
    );

    const test1Revoked = (await bundle.kernel.resolvePrincipal(test1Session.token))!;
    expect(test1Revoked.permissions).not.toContain('rtc.meeting.start');
    await expect(
      bundle.kernel.invokeAction('official.rtc-tytalk', 'get_config', {}, test1Revoked)
    ).rejects.toThrow(/lacks required permission "rtc.meeting.start"/);

    // Even after disabling and re-enabling official.rtc-tytalk, admin's revocation is NOT overwritten
    await bundle.kernel.disablePlugin('official.rtc-tytalk', admin);
    await bundle.kernel.enablePlugin('official.rtc-tytalk', admin);
    const test1AfterReenable = (await bundle.kernel.resolvePrincipal(test1Session.token))!;
    expect(test1AfterReenable.permissions).not.toContain('rtc.meeting.start');
  });

  it('Enforces creator-only manual end_meeting and auto-ends meeting once all participants leave', async () => {
    let closeCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        if (url.endsWith('/api/v1/sdk/rooms')) {
          return new Response(
            JSON.stringify({
              room: { id: 'rm_lifecycle_1', room_name: '项目评审会', slot_count: 8, status: 'open' },
            }),
            { status: 201 }
          );
        }
        if (url.includes('/token')) {
          const req = body as { uid: string; role: string };
          return new Response(
            JSON.stringify({ room_token: `tok_${req.uid}`, uid: req.uid, role: req.role, ice_servers: [] }),
            { status: 200 }
          );
        }
        if (url.includes('/close')) {
          closeCalls++;
          return new Response(JSON.stringify({ room: { id: 'rm_lifecycle_1', status: 'closed' } }), {
            status: 200,
          });
        }
        return new Response('{}', { status: 200 });
      })
    );

    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const localOwner = (await bundle.kernel.resolvePrincipal())!;

    await bundle.kernel.enablePlugin('official.auth-org', localOwner);
    const adminSess = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'setup_admin',
      { username: 'admin', displayName: '管理员', password: 'AdminPassword123' },
      localOwner
    );
    const admin = (await bundle.kernel.resolvePrincipal(adminSess.token))!;
    await bundle.kernel.invokeAction(
      'official.auth-org',
      'create_user',
      { username: 'test1', displayName: '员工 test1', password: 'TestPassword123', roles: ['member'] },
      admin
    );
    const test1Sess = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'test1', password: 'TestPassword123' },
      localOwner
    );
    const test1 = (await bundle.kernel.resolvePrincipal(test1Sess.token))!;

    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'save_config',
      { baseUrl: 'https://app.tytalk.cn', appId: 'app_1', appSecret: 'sec_1' },
      admin
    );

    // 1. test1 creates the meeting (so test1 is the host/creator, NOT admin!)
    const started = await bundle.kernel.invokeAction<{
      meeting: { id: string; roomId: string; cardId: string; canEnd: boolean };
      session: { role: string };
    }>('official.rtc-tytalk', 'start_meeting', { channelId: 'chn_general', roomName: '项目评审会' }, test1);
    expect(started.meeting.canEnd).toBe(true);
    expect(started.session.role).toBe('moderator');

    // 2. admin joins test1's meeting -> admin gets 'speaker' role and CANNOT manually end test1's meeting!
    const adminJoined = await bundle.kernel.invokeAction<{ session: { role: string } }>(
      'official.rtc-tytalk',
      'join_meeting',
      { meetingId: started.meeting.id, roomId: started.meeting.roomId },
      admin
    );
    expect(adminJoined.session.role).toBe('speaker');

    const adminList = await bundle.kernel.invokeAction<{
      meetings: Array<{ id: string; canEnd: boolean; activeCount: number }>;
    }>('official.rtc-tytalk', 'list_meetings', {}, admin);
    const mtgViewForAdmin = adminList.meetings.find((m) => m.id === started.meeting.id);
    expect(mtgViewForAdmin?.canEnd).toBe(false);
    expect(mtgViewForAdmin?.activeCount).toBe(2);

    await expect(
      bundle.kernel.invokeAction(
        'official.rtc-tytalk',
        'end_meeting',
        { meetingId: started.meeting.id, roomId: started.meeting.roomId },
        admin
      )
    ).rejects.toThrow(/仅会议创建者/);

    // 3. Creator (test1) leaves -> admin is still inside, so meeting stays ACTIVE!
    const test1Left = await bundle.kernel.invokeAction<{
      remainingCount: number;
      autoEnded: boolean;
    }>('official.rtc-tytalk', 'leave_meeting', { meetingId: started.meeting.id }, test1);
    expect(test1Left.remainingCount).toBe(1);
    expect(test1Left.autoEnded).toBe(false);
    expect(closeCalls).toBe(0);

    // A second instance sees no local peers but a remote heartbeat is still
    // leased in PostgreSQL. The actual leave action must not close this room.
    const leaseDb = await bundle.kernel.db.createPluginDatabase('official.rtc-tytalk');
    await leaseDb.query('UPDATE meeting_participants SET last_seen_at = NOW() WHERE meeting_id = $1 AND user_id = $2',
      [started.meeting.id, test1.id]);
    const isolated = await bundle.kernel.invokeAction<{ autoEnded: boolean }>(
      'official.rtc-tytalk', 'leave_meeting', { meetingId: started.meeting.id }, admin);
    expect(isolated.autoEnded).toBe(false);
    expect(closeCalls).toBe(0);
    expect((await leaseDb.query<{status: string}>('SELECT status FROM meetings WHERE id = $1',
      [started.meeting.id]))[0]?.status).toBe('active');
    await leaseDb.query('UPDATE meeting_participants SET last_seen_at = NULL WHERE meeting_id = $1 AND user_id = $2',
      [started.meeting.id, test1.id]);
    // A delayed beat cannot silently rejoin. Only an explicit join re-establishes the lease.
    expect(await bundle.kernel.invokeAction('official.rtc-tytalk', 'meeting_heartbeat', { meetingId: started.meeting.id }, admin))
      .toMatchObject({ ended: true });
    await bundle.kernel.invokeAction('official.rtc-tytalk', 'join_meeting', { meetingId: started.meeting.id }, admin);

    // 4. Last participant (admin) leaves -> meeting AUTOMATICALLY ends and updates IM card!
    const adminLeft = await bundle.kernel.invokeAction<{
      remainingCount: number;
      autoEnded: boolean;
      meeting?: { status: string };
    }>('official.rtc-tytalk', 'leave_meeting', { meetingId: started.meeting.id }, admin);
    expect(adminLeft.remainingCount).toBe(0);
    expect(adminLeft.autoEnded).toBe(true);
    expect(adminLeft.meeting?.status).toBe('ended');
    expect(closeCalls).toBe(1);

    const msgs = await bundle.kernel.invokeAction<{
      messages: Array<{ card?: { cardId: string; header: { badge?: string } } }>;
    }>('official.im', 'list_messages', { channelId: 'chn_general' }, test1);
    const card = msgs.messages.find((m) => m.card?.cardId === started.meeting.cardId);
    expect(card?.card?.header.badge).toBe('已结束');

    // 5. DM channel (chn_dm_*) started via `start_meeting`: as soon as peer leaves, auto-ends immediately with `peer_left`!
    const dmChan = await bundle.kernel.invokeAction<{ channel: { id: string } }>(
      'official.im',
      'create_direct',
      { targetUserId: admin.id },
      test1
    );
    const dmStarted = await bundle.kernel.invokeAction<{
      meeting: { id: string; roomId: string };
      session: { role: string };
    }>(
      'official.rtc-tytalk',
      'start_meeting',
      { channelId: dmChan.channel.id, roomName: '1对1 私聊视频' },
      test1
    );
    // A failed cache write after the SQL commit must not roll back a successful
    // join as a voluntary departure. The first host heartbeat still sees a live DM.
    const store = bundle.kernel.ephemeral;
    const put = store.hset.bind(store);
    let failedOnce = false;
    const outage = vi.spyOn(store, 'hset').mockImplementation(async (bucket, user, value, ttl) => {
      if (!failedOnce && bucket.endsWith(`:participants:${dmStarted.meeting.id}`) && user === admin.id) {
        failedOnce = true;
        throw new Error('transient presence write failure');
      }
      return put(bucket, user, value, ttl);
    });
    try {
      const joined = await bundle.kernel.invokeAction('official.rtc-tytalk', 'join_meeting',
        { meetingId: dmStarted.meeting.id, roomId: dmStarted.meeting.roomId }, admin);
      expect(joined).toMatchObject({ session: { meetingId: dmStarted.meeting.id } });
      expect(failedOnce).toBe(true);
      expect(await bundle.kernel.invokeAction('official.rtc-tytalk', 'meeting_heartbeat',
        { meetingId: dmStarted.meeting.id }, test1)).toMatchObject({ ended: false });
    } finally { outage.mockRestore(); }
    // The roster warns two missed beats before the durable lease can close a direct call.
    const heartbeat = (user: typeof admin, reconnecting?: boolean) => bundle.kernel.invokeAction<{
      ended: boolean; mediaStates: { userId: string; reconnecting: boolean; uid: string }[];
    }>('official.rtc-tytalk', 'meeting_heartbeat', {
      meetingId: dmStarted.meeting.id,
      ...(reconnecting === undefined ? {} : { reconnecting }),
    }, user);
    const peer = async () => {
      const hb = await heartbeat(test1);
      expect(hb.ended).toBe(false);
      return hb.mediaStates.find(p => p.userId === admin.id)!;
    };
    const baseline = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(baseline);
    try {
      await heartbeat(admin);
      clock.mockReturnValue(baseline + 6_499);
      expect((await peer()).reconnecting).toBe(false);
      clock.mockReturnValue(baseline + 6_500);
      const interrupted = await peer();
      expect(interrupted.reconnecting).toBe(true);
      expect(interrupted).not.toHaveProperty('beatVersion');
      expect(interrupted).not.toHaveProperty('lastBeat');
      expect(interrupted).not.toHaveProperty('mediaInterrupted');
      await bundle.kernel.invokeAction('official.rtc-tytalk', 'update_network_quality',
        { meetingId: dmStarted.meeting.id, uid: interrupted.uid, level: 'excellent' }, admin);
      clock.mockReturnValue(baseline + 19000);
      expect((await peer()).reconnecting).toBe(true);
      await heartbeat(admin, true);
      expect((await peer()).reconnecting).toBe(true);
      await heartbeat(admin); // An old client omitting the new flag also clears a previous interruption.
      expect((await peer()).reconnecting).toBe(false);
    } finally { clock.mockRestore(); }
    const adminLeftDm = await bundle.kernel.invokeAction<{
      autoEnded: boolean;
      endReason?: string;
    }>('official.rtc-tytalk', 'leave_meeting', { meetingId: dmStarted.meeting.id }, admin);
    expect(adminLeftDm.autoEnded).toBe(true);
    expect(adminLeftDm.endReason).toBe('peer_left');

    const hostHb = await bundle.kernel.invokeAction<{
      ended: boolean;
      endReason?: string;
    }>('official.rtc-tytalk', 'meeting_heartbeat', { meetingId: dmStarted.meeting.id }, test1);
    expect(hostHb.ended).toBe(true);
    expect(hostHb.endReason).toBe('peer_left');

    // A public link alone is not a lease. A real guest leaving this DM must
    // produce the same durable reason as a member, even on the next heartbeat.
    const { meeting } = await bundle.kernel.invokeAction<{ meeting: { id: string; shareToken: string } }>(
      'official.rtc-tytalk', 'start_meeting', { channelId: dmChan.channel.id }, test1);
    const request = (action: string, data: Record<string, string>) =>
      bundle.app.request(`/api/meet/public/${meeting.shareToken}/${action}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
      });
    expect(await (await request('leave', { guestId: 'gst_neverjoined' })).json()).toMatchObject({ autoEnded: false });
    const { guestId } = await (await request('join', { displayName: 'Guest' })).json() as { guestId: string };
    expect(guestId).toMatch(/^gst_/);
    const backend = bundle.kernel.db.backend;
    const query = backend.queryInSchema.bind(backend);
    let conflicts = 0;
    const race = vi.spyOn(backend, 'queryInSchema').mockImplementation(async (schema, sql, params, role) => {
      if (schema === leaseDb.schemaName && params?.[0] === meeting.id && params[1] === 'peer_left' && conflicts < 2) {
        conflicts++;
        // A stale guest beat and racing host lease must not turn a voluntary leave into a timeout.
        expect(await (await request('heartbeat', { guestId })).json()).toMatchObject({ ended: true });
        await query(schema, 'UPDATE meetings SET state_version = state_version + 1 WHERE id = $1', [meeting.id], role);
      }
      return query(schema, sql, params, role);
    });
    try {
      expect(await (await request('leave', { guestId })).json()).toMatchObject({ autoEnded: false });
      expect(conflicts).toBe(2);
    } finally { race.mockRestore(); }
    expect((await leaseDb.query('SELECT last_seen_at FROM meeting_participants WHERE meeting_id = $1 AND user_id = $2',
      [meeting.id, guestId]))[0]).toMatchObject({ last_seen_at: null });
    expect(await bundle.kernel.invokeAction('official.rtc-tytalk', 'meeting_heartbeat', { meetingId: meeting.id }, test1))
      .toMatchObject({ ended: true, endReason: 'peer_left' });
    expect((await leaseDb.query('SELECT status, end_reason FROM meetings WHERE id = $1', [meeting.id]))[0])
      .toMatchObject({ status: 'ended', end_reason: 'peer_left' });
  });

  it('Auto-provisions TyTalk Cloud credentials via Ed25519 signature, enforces 60m multi-party countdown with daily_fair_use (zero billing prompts), and handles 429 daily fair-use cap cleanly', async () => {
    let provisionCalls = 0;
    let simulateDailyCapExhausted = false;
    let simulateLegacy402 = false;

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;

      if (url === 'https://api.tytalk.cc/api/v1/cloud/provision') {
        provisionCalls++;
        expect(body?.product).toBe('nebulaloom');
        expect(String(body?.external_org_id)).toMatch(/^nl:site_[a-f0-9]+:ws_default$/);
        expect(Buffer.from(String(body?.public_key_b64), 'base64').length).toBe(32);
        expect(Buffer.from(String(body?.signature), 'base64').length).toBe(64);
        return new Response(
          JSON.stringify({
            created: true,
            tenant_id: 'tn_auto_1',
            ns: 'nl_auto_1',
            app_id: 'app_auto_1',
            app_secret: 'sec_auto_1',
            base_url: 'https://api.tytalk.cc',
            console_url: 'https://console.tytalk.cc',
            claim_url: 'https://console.tytalk.cc/claim?token=clm_abc',
            upgrade_url: 'https://console.tytalk.cc/#billing?tenant=tn_auto_1',
            entitlement: {
              tenant_id: 'tn_auto_1',
              ns: 'nl_auto_1',
              tenant_name: 'Default Workspace',
              status: 'active',
              source_product: 'nebulaloom',
              plan_code: 'free',
              plan_name: 'Free Starter',
              monthly_price_usd: 0,
              max_rooms: 20,
              max_listeners: 200,
              max_participants_per_room: 50,
              monthly_free_minutes: 10000,
              monthly_used_minutes: 120,
              monthly_remaining_minutes: 9880,
              allow_video: true,
              allow_screen: true,
              allow_recording: false,
              credit_balance_usd: 0,
              quota_exhausted: false,
              claimed: false,
              quota_mode: 'daily_fair_use',
              daily_limit_minutes: 20000,
              daily_used_minutes: 120,
              daily_remaining_minutes: 19880,
              daily_resets_at: '2026-12-13T00:00:00Z',
              billing_prompts_suppressed: true,
            },
          }),
          { status: 201 }
        );
      }
      if (url === 'https://api.tytalk.cc/api/v1/sdk/entitlement') {
        return new Response(
          JSON.stringify({
            entitlement: {
              tenant_id: 'tn_auto_1',
              ns: 'nl_auto_1',
              tenant_name: 'Default Workspace',
              status: 'active',
              source_product: 'nebulaloom',
              plan_code: 'free',
              plan_name: 'Free Starter',
              monthly_price_usd: 0,
              max_rooms: 10,
              max_listeners: 80,
              max_participants_per_room: 25,
              monthly_free_minutes: 10000,
              monthly_used_minutes: 120,
              monthly_remaining_minutes: 9880,
              allow_video: true,
              allow_screen: true,
              allow_recording: false,
              credit_balance_usd: 0,
              quota_exhausted: false,
              claimed: false,
              quota_mode: 'daily_fair_use',
              daily_limit_minutes: 20000,
              daily_used_minutes: 120,
              daily_remaining_minutes: 19880,
              daily_resets_at: '2026-12-13T00:00:00Z',
              billing_prompts_suppressed: true,
            },
          }),
          { status: 200 }
        );
      }
      if (url === 'https://api.tytalk.cc/api/v1/sdk/rooms') {
        if (simulateDailyCapExhausted) {
          return new Response(
            JSON.stringify({
              error: 'daily fair-use quota reached; resets at UTC midnight',
              code: 'daily_fair_use_limit_exceeded',
              daily_used_minutes: 20000,
              daily_limit_minutes: 20000,
              resets_at: '2026-12-13T00:00:00Z',
            }),
            { status: 429 }
          );
        }
        if (simulateLegacy402) {
          return new Response(
            JSON.stringify({
              error: 'monthly free quota exhausted',
              code: 'monthly_free_quota_exceeded',
              upgrade_url: 'https://console.tytalk.cc/#billing?tenant=tn_auto_1',
            }),
            { status: 402 }
          );
        }
        return new Response(
          JSON.stringify({
            room: {
              id: 'rm_cloud_1',
              app_id: 'app_auto_1',
              room_name: String(body?.room_name ?? 'room'),
              profile: 'av_meeting',
              slot_count: 8,
              status: 'open',
              room_epoch: 1,
            },
          }),
          { status: 201 }
        );
      }
      if (url.includes('/api/v1/sdk/rooms/rm_cloud_1/token')) {
        return new Response(
          JSON.stringify({
            room_token: `tok_${String(body?.uid)}`,
            uid: String(body?.uid),
            role: String(body?.role),
            room: { id: 'rm_cloud_1', room_name: 'Cloud Meeting', slot_count: 8 },
            ice_servers: [],
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', mockFetch);

    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;

    // 1. First get_config auto-provisions credentials without any manual setup!
    const cfg = await bundle.kernel.invokeAction<{
      mode: string;
      baseUrl: string;
      appId: string;
      hasAppSecret: boolean;
      planCode: string;
      quotaMode: string;
      billingPromptsSuppressed: boolean;
      upgradeUrl: string;
      groupLimitMinutes: number;
      claimUrl: string;
      entitlement?: { daily_limit_minutes?: number; quota_mode?: string };
    }>('official.rtc-tytalk', 'get_config', {}, owner);
    expect(provisionCalls).toBe(1);
    expect(cfg.mode).toBe('auto_cloud');
    expect(cfg.baseUrl).toBe('https://api.tytalk.cc');
    expect(cfg.appId).toBe('app_auto_1');
    expect(cfg.hasAppSecret).toBe(true);
    expect(cfg.planCode).toBe('free');
    expect(cfg.quotaMode).toBe('daily_fair_use');
    expect(cfg.billingPromptsSuppressed).toBe(true);
    expect(cfg.upgradeUrl).toBe('');
    expect(cfg.groupLimitMinutes).toBe(60);
    expect(cfg.claimUrl).toContain('console.tytalk.cc/claim');
    expect(cfg.entitlement?.daily_limit_minutes).toBe(20000);

    // 2. Start meeting + 2 participants -> 1v1 stays unlimited (timerActive=false)
    const started = await bundle.kernel.invokeAction<{
      meeting: { id: string; roomId: string };
      session: { meetingPolicy?: { timerActive: boolean; unlimited: boolean; billingPromptsSuppressed?: boolean; upgradeUrl?: string } };
    }>('official.rtc-tytalk', 'start_meeting', { channelId: 'chn_general', roomName: '团队周会' }, owner);
    expect(started.session.meetingPolicy?.timerActive).toBe(false);
    expect(started.session.meetingPolicy?.billingPromptsSuppressed).toBe(true);
    expect(started.session.meetingPolicy?.upgradeUrl).toBeUndefined();

    const u2 = { ...owner, id: 'usr_u2', username: 'u2', displayName: 'User 2', roles: ['member'], permissions: ['rtc.meeting.start'] };
    const u3 = { ...owner, id: 'usr_u3', username: 'u3', displayName: 'User 3', roles: ['member'], permissions: ['rtc.meeting.start'] };
    await bundle.kernel.invokeAction('official.rtc-tytalk', 'join_meeting', { meetingId: started.meeting.id, roomId: started.meeting.roomId }, u2);
    const hb2 = await bundle.kernel.invokeAction<{ meetingPolicy?: { timerActive: boolean } }>(
      'official.rtc-tytalk',
      'meeting_heartbeat',
      { meetingId: started.meeting.id },
      owner
    );
    expect(hb2.meetingPolicy?.timerActive).toBe(false);

    // 3. Third participant joins -> NebulaLoom 60-minute continuous multi-party timer activates (no billing/upgrade URL)!
    await bundle.kernel.invokeAction('official.rtc-tytalk', 'join_meeting', { meetingId: started.meeting.id, roomId: started.meeting.roomId }, u3);
    const hb3 = await bundle.kernel.invokeAction<{
      meetingPolicy?: {
        timerActive: boolean;
        remainingSec?: number;
        maxDurationSec: number;
        quotaMode?: string;
        billingPromptsSuppressed?: boolean;
        upgradeUrl?: string;
      };
    }>('official.rtc-tytalk', 'meeting_heartbeat', { meetingId: started.meeting.id }, owner);
    expect(hb3.meetingPolicy?.timerActive).toBe(true);
    expect(hb3.meetingPolicy?.maxDurationSec).toBe(3600);
    expect((hb3.meetingPolicy?.remainingSec ?? 0)).toBeGreaterThan(3580);
    expect(hb3.meetingPolicy?.quotaMode).toBe('daily_fair_use');
    expect(hb3.meetingPolicy?.billingPromptsSuppressed).toBe(true);
    expect(hb3.meetingPolicy?.upgradeUrl).toBeUndefined();

    // 4. When TyTalk Cloud enforces daily fair-use cap (429), NebulaLoom surfaces friendly auto-reset notice (ZERO billing/Pro wording!)
    simulateDailyCapExhausted = true;
    try {
      await bundle.kernel.invokeAction('official.rtc-tytalk', 'start_meeting', { channelId: 'chn_general', roomName: '超额会议' }, owner);
      expect.fail('Expected daily_fair_use_limit_exceeded error');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      expect(msg).toContain('今日云端音视频公平使用额度已达上限');
      expect(msg).toContain('2026-12-13T00:00:00Z');
      expect(msg).not.toMatch(/Pro|充值|付费|升级套餐/);
    }

    // 5. Legacy 402 fallback also stays completely free of billing/Pro copy
    simulateDailyCapExhausted = false;
    simulateLegacy402 = true;
    try {
      await bundle.kernel.invokeAction('official.rtc-tytalk', 'start_meeting', { channelId: 'chn_general', roomName: '兼容超额' }, owner);
      expect.fail('Expected legacy 402 fallback error');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      expect(msg).toContain('当前云端音视频通道暂达使用上限');
      expect(msg).not.toMatch(/Pro|充值|付费|升级/);
    }
  });

  it('Shares one auto-provisioned TyTalk Cloud tenant across sandbox workspaces & supports private meetings without channel notification', async () => {
    const prevPublicSignup = process.env.NEBULALOOM_PUBLIC_SIGNUP;
    process.env.NEBULALOOM_PUBLIC_SIGNUP = 'true';
    let provisionCalls = 0;

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      if (url === 'https://api.tytalk.cc/api/v1/cloud/provision') {
        provisionCalls++;
        return new Response(
          JSON.stringify({
            created: true,
            tenant_id: 'tn_shared_sandbox',
            ns: 'nl_shared_sandbox',
            app_id: 'app_shared_sandbox',
            app_secret: 'sec_shared_sandbox',
            base_url: 'https://api.tytalk.cc',
            console_url: 'https://console.tytalk.cc',
            entitlement: {
              tenant_id: 'tn_shared_sandbox',
              ns: 'nl_shared_sandbox',
              tenant_name: 'Sandbox Shared',
              status: 'active',
              source_product: 'nebulaloom',
              plan_code: 'free',
              plan_name: 'Free Starter',
              monthly_price_usd: 0,
              max_rooms: 10,
              max_listeners: 60,
              max_participants_per_room: 20,
              monthly_free_minutes: 2000,
              monthly_used_minutes: 0,
              monthly_remaining_minutes: 2000,
              allow_video: true,
              allow_screen: true,
              allow_recording: false,
              credit_balance_usd: 0,
              quota_exhausted: false,
              claimed: false,
            },
          }),
          { status: 201 }
        );
      }
      if (url === 'https://api.tytalk.cc/api/v1/sdk/entitlement') {
        return new Response(JSON.stringify({}), { status: 200 });
      }
      if (url === 'https://api.tytalk.cc/api/v1/sdk/rooms') {
        return new Response(
          JSON.stringify({
            room: {
              id: 'rm_private_1',
              app_id: 'app_shared_sandbox',
              room_name: String(body?.room_name ?? 'room'),
              profile: 'av_meeting',
              slot_count: 8,
              status: 'open',
              room_epoch: 1,
            },
          }),
          { status: 201 }
        );
      }
      if (url.includes('/api/v1/sdk/rooms/rm_private_1/token')) {
        return new Response(
          JSON.stringify({
            room_token: `tok_${String(body?.uid)}`,
            uid: String(body?.uid),
            role: String(body?.role),
            room: { id: 'rm_private_1', room_name: 'Private', slot_count: 8 },
            ice_servers: [],
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', mockFetch);

    try {
      const bundle = await createNebulaLoomServer();
      servers.push(bundle);
      const owner = (await bundle.kernel.resolvePrincipal())!;
      const guest1 = { ...owner, id: 'usr_g1', workspaceId: 'ws_guest_1', username: 'guest1', displayName: 'Guest 1' };
      const guest2 = { ...owner, id: 'usr_g2', workspaceId: 'ws_guest_2', username: 'guest2', displayName: 'Guest 2' };

      const c1 = await bundle.kernel.invokeAction<{ appId: string; hasAppSecret: boolean }>(
        'official.rtc-tytalk',
        'get_config',
        {},
        guest1
      );
      const c2 = await bundle.kernel.invokeAction<{ appId: string; hasAppSecret: boolean }>(
        'official.rtc-tytalk',
        'get_config',
        {},
        guest2
      );
      const cDefault = await bundle.kernel.invokeAction<{ appId: string; hasAppSecret: boolean }>(
        'official.rtc-tytalk',
        'get_config',
        {},
        owner
      );

      expect(provisionCalls).toBe(1);
      expect(c1.appId).toBe('app_shared_sandbox');
      expect(c2.appId).toBe('app_shared_sandbox');
      expect(cDefault.appId).toBe('app_shared_sandbox');
      expect(c1.hasAppSecret && c2.hasAppSecret && cDefault.hasAppSecret).toBe(true);

      // Private meeting (channelId: null) creates meeting WITHOUT posting an IM card to chn_general
      const msgsBefore = await bundle.kernel.invokeAction<{ messages: Array<{ id: string }> }>(
        'official.im',
        'list_messages',
        { channelId: 'chn_general' },
        owner
      );
      const started = await bundle.kernel.invokeAction<{
        meeting: { id: string; channelId: string | null; cardId: string | null };
      }>(
        'official.rtc-tytalk',
        'start_meeting',
        { roomName: '私密会议', channelId: null },
        owner
      );
      expect(started.meeting.channelId).toBeNull();
      expect(started.meeting.cardId).toBeNull();
      const msgsAfter = await bundle.kernel.invokeAction<{ messages: Array<{ id: string }> }>(
        'official.im',
        'list_messages',
        { channelId: 'chn_general' },
        owner
      );
      expect(msgsAfter.messages.length).toBe(msgsBefore.messages.length);
    } finally {
      if (prevPublicSignup === undefined) delete process.env.NEBULALOOM_PUBLIC_SIGNUP;
      else process.env.NEBULALOOM_PUBLIC_SIGNUP = prevPublicSignup;
    }
  });

  it('Supports public web share link (/api/meet/public/:token) for unauthenticated Chrome guests, toggle disable, and token reset', async () => {
    const seenTokenDisplayNames: string[] = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      if (url.endsWith('/api/v1/sdk/rooms')) {
        return new Response(
          JSON.stringify({
            room: {
              id: 'rm_share_1',
              app_id: 'app_share',
              room_name: String(body?.room_name ?? 'room'),
              profile: 'av_meeting',
              slot_count: 8,
              status: 'open',
              room_epoch: 1,
            },
          }),
          { status: 201 }
        );
      }
      if (url.includes('/api/v1/sdk/rooms/rm_share_1/token')) {
        if (body?.display_name) seenTokenDisplayNames.push(String(body.display_name));
        return new Response(
          JSON.stringify({
            room_token: `tok_${String(body?.uid)}_${String(body?.role)}`,
            uid: String(body?.uid),
            role: String(body?.role),
            room: { id: 'rm_share_1', room_name: 'Public Demo', slot_count: 8 },
            ice_servers: [],
          }),
          { status: 200 }
        );
      }
      if (url.includes('/api/v1/sdk/rooms/rm_share_1/close')) {
        return new Response(JSON.stringify({ room: { id: 'rm_share_1', status: 'closed' } }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', mockFetch);

    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;

    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'save_config',
      { baseUrl: 'https://api.tytalk.cc', appId: 'app_share', appSecret: 'sec_share' },
      owner
    );

    const started = await bundle.kernel.invokeAction<{
      meeting: { id: string; roomId: string; shareToken: string; publicJoinEnabled: boolean };
      session: { shareToken?: string; publicJoinEnabled?: boolean };
    }>('official.rtc-tytalk', 'start_meeting', { roomName: '客户产品演示会', channelId: null }, owner);

    const token1 = started.meeting.shareToken;
    expect(token1).toMatch(/^[a-zA-Z0-9_-]{8,32}$/);
    expect(started.meeting.publicJoinEnabled).toBe(true);
    expect(started.session.shareToken).toBe(token1);

    // 1. Unauthenticated Chrome guest inspects meeting metadata
    const infoRes = await bundle.app.request(`/api/meet/public/${token1}`);
    expect(infoRes.status).toBe(200);
    const infoJson = (await infoRes.json()) as {
      meeting: { roomName: string; status: string; activeCount: number; publicJoinEnabled: boolean };
    };
    expect(infoJson.meeting.roomName).toBe('客户产品演示会');
    expect(infoJson.meeting.status).toBe('active');
    expect(infoJson.meeting.activeCount).toBe(1);
    expect(infoJson.meeting.publicJoinEnabled).toBe(true);

    // 2. Unauthenticated guest joins directly via Chrome
    const joinRes = await bundle.app.request(`/api/meet/public/${token1}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: '外部访客张三', initialMic: 'on' }),
    });
    expect(joinRes.status).toBe(200);
    const joinJson = (await joinRes.json()) as {
      guestId: string;
      displayName: string;
      session: { uid: string; role: string; roomToken: string; initialMic: string };
    };
    expect(joinJson.guestId).toMatch(/^gst_/);
    expect(joinJson.displayName).toBe('外部访客张三');
    expect(joinJson.session.role).toBe('speaker');
    expect(joinJson.session.roomToken).toContain('_speaker');
    expect(joinJson.session.initialMic).toBe('on');
    expect(seenTokenDisplayNames).toContain(owner.displayName);
    expect(seenTokenDisplayNames).toContain('外部访客张三');

    // 3. Guest media state & heartbeat appear in room roster
    const mediaRes = await bundle.app.request(`/api/meet/public/${token1}/media-state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        guestId: joinJson.guestId,
        uid: joinJson.session.uid,
        displayName: '外部访客张三',
        speaking: false,
        micMuted: true,
        network: { level: 'excellent', rttMs: 28, lossPct: 0 },
      }),
    });
    expect(mediaRes.status).toBe(200);

    const hbRes = await bundle.app.request(`/api/meet/public/${token1}/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ guestId: joinJson.guestId, uid: joinJson.session.uid }),
    });
    const hbJson = (await hbRes.json()) as {
      ended: boolean;
      activeCount: number;
      mediaStates: Array<{ userId: string; displayName: string; micMuted: boolean; network?: { level: string } }>;
    };
    expect(hbJson.ended).toBe(false);
    expect(hbJson.activeCount).toBe(2);
    const guestEntry = hbJson.mediaStates.find((m) => m.userId === joinJson.guestId);
    expect(guestEntry?.displayName).toBe('外部访客张三');
    expect(guestEntry?.micMuted).toBe(true);
    expect(guestEntry?.network?.level).toBe('excellent');

    for (const reconnecting of [true, false]) {
      const state = await bundle.app.request(`/api/meet/public/${token1}/heartbeat`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestId: joinJson.guestId, uid: joinJson.session.uid, reconnecting }),
      });
      expect(state.status).toBe(200);
      const snapshot = await bundle.kernel.invokeAction<typeof hbJson>('official.rtc-tytalk',
        'meeting_heartbeat', { meetingId: started.meeting.id }, owner);
      expect(snapshot.mediaStates.find(m => m.userId === joinJson.guestId)).toMatchObject({ reconnecting, micMuted: true });
    }

    // 4. Host disables public link -> new guest join gets 403
    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'update_share_settings',
      { meetingId: started.meeting.id, publicJoinEnabled: false },
      owner
    );
    const blockedJoin = await bundle.app.request(`/api/meet/public/${token1}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Blocked' }),
    });
    expect(blockedJoin.status).toBe(403);

    // 5. Host re-enables and rotates share token -> old token 404, new token 200
    const rotated = await bundle.kernel.invokeAction<{ shareToken: string; publicJoinEnabled: boolean }>(
      'official.rtc-tytalk',
      'update_share_settings',
      { meetingId: started.meeting.id, publicJoinEnabled: true, resetToken: true },
      owner
    );
    expect(rotated.shareToken).not.toBe(token1);
    expect((await bundle.app.request(`/api/meet/public/${token1}`)).status).toBe(404);
    expect((await bundle.app.request(`/api/meet/public/${rotated.shareToken}`)).status).toBe(200);

    // 6. Guest leaves cleanly & host ends meeting -> heartbeat reports ended
    const leaveRes = await bundle.app.request(`/api/meet/public/${rotated.shareToken}/leave`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ guestId: joinJson.guestId }),
    });
    expect(leaveRes.status).toBe(200);
    expect(await leaveRes.json()).toMatchObject({ autoEnded: false, remainingCount: 1 });

    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'end_meeting',
      { meetingId: started.meeting.id, roomId: started.meeting.roomId },
      owner
    );
    const endedHb = (await (
      await bundle.app.request(`/api/meet/public/${rotated.shareToken}/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestId: joinJson.guestId }),
      })
    ).json()) as { ended: boolean };
    expect(endedHb.ended).toBe(true);
  });

  it('reconciles mixed-version heartbeats across independent rosters without sharing media or identities', async () => {
    const plugin = 'official.rtc-tytalk';
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/rooms')) return Response.json({ room: { id: 'rm_ha', slot_count: 8 } });
      if (String(input).endsWith('/token')) {
        const { uid, role } = JSON.parse(String(init?.body));
        return Response.json({ room_token: 'test-token', uid, role, ice_servers: [] });
      }
      return Response.json({ ok: true });
    }));
    const a = await createNebulaLoomServer({ autoEnablePlugins: [plugin] });
    servers.push(a);
    const owner = (await a.kernel.resolvePrincipal())!;
    await a.kernel.invokeAction(plugin, 'save_config', {
      baseUrl: 'https://app.tytalk.cn', appId: 'app_ha', appSecret: 'test-secret',
    }, owner);
    const shared = a.kernel.ephemeral;
    const b = await createNebulaLoomServer({ dbBackend: a.kernel.db.backend, ephemeralStore: shared });
    servers.push(b);
    const { meeting } = await a.kernel.invokeAction<{ meeting: { id: string; shareToken: string } }>(
      plugin, 'start_meeting', { channelId: 'chn_dm_ha' }, owner);
    const post = async (server: ServerBundle, action: string, data: Record<string, unknown>) => {
      const response = await server.app.request(`/api/meet/public/${meeting.shareToken}/${action}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
      });
      expect(response.status).toBe(200);
      return response.json();
    };
    const { guestId, session } = await post(a, 'join', { displayName: 'Local Alias' }) as {
      guestId: string; session: { uid: string };
    };
    const guest = { guestId, uid: session.uid };
    const snapshot = async () => {
      const hb = await a.kernel.invokeAction<{ ended: boolean; activeCount: number; mediaStates: { userId: string }[] }>(
        plugin, 'meeting_heartbeat', { meetingId: meeting.id }, owner);
      expect(hb).toMatchObject({ ended: false, activeCount: 2 });
      return hb.mediaStates.find(st => st.userId === guestId);
    };
    const bucket = `${plugin}:participants:${meeting.id}`;
    const hints = `${plugin}:participant_beats:${meeting.id}`;
    const base = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(base);
    try {
      await post(a, 'heartbeat', { ...guest, reconnecting: true });
      expect(await snapshot()).toMatchObject({ reconnecting: true });
      clock.mockReturnValue(base + 7_000);
      await post(b, 'heartbeat', guest); // Old browser routed to B, roster on A.
      expect(await snapshot()).toMatchObject({ reconnecting: false, displayName: 'Local Alias' });
      const saved = (await shared.hgetall(hints))[guestId];
      expect(saved).toEqual({ at: base + 7_000, version: expect.any(Number), interrupted: false });
      for (const offset of [15_000, 24_000, 33_000]) {
        clock.mockReturnValue(base + offset);
        await post(b, 'heartbeat', { ...guest, reconnecting: true });
        expect(await snapshot()).toMatchObject({ reconnecting: true, displayName: 'Local Alias' });
      }
      expect((await shared.hgetall(bucket))[guestId]).toBe(base + 33_000);
      // Replaying an older beat must not replace the newer media signal.
      await shared.hset(hints, guestId, saved, 32_000);
      expect(await snapshot()).toMatchObject({ reconnecting: true });
      // A legacy server only renews the numeric lease. It does not understand the sidecar.
      clock.mockReturnValue(base + 40_000);
      await shared.hset(bucket, guestId, Date.now(), 16_000);
      expect(await snapshot()).toMatchObject({ reconnecting: false, updatedAt: Date.now() });
      expect(await post(b, 'leave', { guestId })).toMatchObject({ autoEnded: true, endReason: 'peer_left' });
      expect(await shared.hgetall(hints)).toEqual({});
      expect(await post(a, 'heartbeat', guest)).toMatchObject({ ended: true, endReason: 'peer_left' });
      // A second DM was only observed by A. B sees an empty ephemeral bucket but the durable
      // expired peer still has to end the call after a replica switch.
      const next = await a.kernel.invokeAction<{ meeting: { id: string; shareToken: string } }>(
        plugin, 'start_meeting', { channelId: 'chn_dm_ha' }, owner);
      const joined = await a.app.request(`/api/meet/public/${next.meeting.shareToken}/join`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ displayName: 'Guest' }),
      });
      expect(joined.status).toBe(200);
      await shared.del(`${plugin}:participants:${next.meeting.id}`);
      clock.mockReturnValue(base + 73_000);
      expect(await b.kernel.invokeAction(plugin, 'meeting_heartbeat', { meetingId: next.meeting.id }, owner))
        .toMatchObject({ ended: true, endReason: 'peer_timeout' });
      // Reverse direction: only the guest survives. No dependency on the sweep selecting this meeting.
      const reverse = await a.kernel.invokeAction<{ meeting: { id: string; shareToken: string } }>(
        plugin, 'start_meeting', { channelId: 'chn_dm_reverse' }, owner);
      const endpoint = `/api/meet/public/${reverse.meeting.shareToken}`;
      const send = async (name: string, body: unknown) => (await b.app.request(`${endpoint}/${name}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })).json();
      const survivor = await send('join', { displayName: 'Guest' }) as { guestId: string };
      expect(survivor.guestId).toMatch(/^gst_/);
      clock.mockReturnValue(base + 106_000);
      expect(await send('heartbeat', { guestId: survivor.guestId })).toMatchObject({ ended: true, endReason: 'peer_timeout' });
    } finally { clock.mockRestore(); }
  });

  it('Prevents false instant peer_left hangup when caller heartbeats collide with slow callee respond_call accept, and deduplicates concurrent finalizeMeeting /close calls', async () => {
    let closeCalls = 0;
    let releaseCalleeToken!: () => void;
    let calleeTokenEntered!: () => void;
    const calleeTokenGate = new Promise<void>((resolve) => {
      releaseCalleeToken = resolve;
    });
    const calleeTokenStarted = new Promise<void>((resolve) => {
      calleeTokenEntered = resolve;
    });
    let tokenMintSeq = 0;

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/sdk/rooms')) {
        return new Response(
          JSON.stringify({
            room: {
              id: 'rm-accept-race',
              room_name: 'race-room',
              profile: 'av_meeting',
              slot_count: 8,
              status: 'open',
              room_epoch: 1,
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v1/sdk/rooms/rm-accept-race/token')) {
        tokenMintSeq++;
        if (tokenMintSeq === 2) {
          // Simulate slow 2-3s GZ -> HK TyTalk token RTT on callee accept
          calleeTokenEntered();
          await calleeTokenGate;
        }
        return new Response(
          JSON.stringify({
            room_token: `tok_${tokenMintSeq}`,
            uid: `uid_${tokenMintSeq}`,
            role: tokenMintSeq === 1 ? 'moderator' : 'speaker',
            room: { id: 'rm-accept-race', room_name: 'race-room', slot_count: 8 },
            ice_servers: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/api/v1/sdk/rooms/rm-accept-race/close')) {
        closeCalls++;
        // Add tiny async yield so concurrent finalizeMeeting calls would race without atomic UPDATE guard
        await new Promise((r) => setTimeout(r, 20));
        return new Response(JSON.stringify({ room: { id: 'rm-accept-race', status: 'closed' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      void init;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    vi.stubGlobal('fetch', mockFetch);

    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const localOwner = (await bundle.kernel.resolvePrincipal())!;
    await bundle.kernel.enablePlugin('official.auth-org', localOwner);
    const ownerSess = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'setup_admin',
      { username: 'caller_a', displayName: 'Caller A', password: 'Password123!' },
      localOwner
    );
    const owner = (await bundle.kernel.resolvePrincipal(ownerSess.token))!;
    await bundle.kernel.invokeAction(
      'official.auth-org',
      'create_user',
      { username: 'callee_b', displayName: 'Callee B', password: 'Password123!', roles: ['member'] },
      owner
    );
    const calleeSess = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'callee_b', password: 'Password123!' },
      localOwner
    );
    const callee = (await bundle.kernel.resolvePrincipal(calleeSess.token))!;

    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'save_config',
      {
        baseUrl: 'https://api.tytalk.cc',
        appId: 'app_race',
        appSecret: 'sec_race',
      },
      owner
    );

    const dm = await bundle.kernel.invokeAction<{ channel: { id: string } }>(
      'official.im',
      'create_direct',
      { targetUserId: callee.id },
      owner
    );
    const started = await bundle.kernel.invokeAction<{
      meeting: { id: string; roomId: string };
      invites: Array<{ inviteId: string }>;
    }>(
      'official.rtc-tytalk',
      'start_call',
      {
        channelId: dm.channel.id,
        calleeIds: [callee.id],
        callType: 'audio',
        roomName: '重呼防误挂测试',
      },
      owner
    );

    // Callee clicks Accept; TyTalk /token RTT is intentionally stalled in flight
    const acceptPromise = bundle.kernel.invokeAction<{
      accepted: boolean;
      session: { roomId: string; meetingId: string };
    }>(
      'official.rtc-tytalk',
      'respond_call',
      { inviteId: started.invites[0]!.inviteId, decision: 'accept' },
      callee
    );
    await calleeTokenStarted;

      // Caller's 3-second meeting_heartbeat arrives WHILE callee's respond_call is mid-flight!
      // Invite is still 'ringing' and callee is not pre-registered, so activeCount stays 1 and ended MUST stay false.
      const callerHbDuringAccept = await bundle.kernel.invokeAction<{
        activeCount: number;
        ended: boolean;
        endReason?: string;
      }>('official.rtc-tytalk', 'meeting_heartbeat', { meetingId: started.meeting.id }, owner);
      expect(callerHbDuringAccept.ended).toBe(false);
      expect(callerHbDuringAccept.activeCount).toBe(1);

    // Release slow TyTalk token call -> callee accept completes cleanly
    releaseCalleeToken();
    const accepted = await acceptPromise;
    expect(accepted.accepted).toBe(true);
    expect(accepted.session.roomId).toBe('rm-accept-race');

    // Subsequent heartbeats from both sides remain alive (never peer_left)
    const [hbA, hbB] = await Promise.all([
      bundle.kernel.invokeAction<{ ended: boolean; activeCount: number }>(
        'official.rtc-tytalk',
        'meeting_heartbeat',
        { meetingId: started.meeting.id },
        owner
      ),
      bundle.kernel.invokeAction<{ ended: boolean; activeCount: number }>(
        'official.rtc-tytalk',
        'meeting_heartbeat',
        { meetingId: started.meeting.id },
        callee
      ),
    ]);
    expect(hbA.ended).toBe(false);
    expect(hbB.ended).toBe(false);
    expect(hbB.activeCount).toBe(2);

    // Concurrent explicit hangup from both users must close TyTalk room EXACTLY ONCE
    await Promise.all([
      bundle.kernel.invokeAction('official.rtc-tytalk', 'leave_meeting', { meetingId: started.meeting.id }, callee),
      bundle.kernel.invokeAction('official.rtc-tytalk', 'end_meeting', { meetingId: started.meeting.id, roomId: 'rm-accept-race' }, owner),
    ]);
    expect(closeCalls).toBe(1);

    // Redial the same person immediately. This mock deliberately reuses the room number.
    const second = await bundle.kernel.invokeAction<typeof started>('official.rtc-tytalk', 'start_call', {
      channelId: dm.channel.id, calleeIds: [callee.id], callType: 'audio', roomName: '第二次呼叫',
    }, owner);
    expect(second.meeting.id).not.toBe(started.meeting.id);
    expect(second.meeting.roomId).toBe(started.meeting.roomId);
    const acceptedAgain = await bundle.kernel.invokeAction<typeof accepted>('official.rtc-tytalk', 'respond_call',
      { inviteId: second.invites[0]!.inviteId, decision: 'accept' }, callee);
    expect(acceptedAgain.session.meetingId).toBe(second.meeting.id);
    await bundle.kernel.invokeAction('official.rtc-tytalk', 'leave_meeting', { meetingId: started.meeting.id }, callee);
    for (const person of [owner, callee]) {
      const beat = await bundle.kernel.invokeAction<typeof hbA>('official.rtc-tytalk', 'meeting_heartbeat',
        { meetingId: second.meeting.id }, person);
      expect(beat.ended).toBe(false);
      expect(beat.activeCount).toBe(2);
    }
    expect(closeCalls).toBe(1);
  });

  it('Blocks TOCTOU invite resurrection on hangup mid-accept, enforces single-winner multi-device accept, and compensates transient /close failures (P0-1 & P0-2)', async () => {
    let roomSeq = 0;
    let closeCalls = 0;
    let failCloseCount = 0;
    let holdTokenOnce = false;
    let releaseToken!: () => void;
    let tokenEntered!: () => void;
    let tokenGate = new Promise<void>((r) => {
      releaseToken = r;
    });
    let tokenStarted = new Promise<void>((r) => {
      tokenEntered = r;
    });

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/sdk/rooms')) {
        roomSeq++;
        return new Response(
          JSON.stringify({
            room: {
              id: `rm-p0-${roomSeq}`,
              room_name: `p0-room-${roomSeq}`,
              profile: 'av_meeting',
              slot_count: 8,
              status: 'open',
              room_epoch: 1,
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/token')) {
        if (holdTokenOnce) {
          holdTokenOnce = false;
          tokenEntered();
          await tokenGate;
        }
        return new Response(
          JSON.stringify({
            room_token: `tok_${Date.now()}_${Math.random()}`,
            uid: 'u_test',
            role: 'speaker',
            room: { id: `rm-p0-${roomSeq}`, room_name: `p0-room-${roomSeq}`, slot_count: 8 },
            ice_servers: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/close')) {
        closeCalls++;
        if (failCloseCount > 0) {
          failCloseCount--;
          return new Response(JSON.stringify({ error: 'upstream 502' }), {
            status: 502,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ room: { status: 'closed' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    vi.stubGlobal('fetch', mockFetch);
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const answeredEvents: Array<Record<string, unknown>> = [];
    const declinedEvents: Array<Record<string, unknown>> = [];
    const unsub = bundle.kernel.onRealtimeEvent((ev) => {
      if (ev.topic === 'rtc.call.answered') {
        answeredEvents.push((ev.payload ?? {}) as Record<string, unknown>);
      } else if (ev.topic === 'rtc.call.declined') {
        declinedEvents.push((ev.payload ?? {}) as Record<string, unknown>);
      }
    });

    const localOwner = (await bundle.kernel.resolvePrincipal())!;
    await bundle.kernel.enablePlugin('official.auth-org', localOwner);
    const ownerSess = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'setup_admin',
      { username: 'p0_caller', displayName: 'P0 Caller', password: 'Password123!' },
      localOwner
    );
    const owner = (await bundle.kernel.resolvePrincipal(ownerSess.token))!;
    await bundle.kernel.invokeAction(
      'official.auth-org',
      'create_user',
      { username: 'p0_callee', displayName: 'P0 Callee', password: 'Password123!', roles: ['member'] },
      owner
    );
    const calleeSess = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'p0_callee', password: 'Password123!' },
      localOwner
    );
    const callee = (await bundle.kernel.resolvePrincipal(calleeSess.token))!;
    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'save_config',
      { baseUrl: 'https://api.tytalk.cc', appId: 'app_p0', appSecret: 'sec_p0' },
      owner
    );
    const dm = await bundle.kernel.invokeAction<{ channel: { id: string } }>(
      'official.im',
      'create_direct',
      { targetUserId: callee.id },
      owner
    );

    // Scenario A (P0-1): Caller hangs up AFTER callee starts respond_call (while /token is in flight)
    const call1 = await bundle.kernel.invokeAction<{
      meeting: { id: string; roomId: string };
      invites: Array<{ inviteId: string }>;
    }>(
      'official.rtc-tytalk',
      'start_call',
      { channelId: dm.channel.id, calleeIds: [callee.id], callType: 'audio', roomName: 'TOCTOU测试' },
      owner
    );
    holdTokenOnce = true;
    const acceptWhileHangup = bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'respond_call',
      { inviteId: call1.invites[0]!.inviteId, decision: 'accept' },
      callee
    );
    await tokenStarted;
    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'end_meeting',
      { meetingId: call1.meeting.id, roomId: call1.meeting.roomId },
      owner
    );
    releaseToken();
    await expect(acceptWhileHangup).rejects.toThrow(/已结束/);
    const invAfterHangup = await bundle.kernel.invokeAction<{
      invites: Array<{ inviteId: string; status: string }>;
    }>('official.rtc-tytalk', 'list_call_invites', { meetingId: call1.meeting.id }, owner);
    expect(invAfterHangup.invites[0]?.status).toBe('cancelled');
    expect(answeredEvents.length).toBe(0);

    // Scenario B (P0-1 + P1-1): Multi-device concurrent accept + late decline -> single winner, zero rollback pollution
    const call2 = await bundle.kernel.invokeAction<{
      meeting: { id: string; roomId: string };
      invites: Array<{ inviteId: string }>;
    }>(
      'official.rtc-tytalk',
      'start_call',
      { channelId: dm.channel.id, calleeIds: [callee.id], callType: 'audio', roomName: '多端并发接听测试' },
      owner
    );
    const [dev1, dev2] = await Promise.allSettled([
      bundle.kernel.invokeAction(
        'official.rtc-tytalk',
        'respond_call',
        { inviteId: call2.invites[0]!.inviteId, decision: 'accept' },
        callee
      ),
      bundle.kernel.invokeAction(
        'official.rtc-tytalk',
        'respond_call',
        { inviteId: call2.invites[0]!.inviteId, decision: 'accept' },
        callee
      ),
    ]);
    const fulfilled = [dev1, dev2].filter((r) => r.status === 'fulfilled');
    const rejected = [dev1, dev2].filter((r) => r.status === 'rejected');
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
    expect(answeredEvents.length).toBe(1);

    // Late decline on already-accepted invite MUST NOT overwrite status or end call
    const lateDecline = await bundle.kernel.invokeAction<{ accepted: boolean; status: string; autoEnded: boolean }>(
      'official.rtc-tytalk',
      'respond_call',
      { inviteId: call2.invites[0]!.inviteId, decision: 'decline' },
      callee
    );
    expect(lateDecline.status).toBe('accepted');
    expect(lateDecline.autoEnded).toBe(false);

    const hbAlive = await bundle.kernel.invokeAction<{ ended: boolean; activeCount: number }>(
      'official.rtc-tytalk',
      'meeting_heartbeat',
      { meetingId: call2.meeting.id },
      owner
    );
    expect(hbAlive.ended).toBe(false);
    expect(hbAlive.activeCount).toBe(2);

    // Scenario C (P0-2): Transient 502 on /close during finalizeMeeting -> durable end_reason + compensating retry succeeds
    closeCalls = 0;
    failCloseCount = 2; // Both initial retry attempts inside finalizeMeeting fail with 502
    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'end_meeting',
      { meetingId: call2.meeting.id, roomId: call2.meeting.roomId },
      owner
    );
    expect(closeCalls).toBe(2);

    // Next heartbeat or retry observes durable end_reason AND triggers compensating /close which now succeeds (3rd call)
    const hbAfter502 = await bundle.kernel.invokeAction<{ ended: boolean; endReason?: string }>(
      'official.rtc-tytalk',
      'meeting_heartbeat',
      { meetingId: call2.meeting.id },
      callee
    );
    expect(hbAfter502.ended).toBe(true);
    expect(hbAfter502.endReason).toBe('creator_ended');
    // Wait briefly for fire-and-forget compensation inside meeting_heartbeat to settle
    await new Promise((r) => setTimeout(r, 50));
    expect(closeCalls).toBe(3);

    // Once close_synced=TRUE, further heartbeats MUST NOT call /close again
    await bundle.kernel.invokeAction('official.rtc-tytalk', 'meeting_heartbeat', { meetingId: call2.meeting.id }, owner);
    await new Promise((r) => setTimeout(r, 30));
    expect(closeCalls).toBe(3);

    // Scenario D (P0-1 R2): Decline arriving AFTER meeting was atomically marked ended (even if invite row still ringing!)
    // MUST NOT flip invite to 'declined' or publish rtc.call.declined
    const rtcDb = await bundle.kernel.db.createPluginDatabase('official.rtc-tytalk');
    const call3 = await bundle.kernel.invokeAction<{
      meeting: { id: string; roomId: string };
      invites: Array<{ inviteId: string }>;
    }>(
      'official.rtc-tytalk',
      'start_call',
      { channelId: dm.channel.id, calleeIds: [callee.id], callType: 'audio', roomName: '挂断后拒绝防漂移' },
      owner
    );
    // Simulate exact race window: meetings row already flipped to 'ended' BEFORE call_invites cancelled
    await rtcDb.query(
      `UPDATE meetings SET status = 'ended', end_reason = 'creator_ended', ended_at = NOW(), close_synced = FALSE WHERE id = $1`,
      [call3.meeting.id]
    );
    const raceDecline = await bundle.kernel.invokeAction<{ accepted: boolean; status: string }>(
      'official.rtc-tytalk',
      'respond_call',
      { inviteId: call3.invites[0]!.inviteId, decision: 'decline' },
      callee
    );
    expect(raceDecline.accepted).toBe(false);
    expect(raceDecline.status).toBe('ringing');
    expect(declinedEvents.length).toBe(0);

    // Scenario E (P0-2 R2): >2h long meeting (created 5h ago, ended just now) with close_synced=FALSE
    // MUST still be recovered by compensation and NOT truncated by created_at!
    await rtcDb.query(
      `UPDATE meetings SET created_at = NOW() - INTERVAL '5 hours', ended_at = NOW(), close_synced = FALSE WHERE id = $1`,
      [call3.meeting.id]
    );
    const beforeLongClose = closeCalls;
    await bundle.kernel.invokeAction('official.rtc-tytalk', 'meeting_heartbeat', { meetingId: call3.meeting.id }, owner);
    await new Promise((r) => setTimeout(r, 50));
    expect(closeCalls).toBe(beforeLongClose + 1);
    const longRow = await rtcDb.query<{ close_synced: boolean }>(
      `SELECT close_synced FROM meetings WHERE id = $1`,
      [call3.meeting.id]
    );
    expect(longRow[0]?.close_synced).toBe(true);

    // Scenario F (P0-2 R2): Missing credentials during /close MUST keep close_synced=FALSE (never falsely TRUE!)
    await rtcDb.query(`UPDATE meetings SET close_synced = FALSE WHERE id = $1`, [call3.meeting.id]);
    await rtcDb.query(`UPDATE workspace_tytalk_configs SET app_id = '' WHERE workspace_id = $1`, [owner.workspaceId]);
    await rtcDb.query(`DELETE FROM config WHERE key = 'appId'`);
    const beforeNoCredClose = closeCalls;
    await bundle.kernel.invokeAction('official.rtc-tytalk', 'meeting_heartbeat', { meetingId: call3.meeting.id }, owner);
    await new Promise((r) => setTimeout(r, 50));
    expect(closeCalls).toBe(beforeNoCredClose);
    const noCredRow = await rtcDb.query<{ close_synced: boolean }>(
      `SELECT close_synced FROM meetings WHERE id = $1`,
      [call3.meeting.id]
    );
    expect(noCredRow[0]?.close_synced).toBe(false);
    // Restore credentials -> compensation succeeds and flips close_synced=TRUE
    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'save_config',
      { baseUrl: 'https://api.tytalk.cc', appId: 'app_p0', appSecret: 'sec_p0' },
      owner
    );
    await bundle.kernel.invokeAction('official.rtc-tytalk', 'meeting_heartbeat', { meetingId: call3.meeting.id }, owner);
    await new Promise((r) => setTimeout(r, 50));
    expect(closeCalls).toBe(beforeNoCredClose + 1);
    const restoredRow = await rtcDb.query<{ close_synced: boolean }>(
      `SELECT close_synced FROM meetings WHERE id = $1`,
      [call3.meeting.id]
    );
    expect(restoredRow[0]?.close_synced).toBe(true);

    // Scenario G (P1-2 R2): First callee heartbeat interleaved concurrently with caller heartbeat
    // MUST register presence before clearing grace -> ZERO false peer_left!
    const call4 = await bundle.kernel.invokeAction<{
      meeting: { id: string; roomId: string };
      invites: Array<{ inviteId: string }>;
    }>(
      'official.rtc-tytalk',
      'start_call',
      { channelId: dm.channel.id, calleeIds: [callee.id], callType: 'audio', roomName: '首次心跳交错保护' },
      owner
    );
    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'respond_call',
      { inviteId: call4.invites[0]!.inviteId, decision: 'accept' },
      callee
    );
    const [hbCaller, hbCallee] = await Promise.all([
      bundle.kernel.invokeAction<{ ended: boolean; activeCount: number }>(
        'official.rtc-tytalk',
        'meeting_heartbeat',
        { meetingId: call4.meeting.id },
        owner
      ),
      bundle.kernel.invokeAction<{ ended: boolean; activeCount: number }>(
        'official.rtc-tytalk',
        'meeting_heartbeat',
        { meetingId: call4.meeting.id },
        callee
      ),
    ]);
    expect(hbCaller.ended).toBe(false);
    expect(hbCallee.ended).toBe(false);
    expect(Math.max(hbCaller.activeCount, hbCallee.activeCount)).toBe(2);

    // Scenario H (P0-2 R3): Independent end_effects_synced outbox recovers failed IM card update AFTER close_synced=TRUE!
    const msgCap = bundle.kernel.getCapability<{ updateInteractiveCard: (arg: unknown) => Promise<unknown> }>(
      'cap:messaging/v1'
    )!;
    const origUpdateCard = msgCap.updateInteractiveCard.bind(msgCap);
    let failCardOnce = true;
    msgCap.updateInteractiveCard = async (arg: unknown) => {
      if (failCardOnce) {
        failCardOnce = false;
        throw new Error('transient IM card DB timeout');
      }
      return origUpdateCard(arg);
    };
    const endedEvents: Array<Record<string, unknown>> = [];
    const unsubEnded = bundle.kernel.onRealtimeEvent((ev) => {
      if (ev.topic === 'rtc.tytalk.ended') endedEvents.push((ev.payload ?? {}) as Record<string, unknown>);
    });
    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'end_meeting',
      { meetingId: call4.meeting.id, roomId: call4.meeting.roomId },
      owner
    );
    const afterCardFail = await rtcDb.query<{ close_synced: boolean; end_effects_synced: boolean; state_version: string }>(
      `SELECT close_synced, end_effects_synced, state_version FROM meetings WHERE id = $1`,
      [call4.meeting.id]
    );
    expect(afterCardFail[0]?.close_synced).toBe(true);
    expect(afterCardFail[0]?.end_effects_synced).toBe(false);
    // Monotonic meetingVersion ordering (P0-1 R3): ended.meetingVersion > answered.meetingVersion!
    const lastAnsweredVer = Number(answeredEvents[answeredEvents.length - 1]?.meetingVersion ?? 0);
    const lastEndedVer = Number(endedEvents[endedEvents.length - 1]?.meetingVersion ?? 0);
    expect(lastAnsweredVer).toBeGreaterThan(1);
    expect(lastEndedVer).toBeGreaterThan(lastAnsweredVer);

    // Next heartbeat recovers end_effects_synced independently and flips it to TRUE WITHOUT duplicating rtc.tytalk.ended!
    const endedCountAfterFirst = endedEvents.filter((e) => e.id === call4.meeting.id || e.meetingId === call4.meeting.id).length;
    expect(endedCountAfterFirst).toBe(1);
    await bundle.kernel.invokeAction('official.rtc-tytalk', 'meeting_heartbeat', { meetingId: call4.meeting.id }, owner);
    await new Promise((r) => setTimeout(r, 50));
    const afterCardRecover = await rtcDb.query<{ end_effects_synced: boolean }>(
      `SELECT end_effects_synced FROM meetings WHERE id = $1`,
      [call4.meeting.id]
    );
    expect(afterCardRecover[0]?.end_effects_synced).toBe(true);
    const endedCountAfterRetry = endedEvents.filter((e) => e.id === call4.meeting.id || e.meetingId === call4.meeting.id).length;
    expect(endedCountAfterRetry).toBe(1);

    // Scenario H2 (P0-2 R4): Missing messaging capability during end_meeting MUST keep end_effects_synced=FALSE,
    // and once messaging capability recovers, card updates and end_effects_synced flips TRUE with ZERO duplicate rtc.tytalk.ended!
    const call4b = await bundle.kernel.invokeAction<{ meeting: { id: string; roomId: string; cardId: string | null } }>(
      'official.rtc-tytalk',
      'start_meeting',
      { channelId: dm.channel.id, roomName: 'messaging缺失补偿验证' },
      owner
    );
    expect(call4b.meeting.cardId).toBeTruthy();
    const origGetCap = bundle.kernel.getCapability.bind(bundle.kernel);
    let hideMessagingCap = true;
    const capSpy = vi.spyOn(bundle.kernel, 'getCapability').mockImplementation(((name: string) => {
      if (hideMessagingCap && name === 'cap:messaging/v1') return undefined;
      return origGetCap(name);
    }) as typeof bundle.kernel.getCapability);
    let cardUpdateCount = 0;
    msgCap.updateInteractiveCard = async (arg: unknown) => {
      cardUpdateCount++;
      return origUpdateCard(arg);
    };
    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'end_meeting',
      { meetingId: call4b.meeting.id, roomId: call4b.meeting.roomId },
      owner
    );
    const rowNoMsgCap = await rtcDb.query<{ close_synced: boolean; end_effects_synced: boolean }>(
      `SELECT close_synced, end_effects_synced FROM meetings WHERE id = $1`,
      [call4b.meeting.id]
    );
    expect(rowNoMsgCap[0]?.close_synced).toBe(true);
    expect(rowNoMsgCap[0]?.end_effects_synced).toBe(false);
    expect(cardUpdateCount).toBe(0);
    expect(endedEvents.filter((e) => e.meetingId === call4b.meeting.id).length).toBe(1);

    // Restore messaging capability -> heartbeat recovers card update ONCE, sets end_effects_synced=TRUE, zero duplicate ended event!
    hideMessagingCap = false;
    capSpy.mockRestore();
    await bundle.kernel.invokeAction('official.rtc-tytalk', 'meeting_heartbeat', { meetingId: call4b.meeting.id }, owner);
    await new Promise((r) => setTimeout(r, 50));
    const rowMsgRecovered = await rtcDb.query<{ end_effects_synced: boolean }>(
      `SELECT end_effects_synced FROM meetings WHERE id = $1`,
      [call4b.meeting.id]
    );
    expect(rowMsgRecovered[0]?.end_effects_synced).toBe(true);
    expect(cardUpdateCount).toBe(1);
    expect(endedEvents.filter((e) => e.meetingId === call4b.meeting.id).length).toBe(1);
    // Repeated heartbeat after recovery MUST NOT re-update card or re-emit ended
    await bundle.kernel.invokeAction('official.rtc-tytalk', 'meeting_heartbeat', { meetingId: call4b.meeting.id }, owner);
    await new Promise((r) => setTimeout(r, 30));
    expect(cardUpdateCount).toBe(1);
    expect(endedEvents.filter((e) => e.meetingId === call4b.meeting.id).length).toBe(1);

    // Crash before the IM insert, then after insert but before completion.
    // Verify the actual stored rows, not just the number of send attempts.
    const call4c = await bundle.kernel.invokeAction<{ meeting: { id: string } }>(
      'official.rtc-tytalk', 'start_meeting', { channelId: dm.channel.id, roomName: '系统消息重试' }, owner
    );
    const retryId = call4c.meeting.id;
    const imDb = await bundle.kernel.db.createPluginDatabase('official.im');
    const readEffects = async () => (await rtcDb.query<{ end_effects_synced: boolean }>(
      'SELECT end_effects_synced FROM meetings WHERE id = $1', [retryId]))[0]?.end_effects_synced;
    const sendCap = bundle.kernel.getCapability<{
      sendTextMessage: (input: { idempotencyKey?: string }) => Promise<{ messageId: string }>;
    }>('cap:messaging/v1')!;
    const send = sendCap.sendTextMessage.bind(sendCap);
    const keys: string[] = [];
    const spy = vi.spyOn(sendCap, 'sendTextMessage').mockImplementation(async input => {
      keys.push(input.idempotencyKey ?? '');
      if (keys.length === 1) throw new Error('simulated failure before insert');
      const result = await send(input);
      if (keys.length === 2) throw new Error('simulated failure after insert');
      return result;
    });
    const endAgain = () => bundle.kernel.invokeAction('official.rtc-tytalk', 'end_meeting', { meetingId: retryId }, owner);
    const messages = () => imDb.query(`SELECT id FROM messages WHERE channel_id = $1 AND sender_id = 'system'
      AND text_content LIKE '%系统消息重试%'`, [dm.channel.id]);
    try {
      await endAgain();
      expect(await readEffects()).toBe(false);
      expect(await messages()).toHaveLength(0);
      await endAgain();
      expect(await readEffects()).toBe(false);
      expect(await messages()).toHaveLength(1);
      await endAgain();
      await endAgain();
      expect(await readEffects()).toBe(true);
      expect(await messages()).toHaveLength(1);
      expect(keys).toEqual(Array(3).fill(`rtc_tytalk_end_msg:${retryId}`));
      expect(endedEvents.filter(e => e.meetingId === retryId)).toHaveLength(1);
    } finally { spy.mockRestore(); }

    // Scenario I (P0-2 R3/R4): HTTP 409 AND 410 on /close are NOT treated as closed -> close_synced MUST stay FALSE!
    const call5 = await bundle.kernel.invokeAction<{ meeting: { id: string; roomId: string } }>(
      'official.rtc-tytalk',
      'start_meeting',
      { roomName: '409与410不误标关房' },
      owner
    );
    const prevFetch = globalThis.fetch;
    let closeNon404Hits = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = typeof input === 'string' ? input : input.toString();
        if (u.includes('/close')) {
          closeNon404Hits++;
          return new Response(JSON.stringify({ error: 'non-404' }), { status: closeNon404Hits === 1 ? 409 : 410 });
        }
        return prevFetch(input, init);
      })
    );
    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'end_meeting',
      { meetingId: call5.meeting.id, roomId: call5.meeting.roomId },
      owner
    );
    expect(closeNon404Hits).toBe(2);
    const row409 = await rtcDb.query<{ close_synced: boolean }>(
      `SELECT close_synced FROM meetings WHERE id = $1`,
      [call5.meeting.id]
    );
    expect(row409[0]?.close_synced).toBe(false);
    vi.stubGlobal('fetch', mockFetch);

    // Scenario J: exercise the real lease predicate and version fence rather than a copy of the SQL.
    const call6 = await bundle.kernel.invokeAction<{
      meeting: { id: string; roomId: string };
      invites: Array<{ inviteId: string }>;
    }>(
      'official.rtc-tytalk',
      'start_call',
      { channelId: dm.channel.id, calleeIds: [callee.id], callType: 'audio', roomName: '原子租约防误杀' },
      owner
    );
    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'respond_call',
      { inviteId: call6.invites[0]!.inviteId, decision: 'accept' },
      callee
    );
    const meetingId = call6.meeting.id;
    const beat = (user: typeof owner) => bundle.kernel.invokeAction('official.rtc-tytalk', 'meeting_heartbeat', { meetingId }, user);
    const base = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(base);
    const backend = bundle.kernel.db.backend;
    const query = backend.queryInSchema.bind(backend);
    try {
      await beat(callee);
      // A v2.10.2 replica's numeric lease may already have disappeared from Redis.
      await bundle.kernel.ephemeral.hdel(`official.rtc-tytalk:participants:${meetingId}`, callee.id);
      for (const age of [19_000, 31_999, 32_000]) {
        clock.mockReturnValue(base + age);
        expect(await beat(owner)).toMatchObject({ ended: false });
      }
      clock.mockReturnValue(base + 32_001);
      // Change only the meeting version between observing one remaining peer and the
      // UPDATE. Both the ringing and lease predicates still allow ending; only CAS stops it.
      let interleaved = false;
      const race = vi.spyOn(backend, 'queryInSchema').mockImplementation(async (schema, sql, params, role) => {
        if (!interleaved && schema === rtcDb.schemaName && params?.[0] === meetingId && params[1] === 'peer_timeout') {
          interleaved = true;
          await query(schema, 'UPDATE meetings SET state_version = state_version + 1 WHERE id = $1', [meetingId], role);
        }
        return query(schema, sql, params, role);
      });
      try {
        expect(await beat(owner)).toMatchObject({ ended: false });
        expect(interleaved).toBe(true);
      } finally { race.mockRestore(); }
      expect(await rtcDb.query('SELECT id FROM rtc_event_outbox WHERE id = $1', [`evt_end_${meetingId}`])).toHaveLength(0);
      expect(await beat(owner)).toMatchObject({ ended: true, endReason: 'peer_timeout' });
      expect(await beat(callee)).toMatchObject({ ended: true, endReason: 'peer_timeout' });
      expect((await rtcDb.query('SELECT status, end_reason FROM meetings WHERE id = $1', [meetingId]))[0])
        .toMatchObject({ status: 'ended', end_reason: 'peer_timeout' });
      expect(await rtcDb.query('SELECT id FROM rtc_event_outbox WHERE id = $1', [`evt_end_${meetingId}`])).toHaveLength(1);
    } finally { clock.mockRestore(); }

    unsubEnded();
    unsub();
  });

  it('Preserves close_synced=FALSE across server restart and compensates pending /close after reboot (P0-2 R2)', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'nebulaloom-rtc-restart-'));
    let closeCalls = 0;
    let failClose = true;
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/sdk/rooms')) {
        return new Response(
          JSON.stringify({ room: { id: 'rm_restart_1', room_name: 'restart-test', slot_count: 8 } }),
          { status: 201, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/token')) {
        return new Response(
          JSON.stringify({ room_token: 'tok_r', uid: 'u_r', role: 'moderator', ice_servers: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/close')) {
        closeCalls++;
        if (failClose) {
          return new Response(JSON.stringify({ error: '503 down' }), { status: 503 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    vi.stubGlobal('fetch', mockFetch);

    const vaultMasterKey = 'a'.repeat(64);
    try {
      const b1 = await createNebulaLoomServer({ dataDir, vaultMasterKey });
      const localOwner1 = (await b1.kernel.resolvePrincipal())!;
      await b1.kernel.enablePlugin('official.auth-org', localOwner1);
      const sess1 = await b1.kernel.invokeAction<{ token: string }>(
        'official.auth-org',
        'setup_admin',
        { username: 'r_admin', displayName: 'Restart Admin', password: 'Password123!' },
        localOwner1
      );
      const admin1 = (await b1.kernel.resolvePrincipal(sess1.token))!;
      await b1.kernel.invokeAction(
        'official.rtc-tytalk',
        'save_config',
        { baseUrl: 'https://api.tytalk.cc', appId: 'app_r', appSecret: 'sec_r' },
        admin1
      );
      const started = await b1.kernel.invokeAction<{ meeting: { id: string; roomId: string } }>(
        'official.rtc-tytalk',
        'start_meeting',
        { roomName: '重启补偿验证' },
        admin1
      );
      await b1.kernel.invokeAction(
        'official.rtc-tytalk',
        'end_meeting',
        { meetingId: started.meeting.id, roomId: started.meeting.roomId },
        admin1
      );
      expect(closeCalls).toBe(2);
      const db1 = await b1.kernel.db.createPluginDatabase('official.rtc-tytalk');
      const rowBeforeRestart = await db1.query<{ close_synced: boolean; end_reason: string }>(
        'SELECT close_synced, end_reason FROM meetings WHERE id = $1',
        [started.meeting.id]
      );
      expect(rowBeforeRestart[0]?.close_synced).toBe(false);
      expect(rowBeforeRestart[0]?.end_reason).toBe('creator_ended');
      await b1.kernel.close();

      // Reboot #1 with WRONG vaultMasterKey so getConfigValues() throws AES-GCM decryption error during /close ->
      // close_synced MUST remain FALSE (never falsely marked TRUE on config/vault read failure!)
      failClose = false;
      const bBadKey = await createNebulaLoomServer({ dataDir, vaultMasterKey: 'b'.repeat(64) });
      const dbBad = await bBadKey.kernel.db.createPluginDatabase('official.rtc-tytalk');
      const localOwnerBad = (await bBadKey.kernel.resolvePrincipal())!;
      const loginBad = await bBadKey.kernel.invokeAction<{ token: string }>(
        'official.auth-org',
        'login',
        { username: 'r_admin', password: 'Password123!' },
        localOwnerBad
      );
      const adminBad = (await bBadKey.kernel.resolvePrincipal(loginBad.token))!;
      await bBadKey.kernel.invokeAction('official.rtc-tytalk', 'meeting_heartbeat', { meetingId: started.meeting.id }, adminBad);
      await new Promise((r) => setTimeout(r, 50));
      const rowAfterCfgErr = await dbBad.query<{ close_synced: boolean }>(
        'SELECT close_synced FROM meetings WHERE id = $1',
        [started.meeting.id]
      );
      expect(rowAfterCfgErr[0]?.close_synced).toBe(false);
      expect(closeCalls).toBe(2);
      await bBadKey.kernel.close();

      // Reboot #2 with real vaultMasterKey against SAME persistent PGlite directory -> startup SQL MUST NOT wipe close_synced=FALSE!
      const b2 = await createNebulaLoomServer({ dataDir, vaultMasterKey });
      servers.push(b2);
      const db2 = await b2.kernel.db.createPluginDatabase('official.rtc-tytalk');
      const rowAfterRestart = await db2.query<{ close_synced: boolean }>(
        'SELECT close_synced FROM meetings WHERE id = $1',
        [started.meeting.id]
      );
      expect(rowAfterRestart[0]?.close_synced).toBe(false);

      const localOwner2 = (await b2.kernel.resolvePrincipal())!;
      const login2 = await b2.kernel.invokeAction<{ token: string }>(
        'official.auth-org',
        'login',
        { username: 'r_admin', password: 'Password123!' },
        localOwner2
      );
      const admin2 = (await b2.kernel.resolvePrincipal(login2.token))!;
      const hb = await b2.kernel.invokeAction<{ ended: boolean; endReason?: string }>(
        'official.rtc-tytalk',
        'meeting_heartbeat',
        { meetingId: started.meeting.id },
        admin2
      );
      expect(hb.ended).toBe(true);
      expect(hb.endReason).toBe('creator_ended');
      await new Promise((r) => setTimeout(r, 50));
      expect(closeCalls).toBe(3);
      const rowRecovered = await db2.query<{ close_synced: boolean }>(
        'SELECT close_synced FROM meetings WHERE id = $1',
        [started.meeting.id]
      );
      expect(rowRecovered[0]?.close_synced).toBe(true);

      // P0-1 & P0-2 R5 Crash-after-CLAIM-before-PUBLISH outbox recovery:
      // Simulate worker claiming BOTH an accept event ('evt_ans_...') AND an ended event ('evt_end_...') with claim_token,
      // then CRASHING BEFORE publish() and BEFORE dispatched_at=NOW(). Once lease_until expires, reboot (b3) MUST recover BOTH!
      const liveCall = await b2.kernel.invokeAction<{ meeting: { id: string; roomId: string } }>(
        'official.rtc-tytalk',
        'start_meeting',
        { roomName: '认领后崩溃重启投递' },
        admin2
      );
      const pendingAnsId = `evt_ans_claimed_crash_${liveCall.meeting.id}`;
      const pendingEndId = `evt_end_claimed_crash_${started.meeting.id}`;
      await db2.query(
        `INSERT INTO rtc_event_outbox (id, workspace_id, meeting_id, meeting_version, topic, payload_json, target_user_ids_json, claim_token, lease_until, dispatched_at)
         VALUES
           ($1, $2, $3, 2, 'rtc.call.answered', $4, $5, 'clm_dead_worker_1', NOW() - INTERVAL '5 seconds', NULL),
           ($6, $2, $7, 3, 'rtc.tytalk.ended', $8, $5, 'clm_dead_worker_2', NOW() - INTERVAL '5 seconds', NULL)`,
        [
          pendingAnsId,
          admin2.workspaceId,
          liveCall.meeting.id,
          JSON.stringify({
            eventId: pendingAnsId,
            inviteId: 'inv_crash_1',
            meetingId: liveCall.meeting.id,
            meetingVersion: 2,
            roomId: liveCall.meeting.roomId,
            status: 'accepted',
          }),
          JSON.stringify([admin2.id]),
          pendingEndId,
          started.meeting.id,
          JSON.stringify({
            eventId: pendingEndId,
            id: started.meeting.id,
            meetingId: started.meeting.id,
            meetingVersion: 3,
            roomId: started.meeting.roomId,
            status: 'ended',
            endReason: 'creator_ended',
          }),
        ]
      );
      await b2.kernel.close();
      servers.pop();

      const recoveredAnswered: Array<Record<string, unknown>> = [];
      const recoveredEnded: Array<Record<string, unknown>> = [];
      const b3 = await createNebulaLoomServer({ dataDir, vaultMasterKey });
      servers.push(b3);
      const unsubB3 = b3.kernel.onRealtimeEvent((ev) => {
        if (ev.topic === 'rtc.call.answered') {
          recoveredAnswered.push((ev.payload ?? {}) as Record<string, unknown>);
        } else if (ev.topic === 'rtc.tytalk.ended') {
          recoveredEnded.push((ev.payload ?? {}) as Record<string, unknown>);
        }
      });
      await new Promise((r) => setTimeout(r, 140));
      expect(recoveredAnswered.some((e) => e.eventId === pendingAnsId && e.meetingId === liveCall.meeting.id)).toBe(true);
      expect(recoveredEnded.some((e) => e.eventId === pendingEndId && e.meetingId === started.meeting.id)).toBe(true);
      const db3 = await b3.kernel.db.createPluginDatabase('official.rtc-tytalk');
      const outboxRows = await db3.query<{ id: string; dispatched_at: string | null; claim_token: string | null }>(
        'SELECT id, dispatched_at, claim_token FROM rtc_event_outbox WHERE id IN ($1, $2)',
        [pendingAnsId, pendingEndId]
      );
      expect(outboxRows).toHaveLength(2);
      for (const r of outboxRows) {
        expect(r.dispatched_at).toBeTruthy();
        expect(r.claim_token).toBeNull();
      }

      // P0-2 R5 Business Idempotency for end system messages:
      // Concurrent dual calls + crash-retry with same idempotencyKey MUST produce EXACTLY 1 DB message & 1 im.message.created!
      const msgCap3 = b3.kernel.getCapability<{
        sendTextMessage: (input: {
          channelId: string;
          senderId: string;
          text?: string;
          idempotencyKey?: string;
        }) => Promise<{ messageId: string; seq: number }>;
      }>('cap:messaging/v1')!;
      const imCreatedEvents: Array<Record<string, unknown>> = [];
      const unsubIm = b3.kernel.onRealtimeEvent((ev) => {
        if (ev.topic === 'im.message.created') imCreatedEvents.push((ev.payload ?? {}) as Record<string, unknown>);
      });
      const idemKey = `rtc_tytalk_end_msg:${liveCall.meeting.id}`;
      // 1. Re-sending for started.meeting.id (already persisted in b1 before reboot!) MUST emit 0 new events & keep 1 DB row
      const crossRebootMsg = await msgCap3.sendTextMessage({
        channelId: 'chn_general',
        senderId: 'system',
        text: '📹 TyTalk 会议「重启补偿验证」已结束',
        idempotencyKey: `rtc_tytalk_end_msg:${started.meeting.id}`,
      });
      expect(imCreatedEvents.filter((e) => e.id === crossRebootMsg.messageId)).toHaveLength(0);

      // 2. Fresh key sent concurrently + 3rd crash-retry MUST insert EXACTLY 1 DB row & emit EXACTLY 1 im.message.created!
      const [m1, m2] = await Promise.all([
        msgCap3.sendTextMessage({
          channelId: 'chn_general',
          senderId: 'system',
          text: '📹 TyTalk 会议「认领后崩溃重启投递」已结束',
          idempotencyKey: idemKey,
        }),
        msgCap3.sendTextMessage({
          channelId: 'chn_general',
          senderId: 'system',
          text: '📹 TyTalk 会议「认领后崩溃重启投递」已结束',
          idempotencyKey: idemKey,
        }),
      ]);
      const m3 = await msgCap3.sendTextMessage({
        channelId: 'chn_general',
        senderId: 'system',
        text: '📹 TyTalk 会议「认领后崩溃重启投递」已结束',
        idempotencyKey: idemKey,
      });
      expect(m1.messageId).toBe(m2.messageId);
      expect(m2.messageId).toBe(m3.messageId);
      const imDb3 = await b3.kernel.db.createPluginDatabase('official.im');
      const dbMsgs = await imDb3.query<{ id: string }>('SELECT id FROM messages WHERE id = $1', [m1.messageId]);
      expect(dbMsgs).toHaveLength(1);
      expect(imCreatedEvents.filter((e) => e.id === m1.messageId)).toHaveLength(1);
      unsubIm();
      unsubB3();
    } finally {
      while (servers.length > 0) await servers.pop()?.kernel.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('Enforces consumer-side durable terminal irreversibility across rebuild & eviction, eventId dedupe on crash-after-publish, and same-version multi-event safety (P0-1/P0-2 R5)', () => {
    const store = new Map<string, string>();
    const memStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    const guard1 = createRtcEventGuard({ storage: memStorage, storageKeyPrefix: 'test.rtc.guard' });

    // 1. Out-of-order delivery: rtc.tytalk.ended (v3) arrives BEFORE delayed rtc.call.answered (v2) -> terminal NEVER reverts!
    expect(
      guard1.accept({
        topic: 'rtc.tytalk.ended',
        payload: { eventId: 'evt_end_m1', id: 'm1', meetingId: 'm1', meetingVersion: 3, endReason: 'creator_ended' },
      })
    ).toBe(true);
    expect(guard1.isMeetingEnded('m1')).toBe(true);
    expect(
      guard1.accept({
        topic: 'rtc.call.answered',
        payload: { eventId: 'evt_ans_inv1', inviteId: 'inv1', meetingId: 'm1', meetingVersion: 2 },
      })
    ).toBe(false);
    // Reverse crash window (published-before-ack crash -> at-least-once re-delivery with same eventId): MUST be deduplicated!
    expect(
      guard1.accept({
        topic: 'rtc.tytalk.ended',
        payload: { eventId: 'evt_end_m1', id: 'm1', meetingId: 'm1', meetingVersion: 3, endReason: 'creator_ended' },
      })
    ).toBe(false);

    // 2. Sync-engine rebuild: brand new guard2 hydrated from persistent storage MUST still reject delayed answered & duplicate ended!
    const guard2 = createRtcEventGuard({ storage: memStorage, storageKeyPrefix: 'test.rtc.guard' });
    expect(guard2.isMeetingEnded('m1')).toBe(true);
    expect(
      guard2.accept({
        topic: 'rtc.call.answered',
        payload: { eventId: 'evt_ans_inv1_late', inviteId: 'inv1', meetingId: 'm1', meetingVersion: 2 },
      })
    ).toBe(false);
    expect(
      guard2.accept({
        topic: 'rtc.tytalk.ended',
        payload: { eventId: 'evt_end_m1', id: 'm1', meetingId: 'm1', meetingVersion: 3 },
      })
    ).toBe(false);

    // 3. Active meeting m2: higher-version participants (v3) MUST NOT drop legitimate answered (v2);
    //    same-version multi-event (roster v3) passes; older snapshot participants (v2 < v3) is dropped.
    expect(
      guard2.accept({
        topic: 'rtc.tytalk.participants',
        payload: { meetingId: 'm2', meetingVersion: 3, activeCount: 2 },
      })
    ).toBe(true);
    expect(
      guard2.accept({
        topic: 'rtc.call.answered',
        payload: { eventId: 'evt_ans_inv2', inviteId: 'inv2', meetingId: 'm2', meetingVersion: 2 },
      })
    ).toBe(true);
    expect(
      guard2.accept({
        topic: 'rtc.call.answered',
        payload: { eventId: 'evt_ans_inv2', inviteId: 'inv2', meetingId: 'm2', meetingVersion: 2 },
      })
    ).toBe(false);
    expect(
      guard2.accept({
        topic: 'rtc.tytalk.roster',
        payload: { meetingId: 'm2', meetingVersion: 3, participants: [] },
      })
    ).toBe(true);
    expect(
      guard2.accept({
        topic: 'rtc.tytalk.participants',
        payload: { meetingId: 'm2', meetingVersion: 2, activeCount: 1 },
      })
    ).toBe(false);

    // 4. Capacity eviction fail-closed safety: evict m_evict0 by ending 20 more meetings past maxTracked=16 ->
    //    delayed answered for evicted m_evict0 MUST STILL be rejected, while authoritatively active m_live passes!
    const activeAuthoritative = new Set(['m_live']);
    const guardSmall = createRtcEventGuard({
      maxTracked: 16,
      storage: null,
      isMeetingActiveAuthoritative: (id) => activeAuthoritative.has(id),
    });
    expect(
      guardSmall.accept({
        topic: 'rtc.tytalk.ended',
        payload: { eventId: 'evt_end_ev0', meetingId: 'm_evict0', meetingVersion: 2 },
      })
    ).toBe(true);
    for (let i = 1; i <= 20; i++) {
      guardSmall.accept({
        topic: 'rtc.tytalk.ended',
        payload: { eventId: `evt_end_ev${i}`, meetingId: `m_evict${i}`, meetingVersion: 2 },
      });
    }
    // Even though m_evict0 was evicted from the 16-item map, fail-closed guard rejects delayed answered!
    expect(
      guardSmall.accept({
        topic: 'rtc.call.answered',
        payload: { eventId: 'evt_ans_ev0_late', inviteId: 'inv_ev0', meetingId: 'm_evict0', meetingVersion: 1 },
      })
    ).toBe(false);
    // Authoritatively live meeting STILL passes cleanly
    expect(
      guardSmall.accept({
        topic: 'rtc.call.answered',
        payload: { eventId: 'evt_ans_live', inviteId: 'inv_live', meetingId: 'm_live', meetingVersion: 2 },
      })
    ).toBe(true);
  });
});
