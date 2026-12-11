import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';
import type { OpenClawChannelCapabilityV1 } from '@nebulaloom/plugin-sdk';

describe('Cross-Member Privacy & Data-Scoping Access Control', () => {
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    vi.unstubAllGlobals();
    while (servers.length > 0) await servers.pop()?.kernel.close();
  });

  async function setupMultiUserWorkspace() {
    const bundle = await createNebulaLoomServer({
      dbDataDir: 'memory://',
      autoEnablePlugins: [
        'official.auth-org',
        'official.im',
        'official.rtc-p2p',
        'official.rtc-tytalk',
        'official.openclaw',
        'official.minutes',
        'official.oa-approval',
        'official.integrations',
      ],
    });
    servers.push(bundle);
    const localOwner = (await bundle.kernel.resolvePrincipal())!;

    const adminSetup = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'setup_admin',
      { username: 'admin', displayName: '管理员', password: 'AdminPassword123' },
      localOwner
    );
    const admin = (await bundle.kernel.resolvePrincipal(adminSetup.token))!;

    const createAndLogin = async (username: string, displayName: string) => {
      await bundle.kernel.invokeAction(
        'official.auth-org',
        'create_user',
        { username, displayName, password: 'MemberPassword123', roles: ['member'] },
        admin
      );
      const login = await bundle.kernel.invokeAction<{ token: string }>(
        'official.auth-org',
        'login',
        { username, password: 'MemberPassword123' },
        localOwner
      );
      const principal = (await bundle.kernel.resolvePrincipal(login.token))!;
      return { token: login.token, principal };
    };

    const alice = await createAndLogin('alice', 'Alice');
    const bob = await createAndLogin('bob', 'Bob');
    const charlie = await createAndLogin('charlie', 'Charlie');

    return { bundle, adminToken: adminSetup.token, admin, alice, bob, charlie };
  }

  it('Isolates private Free P2P & TyTalk calls/meetings from uninvited workspace members', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (url.endsWith('/api/v1/sdk/rooms')) {
          const rid = `rm_ty_${Math.random().toString(36).slice(2, 10)}`;
          return new Response(
            JSON.stringify({
              room: {
                id: rid,
                room_name: body.room_name ?? rid,
                profile: 'av_meeting',
                slot_count: 8,
                status: 'open',
              },
            }),
            { status: 201 }
          );
        }
        if (url.includes('/token')) {
          return new Response(
            JSON.stringify({
              room_token: `tok_${String(body.uid ?? 'u')}`,
              uid: String(body.uid ?? 'u'),
              role: String(body.role ?? 'speaker'),
              room: { id: 'rm_ty', room_name: 'Room', slot_count: 8 },
              ice_servers: [],
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      })
    );

    const { bundle, admin, alice, bob, charlie } = await setupMultiUserWorkspace();

    // Configure TyTalk so start_call / start_meeting work deterministically
    await bundle.kernel.invokeAction(
      'official.rtc-tytalk',
      'save_config',
      { baseUrl: 'https://app.tytalk.cn', appId: 'app_priv', appSecret: 'sec_priv' },
      admin
    );

    // Create a private IM group containing ONLY Alice + Bob (NOT Charlie)
    const privGroup = await bundle.kernel.invokeAction<{ channel: { id: string } }>(
      'official.im',
      'create_group',
      { name: 'Alice-Bob 秘密项目组', memberIds: [bob.principal.id] },
      alice.principal
    );

    // --- 1. Free P2P private 1-on-1 call (Alice -> Bob) ---
    const p2pCall = await bundle.kernel.invokeAction<{
      meeting: { id: string; roomId: string };
    }>(
      'official.rtc-p2p',
      'start_call',
      {
        roomName: 'Alice 与 Bob 私密薪酬沟通',
        callType: 'audio',
        calleeIds: [bob.principal.id],
      },
      alice.principal
    );

    // Free P2P meeting in Alice+Bob private group
    const p2pGroupMtg = await bundle.kernel.invokeAction<{
      meeting: { id: string; roomId: string };
    }>(
      'official.rtc-p2p',
      'start_meeting',
      {
        roomName: '秘密项目组会',
        channelId: privGroup.channel.id,
      },
      alice.principal
    );

    // Free P2P meeting in public chn_general (visible to everyone)
    const p2pPublicMtg = await bundle.kernel.invokeAction<{
      meeting: { id: string; roomId: string };
    }>(
      'official.rtc-p2p',
      'start_meeting',
      {
        roomName: '全员大群例会',
        channelId: 'chn_general',
      },
      alice.principal
    );

    const bobP2p = await bundle.kernel.invokeAction<{ meetings: Array<{ id: string }> }>(
      'official.rtc-p2p',
      'list_meetings',
      {},
      bob.principal
    );
    expect(bobP2p.meetings.map((m) => m.id)).toEqual(
      expect.arrayContaining([
        p2pCall.meeting.id,
        p2pGroupMtg.meeting.id,
        p2pPublicMtg.meeting.id,
      ])
    );

    const charlieP2p = await bundle.kernel.invokeAction<{ meetings: Array<{ id: string }> }>(
      'official.rtc-p2p',
      'list_meetings',
      {},
      charlie.principal
    );
    const charlieP2pIds = charlieP2p.meetings.map((m) => m.id);
    expect(charlieP2pIds).not.toContain(p2pCall.meeting.id);
    expect(charlieP2pIds).not.toContain(p2pGroupMtg.meeting.id);
    expect(charlieP2pIds).toContain(p2pPublicMtg.meeting.id);

    // Charlie cannot inspect share info or hijack Alice-Bob private call / private group room
    await expect(
      bundle.kernel.invokeAction(
        'official.rtc-p2p',
        'get_share_info',
        { meetingId: p2pCall.meeting.id },
        charlie.principal
      )
    ).rejects.toThrow(/无权/);
    await expect(
      bundle.kernel.invokeAction(
        'official.rtc-p2p',
        'join_meeting',
        { meetingId: p2pCall.meeting.id },
        charlie.principal
      )
    ).rejects.toThrow(/无权/);
    await expect(
      bundle.kernel.invokeAction(
        'official.rtc-p2p',
        'join_meeting',
        { meetingId: p2pGroupMtg.meeting.id },
        charlie.principal
      )
    ).rejects.toThrow(/无权/);

    // --- 2. TyTalk private 1-on-1 call (Alice -> Bob) ---
    const tyCall = await bundle.kernel.invokeAction<{
      meeting: { id: string; roomId: string };
    }>(
      'official.rtc-tytalk',
      'start_call',
      {
        channelId: null,
        roomName: 'Alice 与 Bob TyTalk 私聊语音',
        callType: 'audio',
        calleeIds: [bob.principal.id],
      },
      alice.principal
    );

    const bobTy = await bundle.kernel.invokeAction<{ meetings: Array<{ id: string }> }>(
      'official.rtc-tytalk',
      'list_meetings',
      {},
      bob.principal
    );
    expect(bobTy.meetings.map((m) => m.id)).toContain(tyCall.meeting.id);

    const charlieTy = await bundle.kernel.invokeAction<{ meetings: Array<{ id: string }> }>(
      'official.rtc-tytalk',
      'list_meetings',
      {},
      charlie.principal
    );
    expect(charlieTy.meetings.map((m) => m.id)).not.toContain(tyCall.meeting.id);

    await expect(
      bundle.kernel.invokeAction(
        'official.rtc-tytalk',
        'get_share_info',
        { meetingId: tyCall.meeting.id },
        charlie.principal
      )
    ).rejects.toThrow(/无权/);
    await expect(
      bundle.kernel.invokeAction(
        'official.rtc-tytalk',
        'list_call_invites',
        { meetingId: tyCall.meeting.id },
        charlie.principal
      )
    ).rejects.toThrow(/无权/);
    await expect(
      bundle.kernel.invokeAction(
        'official.rtc-tytalk',
        'list_meeting_files',
        { meetingId: tyCall.meeting.id },
        charlie.principal
      )
    ).rejects.toThrow(/无权/);
    await expect(
      bundle.kernel.invokeAction(
        'official.rtc-tytalk',
        'join_meeting',
        { meetingId: tyCall.meeting.id, roomId: tyCall.meeting.roomId },
        charlie.principal
      )
    ).rejects.toThrow(/无权/);
  });

  it('Redacts OpenClaw bridge logs, hides them from non-managers, and isolates private DM telemetry', async () => {
    const { bundle, admin, alice, bob } = await setupMultiUserWorkspace();

    // Admin creates an OpenClaw bot and attaches a live stream
    const createdBot = await bundle.kernel.invokeAction<{ bot: { id: string; name: string } }>(
      'official.openclaw',
      'create_bot',
      { name: '龙虾助手', handle: 'lobster', description: 'AI Bot' },
      admin
    );
    const botId = createdBot.bot.id;

    // Put the bot into a private group of Alice + Bot (Bob is NOT in this group)
    const privBotGroup = await bundle.kernel.invokeAction<{ channel: { id: string } }>(
      'official.im',
      'create_group',
      { name: 'Alice 专属机器人群', memberIds: [botId] },
      alice.principal
    );

    const openclawCap = bundle.kernel.getCapability<OpenClawChannelCapabilityV1>('cap:openclaw/v1')!;
    const detach = openclawCap.attachChannelStream(botId, () => {});
    try {
      // Alice opens private DM with the OpenClaw bot and sends a secret message
      const aliceDm = await bundle.kernel.invokeAction<{ channel: { id: string } }>(
        'official.im',
        'create_direct',
        { targetUserId: botId },
        alice.principal
      );
      await bundle.kernel.invokeAction(
        'official.im',
        'send_message',
        {
          channelId: aliceDm.channel.id,
          text: '机密底价 188 万，绝对不要让别人看到',
        },
        alice.principal
      );
      await openclawCap.sendBotMessage(botId, {
        channelId: aliceDm.channel.id,
        text: '好的，已记住 188 万机密底价',
      });

      // Admin also triggers a message in chn_general (shared)
      await bundle.kernel.invokeAction(
        'official.im',
        'send_message',
        {
          channelId: 'chn_general',
          text: '@lobster 群里测试一下状态',
        },
        admin
      );

      // Inject a simulated legacy pre-fix row containing raw chat text into openclaw_events
      const openclawDb = await bundle.kernel.db.createPluginDatabase('official.openclaw');
      await openclawDb.query(
        `INSERT INTO openclaw_events (id, workspace_id, bot_id, bot_name, direction, channel_id, ok, status_code, latency_ms, summary)
         VALUES ($1, $2, $3, $4, 'to_openclaw_stream', 'chn_general', TRUE, 200, 12, 'Alice: 历史未脱敏敏感聊天 999 万')`,
        ['oclev_legacy_1', admin.workspaceId, botId, '龙虾助手']
      );

      // 1. Non-manager Bob sees ZERO bridge logs AND does NOT see Alice's private bot group in joinedGroups
      const bobList = await bundle.kernel.invokeAction<{
        bots: Array<{ id: string; joinedGroups: Array<{ id: string; name: string }> }>;
        events: Array<{ channelId: string; summary: string }>;
        canManage: boolean;
      }>('official.openclaw', 'list_bots', {}, bob.principal);
      expect(bobList.canManage).toBe(false);
      expect(bobList.events).toEqual([]);
      const bobBot = bobList.bots.find((b) => b.id === botId)!;
      expect(bobBot.joinedGroups.map((g) => g.id)).not.toContain(privBotGroup.channel.id);

      // 2. Even Admin (manager) NEVER sees Alice's private DM channel events, and NEVER sees raw chat text (new or legacy)
      const adminList = await bundle.kernel.invokeAction<{
        events: Array<{ id: string; channelId: string; summary: string }>;
        canManage: boolean;
      }>('official.openclaw', 'list_bots', {}, admin);
      expect(adminList.canManage).toBe(true);
      expect(adminList.events.some((e) => e.channelId === aliceDm.channel.id)).toBe(false);
      const serializedSummaries = adminList.events.map((e) => e.summary).join('\n');
      expect(serializedSummaries).not.toContain('188 万');
      expect(serializedSummaries).not.toContain('999 万');
      expect(serializedSummaries).not.toContain('群里测试一下状态');
      const legacyEvt = adminList.events.find((e) => e.id === 'oclev_legacy_1');
      expect(legacyEvt?.summary).toContain('历史正文已脱敏');
    } finally {
      detach();
    }
  });

  it('Enforces privacy isolation across Meeting Minutes, OA Approvals, Uploaded File Lists, and Integration Logs', async () => {
    const { bundle, admin, alice, bob } = await setupMultiUserWorkspace();

    // --- 1. Meeting Minutes ---
    const alicePrivMin = await bundle.kernel.invokeAction<{ minute: { id: string } }>(
      'official.minutes',
      'create_minute',
      {
        title: '高管期权分配机密纪要',
        transcriptText: 'Alice: 期权池扩容方案仅限内部讨论',
        channelId: null,
      },
      alice.principal
    );
    const sharedMin = await bundle.kernel.invokeAction<{ minute: { id: string } }>(
      'official.minutes',
      'create_minute',
      {
        title: '全员周会公开纪要',
        transcriptText: 'Alice: 本周发布新版本',
        channelId: 'chn_general',
      },
      alice.principal
    );

    const bobMinutes = await bundle.kernel.invokeAction<{ minutes: Array<{ id: string }> }>(
      'official.minutes',
      'list_minutes',
      {},
      bob.principal
    );
    expect(bobMinutes.minutes.map((m) => m.id)).not.toContain(alicePrivMin.minute.id);
    expect(bobMinutes.minutes.map((m) => m.id)).toContain(sharedMin.minute.id);

    await expect(
      bundle.kernel.invokeAction(
        'official.minutes',
        'get_minute',
        { minuteId: alicePrivMin.minute.id },
        bob.principal
      )
    ).rejects.toThrow(/无权/);

    const bobSearchRes = await bundle.app.request(
      `/api/search?q=${encodeURIComponent('期权分配机密')}`,
      { headers: { Authorization: `Bearer ${bob.token}` } }
    );
    const bobSearchJson = (await bobSearchRes.json()) as { results: Array<{ id: string }> };
    expect(bobSearchJson.results.some((r) => r.id === `minute:${alicePrivMin.minute.id}`)).toBe(false);

    const aliceSearchRes = await bundle.app.request(
      `/api/search?q=${encodeURIComponent('期权分配机密')}`,
      { headers: { Authorization: `Bearer ${alice.token}` } }
    );
    const aliceSearchJson = (await aliceSearchRes.json()) as { results: Array<{ id: string }> };
    expect(aliceSearchJson.results.some((r) => r.id === `minute:${alicePrivMin.minute.id}`)).toBe(true);

    // --- 2. OA Approvals ---
    const aliceApproval = await bundle.kernel.invokeAction<{ approval: { id: string } }>(
      'official.oa-approval',
      'create_approval',
      {
        type: 'expense',
        title: 'Alice 个人医疗补贴报销',
        amount: 3200,
        reason: '体检报销',
        channelId: null,
      },
      alice.principal
    );

    const bobApprovals = await bundle.kernel.invokeAction<{ approvals: Array<{ id: string }> }>(
      'official.oa-approval',
      'list_approvals',
      {},
      bob.principal
    );
    expect(bobApprovals.approvals.map((a) => a.id)).not.toContain(aliceApproval.approval.id);

    const aliceApprovals = await bundle.kernel.invokeAction<{ approvals: Array<{ id: string }> }>(
      'official.oa-approval',
      'list_approvals',
      {},
      alice.principal
    );
    expect(aliceApprovals.approvals.map((a) => a.id)).toContain(aliceApproval.approval.id);

    // Approver/Admin CAN still review Alice's approval
    const adminApprovals = await bundle.kernel.invokeAction<{ approvals: Array<{ id: string }> }>(
      'official.oa-approval',
      'list_approvals',
      {},
      admin
    );
    expect(adminApprovals.approvals.map((a) => a.id)).toContain(aliceApproval.approval.id);

    // --- 3. Storage File Listing (`GET /api/storage/files`) ---
    const uploadRes = await bundle.app.request('/api/storage/upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${alice.token}`,
      },
      body: JSON.stringify({
        filename: 'alice-private-salary.pdf',
        mimeType: 'application/pdf',
        dataBase64: Buffer.from('%PDF-1.4 confidential').toString('base64'),
      }),
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as { file: { id: string } };

    const aliceFilesRes = await bundle.app.request('/api/storage/files', {
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    const aliceFiles = (await aliceFilesRes.json()) as { files: Array<{ id: string }> };
    expect(aliceFiles.files.map((f) => f.id)).toContain(uploaded.file.id);

    const bobFilesRes = await bundle.app.request('/api/storage/files', {
      headers: { Authorization: `Bearer ${bob.token}` },
    });
    const bobFiles = (await bobFilesRes.json()) as { files: Array<{ id: string }> };
    expect(bobFiles.files.map((f) => f.id)).not.toContain(uploaded.file.id);

    // --- 4. Integrations Delivery Logs ---
    const integDb = await bundle.kernel.db.createPluginDatabase('official.integrations');
    await integDb.query(
      `INSERT INTO delivery_logs (id, workspace_id, direction, target_id, target_name, event_topic, status_code, ok, latency_ms, summary)
       VALUES ('dlog_priv_1', $1, 'outbound', 'wh_priv_1', 'ERP Hook', 'im.message.created', 200, TRUE, 35, 'delivered')`,
      [admin.workspaceId]
    );
    const bobReadOnlyViewer = {
      ...bob.principal,
      permissions: [...bob.principal.permissions, 'integrations.read'],
    };
    const bobInteg = await bundle.kernel.invokeAction<{ logs: unknown[]; canManage: boolean }>(
      'official.integrations',
      'list_overview',
      {},
      bobReadOnlyViewer
    );
    expect(bobInteg.canManage).toBe(false);
    expect(bobInteg.logs).toEqual([]);

    const adminInteg = await bundle.kernel.invokeAction<{ logs: Array<{ id: string }>; canManage: boolean }>(
      'official.integrations',
      'list_overview',
      {},
      admin
    );
    expect(adminInteg.canManage).toBe(true);
    expect(adminInteg.logs.some((l) => l.id === 'dlog_priv_1')).toBe(true);
  });
});
