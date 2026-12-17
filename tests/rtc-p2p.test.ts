import { afterEach, describe, expect, it } from 'vitest';
import {
  buildResourceUri,
  type RtcCapabilityV1,
  type RealtimeEvent,
} from '@nebulaloom/protocol';
import { createNebulaLoomServer } from '@nebulaloom/server';

async function jsonReq<T = unknown>(
  app: { request: (input: string, init?: RequestInit) => Response | Promise<Response> },
  path: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await app.request(path, {
    method: options.method ?? (options.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data: data as T };
}

describe('Zero-Dependency Free WebRTC P2P Plugin (official.rtc-p2p) & Multi-Provider cap:rtc/v1', () => {
  let activeClose: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (activeClose) {
      await activeClose();
      activeClose = null;
    }
  });

  it('coexists with TyTalk on cap:rtc/v1, delivers unicast WebRTC signals, enforces ACL, auto-ends 1v1 calls, and encrypts TURN secrets', async () => {
    const { app, kernel } = await createNebulaLoomServer({
      dbDataDir: 'memory://',
      autoEnablePlugins: [
        'official.auth-org',
        'official.im',
        'official.rtc-p2p',
        'official.rtc-tytalk',
      ],
      allowPublicRegistration: true,
      useWorkerThreadsForUntrusted: false,
    });
    activeClose = () => kernel.close();

    // 1. Verify cap:rtc/v1 multi-provider priority (official.rtc-p2p priority 60 > official.rtc-tytalk priority 50)
    const rtcProviders = kernel.listCapabilityProviders('cap:rtc/v1');
    expect(rtcProviders.length).toBeGreaterThanOrEqual(2);
    expect(rtcProviders[0]?.pluginId).toBe('official.rtc-p2p');
    expect(rtcProviders[0]?.priority).toBe(60);
    expect(rtcProviders.some((p) => p.pluginId === 'official.rtc-tytalk')).toBe(true);

    const defaultRtc = kernel.getCapability<RtcCapabilityV1>('cap:rtc/v1');
    expect(defaultRtc?.providerId).toBe('official.rtc-p2p');
    expect(defaultRtc?.supportsP2P).toBe(true);

    // 2. Initialize admin + create two colleagues (Alice & Bob) + Outsider (Eve) in ws_default
    const localOwner = (await kernel.resolvePrincipal())!;
    const setupRes = await kernel.invokeAction<{ token: string; principal: { id: string } }>(
      'official.auth-org',
      'setup_admin',
      { username: 'admin', password: 'Password123!', displayName: 'Admin' },
      localOwner
    );
    const adminToken = setupRes.token;

    const createAlice = await jsonReq<{ result: { user: { id: string } } }>(
      app,
      '/api/plugins/official.auth-org/actions/create_user',
      {
        token: adminToken,
        body: {
          username: 'alice',
          password: 'Password123!',
          displayName: 'Alice',
          roles: ['member'],
        },
      }
    );
    expect(createAlice.status).toBe(200);
    const aliceId = createAlice.data.result.user.id;

    const createBob = await jsonReq<{ result: { user: { id: string } } }>(
      app,
      '/api/plugins/official.auth-org/actions/create_user',
      {
        token: adminToken,
        body: {
          username: 'bob',
          password: 'Password123!',
          displayName: 'Bob',
          roles: ['member'],
        },
      }
    );
    expect(createBob.status).toBe(200);
    const bobId = createBob.data.result.user.id;

    const createEve = await jsonReq<{ result: { user: { id: string } } }>(
      app,
      '/api/plugins/official.auth-org/actions/create_user',
      {
        token: adminToken,
        body: {
          username: 'eve',
          password: 'Password123!',
          displayName: 'Eve',
          roles: ['member'],
        },
      }
    );
    expect(createEve.status).toBe(200);

    const aliceLogin = await kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'alice', password: 'Password123!' },
      localOwner
    );
    const bobLogin = await kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'bob', password: 'Password123!' },
      localOwner
    );
    const eveLogin = await kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'eve', password: 'Password123!' },
      localOwner
    );
    const aliceToken = aliceLogin.token;
    const bobToken = bobLogin.token;
    const eveToken = eveLogin.token;

    // Verify /api/bootstrap exposes rtcProviders cleanly
    const bootRes = await jsonReq<{ rtcProviders?: Array<{ pluginId: string }> }>(
      app,
      '/api/bootstrap',
      { token: aliceToken }
    );
    expect(bootRes.status).toBe(200);
    expect(bootRes.data.rtcProviders?.[0]?.pluginId).toBe('official.rtc-p2p');

    // Capture kernel realtime events to verify unicast signaling & ephemeral flag
    const capturedEvents: RealtimeEvent[] = [];
    const unsub = kernel.onRealtimeEvent((ev) => capturedEvents.push(ev));

    // 3. Alice starts a 1-on-1 free P2P video call to Bob in chn_general
    const callRes = await jsonReq<{
      result: {
        meeting: { id: string; status: string };
        session: {
          meetingId: string;
          initialMic: string;
          initialCamera: string;
          iceServers: Array<{ urls: string }>;
          peers: Array<{ userId: string }>;
        };
        invites: Array<{ inviteId: string; calleeId: string; providerPluginId: string }>;
      };
    }>(app, '/api/plugins/official.rtc-p2p/actions/start_call', {
      token: aliceToken,
      body: {
        channelId: 'chn_general',
        calleeIds: [bobId],
        callType: 'video',
        roomName: '与 Bob 的免费视频通话',
      },
    });
    expect(callRes.status).toBe(200);
    const meetingId = callRes.data.result.meeting.id;
    expect(callRes.data.result.session.initialMic).toBe('on');
    expect(callRes.data.result.session.initialCamera).toBe('on');
    expect(callRes.data.result.session.iceServers.length).toBeGreaterThanOrEqual(4);
    expect(callRes.data.result.invites).toHaveLength(1);
    expect(callRes.data.result.invites[0]?.providerPluginId).toBe('official.rtc-p2p');

    // Verify Protocol v2 EntityPreview & EntityLink for the new P2P meeting
    const meetingUri = buildResourceUri({
      workspaceId: 'ws_default',
      pluginId: 'official.rtc-p2p',
      entityType: 'meeting',
      entityId: meetingId,
    });
    const previewRes = await jsonReq<{ preview: { title: string; badge?: string } | null }>(
      app,
      `/api/interop/preview?uri=${encodeURIComponent(meetingUri)}`,
      { token: aliceToken }
    );
    expect(previewRes.status).toBe(200);
    expect(previewRes.data.preview?.title).toBe('与 Bob 的免费视频通话');
    expect(previewRes.data.preview?.badge).toBe('P2P 进行中');

    // 4. Bob lists pending incoming calls and accepts (mic ON + camera ON immediately)
    const pendingRes = await jsonReq<{
      result: { invites: Array<{ inviteId: string; meetingId: string; providerPluginId: string }> };
    }>(app, '/api/plugins/official.rtc-p2p/actions/list_pending_incoming_calls', {
      token: bobToken,
      body: {},
    });
    expect(pendingRes.status).toBe(200);
    expect(pendingRes.data.result.invites[0]?.meetingId).toBe(meetingId);
    expect(pendingRes.data.result.invites[0]?.providerPluginId).toBe('official.rtc-p2p');

    const acceptRes = await jsonReq<{
      result: {
        accepted: boolean;
        session: {
          initialMic: string;
          initialCamera: string;
          joinSource: string;
          peers: Array<{ userId: string }>;
        };
      };
    }>(app, '/api/plugins/official.rtc-p2p/actions/respond_call', {
      token: bobToken,
      body: {
        inviteId: pendingRes.data.result.invites[0]!.inviteId,
        meetingId,
        decision: 'accept',
      },
    });
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.data.result.accepted).toBe(true);
    expect(acceptRes.data.result.session.initialMic).toBe('on');
    expect(acceptRes.data.result.session.initialCamera).toBe('on');
    expect(acceptRes.data.result.session.peers.map((p) => p.userId).sort()).toEqual(
      [aliceId, bobId].sort()
    );

    // 5. WebRTC SDP Offer / Answer / ICE signaling — strictly unicast & ephemeral (zero DB journal bloat)
    const offerRes = await jsonReq(app, '/api/plugins/official.rtc-p2p/actions/send_signal', {
      token: aliceToken,
      body: {
        meetingId,
        toUserId: bobId,
        kind: 'offer',
        data: { type: 'offer', sdp: 'v=0\r\nfake-sdp-offer' },
      },
    });
    expect(offerRes.status).toBe(200);

    const signalEvt = capturedEvents.find((e) => e.topic === 'rtc.p2p.signal');
    expect(signalEvt).toBeDefined();
    expect(signalEvt?.ephemeral).toBe(true);
    expect(signalEvt?.targetUserIds).toEqual([bobId]);
    expect((signalEvt?.payload as Record<string, unknown>).fromUserId).toBe(aliceId);
    expect(typeof (signalEvt?.payload as Record<string, unknown>).signalSeq).toBe('number');

    // Bob drains buffered signals from mailbox (recovers accept↔mount race & HTTP fallback)
    const drain1 = await jsonReq<{
      result: { ok: boolean; signals: Array<{ kind: string; signalSeq: number }>; latestSeq: number };
    }>(app, '/api/plugins/official.rtc-p2p/actions/drain_signals', {
      token: bobToken,
      body: { meetingId, afterSeq: 0 },
    });
    expect(drain1.status).toBe(200);
    expect(drain1.data.result.signals.length).toBeGreaterThanOrEqual(1);
    expect(drain1.data.result.signals[0]?.kind).toBe('offer');
    const drain2 = await jsonReq<{
      result: { ok: boolean; signals: Array<{ kind: string }> };
    }>(app, '/api/plugins/official.rtc-p2p/actions/drain_signals', {
      token: bobToken,
      body: { meetingId, afterSeq: drain1.data.result.latestSeq },
    });
    expect(drain2.status).toBe(200);
    expect(drain2.data.result.signals).toHaveLength(0);

    // Outsider Eve (not in meeting) MUST be blocked from injecting WebRTC signaling into Alice & Bob's call
    const eveInject = await jsonReq(app, '/api/plugins/official.rtc-p2p/actions/send_signal', {
      token: eveToken,
      body: {
        meetingId,
        toUserId: bobId,
        kind: 'offer',
        data: { type: 'offer', sdp: 'v=0\r\nevil-sdp' },
      },
    });
    expect(eveInject.status).toBeGreaterThanOrEqual(400);

    // 6. Bob leaves 1-on-1 call -> call automatically ends (peer_left) & rejects late joins
    const leaveRes = await jsonReq<{ result: { ok: boolean; ended: boolean } }>(
      app,
      '/api/plugins/official.rtc-p2p/actions/leave_meeting',
      { token: bobToken, body: { meetingId } }
    );
    expect(leaveRes.status).toBe(200);
    expect(leaveRes.data.result.ended).toBe(true);

    const endedEvt = capturedEvents.find((e) => e.topic === 'rtc.p2p.ended');
    expect(endedEvt).toBeDefined();
    expect((endedEvt?.payload as Record<string, unknown>).endReason).toBe('peer_left');

    // Reclaim the exact row after publish-before-ack. Lost in-memory peers
    // and subsequent invite changes must not alter the original audience.
    const db = await kernel.db.createPluginDatabase('official.rtc-p2p');
    const outboxId = `evt_p2p_end_${meetingId}`;
    const readEnd = async () => (await db.query<{
      dispatched_at: string | null; target_user_ids_json: string; claim_token: string | null;
    }>('SELECT * FROM p2p_event_outbox WHERE id = $1', [outboxId]))[0]!;
    const initial = await readEnd();
    const audience = [aliceId, bobId].sort();
    expect(initial.dispatched_at).toBeTruthy();
    expect([...(endedEvt?.targetUserIds ?? [])].sort()).toEqual(audience);
    expect(JSON.parse(initial.target_user_ids_json).sort()).toEqual(audience);
    const retryEnd = async () => {
      const retry = await jsonReq(app, '/api/plugins/official.rtc-p2p/actions/end_meeting', {
        token: aliceToken, body: { meetingId },
      });
      expect(retry.status).toBe(200);
    };
    const ends = () => capturedEvents.filter((ev) => ev.topic === 'rtc.p2p.ended');
    await db.query(`UPDATE p2p_event_outbox SET dispatched_at = NULL, claim_token = 'crashed',
      lease_until = NOW() - INTERVAL '1 second' WHERE id = $1`, [outboxId]);
    await retryEnd();
    expect(ends()).toHaveLength(2);
    expect(ends()[1]?.targetUserIds).toEqual(endedEvt?.targetUserIds);
    expect(ends()[1]?.payload).toEqual(endedEvt?.payload);
    expect((await readEnd()).dispatched_at).toBeTruthy();
    for (const invalid of ['[]', null, '[null]', '["*"]']) {
      await db.query(`UPDATE p2p_event_outbox SET dispatched_at = NULL, target_user_ids_json = $2,
        lease_until = NULL WHERE id = $1`, [outboxId, invalid]);
      await retryEnd();
      expect(ends()).toHaveLength(2);
      expect((await readEnd()).dispatched_at).toBeNull();
    }
    await db.query(`UPDATE p2p_event_outbox SET created_at = NOW() - INTERVAL '25 hours',
      target_user_ids_json = $2, lease_until = NULL WHERE id = $1`, [outboxId, initial.target_user_ids_json]);
    await retryEnd();
    expect(ends()).toHaveLength(2);
    expect((await readEnd()).dispatched_at).toBeNull();
    expect((await db.query<{ expired_at: string }>(
      'SELECT expired_at FROM p2p_event_outbox WHERE id = $1', [outboxId]))[0]?.expired_at).toBeTruthy();

    const lateJoin = await jsonReq(app, '/api/plugins/official.rtc-p2p/actions/join_meeting', {
      token: eveToken,
      body: { meetingId },
    });
    expect(lateJoin.status).toBeGreaterThanOrEqual(400);

    // 7. Admin configures custom STUN + TURN with encrypted Secret Vault credential
    const saveCfgRes = await jsonReq<{
      result: { config: { turnUrls: string[]; turnUsername: string; hasTurnCredential: boolean; maxMeshPeers: number } };
    }>(app, '/api/plugins/official.rtc-p2p/actions/save_config', {
      token: adminToken,
      body: {
        stunUrls: ['stun:stun.cloudflare.com:3478'],
        turnUrls: ['turn:turn.nebulaloom.example:3478'],
        turnUsername: 'nebula_turn',
        turnCredential: 'super-secret-turn-pass',
        maxMeshPeers: 6,
      },
    });
    expect(saveCfgRes.status).toBe(200);
    expect(saveCfgRes.data.result.config.hasTurnCredential).toBe(true);
    expect(saveCfgRes.data.result.config.maxMeshPeers).toBe(6);

    // Non-admin member cannot overwrite ICE config
    const memberSaveFail = await jsonReq(app, '/api/plugins/official.rtc-p2p/actions/save_config', {
      token: aliceToken,
      body: { stunUrls: ['stun:evil.example:3478'] },
    });
    expect(memberSaveFail.status).toBe(403);

    // Group meeting starts with mic OFF default and hydrates encrypted TURN credential into iceServers
    const groupRes = await jsonReq<{
      result: {
        meeting: { id: string };
        session: {
          initialMic: string;
          initialCamera: string;
          iceServers: Array<{ urls: string; username?: string; credential?: string }>;
        };
      };
    }>(app, '/api/plugins/official.rtc-p2p/actions/start_meeting', {
      token: aliceToken,
      body: { roomName: '研发周会 P2P', callType: 'audio' },
    });
    expect(groupRes.status).toBe(200);
    expect(groupRes.data.result.session.initialMic).toBe('off');
    expect(groupRes.data.result.session.initialCamera).toBe('off');
    const turnIce = groupRes.data.result.session.iceServers.find((s) =>
      String(s.urls).startsWith('turn:')
    );
    expect(turnIce?.username).toBe('nebula_turn');
    expect(turnIce?.credential).toBe('super-secret-turn-pass');

    // Non-host Bob cannot force-end Alice's group meeting; host Alice CAN end it
    const bobEndFail = await jsonReq(app, '/api/plugins/official.rtc-p2p/actions/end_meeting', {
      token: bobToken,
      body: { meetingId: groupRes.data.result.meeting.id },
    });
    expect(bobEndFail.status).toBeGreaterThanOrEqual(400);

    const aliceEndOk = await jsonReq<{ result: { ok: boolean; status: string } }>(
      app,
      '/api/plugins/official.rtc-p2p/actions/end_meeting',
      { token: aliceToken, body: { meetingId: groupRes.data.result.meeting.id } }
    );
    expect(aliceEndOk.status).toBe(200);
    expect(aliceEndOk.data.result.status).toBe('ended');

    unsub();
  });

  it('supports public web share link (/api/meet/public/:token), Chrome guest join, bidirectional WebRTC signaling, toggle disable & token reset', async () => {
    const { app, kernel } = await createNebulaLoomServer({
      dbDataDir: 'memory://',
      autoEnablePlugins: ['official.auth-org', 'official.im', 'official.rtc-p2p', 'official.rtc-tytalk'],
      useWorkerThreadsForUntrusted: false,
    });
    activeClose = () => kernel.close();

    const localOwner = (await kernel.resolvePrincipal())!;
    const setupRes = await kernel.invokeAction<{ token: string; principal: { id: string } }>(
      'official.auth-org',
      'setup_admin',
      { username: 'host_admin', password: 'Password123!', displayName: 'Host Admin' },
      localOwner
    );
    const hostToken = setupRes.token;
    const hostId = setupRes.principal.id;

    // 1. Start a Free P2P meeting -> automatically gets a `p2p_` prefixed share token
    const startRes = await jsonReq<{
      result: {
        meeting: { id: string; shareToken: string; publicJoinEnabled: boolean };
        session: { meetingId: string; shareToken: string; publicJoinEnabled: boolean };
      };
    }>(app, '/api/plugins/official.rtc-p2p/actions/start_meeting', {
      token: hostToken,
      body: { roomName: '客户免费 P2P 评审', callType: 'video' },
    });
    expect(startRes.status).toBe(200);
    const meetingId = startRes.data.result.meeting.id;
    const shareToken = startRes.data.result.session.shareToken;
    expect(shareToken).toMatch(/^p2p_[A-Za-z0-9_-]{6,}$/);
    expect(startRes.data.result.session.publicJoinEnabled).toBe(true);

    // 2. Host fetches share info via get_share_info
    const infoAction = await jsonReq<{
      result: {
        providerPluginId: string;
        shareToken: string;
        publicJoinEnabled: boolean;
        canManageShare: boolean;
      };
    }>(app, '/api/plugins/official.rtc-p2p/actions/get_share_info', {
      token: hostToken,
      body: { meetingId },
    });
    expect(infoAction.status).toBe(200);
    expect(infoAction.data.result.providerPluginId).toBe('official.rtc-p2p');
    expect(infoAction.data.result.shareToken).toBe(shareToken);
    expect(infoAction.data.result.canManageShare).toBe(true);

    // 3. Unauthenticated Chrome guest fetches public meeting info
    const pubGet = await jsonReq<{
      meeting: {
        providerPluginId: string;
        meetingId: string;
        roomName: string;
        status: string;
        publicJoinEnabled: boolean;
        activeCount: number;
      };
    }>(app, `/api/meet/public/${encodeURIComponent(shareToken)}`, { method: 'GET' });
    expect(pubGet.status).toBe(200);
    expect(pubGet.data.meeting.providerPluginId).toBe('official.rtc-p2p');
    expect(pubGet.data.meeting.roomName).toBe('客户免费 P2P 评审');
    expect(pubGet.data.meeting.activeCount).toBe(1);

    // 4. Chrome guest joins without login
    const guestJoin = await jsonReq<{
      providerPluginId: string;
      guestId: string;
      displayName: string;
      session: {
        providerPluginId: string;
        selfUserId: string;
        peers: Array<{ userId: string; displayName: string }>;
        iceServers: Array<{ urls: string | string[] }>;
      };
    }>(app, `/api/meet/public/${encodeURIComponent(shareToken)}/join`, {
      body: { displayName: '外部嘉宾小明', initialMic: 'on', initialCamera: 'off' },
    });
    expect(guestJoin.status).toBe(200);
    expect(guestJoin.data.providerPluginId).toBe('official.rtc-p2p');
    const guestId = guestJoin.data.guestId;
    expect(guestId).toMatch(/^gst_/);
    expect(guestJoin.data.session.peers.map((p) => p.userId).sort()).toEqual([guestId, hostId].sort());
    expect(guestJoin.data.session.iceServers.length).toBeGreaterThan(0);

    // 5. Bidirectional WebRTC signaling between Chrome guest & authenticated Host
    const guestOffer = await jsonReq<{ ok: boolean; signalSeq: number }>(
      app,
      `/api/meet/public/${encodeURIComponent(shareToken)}/signal`,
      {
        body: {
          guestId,
          toUserId: hostId,
          kind: 'offer',
          data: { type: 'offer', sdp: 'v=0\r\nguest-sdp-offer' },
        },
      }
    );
    expect(guestOffer.status).toBe(200);
    expect(guestOffer.data.ok).toBe(true);

    const hostDrain = await jsonReq<{
      result: { ok: boolean; signals: Array<{ fromUserId: string; kind: string }> };
    }>(app, '/api/plugins/official.rtc-p2p/actions/drain_signals', {
      token: hostToken,
      body: { meetingId, afterSeq: 0 },
    });
    expect(hostDrain.status).toBe(200);
    expect(hostDrain.data.result.signals.some((s) => s.fromUserId === guestId && s.kind === 'offer')).toBe(true);

    // Host sends SDP answer back to guest -> guest drains via public endpoint
    const hostAnswer = await jsonReq(app, '/api/plugins/official.rtc-p2p/actions/send_signal', {
      token: hostToken,
      body: {
        meetingId,
        toUserId: guestId,
        kind: 'answer',
        data: { type: 'answer', sdp: 'v=0\r\nhost-sdp-answer' },
      },
    });
    expect(hostAnswer.status).toBe(200);

    const guestDrain = await jsonReq<{
      ok: boolean;
      signals: Array<{ fromUserId: string; kind: string }>;
      latestSeq: number;
      peers: Array<{ userId: string }>;
    }>(app, `/api/meet/public/${encodeURIComponent(shareToken)}/drain-signals`, {
      body: { guestId, afterSeq: 0 },
    });
    expect(guestDrain.status).toBe(200);
    expect(guestDrain.data.ok).toBe(true);
    expect(guestDrain.data.signals.some((s) => s.fromUserId === hostId && s.kind === 'answer')).toBe(true);

    // Guest media-state, heartbeat, and leave
    const msRes = await jsonReq<{ ok: boolean }>(
      app,
      `/api/meet/public/${encodeURIComponent(shareToken)}/media-state`,
      { body: { guestId, micOn: false, cameraOn: true, screenOn: false } }
    );
    expect(msRes.status).toBe(200);
    expect(msRes.data.ok).toBe(true);

    const hbRes = await jsonReq<{ ok: boolean; ended: boolean; peers: Array<{ userId: string; cameraOn: boolean }> }>(
      app,
      `/api/meet/public/${encodeURIComponent(shareToken)}/heartbeat`,
      { body: { guestId } }
    );
    expect(hbRes.status).toBe(200);
    expect(hbRes.data.ended).toBe(false);
    expect(hbRes.data.peers.find((p) => p.userId === guestId)?.cameraOn).toBe(true);

    const guestLeave = await jsonReq<{ ok: boolean; ended: boolean }>(
      app,
      `/api/meet/public/${encodeURIComponent(shareToken)}/leave`,
      { body: { guestId } }
    );
    expect(guestLeave.status).toBe(200);
    expect(guestLeave.data.ok).toBe(true);
    expect(guestLeave.data.ended).toBe(false); // host is still inside

    // 6. Host disables public link -> guest join blocked with 403
    const disableRes = await jsonReq<{ result: { publicJoinEnabled: boolean } }>(
      app,
      '/api/plugins/official.rtc-p2p/actions/update_share_settings',
      { token: hostToken, body: { meetingId, publicJoinEnabled: false } }
    );
    expect(disableRes.status).toBe(200);
    expect(disableRes.data.result.publicJoinEnabled).toBe(false);

    const blockedJoin = await jsonReq(app, `/api/meet/public/${encodeURIComponent(shareToken)}/join`, {
      body: { displayName: '晚到访客' },
    });
    expect(blockedJoin.status).toBe(403);

    // 7. Host re-enables and resets token -> old link 404, new link 200
    const resetRes = await jsonReq<{ result: { shareToken: string; publicJoinEnabled: boolean } }>(
      app,
      '/api/plugins/official.rtc-p2p/actions/update_share_settings',
      { token: hostToken, body: { meetingId, publicJoinEnabled: true, resetToken: true } }
    );
    expect(resetRes.status).toBe(200);
    const nextToken = resetRes.data.result.shareToken;
    expect(nextToken).not.toBe(shareToken);
    expect(nextToken).toMatch(/^p2p_/);

    const oldLinkRes = await jsonReq(app, `/api/meet/public/${encodeURIComponent(shareToken)}`, {
      method: 'GET',
    });
    expect(oldLinkRes.status).toBe(404);

    const newLinkRes = await jsonReq(app, `/api/meet/public/${encodeURIComponent(nextToken)}`, {
      method: 'GET',
    });
    expect(newLinkRes.status).toBe(200);
  });

  it('Enforces atomic accept/decline state machine under post-hangup decline, capacity failure, and multi-device accept (P0-1 R2)', async () => {
    const { kernel } = await createNebulaLoomServer({
      dbDataDir: 'memory://',
      autoEnablePlugins: ['official.auth-org', 'official.im', 'official.rtc-p2p'],
      allowPublicRegistration: true,
      useWorkerThreadsForUntrusted: false,
    });
    activeClose = () => kernel.close();

    const answeredEvents: Array<Record<string, unknown>> = [];
    const declinedEvents: Array<Record<string, unknown>> = [];
    const unsub = kernel.onRealtimeEvent((ev) => {
      if (ev.topic === 'rtc.call.answered') answeredEvents.push((ev.payload ?? {}) as Record<string, unknown>);
      if (ev.topic === 'rtc.call.declined') declinedEvents.push((ev.payload ?? {}) as Record<string, unknown>);
    });

    const localOwner = (await kernel.resolvePrincipal())!;
    const adminSess = await kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'setup_admin',
      { username: 'p2p_host', displayName: 'Host', password: 'Password123!' },
      localOwner
    );
    const host = (await kernel.resolvePrincipal(adminSess.token))!;
    await kernel.invokeAction(
      'official.auth-org',
      'create_user',
      { username: 'p2p_bob', displayName: 'Bob', password: 'Password123!', roles: ['member'] },
      host
    );
    await kernel.invokeAction(
      'official.auth-org',
      'create_user',
      { username: 'p2p_eve', displayName: 'Eve', password: 'Password123!', roles: ['member'] },
      host
    );
    const bobSess = await kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'p2p_bob', password: 'Password123!' },
      localOwner
    );
    const eveSess = await kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'p2p_eve', password: 'Password123!' },
      localOwner
    );
    const bob = (await kernel.resolvePrincipal(bobSess.token))!;
    const eve = (await kernel.resolvePrincipal(eveSess.token))!;

    const p2pDb = await kernel.db.createPluginDatabase('official.rtc-p2p');

    // 1. Post-hangup decline (meeting ended BEFORE invite cancelled) -> ZERO rtc.call.declined and invite stays untouched
    const call1 = await kernel.invokeAction<{
      meeting: { id: string };
      invites: Array<{ inviteId: string }>;
    }>(
      'official.rtc-p2p',
      'start_call',
      { channelId: 'chn_general', calleeIds: [bob.id], callType: 'audio' },
      host
    );
    await p2pDb.query(`UPDATE p2p_meetings SET status = 'ended', ended_at = NOW() WHERE id = $1`, [
      call1.meeting.id,
    ]);
    await expect(
      kernel.invokeAction(
        'official.rtc-p2p',
        'respond_call',
        { inviteId: call1.invites[0]!.inviteId, decision: 'decline' },
        bob
      )
    ).rejects.toThrow(/已结束/);
    expect(declinedEvents.length).toBe(0);

    // 2. Capacity-exhausted accept (maxMeshPeers=2 already full) -> rejects BEFORE mutating invite to 'accepted'!
    await kernel.invokeAction('official.rtc-p2p', 'save_config', { maxMeshPeers: 2 }, host);
    const call2 = await kernel.invokeAction<{
      meeting: { id: string; roomId: string };
      invites: Array<{ inviteId: string }>;
    }>(
      'official.rtc-p2p',
      'start_call',
      { channelId: 'chn_general', calleeIds: [bob.id], callType: 'audio' },
      host
    );
    // Eve fills the 2nd peer slot before Bob accepts
    await kernel.invokeAction('official.rtc-p2p', 'join_meeting', { meetingId: call2.meeting.id }, eve);
    await expect(
      kernel.invokeAction(
        'official.rtc-p2p',
        'respond_call',
        { inviteId: call2.invites[0]!.inviteId, decision: 'accept' },
        bob
      )
    ).rejects.toThrow(/已达上限/);
    const invAfterCap = await p2pDb.query<{ status: string }>(
      `SELECT status FROM p2p_call_invites WHERE id = $1`,
      [call2.invites[0]!.inviteId]
    );
    expect(invAfterCap[0]?.status).toBe('ringing');
    expect(answeredEvents.length).toBe(0);

    // 3. Multi-device concurrent accept -> exactly 1 winner and 1 rtc.call.answered
    await kernel.invokeAction('official.rtc-p2p', 'save_config', { maxMeshPeers: 6 }, host);
    const call3 = await kernel.invokeAction<{
      meeting: { id: string };
      invites: Array<{ inviteId: string }>;
    }>(
      'official.rtc-p2p',
      'start_call',
      { channelId: 'chn_general', calleeIds: [bob.id], callType: 'audio' },
      host
    );
    const [r1, r2] = await Promise.allSettled([
      kernel.invokeAction(
        'official.rtc-p2p',
        'respond_call',
        { inviteId: call3.invites[0]!.inviteId, decision: 'accept' },
        bob
      ),
      kernel.invokeAction(
        'official.rtc-p2p',
        'respond_call',
        { inviteId: call3.invites[0]!.inviteId, decision: 'accept' },
        bob
      ),
    ]);
    expect([r1, r2].filter((r) => r.status === 'fulfilled').length).toBe(1);
    expect([r1, r2].filter((r) => r.status === 'rejected').length).toBe(1);
    expect(answeredEvents.length).toBe(1);
    // Verify atomic participant registration + monotonic meetingVersion ordering (P0-1 R3)
    const partRows = await p2pDb.query<{ user_id: string }>(
      `SELECT user_id FROM p2p_meeting_participants WHERE meeting_id = $1 AND user_id = $2`,
      [call3.meeting.id, bob.id]
    );
    expect(partRows.length).toBe(1);
    const p2pEndedEvents: Array<Record<string, unknown>> = [];
    const unsubEnd = kernel.onRealtimeEvent((ev) => {
      if (ev.topic === 'rtc.p2p.ended') p2pEndedEvents.push((ev.payload ?? {}) as Record<string, unknown>);
    });
    await kernel.invokeAction('official.rtc-p2p', 'end_meeting', { meetingId: call3.meeting.id }, host);
    const inviteId = call3.invites[0]!.inviteId;
    const readOutcome = async () => (await p2pDb.query<{status: string; responded_at: Date | string}>(
      'SELECT status, responded_at FROM p2p_call_invites WHERE id = $1', [inviteId]))[0]!;
    const original = await readOutcome();
    expect(original.status).toBe('accepted');
    expect(original.responded_at).toBeTruthy();
    for (const decision of ['busy', 'accept', 'decline']) {
      await expect(kernel.invokeAction('official.rtc-p2p', 'respond_call', {inviteId, decision}, bob))
        .rejects.toThrow(/已结束/);
      expect(await readOutcome()).toEqual(original);
    }
    const ansVer = Number(answeredEvents[0]?.meetingVersion ?? 0);
    const endVer = Number(p2pEndedEvents[0]?.meetingVersion ?? 0);
    expect(ansVer).toBeGreaterThan(1);
    expect(endVer).toBeGreaterThan(ansVer);
    unsubEnd();
    unsub();
  });
});
