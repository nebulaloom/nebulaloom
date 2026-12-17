import { randomBytes, randomUUID } from 'node:crypto';
import {
  buildResourceUri,
  type InteractiveCard,
  type MessagingCapabilityV1,
  type Principal,
  type RtcCapabilityV1,
} from '@nebulaloom/protocol';
import { busyRtcUsers, definePlugin, screenRtcInvites, type RtcBusyProvider } from '@nebulaloom/sdk';

export interface P2pIceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface P2pConfigPublic {
  stunUrls: string[];
  turnUrls: string[];
  turnUsername: string;
  hasTurnCredential: boolean;
  maxMeshPeers: number;
}

export interface P2pPeerState {
  userId: string;
  displayName: string;
  username: string;
  isHost: boolean;
  joinedAt: number;
  lastSeenAt: number;
  micOn: boolean;
  cameraOn: boolean;
  screenOn: boolean;
  networkQuality?: {
    level: 'excellent' | 'good' | 'fair' | 'poor' | 'unknown';
    rttMs?: number;
    lossPct?: number;
    candidateType?: 'host' | 'srflx' | 'prflx' | 'relay' | 'unknown';
    updatedAt: number;
  };
}

export interface P2pCallInviteSummary {
  inviteId: string;
  meetingId: string;
  roomId: string;
  roomName: string;
  channelId: string | null;
  callType: 'audio' | 'video';
  mode: 'call' | 'meeting';
  providerPluginId: 'official.rtc-p2p';
  inviterId: string;
  inviterName: string;
  calleeId: string;
  calleeName: string;
  status: 'ringing' | 'accepted' | 'declined' | 'busy' | 'missed' | 'cancelled';
  createdAt: string;
}

export interface P2pJoinSession {
  providerPluginId: 'official.rtc-p2p';
  meetingId: string;
  roomId: string;
  roomName: string;
  channelId: string | null;
  mode: 'call' | 'meeting';
  callType: 'audio' | 'video';
  joinSource: 'caller' | 'callee_accept' | 'meeting_join';
  initialMic: 'on' | 'off';
  initialCamera: 'on' | 'off';
  selfUserId: string;
  selfDisplayName: string;
  selfUsername: string;
  hostId: string;
  hostName: string;
  isHost: boolean;
  shareToken?: string;
  publicJoinEnabled?: boolean;
  maxMeshPeers: number;
  iceServers: P2pIceServer[];
  peers: P2pPeerState[];
  pendingInvites: P2pCallInviteSummary[];
}

interface P2pConfigRow extends Record<string, unknown> {
  key: string;
  value: string;
}

interface P2pMeetingRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  channel_id: string | null;
  room_id: string;
  room_name: string;
  host_id: string;
  host_name: string;
  status: 'active' | 'ended';
  card_id: string | null;
  call_type: 'audio' | 'video';
  mode: 'call' | 'meeting';
  end_reason: string | null;
  state_version?: number | string | null;
  share_token?: string | null;
  public_join_enabled?: boolean | null;
  created_at: Date | string;
  ended_at: Date | string | null;
}

interface P2pInviteRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  meeting_id: string;
  room_id: string;
  room_name: string;
  channel_id: string | null;
  call_type: 'audio' | 'video';
  inviter_id: string;
  inviter_name: string;
  callee_id: string;
  callee_name: string;
  status: 'ringing' | 'accepted' | 'declined' | 'busy' | 'missed' | 'cancelled';
  created_at: Date | string;
  responded_at: Date | string | null;
}

export const DEFAULT_PUBLIC_STUN_URLS: string[] = [
  'stun:stun.miwifi.com:3478',
  'stun:stun.qq.com:3478',
  'stun:stun.cloudflare.com:3478',
  'stun:stun.l.google.com:19302',
];

const DEFAULT_MAX_MESH_PEERS = 8;
const RING_TIMEOUT_MS = 60_000;
const STALE_PEER_MS = 50_000;
const SWEEP_INTERVAL_MS = 15_000;

function toIso(d: Date | string | null | undefined): string | undefined {
  if (!d) return undefined;
  return typeof d === 'string' ? d : d.toISOString();
}

function generateP2pShareToken(): string {
  // Prefixed with `p2p_` so `/api/meet/public/:token` routes in O(1) directly to `official.rtc-p2p`
  const raw = randomBytes(8)
    .toString('base64url')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 10);
  return `p2p_${raw}`;
}

function parseUrlList(raw: unknown, fallback: string[]): string[] {
  if (Array.isArray(raw)) {
    return raw
      .map((s) => String(s ?? '').trim())
      .filter((s) => /^(stun|stuns|turn|turns):/i.test(s))
      .slice(0, 12);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parseUrlList(parsed, fallback);
      } catch {
        // fall through to newline/comma split
      }
    }
    return trimmed
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter((s) => /^(stun|stuns|turn|turns):/i.test(s))
      .slice(0, 12);
  }
  return fallback;
}

function buildP2pMeetingCard(row: P2pMeetingRow, endedReasonLabel?: string): InteractiveCard {
  const active = row.status === 'active';
  const isCall = row.mode === 'call';
  const isAudio = row.call_type === 'audio';
  const kindLabel = isCall ? (isAudio ? '免费语音通话' : '免费视频通话') : '免费 WebRTC 会议';

  const blocks: InteractiveCard['blocks'] = [
    {
      type: 'fields',
      items: [
        { label: isCall ? '通话主题' : '房间名称', value: row.room_name },
        { label: '发起人', value: row.host_name },
        { label: '连接引擎', value: 'WebRTC P2P 直连（零服务费）' },
        {
          label: '媒体能力',
          value: isAudio ? '高清语音 · 可随时开摄像头/共享屏幕' : '高清音视频 + 屏幕共享（P2P 加密直连）',
        },
      ],
    },
    {
      type: 'status',
      label: active
        ? isCall
          ? 'P2P 通话进行中 · 点击即可加入，通话内可继续呼叫其他成员'
          : 'P2P 房间进行中 · 端到端加密直连，全员离开后自动结束'
        : endedReasonLabel || (isCall ? '通话已结束' : '房间已结束'),
      tone: active ? 'success' : 'neutral',
    },
  ];

  if (active) {
    blocks.push({
      type: 'actions',
      actions: [
        {
          id: `p2p_join_${row.id}`,
          label: isCall ? (isAudio ? '加入语音通话' : '加入视频通话') : '加入免费会议',
          style: 'primary',
          pluginId: 'official.rtc-p2p',
          action: 'join_meeting',
          payload: { roomId: row.room_id, meetingId: row.id },
        },
      ],
    });
  }

  return {
    schemaVersion: 'a2ui/v1',
    cardId: row.card_id ?? `card_p2p_${row.id}`,
    sourcePluginId: 'official.rtc-p2p',
    header: {
      title: `${kindLabel}：${row.room_name}`,
      subtitle: `${row.host_name} 发起了${kindLabel}`,
      badge: active ? (isAudio ? 'P2P 语音中' : 'P2P 通话中') : '已结束',
      tone: active ? 'info' : 'neutral',
    },
    blocks,
  };
}

function endReasonDisplay(reason?: string | null): string {
  switch (reason) {
    case 'peer_left':
      return '对方已离开，通话已结束';
    case 'call_busy':
      return '对方忙线中，请稍后再拨';
    case 'call_declined':
      return '对方已拒绝接听';
    case 'call_missed':
      return '无人接听，通话已自动结束';
    case 'all_left':
      return '所有成员已离开，房间已自动结束';
    case 'creator_ended':
      return '主持人已结束房间';
    default:
      return '通话或会议已结束';
  }
}

/**
 * Official Zero-Dependency Free WebRTC P2P Voice / Video / Screen-Share Plugin.
 *
 * - Zero external media server required: signaling rides natively over NebulaLoom's
 *   authenticated WebSocket/SSE realtime event bus with strict `targetUserIds` unicast routing.
 * - Implements `cap:rtc/v1` (priority 60, providerKey `webrtc-p2p`) so fresh self-hosted
 *   installations get instant free audio/video/screen calls out-of-the-box and coexist
 *   cleanly with enterprise SFU plugins like `official.rtc-tytalk`.
 * - Supports 1-on-1 & small-group P2P Mesh (up to 8 peers), Perfect Negotiation signaling,
 *   built-in China + Global public STUN servers, and optional self-hosted TURN credentials
 *   stored encrypted in NebulaLoom's AES-256-GCM Secret Vault.
 */
