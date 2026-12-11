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
});
