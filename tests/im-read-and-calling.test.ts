import { describe, expect, it } from 'vitest';
import type { RealtimeEvent } from '@nebulaloom/protocol';
import { createNebulaLoomServer } from '@nebulaloom/server';

async function invokeAs(
  app: Awaited<ReturnType<typeof createNebulaLoomServer>>['app'],
  token: string,
  pluginId: string,
  action: string,
  payload: Record<string, unknown> = {}
) {
  const res = await app.request(`/api/plugins/${pluginId}/actions/${action}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as { ok?: boolean; result?: Record<string, unknown>; error?: string };
  return { status: res.status, json };
}

describe('Admin-Configurable IM Read/Unread Receipts & Multi-Party Calling with Mid-Call Invite Ringing', () => {
  it('tracks DM & group read/unread receipts in real time and enforces admin-only read-receipt policy', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im'],
    });
    const events: RealtimeEvent[] = [];
    const unsub = bundle.kernel.onRealtimeEvent((ev) => events.push(ev));

    try {
      // 1. Setup admin, alice, and bob
      const adminSetup = await bundle.app.request('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', displayName: '管理员', password: 'Password123!' }),
      });
      const adminSession = (
        (await adminSetup.json()) as { session: { token: string; principal: { id: string } } }
      ).session;

      const createAlice = await invokeAs(
        bundle.app,
        adminSession.token,
        'official.auth-org',
        'create_user',
        { username: 'alice', displayName: '林晓月', password: 'Password123!', roles: ['member'] }
      );
      expect(createAlice.status).toBe(200);
      const aliceId = (createAlice.json.result as { user: { id: string } }).user.id;

      const createBob = await invokeAs(
        bundle.app,
        adminSession.token,
        'official.auth-org',
        'create_user',
        { username: 'bob', displayName: '周明远', password: 'Password123!', roles: ['member'] }
      );
      expect(createBob.status).toBe(200);
      const bobId = (createBob.json.result as { user: { id: string } }).user.id;

      const login = async (username: string) => {
        const res = await bundle.app.request('/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username, password: 'Password123!' }),
        });
        return ((await res.json()) as { session: { token: string } }).session.token;
      };
      const aliceToken = await login('alice');
      const bobToken = await login('bob');

      // 2. Alice opens DM with Bob and sends a message
      const dmRes = await invokeAs(bundle.app, aliceToken, 'official.im', 'create_direct', {
        targetUserId: bobId,
      });
      const dmId = (dmRes.json.result as { channel: { id: string } }).channel.id;

      const sendDm = await invokeAs(bundle.app, aliceToken, 'official.im', 'send_message', {
        channelId: dmId,
        text: '下午三点评审客户端方案',
      });
      expect(sendDm.status).toBe(200);
      const dmMsgId = String((sendDm.json.result as { messageId: string }).messageId);

      // Before Bob reads: Alice sees unreadCount=1, Bob sees channel unreadCount=1
      const aliceMsgsBefore = await invokeAs(bundle.app, aliceToken, 'official.im', 'list_messages', {
        channelId: dmId,
      });
      const dmMsgBefore = (
        aliceMsgsBefore.json.result as {
          messages: Array<{ id: string; readReceipt?: { readCount: number; unreadCount: number } }>;
        }
      ).messages.find((m) => m.id === dmMsgId);
      expect(dmMsgBefore?.readReceipt?.readCount).toBe(0);
      expect(dmMsgBefore?.readReceipt?.unreadCount).toBe(1);

      const bobChannelsBefore = await invokeAs(bundle.app, bobToken, 'official.im', 'list_channels');
      const bobDmBefore = (
        bobChannelsBefore.json.result as {
          channels: Array<{ id: string; unreadCount: number }>;
          totalUnreadCount: number;
        }
      ).channels.find((c) => c.id === dmId);
      expect(bobDmBefore?.unreadCount).toBe(1);

      // Bob marks DM read -> realtime event fires & Alice sees readCount=1, unreadCount=0
      const markRead = await invokeAs(bundle.app, bobToken, 'official.im', 'mark_channel_read', {
        channelId: dmId,
      });
      expect(markRead.status).toBe(200);
      expect((markRead.json.result as { markedCount: number }).markedCount).toBe(1);
      expect(events.some((e) => e.topic === 'im.messages.read')).toBe(true);

      const aliceMsgsAfter = await invokeAs(bundle.app, aliceToken, 'official.im', 'list_messages', {
        channelId: dmId,
      });
      const dmMsgAfter = (
        aliceMsgsAfter.json.result as {
          messages: Array<{ id: string; readReceipt?: { readCount: number; unreadCount: number } }>;
        }
      ).messages.find((m) => m.id === dmMsgId);
      expect(dmMsgAfter?.readReceipt?.readCount).toBe(1);
      expect(dmMsgAfter?.readReceipt?.unreadCount).toBe(0);

      // 3. Group read/unread tracking with member detail breakdown
      const grpRes = await invokeAs(bundle.app, aliceToken, 'official.im', 'create_group', {
        name: '客户端发布小组',
        memberIds: [bobId, adminSession.principal.id],
      });
      const grpId = (grpRes.json.result as { channel: { id: string } }).channel.id;
      const sendGrp = await invokeAs(bundle.app, aliceToken, 'official.im', 'send_message', {
        channelId: grpId,
        text: '请确认新 Logo 效果',
      });
      const grpMsgId = String((sendGrp.json.result as { messageId: string }).messageId);

      // Bob reads, Admin has not read yet
      await invokeAs(bundle.app, bobToken, 'official.im', 'mark_channel_read', { channelId: grpId });
      const detailRes = await invokeAs(
        bundle.app,
        aliceToken,
        'official.im',
        'get_message_read_status',
        { messageId: grpMsgId }
      );
      const detail = detailRes.json.result as {
        enabled: boolean;
        showDetail: boolean;
        readCount: number;
        unreadCount: number;
        readBy: Array<{ userId: string }>;
        unreadBy: Array<{ userId: string }>;
      };
      expect(detail.enabled).toBe(true);
      expect(detail.showDetail).toBe(true);
      expect(detail.readCount).toBe(1);
      expect(detail.unreadCount).toBe(1);
      expect(detail.readBy.map((u) => u.userId)).toEqual([bobId]);
      expect(detail.unreadBy.map((u) => u.userId)).toEqual([adminSession.principal.id]);

      // 4. Non-admin member cannot change read-receipt policy
      const forbiddenCfg = await invokeAs(
        bundle.app,
        aliceToken,
        'official.im',
        'update_im_settings',
        { readReceiptsEnabled: false }
      );
      expect(forbiddenCfg.status).toBe(403);

      // 5. Admin disables group member detail while keeping read counts
      const hideDetailCfg = await invokeAs(
        bundle.app,
        adminSession.token,
        'official.im',
        'update_im_settings',
        { readReceiptsEnabled: true, showGroupReadDetail: false }
      );
      expect(hideDetailCfg.status).toBe(200);
      const memberHiddenDetail = await invokeAs(
        bundle.app,
        aliceToken,
        'official.im',
        'get_message_read_status',
        { messageId: grpMsgId }
      );
      expect((memberHiddenDetail.json.result as { showDetail: boolean; readBy: unknown[] }).showDetail).toBe(false);
      expect((memberHiddenDetail.json.result as { readBy: unknown[] }).readBy).toEqual([]);

      // 6. Admin disables readReceiptsEnabled entirely -> messages omit readReceipt
      const disableCfg = await invokeAs(
        bundle.app,
        adminSession.token,
        'official.im',
        'update_im_settings',
        { readReceiptsEnabled: false }
      );
      expect(disableCfg.status).toBe(200);
      const msgsDisabled = await invokeAs(bundle.app, aliceToken, 'official.im', 'list_messages', {
        channelId: grpId,
      });
      const disabledMsg = (
        msgsDisabled.json.result as { messages: Array<{ id: string; readReceipt?: unknown }> }
      ).messages.find((m) => m.id === grpMsgId);
      expect(disabledMsg?.readReceipt).toBeUndefined();
      expect(aliceId).toBeTruthy();
    } finally {
      unsub();
      await bundle.kernel.close();
    }
  });

  it('supports 1-on-1 & group calling, incoming call ringing, accept/decline, mid-call invite ringing, and auto-cancel on end', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('https://mock-tytalk.local')) {
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        if (url.endsWith('/api/v1/sdk/rooms')) {
          const sentName = String(body.room_name ?? '');
          if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,62}$/.test(sentName)) {
            return new Response(JSON.stringify({ error: 'db: invalid room name' }), {
              status: 400,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response(
            JSON.stringify({
              room: {
                id: 'rm_call_001',
                app_id: 'app-demo',
                room_name: sentName,
                profile: 'av_meeting',
                slot_count: 8,
                status: 'active',
                room_epoch: 1,
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith('/token')) {
          return new Response(
            JSON.stringify({
              room_token: `tok_${String(body.uid ?? 'user')}`,
              uid: String(body.uid ?? 'user'),
              role: String(body.role ?? 'speaker'),
              room: {
                id: 'rm_call_001',
                app_id: 'app-demo',
                room_name: 'Call',
                profile: 'av_meeting',
                slot_count: 8,
                status: 'active',
                room_epoch: 1,
              },
              ice_servers: [],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith('/close')) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
      }
      return origFetch(input, init);
    }) as typeof fetch;

    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im', 'official.rtc-tytalk'],
    });
    const events: RealtimeEvent[] = [];
    const unsub = bundle.kernel.onRealtimeEvent((ev) => events.push(ev));

    try {
      const adminSetup = await bundle.app.request('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', displayName: '张总', password: 'Password123!' }),
      });
      const adminSession = (
        (await adminSetup.json()) as { session: { token: string; principal: { id: string } } }
      ).session;

      await invokeAs(bundle.app, adminSession.token, 'official.rtc-tytalk', 'save_config', {
        baseUrl: 'https://mock-tytalk.local',
        appId: 'app-demo',
        appSecret: 'sec-demo',
      });

      const mkUser = async (username: string, displayName: string) => {
        const c = await invokeAs(bundle.app, adminSession.token, 'official.auth-org', 'create_user', {
          username,
          displayName,
          password: 'Password123!',
          roles: ['member'],
        });
        const id = (c.json.result as { user: { id: string } }).user.id;
        const l = await bundle.app.request('/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username, password: 'Password123!' }),
        });
        const token = ((await l.json()) as { session: { token: string } }).session.token;
        return { id, token };
      };

      const alice = await mkUser('alice', '林晓月');
      const bob = await mkUser('bob', '周明远');
      const carol = await mkUser('carol', '陈思琪');
      const dave = await mkUser('dave', '林远');

      // 1. Alice starts a 1-on-1 voice call ringing Bob
      const dm = await invokeAs(bundle.app, alice.token, 'official.im', 'create_direct', {
        targetUserId: bob.id,
      });
      const dmId = (dm.json.result as { channel: { id: string } }).channel.id;

      const startCall = await invokeAs(bundle.app, alice.token, 'official.rtc-tytalk', 'start_call', {
        channelId: dmId,
        calleeIds: [bob.id],
        callType: 'audio',
        roomName: '与 周明远 的语音通话',
      });
      expect(startCall.status).toBe(200);
      const startResult = startCall.json.result as {
        meeting: { id: string; roomName: string; callType: string; mode: string };
        session: {
          roomName: string;
          callType: string;
          mode: string;
          joinSource?: string;
          initialMic?: string;
          initialCamera?: string;
          uid: string;
        };
        invites: Array<{ inviteId: string; calleeId: string; roomName: string; status: string }>;
      };
      expect(startResult.meeting.roomName).toBe('与 周明远 的语音通话');
      expect(startResult.session.roomName).toBe('与 周明远 的语音通话');
      expect(startResult.session.joinSource).toBe('caller');
      expect(startResult.session.initialMic).toBe('on');
      expect(startResult.session.initialCamera).toBe('off');
      expect(startResult.invites[0]?.roomName).toBe('与 周明远 的语音通话');
      expect(startResult.meeting.callType).toBe('audio');
      expect(startResult.meeting.mode).toBe('call');
      expect(startResult.invites).toHaveLength(1);
      expect(startResult.invites[0]?.calleeId).toBe(bob.id);
      expect(startResult.invites[0]?.status).toBe('ringing');

      // Bob receives targeted rtc.call.incoming event AND sees it via list_pending_incoming_calls
      expect(
        events.some(
          (e) =>
            e.topic === 'rtc.call.incoming' &&
            e.targetUserIds?.includes(bob.id) &&
            (e.payload as { meetingId?: string }).meetingId === startResult.meeting.id
        )
      ).toBe(true);

      const pendingBob = await invokeAs(
        bundle.app,
        bob.token,
        'official.rtc-tytalk',
        'list_pending_incoming_calls'
      );
      expect((pendingBob.json.result as { invites: unknown[] }).invites).toHaveLength(1);

      // 2. Bob accepts the call -> gets audio session with initialMic='on' (callee always unmuted on accept!)
      const acceptBob = await invokeAs(bundle.app, bob.token, 'official.rtc-tytalk', 'respond_call', {
        inviteId: startResult.invites[0]!.inviteId,
        decision: 'accept',
      });
      expect(acceptBob.status).toBe(200);
      const acceptBobRes = acceptBob.json.result as {
        accepted: boolean;
        session?: {
          roomToken: string;
          uid: string;
          joinSource?: string;
          initialMic?: string;
          initialCamera?: string;
        };
      };
      expect(acceptBobRes.accepted).toBe(true);
      expect(acceptBobRes.session?.roomToken).toContain('tok_');
      expect(acceptBobRes.session?.joinSource).toBe('callee_accept');
      expect(acceptBobRes.session?.initialMic).toBe('on');
      expect(acceptBobRes.session?.initialCamera).toBe('off');

      // Real-time media state sync: Bob reports unmuted, Alice sees it in heartbeat & WS event
      const mediaSync = await invokeAs(
        bundle.app,
        bob.token,
        'official.rtc-tytalk',
        'update_media_state',
        {
          meetingId: startResult.meeting.id,
          uid: acceptBobRes.session!.uid,
          speaking: true,
          micMuted: false,
        }
      );
      expect(mediaSync.status).toBe(200);
      expect(
        events.some(
          (e) =>
            e.topic === 'rtc.tytalk.media_state' &&
            (e.payload as { meetingId?: string; state?: { uid?: string; micMuted?: boolean } })
              .meetingId === startResult.meeting.id &&
            (e.payload as { state?: { micMuted?: boolean } }).state?.micMuted === false
        )
      ).toBe(true);

      // Shared group meeting policy: manual join from chat card MUST start muted (`initialMic: 'off'`),
      // while accepting an invite into that same group meeting MUST start unmuted (`initialMic: 'on'`)!
      const sharedMtg = await invokeAs(
        bundle.app,
        alice.token,
        'official.rtc-tytalk',
        'start_meeting',
        { channelId: 'chn_general', roomName: '群例会' }
      );
      expect(sharedMtg.status).toBe(200);
      const sharedMtgRes = sharedMtg.json.result as {
        meeting: { id: string; roomId: string };
        session: { joinSource?: string; initialMic?: string; initialCamera?: string };
      };
      expect(sharedMtgRes.session.joinSource).toBe('meeting_host');
      expect(sharedMtgRes.session.initialMic).toBe('off');

      const carolManualJoin = await invokeAs(
        bundle.app,
        carol.token,
        'official.rtc-tytalk',
        'join_meeting',
        { meetingId: sharedMtgRes.meeting.id, roomId: sharedMtgRes.meeting.roomId }
      );
      expect(carolManualJoin.status).toBe(200);
      const carolSession = (
        carolManualJoin.json.result as {
          session: {
            joinSource?: string;
            initialMic?: string;
            initialCamera?: string;
            initialParticipants?: Array<{ userId: string; displayName: string; micMuted: boolean }>;
          };
        }
      ).session;
      expect(carolSession.joinSource).toBe('manual_join');
      expect(carolSession.initialMic).toBe('off');
      expect(carolSession.initialCamera).toBe('off');
      // Authoritative roster immediately includes BOTH host (Alice) and muted joiner (Carol)!
      expect(carolSession.initialParticipants?.some((p) => p.userId === alice.id)).toBe(true);
      expect(
        carolSession.initialParticipants?.some((p) => p.userId === carol.id && p.micMuted === true)
      ).toBe(true);
      // Host immediately received rtc.tytalk.roster broadcast with Carol even though Carol is muted!
      expect(
        events.some(
          (e) =>
            e.topic === 'rtc.tytalk.roster' &&
            (e.payload as { meetingId?: string; participants?: Array<{ userId: string }> })
              .meetingId === sharedMtgRes.meeting.id &&
            (
              e.payload as { participants?: Array<{ userId: string; micMuted: boolean }> }
            ).participants?.some((p) => p.userId === carol.id && p.micMuted === true)
        )
      ).toBe(true);

      const ringInMeeting = await invokeAs(
        bundle.app,
        alice.token,
        'official.rtc-tytalk',
        'invite_to_call',
        { meetingId: sharedMtgRes.meeting.id, calleeIds: [bob.id, dave.id] }
      );
      // Bob is already in the original call. Dave can still join this meeting.
      expect(ringInMeeting.json.result).toMatchObject({ busyUserIds: [bob.id], invites: [{ calleeId: dave.id }] });
      expect(events.filter(e => e.topic === 'rtc.call.incoming' && e.targetUserIds?.includes(bob.id))).toHaveLength(1);
      const daveMeetingInv = (
        ringInMeeting.json.result as { invites: Array<{ inviteId: string }> }
      ).invites[0]!;
      const daveAcceptInMeeting = await invokeAs(
        bundle.app,
        dave.token,
        'official.rtc-tytalk',
        'respond_call',
        { inviteId: daveMeetingInv.inviteId, decision: 'accept' }
      );
      const daveMeetingSession = (
        daveAcceptInMeeting.json.result as {
          session: { joinSource?: string; initialMic?: string; initialCamera?: string };
        }
      ).session;
      expect(daveMeetingSession.joinSource).toBe('callee_accept');
      expect(daveMeetingSession.initialMic).toBe('on');
      expect(daveMeetingSession.initialCamera).toBe('off');
      await invokeAs(bundle.app, alice.token, 'official.rtc-tytalk', 'end_meeting', {
        meetingId: sharedMtgRes.meeting.id,
      });

      // 3. Mid-call: Bob invites BOTH Admin and Carol into the ongoing call!
      const midInvite = await invokeAs(
        bundle.app,
        bob.token,
        'official.rtc-tytalk',
        'invite_to_call',
        {
          meetingId: startResult.meeting.id,
          calleeIds: [adminSession.principal.id, carol.id],
        }
      );
      expect(midInvite.status).toBe(200);
      const midInvites = (
        midInvite.json.result as { invites: Array<{ inviteId: string; calleeId: string }> }
      ).invites;
      expect(midInvites).toHaveLength(2);

      // 4. Admin declines -> invite marked declined
      const adminInv = midInvites.find((i) => i.calleeId === adminSession.principal.id)!;
      const declineAdmin = await invokeAs(
        bundle.app,
        adminSession.token,
        'official.rtc-tytalk',
        'respond_call',
        { inviteId: adminInv.inviteId, decision: 'decline' }
      );
      expect(declineAdmin.status).toBe(200);
      expect((declineAdmin.json.result as { status: string }).status).toBe('declined');
      expect(events.some((e) => e.topic === 'rtc.call.declined')).toBe(true);

      // 5. While Carol is still ringing, Alice (creator) ends the call -> Carol's invite auto-cancels!
      const endRes = await invokeAs(bundle.app, alice.token, 'official.rtc-tytalk', 'end_meeting', {
        meetingId: startResult.meeting.id,
      });
      expect(endRes.status).toBe(200);
      expect(
        events.some(
          (e) =>
            e.topic === 'rtc.call.cancelled' &&
            (e.payload as { calleeId?: string }).calleeId === carol.id
        )
      ).toBe(true);

      const invitesAfterEnd = await invokeAs(
        bundle.app,
        alice.token,
        'official.rtc-tytalk',
        'list_call_invites',
        { meetingId: startResult.meeting.id }
      );
      const carolInvAfter = (
        invitesAfterEnd.json.result as { invites: Array<{ calleeId: string; status: string }> }
      ).invites.find((i) => i.calleeId === carol.id);
      expect(carolInvAfter?.status).toBe('cancelled');

      // 6. Direct 1-on-1 call: when peer leaves (`leave_meeting`), call auto-ends immediately (`peer_left`)
      //    so the remaining caller never stays stuck alone on Android/Desktop!
      const dmCall2 = await invokeAs(bundle.app, alice.token, 'official.rtc-tytalk', 'start_call', {
        channelId: dmId,
        calleeIds: [bob.id],
        callType: 'audio',
        roomName: '与 周明远 的语音通话',
      });
      const dm2 = dmCall2.json.result as {
        meeting: { id: string; cardId?: string };
        invites: Array<{ inviteId: string }>;
      };
      // Snapshot the channel's latest seq while the call card is still ACTIVE
      const beforeEndList = await invokeAs(bundle.app, alice.token, 'official.im', 'list_messages', {
        channelId: dmId,
      });
      const beforeEndRes = beforeEndList.json.result as {
        latestSeq: number;
        serverNow: string;
        messages: Array<{ id: string; card?: { cardId: string; header: { badge?: string }; blocks: Array<{ type: string }> } }>;
      };
      const activeCardBefore = beforeEndRes.messages.find((m) => m.card?.cardId === dm2.meeting.cardId);
      expect(activeCardBefore?.card?.blocks.some((b) => b.type === 'actions')).toBe(true);

      await invokeAs(bundle.app, bob.token, 'official.rtc-tytalk', 'respond_call', {
        inviteId: dm2.invites[0]!.inviteId,
        decision: 'accept',
      });
      const bobLeaves = await invokeAs(bundle.app, bob.token, 'official.rtc-tytalk', 'leave_meeting', {
        meetingId: dm2.meeting.id,
      });
      expect(bobLeaves.status).toBe(200);
      expect((bobLeaves.json.result as { autoEnded?: boolean; endReason?: string }).autoEnded).toBe(true);
      expect((bobLeaves.json.result as { endReason?: string }).endReason).toBe('peer_left');
      expect(
        events.some(
          (e) =>
            e.topic === 'rtc.tytalk.ended' &&
            (e.payload as { id?: string; endReason?: string; updatedCard?: { header?: { badge?: string } } }).id ===
              dm2.meeting.id &&
            (e.payload as { endReason?: string }).endReason === 'peer_left' &&
            (e.payload as { updatedCard?: { header?: { badge?: string } } }).updatedCard?.header?.badge === '已结束'
        )
      ).toBe(true);

      // Incremental `afterSeq` sync MUST return the mutated ended card in `updatedMessages`
      // so IndexedDB-cached clients never stay stuck showing "加入语音通话"!
      const deltaAfterEnd = await invokeAs(bundle.app, alice.token, 'official.im', 'list_messages', {
        channelId: dmId,
        afterSeq: beforeEndRes.latestSeq,
        updatedSince: beforeEndRes.serverNow,
      });
      const deltaRes = deltaAfterEnd.json.result as {
        messages: Array<{ text?: string }>;
        updatedMessages?: Array<{
          card?: { cardId: string; header: { badge?: string }; blocks: Array<{ type: string }> };
        }>;
      };
      const healedCard = deltaRes.updatedMessages?.find((m) => m.card?.cardId === dm2.meeting.cardId);
      expect(healedCard?.card?.header.badge).toBe('已结束');
      expect(healedCard?.card?.blocks.some((b) => b.type === 'actions')).toBe(false);
      const aliceHb2 = await invokeAs(
        bundle.app,
        alice.token,
        'official.rtc-tytalk',
        'meeting_heartbeat',
        { meetingId: dm2.meeting.id }
      );
      expect((aliceHb2.json.result as { ended: boolean; endReason?: string }).ended).toBe(true);
      expect((aliceHb2.json.result as { endReason?: string }).endReason).toBe('peer_left');

      // 7. Direct 1-on-1 call: when peer declines (`respond_call: decline`), call auto-ends (`call_declined`)
      const dmCall3 = await invokeAs(bundle.app, alice.token, 'official.rtc-tytalk', 'start_call', {
        channelId: dmId,
        calleeIds: [bob.id],
        callType: 'video',
        roomName: '与 周明远 的视频通话',
      });
      const dm3 = dmCall3.json.result as {
        meeting: { id: string };
        invites: Array<{ inviteId: string }>;
      };
      const bobDeclines = await invokeAs(bundle.app, bob.token, 'official.rtc-tytalk', 'respond_call', {
        inviteId: dm3.invites[0]!.inviteId,
        decision: 'decline',
      });
      expect(bobDeclines.status).toBe(200);
      expect((bobDeclines.json.result as { autoEnded?: boolean }).autoEnded).toBe(true);
      const aliceHb3 = await invokeAs(
        bundle.app,
        alice.token,
        'official.rtc-tytalk',
        'meeting_heartbeat',
        { meetingId: dm3.meeting.id }
      );
      expect((aliceHb3.json.result as { ended: boolean; endReason?: string }).ended).toBe(true);
      expect((aliceHb3.json.result as { endReason?: string }).endReason).toBe('call_declined');
    } finally {
      globalThis.fetch = origFetch;
      unsub();
      await bundle.kernel.close();
    }
  });
});