export const rtcP2pPlugin = definePlugin({
  manifest: {
    id: 'official.rtc-p2p',
    name: '免费音视频（WebRTC P2P 直连）',
    version: '1.0.0',
    description:
      '零外部服务依赖、完全免费的端到端 WebRTC P2P 语音/视频通话与屏幕共享插件。复用本机实时信令总线，开箱即用，支持 1v1 与 8 人以内小型群组直连，并可按需配置自建 TURN。',
    author: 'NebulaLoom Official',
    category: 'rtc',
    runtime: 'in-process-trusted',
    pricing: { model: 'free', licenseCheck: 'none', priceLabel: '零服务费 · WebRTC P2P' },
    provides: [
      {
        capability: 'cap:rtc/v1',
        description: '零依赖免费 WebRTC P2P 语音、视频通话与屏幕共享引擎（内置信令与 STUN/TURN 配置）',
      },
    ],
    consumes: [{ capability: 'cap:messaging/v1', required: false }],
    permissions: {
      declare: [
        {
          key: 'rtc.meeting.start',
          name: '发起与加入音视频通话/会议',
          defaultRoles: ['owner', 'admin', 'manager', 'member', 'intern'],
          riskLevel: 'write',
        },
        {
          key: 'rtc.p2p.configure',
          name: '配置 WebRTC STUN/TURN 服务器与 Mesh 人数上限',
          defaultRoles: ['owner', 'admin'],
          riskLevel: 'critical',
        },
      ],
      request: ['im.message.send'],
    },
    network: {
      allowedHosts: [],
      allowPrivateNetwork: false,
    },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        {
          id: 'rtc-p2p',
          label: '免费音视频',
          icon: 'phone',
          route: '/rtc-p2p',
          order: 24,
          requiredPermission: 'rtc.meeting.start',
        },
      ],
      exposeSlots: [],
      injectSlots: [
        {
          targetSlot: 'im.header.actions',
          id: 'p2p_start_meeting_in_chat',
          label: '免费 P2P 会议',
          icon: 'video',
          action: 'start_meeting',
          description: '在当前会话免费开启 WebRTC P2P 实时音视频/屏幕共享会议（无需任何外部服务）',
          requiredPermission: 'rtc.meeting.start',
        },
      ],
      intents: [
        {
          id: 'start_p2p_call',
          label: '发起免费 P2P 音视频通话',
          icon: 'phone',
          acceptsTypes: ['im.channel'],
          action: 'start_meeting',
          requiredPermission: 'rtc.meeting.start',
          description: '基于当前会话发起零服务费的 WebRTC P2P 实时通话',
        },
      ],
    },
    ai: {
      tools: [
        {
          name: 'start_free_p2p_meeting',
          description: '在指定群聊发起一场零服务费的 WebRTC P2P 音视频/屏幕共享会议并推送入会卡片',
          riskLevel: 'write',
          requiredPermission: 'rtc.meeting.start',
          inputSchema: {
            type: 'object',
            properties: {
              channelId: { type: 'string', description: '目标群聊 ID（默认当前工作区全员群）' },
              roomName: { type: 'string', description: '房间主题' },
              callType: { type: 'string', enum: ['audio', 'video'], description: '语音或视频模式' },
            },
          },
        },
      ],
    },
  },

  async setup(ctx) {
    await ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS p2p_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS p2p_meetings (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        channel_id TEXT,
        room_id TEXT NOT NULL,
        room_name TEXT NOT NULL,
        host_id TEXT NOT NULL,
        host_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        card_id TEXT,
        call_type TEXT NOT NULL DEFAULT 'audio',
        mode TEXT NOT NULL DEFAULT 'meeting',
        end_reason TEXT,
        share_token TEXT,
        public_join_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        ended_at TIMESTAMPTZ
      );
      ALTER TABLE p2p_meetings ADD COLUMN IF NOT EXISTS share_token TEXT;
      ALTER TABLE p2p_meetings ADD COLUMN IF NOT EXISTS public_join_enabled BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE p2p_meetings ADD COLUMN IF NOT EXISTS state_version BIGINT NOT NULL DEFAULT 1;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_p2p_meetings_share_token
        ON p2p_meetings(share_token) WHERE share_token IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_p2p_meetings_ws_status
        ON p2p_meetings(workspace_id, status, created_at DESC);

      CREATE TABLE IF NOT EXISTS p2p_meeting_participants (
        meeting_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (meeting_id, user_id)
      );
      ALTER TABLE p2p_meeting_participants ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
      CREATE INDEX IF NOT EXISTS idx_p2p_meeting_participants_user
        ON p2p_meeting_participants(user_id);

      CREATE TABLE IF NOT EXISTS p2p_call_invites (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        meeting_id TEXT NOT NULL,
        room_id TEXT NOT NULL,
        room_name TEXT NOT NULL,
        channel_id TEXT,
        call_type TEXT NOT NULL DEFAULT 'audio',
        inviter_id TEXT NOT NULL,
        inviter_name TEXT NOT NULL,
        callee_id TEXT NOT NULL,
        callee_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ringing',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        responded_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS idx_p2p_invites_callee_status
        ON p2p_call_invites(callee_id, status);
      CREATE INDEX IF NOT EXISTS idx_p2p_invites_meeting
        ON p2p_call_invites(meeting_id);

      CREATE TABLE IF NOT EXISTS p2p_event_outbox (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        meeting_id TEXT NOT NULL,
        meeting_version BIGINT NOT NULL,
        topic TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        target_user_ids_json TEXT,
        claim_token TEXT,
        lease_until TIMESTAMPTZ,
        dispatched_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE p2p_event_outbox ADD COLUMN IF NOT EXISTS claim_token TEXT;
      ALTER TABLE p2p_event_outbox ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;
      ALTER TABLE p2p_event_outbox ADD COLUMN IF NOT EXISTS expired_at TIMESTAMPTZ;
      CREATE INDEX IF NOT EXISTS idx_p2p_event_outbox_pending
        ON p2p_event_outbox(created_at ASC) WHERE dispatched_at IS NULL AND expired_at IS NULL;
    `);

    let disposed = false;
    const activePeersByMeeting = new Map<string, Map<string, P2pPeerState>>();
    const ringTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const SIGNAL_MAILBOX_TTL_MS = 35_000;
    const SIGNAL_MAILBOX_MAX_ITEMS = 160;
    let nextSignalSeq = 0;
    const signalMailboxes = new Map<
      string,
      Array<{ seq: number; expiresAt: number; envelope: Record<string, unknown> }>
    >();

    const enqueueSignal = (
      meetingId: string,
      toUserId: string,
      envelope: Record<string, unknown>
    ): number => {
      const seq = ++nextSignalSeq;
      const key = `${meetingId}:${toUserId}`;
      const now = Date.now();
      const list = (signalMailboxes.get(key) ?? []).filter((item) => item.expiresAt > now);
      const stamped = { ...envelope, signalSeq: seq };
      list.push({ seq, expiresAt: now + SIGNAL_MAILBOX_TTL_MS, envelope: stamped });
      if (list.length > SIGNAL_MAILBOX_MAX_ITEMS) {
        list.splice(0, list.length - SIGNAL_MAILBOX_MAX_ITEMS);
      }
      signalMailboxes.set(key, list);
      return seq;
    };

    const clearMeetingMailboxes = (meetingId: string) => {
      const prefix = `${meetingId}:`;
      for (const k of Array.from(signalMailboxes.keys())) {
        if (k.startsWith(prefix)) signalMailboxes.delete(k);
      }
    };

    const loadConfig = async (): Promise<{
      publicConfig: P2pConfigPublic;
      iceServers: P2pIceServer[];
    }> => {
      const rows = await ctx.db.query<P2pConfigRow>('SELECT key, value FROM p2p_config');
      const map = new Map(rows.map((r) => [r.key, r.value]));

      const envStun = process.env.NEBULALOOM_P2P_STUN_URLS;
      const stunUrls = map.has('stunUrls')
        ? parseUrlList(map.get('stunUrls'), DEFAULT_PUBLIC_STUN_URLS)
        : envStun
          ? parseUrlList(envStun, DEFAULT_PUBLIC_STUN_URLS)
          : [...DEFAULT_PUBLIC_STUN_URLS];

      const effectiveStun = stunUrls.length > 0 ? stunUrls : [...DEFAULT_PUBLIC_STUN_URLS];

      const envTurn = process.env.NEBULALOOM_P2P_TURN_URLS;
      const turnUrls = map.has('turnUrls')
        ? parseUrlList(map.get('turnUrls'), [])
        : envTurn
          ? parseUrlList(envTurn, [])
          : [];

      const turnUsername = (
        map.get('turnUsername') ??
        process.env.NEBULALOOM_P2P_TURN_USERNAME ??
        ''
      ).trim();

      const turnCredential = (
        (await ctx.secrets.get('turn_credential')) ??
        process.env.NEBULALOOM_P2P_TURN_CREDENTIAL ??
        ''
      ).trim();

      const rawMax = Number(map.get('maxMeshPeers') ?? DEFAULT_MAX_MESH_PEERS);
      const maxMeshPeers = Number.isFinite(rawMax)
        ? Math.min(12, Math.max(2, Math.floor(rawMax)))
        : DEFAULT_MAX_MESH_PEERS;

      const iceServers: P2pIceServer[] = effectiveStun.map((u) => ({ urls: u }));
      if (turnUrls.length > 0) {
        for (const u of turnUrls) {
          const entry: P2pIceServer = { urls: u };
          if (turnUsername) entry.username = turnUsername;
          if (turnCredential) entry.credential = turnCredential;
          iceServers.push(entry);
        }
      }

      return {
        publicConfig: {
          stunUrls: effectiveStun,
          turnUrls,
          turnUsername,
          hasTurnCredential: Boolean(turnCredential),
          maxMeshPeers,
        },
        iceServers,
      };
    };

    const getPeerMap = (meetingId: string): Map<string, P2pPeerState> => {
      let map = activePeersByMeeting.get(meetingId);
      if (!map) {
        map = new Map();
        activePeersByMeeting.set(meetingId, map);
      }
      return map;
    };

    const getPeerList = (meetingId: string): P2pPeerState[] => {
      const map = activePeersByMeeting.get(meetingId);
      return map ? Array.from(map.values()) : [];
    };

    const listPendingInvitesForMeeting = async (
      meetingId: string,
      workspaceId: string,
      mode: 'call' | 'meeting'
    ): Promise<P2pCallInviteSummary[]> => {
      const rows = await ctx.db.query<P2pInviteRow>(
        `SELECT * FROM p2p_call_invites
         WHERE meeting_id = $1 AND workspace_id = $2 AND status = 'ringing'
         ORDER BY created_at ASC`,
        [meetingId, workspaceId]
      );
      return rows.map((r) => ({
        inviteId: r.id,
        meetingId: r.meeting_id,
        roomId: r.room_id,
        roomName: r.room_name,
        channelId: r.channel_id,
        callType: r.call_type === 'video' ? 'video' : 'audio',
        mode,
        providerPluginId: 'official.rtc-p2p',
        inviterId: r.inviter_id,
        inviterName: r.inviter_name,
        calleeId: r.callee_id,
        calleeName: r.callee_name,
        status: r.status,
        createdAt: toIso(r.created_at) ?? new Date().toISOString(),
      }));
    };

    // Membership is historical; only a fresh lease on an active room means busy.
    const recordMeetingParticipant = async (meetingId: string, userId: string) => {
      await ctx.db.query(
        `INSERT INTO p2p_meeting_participants (meeting_id, user_id, last_seen_at)
         VALUES ($1, $2, NOW()) ON CONFLICT (meeting_id, user_id)
         DO UPDATE SET last_seen_at = NOW()`, [meetingId, userId]);
    };

    const getAccessibleChannelIds = async (principal: Principal): Promise<Set<string>> => {
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      if (!messaging) return new Set<string>();
      const channels = await messaging
        .listChannelsForUser(principal.id, principal.workspaceId)
        .catch(() => []);
      return new Set(channels.map((c) => c.id));
    };

    const canAccessMeeting = async (
      meeting: P2pMeetingRow,
      principal: Principal,
      accessibleChannelIds?: Set<string>
    ): Promise<boolean> => {
      if (meeting.workspace_id !== principal.workspaceId) return false;
      if (meeting.host_id === principal.id) return true;
      if (activePeersByMeeting.get(meeting.id)?.has(principal.id)) return true;

      const partRows = await ctx.db.query<{ user_id: string }>(
        `SELECT user_id FROM p2p_meeting_participants WHERE meeting_id = $1 AND user_id = $2 LIMIT 1`,
        [meeting.id, principal.id]
      );
      if (partRows.length > 0) return true;

      const invRows = await ctx.db.query<{ id: string }>(
        `SELECT id FROM p2p_call_invites WHERE meeting_id = $1 AND (callee_id = $2 OR inviter_id = $2) LIMIT 1`,
        [meeting.id, principal.id]
      );
      if (invRows.length > 0) return true;

      if (meeting.channel_id) {
        const chSet = accessibleChannelIds ?? (await getAccessibleChannelIds(principal));
        if (chSet.has(meeting.channel_id)) return true;
      }
      return false;
    };

    const assertCanAccessMeeting = async (
      meeting: P2pMeetingRow,
      principal: Principal,
      message = '无权访问他人的私密通话或房间'
    ): Promise<void> => {
      if (!(await canAccessMeeting(meeting, principal))) {
        const err = new Error(message);
        err.name = 'PermissionDeniedError';
        throw err;
      }
    };

    const resolveMeetingRecipientsSync = (meeting: P2pMeetingRow, extraIds: string[] = []): string[] => {
      const targets = new Set<string>([meeting.host_id, ...extraIds]);
      const peers = activePeersByMeeting.get(meeting.id);
      if (peers) {
        for (const uid of peers.keys()) targets.add(uid);
      }
      return Array.from(targets);
    };

    const resolveMeetingEventRecipients = async (
      meeting: P2pMeetingRow,
      extraIds: string[] = []
    ): Promise<string[] | undefined> => {
      const targets = new Set<string>(resolveMeetingRecipientsSync(meeting, extraIds));
      const invRows = await ctx.db
        .query<{ callee_id: string; inviter_id: string }>(
          `SELECT callee_id, inviter_id FROM p2p_call_invites WHERE meeting_id = $1`,
          [meeting.id]
        )
        .catch(() => []);
      for (const inv of invRows) {
        targets.add(inv.callee_id);
        targets.add(inv.inviter_id);
      }
      if (meeting.channel_id) {
        const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        if (messaging) {
          const chs = await messaging
            .listChannelsForUser(meeting.host_id, meeting.workspace_id)
            .catch(() => []);
          const ch = chs.find((c) => c.id === meeting.channel_id);
          if (ch) {
            if (ch.memberIds.includes('*')) return undefined;
            for (const mid of ch.memberIds) targets.add(mid);
          }
        }
      }
      return Array.from(targets);
    };

    const broadcastRoster = (meeting: P2pMeetingRow) => {
      const peers = getPeerList(meeting.id);
      const targetUserIds = resolveMeetingRecipientsSync(meeting);
      ctx.events.publish(
        'rtc.p2p.roster',
        {
          meetingId: meeting.id,
          roomId: meeting.room_id,
          peers,
          count: peers.length,
        },
        targetUserIds,
        meeting.workspace_id
      );
    };

    const updateChatCard = async (meeting: P2pMeetingRow, reasonLabel?: string) => {
      if (!meeting.channel_id || !meeting.card_id) return;
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      if (!messaging) return;
      try {
        await messaging.updateInteractiveCard({
          cardId: meeting.card_id,
          card: buildP2pMeetingCard(meeting, reasonLabel),
        });
      } catch (err) {
        ctx.logger.warn('Failed to update P2P meeting IM card', {
          meetingId: meeting.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    };

    interface P2pOutboxRow extends Record<string, unknown> {
      id: string;
      workspace_id: string;
      meeting_id: string;
      meeting_version: number | string;
      topic: string;
      payload_json: string;
      target_user_ids_json: string | null;
    }

    const P2P_OUTBOX_LEASE_MS = 30_000;

    // Two-phase lease-based outbox dispatcher with bounded 24h delivery horizon
    // and identical recipient resolution across normal & crash-recovery paths (P0-2).
    const flushPendingP2pOutboxEvents = async (
      meetingId?: string
    ): Promise<number> => {
      await ctx.db
        .query(
          `UPDATE p2p_event_outbox
           SET expired_at = NOW(), claim_token = NULL, lease_until = NULL
           WHERE dispatched_at IS NULL AND expired_at IS NULL
             AND (lease_until IS NULL OR lease_until <= NOW())
             AND created_at <= NOW() - INTERVAL '24 hours'`
        )
        .catch(() => {});
      const claimToken = `p2pclm_${randomUUID()}`;
      const leaseUntilIso = new Date(Date.now() + P2P_OUTBOX_LEASE_MS).toISOString();
      const claimed = await ctx.db
        .query<P2pOutboxRow>(
          `WITH next_rows AS (
             SELECT id FROM p2p_event_outbox
             WHERE dispatched_at IS NULL AND expired_at IS NULL
               AND created_at > NOW() - INTERVAL '24 hours'
               AND (lease_until IS NULL OR lease_until <= NOW())
               AND ($1::text IS NULL OR meeting_id = $1)
             ORDER BY meeting_version ASC, created_at ASC
             LIMIT 25
             FOR UPDATE SKIP LOCKED
           )
           UPDATE p2p_event_outbox o
           SET claim_token = $2, lease_until = $3::timestamptz
           FROM next_rows
           WHERE o.id = next_rows.id
           RETURNING o.id, o.workspace_id, o.meeting_id, o.meeting_version, o.topic, o.payload_json, o.target_user_ids_json`,
          [meetingId ?? null, claimToken, leaseUntilIso]
        )
        .catch(() => []);
      let dispatched = 0;
      for (const row of claimed) {
        try {
          if (row.topic === 'rtc.call.answered') {
            const mtgStatus = await ctx.db.query<Pick<P2pMeetingRow, 'status'>>(
              'SELECT status FROM p2p_meetings WHERE id = $1 LIMIT 1',
              [row.meeting_id]
            );
            if (!mtgStatus[0] || mtgStatus[0].status !== 'active') {
              await ctx.db
                .query(
                  `UPDATE p2p_event_outbox SET expired_at = NOW(), claim_token = NULL, lease_until = NULL WHERE id = $1 AND claim_token = $2`,
                  [row.id, claimToken]
                )
                .catch(() => {});
              continue;
            }
          }
          const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
          // Never recover a private call by re-resolving today's channel membership.
          // Undefined/empty targets mean broadcast in some event transports.
          const targetUserIds: unknown = JSON.parse(row.target_user_ids_json ?? 'null');
          if (!Array.isArray(targetUserIds) || !targetUserIds.length ||
              !targetUserIds.every(id => typeof id === 'string' && id.trim() && id.trim() !== '*')) {
            throw new Error('Missing or invalid P2P recipient snapshot');
          }
          // Phase 2: Publish FIRST, then ack dispatched_at = NOW() ONLY AFTER publish succeeds!
          ctx.events.publish(row.topic, payload, targetUserIds, row.workspace_id);
          await ctx.db.query(
            `UPDATE p2p_event_outbox
             SET dispatched_at = NOW(), claim_token = NULL, lease_until = NULL
             WHERE id = $1 AND claim_token = $2`,
            [row.id, claimToken]
          );
          dispatched++;
        } catch {
          await ctx.db
            .query(
              `UPDATE p2p_event_outbox SET claim_token = NULL, lease_until = NOW() + INTERVAL '5 seconds' WHERE id = $1 AND claim_token = $2 AND dispatched_at IS NULL`,
              [row.id, claimToken]
            )
            .catch(() => {});
        }
      }
      return dispatched;
    };

    const finalizeMeeting = async (
      meeting: P2pMeetingRow,
      reason: string
    ): Promise<P2pMeetingRow> => {
      const existingTimer = ringTimers.get(meeting.id);
      if (existingTimer) {
        clearTimeout(existingTimer);
        ringTimers.delete(meeting.id);
      }

      const peerIds = Array.from(activePeersByMeeting.get(meeting.id)?.keys() ?? []);
      const updatedRows = await ctx.db.query<P2pMeetingRow>(
        `WITH ended_mtg AS (
           UPDATE p2p_meetings
           SET status = 'ended', end_reason = $1, ended_at = NOW(), state_version = state_version + 1
           WHERE id = $2 AND workspace_id = $3 AND status = 'active'
           RETURNING *
         ),
         outbox_end AS (
           INSERT INTO p2p_event_outbox (
             id, workspace_id, meeting_id, meeting_version, topic, payload_json, target_user_ids_json
           )
           SELECT
             'evt_p2p_end_' || em.id,
             em.workspace_id,
             em.id,
             em.state_version,
             'rtc.p2p.ended',
             json_build_object(
               'eventId', 'evt_p2p_end_' || em.id,
               'id', em.id,
               'meetingId', em.id,
               'meetingVersion', em.state_version,
               'roomId', em.room_id,
               'roomName', em.room_name,
               'channelId', em.channel_id,
               'providerPluginId', 'official.rtc-p2p',
               'endReason', em.end_reason,
               'emittedAtMs', (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint
             )::text,
             (
               SELECT COALESCE(json_agg(uid ORDER BY uid), '[]'::json)::text
               FROM (
                 SELECT em.host_id AS uid
                 UNION
                 SELECT mp.user_id AS uid FROM p2p_meeting_participants mp WHERE mp.meeting_id = em.id
                 UNION
                 SELECT ci.callee_id AS uid FROM p2p_call_invites ci WHERE ci.meeting_id = em.id
                 UNION
                 SELECT ci.inviter_id AS uid FROM p2p_call_invites ci WHERE ci.meeting_id = em.id
                 UNION
                 SELECT unnest($4::text[]) AS uid
               ) recipients
               WHERE uid IS NOT NULL AND uid <> ''
             )
           FROM ended_mtg em
           ON CONFLICT (id) DO NOTHING
           RETURNING id
         )
         SELECT em.* FROM ended_mtg em`,
        [reason, meeting.id, meeting.workspace_id, peerIds]
      );
      if (updatedRows.length === 0) {
        const reread = await ctx.db.query<P2pMeetingRow>(
          `SELECT * FROM p2p_meetings WHERE id = $1 AND workspace_id = $2 LIMIT 1`,
          [meeting.id, meeting.workspace_id]
        );
        await flushPendingP2pOutboxEvents(meeting.id).catch(() => {});
        return reread[0] ?? { ...meeting, status: 'ended', end_reason: meeting.end_reason ?? reason };
      }
      const endedMeeting = updatedRows[0]!;

      // Cancel any still-ringing invites and notify callees to stop ringing immediately
      const cancelledInvites = await ctx.db.query<P2pInviteRow>(
        `UPDATE p2p_call_invites
         SET status = 'cancelled', responded_at = NOW()
         WHERE meeting_id = $1 AND workspace_id = $2 AND status = 'ringing'
         RETURNING *`,
        [meeting.id, meeting.workspace_id]
      );

      activePeersByMeeting.delete(meeting.id);
      clearMeetingMailboxes(meeting.id);

      for (const inv of cancelledInvites) {
        ctx.events.publish(
          'rtc.call.cancelled',
          {
            inviteId: inv.id,
            meetingId: meeting.id,
            roomId: meeting.room_id,
            calleeId: inv.callee_id,
            providerPluginId: 'official.rtc-p2p',
            reason,
          },
          [inv.callee_id, meeting.host_id],
          meeting.workspace_id
        );
      }

      await updateChatCard(endedMeeting, endReasonDisplay(reason));
      // Normal & crash-recovery paths BOTH use the exact same persisted target_user_ids_json in p2p_event_outbox!
      await flushPendingP2pOutboxEvents(endedMeeting.id);

      void ctx.domainEvents
        .emit({
          type: 'rtc.p2p.ended',
          data: {
            meetingId: endedMeeting.id,
            roomId: endedMeeting.room_id,
            roomName: endedMeeting.room_name,
            endReason: reason,
          },
          workspaceId: meeting.workspace_id,
          resourceUri: buildResourceUri({
            workspaceId: meeting.workspace_id,
            pluginId: 'official.rtc-p2p',
            entityType: 'meeting',
            entityId: endedMeeting.id,
          }),
        })
        .catch(() => {});

      return endedMeeting;
    };

    const scheduleRingTimeout = (meetingId: string, workspaceId: string) => {
      const prev = ringTimers.get(meetingId);
      if (prev) clearTimeout(prev);
      const timer = setTimeout(() => {
        ringTimers.delete(meetingId);
        if (disposed) return;
        void (async () => {
          const mRows = await ctx.db.query<P2pMeetingRow>(
            `SELECT * FROM p2p_meetings WHERE id = $1 AND workspace_id = $2 AND status = 'active'`,
            [meetingId, workspaceId]
          );
          const meeting = mRows[0];
          if (!meeting) return;

          const missed = await ctx.db.query<P2pInviteRow>(
            `UPDATE p2p_call_invites
             SET status = 'missed', responded_at = NOW()
             WHERE meeting_id = $1 AND workspace_id = $2 AND status = 'ringing'
             RETURNING *`,
            [meetingId, workspaceId]
          );
          for (const inv of missed) {
            ctx.events.publish(
              'rtc.call.missed',
              {
                inviteId: inv.id,
                meetingId: meeting.id,
                roomId: meeting.room_id,
                calleeId: inv.callee_id,
                calleeName: inv.callee_name,
                providerPluginId: 'official.rtc-p2p',
              },
              [inv.callee_id, inv.inviter_id],
              workspaceId
            );
          }

          const peers = getPeerList(meetingId);
          if (meeting.mode === 'call' && peers.length <= 1) {
            await finalizeMeeting(meeting, 'call_missed');
          }
        })().catch(() => {});
      }, RING_TIMEOUT_MS);
      timer.unref?.();
      ringTimers.set(meetingId, timer);
    };

    // Periodic stale-peer sweep so disconnected browser tabs/apps never leave zombie rooms
    const sweepTimer = setInterval(() => {
      if (disposed) return;
      const now = Date.now();
      for (const [meetingId, peerMap] of Array.from(activePeersByMeeting.entries())) {
        const evicted: P2pPeerState[] = [];
        for (const [uid, peer] of Array.from(peerMap.entries())) {
          if (now - peer.lastSeenAt > STALE_PEER_MS) {
            peerMap.delete(uid);
            evicted.push(peer);
          }
        }
        if (evicted.length === 0) continue;

        void (async () => {
          const rows = await ctx.db.query<P2pMeetingRow>(
            `SELECT * FROM p2p_meetings WHERE id = $1 AND status = 'active'`,
            [meetingId]
          );
          const meeting = rows[0];
          if (!meeting) {
            activePeersByMeeting.delete(meetingId);
            return;
          }
          const recipients = resolveMeetingRecipientsSync(meeting, evicted.map((e) => e.userId));
          for (const gone of evicted) {
            ctx.events.publish(
              'rtc.p2p.peer_left',
              {
                meetingId: meeting.id,
                roomId: meeting.room_id,
                userId: gone.userId,
                displayName: gone.displayName,
                reason: 'timeout',
              },
              recipients,
              meeting.workspace_id
            );
          }
          broadcastRoster(meeting);

          const pending = await listPendingInvitesForMeeting(
            meeting.id,
            meeting.workspace_id,
            meeting.mode
          );
          const remaining = peerMap.size;
          if (meeting.mode === 'call' && remaining <= 1 && pending.length === 0) {
            await finalizeMeeting(meeting, remaining === 0 ? 'all_left' : 'peer_left');
          } else if (meeting.mode === 'meeting' && remaining === 0 && pending.length === 0) {
            await finalizeMeeting(meeting, 'all_left');
          }
        })().catch(() => {});
      }
      void flushPendingP2pOutboxEvents().catch(() => {});
    }, SWEEP_INTERVAL_MS);
    sweepTimer.unref?.();
    const startupP2pOutboxTimer = setTimeout(() => {
      if (!disposed) void flushPendingP2pOutboxEvents().catch(() => {});
    }, 20);
    startupP2pOutboxTimer.unref?.();

    const registerPeerInMeeting = (
      meeting: P2pMeetingRow,
      principal: Principal,
      initialMic: 'on' | 'off',
      initialCamera: 'on' | 'off'
    ): P2pPeerState => {
      const now = Date.now();
      const map = getPeerMap(meeting.id);
      const existing = map.get(principal.id);
      const state: P2pPeerState = {
        userId: principal.id,
        displayName: principal.displayName,
        username: principal.username,
        isHost: principal.id === meeting.host_id,
        joinedAt: existing?.joinedAt ?? now,
        lastSeenAt: now,
        micOn: initialMic === 'on',
        cameraOn: initialCamera === 'on',
        screenOn: false,
      };
      map.set(principal.id, state);
      return state;
    };

    const resolveUserDisplayName = async (
      workspaceId: string,
      userId: string
    ): Promise<string> => {
      const dir = ctx.identity.getDirectoryProvider();
      if (dir) {
        try {
          const users = await dir.listUsers(workspaceId);
          const hit = users.find((u) => u.id === userId);
          if (hit?.displayName) return hit.displayName;
        } catch {
          // ignore
        }
      }
      return userId;
    };

    const ensureMeetingShareToken = async (row: P2pMeetingRow): Promise<string> => {
      if (row.share_token && row.share_token.trim()) {
        return row.share_token.trim();
      }
      const nextToken = generateP2pShareToken();
      await ctx.db.query(`UPDATE p2p_meetings SET share_token = $1 WHERE id = $2`, [
        nextToken,
        row.id,
      ]);
      row.share_token = nextToken;
      return nextToken;
    };

    const loadPublicMeetingByToken = async (token: string): Promise<P2pMeetingRow | null> => {
      const clean = String(token ?? '').trim();
      if (!clean || clean.length > 64) return null;
      const rows = await ctx.db.query<P2pMeetingRow>(
        `SELECT * FROM p2p_meetings WHERE share_token = $1 LIMIT 1`,
        [clean]
      );
      return rows[0] ?? null;
    };

    const canManageShareFor = (principal: Principal, meeting: P2pMeetingRow): boolean =>
      meeting.host_id === principal.id ||
      principal.permissions.includes('*') ||
      ctx.security.checkPermission(principal, 'rtc.p2p.configure').allowed;

    const createMeetingInternal = async (
      input: {
        roomName?: string;
        channelId?: string | null;
        callType?: 'audio' | 'video';
        mode?: 'call' | 'meeting';
        calleeIds?: string[];
      },
      principal: Principal
    ): Promise<{
      meeting: {
        id: string;
        roomId: string;
        roomName: string;
        channelId: string | null;
        hostId: string;
        hostName: string;
        status: 'active' | 'ended';
        callType: 'audio' | 'video';
        mode: 'call' | 'meeting';
        shareToken: string;
        publicJoinEnabled: boolean;
        createdAt: string;
      };
      session: P2pJoinSession;
      invites: P2pCallInviteSummary[];
    }> => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const { publicConfig, iceServers } = await loadConfig();

      const mode: 'call' | 'meeting' = input.mode === 'call' ? 'call' : 'meeting';
      const callType: 'audio' | 'video' = input.callType === 'video' ? 'video' : 'audio';
      const roomName =
        String(input.roomName ?? '').trim() ||
        (mode === 'call'
          ? callType === 'video'
            ? `${principal.displayName} 的视频通话`
            : `${principal.displayName} 的语音通话`
          : `${principal.displayName} 的免费会议室`);
      const channelId = input.channelId ? String(input.channelId).trim() : null;

      const meetingId = `p2p_${randomUUID().slice(0, 12)}`;
      const roomId = `p2prm-${randomUUID().slice(0, 10)}`;
      const shareToken = generateP2pShareToken();
      const cardId = channelId ? `card_p2p_${meetingId}` : null;

      const rows = await ctx.db.query<P2pMeetingRow>(
        `INSERT INTO p2p_meetings
          (id, workspace_id, channel_id, room_id, room_name, host_id, host_name, status, card_id, call_type, mode, share_token, public_join_enabled)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8, $9, $10, $11, TRUE)
         RETURNING *`,
        [
          meetingId,
          principal.workspaceId,
          channelId,
          roomId,
          roomName,
          principal.id,
          principal.displayName,
          cardId,
          callType,
          mode,
          shareToken,
        ]
      );
      const meeting = rows[0]!;

      // Caller starts with mic ON (and camera ON if video call); meeting creator joins with mic OFF
      const initialMic: 'on' | 'off' = mode === 'call' ? 'on' : 'off';
      const initialCamera: 'on' | 'off' = mode === 'call' && callType === 'video' ? 'on' : 'off';
      const joinSource: P2pJoinSession['joinSource'] =
        mode === 'call' ? 'caller' : 'meeting_join';

      registerPeerInMeeting(meeting, principal, initialMic, initialCamera);
      await recordMeetingParticipant(meeting.id, principal.id);

      // Post A2UI interactive card to IM channel if linked
      if (channelId) {
        const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        if (messaging) {
          try {
            await messaging.sendInteractiveCard({
              channelId,
              senderId: principal.id,
              senderName: principal.displayName,
              card: buildP2pMeetingCard(meeting),
            });
          } catch (err) {
            ctx.logger.warn('Failed to send P2P call card to IM channel', {
              channelId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
        // Protocol v2 bidirectional entity link: meeting -> channel
        void ctx.links
          ?.link({
            fromUri: buildResourceUri({
              workspaceId: principal.workspaceId,
              pluginId: 'official.rtc-p2p',
              entityType: 'meeting',
              entityId: meeting.id,
            }),
            toUri: buildResourceUri({
              workspaceId: principal.workspaceId,
              pluginId: 'official.im',
              entityType: 'channel',
              entityId: channelId,
            }),
            relation: 'related',
            principal,
          })
          .catch(() => {});
      }

      // Create ring invites for callees (deduped, excluding self)
      const uniqueCallees = Array.from(
        new Set((input.calleeIds ?? []).map((id) => String(id ?? '').trim()).filter((id) => id && id !== principal.id))
      ).slice(0, publicConfig.maxMeshPeers - 1);

      const createdInvites: P2pCallInviteSummary[] = [];
      for (const calleeId of uniqueCallees) {
        const calleeName = await resolveUserDisplayName(principal.workspaceId, calleeId);
        const inviteId = `p2pinv_${randomUUID().slice(0, 12)}`;
        const invRows = await ctx.db.query<P2pInviteRow>(
          `INSERT INTO p2p_call_invites
            (id, workspace_id, meeting_id, room_id, room_name, channel_id, call_type, inviter_id, inviter_name, callee_id, callee_name, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'ringing')
           RETURNING *`,
          [
            inviteId,
            principal.workspaceId,
            meeting.id,
            meeting.room_id,
            meeting.room_name,
            channelId,
            callType,
            principal.id,
            principal.displayName,
            calleeId,
            calleeName,
          ]
        );
        const invRow = invRows[0]!;
        const summary: P2pCallInviteSummary = {
          inviteId: invRow.id,
          meetingId: meeting.id,
          roomId: meeting.room_id,
          roomName: meeting.room_name,
          channelId,
          callType,
          mode,
          providerPluginId: 'official.rtc-p2p',
          inviterId: principal.id,
          inviterName: principal.displayName,
          calleeId,
          calleeName,
          status: 'ringing',
          createdAt: toIso(invRow.created_at) ?? new Date().toISOString(),
        };
        createdInvites.push(summary);

        ctx.events.publish('rtc.call.incoming', summary, [calleeId], principal.workspaceId);
      }

      if (createdInvites.length > 0) {
        scheduleRingTimeout(meeting.id, principal.workspaceId);
      }

      const startedRecipients = await resolveMeetingEventRecipients(
        meeting,
        createdInvites.map((i) => i.calleeId)
      );
      ctx.events.publish(
        'rtc.p2p.started',
        {
          id: meeting.id,
          meetingId: meeting.id,
          roomId: meeting.room_id,
          roomName: meeting.room_name,
          channelId,
          hostId: principal.id,
          hostName: principal.displayName,
          callType,
          mode,
          providerPluginId: 'official.rtc-p2p',
        },
        startedRecipients,
        principal.workspaceId
      );

      void ctx.domainEvents
        ?.emit({
          type: 'rtc.p2p.started',
          data: {
            meetingId: meeting.id,
            roomId: meeting.room_id,
            roomName: meeting.room_name,
            channelId,
            callType,
            mode,
          },
          workspaceId: principal.workspaceId,
          principal,
          resourceUri: buildResourceUri({
            workspaceId: principal.workspaceId,
            pluginId: 'official.rtc-p2p',
            entityType: 'meeting',
            entityId: meeting.id,
          }),
        })
        .catch(() => {});

      const session: P2pJoinSession = {
        providerPluginId: 'official.rtc-p2p',
        meetingId: meeting.id,
        roomId: meeting.room_id,
        roomName: meeting.room_name,
        channelId,
        mode,
        callType,
        joinSource,
        initialMic,
        initialCamera,
        selfUserId: principal.id,
        selfDisplayName: principal.displayName,
        selfUsername: principal.username,
        hostId: meeting.host_id,
        hostName: meeting.host_name,
        isHost: true,
        shareToken: meeting.share_token ?? shareToken,
        publicJoinEnabled: meeting.public_join_enabled !== false,
        maxMeshPeers: publicConfig.maxMeshPeers,
        iceServers,
        peers: getPeerList(meeting.id),
        pendingInvites: createdInvites,
      };

      return {
        meeting: {
          id: meeting.id,
          roomId: meeting.room_id,
          roomName: meeting.room_name,
          channelId: meeting.channel_id,
          hostId: meeting.host_id,
          hostName: meeting.host_name,
          status: meeting.status,
          callType: meeting.call_type,
          mode: meeting.mode,
          shareToken: meeting.share_token ?? shareToken,
          publicJoinEnabled: meeting.public_join_enabled !== false,
          createdAt: toIso(meeting.created_at) ?? new Date().toISOString(),
        },
        session,
        invites: createdInvites,
      };
    };

    const joinMeetingInternal = async (
      meetingId: string,
      principal: Principal,
      opts: {
        joinSource: P2pJoinSession['joinSource'];
        initialMic: 'on' | 'off';
        initialCamera: 'on' | 'off';
        commitInviteId?: string;
      }
    ): Promise<P2pJoinSession> => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const rows = await ctx.db.query<P2pMeetingRow>(
        `SELECT * FROM p2p_meetings WHERE id = $1 AND workspace_id = $2`,
        [meetingId, principal.workspaceId]
      );
      const meeting = rows[0];
      if (!meeting) {
        throw new Error('该 P2P 通话或房间不存在');
      }
      if (meeting.status !== 'active') {
        throw new Error('该通话或房间已结束');
      }

      // Run config load, capacity check, and share token ensure BEFORE committing invite acceptance
      // so capacity/config failures NEVER mutate p2p_call_invites to 'accepted' ("已接听但未入会").
      const { publicConfig, iceServers } = await loadConfig();
      const peerMap = getPeerMap(meeting.id);
      if (!peerMap.has(principal.id) && peerMap.size >= publicConfig.maxMeshPeers) {
        throw new Error(
          `当前免费 P2P 房间已达上限（${publicConfig.maxMeshPeers} 人）。如需更大规模多人会议，请切换至 TyTalk 云端引擎。`
        );
      }
      const shareToken = await ensureMeetingShareToken(meeting);
      // Pre-load pending invites BEFORE the 4-CTE accept commit so the 4-CTE SQL transaction
      // is the SINGLE, IRREVERSIBLE business commit point (zero post-commit rollback!).
      const prePendingInvites = await listPendingInvitesForMeeting(
        meeting.id,
        meeting.workspace_id,
        meeting.mode
      ).catch(() => []);

      let committedInvite: P2pInviteRow | undefined;
      let committedMeetingVersion = Number(meeting.state_version ?? 1) || 1;
      if (opts.commitInviteId) {
        // Single atomic 4-CTE SQL transaction: lock active p2p_meetings + bump state_version +
        // claim ringing -> accepted + insert p2p_meeting_participants + persist 'evt_p2p_ans_<inviteId>' outbox!
        const committedRows = await ctx.db.query<P2pInviteRow & { meeting_state_version: number | string }>(
          `WITH locked_meeting AS (
             UPDATE p2p_meetings
             SET state_version = state_version + 1
             WHERE id = $2
               AND workspace_id = $3
               AND status = 'active'
               AND EXISTS (
                 SELECT 1 FROM p2p_call_invites
                 WHERE id = $1 AND workspace_id = $3 AND meeting_id = $2 AND status = 'ringing'
               )
             RETURNING id, state_version
           ),
           committed_invite AS (
             UPDATE p2p_call_invites
             SET status = 'accepted', responded_at = NOW()
             WHERE id = $1
               AND workspace_id = $3
               AND meeting_id IN (SELECT id FROM locked_meeting)
               AND status = 'ringing'
             RETURNING *
           ),
           upserted_participant AS (
             INSERT INTO p2p_meeting_participants (meeting_id, user_id, last_seen_at)
             SELECT ci.meeting_id, $4, NOW()
             FROM committed_invite ci
             ON CONFLICT (meeting_id, user_id) DO UPDATE SET last_seen_at = NOW()
             RETURNING meeting_id
           ),
           outbox_event AS (
             INSERT INTO p2p_event_outbox (
               id, workspace_id, meeting_id, meeting_version, topic, payload_json, target_user_ids_json
             )
             SELECT
               'evt_p2p_ans_' || ci.id,
               ci.workspace_id,
               ci.meeting_id,
               lm.state_version,
               'rtc.call.answered',
               json_build_object(
                 'eventId', 'evt_p2p_ans_' || ci.id,
                 'inviteId', ci.id,
                 'meetingId', ci.meeting_id,
                 'meetingVersion', lm.state_version,
                 'roomId', ci.room_id,
                 'calleeId', ci.callee_id,
                 'calleeName', ci.callee_name,
                 'providerPluginId', 'official.rtc-p2p',
                 'emittedAtMs', (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint
               )::text,
               json_build_array(ci.inviter_id, ci.callee_id)::text
             FROM committed_invite ci
             JOIN locked_meeting lm ON lm.id = ci.meeting_id
             ON CONFLICT (id) DO NOTHING
             RETURNING id
           )
           SELECT ci.*, lm.state_version AS meeting_state_version
           FROM committed_invite ci
           JOIN locked_meeting lm ON lm.id = ci.meeting_id`,
          [opts.commitInviteId, meeting.id, principal.workspaceId, principal.id]
        );
        const committedRow = committedRows[0];
        if (!committedRow) {
          const [latestMtg, latestInv] = await Promise.all([
            ctx.db.query<Pick<P2pMeetingRow, 'status'>>(
              `SELECT status FROM p2p_meetings WHERE id = $1 AND workspace_id = $2 LIMIT 1`,
              [meeting.id, principal.workspaceId]
            ),
            ctx.db.query<Pick<P2pInviteRow, 'status'>>(
              `SELECT status FROM p2p_call_invites WHERE id = $1 AND workspace_id = $2 LIMIT 1`,
              [opts.commitInviteId, principal.workspaceId]
            ),
          ]);
          if (!latestMtg[0] || latestMtg[0].status !== 'active') {
            throw new Error('该通话已结束');
          }
          if (latestInv[0]?.status === 'accepted') {
            throw new Error('该通话已在其他设备接听');
          }
          throw new Error('该呼叫已取消、拒绝或超时');
        }
        committedInvite = committedRow;
        committedMeetingVersion = Number(committedRow.meeting_state_version) || committedMeetingVersion;
      }

      // Post-commit phase: 4-CTE accept commit above is IRREVERSIBLE (zero rollbackP2pAccept split!).
      const existingPeerIds = Array.from(peerMap.keys()).filter((id) => id !== principal.id);
      const joinedPeer = registerPeerInMeeting(
        meeting,
        principal,
        opts.initialMic,
        opts.initialCamera
      );
      if (!committedInvite) {
        await recordMeetingParticipant(meeting.id, principal.id);
      }

      if (committedInvite) {
        await flushPendingP2pOutboxEvents(meeting.id).catch(() => {});
      }

      if (existingPeerIds.length > 0) {
        ctx.events.publish(
          'rtc.p2p.peer_joined',
          {
            meetingId: meeting.id,
            meetingVersion: committedMeetingVersion,
            emittedAtMs: Date.now(),
            roomId: meeting.room_id,
            peer: joinedPeer,
          },
          existingPeerIds,
          meeting.workspace_id
        );
      }
      broadcastRoster(meeting);

      const pendingInvites = opts.commitInviteId
        ? prePendingInvites.filter((inv) => inv.inviteId !== opts.commitInviteId)
        : prePendingInvites;

      return {
        providerPluginId: 'official.rtc-p2p',
        meetingId: meeting.id,
        roomId: meeting.room_id,
        roomName: meeting.room_name,
        channelId: meeting.channel_id,
        mode: meeting.mode,
        callType: meeting.call_type,
        joinSource: opts.joinSource,
        initialMic: opts.initialMic,
        initialCamera: opts.initialCamera,
        selfUserId: principal.id,
        selfDisplayName: principal.displayName,
        selfUsername: principal.username,
        hostId: meeting.host_id,
        hostName: meeting.host_name,
        isHost: principal.id === meeting.host_id,
        shareToken,
        publicJoinEnabled: meeting.public_join_enabled !== false,
        maxMeshPeers: publicConfig.maxMeshPeers,
        iceServers,
        peers: getPeerList(meeting.id),
        pendingInvites,
      };
    };

    // ==================== Actions ====================

    ctx.actions.register('get_config', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const { publicConfig } = await loadConfig();
      const canConfigure = ctx.security.checkPermission(principal, 'rtc.p2p.configure').allowed;
      return { config: publicConfig, canConfigure };
    });

    ctx.actions.register('save_config', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.p2p.configure');
      const stunUrls = parseUrlList(payload.stunUrls, DEFAULT_PUBLIC_STUN_URLS);
      const effectiveStun = stunUrls.length > 0 ? stunUrls : [...DEFAULT_PUBLIC_STUN_URLS];
      const turnUrls = parseUrlList(payload.turnUrls, []);
      const turnUsername = String(payload.turnUsername ?? '').trim();
      const rawMax = Number(payload.maxMeshPeers ?? DEFAULT_MAX_MESH_PEERS);
      const maxMeshPeers = Number.isFinite(rawMax)
        ? Math.min(12, Math.max(2, Math.floor(rawMax)))
        : DEFAULT_MAX_MESH_PEERS;

      const pairs: Array<[string, string]> = [
        ['stunUrls', JSON.stringify(effectiveStun)],
        ['turnUrls', JSON.stringify(turnUrls)],
        ['turnUsername', turnUsername],
        ['maxMeshPeers', String(maxMeshPeers)],
      ];
      for (const [k, v] of pairs) {
        await ctx.db.query(
          `INSERT INTO p2p_config (key, value) VALUES ($1, $2)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          [k, v]
        );
      }

      if (payload.clearTurnCredential === true) {
        await ctx.secrets.delete('turn_credential');
      } else if (typeof payload.turnCredential === 'string' && payload.turnCredential.trim()) {
        await ctx.secrets.set('turn_credential', payload.turnCredential.trim());
      }

      await ctx.security.audit({
        principal,
        action: 'rtc.p2p.save_config',
        resource: 'p2p_config',
        decision: 'allow',
        metadata: { stunCount: effectiveStun.length, turnCount: turnUrls.length, maxMeshPeers },
      });

      const { publicConfig } = await loadConfig();
      return { ok: true, config: publicConfig };
    });

    ctx.actions.register('start_meeting', async (payload, { principal }) => {
      return createMeetingInternal(
        {
          roomName: typeof payload.roomName === 'string' ? payload.roomName : typeof payload.title === 'string' ? payload.title : undefined,
          channelId: typeof payload.channelId === 'string' ? payload.channelId : null,
          callType: payload.callType === 'video' ? 'video' : 'audio',
          mode: 'meeting',
        },
        principal
      );
    });

    ctx.actions.register('start_call', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const calleeIds = Array.isArray(payload.calleeIds)
        ? payload.calleeIds.map(String)
        : [];
      const { available, busyUserIds } = await screenRtcInvites(ctx, principal, calleeIds,
        payload.callType === 'video' ? 'video' : 'audio', payload.channelId ? String(payload.channelId) : null);
      if (busyUserIds.length && !available.length) return { busy: true, busyUserIds, invites: [] };
      const started = await createMeetingInternal(
        {
          roomName: typeof payload.roomName === 'string' ? payload.roomName : typeof payload.title === 'string' ? payload.title : undefined,
          channelId: typeof payload.channelId === 'string' ? payload.channelId : null,
          callType: payload.callType === 'video' ? 'video' : 'audio',
          mode: 'call',
          calleeIds: available,
        },
        principal
      );
      return { ...started, busyUserIds };
    });

    ctx.actions.register('invite_call', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meetingId = String(payload.meetingId ?? '').trim();
      const calleeIds = Array.isArray(payload.calleeIds) ? payload.calleeIds.map(String) : [];
      if (!meetingId || calleeIds.length === 0) {
        throw new Error('请指定房间 ID 和要呼叫的成员');
      }
      const rows = await ctx.db.query<P2pMeetingRow>(
        `SELECT * FROM p2p_meetings WHERE id = $1 AND workspace_id = $2 AND status = 'active'`,
        [meetingId, principal.workspaceId]
      );
      const meeting = rows[0];
      if (!meeting) throw new Error('该通话或房间已结束');
      await assertCanAccessMeeting(meeting, principal, '仅当前房间成员可邀请其他成员加入');

      const { publicConfig } = await loadConfig();
      const peerMap = getPeerMap(meeting.id);
      const uniqueTargets = Array.from(
        new Set(calleeIds.map((id) => id.trim()).filter((id) => id && id !== principal.id && !peerMap.has(id)))
      ).slice(0, Math.max(1, publicConfig.maxMeshPeers - peerMap.size));

      const { available, busyUserIds } = await screenRtcInvites(ctx, principal, uniqueTargets,
        meeting.call_type, meeting.channel_id);
      const invites: P2pCallInviteSummary[] = [];
      for (const calleeId of available) {
        const calleeName = await resolveUserDisplayName(principal.workspaceId, calleeId);
        const inviteId = `p2pinv_${randomUUID().slice(0, 12)}`;
        const invRows = await ctx.db.query<P2pInviteRow>(
          `INSERT INTO p2p_call_invites
            (id, workspace_id, meeting_id, room_id, room_name, channel_id, call_type, inviter_id, inviter_name, callee_id, callee_name, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'ringing')
           RETURNING *`,
          [
            inviteId,
            principal.workspaceId,
            meeting.id,
            meeting.room_id,
            meeting.room_name,
            meeting.channel_id,
            meeting.call_type,
            principal.id,
            principal.displayName,
            calleeId,
            calleeName,
          ]
        );
        const invRow = invRows[0]!;
        const summary: P2pCallInviteSummary = {
          inviteId: invRow.id,
          meetingId: meeting.id,
          roomId: meeting.room_id,
          roomName: meeting.room_name,
          channelId: meeting.channel_id,
          callType: meeting.call_type,
          mode: meeting.mode,
          providerPluginId: 'official.rtc-p2p',
          inviterId: principal.id,
          inviterName: principal.displayName,
          calleeId,
          calleeName,
          status: 'ringing',
          createdAt: toIso(invRow.created_at) ?? new Date().toISOString(),
        };
        invites.push(summary);
        ctx.events.publish('rtc.call.incoming', summary, [calleeId], principal.workspaceId);
      }

      if (invites.length > 0) {
        scheduleRingTimeout(meeting.id, principal.workspaceId);
      }
      return { invites, busyUserIds };
    });

    ctx.actions.register('respond_call', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const inviteId = String(payload.inviteId ?? '').trim();
      const meetingId = String(payload.meetingId ?? '').trim();
      const decision = payload.decision === 'accept' ? 'accept' : 'decline';

      const invRows = inviteId
        ? await ctx.db.query<P2pInviteRow>(
            `SELECT * FROM p2p_call_invites WHERE id = $1 AND workspace_id = $2`,
            [inviteId, principal.workspaceId]
          )
        : await ctx.db.query<P2pInviteRow>(
            `SELECT * FROM p2p_call_invites
             WHERE meeting_id = $1 AND callee_id = $2 AND workspace_id = $3 AND status = 'ringing'
             ORDER BY created_at DESC LIMIT 1`,
            [meetingId, principal.id, principal.workspaceId]
          );
      const invite = invRows[0];
      if (!invite || invite.callee_id !== principal.id) {
        throw new Error('未找到对应的通话邀请');
      }

      const mRows = await ctx.db.query<P2pMeetingRow>(
        `SELECT * FROM p2p_meetings WHERE id = $1 AND workspace_id = $2`,
        [invite.meeting_id, principal.workspaceId]
      );
      const meeting = mRows[0];
      if (!meeting || meeting.status !== 'active') {
        await ctx.db.query(
          `UPDATE p2p_call_invites SET status = 'cancelled', responded_at = NOW()
           WHERE id = $1 AND workspace_id = $2 AND callee_id = $3 AND status = 'ringing'`,
          [invite.id, principal.workspaceId, principal.id]
        );
        throw new Error('该通话已结束');
      }

      const busy = payload.decision === 'busy' || (decision === 'accept' &&
        (await busyRtcUsers(ctx, principal.workspaceId, [principal.id], meeting.id)).has(principal.id));
      if (decision === 'accept' && !busy) {
        const session = await joinMeetingInternal(meeting.id, principal, {
          joinSource: 'callee_accept',
          initialMic: 'on',
          initialCamera: meeting.call_type === 'video' && meeting.mode !== 'meeting' ? 'on' : 'off',
          commitInviteId: invite.id,
        });
        return { accepted: true, session };
      }

      // Declined (atomically locked against active meeting so hangup-then-decline never emits declined)
      const declinedRows = await ctx.db.query<P2pInviteRow>(
        `WITH locked_meeting AS (
           SELECT id FROM p2p_meetings WHERE id = $2 AND workspace_id = $3 AND status = 'active' FOR UPDATE
         )
         UPDATE p2p_call_invites
         SET status = $4, responded_at = NOW()
         WHERE id = $1
           AND workspace_id = $3
           AND meeting_id IN (SELECT id FROM locked_meeting)
           AND status = 'ringing'
         RETURNING *`,
        [invite.id, meeting.id, principal.workspaceId, busy ? 'busy' : 'declined']
      );
      if (!declinedRows[0]) {
        return { accepted: false };
      }
      ctx.events.publish(
        'rtc.call.declined',
        {
          status: busy ? 'busy' : 'declined',
          inviteId: invite.id,
          meetingId: meeting.id,
          roomId: meeting.room_id,
          calleeId: principal.id,
          calleeName: principal.displayName,
          providerPluginId: 'official.rtc-p2p',
        },
        [invite.inviter_id, principal.id],
        principal.workspaceId
      );

      // If this was a call with no other peers and no remaining ringing invites, auto-end call cleanly
      const pending = await listPendingInvitesForMeeting(
        meeting.id,
        principal.workspaceId,
        meeting.mode
      );
      const peers = getPeerList(meeting.id);
      if (meeting.mode === 'call' && peers.length <= 1 && pending.length === 0) {
        await finalizeMeeting(meeting, busy ? 'call_busy' : 'call_declined');
      }
      return { accepted: false, status: busy ? 'busy' : 'declined' };
    });

    ctx.actions.register('list_pending_incoming_calls', async (_payload, { principal }) => {
      if (!ctx.security.checkPermission(principal, 'rtc.meeting.start').allowed) {
        return { invites: [] };
      }
      const rows = await ctx.db.query<P2pInviteRow & { meeting_mode: 'call' | 'meeting' }>(
        `SELECT i.*, m.mode AS meeting_mode
         FROM p2p_call_invites i
         JOIN p2p_meetings m ON m.id = i.meeting_id
         WHERE i.workspace_id = $1 AND i.callee_id = $2 AND i.status = 'ringing' AND m.status = 'active'
         ORDER BY i.created_at DESC
         LIMIT 5`,
        [principal.workspaceId, principal.id]
      );
      const invites: P2pCallInviteSummary[] = rows.map((r) => ({
        inviteId: r.id,
        meetingId: r.meeting_id,
        roomId: r.room_id,
        roomName: r.room_name,
        channelId: r.channel_id,
        callType: r.call_type === 'video' ? 'video' : 'audio',
        mode: r.meeting_mode === 'call' ? 'call' : 'meeting',
        providerPluginId: 'official.rtc-p2p',
        inviterId: r.inviter_id,
        inviterName: r.inviter_name,
        calleeId: r.callee_id,
        calleeName: r.callee_name,
        status: r.status,
        createdAt: toIso(r.created_at) ?? new Date().toISOString(),
      }));
      return { invites };
    });

    ctx.actions.register('join_meeting', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meetingId = String(payload.meetingId ?? '').trim();
      const roomId = String(payload.roomId ?? '').trim();
      if (!meetingId && !roomId) throw new Error('meetingId is required');

      const lookupRows = meetingId
        ? await ctx.db.query<P2pMeetingRow>(
            `SELECT * FROM p2p_meetings WHERE id = $1 AND workspace_id = $2 LIMIT 1`,
            [meetingId, principal.workspaceId]
          )
        : await ctx.db.query<P2pMeetingRow>(
            `SELECT * FROM p2p_meetings WHERE room_id = $1 AND workspace_id = $2 ORDER BY created_at DESC LIMIT 1`,
            [roomId, principal.workspaceId]
          );
      const target = lookupRows[0];
      if (!target) {
        throw new Error('该 P2P 通话或房间不存在');
      }
      if (target.status !== 'active') {
        throw new Error('该通话或房间已结束');
      }
      const allowed = await canAccessMeeting(target, principal);
      if (!allowed) {
        const canJoinAdhocByRoomCode =
          target.mode === 'meeting' &&
          !target.channel_id &&
          !meetingId &&
          Boolean(roomId) &&
          roomId === target.room_id;
        if (!canJoinAdhocByRoomCode) {
          const err = new Error(
            target.mode === 'call'
              ? '无权加入他人的私密通话'
              : '无权加入他人的私密房间，请先获取房间号或邀请链接'
          );
          err.name = 'PermissionDeniedError';
          throw err;
        }
      }

      const session = await joinMeetingInternal(target.id, principal, {
        joinSource: 'meeting_join',
        initialMic: 'off',
        initialCamera: 'off',
      });
      return { session };
    });

    /**
     * WebRTC P2P Signaling Relay (SDP Offer / Answer / ICE Candidate / Media Stream Meta).
     * Strictly validated: BOTH sender and target must be active participants in the SAME
     * workspace and active meeting; delivered ONLY to `toUserId` via unicast `targetUserIds`.
     */
    ctx.actions.register('send_signal', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meetingId = String(payload.meetingId ?? '').trim();
      const toUserId = String(payload.toUserId ?? '').trim();
      const kind = String(payload.kind ?? '').trim();
      const allowedKinds = new Set(['offer', 'answer', 'ice_candidate', 'renegotiate', 'media_meta']);
      if (!meetingId || !toUserId || !allowedKinds.has(kind)) {
        throw new Error('无效的 WebRTC 信令参数');
      }
      if (toUserId === principal.id) {
        return { ok: true, skipped: true };
      }

      const rows = await ctx.db.query<P2pMeetingRow>(
        `SELECT * FROM p2p_meetings WHERE id = $1 AND workspace_id = $2 AND status = 'active'`,
        [meetingId, principal.workspaceId]
      );
      const meeting = rows[0];
      if (!meeting) {
        throw new Error('房间不存在或已结束，信令已丢弃');
      }

      const peerMap = getPeerMap(meeting.id);
      const senderPeer = peerMap.get(principal.id);
      if (!senderPeer) {
        throw new Error('仅当前房间成员可发送 WebRTC 信令');
      }
      senderPeer.lastSeenAt = Date.now();

      if (!peerMap.has(toUserId)) {
        return { ok: false, peerOffline: true };
      }

      const envelope: Record<string, unknown> = {
        meetingId: meeting.id,
        roomId: meeting.room_id,
        fromUserId: principal.id,
        fromDisplayName: principal.displayName,
        toUserId,
        kind,
        data: payload.data ?? null,
        ts: Date.now(),
      };
      const signalSeq = enqueueSignal(meeting.id, toUserId, envelope);
      envelope.signalSeq = signalSeq;

      ctx.events.publish('rtc.p2p.signal', envelope, [toUserId], meeting.workspace_id);

      return { ok: true, signalSeq };
    });

    /**
     * Lossless WebRTC signal mailbox drain for accept↔mount race recovery and HTTP fallback.
     */
    ctx.actions.register('drain_signals', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meetingId = String(payload.meetingId ?? '').trim();
      const afterSeq = Math.max(0, Number(payload.afterSeq ?? 0) || 0);
      if (!meetingId) return { ok: false, signals: [], latestSeq: afterSeq };

      const peerMap = activePeersByMeeting.get(meetingId);
      const selfPeer = peerMap?.get(principal.id);
      if (!selfPeer) {
        return { ok: false, signals: [], latestSeq: afterSeq };
      }
      selfPeer.lastSeenAt = Date.now();

      const key = `${meetingId}:${principal.id}`;
      const now = Date.now();
      const valid = (signalMailboxes.get(key) ?? []).filter((item) => item.expiresAt > now);
      if (valid.length === 0) {
        signalMailboxes.delete(key);
        return { ok: true, signals: [], latestSeq: afterSeq, peers: getPeerList(meetingId) };
      }
      signalMailboxes.set(key, valid);
      const pending = valid.filter((item) => item.seq > afterSeq);
      const latestSeq = pending.length > 0 ? pending[pending.length - 1]!.seq : afterSeq;
      return {
        ok: true,
        signals: pending.map((item) => item.envelope),
        latestSeq,
        peers: getPeerList(meetingId),
      };
    });

    ctx.actions.register('heartbeat', async (payload, { principal }) => {
      const meetingId = String(payload.meetingId ?? '').trim();
      if (!meetingId) return { ok: false };
      const rows = await ctx.db.query<P2pMeetingRow>(
        `SELECT * FROM p2p_meetings WHERE id = $1 AND workspace_id = $2`,
        [meetingId, principal.workspaceId]
      );
      const meeting = rows[0];
      if (!meeting || meeting.status !== 'active') {
        return { ok: false, ended: true, endReason: meeting?.end_reason ?? 'ended' };
      }
      const peerMap = getPeerMap(meeting.id);
      const peer = peerMap.get(principal.id);
      if (peer) {
        peer.lastSeenAt = Date.now();
        await ctx.db.query(`UPDATE p2p_meeting_participants SET last_seen_at = NOW()
          WHERE meeting_id = $1 AND user_id = $2 AND last_seen_at IS NOT NULL`, [meetingId, principal.id]);
      }
      return {
        ok: true,
        ended: false,
        peers: getPeerList(meeting.id),
      };
    });

    ctx.actions.register('report_media_state', async (payload, { principal }) => {
      const meetingId = String(payload.meetingId ?? '').trim();
      const rows = await ctx.db.query<P2pMeetingRow>(
        `SELECT * FROM p2p_meetings WHERE id = $1 AND workspace_id = $2 AND status = 'active'`,
        [meetingId, principal.workspaceId]
      );
      const meeting = rows[0];
      if (!meeting) return { ok: false };

      const peerMap = getPeerMap(meeting.id);
      const peer = peerMap.get(principal.id);
      if (!peer) return { ok: false };

      peer.lastSeenAt = Date.now();
      if (typeof payload.micOn === 'boolean') peer.micOn = payload.micOn;
      if (typeof payload.cameraOn === 'boolean') peer.cameraOn = payload.cameraOn;
      if (typeof payload.screenOn === 'boolean') peer.screenOn = payload.screenOn;

      const otherPeerIds = Array.from(peerMap.keys()).filter((id) => id !== principal.id);
      if (otherPeerIds.length > 0) {
        ctx.events.publish(
          'rtc.p2p.media_state',
          {
            meetingId: meeting.id,
            roomId: meeting.room_id,
            userId: principal.id,
            micOn: peer.micOn,
            cameraOn: peer.cameraOn,
            screenOn: peer.screenOn,
          },
          otherPeerIds,
          meeting.workspace_id
        );
      }
      return { ok: true };
    });

    ctx.actions.register('report_network_quality', async (payload, { principal }) => {
      const meetingId = String(payload.meetingId ?? '').trim();
      const rows = await ctx.db.query<P2pMeetingRow>(
        `SELECT * FROM p2p_meetings WHERE id = $1 AND workspace_id = $2 AND status = 'active'`,
        [meetingId, principal.workspaceId]
      );
      const meeting = rows[0];
      if (!meeting) return { ok: false };

      const peerMap = getPeerMap(meeting.id);
      const peer = peerMap.get(principal.id);
      if (!peer) return { ok: false };

      peer.lastSeenAt = Date.now();
      const levelRaw = String(payload.level ?? 'unknown');
      const level = (['excellent', 'good', 'fair', 'poor', 'unknown'].includes(levelRaw)
        ? levelRaw
        : 'unknown') as NonNullable<P2pPeerState['networkQuality']>['level'];
      const candRaw = String(payload.candidateType ?? 'unknown');
      const candidateType = (['host', 'srflx', 'prflx', 'relay', 'unknown'].includes(candRaw)
        ? candRaw
        : 'unknown') as NonNullable<P2pPeerState['networkQuality']>['candidateType'];

      peer.networkQuality = {
        level,
        rttMs: typeof payload.rttMs === 'number' && Number.isFinite(payload.rttMs) ? Math.round(payload.rttMs) : undefined,
        lossPct: typeof payload.lossPct === 'number' && Number.isFinite(payload.lossPct) ? Math.round(payload.lossPct * 10) / 10 : undefined,
        candidateType,
        updatedAt: Date.now(),
      };

      const otherPeerIds = Array.from(peerMap.keys()).filter((id) => id !== principal.id);
      if (otherPeerIds.length > 0) {
        ctx.events.publish(
          'rtc.p2p.network',
          {
            meetingId: meeting.id,
            userId: principal.id,
            networkQuality: peer.networkQuality,
          },
          otherPeerIds,
          meeting.workspace_id
        );
      }
      return { ok: true };
    });

    ctx.actions.register('leave_meeting', async (payload, { principal }) => {
      const meetingId = String(payload.meetingId ?? '').trim();
      if (!meetingId) return { ok: true };
      const rows = await ctx.db.query<P2pMeetingRow>(
        `SELECT * FROM p2p_meetings WHERE id = $1 AND workspace_id = $2`,
        [meetingId, principal.workspaceId]
      );
      const meeting = rows[0];
      if (!meeting) return { ok: true };

      const peerMap = activePeersByMeeting.get(meeting.id);
      const hadPeer = peerMap?.delete(principal.id) ?? false;
      await ctx.db.query('UPDATE p2p_meeting_participants SET last_seen_at = NULL WHERE meeting_id = $1 AND user_id = $2',
        [meeting.id, principal.id]);

      if (hadPeer) {
        const remainingIds = Array.from(peerMap?.keys() ?? []);
        if (remainingIds.length > 0) {
          ctx.events.publish(
            'rtc.p2p.peer_left',
            {
              meetingId: meeting.id,
              roomId: meeting.room_id,
              userId: principal.id,
              displayName: principal.displayName,
              reason: 'left',
            },
            remainingIds,
            meeting.workspace_id
          );
        }
        broadcastRoster(meeting);
      }

      if (meeting.status === 'active') {
        const remaining = peerMap?.size ?? 0;
        const pending = await listPendingInvitesForMeeting(
          meeting.id,
          meeting.workspace_id,
          meeting.mode
        );

        if (meeting.mode === 'call' && remaining <= 1 && pending.length === 0) {
          await finalizeMeeting(meeting, remaining === 0 ? 'all_left' : 'peer_left');
          return { ok: true, ended: true };
        }
        if (meeting.mode === 'call' && remaining === 0) {
          // Caller hung up while callees were still ringing -> cancel all invites & end
          await finalizeMeeting(meeting, 'creator_ended');
          return { ok: true, ended: true };
        }
        if (meeting.mode === 'meeting' && remaining === 0 && pending.length === 0) {
          await finalizeMeeting(meeting, 'all_left');
          return { ok: true, ended: true };
        }
      }

      return { ok: true, ended: false };
    });

    ctx.actions.register('end_meeting', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meetingId = String(payload.meetingId ?? '').trim();
      if (!meetingId) throw new Error('meetingId is required');
      const rows = await ctx.db.query<P2pMeetingRow>(
        `SELECT * FROM p2p_meetings WHERE id = $1 AND workspace_id = $2`,
        [meetingId, principal.workspaceId]
      );
      const meeting = rows[0];
      if (!meeting) throw new Error('该房间不存在');

      const isAdmin =
        principal.permissions.includes('*') ||
        ctx.security.checkPermission(principal, 'rtc.p2p.configure').allowed;
      if (
        meeting.host_id !== principal.id &&
        !(isAdmin && (await canAccessMeeting(meeting, principal)))
      ) {
        throw new Error('仅主持人或同群管理员可强制结束全员房间');
      }

      await finalizeMeeting(meeting, 'creator_ended');
      return { ok: true, status: 'ended' };
    });

    ctx.actions.register('get_share_info', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meetingId = String(payload.meetingId ?? '').trim();
      if (!meetingId) throw new Error('缺少 meetingId');
      const rows = await ctx.db.query<P2pMeetingRow>(
        `SELECT * FROM p2p_meetings WHERE id = $1 AND workspace_id = $2 LIMIT 1`,
        [meetingId, principal.workspaceId]
      );
      const row = rows[0];
      if (!row) throw new Error('未找到该免费 P2P 房间');
      await assertCanAccessMeeting(row, principal, '无权查看该房间的分享信息');
      const shareToken = await ensureMeetingShareToken(row);
      return {
        providerPluginId: 'official.rtc-p2p',
        meetingId: row.id,
        roomId: row.room_id,
        roomName: row.room_name,
        hostName: row.host_name,
        status: row.status,
        shareToken,
        publicJoinEnabled: row.public_join_enabled !== false,
        canManageShare: canManageShareFor(principal, row),
      };
    });

    ctx.actions.register('update_share_settings', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meetingId = String(payload.meetingId ?? '').trim();
      if (!meetingId) throw new Error('缺少 meetingId');
      const rows = await ctx.db.query<P2pMeetingRow>(
        `SELECT * FROM p2p_meetings WHERE id = $1 AND workspace_id = $2 LIMIT 1`,
        [meetingId, principal.workspaceId]
      );
      const row = rows[0];
      if (!row) throw new Error('未找到该免费 P2P 房间');
      await assertCanAccessMeeting(row, principal, '无权修改该房间的分享设置');
      if (!canManageShareFor(principal, row)) {
        throw new Error('仅会议主持人或管理员可修改外部分享设置');
      }

      const nextPublicEnabled =
        typeof payload.publicJoinEnabled === 'boolean'
          ? payload.publicJoinEnabled
          : row.public_join_enabled !== false;
      const nextShareToken =
        payload.resetToken === true
          ? generateP2pShareToken()
          : await ensureMeetingShareToken(row);

      await ctx.db.query(
        `UPDATE p2p_meetings
         SET share_token = $1, public_join_enabled = $2
         WHERE id = $3 AND workspace_id = $4`,
        [nextShareToken, nextPublicEnabled, row.id, principal.workspaceId]
      );

      return {
        providerPluginId: 'official.rtc-p2p',
        meetingId: row.id,
        roomId: row.room_id,
        roomName: row.room_name,
        hostName: row.host_name,
        status: row.status,
        shareToken: nextShareToken,
        publicJoinEnabled: nextPublicEnabled,
        canManageShare: true,
      };
    });

    ctx.actions.register('list_meetings', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const accessibleChannelIds = Array.from(await getAccessibleChannelIds(principal));
      const rows = await ctx.db.query<P2pMeetingRow>(
        `SELECT * FROM p2p_meetings m
         WHERE m.workspace_id = $1
           AND (
             m.host_id = $2
             OR EXISTS (
               SELECT 1 FROM p2p_meeting_participants mp
               WHERE mp.meeting_id = m.id AND mp.user_id = $2
             )
             OR EXISTS (
               SELECT 1 FROM p2p_call_invites ci
               WHERE ci.meeting_id = m.id AND (ci.callee_id = $2 OR ci.inviter_id = $2)
             )
             OR (m.channel_id IS NOT NULL AND m.channel_id = ANY($3::text[]))
           )
         ORDER BY CASE WHEN m.status = 'active' THEN 0 ELSE 1 END, m.created_at DESC
         LIMIT 30`,
        [principal.workspaceId, principal.id, accessibleChannelIds]
      );
      const meetings = [];
      for (const m of rows) {
        const shareToken = m.status === 'active' ? await ensureMeetingShareToken(m) : m.share_token ?? undefined;
        meetings.push({
          id: m.id,
          roomId: m.room_id,
          roomName: m.room_name,
          channelId: m.channel_id,
          hostId: m.host_id,
          hostName: m.host_name,
          status: m.status,
          callType: m.call_type,
          mode: m.mode,
          endReason: m.end_reason,
          shareToken,
          publicJoinEnabled: m.public_join_enabled !== false,
          participantCount: activePeersByMeeting.get(m.id)?.size ?? 0,
          createdAt: toIso(m.created_at) ?? new Date().toISOString(),
          endedAt: toIso(m.ended_at),
        });
      }
      return { meetings };
    });

    // ==================== Capability SPI v1 (`cap:rtc/v1`, priority 60) ====================

    const normalizeGuestId = (raw?: unknown): string => {
      const clean = String(raw ?? '').trim();
      if (/^gst_[a-zA-Z0-9_-]{6,32}$/.test(clean)) return clean;
      return `gst_${randomBytes(6).toString('hex')}`;
    };

    const rtcCapability: RtcCapabilityV1 & RtcBusyProvider & {
      getPublicMeetingInfo: (shareToken: string) => Promise<Record<string, unknown> | null>;
      joinPublicMeeting: (
        shareToken: string,
        input: Record<string, unknown>
      ) => Promise<Record<string, unknown>>;
      heartbeatPublicMeeting: (
        shareToken: string,
        input: Record<string, unknown>
      ) => Promise<Record<string, unknown>>;
      updatePublicMediaState: (
        shareToken: string,
        input: Record<string, unknown>
      ) => Promise<Record<string, unknown>>;
      leavePublicMeeting: (
        shareToken: string,
        input: Record<string, unknown>
      ) => Promise<Record<string, unknown>>;
      sendPublicSignal: (
        shareToken: string,
        input: Record<string, unknown>
      ) => Promise<Record<string, unknown>>;
      drainPublicSignals: (
        shareToken: string,
        input: Record<string, unknown>
      ) => Promise<Record<string, unknown>>;
      reportPublicNetworkQuality: (
        shareToken: string,
        input: Record<string, unknown>
      ) => Promise<Record<string, unknown>>;
    } = {
      providerId: 'official.rtc-p2p',
      async _busyUserIds(workspaceId, candidates, exceptMeeting) {
        const rows = await ctx.db.query<{ user_id: string }>(
          `SELECT DISTINCT mp.user_id FROM p2p_meeting_participants mp
           JOIN p2p_meetings m ON m.id = mp.meeting_id
           WHERE m.workspace_id = $1 AND m.status = 'active' AND mp.user_id = ANY($2::text[])
             AND mp.last_seen_at > NOW() - ($3::int * INTERVAL '1 millisecond')
             AND ($4::text IS NULL OR m.id <> $4)`,
          [workspaceId, candidates, STALE_PEER_MS, exceptMeeting ?? null]
        );
        return rows.map(r => r.user_id);
      },
      providerName: 'WebRTC P2P 免费直连',
      supportsP2P: true,
      supportsScreenShare: true,
      getPublicMeetingInfo: async (shareToken) => {
        const row = await loadPublicMeetingByToken(shareToken);
        if (!row) return null;
        const { publicConfig } = await loadConfig();
        return {
          providerPluginId: 'official.rtc-p2p',
          meetingId: row.id,
          roomId: row.room_id,
          roomName: row.room_name,
          hostName: row.host_name,
          status: row.status,
          callType: row.call_type === 'video' ? 'video' : 'audio',
          mode: row.mode === 'call' ? 'call' : 'meeting',
          activeCount: row.status === 'active' ? (activePeersByMeeting.get(row.id)?.size ?? 0) : 0,
          maxMeshPeers: publicConfig.maxMeshPeers,
          publicJoinEnabled: row.public_join_enabled !== false,
          shareToken: row.share_token ?? shareToken,
          endReason: row.end_reason ?? undefined,
          createdAt: toIso(row.created_at) ?? new Date().toISOString(),
        };
      },
      joinPublicMeeting: async (shareToken, input) => {
        const row = await loadPublicMeetingByToken(shareToken);
        if (!row) {
          const err = new Error('会议分享链接无效或已重置') as Error & { statusCode?: number };
          err.statusCode = 404;
          throw err;
        }
        if (row.status !== 'active') {
          const err = new Error('该免费 P2P 房间已结束') as Error & { statusCode?: number };
          err.statusCode = 410;
          throw err;
        }
        if (row.public_join_enabled === false) {
          const err = new Error('主持人已关闭外部浏览器链接入会') as Error & { statusCode?: number };
          err.statusCode = 403;
          throw err;
        }

        const { publicConfig, iceServers } = await loadConfig();
        const guestId = normalizeGuestId(input.guestId);
        const displayName =
          String(input.displayName ?? '')
            .trim()
            .slice(0, 32) || 'Chrome 访客';
        const initialMic: 'on' | 'off' = input.initialMic === 'on' ? 'on' : 'off';
        const initialCamera: 'on' | 'off' = input.initialCamera === 'on' ? 'on' : 'off';

        const peerMap = getPeerMap(row.id);
        if (!peerMap.has(guestId) && peerMap.size >= publicConfig.maxMeshPeers) {
          const err = new Error(
            `当前免费 P2P 房间已达人数上限（${publicConfig.maxMeshPeers} 人）`
          ) as Error & { statusCode?: number };
          err.statusCode = 409;
          throw err;
        }

        const existingPeerIds = Array.from(peerMap.keys()).filter((id) => id !== guestId);
        const guestPrincipal: Principal = {
          id: guestId,
          workspaceId: row.workspace_id,
          type: 'user',
          username: guestId,
          displayName,
          roles: ['guest'],
          permissions: [],
        };
        const joinedPeer = registerPeerInMeeting(row, guestPrincipal, initialMic, initialCamera);
        await recordMeetingParticipant(row.id, guestId);

        if (existingPeerIds.length > 0) {
          ctx.events.publish(
            'rtc.p2p.peer_joined',
            {
              meetingId: row.id,
              roomId: row.room_id,
              peer: joinedPeer,
            },
            existingPeerIds,
            row.workspace_id
          );
        }
        broadcastRoster(row);

        const session: P2pJoinSession = {
          providerPluginId: 'official.rtc-p2p',
          meetingId: row.id,
          roomId: row.room_id,
          roomName: row.room_name,
          channelId: row.channel_id,
          mode: row.mode,
          callType: row.call_type,
          joinSource: 'meeting_join',
          initialMic,
          initialCamera,
          selfUserId: guestId,
          selfDisplayName: displayName,
          selfUsername: guestId,
          hostId: row.host_id,
          hostName: row.host_name,
          isHost: false,
          shareToken: row.share_token ?? shareToken,
          publicJoinEnabled: true,
          maxMeshPeers: publicConfig.maxMeshPeers,
          iceServers,
          peers: getPeerList(row.id),
          pendingInvites: [],
        };

        return {
          providerPluginId: 'official.rtc-p2p',
          guestId,
          displayName,
          session,
        };
      },
      sendPublicSignal: async (shareToken, input) => {
        const row = await loadPublicMeetingByToken(shareToken);
        if (!row || row.status !== 'active' || row.public_join_enabled === false) {
          return { ok: false, ended: !row || row.status !== 'active' };
        }
        const guestId = String(input.guestId ?? '').trim();
        const toUserId = String(input.toUserId ?? '').trim();
        const kind = String(input.kind ?? '').trim();
        const allowedKinds = new Set(['offer', 'answer', 'ice_candidate', 'renegotiate', 'media_meta']);
        if (!guestId || !toUserId || !allowedKinds.has(kind)) {
          throw new Error('无效的 WebRTC 信令参数');
        }
        if (toUserId === guestId) {
          return { ok: true, skipped: true };
        }
        const peerMap = getPeerMap(row.id);
        const senderPeer = peerMap.get(guestId);
        if (!senderPeer) {
          return { ok: false, notJoined: true };
        }
        senderPeer.lastSeenAt = Date.now();
        if (!peerMap.has(toUserId)) {
          return { ok: false, peerOffline: true };
        }

        const envelope: Record<string, unknown> = {
          meetingId: row.id,
          roomId: row.room_id,
          fromUserId: guestId,
          fromDisplayName: senderPeer.displayName,
          toUserId,
          kind,
          data: input.data ?? null,
          ts: Date.now(),
        };
        const signalSeq = enqueueSignal(row.id, toUserId, envelope);
        envelope.signalSeq = signalSeq;

        ctx.events.publish('rtc.p2p.signal', envelope, [toUserId], row.workspace_id);
        return { ok: true, signalSeq };
      },
      drainPublicSignals: async (shareToken, input) => {
        const row = await loadPublicMeetingByToken(shareToken);
        const afterSeq = Math.max(0, Number(input.afterSeq ?? 0) || 0);
        if (!row || row.status !== 'active') {
          return {
            ok: false,
            ended: true,
            endReason: row?.end_reason ?? 'ended',
            signals: [],
            latestSeq: afterSeq,
            peers: [],
          };
        }
        const guestId = String(input.guestId ?? '').trim();
        const peerMap = activePeersByMeeting.get(row.id);
        const selfPeer = guestId ? peerMap?.get(guestId) : undefined;
        if (!selfPeer) {
          return {
            ok: false,
            ended: false,
            signals: [],
            latestSeq: afterSeq,
            peers: getPeerList(row.id),
          };
        }
        selfPeer.lastSeenAt = Date.now();

        const key = `${row.id}:${guestId}`;
        const now = Date.now();
        const valid = (signalMailboxes.get(key) ?? []).filter((item) => item.expiresAt > now);
        if (valid.length === 0) {
          signalMailboxes.delete(key);
          return {
            ok: true,
            ended: false,
            signals: [],
            latestSeq: afterSeq,
            peers: getPeerList(row.id),
          };
        }
        signalMailboxes.set(key, valid);
        const pending = valid.filter((item) => item.seq > afterSeq);
        const latestSeq = pending.length > 0 ? pending[pending.length - 1]!.seq : afterSeq;
        return {
          ok: true,
          ended: false,
          signals: pending.map((item) => item.envelope),
          latestSeq,
          peers: getPeerList(row.id),
        };
      },
      heartbeatPublicMeeting: async (shareToken, input) => {
        const row = await loadPublicMeetingByToken(shareToken);
        if (!row || row.status !== 'active') {
          return { ok: false, ended: true, endReason: row?.end_reason ?? 'ended', peers: [] };
        }
        const guestId = String(input.guestId ?? '').trim();
        const peer = guestId ? activePeersByMeeting.get(row.id)?.get(guestId) : undefined;
        if (peer) {
          peer.lastSeenAt = Date.now();
        }
        return {
          ok: true,
          ended: false,
          peers: getPeerList(row.id),
        };
      },
      updatePublicMediaState: async (shareToken, input) => {
        const row = await loadPublicMeetingByToken(shareToken);
        if (!row || row.status !== 'active') return { ok: false };
        const guestId = String(input.guestId ?? '').trim();
        const peerMap = activePeersByMeeting.get(row.id);
        const peer = guestId ? peerMap?.get(guestId) : undefined;
        if (!peer) return { ok: false };

        peer.lastSeenAt = Date.now();
        if (typeof input.micOn === 'boolean') peer.micOn = input.micOn;
        if (typeof input.cameraOn === 'boolean') peer.cameraOn = input.cameraOn;
        if (typeof input.screenOn === 'boolean') peer.screenOn = input.screenOn;

        const otherPeerIds = Array.from(peerMap?.keys() ?? []).filter((id) => id !== guestId);
        if (otherPeerIds.length > 0) {
          ctx.events.publish(
            'rtc.p2p.media_state',
            {
              meetingId: row.id,
              roomId: row.room_id,
              userId: guestId,
              micOn: peer.micOn,
              cameraOn: peer.cameraOn,
              screenOn: peer.screenOn,
            },
            otherPeerIds,
            row.workspace_id
          );
        }
        return { ok: true };
      },
      reportPublicNetworkQuality: async (shareToken, input) => {
        const row = await loadPublicMeetingByToken(shareToken);
        if (!row || row.status !== 'active') return { ok: false };
        const guestId = String(input.guestId ?? '').trim();
        const peerMap = activePeersByMeeting.get(row.id);
        const peer = guestId ? peerMap?.get(guestId) : undefined;
        if (!peer) return { ok: false };

        peer.lastSeenAt = Date.now();
        const levelRaw = String(input.level ?? 'unknown');
        const level = (['excellent', 'good', 'fair', 'poor', 'unknown'].includes(levelRaw)
          ? levelRaw
          : 'unknown') as NonNullable<P2pPeerState['networkQuality']>['level'];
        const candRaw = String(input.candidateType ?? 'unknown');
        const candidateType = (['host', 'srflx', 'prflx', 'relay', 'unknown'].includes(candRaw)
          ? candRaw
          : 'unknown') as NonNullable<P2pPeerState['networkQuality']>['candidateType'];

        peer.networkQuality = {
          level,
          rttMs:
            typeof input.rttMs === 'number' && Number.isFinite(input.rttMs)
              ? Math.round(input.rttMs)
              : undefined,
          lossPct:
            typeof input.lossPct === 'number' && Number.isFinite(input.lossPct)
              ? Math.round(input.lossPct * 10) / 10
              : undefined,
          candidateType,
          updatedAt: Date.now(),
        };

        const otherPeerIds = Array.from(peerMap?.keys() ?? []).filter((id) => id !== guestId);
        if (otherPeerIds.length > 0) {
          ctx.events.publish(
            'rtc.p2p.network',
            {
              meetingId: row.id,
              userId: guestId,
              networkQuality: peer.networkQuality,
            },
            otherPeerIds,
            row.workspace_id
          );
        }
        return { ok: true };
      },
      leavePublicMeeting: async (shareToken, input) => {
        const row = await loadPublicMeetingByToken(shareToken);
        if (!row) return { ok: true };
        const guestId = String(input.guestId ?? '').trim();
        if (!guestId) return { ok: true };

        const peerMap = activePeersByMeeting.get(row.id);
        const peer = peerMap?.get(guestId);
        const hadPeer = peerMap?.delete(guestId) ?? false;
        signalMailboxes.delete(`${row.id}:${guestId}`);

        if (hadPeer) {
          const remainingIds = Array.from(peerMap?.keys() ?? []);
          if (remainingIds.length > 0) {
            ctx.events.publish(
              'rtc.p2p.peer_left',
              {
                meetingId: row.id,
                roomId: row.room_id,
                userId: guestId,
                displayName: peer?.displayName ?? guestId,
                reason: 'left',
              },
              remainingIds,
              row.workspace_id
            );
          }
          broadcastRoster(row);
        }

        if (row.status === 'active') {
          const remaining = peerMap?.size ?? 0;
          const pending = await listPendingInvitesForMeeting(row.id, row.workspace_id, row.mode);
          if (row.mode === 'call' && remaining <= 1 && pending.length === 0) {
            await finalizeMeeting(row, remaining === 0 ? 'all_left' : 'peer_left');
            return { ok: true, ended: true };
          }
          if (row.mode === 'meeting' && remaining === 0 && pending.length === 0) {
            await finalizeMeeting(row, 'all_left');
            return { ok: true, ended: true };
          }
        }
        return { ok: true, ended: false };
      },
      createRoom: async (input) => {
        const fakePrincipal: Principal = {
          id: input.creatorId,
          workspaceId: input.workspaceId,
          type: 'user',
          username: input.creatorId,
          displayName: input.creatorName,
          roles: ['member'],
          permissions: ['rtc.meeting.start', 'im.message.send'],
        };
        const res = await createMeetingInternal(
          {
            roomName: input.title,
            channelId: input.channelId ?? null,
            callType: input.mode ?? 'audio',
            mode: (input.inviteeUserIds?.length ?? 0) > 0 ? 'call' : 'meeting',
            calleeIds: input.inviteeUserIds,
          },
          fakePrincipal
        );
        return {
          meetingId: res.meeting.id,
          roomId: res.meeting.roomId,
          providerId: 'official.rtc-p2p',
          title: res.meeting.roomName,
          status: res.meeting.status,
        };
      },
      getRoomStatus: async ({ workspaceId, meetingId }) => {
        const rows = await ctx.db.query<P2pMeetingRow>(
          `SELECT * FROM p2p_meetings WHERE id = $1 AND workspace_id = $2`,
          [meetingId, workspaceId]
        );
        const m = rows[0];
        if (!m) return null;
        return {
          meetingId: m.id,
          roomId: m.room_id,
          providerId: 'official.rtc-p2p',
          title: m.room_name,
          status: m.status,
          participantCount: activePeersByMeeting.get(m.id)?.size ?? 0,
        };
      },
      endRoom: async ({ workspaceId, meetingId, reason }) => {
        const rows = await ctx.db.query<P2pMeetingRow>(
          `SELECT * FROM p2p_meetings WHERE id = $1 AND workspace_id = $2`,
          [meetingId, workspaceId]
        );
        const m = rows[0];
        if (m && m.status === 'active') {
          await finalizeMeeting(m, reason ?? 'creator_ended');
        }
        return { ok: true, status: 'ended' };
      },
      listActiveRooms: async (workspaceId) => {
        const rows = await ctx.db.query<P2pMeetingRow>(
          `SELECT * FROM p2p_meetings WHERE workspace_id = $1 AND status = 'active' ORDER BY created_at DESC`,
          [workspaceId]
        );
        return rows.map((m) => ({
          meetingId: m.id,
          roomId: m.room_id,
          providerId: 'official.rtc-p2p',
          title: m.room_name,
          channelId: m.channel_id ?? undefined,
          participantCount: activePeersByMeeting.get(m.id)?.size ?? 0,
        }));
      },
    };

    ctx.capabilities.register('cap:rtc/v1', rtcCapability, {
      priority: 60,
      providerKey: 'webrtc-p2p',
    });

    // Protocol v2 Entity Preview Resolver (ACL-enforced)
    ctx.entities.registerPreviewResolver('meeting', async (meetingId, { workspaceId, principal }) => {
      if (!ctx.security.checkPermission(principal, 'rtc.meeting.start').allowed) return null;
      const rows = await ctx.db.query<P2pMeetingRow>(
        `SELECT * FROM p2p_meetings WHERE id = $1 AND workspace_id = $2`,
        [meetingId, workspaceId]
      );
      const m = rows[0];
      if (!m) return null;
      if (!(await canAccessMeeting(m, principal))) return null;
      const count = activePeersByMeeting.get(m.id)?.size ?? 0;
      return {
        title: m.room_name,
        subtitle: `WebRTC P2P · 发起人 ${m.host_name}${m.status === 'active' ? ` · ${count} 人在线` : ''}`,
        badge: m.status === 'active' ? 'P2P 进行中' : '已结束',
        icon: m.call_type === 'video' ? '📹' : '🎙️',
        route: '/rtc-p2p',
        updatedAt: toIso(m.ended_at ?? m.created_at),
      };
    });

    // AI Tool registration
    ctx.tools.register('start_free_p2p_meeting', async (args, { principal }) =>
      createMeetingInternal(
        {
          roomName: typeof args.roomName === 'string' ? args.roomName : undefined,
          channelId: typeof args.channelId === 'string' ? args.channelId : undefined,
          callType: args.callType === 'video' ? 'video' : 'audio',
          mode: 'meeting',
        },
        principal
      )
    );

    ctx.events.subscribe('kernel.shutdown', () => {
      disposed = true;
      clearInterval(sweepTimer);
      for (const t of ringTimers.values()) clearTimeout(t);
      ringTimers.clear();
      activePeersByMeeting.clear();
    });
  },

  async teardown() {
    // Cleanup handled via kernel.shutdown subscription
  },
});
