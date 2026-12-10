import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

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
            ice_servers: [{ urls: ['stun:app.tytalk.cn:3478'] }],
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
    expect(cfgRes.baseUrl).toBe('https://app.tytalk.cn');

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
    const dmStarted = await bundle.kernel.invokeAction<{
      meeting: { id: string; roomId: string };
      session: { role: string };
    }>(
      'official.rtc-tytalk',
      'start_meeting',
      { channelId: 'chn_dm_test1_admin', roomName: '1对1 私聊视频' },
      test1
    );
    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'join_meeting',
      { meetingId: dmStarted.meeting.id, roomId: dmStarted.meeting.roomId },
      admin
    );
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
  });
});
