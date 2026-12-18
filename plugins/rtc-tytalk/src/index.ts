import { createPrivateKey, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import {
  buildResourceUri,
  type InteractiveCard,
  type MessagingCapabilityV1,
  type RtcCapabilityV1,
} from '@nebulaloom/protocol';
import { busyRtcUsers, definePlugin, screenRtcInvites, type RtcBusyProvider } from '@nebulaloom/sdk';

/**
 * TyTalk Control Plane DB enforces strict ASCII room identifiers (`[a-zA-Z0-9_-]`, no spaces/CJK).
 * NebulaLoom stores the user's human-readable Unicode/Chinese title locally while sending a valid
 * ASCII room slug to TyTalk's `/api/v1/sdk/rooms` endpoint.
 */
const TYTALK_API_ROOM_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,62}$/;

export function buildTytalkApiRoomName(
  displayTitle: string,
  channelId: string,
  mode: 'call' | 'meeting'
): string {
  const trimmed = displayTitle.trim();
  if (TYTALK_API_ROOM_NAME_RE.test(trimmed)) {
    return trimmed;
  }
  const prefix = mode === 'call' ? 'call' : 'mtg';
  const safeChannel =
    channelId
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '')
      .replace(/^[^a-z0-9]+/, '')
      .slice(0, 18) || 'room';
  return `nebulaloom-${prefix}-${safeChannel}-${randomUUID().slice(0, 8)}`;
}

export function buildTytalkUid(username: string, userId: string): string {
  const safeUser =
    username
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .replace(/^[^a-zA-Z0-9]+/, '')
      .slice(0, 24) || 'user';
  const safeSuffix = userId.replace(/[^a-zA-Z0-9]/g, '').slice(-4) || '0001';
  return `${safeUser}-${safeSuffix}`;
}

interface TytalkConfigRow extends Record<string, unknown> {
  key: string;
  value: string;
}

export interface TytalkCloudEntitlement {
  tenant_id: string;
  ns: string;
  tenant_name: string;
  status: string;
  source_product: string;
  plan_code: string;
  plan_name: string;
  monthly_price_usd: number;
  monthly_price_cny?: number;
  max_rooms: number;
  max_listeners: number;
  max_participants_per_room: number;
  monthly_free_minutes: number;
  monthly_used_minutes: number;
  monthly_remaining_minutes: number;
  monthly_voice_minutes?: number;
  monthly_music_minutes?: number;
  monthly_video_hd_minutes?: number;
  monthly_screen_1080p_minutes?: number;
  allow_video: boolean;
  allow_screen: boolean;
  allow_recording: boolean;
  credit_balance_usd: number;
  quota_exhausted: boolean;
  claimed: boolean;
  verification_status?: string;
  verified_free_minutes?: number;
  quota_mode?: 'daily_fair_use' | 'monthly_commercial';
  daily_limit_minutes?: number;
  daily_used_minutes?: number;
  daily_remaining_minutes?: number;
  daily_resets_at?: string;
  billing_prompts_suppressed?: boolean;
}

export interface NebulaMeetingPolicy {
  planCode: string;
  planName: string;
  unlimited: boolean;
  timerActive: boolean;
  groupThreshold: number;
  maxDurationSec: number;
  remainingSec?: number;
  expiresAtMs?: number;
  quotaMode?: 'daily_fair_use' | 'monthly_commercial';
  billingPromptsSuppressed?: boolean;
  dailyUsedMinutes?: number;
  dailyLimitMinutes?: number;
  dailyResetsAt?: string;
  monthlyUsedMinutes?: number;
  monthlyFreeMinutes?: number;
  upgradeUrl?: string;
}

interface WorkspaceTytalkConfigRow extends Record<string, unknown> {
  workspace_id: string;
  mode: string;
  base_url: string;
  tenant_id: string;
  ns: string;
  app_id: string;
  claim_url: string;
  console_url: string;
  upgrade_url: string;
  plan_code: string;
  plan_name: string;
  group_limit_enabled: boolean;
  group_limit_threshold: number;
  group_limit_minutes: number;
  entitlement_json: string;
  provisioned_at: Date | string | null;
  updated_at: Date | string;
}

interface TytalkCloudProvisionResponse {
  created: boolean;
  tenant_id: string;
  ns: string;
  app_id: string;
  app_secret?: string;
  base_url: string;
  console_url: string;
  claim_url?: string;
  claim_token?: string;
  upgrade_url?: string;
  entitlement?: TytalkCloudEntitlement;
}

interface TytalkMeetingRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  channel_id: string | null;
  tytalk_room_id: string;
  room_name: string;
  profile: string;
  slot_count: number;
  base_url: string;
  host_id: string;
  host_name: string;
  status: 'active' | 'ended';
  card_id: string | null;
  call_type?: 'audio' | 'video' | null;
  mode?: 'call' | 'meeting' | null;
  share_token?: string | null;
  public_join_enabled?: boolean | null;
  end_reason?: string | null;
  close_synced?: boolean | null;
  end_effects_synced?: boolean | null;
  state_version?: number | string | null;
  ended_at?: Date | string | null;
  created_at: Date | string;
}

function generateMeetingShareToken(): string {
  return randomBytes(9).toString('base64url');
}

interface CallInviteRow extends Record<string, unknown> {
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

interface TytalkRoomResponse {
  room: {
    id: string;
    app_id: string;
    room_name: string;
    profile: string;
    slot_count: number;
    status: string;
    room_epoch: number;
  };
}

interface TytalkTokenResponse {
  room_token: string;
  uid: string;
  role: string;
  expires_at?: number;
  room: TytalkRoomResponse['room'];
  ice_servers?: Array<{ urls: string[]; username?: string; credential?: string; route_policy?: string }>;
}

export interface TytalkJoinSession {
  provider: 'tytalk';
  meetingId: string;
  baseUrl: string;
  roomId: string;
  roomName: string;
  roomToken: string;
  uid: string;
  role: string;
  slotCount: number;
  iceServers: Array<{ urls: string[]; username?: string; credential?: string; route_policy?: string }>;
  channelId?: string | null;
  callType?: 'audio' | 'video';
  mode?: 'call' | 'meeting';
  /** Distinguishes direct/group ringing calls from passive/manual meeting joins */
  joinSource?: 'caller' | 'callee_accept' | 'meeting_host' | 'manual_join';
  /** Authoritative initial microphone state decided by the RTC plugin */
  initialMic?: 'on' | 'off';
  /** Authoritative initial camera state decided by the RTC plugin */
  initialCamera?: 'on' | 'off';
  /** Authoritative room roster snapshot at join time (includes muted participants!) */
  initialParticipants?: ParticipantMediaState[];
  /** Business-layer office meeting policy (Free 45m group countdown / Pro unlimited + monthly quota) */
  meetingPolicy?: NebulaMeetingPolicy;
  /** Short URL-safe token for public web link / QR code sharing (/meet/:shareToken) */
  shareToken?: string | null;
  /** Whether unauthenticated browser guests may join via the public share link */
  publicJoinEnabled?: boolean;
}

export interface ParticipantNetworkQuality {
  level: 'excellent' | 'good' | 'fair' | 'poor';
  rttMs: number | null;
  lossPct: number;
  upKbps?: number;
  downKbps?: number;
  updatedAt: number;
}

export interface ParticipantMediaState {
  uid: string;
  userId: string;
  displayName: string;
  role?: 'moderator' | 'speaker';
  speaking: boolean;
  micMuted: boolean;
  network?: ParticipantNetworkQuality;
  reconnecting?: boolean;
  joinedAt?: number;
  updatedAt: number;
}

export type MeetingFileSourceKind = 'upload' | 'doc';
export type MeetingFileKind = 'doc' | 'sheet' | 'pdf' | 'image' | 'video' | 'audio' | 'file';

interface MeetingSharedFileRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  meeting_id: string;
  source_kind: string;
  file_kind: string;
  title: string;
  storage_file_id: string | null;
  doc_id: string | null;
  mime_type: string | null;
  size_bytes: number | string;
  shared_by_id: string;
  shared_by_name: string;
  synced_to_chat: boolean;
  created_at: Date | string;
}

export interface MeetingSharedFile {
  id: string;
  meetingId: string;
  workspaceId: string;
  sourceKind: MeetingFileSourceKind;
  fileKind: MeetingFileKind;
  title: string;
  storageFileId: string | null;
  docId: string | null;
  mimeType: string | null;
  sizeBytes: number;
  sharedById: string;
  sharedByName: string;
  syncedToChat: boolean;
  createdAt: string;
}

export interface MeetingStagePresentation {
  meetingId: string;
  fileId: string;
  sourceKind: MeetingFileSourceKind;
  fileKind: MeetingFileKind;
  title: string;
  storageFileId: string | null;
  docId: string | null;
  mimeType: string | null;
  presenterId: string;
  presenterName: string;
  page: number;
  scrollPct: number;
  sheetIndex: number;
  zoom: number;
  startedAt: number;
  updatedAt: number;
}

function inferMeetingFileKind(input: {
  sourceKind: MeetingFileSourceKind;
  docType?: string | null;
  mimeType?: string | null;
  title?: string | null;
}): MeetingFileKind {
  const docType = (input.docType ?? '').toLowerCase();
  if (docType === 'sheet') return 'sheet';
  if (docType === 'pdf') return 'pdf';
  if (docType === 'richtext' || docType === 'doc') return 'doc';

  const mime = (input.mimeType ?? '').toLowerCase();
  const title = (input.title ?? '').toLowerCase();
  if (mime === 'application/pdf' || title.endsWith('.pdf')) return 'pdf';
  if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/.test(title)) return 'image';
  if (mime.startsWith('video/') || /\.(mp4|webm|mov|m4v|mkv)$/.test(title)) return 'video';
  if (mime.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|flac|aac)$/.test(title)) return 'audio';
  if (
    mime.includes('spreadsheet') ||
    mime.includes('excel') ||
    /\.(xlsx?|csv|ods)$/.test(title)
  ) {
    return 'sheet';
  }
  if (input.sourceKind === 'doc') return 'doc';
  return 'file';
}

function formatMeetingFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '在线文档';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function meetingFileKindLabel(kind: MeetingFileKind): string {
  switch (kind) {
    case 'doc':
      return '知识库文档';
    case 'sheet':
      return '在线表格';
    case 'pdf':
      return 'PDF 文档';
    case 'image':
      return '图片';
    case 'video':
      return '视频';
    case 'audio':
      return '音频';
    default:
      return '附件文件';
  }
}

function buildMeetingCard(row: TytalkMeetingRow, endedReason?: string): InteractiveCard {
  const active = row.status === 'active';
  const isCall = row.mode === 'call';
  const isAudioCall = row.call_type === 'audio';
  const kindLabel = isCall ? (isAudioCall ? '语音通话' : '视频通话') : 'TyTalk 音视频会议';
  const blocks: InteractiveCard['blocks'] = [
    {
      type: 'fields',
      items: [
        { label: isCall ? '通话主题' : '房间名称', value: row.room_name },
        { label: '发起人', value: row.host_name },
        { label: '房间 ID', value: row.tytalk_room_id },
        {
          label: '媒体类型',
          value: isAudioCall
            ? `高清语音通话（可随时开启视频/屏幕共享）`
            : `${row.slot_count} 路音频 + Simulcast 视频/屏幕共享`,
        },
      ],
    },
    {
      type: 'status',
      label: active
        ? isCall
          ? '通话进行中 · 点击即可加入，通话内可继续呼叫其他成员'
          : '会议进行中 · 仅创建者可手动结束，全员离开后自动结束'
        : endedReason || (isCall ? '通话已结束' : '会议已结束'),
      tone: active ? 'success' : 'neutral',
    },
  ];

  if (active) {
    blocks.push({
      type: 'actions',
      actions: [
        {
          id: `tytalk_join_${row.id}`,
          label: isCall ? (isAudioCall ? '加入语音通话' : '加入视频通话') : '加入视频会议',
          style: 'primary',
          pluginId: 'official.rtc-tytalk',
          action: 'join_meeting',
          payload: { roomId: row.tytalk_room_id, meetingId: row.id },
        },
      ],
    });
  }

  return {
    schemaVersion: 'a2ui/v1',
    cardId: row.card_id ?? `card_${row.id}`,
    sourcePluginId: 'official.rtc-tytalk',
    header: {
      title: `${kindLabel}：${row.room_name}`,
      subtitle: `${row.host_name} 发起了${kindLabel}`,
      badge: active ? (isAudioCall ? '语音通话中' : 'TyTalk 实时通话') : '已结束',
      tone: active ? 'info' : 'neutral',
    },
    blocks,
  };
}

/**
 * Official TyTalk Real-Time Voice / Video / Screen-Share Plugin.
 * Implements `cap:rtc/v1` using TyTalk's real backend SDK APIs:
 *  - POST /api/v1/sdk/rooms          (X-App-Id / X-App-Secret)
 *  - POST /api/v1/sdk/rooms/:id/token
 *  - POST /api/v1/sdk/rooms/:id/close
 *  - POST /api/v1/sdk/rooms/:id/kick
 * App Secret is encrypted at rest inside NebulaLoom's AES-256-GCM Secret Vault.
 */
export const rtcTytalkPlugin = definePlugin({
  manifest: {
    id: 'official.rtc-tytalk',
    name: '音视频会议（TyTalk 实时引擎）',
    version: '1.0.0',
    description:
      '原生对接 TyTalk Cloud（tytalk.cc）与自部署实时音视频引擎（48kHz Opus 语音池、Simulcast 多路视频、1080p 屏幕共享与立体声音乐）。开通即自动为当前组织配置云端会议通道，1 对 1 通话不限时，3 人及以上多人会议单次连续最长 60 分钟（到期可重新发起继续），实现 cap:rtc/v1 能力接口与群聊顶栏一键拉起。',
    author: 'NebulaLoom Official',
    category: 'rtc',
    runtime: 'sidecar-bridge',
    pricing: { model: 'free', licenseCheck: 'none', priceLabel: '1v1 不限时 · 多人会议单次 60 分钟 · 开箱即用' },
    provides: [
      {
        capability: 'cap:rtc/v1',
        description: '基于 TyTalk 的实时语音、视频与屏幕共享会议室控制面能力',
      },
    ],
    consumes: [{ capability: 'cap:messaging/v1', required: false }],
    permissions: {
      declare: [
        {
          key: 'rtc.meeting.start',
          name: '发起与加入音视频会议',
          defaultRoles: ['owner', 'admin', 'manager', 'member', 'intern'],
          riskLevel: 'write',
        },
        {
          key: 'rtc.tytalk.configure',
          name: '配置 TyTalk 服务地址与 App 密钥',
          defaultRoles: ['owner', 'admin'],
          riskLevel: 'critical',
        },
      ],
      request: ['im.message.send'],
    },
    network: {
      allowedHosts: ['tytalk.cc', '*.tytalk.cc', 'app.tytalk.cn', '*.tytalk.cn'],
      allowPrivateNetwork: false,
    },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        {
          id: 'tytalk-rtc',
          label: 'TyTalk 会议',
          icon: 'video',
          route: '/tytalk',
          order: 25,
          requiredPermission: 'rtc.meeting.start',
        },
      ],
      exposeSlots: [],
      injectSlots: [
        {
          targetSlot: 'im.header.actions',
          id: 'tytalk_start_call_in_chat',
          label: 'TyTalk 音视频',
          icon: 'video',
          action: 'start_meeting',
          description: '在当前会话拉起 TyTalk 实时音视频/屏幕共享会议并推送入会卡片',
          requiredPermission: 'rtc.meeting.start',
        },
      ],
    },
    ai: {
      tools: [
        {
          name: 'start_tytalk_meeting',
          description: '在指定群聊（或全员协同群）发起一场 TyTalk 音视频会议并发送入会卡片',
          riskLevel: 'write',
          requiredPermission: 'rtc.meeting.start',
          inputSchema: {
            type: 'object',
            properties: {
              channelId: { type: 'string', description: '目标群聊 ID（默认 chn_general）' },
              roomName: { type: 'string', description: '会议室名称' },
            },
          },
        },
      ],
    },
  },

  async setup(ctx) {
    await ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspace_tytalk_configs (
        workspace_id TEXT PRIMARY KEY,
        mode TEXT NOT NULL DEFAULT 'auto_cloud',
        base_url TEXT NOT NULL DEFAULT 'https://api.tytalk.cc',
        tenant_id TEXT NOT NULL DEFAULT '',
        ns TEXT NOT NULL DEFAULT '',
        app_id TEXT NOT NULL DEFAULT '',
        claim_url TEXT NOT NULL DEFAULT '',
        console_url TEXT NOT NULL DEFAULT 'https://console.tytalk.cc',
        upgrade_url TEXT NOT NULL DEFAULT 'https://console.tytalk.cc/#billing',
        plan_code TEXT NOT NULL DEFAULT 'free',
        plan_name TEXT NOT NULL DEFAULT 'Free Starter',
        group_limit_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        group_limit_threshold INTEGER NOT NULL DEFAULT 2,
        group_limit_minutes INTEGER NOT NULL DEFAULT 60,
        entitlement_json TEXT NOT NULL DEFAULT '{}',
        provisioned_at TIMESTAMPTZ,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      ALTER TABLE workspace_tytalk_configs ALTER COLUMN group_limit_minutes SET DEFAULT 60;
      UPDATE workspace_tytalk_configs SET group_limit_minutes = 60 WHERE group_limit_minutes = 45;

      CREATE TABLE IF NOT EXISTS meetings (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        channel_id TEXT,
        tytalk_room_id TEXT NOT NULL,
        room_name TEXT NOT NULL,
        profile TEXT NOT NULL DEFAULT 'av_meeting',
        slot_count INTEGER NOT NULL DEFAULT 8,
        base_url TEXT NOT NULL,
        host_id TEXT NOT NULL,
        host_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        card_id TEXT,
        call_type TEXT NOT NULL DEFAULT 'video',
        mode TEXT NOT NULL DEFAULT 'meeting',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      ALTER TABLE meetings ADD COLUMN IF NOT EXISTS call_type TEXT NOT NULL DEFAULT 'video';
      ALTER TABLE meetings ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'meeting';
      ALTER TABLE meetings ADD COLUMN IF NOT EXISTS share_token TEXT;
      ALTER TABLE meetings ADD COLUMN IF NOT EXISTS public_join_enabled BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE meetings ADD COLUMN IF NOT EXISTS end_reason TEXT;
      ALTER TABLE meetings ADD COLUMN IF NOT EXISTS close_synced BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE meetings ADD COLUMN IF NOT EXISTS end_effects_synced BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE meetings ADD COLUMN IF NOT EXISTS state_version BIGINT NOT NULL DEFAULT 1;
      ALTER TABLE meetings ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_meetings_share_token
        ON meetings(share_token) WHERE share_token IS NOT NULL;

      CREATE TABLE IF NOT EXISTS call_invites (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        meeting_id TEXT NOT NULL,
        room_id TEXT NOT NULL,
        room_name TEXT NOT NULL,
        channel_id TEXT,
        call_type TEXT NOT NULL DEFAULT 'video',
        inviter_id TEXT NOT NULL,
        inviter_name TEXT NOT NULL,
        callee_id TEXT NOT NULL,
        callee_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'ringing',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        responded_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS idx_call_invites_callee_status ON call_invites(callee_id, status);
      CREATE INDEX IF NOT EXISTS idx_call_invites_meeting ON call_invites(meeting_id);

      CREATE TABLE IF NOT EXISTS meeting_participants (
        meeting_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_seen_at TIMESTAMPTZ,
        PRIMARY KEY (meeting_id, user_id)
      );
      ALTER TABLE meeting_participants ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
      CREATE INDEX IF NOT EXISTS idx_meeting_participants_user
        ON meeting_participants(user_id);

      CREATE TABLE IF NOT EXISTS meeting_shared_files (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        meeting_id TEXT NOT NULL,
        source_kind TEXT NOT NULL DEFAULT 'upload',
        file_kind TEXT NOT NULL DEFAULT 'file',
        title TEXT NOT NULL,
        storage_file_id TEXT,
        doc_id TEXT,
        mime_type TEXT,
        size_bytes BIGINT NOT NULL DEFAULT 0,
        shared_by_id TEXT NOT NULL,
        shared_by_name TEXT NOT NULL,
        synced_to_chat BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS rtc_event_outbox (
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
      ALTER TABLE rtc_event_outbox ADD COLUMN IF NOT EXISTS claim_token TEXT;
      ALTER TABLE rtc_event_outbox ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;
      ALTER TABLE rtc_event_outbox ADD COLUMN IF NOT EXISTS expired_at TIMESTAMPTZ;
      CREATE INDEX IF NOT EXISTS idx_rtc_event_outbox_pending
        ON rtc_event_outbox(created_at ASC) WHERE dispatched_at IS NULL AND expired_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_meeting_shared_files_meeting
        ON meeting_shared_files(meeting_id, created_at DESC);
    `);

    const DEFAULT_CLOUD_API_URL = (
      process.env.NEBULALOOM_TYTALK_CLOUD_URL ??
      process.env.NEBULALOOM_TYTALK_URL ??
      'https://api.tytalk.cc'
    ).replace(/\/+$/, '');
    const DEFAULT_CONSOLE_URL = 'https://console.tytalk.cc';
    const ENTITLEMENT_CACHE_TTL_MS = 60_000;

    type ResolvedTytalkConfig = {
      mode: 'auto_cloud' | 'custom';
      baseUrl: string;
      appId: string;
      appSecret: string;
      defaultProfile: string;
      defaultSlotCount: number;
      tenantId: string;
      ns: string;
      claimUrl: string;
      consoleUrl: string;
      upgradeUrl: string;
      planCode: string;
      planName: string;
      groupLimitEnabled: boolean;
      groupLimitThreshold: number;
      groupLimitMinutes: number;
      entitlement: TytalkCloudEntitlement | null;
      provisionError?: string;
    };

    const provisioningPromises = new Map<string, Promise<ResolvedTytalkConfig>>();
    const entitlementCache = new Map<string, { ent: TytalkCloudEntitlement; fetchedAt: number }>();

    const fetchWithRetry = async (url: string, init?: RequestInit, retries = 3): Promise<Response> => {
      let lastErr: unknown;
      for (let attempt = 1; attempt <= retries; attempt++) {
        try {
          return await fetch(url, {
            ...init,
            signal: init?.signal ?? AbortSignal.timeout(15_000),
          });
        } catch (err) {
          lastErr = err;
          if (attempt < retries) {
            await new Promise((r) => setTimeout(r, 250 * attempt));
          }
        }
      }
      const e = lastErr as Error & { cause?: { code?: string; message?: string } };
      const detail = [e?.cause?.code, e?.cause?.message].filter(Boolean).join(', ');
      throw new Error(
        `连接 TyTalk 服务失败 [${url}]: ${e?.message ?? String(lastErr)}${detail ? ` (${detail})` : ''}`
      );
    };

    const getOrCreateSiteInstanceId = async (): Promise<string> => {
      const existing = await ctx.db.query<TytalkConfigRow>(
        `SELECT key, value FROM config WHERE key = 'site_instance_id' LIMIT 1`
      );
      if (existing[0]?.value) return existing[0].value;
      const generated = `site_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
      await ctx.db.query(
        `INSERT INTO config (key, value) VALUES ('site_instance_id', $1) ON CONFLICT (key) DO NOTHING`,
        [generated]
      );
      const reread = await ctx.db.query<TytalkConfigRow>(
        `SELECT key, value FROM config WHERE key = 'site_instance_id' LIMIT 1`
      );
      return reread[0]?.value || generated;
    };

    const getOrCreateWorkspaceProvisionKeypair = async (
      workspaceId: string
    ): Promise<{ publicKeyB64: string; privateKeyPem: string }> => {
      const keyName = `prov_key:${workspaceId}`;
      const saved = await ctx.secrets.get(keyName);
      if (saved) {
        try {
          const parsed = JSON.parse(saved) as { publicKeyB64?: string; privateKeyPem?: string };
          if (parsed.publicKeyB64 && parsed.privateKeyPem) {
            return { publicKeyB64: parsed.publicKeyB64, privateKeyPem: parsed.privateKeyPem };
          }
        } catch {
          // fall through and regenerate
        }
      }
      const { publicKey, privateKey } = generateKeyPairSync('ed25519');
      const spkiDer = publicKey.export({ format: 'der', type: 'spki' });
      const rawPub = spkiDer.subarray(spkiDer.length - 32);
      const pair = {
        publicKeyB64: Buffer.from(rawPub).toString('base64'),
        privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
      };
      await ctx.secrets.set(keyName, JSON.stringify(pair));
      return pair;
    };

    const getLegacyGlobalConfig = async () => {
      const rows = await ctx.db.query<TytalkConfigRow>('SELECT key, value FROM config');
      const map = new Map(rows.map((r) => [r.key, r.value]));
      const baseUrl = (
        map.get('baseUrl') ??
        process.env.NEBULALOOM_TYTALK_URL ??
        DEFAULT_CLOUD_API_URL
      ).replace(/\/+$/, '');
      const appId = (map.get('appId') ?? process.env.NEBULALOOM_TYTALK_APP_ID ?? '').trim();
      const defaultProfile = map.get('defaultProfile') ?? 'av_meeting';
      const defaultSlotCount = Number(map.get('defaultSlotCount') ?? 8) || 8;
      const appSecret =
        ((await ctx.secrets.get('app_secret')) ?? process.env.NEBULALOOM_TYTALK_APP_SECRET ?? '').trim();
      return { baseUrl, appId, appSecret, defaultProfile, defaultSlotCount };
    };

    const parseEntitlementJson = (raw: string | undefined): TytalkCloudEntitlement | null => {
      if (!raw || raw === '{}') return null;
      try {
        const parsed = JSON.parse(raw) as TytalkCloudEntitlement;
        return parsed && typeof parsed.plan_code === 'string' ? parsed : null;
      } catch {
        return null;
      }
    };

    const resolveOrgMetadata = async (
      workspaceId: string,
      principal?: Parameters<typeof ctx.security.assertPermission>[0]
    ): Promise<{ orgName: string; siteUrl: string }> => {
      let orgName = '';
      if (principal) {
        try {
          const idp = ctx.identity.getIdentityProvider();
          const list = idp.listUserWorkspaces ? await idp.listUserWorkspaces(principal.id) : [];
          const found = list.find((w) => w.id === workspaceId);
          if (found?.name) orgName = found.name;
        } catch {
          // ignore
        }
      }
      if (!orgName) {
        orgName = principal?.displayName ? `${principal.displayName} Workspace` : `NebulaLoom ${workspaceId}`;
      }
      const envSite = (
        process.env.NEBULALOOM_PUBLIC_URL ??
        process.env.PUBLIC_URL ??
        (principal?.homeServer ? `https://${principal.homeServer}` : '')
      ).trim();
      return { orgName, siteUrl: envSite };
    };

    const provisionWorkspaceOnCloud = async (
      workspaceId: string,
      principal?: Parameters<typeof ctx.security.assertPermission>[0],
      options?: { rotateSecret?: boolean; cloudBaseUrl?: string }
    ): Promise<ResolvedTytalkConfig> => {
      const legacy = await getLegacyGlobalConfig();
      const targetCloudUrl = (options?.cloudBaseUrl || DEFAULT_CLOUD_API_URL).replace(/\/+$/, '');
      const siteId = await getOrCreateSiteInstanceId();
      const externalOrgId = `nl:${siteId}:${workspaceId}`;
      const { publicKeyB64, privateKeyPem } = await getOrCreateWorkspaceProvisionKeypair(workspaceId);
      const { orgName, siteUrl } = await resolveOrgMetadata(workspaceId, principal);
      const timestamp = Math.floor(Date.now() / 1000);
      const canonical = `tytalk-provision-v1|nebulaloom|${externalOrgId}|${timestamp}`;
      const signature = sign(null, Buffer.from(canonical, 'utf8'), createPrivateKey(privateKeyPem)).toString(
        'base64'
      );

      const res = await fetchWithRetry(`${targetCloudUrl}/api/v1/cloud/provision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          product: 'nebulaloom',
          external_org_id: externalOrgId,
          org_name: orgName,
          site_url: siteUrl,
          public_key_b64: publicKeyB64,
          timestamp,
          signature,
          rotate_secret: Boolean(options?.rotateSecret),
        }),
      });
      const text = await res.text();
      let parsed: Partial<TytalkCloudProvisionResponse> & { error?: string } = {};
      try {
        parsed = text ? (JSON.parse(text) as Partial<TytalkCloudProvisionResponse> & { error?: string }) : {};
      } catch {
        parsed = { error: text };
      }
      if (!res.ok || !parsed.app_id) {
        throw new Error(
          `TyTalk Cloud 自动开通组织凭证失败 (${res.status}): ${parsed.error || text.slice(0, 200)}`
        );
      }

      const secretKey = `app_secret:${workspaceId}`;
      let secret = (parsed.app_secret ?? '').trim();
      if (secret) {
        await ctx.secrets.set(secretKey, secret);
      } else {
        secret = ((await ctx.secrets.get(secretKey)) ?? '').trim();
      }

      const ent = parsed.entitlement ?? null;
      const baseUrl = (parsed.base_url || targetCloudUrl).replace(/\/+$/, '');
      const consoleUrl = (parsed.console_url || DEFAULT_CONSOLE_URL).replace(/\/+$/, '');
      const claimUrl = parsed.claim_url || '';
      const upgradeUrl =
        parsed.upgrade_url || `${consoleUrl}/#billing${parsed.tenant_id ? `?tenant=${parsed.tenant_id}` : ''}`;
      const planCode = ent?.plan_code || 'free';
      const planName = ent?.plan_name || 'Free Starter';

      await ctx.db.query(
        `INSERT INTO workspace_tytalk_configs
         (workspace_id, mode, base_url, tenant_id, ns, app_id, claim_url, console_url, upgrade_url, plan_code, plan_name, entitlement_json, provisioned_at, updated_at)
         VALUES ($1, 'auto_cloud', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW(), NOW())
         ON CONFLICT (workspace_id) DO UPDATE SET
           mode = 'auto_cloud',
           base_url = EXCLUDED.base_url,
           tenant_id = EXCLUDED.tenant_id,
           ns = EXCLUDED.ns,
           app_id = EXCLUDED.app_id,
           claim_url = CASE WHEN EXCLUDED.claim_url <> '' THEN EXCLUDED.claim_url ELSE workspace_tytalk_configs.claim_url END,
           console_url = EXCLUDED.console_url,
           upgrade_url = EXCLUDED.upgrade_url,
           plan_code = EXCLUDED.plan_code,
           plan_name = EXCLUDED.plan_name,
           entitlement_json = EXCLUDED.entitlement_json,
           provisioned_at = COALESCE(workspace_tytalk_configs.provisioned_at, NOW()),
           updated_at = NOW()`,
        [
          workspaceId,
          baseUrl,
          parsed.tenant_id || '',
          parsed.ns || '',
          parsed.app_id,
          claimUrl,
          consoleUrl,
          upgradeUrl,
          planCode,
          planName,
          JSON.stringify(ent ?? {}),
        ]
      );
      if (ent) {
        entitlementCache.set(workspaceId, { ent, fetchedAt: Date.now() });
      }
      ctx.logger.info('Auto-provisioned TyTalk Cloud credentials for NebulaLoom workspace', {
        workspaceId,
        tenantId: parsed.tenant_id,
        appId: parsed.app_id,
        planCode,
        created: parsed.created,
      });

      const savedRows = await ctx.db.query<WorkspaceTytalkConfigRow>(
        'SELECT * FROM workspace_tytalk_configs WHERE workspace_id = $1 LIMIT 1',
        [workspaceId]
      );
      const row = savedRows[0];
      return {
        mode: 'auto_cloud',
        baseUrl,
        appId: parsed.app_id,
        appSecret: secret,
        defaultProfile: legacy.defaultProfile,
        defaultSlotCount: legacy.defaultSlotCount,
        tenantId: parsed.tenant_id || row?.tenant_id || '',
        ns: parsed.ns || row?.ns || '',
        claimUrl: row?.claim_url || claimUrl,
        consoleUrl,
        upgradeUrl,
        planCode,
        planName,
        groupLimitEnabled: row ? Boolean(row.group_limit_enabled) : true,
        groupLimitThreshold: Number(row?.group_limit_threshold ?? 2) || 2,
        groupLimitMinutes: Number(row?.group_limit_minutes ?? 60) || 60,
        entitlement: ent,
      };
    };

    const isSharedSiteSandboxMode = (): boolean =>
      process.env.NEBULALOOM_TYTALK_SHARED_SITE_TENANT === 'true' ||
      (process.env.NEBULALOOM_TYTALK_SHARED_SITE_TENANT !== 'false' &&
        (process.env.NEBULALOOM_PUBLIC_SIGNUP === 'true' ||
          process.env.NEBULALOOM_GUEST_QUICK_TRY === 'true'));

    const findReusableSiteProvisionedConfig = async (
      legacy: Awaited<ReturnType<typeof getLegacyGlobalConfig>>
    ): Promise<ResolvedTytalkConfig | null> => {
      const rows = await ctx.db.query<WorkspaceTytalkConfigRow>(
        `SELECT * FROM workspace_tytalk_configs
         WHERE app_id <> ''
         ORDER BY (CASE WHEN workspace_id = 'ws_default' THEN 0 ELSE 1 END), provisioned_at ASC NULLS LAST, updated_at DESC
         LIMIT 10`
      );
      for (const row of rows) {
        const secret = ((await ctx.secrets.get(`app_secret:${row.workspace_id}`)) ?? '').trim();
        if (!secret) continue;
        const cachedEnt =
          entitlementCache.get(row.workspace_id)?.ent ?? parseEntitlementJson(row.entitlement_json);
        return {
          mode: row.mode === 'custom' ? 'custom' : 'auto_cloud',
          baseUrl: (row.base_url || DEFAULT_CLOUD_API_URL).replace(/\/+$/, ''),
          appId: row.app_id,
          appSecret: secret,
          defaultProfile: legacy.defaultProfile,
          defaultSlotCount: legacy.defaultSlotCount,
          tenantId: row.tenant_id || '',
          ns: row.ns || '',
          claimUrl: row.claim_url || '',
          consoleUrl: row.console_url || DEFAULT_CONSOLE_URL,
          upgradeUrl: row.upgrade_url || `${DEFAULT_CONSOLE_URL}/#billing`,
          planCode: cachedEnt?.plan_code || row.plan_code || 'free',
          planName: cachedEnt?.plan_name || row.plan_name || 'Free Starter',
          groupLimitEnabled: Boolean(row.group_limit_enabled),
          groupLimitThreshold: Number(row.group_limit_threshold) || 2,
          groupLimitMinutes: Number(row.group_limit_minutes) || 60,
          entitlement: cachedEnt,
        };
      }
      return null;
    };

    const getConfigValues = async (
      workspaceId = 'ws_default',
      principal?: Parameters<typeof ctx.security.assertPermission>[0],
      options?: { skipAutoProvision?: boolean }
    ): Promise<ResolvedTytalkConfig> => {
      const legacy = await getLegacyGlobalConfig();
      const wsRows = await ctx.db.query<WorkspaceTytalkConfigRow>(
        'SELECT * FROM workspace_tytalk_configs WHERE workspace_id = $1 LIMIT 1',
        [workspaceId]
      );
      const ws = wsRows[0];
      const wsSecret = ((await ctx.secrets.get(`app_secret:${workspaceId}`)) ?? '').trim();

      if (ws && ws.app_id && (wsSecret || legacy.appSecret)) {
        const cachedEnt = entitlementCache.get(workspaceId)?.ent ?? parseEntitlementJson(ws.entitlement_json);
        return {
          mode: ws.mode === 'custom' ? 'custom' : 'auto_cloud',
          baseUrl: (ws.base_url || DEFAULT_CLOUD_API_URL).replace(/\/+$/, ''),
          appId: ws.app_id,
          appSecret: wsSecret || legacy.appSecret,
          defaultProfile: legacy.defaultProfile,
          defaultSlotCount: legacy.defaultSlotCount,
          tenantId: ws.tenant_id || '',
          ns: ws.ns || '',
          claimUrl: ws.claim_url || '',
          consoleUrl: ws.console_url || DEFAULT_CONSOLE_URL,
          upgradeUrl: ws.upgrade_url || `${DEFAULT_CONSOLE_URL}/#billing`,
          planCode: cachedEnt?.plan_code || ws.plan_code || 'free',
          planName: cachedEnt?.plan_name || ws.plan_name || 'Free Starter',
          groupLimitEnabled: Boolean(ws.group_limit_enabled),
          groupLimitThreshold: Number(ws.group_limit_threshold) || 2,
          groupLimitMinutes: Number(ws.group_limit_minutes) || 60,
          entitlement: cachedEnt,
        };
      }

      // Preserve legacy global server-admin config or explicit env vars (including public sandbox preview!)
      if (legacy.appId && legacy.appSecret) {
        return {
          mode: 'custom',
          baseUrl: legacy.baseUrl,
          appId: legacy.appId,
          appSecret: legacy.appSecret,
          defaultProfile: legacy.defaultProfile,
          defaultSlotCount: legacy.defaultSlotCount,
          tenantId: '',
          ns: '',
          claimUrl: '',
          consoleUrl: DEFAULT_CONSOLE_URL,
          upgradeUrl: `${DEFAULT_CONSOLE_URL}/#billing`,
          planCode: 'custom',
          planName: 'Custom Cluster',
          groupLimitEnabled: ws ? Boolean(ws.group_limit_enabled) : false,
          groupLimitThreshold: Number(ws?.group_limit_threshold ?? 2) || 2,
          groupLimitMinutes: Number(ws?.group_limit_minutes ?? 60) || 60,
          entitlement: null,
        };
      }

      // In public multi-tenant sandbox mode (e.g. test.nebulaloom.com), reuse one shared site-level
      // TyTalk Cloud tenant across all disposable guest/signup workspaces to guarantee instant readiness
      // and avoid exhausting TyTalk Cloud's per-IP daily auto-provisioning quota (3 orgs/24h).
      const sharedSandboxMode = isSharedSiteSandboxMode();
      if (sharedSandboxMode) {
        const existingSiteCfg = await findReusableSiteProvisionedConfig(legacy);
        if (existingSiteCfg) {
          return existingSiteCfg;
        }
      }

      // Zero-touch auto-provisioning on TyTalk Cloud (api.tytalk.cc) when no custom config exists!
      const isVitestUnmocked =
        Boolean(process.env.VITEST) &&
        process.env.NEBULALOOM_TYTALK_AUTO_PROVISION !== 'true' &&
        !(typeof fetch === 'function' && 'mock' in fetch);
      const autoDisabled =
        options?.skipAutoProvision ||
        process.env.NEBULALOOM_TYTALK_AUTO_PROVISION === 'false' ||
        isVitestUnmocked;

      if (!autoDisabled) {
        const provisionTargetWs = sharedSandboxMode ? 'ws_default' : workspaceId;
        try {
          let inflight = provisioningPromises.get(provisionTargetWs);
          if (!inflight) {
            inflight = provisionWorkspaceOnCloud(provisionTargetWs, principal).finally(() => {
              provisioningPromises.delete(provisionTargetWs);
            });
            provisioningPromises.set(provisionTargetWs, inflight);
          }
          return await inflight;
        } catch (err) {
          const fallbackSiteCfg = await findReusableSiteProvisionedConfig(legacy);
          if (fallbackSiteCfg) {
            ctx.logger.info(
              'TyTalk Cloud auto-provisioning hit rate/transient limit; reusing existing site-provisioned tenant',
              { workspaceId, tenantId: fallbackSiteCfg.tenantId }
            );
            return fallbackSiteCfg;
          }
          const msg = err instanceof Error ? err.message : String(err);
          ctx.logger.warn('Auto-provisioning TyTalk Cloud failed; falling back to unconfigured state', {
            workspaceId,
            error: msg,
          });
          return {
            mode: 'auto_cloud',
            baseUrl: DEFAULT_CLOUD_API_URL,
            appId: '',
            appSecret: '',
            defaultProfile: legacy.defaultProfile,
            defaultSlotCount: legacy.defaultSlotCount,
            tenantId: '',
            ns: '',
            claimUrl: '',
            consoleUrl: DEFAULT_CONSOLE_URL,
            upgradeUrl: `${DEFAULT_CONSOLE_URL}/#billing`,
            planCode: 'free',
            planName: 'Free Starter',
            groupLimitEnabled: true,
            groupLimitThreshold: 2,
            groupLimitMinutes: 60,
            entitlement: null,
            provisionError: msg,
          };
        }
      }

      return {
        mode: 'auto_cloud',
        baseUrl: legacy.baseUrl || DEFAULT_CLOUD_API_URL,
        appId: '',
        appSecret: '',
        defaultProfile: legacy.defaultProfile,
        defaultSlotCount: legacy.defaultSlotCount,
        tenantId: '',
        ns: '',
        claimUrl: '',
        consoleUrl: DEFAULT_CONSOLE_URL,
        upgradeUrl: `${DEFAULT_CONSOLE_URL}/#billing`,
        planCode: 'free',
        planName: 'Free Starter',
        groupLimitEnabled: true,
        groupLimitThreshold: 2,
        groupLimitMinutes: 60,
        entitlement: null,
      };
    };

    const refreshWorkspaceEntitlement = async (
      workspaceId: string,
      cfg: ResolvedTytalkConfig,
      force = false
    ): Promise<TytalkCloudEntitlement | null> => {
      if (!cfg.appId || !cfg.appSecret) return cfg.entitlement;
      const isVitestUnmocked =
        Boolean(process.env.VITEST) && !(typeof fetch === 'function' && 'mock' in fetch);
      if (isVitestUnmocked) return cfg.entitlement;
      const cached = entitlementCache.get(workspaceId);
      if (!force && cached && Date.now() - cached.fetchedAt < ENTITLEMENT_CACHE_TTL_MS) {
        return cached.ent;
      }
      try {
        const res = await fetchWithRetry(
          `${cfg.baseUrl}/api/v1/sdk/entitlement`,
          {
            method: 'GET',
            headers: {
              'X-App-Id': cfg.appId,
              'X-App-Secret': cfg.appSecret,
            },
          },
          1
        );
        if (!res.ok) return cfg.entitlement;
        const body = (await res.json().catch(() => ({}))) as {
          entitlement?: TytalkCloudEntitlement;
          upgrade_url?: string;
          console_url?: string;
        };
        if (!body.entitlement) return cfg.entitlement;
        const ent = body.entitlement;
        entitlementCache.set(workspaceId, { ent, fetchedAt: Date.now() });
        await ctx.db
          .query(
            `UPDATE workspace_tytalk_configs
             SET plan_code = $2,
                 plan_name = $3,
                 entitlement_json = $4,
                 upgrade_url = COALESCE(NULLIF($5, ''), upgrade_url),
                 console_url = COALESCE(NULLIF($6, ''), console_url),
                 updated_at = NOW()
             WHERE workspace_id = $1`,
            [
              workspaceId,
              ent.plan_code,
              ent.plan_name,
              JSON.stringify(ent),
              body.upgrade_url || '',
              body.console_url || '',
            ]
          )
          .catch(() => {});
        return ent;
      } catch {
        return cfg.entitlement;
      }
    };

    const tytalkApiFetch = async <T>(
      baseUrl: string,
      path: string,
      appId: string,
      appSecret: string,
      body?: Record<string, unknown>
    ): Promise<T> => {
      if (!appId || !appSecret) {
        throw new Error(
          '尚未初始化 TyTalk 云端通道凭证。请前往左侧「TyTalk 会议」页面点击「一键初始化云端通道」或填写自部署 TyTalk 凭证。'
        );
      }
      const endpoint = `${baseUrl}${path}`;
      const res = await fetchWithRetry(endpoint, {
        method: body !== undefined ? 'POST' : 'GET',
        headers: {
          'Content-Type': 'application/json',
          'X-App-Id': appId,
          'X-App-Secret': appSecret,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let parsed: unknown;
      try {
        parsed = text ? JSON.parse(text) : {};
      } catch {
        parsed = { error: text };
      }
      if (!res.ok) {
        const errObj = parsed as {
          error?: string;
          message?: string;
          code?: string;
          resets_at?: string;
          daily_used_minutes?: number;
          daily_limit_minutes?: number;
        };
        if (res.status === 429 && errObj?.code === 'daily_fair_use_limit_exceeded') {
          const resetHint = errObj?.resets_at
            ? `预计重置时间：${errObj.resets_at}`
            : '每日 UTC 00:00 自动重置';
          throw new Error(
            `今日云端音视频公平使用额度已达上限（${resetHint}），次日将自动恢复；如需大并发持续使用，可在「服务接入配置」中接入自部署 TyTalk 集群。`
          );
        }
        if (res.status === 402 || errObj?.code === 'monthly_free_quota_exceeded') {
          throw new Error(
            '当前云端音视频通道暂达使用上限，系统将自动重置恢复；如需大并发持续使用，可在「服务接入配置」中接入自部署 TyTalk 集群。'
          );
        }
        const errMsg = errObj?.error ?? errObj?.message ?? text.slice(0, 200);
        const apiErr = new Error(`TyTalk API 错误 (${res.status}): ${errMsg}`) as Error & { status?: number };
        apiErr.status = res.status;
        throw apiErr;
      }
      return parsed as T;
    };

    // Two missed 3s beats signal interruption. Only the durable lease may end a call.
    const INTERRUPTED_AFTER_MS = 6_500;
    const PARTICIPANT_HEARTBEAT_TTL_MS = 32_000;
    const CALLEE_ACCEPT_GRACE_MS = 20_000;
    const CALL_RING_TIMEOUT_MS = 45_000;
    // Active participant tracking per meetingId (shared via ctx.ephemeral/Redis in HA mode; local Map fallback)
    const activeParticipants = new Map<string, Map<string, number>>();
    type SharedBeat = { at: number; version: number; interrupted: boolean };
    type LiveMediaState = ParticipantMediaState & { lastBeat?: number; mediaInterrupted?: boolean; beatVersion?: number };
    const participantMediaStates = new Map<string, Map<string, LiveMediaState>>();
    const touchMedia = (st: LiveMediaState, beat: SharedBeat) => {
      if (beat.version <= (st.beatVersion ?? 0)) return;
      st.beatVersion = beat.version;
      st.lastBeat = beat.at;
      st.updatedAt = Math.max(st.updatedAt, beat.at);
      st.mediaInterrupted = beat.interrupted;
    };
    const calleeHeartbeatConfirmed = new Set<string>();
    const closeInFlight = new Set<string>();
    const effectsInFlight = new Set<string>();
    const ringTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const endedReasons = new Map<string, string>();
    // Business-layer group meeting duration clock per meetingId (Feishu/DingTalk-style Free tier guard in NebulaLoom)
    const groupClockStartMs = new Map<string, number>();

    const evaluateMeetingDurationPolicy = async (
      meeting: TytalkMeetingRow,
      activeCount: number,
      nowMs = Date.now()
    ): Promise<{ policy: NebulaMeetingPolicy; expired: boolean }> => {
      const cfg = await getConfigValues(meeting.workspace_id, undefined, { skipAutoProvision: true });
      const planCode = cfg.entitlement?.plan_code || cfg.planCode || 'free';
      const planName = cfg.entitlement?.plan_name || cfg.planName || 'Free Starter';
      const isFreePlan = cfg.mode === 'auto_cloud' && planCode === 'free';
      const quotaMode: 'daily_fair_use' | 'monthly_commercial' =
        cfg.entitlement?.quota_mode === 'monthly_commercial'
          ? 'monthly_commercial'
          : cfg.entitlement?.quota_mode === 'daily_fair_use'
            ? 'daily_fair_use'
            : isFreePlan
              ? 'daily_fair_use'
              : 'monthly_commercial';
      const billingPromptsSuppressed =
        cfg.entitlement?.billing_prompts_suppressed ?? (quotaMode === 'daily_fair_use' || isFreePlan);
      const upgradeUrl = billingPromptsSuppressed
        ? undefined
        : cfg.claimUrl || cfg.upgradeUrl || `${DEFAULT_CONSOLE_URL}/#billing`;
      const enforced =
        (isFreePlan || quotaMode === 'daily_fair_use') &&
        cfg.groupLimitEnabled &&
        cfg.groupLimitMinutes > 0;
      const quotaTelemetry = {
        quotaMode,
        billingPromptsSuppressed,
        dailyUsedMinutes:
          cfg.entitlement?.daily_used_minutes ?? (quotaMode === 'daily_fair_use' ? 0 : undefined),
        dailyLimitMinutes: cfg.entitlement?.daily_limit_minutes,
        dailyResetsAt: cfg.entitlement?.daily_resets_at,
        monthlyUsedMinutes: cfg.entitlement?.monthly_used_minutes,
        monthlyFreeMinutes: cfg.entitlement?.monthly_free_minutes,
        ...(upgradeUrl ? { upgradeUrl } : {}),
      };

      if (!enforced) {
        return {
          policy: {
            planCode,
            planName,
            unlimited: true,
            timerActive: false,
            groupThreshold: cfg.groupLimitThreshold,
            maxDurationSec: 0,
            ...quotaTelemetry,
          },
          expired: false,
        };
      }

      const maxDurationSec = cfg.groupLimitMinutes * 60;
      let startedAt = groupClockStartMs.get(meeting.id);
      if (startedAt === undefined && activeCount > cfg.groupLimitThreshold) {
        startedAt = nowMs;
        groupClockStartMs.set(meeting.id, startedAt);
      }

      if (startedAt === undefined) {
        return {
          policy: {
            planCode,
            planName,
            unlimited: false,
            timerActive: false,
            groupThreshold: cfg.groupLimitThreshold,
            maxDurationSec,
            ...quotaTelemetry,
          },
          expired: false,
        };
      }

      const expiresAtMs = startedAt + maxDurationSec * 1000;
      const remainingSec = Math.max(0, Math.ceil((expiresAtMs - nowMs) / 1000));
      return {
        policy: {
          planCode,
          planName,
          unlimited: false,
          timerActive: true,
          groupThreshold: cfg.groupLimitThreshold,
          maxDurationSec,
          remainingSec,
          expiresAtMs,
          ...quotaTelemetry,
        },
        expired: remainingSec <= 0,
      };
    };

    const listMeetingMediaStates = async (
      meetingId: string,
      observedLeases?: Map<string, number>
    ): Promise<ParticipantMediaState[]> => {
      const map = participantMediaStates.get(meetingId);
      if (!map) return [];
      const [leases, beats] = await Promise.all([
        observedLeases ?? getActiveLeases(meetingId),
        ctx.ephemeral?.hgetall<SharedBeat>(`participant_beats:${meetingId}`).catch(() => undefined),
      ]);
      const now = Date.now();
      const out: ParticipantMediaState[] = [];
      for (const [uid, st] of map.entries()) {
        const lease = leases.get(st.userId);
        const beat = beats?.[st.userId];
        // A hint only describes its matching numeric lease. A newer legacy
        // heartbeat has no hint and clears any stale interruption flag.
        if (lease !== undefined && beat?.at === lease) {
          touchMedia(st, beat);
        } else if (lease !== undefined && lease > (st.lastBeat ?? 0)) {
          st.lastBeat = lease;
          st.updatedAt = Math.max(st.updatedAt, lease);
          st.mediaInterrupted = false;
        }
        const { lastBeat, mediaInterrupted, beatVersion: _version, ...view } = st;
        const age = now - (lastBeat ?? st.updatedAt);
        if (age > PARTICIPANT_HEARTBEAT_TTL_MS) {
          map.delete(uid);
        } else {
          out.push({ ...view, reconnecting: mediaInterrupted === true || age >= INTERRUPTED_AFTER_MS });
        }
      }
      return out;
    };

    const upsertParticipantMediaState = (
      meetingId: string,
      state: LiveMediaState
    ): ParticipantMediaState => {
      let map = participantMediaStates.get(meetingId);
      if (!map) {
        map = new Map();
        participantMediaStates.set(meetingId, map);
      }
      // Replace any older uid entry belonging to the same userId (e.g. reconnect)
      for (const [existingUid, existing] of map.entries()) {
        if (existing.userId === state.userId && existingUid !== state.uid) {
          map.delete(existingUid);
        }
      }
      const previous = map.get(state.uid);
      // Quality and mute reports are not proof of a fresh presence lease.
      const keep = previous?.userId === state.userId && previous.joinedAt === state.joinedAt;
      map.set(state.uid, {
        ...state,
        lastBeat: keep ? previous.lastBeat : state.updatedAt,
        mediaInterrupted: keep ? previous.mediaInterrupted : state.reconnecting,
        beatVersion: keep ? previous.beatVersion : state.beatVersion,
      });
      const { beatVersion: _version, ...publicState } = state;
      return publicState;
    };

    const removeParticipantMediaState = (meetingId: string, userId: string): void => {
      const map = participantMediaStates.get(meetingId);
      if (!map) return;
      for (const [uid, st] of map.entries()) {
        if (st.userId === userId) {
          map.delete(uid);
        }
      }
      if (map.size === 0) participantMediaStates.delete(meetingId);
    };
    let sweepTimer: ReturnType<typeof setInterval> | null = null;
    let disposed = false;
    const activeStageByMeeting = new Map<string, MeetingStagePresentation>();

    const serializeSharedFile = (r: MeetingSharedFileRow): MeetingSharedFile => ({
      id: r.id,
      meetingId: r.meeting_id,
      workspaceId: r.workspace_id,
      sourceKind: r.source_kind === 'doc' ? 'doc' : 'upload',
      fileKind: (
        ['doc', 'sheet', 'pdf', 'image', 'video', 'audio', 'file'].includes(r.file_kind)
          ? r.file_kind
          : 'file'
      ) as MeetingFileKind,
      title: r.title,
      storageFileId: r.storage_file_id,
      docId: r.doc_id,
      mimeType: r.mime_type,
      sizeBytes: Number(r.size_bytes) || 0,
      sharedById: r.shared_by_id,
      sharedByName: r.shared_by_name,
      syncedToChat: Boolean(r.synced_to_chat),
      createdAt: typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
    });

    const serializeInvite = (r: CallInviteRow) => ({
      inviteId: r.id,
      meetingId: r.meeting_id,
      roomId: r.room_id,
      roomName: r.room_name,
      channelId: r.channel_id,
      callType: (r.call_type === 'audio' ? 'audio' : 'video') as 'audio' | 'video',
      inviterId: r.inviter_id,
      inviterName: r.inviter_name,
      calleeId: r.callee_id,
      calleeName: r.callee_name,
      status: r.status,
      createdAt: typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
      respondedAt: r.responded_at
        ? typeof r.responded_at === 'string'
          ? r.responded_at
          : r.responded_at.toISOString()
        : null,
    });

    const clearRingTimer = (inviteId: string) => {
      const t = ringTimers.get(inviteId);
      if (t) {
        clearTimeout(t);
        ringTimers.delete(inviteId);
      }
    };

    const createAndDispatchInvites = async (input: {
      meeting: TytalkMeetingRow;
      inviter: Parameters<typeof ctx.security.assertPermission>[0];
      calleeIds: string[];
      callType: 'audio' | 'video';
    }) => {
      const uniqueCallees = Array.from(
        new Set(input.calleeIds.map((id) => String(id).trim()).filter((id) => id && id !== input.inviter.id))
      ).slice(0, 32);
      if (uniqueCallees.length === 0) return [];

      const directory = ctx.identity.getDirectoryProvider();
      const createdInvites: Array<ReturnType<typeof serializeInvite>> = [];

      for (const calleeId of uniqueCallees) {
        const user = await directory.getUserById(calleeId).catch(() => null);
        const calleeName = user?.displayName ?? calleeId;

        // Cancel any previous still-ringing invite for the same meeting & callee
        const prevRinging = await ctx.db.query<{ id: string }>(
          `UPDATE call_invites
           SET status = 'cancelled', responded_at = NOW()
           WHERE meeting_id = $1 AND callee_id = $2 AND status = 'ringing'
           RETURNING id`,
          [input.meeting.id, calleeId]
        );
        for (const p of prevRinging) clearRingTimer(p.id);

        const inviteId = `inv_${randomUUID().slice(0, 10)}`;
        // Bump meetings.state_version atomically with ringing invite creation so concurrent peer_left version CAS aborts (P1-2)
        const rows = await ctx.db.query<CallInviteRow>(
          `WITH bumped AS (
             UPDATE meetings SET state_version = state_version + 1
             WHERE id = $3 AND status = 'active'
             RETURNING id
           )
           INSERT INTO call_invites
           (id, workspace_id, meeting_id, room_id, room_name, channel_id, call_type, inviter_id, inviter_name, callee_id, callee_name, status)
           SELECT $1,$2,b.id,$4,$5,$6,$7,$8,$9,$10,$11,'ringing'
           FROM bumped b
           RETURNING *`,
          [
            inviteId,
            input.inviter.workspaceId,
            input.meeting.id,
            input.meeting.tytalk_room_id,
            input.meeting.room_name,
            input.meeting.channel_id,
            input.callType,
            input.inviter.id,
            input.inviter.displayName,
            calleeId,
            calleeName,
          ]
        );
        if (!rows[0]) continue;
        const serialized = serializeInvite(rows[0]!);
        createdInvites.push(serialized);

        // Push instant targeted ringing notification to callee (including room mode so client pre-captures accurately)
        ctx.events.publish(
          'rtc.call.incoming',
          {
            ...serialized,
            emittedAtMs: Date.now(),
            mode: input.meeting.mode === 'call' ? ('call' as const) : ('meeting' as const),
          },
          [calleeId]
        );

        // Schedule auto-miss expiration after 45s
        const timer = setTimeout(() => {
          ringTimers.delete(inviteId);
          if (disposed) return;
          void (async () => {
            const missedRows = await ctx.db.query<CallInviteRow>(
              `UPDATE call_invites
               SET status = 'missed', responded_at = NOW()
               WHERE id = $1 AND status = 'ringing'
               RETURNING *`,
              [inviteId]
            );
            if (missedRows[0]) {
              const payload = serializeInvite(missedRows[0]);
              ctx.events.publish('rtc.call.missed', payload, [input.inviter.id, calleeId]);
              const mtgRows = await ctx.db.query<TytalkMeetingRow>(
                'SELECT * FROM meetings WHERE id = $1',
                [input.meeting.id]
              );
              const mtg = mtgRows[0];
              if (mtg && mtg.status === 'active') {
                await maybeAutoEndCall(
                  mtg,
                  {
                    id: calleeId,
                    type: 'system',
                    username: 'system',
                    displayName: missedRows[0].callee_name || '对方',
                    workspaceId: mtg.workspace_id,
                    roles: ['member'],
                    permissions: ['*'],
                  },
                  'call_missed'
                );
              }
            }
          })().catch(() => {});
        }, CALL_RING_TIMEOUT_MS);
        timer.unref?.();
        ringTimers.set(inviteId, timer);
      }

      if (createdInvites.length > 0) {
        ctx.events.publish('rtc.call.invited', {
          meetingId: input.meeting.id,
          roomId: input.meeting.tytalk_room_id,
          invites: createdInvites,
        });
      }
      return createdInvites;
    };

    const readDurableLeases = async (meetingId: string): Promise<Map<string, number>> => {
      const rows = await ctx.db.query<{ user_id: string; last_seen_at: Date | string }>(
        'SELECT user_id, last_seen_at FROM meeting_participants WHERE meeting_id = $1 AND last_seen_at >= $2::timestamptz',
        [meetingId, new Date(Date.now() - PARTICIPANT_HEARTBEAT_TTL_MS).toISOString()]
      );
      return new Map(rows.map(r => [r.user_id, new Date(r.last_seen_at).getTime()]));
    };

    const getActiveLeases = async (meetingId: string): Promise<Map<string, number>> => {
      const map = ctx.ephemeral
        ? await ctx.ephemeral.hgetall<number>(`participants:${meetingId}`)
            .then(entries => new Map(Object.entries(entries))).catch(() => readDurableLeases(meetingId))
        : activeParticipants.get(meetingId) ?? new Map<string, number>();
      const now = Date.now();
      for (const [uid, ts] of map.entries()) {
        if (!Number.isFinite(ts) || now - ts > PARTICIPANT_HEARTBEAT_TTL_MS) {
          map.delete(uid);
        }
      }
      return map;
    };
    const getActiveCount = async (meetingId: string): Promise<number> => (await getActiveLeases(meetingId)).size;

    const markCalleeHeartbeatConfirmed = async (meetingId: string, userId: string): Promise<void> => {
      calleeHeartbeatConfirmed.add(meetingId);
      if (ctx.ephemeral) {
        await ctx.ephemeral
          .hset(`callee_hb:${meetingId}`, userId, Date.now(), 24 * 60 * 60 * 1000)
          .catch(() => {});
      }
    };

    const hasCalleeHeartbeatConfirmed = async (meetingId: string): Promise<boolean> => {
      if (calleeHeartbeatConfirmed.has(meetingId)) return true;
      if (ctx.ephemeral) {
        try {
          const entries = await ctx.ephemeral.hgetall<number>(`callee_hb:${meetingId}`);
          if (Object.keys(entries).length > 0) {
            calleeHeartbeatConfirmed.add(meetingId);
            return true;
          }
        } catch {
          // fall back to local set
        }
      }
      return false;
    };

    const isInCalleeAcceptGrace = async (
      meetingId: string,
      invites: Array<Pick<CallInviteRow, 'status' | 'responded_at'>>,
      nowMs = Date.now()
    ): Promise<boolean> => {
      // Once the callee sends their first live meeting_heartbeat, clear the post-accept grace
      // so a sustained outage can expire after the recovery window.
      if (await hasCalleeHeartbeatConfirmed(meetingId)) {
        return false;
      }
      for (const inv of invites) {
        if (inv.status !== 'accepted' || !inv.responded_at) continue;
        const respondedMs = new Date(inv.responded_at).getTime();
        if (Number.isFinite(respondedMs) && nowMs - respondedMs < CALLEE_ACCEPT_GRACE_MS) {
          return true;
        }
      }
      return false;
    };

    const recordedParticipants = new Set<string>();

    const recordParticipantMembership = async (meetingId: string, userId: string): Promise<void> => {
      const key = `${meetingId}:${userId}`;
      if (recordedParticipants.has(key)) return;
      recordedParticipants.add(key);
      await ctx.db
        .query(
          `INSERT INTO meeting_participants (meeting_id, user_id)
           VALUES ($1, $2)
           ON CONFLICT (meeting_id, user_id) DO NOTHING`,
          [meetingId, userId]
        )
        .catch(() => {
          recordedParticipants.delete(key);
        });
    };

    const getAccessibleChannelIds = async (
      principal: Parameters<typeof ctx.security.assertPermission>[0]
    ): Promise<Set<string>> => {
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      if (!messaging) return new Set<string>();
      const channels = await messaging
        .listChannelsForUser(principal.id, principal.workspaceId)
        .catch(() => []);
      return new Set(channels.map((c) => c.id));
    };

    const canAccessMeeting = async (
      row: TytalkMeetingRow,
      principal: Parameters<typeof ctx.security.assertPermission>[0],
      accessibleChannelIds?: Set<string>
    ): Promise<boolean> => {
      if (row.workspace_id !== principal.workspaceId) return false;
      if (row.host_id === principal.id) return true;
      if (activeParticipants.get(row.id)?.has(principal.id)) return true;

      const partRows = await ctx.db.query<{ user_id: string }>(
        'SELECT user_id FROM meeting_participants WHERE meeting_id = $1 AND user_id = $2 LIMIT 1',
        [row.id, principal.id]
      );
      if (partRows.length > 0) return true;

      const invRows = await ctx.db.query<{ id: string }>(
        'SELECT id FROM call_invites WHERE meeting_id = $1 AND (callee_id = $2 OR inviter_id = $2) LIMIT 1',
        [row.id, principal.id]
      );
      if (invRows.length > 0) return true;

      if (row.channel_id) {
        const chSet = accessibleChannelIds ?? (await getAccessibleChannelIds(principal));
        if (chSet.has(row.channel_id)) return true;
      }
      return false;
    };

    const assertCanAccessMeeting = async (
      row: TytalkMeetingRow,
      principal: Parameters<typeof ctx.security.assertPermission>[0],
      message = '无权访问他人的私密会议或通话'
    ): Promise<void> => {
      if (!(await canAccessMeeting(row, principal))) {
        const err = new Error(message);
        err.name = 'PermissionDeniedError';
        throw err;
      }
    };

    const resolveMeetingEventRecipients = async (
      row: TytalkMeetingRow
    ): Promise<string[] | undefined> => {
      const targets = new Set<string>([row.host_id]);
      const activeMap = activeParticipants.get(row.id);
      if (activeMap) {
        for (const uid of activeMap.keys()) targets.add(uid);
      }
      const mediaMap = participantMediaStates.get(row.id);
      if (mediaMap) {
        for (const st of mediaMap.values()) {
          if (st.userId) targets.add(st.userId);
        }
      }
      const [partRows, invRows] = await Promise.all([
        ctx.db
          .query<{ user_id: string }>(
            'SELECT user_id FROM meeting_participants WHERE meeting_id = $1',
            [row.id]
          )
          .catch(() => []),
        ctx.db
          .query<{ callee_id: string; inviter_id: string }>(
            'SELECT callee_id, inviter_id FROM call_invites WHERE meeting_id = $1',
            [row.id]
          )
          .catch(() => []),
      ]);
      for (const p of partRows) targets.add(p.user_id);
      for (const inv of invRows) {
        targets.add(inv.callee_id);
        targets.add(inv.inviter_id);
      }
      if (row.channel_id) {
        const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        if (messaging) {
          const chs = await messaging
            .listChannelsForUser(row.host_id, row.workspace_id)
            .catch(() => []);
          const ch = chs.find((c) => c.id === row.channel_id);
          if (ch) {
            if (ch.memberIds.includes('*')) {
              return undefined;
            }
            for (const mid of ch.memberIds) targets.add(mid);
          }
        }
      }
      return Array.from(targets);
    };

    const markParticipantActiveWithVersion = async (
      meetingId: string,
      userId: string,
      opts?: { committedVersion?: number; reconnecting?: unknown; renewal?: boolean }
    ) => {
      const nowMs = Date.now();
      let stateVersion = opts?.committedVersion ?? 0;
      if (!stateVersion) {
        // Atomically lock meetings(status='active') + bump state_version + renew meeting_participants.last_seen_at
        // so heartbeat lease renewal and peer_left version CAS serialize cleanly even under PostgreSQL READ COMMITTED (P1-2).
        // Only join/accept may establish a lease. A delayed heartbeat cannot undo a leave.
        const writeLease = opts?.renewal
          ? `UPDATE meeting_participants mp SET last_seen_at = GREATEST(mp.last_seen_at, $3::timestamptz)
             FROM active_mtg WHERE mp.meeting_id = active_mtg.id AND mp.user_id = $2 AND mp.last_seen_at IS NOT NULL
             RETURNING mp.meeting_id`
          : `INSERT INTO meeting_participants (meeting_id, user_id, last_seen_at)
             SELECT id, $2, $3::timestamptz FROM active_mtg
             ON CONFLICT (meeting_id, user_id) DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at
             RETURNING meeting_id`;
        const leaseRows = await ctx.db.query<{ meeting_id: string; state_version: number | string }>(
          `WITH active_mtg AS (
             UPDATE meetings
             SET state_version = state_version + 1
             WHERE id = $1 AND status = 'active'
               AND (NOT $4::boolean OR EXISTS (SELECT 1 FROM meeting_participants mp
                 WHERE mp.meeting_id = $1 AND mp.user_id = $2 AND mp.last_seen_at IS NOT NULL))
             RETURNING id, state_version
           ), upserted AS (${writeLease})
           SELECT u.meeting_id, am.state_version
           FROM upserted u
           JOIN active_mtg am ON am.id = u.meeting_id`,
          [meetingId, userId, new Date(nowMs).toISOString(), Boolean(opts?.renewal)]
        );
        if (leaseRows.length === 0) {
          return null;
        }
        stateVersion = Number(leaseRows[0]!.state_version ?? 1) || 1;
      }
      recordedParticipants.add(`${meetingId}:${userId}`);
      const beat: SharedBeat = { at: nowMs, version: stateVersion, interrupted: opts?.reconnecting === true };
      if (ctx.ephemeral) {
        // Old replicas count numeric timestamps. Keep that hash unchanged;
        // share only the short-lived beat metadata, never the media/profile.
        await Promise.all([
          ctx.ephemeral.hset(`participants:${meetingId}`, userId, nowMs, PARTICIPANT_HEARTBEAT_TTL_MS).catch(() => {}),
          ctx.ephemeral.hset(`participant_beats:${meetingId}`, userId, beat, PARTICIPANT_HEARTBEAT_TTL_MS).catch(() => {}),
        ]);
      } else {
        let map = activeParticipants.get(meetingId);
        if (!map) {
          map = new Map();
          activeParticipants.set(meetingId, map);
        }
        map.set(userId, nowMs);
      }
      // The SQL lease is the commit point. A cache outage must not turn a
      // successful join into an artificial leave or report the room as ended.
      let leases = await getActiveLeases(meetingId);
      if (!leases.has(userId)) leases = await readDurableLeases(meetingId);
      return { count: leases.size, beat, leases };
    };

    const markParticipantActive = async (
      meetingId: string,
      userId: string,
      opts?: { committedVersion?: number }
    ): Promise<number> => {
      const res = await markParticipantActiveWithVersion(meetingId, userId, opts);
      return res?.count ?? 0;
    };

    const removeParticipant = async (meetingId: string, userId: string) => {
      // A duplicate leave (or an unknown guest ID on a public link) cannot end
      // a direct call. Only a participant who held a lease can relinquish it.
      const [removed] = await ctx.db.query<{ state_version: number | string }>(
        `WITH active_mtg AS (
           UPDATE meetings SET state_version = state_version + 1
           WHERE id = $1 AND status = 'active' AND EXISTS (SELECT 1 FROM meeting_participants mp
             WHERE mp.meeting_id = $1 AND mp.user_id = $2 AND mp.last_seen_at IS NOT NULL)
           RETURNING id, state_version
         )
         UPDATE meeting_participants mp SET last_seen_at = NULL FROM active_mtg
         WHERE mp.meeting_id = active_mtg.id AND mp.user_id = $2 AND mp.last_seen_at IS NOT NULL
         RETURNING active_mtg.state_version`,
        [meetingId, userId]
      );
      if (!removed) return { remaining: await getActiveCount(meetingId), removed: false };
      removeParticipantMediaState(meetingId, userId);
      if (ctx.ephemeral) {
        await ctx.ephemeral.hdel(`participants:${meetingId}`, userId);
        await ctx.ephemeral.hdel(`participant_beats:${meetingId}`, userId).catch(() => {});
      } else {
        activeParticipants.get(meetingId)?.delete(userId);
      }
      return { remaining: await getActiveCount(meetingId), removed: true };
    };

    const clearParticipants = async (meetingId: string): Promise<void> => {
      activeParticipants.delete(meetingId);
      participantMediaStates.delete(meetingId);
      calleeHeartbeatConfirmed.delete(meetingId);
      groupClockStartMs.delete(meetingId);
      await ctx.db
        .query(`UPDATE meeting_participants SET last_seen_at = NULL WHERE meeting_id = $1`, [meetingId])
        .catch(() => {});
      if (ctx.ephemeral) {
        await Promise.all([
          ctx.ephemeral.del(`participants:${meetingId}`),
          ctx.ephemeral.del(`participant_beats:${meetingId}`),
          ctx.ephemeral.del(`callee_hb:${meetingId}`),
        ]).catch((err) => {
          console.warn('[plugin:official.rtc-tytalk] ephemeral clearParticipants failed:', err instanceof Error ? err.message : String(err));
        });
      }
    };

    const ensureMeetingShareToken = async (row: TytalkMeetingRow): Promise<string> => {
      if (row.share_token && row.share_token.trim()) {
        return row.share_token.trim();
      }
      const next = generateMeetingShareToken();
      await ctx.db.query(
        `UPDATE meetings SET share_token = $2 WHERE id = $1 AND (share_token IS NULL OR share_token = '')`,
        [row.id, next]
      );
      const reread = await ctx.db.query<Pick<TytalkMeetingRow, 'share_token'>>(
        'SELECT share_token FROM meetings WHERE id = $1 LIMIT 1',
        [row.id]
      );
      const token = reread[0]?.share_token?.trim() || next;
      row.share_token = token;
      return token;
    };

    const serializeMeeting = async (r: TytalkMeetingRow, viewerId?: string) => {
      const shareToken =
        r.share_token && r.share_token.trim()
          ? r.share_token.trim()
          : r.status === 'active'
            ? await ensureMeetingShareToken(r)
            : null;
      return {
        id: r.id,
        channelId: r.channel_id,
        roomId: r.tytalk_room_id,
        roomName: r.room_name,
        profile: r.profile,
        slotCount: Number(r.slot_count),
        baseUrl: r.base_url,
        hostId: r.host_id,
        hostName: r.host_name,
        status: r.status,
        cardId: r.card_id,
        callType: (r.call_type === 'audio' ? 'audio' : 'video') as 'audio' | 'video',
        mode: (r.mode === 'call' ? 'call' : 'meeting') as 'call' | 'meeting',
        activeCount: r.status === 'active' ? await getActiveCount(r.id) : 0,
        canEnd: viewerId ? r.host_id === viewerId : false,
        shareToken,
        publicJoinEnabled: r.public_join_enabled !== false,
        ...(r.end_reason ? { endReason: r.end_reason } : {}),
        createdAt: typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
      };
    };

    type EndMeetingReason =
      | 'creator_ended'
      | 'all_left'
      | 'peer_left'
      | 'peer_timeout'
      | 'call_busy'
      | 'call_declined'
      | 'call_missed'
      | 'free_tier_duration_limit';

    const syncEndedMeetingCleanup = async (
      endedRow: TytalkMeetingRow,
      actor: Parameters<typeof ctx.security.assertPermission>[0],
      opts?: { maxCloseAttempts?: number }
    ): Promise<boolean> => {
      if (closeInFlight.has(endedRow.id)) return false;
      closeInFlight.add(endedRow.id);
      try {
        await clearParticipants(endedRow.id);
        // Dismiss any still-ringing invites idempotently; do NOT mark close_synced=TRUE if invite cancel SQL fails!
        let invitesCancelledOk = false;
        try {
          const pendingInvites = await ctx.db.query<CallInviteRow>(
            `UPDATE call_invites
             SET status = 'cancelled', responded_at = NOW()
             WHERE meeting_id = $1 AND status = 'ringing'
             RETURNING *`,
            [endedRow.id]
          );
          invitesCancelledOk = true;
          for (const inv of pendingInvites) {
            clearRingTimer(inv.id);
            ctx.events.publish('rtc.call.cancelled', serializeInvite(inv), [inv.callee_id, inv.inviter_id]);
          }
        } catch (invErr) {
          console.warn('[plugin:official.rtc-tytalk] cancel ringing invites failed; will retry in sweep', {
            meetingId: endedRow.id,
            error: invErr instanceof Error ? invErr.message : String(invErr),
          });
        }

        let cfg: ResolvedTytalkConfig;
        try {
          cfg = await getConfigValues(endedRow.workspace_id, actor, { skipAutoProvision: true });
        } catch (cfgErr) {
          // NEVER mark close_synced=TRUE on transient config/vault read failure; leave FALSE for sweep retry!
          console.warn('[plugin:official.rtc-tytalk] getConfigValues failed during /close sync; will retry in sweep', {
            meetingId: endedRow.id,
            error: cfgErr instanceof Error ? cfgErr.message : String(cfgErr),
          });
          return false;
        }
        if (!cfg.appId || !cfg.appSecret) {
          if (!endedRow.tytalk_room_id && invitesCancelledOk) {
            await ctx.db
              .query('UPDATE meetings SET close_synced = TRUE WHERE id = $1', [endedRow.id])
              .catch(() => {});
            return true;
          }
          // NEVER mark close_synced=TRUE when a remote TyTalk room exists but credentials are missing;
          // leave FALSE so sweep retries if credentials recover within the 24h ended_at window.
          console.warn('[plugin:official.rtc-tytalk] missing TyTalk credentials during /close sync; will retry in sweep', {
            meetingId: endedRow.id,
            roomId: endedRow.tytalk_room_id,
          });
          return false;
        }

        const attempts = Math.max(1, opts?.maxCloseAttempts ?? 2);
        let closedRemotely = false;
        let lastErr: unknown = null;
        for (let i = 0; i < attempts; i++) {
          try {
            await tytalkApiFetch(
              endedRow.base_url || cfg.baseUrl,
              `/api/v1/sdk/rooms/${encodeURIComponent(endedRow.tytalk_room_id)}/close`,
              cfg.appId,
              cfg.appSecret,
              {}
            );
            closedRemotely = true;
            break;
          } catch (err) {
            lastErr = err;
            const status = (err as { status?: number })?.status;
            // Strict TyTalk handleSDKCloseRoom contract (internal/control/server.go:2386-2402):
            // ONLY 404 Not Found means the room no longer exists; 409/410/5xx stay close_synced=FALSE for retry.
            if (status === 404) {
              closedRemotely = true;
              break;
            }
            if (i + 1 < attempts) {
              await new Promise((r) => setTimeout(r, 350));
            }
          }
        }
        if (closedRemotely && invitesCancelledOk) {
          await ctx.db
            .query('UPDATE meetings SET close_synced = TRUE WHERE id = $1', [endedRow.id])
            .catch(() => {});
          return true;
        }
        if (!closedRemotely) {
          console.warn('[plugin:official.rtc-tytalk] TyTalk room /close pending sweep retry', {
            meetingId: endedRow.id,
            roomId: endedRow.tytalk_room_id,
            error: lastErr instanceof Error ? lastErr.message : String(lastErr),
          });
        }
        return false;
      } finally {
        closeInFlight.delete(endedRow.id);
      }
    };

    interface RtcOutboxRow extends Record<string, unknown> {
      id: string;
      workspace_id: string;
      meeting_id: string;
      meeting_version: number | string;
      topic: string;
      payload_json: string;
      target_user_ids_json: string | null;
    }

    const OUTBOX_LEASE_MS = 30_000;

    // Two-phase lease-based Transactional Outbox dispatcher with bounded 24h delivery horizon
    // (pending -> processing(claim_token, lease_until) -> dispatched):
    // - Expiry/supersession is distinct from a successful local publish.
    // - Crash AFTER claim, BEFORE publish -> dispatched_at stays NULL, lease expires -> eligible for recovery.
    // - Crash AFTER publish, BEFORE ack -> lease expires -> re-published with identical eventId + emittedAtMs -> consumer deduplicates!
    const flushPendingOutboxEvents = async (
      meetingId?: string,
      extraEndedPayload?: Record<string, unknown>
    ): Promise<number> => {
      await ctx.db
        .query(
          `UPDATE rtc_event_outbox
           SET expired_at = NOW(), claim_token = NULL, lease_until = NULL
           WHERE dispatched_at IS NULL AND expired_at IS NULL
             AND (lease_until IS NULL OR lease_until <= NOW())
             AND created_at <= NOW() - INTERVAL '24 hours'`
        )
        .catch(() => {});
      const claimToken = `clm_${randomUUID()}`;
      const leaseUntilIso = new Date(Date.now() + OUTBOX_LEASE_MS).toISOString();
      const claimed = await ctx.db
        .query<RtcOutboxRow>(
          `WITH next_rows AS (
             SELECT id FROM rtc_event_outbox
             WHERE dispatched_at IS NULL AND expired_at IS NULL
               AND created_at > NOW() - INTERVAL '24 hours'
               AND (lease_until IS NULL OR lease_until <= NOW())
               AND ($1::text IS NULL OR meeting_id = $1)
             ORDER BY meeting_version ASC, created_at ASC
             LIMIT 25
             FOR UPDATE SKIP LOCKED
           )
           UPDATE rtc_event_outbox o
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
          // Terminal state irreversibility at the dispatcher: never emit stale rtc.call.answered after meeting ended
          if (row.topic === 'rtc.call.answered') {
            const mtgStatus = await ctx.db.query<Pick<TytalkMeetingRow, 'status'>>(
              'SELECT status FROM meetings WHERE id = $1 LIMIT 1',
              [row.meeting_id]
            );
            if (!mtgStatus[0] || mtgStatus[0].status !== 'active') {
              await ctx.db
                .query(
                  `UPDATE rtc_event_outbox SET expired_at = NOW(), claim_token = NULL, lease_until = NULL WHERE id = $1 AND claim_token = $2`,
                  [row.id, claimToken]
                )
                .catch(() => {});
              continue;
            }
          }
          const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
          if (row.topic === 'rtc.tytalk.ended' && extraEndedPayload && row.meeting_id === meetingId) {
            Object.assign(payload, extraEndedPayload);
          }
          let targetUserIds: string[] | undefined;
          if (row.target_user_ids_json !== null) {
            const parsed: unknown = JSON.parse(row.target_user_ids_json);
            if (!Array.isArray(parsed) || !parsed.length ||
                !parsed.every(id => typeof id === 'string' && id.trim() && id.trim() !== '*')) {
              throw new Error('Invalid RTC recipient snapshot');
            }
            targetUserIds = parsed;
          } else if (row.topic === 'rtc.tytalk.ended') {
            const mtgRows = await ctx.db.query<TytalkMeetingRow>(
              'SELECT * FROM meetings WHERE id = $1 AND workspace_id = $2 LIMIT 1',
              [row.meeting_id, row.workspace_id]
            );
            if (!mtgRows[0]) throw new Error('Missing meeting for RTC end');
            // Only a verified public channel may resolve to a workspace broadcast.
            targetUserIds = await resolveMeetingEventRecipients(mtgRows[0]);
          } else {
            throw new Error('Missing RTC recipient snapshot');
          }
          // Phase 2: Publish FIRST, then mark dispatched_at = NOW() ONLY AFTER publish succeeds!
          ctx.events.publish(row.topic, payload, targetUserIds, row.workspace_id);
          await ctx.db.query(
            `UPDATE rtc_event_outbox
             SET dispatched_at = NOW(), claim_token = NULL, lease_until = NULL
             WHERE id = $1 AND claim_token = $2`,
            [row.id, claimToken]
          );
          dispatched++;
        } catch (err) {
          // Release lease immediately so sweep/reboot retries without waiting for full lease expiry
          await ctx.db
            .query(
              `UPDATE rtc_event_outbox SET claim_token = NULL, lease_until = NULL WHERE id = $1 AND claim_token = $2 AND dispatched_at IS NULL`,
              [row.id, claimToken]
            )
            .catch(() => {});
          console.warn('[plugin:official.rtc-tytalk] outbox dispatch failed; lease released for retry', {
            outboxId: row.id,
            topic: row.topic,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      return dispatched;
    };

    const syncEndedMeetingEffects = async (
      endedRow: TytalkMeetingRow,
      actor: Parameters<typeof ctx.security.assertPermission>[0],
      opts?: { includeSystemMessage?: boolean; includeAudit?: boolean }
    ): Promise<boolean> => {
      if (endedRow.end_effects_synced === true) {
        await flushPendingOutboxEvents(endedRow.id).catch(() => {});
        return true;
      }
      if (effectsInFlight.has(endedRow.id)) return false;
      effectsInFlight.add(endedRow.id);
      try {
        const reason = (endedRow.end_reason || 'creator_ended') as EndMeetingReason;
        const meetingVersion = Number(endedRow.state_version ?? 1) || 1;
        const endRecipients = await resolveMeetingEventRecipients(endedRow);
        if (activeStageByMeeting.has(endedRow.id)) {
          activeStageByMeeting.delete(endedRow.id);
          ctx.events.publish(
            'rtc.meeting.stage_doc_changed',
            {
              meetingId: endedRow.id,
              meetingVersion,
              stage: null,
            },
            endRecipients,
            endedRow.workspace_id
          );
        }

        const cfg = await getConfigValues(endedRow.workspace_id, actor, { skipAutoProvision: true }).catch(
          () => ({ groupLimitMinutes: 60 })
        );
        const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        let endCard: InteractiveCard | undefined;
        // Strict P0-2 invariants:
        // 1) cardSyncedOk starts FALSE whenever card_id exists and only turns TRUE after updateInteractiveCard succeeds.
        // 2) systemMessageSyncedOk starts FALSE whenever a channel end message is required and only turns TRUE after
        //    idempotent sendTextMessage succeeds (never swallowed on transient failure -> guarantees eventually-once + at-most-once!).
        let cardSyncedOk = !endedRow.card_id;
        const needsSystemMessage = Boolean(
          endedRow.card_id && endedRow.channel_id && opts?.includeSystemMessage !== false
        );
        let systemMessageSyncedOk = !needsSystemMessage;
        if (endedRow.card_id && messaging) {
          const endSummary =
            reason === 'peer_timeout'
              ? '通话已结束（对方网络连接超时）'
              : reason === 'all_left'
              ? '会议已自动结束（所有参会人已离开）'
              : reason === 'peer_left'
                ? '通话已结束（对方已离开）'
                : reason === 'call_busy'
                  ? '对方忙线中，请稍后再拨'
                : reason === 'call_declined'
                  ? '通话已结束（对方已拒绝接听）'
                  : reason === 'call_missed'
                    ? '通话已结束（对方暂未接听）'
                    : reason === 'free_tier_duration_limit'
                      ? `多人会议已连续满 ${cfg.groupLimitMinutes || 60} 分钟并自动结束，如需继续请重新发起新会议`
                      : `会议已由创建者（${endedRow.host_name}）结束`;
          endCard = buildMeetingCard(endedRow, endSummary);
          try {
            await messaging.updateInteractiveCard({
              cardId: endedRow.card_id,
              card: endCard,
            });
            cardSyncedOk = true;
          } catch (cardErr) {
            cardSyncedOk = false;
            console.warn('[plugin:official.rtc-tytalk] updateInteractiveCard pending sweep retry', {
              meetingId: endedRow.id,
              error: cardErr instanceof Error ? cardErr.message : String(cardErr),
            });
          }
          if (cardSyncedOk && needsSystemMessage && endedRow.channel_id) {
            try {
              await messaging.sendTextMessage({
                channelId: endedRow.channel_id,
                senderId: 'system',
                text: `📹 TyTalk 会议「${endedRow.room_name}」${endSummary}`,
                // Deterministic DB-PRIMARY-KEY idempotency key: guarantees exactly-once system message
                // across retries, dual-instance simultaneous compensation, and crashes before end_effects_synced=TRUE!
                idempotencyKey: `rtc_tytalk_end_msg:${endedRow.id}`,
              });
              systemMessageSyncedOk = true;
            } catch (msgErr) {
              systemMessageSyncedOk = false;
              console.warn('[plugin:official.rtc-tytalk] sendTextMessage pending sweep retry', {
                meetingId: endedRow.id,
                error: msgErr instanceof Error ? msgErr.message : String(msgErr),
              });
            }
          }
        } else if (endedRow.card_id && !messaging) {
          console.warn('[plugin:official.rtc-tytalk] messaging capability unavailable; end_effects_synced stays FALSE for retry', {
            meetingId: endedRow.id,
          });
        }
        if (opts?.includeAudit !== false) {
          await ctx.security
            .audit({
              principal: actor,
              action:
                reason === 'creator_ended'
                  ? 'rtc.tytalk.meeting.end'
                  : 'rtc.tytalk.meeting.auto_end',
              resource: endedRow.id,
              decision: 'allow',
              metadata: { roomId: endedRow.tytalk_room_id, reason, meetingVersion },
            })
            .catch(() => {});
        }
        // Dispatch durable transactional outbox event ('evt_end_<meetingId>') via two-phase lease
        await flushPendingOutboxEvents(endedRow.id, endCard ? { updatedCard: endCard } : undefined);
        if (cardSyncedOk && systemMessageSyncedOk) {
          await ctx.db
            .query('UPDATE meetings SET end_effects_synced = TRUE WHERE id = $1', [endedRow.id])
            .catch(() => {});
          return true;
        }
        return false;
      } finally {
        effectsInFlight.delete(endedRow.id);
      }
    };

    const finalizeMeeting = async (
      existing: TytalkMeetingRow,
      options: {
        actor: Parameters<typeof ctx.security.assertPermission>[0];
        reason: EndMeetingReason;
        expectedVersion?: number;
      }
    ) => {
      // Single atomic 2-CTE transaction:
      // 1) Claim active -> ended with monotonic state_version bump + close_synced=FALSE + end_effects_synced=FALSE.
      //    For automatic closure, enforce strict Version CAS alongside ringing/lease checks
      //    so PostgreSQL READ COMMITTED EPQ immediately aborts if ANY concurrent heartbeat/invite bumped state_version (P1-2).
      // 2) Persist deterministic 'evt_end_<meetingId>' into rtc_event_outbox atomically in the SAME transaction (P0-2).
      const activeLeaseCutoffIso = new Date(Date.now() - PARTICIPANT_HEARTBEAT_TTL_MS).toISOString();
      // A different instance may have no local presence for a live call. For
      // automatic closure also test the durable leases under a version fence.
      const inviteEnd = ['call_declined', 'call_busy', 'call_missed'].includes(options.reason);
      const checkPresence = inviteEnd || ['peer_left', 'peer_timeout', 'all_left'].includes(options.reason);
      let expectedVer = options.expectedVersion ?? null;
      if (checkPresence && expectedVer === null) {
        const [fresh] = await ctx.db.query<{ state_version: string | number }>(
          "SELECT state_version FROM meetings WHERE id = $1 AND status = 'active'", [existing.id]
        );
        expectedVer = fresh ? Number(fresh.state_version) : null;
      }
      const updatedRows = await ctx.db.query<TytalkMeetingRow>(
        `WITH ended_mtg AS (
           UPDATE meetings
           SET status = 'ended',
               end_reason = $2,
               ended_at = NOW(),
               close_synced = FALSE,
               end_effects_synced = FALSE,
               state_version = state_version + 1
           WHERE id = $1
             AND status = 'active'
             AND (NOT $6::boolean OR state_version = $4::bigint)
             AND ($2 <> 'peer_timeout' OR EXISTS (
               SELECT 1 FROM meeting_participants mp WHERE mp.meeting_id = meetings.id
                 AND mp.last_seen_at < $3::timestamptz
             ))
             AND ($2 <> 'all_left' OR NOT EXISTS (
               SELECT 1 FROM meeting_participants mp WHERE mp.meeting_id = meetings.id
                 AND mp.last_seen_at >= $3::timestamptz
             ))
             AND (
               NOT $6::boolean OR $2 = 'all_left'
               OR (
                 NOT EXISTS (
                   SELECT 1 FROM call_invites ci
                   WHERE ci.meeting_id = meetings.id AND (ci.status = 'ringing' OR ($7::boolean AND ci.status = 'accepted'))
                 )
                 AND (
                   SELECT COUNT(*) FROM meeting_participants mp
                   WHERE mp.meeting_id = meetings.id
                     AND mp.last_seen_at IS NOT NULL
                     AND mp.last_seen_at >= $3::timestamptz
                 ) <= 1
               )
             )
           RETURNING *
         ),
         outbox_end AS (
           INSERT INTO rtc_event_outbox (
             id, workspace_id, meeting_id, meeting_version, topic, payload_json, target_user_ids_json
           )
           SELECT
             'evt_end_' || em.id,
             em.workspace_id,
             em.id,
             em.state_version,
             'rtc.tytalk.ended',
             json_build_object(
               'eventId', 'evt_end_' || em.id,
               'id', em.id,
               'meetingId', em.id,
               'meetingVersion', em.state_version,
               'roomId', em.tytalk_room_id,
               'roomName', em.room_name,
               'channelId', em.channel_id,
               'hostId', em.host_id,
               'hostName', em.host_name,
               'status', 'ended',
               'endReason', em.end_reason,
               'endedByName', $5::text,
               'emittedAtMs', (EXTRACT(EPOCH FROM NOW()) * 1000)::bigint
             )::text,
             NULL
           FROM ended_mtg em
           ON CONFLICT (id) DO NOTHING
           RETURNING id
         )
         SELECT em.* FROM ended_mtg em`,
        [existing.id, options.reason, activeLeaseCutoffIso, expectedVer, options.actor.displayName || 'System', checkPresence, inviteEnd]
      );
      if (updatedRows.length === 0) {
        const reread = await ctx.db.query<TytalkMeetingRow>(
          'SELECT * FROM meetings WHERE id = $1',
          [existing.id]
        );
        const cur = reread[0] ?? { ...existing, status: 'ended' as const };
        if (cur.status === 'ended') {
          if (cur.close_synced === false) {
            await syncEndedMeetingCleanup(cur, options.actor, { maxCloseAttempts: 1 }).catch(() => {});
          }
          if (cur.end_effects_synced === false) {
            await syncEndedMeetingEffects(cur, options.actor, { includeAudit: false }).catch(() => {});
          }
          await flushPendingOutboxEvents(cur.id).catch(() => {});
        }
        return serializeMeeting(cur, options.actor.id);
      }
      const updated = updatedRows[0]!;
      endedReasons.set(updated.id, options.reason);
      if (endedReasons.size > 500) {
        const firstKey = endedReasons.keys().next().value;
        if (firstKey) endedReasons.delete(firstKey);
      }

      await syncEndedMeetingCleanup(updated, options.actor, { maxCloseAttempts: 2 });
      await syncEndedMeetingEffects(updated, options.actor, { includeSystemMessage: true, includeAudit: true });
      return serializeMeeting(updated, options.actor.id);
    };

    const isDirectOneOnOneSession = (
      existing: TytalkMeetingRow,
      invites: Array<Pick<CallInviteRow, 'callee_id' | 'status'>>
    ): boolean => {
      if (existing.channel_id?.startsWith('chn_dm_')) return true;
      return existing.mode === 'call' && new Set(invites.map((i) => i.callee_id)).size <= 1;
    };

    // A surviving participant may advance the CAS version after an explicit leave.
    // Use durable peer history on retry and after failover, not process-local roster history.
    const departedPeerReason = async (meetingId: string, now = Date.now()) => {
      const [row] = await ctx.db.query<{ total: string | number; expired: string | number; departed: string | number }>(
        `SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE last_seen_at < $2::timestamptz) AS expired,
                COUNT(*) FILTER (WHERE last_seen_at IS NULL) AS departed
           FROM meeting_participants WHERE meeting_id = $1`,
        [meetingId, new Date(now - PARTICIPANT_HEARTBEAT_TTL_MS).toISOString()]
      );
      if (!row || Number(row.total) < 2) return null;
      if (Number(row.expired)) return 'peer_timeout' as const;
      return Number(row.departed) ? 'peer_left' as const : null;
    };

    const reconcileLonePeer = async (
      existing: TytalkMeetingRow,
      actor: Parameters<typeof ctx.security.assertPermission>[0],
      expectedVersion: number
    ) => {
      if (existing.mode !== 'call' && !existing.channel_id?.startsWith('chn_dm_')) return null;
      const invites = await ctx.db.query<Pick<CallInviteRow, 'callee_id' | 'status' | 'responded_at'>>(
        'SELECT callee_id, status, responded_at FROM call_invites WHERE meeting_id = $1', [existing.id]
      );
      if (!isDirectOneOnOneSession(existing, invites) || invites.some(i => i.status === 'ringing') ||
          await isInCalleeAcceptGrace(existing.id, invites) || (await getActiveCount(existing.id)) > 1) return null;
      const reason = await departedPeerReason(existing.id);
      if (!reason) return null;
      const ended = await finalizeMeeting(existing, { actor, reason, expectedVersion });
      return ended.status === 'ended'
        ? { activeCount: 0, ended: true, endReason: ended.endReason ?? reason, mediaStates: [] }
        : null;
    };

    const maybeAutoEndCall = async (
      existing: TytalkMeetingRow,
      actor: Parameters<typeof ctx.security.assertPermission>[0],
      reason: 'peer_left' | 'call_busy' | 'call_declined' | 'call_missed'
    ) => {
      if (existing.status !== 'active') {
        return null;
      }
      const invites = await ctx.db.query<Pick<CallInviteRow, 'callee_id' | 'status'>>(
        'SELECT callee_id, status FROM call_invites WHERE meeting_id = $1',
        [existing.id]
      );
      const isDirectCall = isDirectOneOnOneSession(existing, invites);
      if (existing.mode !== 'call' && !isDirectCall) {
        return null;
      }
      const hasRinging = invites.some((i) => i.status === 'ringing');
      if (hasRinging) {
        return null;
      }
      const remaining = await getActiveCount(existing.id);
      if (remaining === 0) {
        return finalizeMeeting(existing, { actor, reason: 'all_left' });
      }
      if (reason === 'peer_left') {
        if (remaining <= 1 && isDirectCall) {
          const ended = await finalizeMeeting(existing, { actor, reason });
          if (ended.status === 'ended') return ended;
          // A concurrent heartbeat wins the first CAS. Retry once; the sweep and the
          // next heartbeat also reconcile a still-unfinished leave, using the same SQL guards.
          return finalizeMeeting(existing, { actor, reason });
        }
        return null;
      }
      const hasAccepted = invites.some((i) => i.status === 'accepted');
      if (!hasAccepted && remaining <= 1) {
        const ended = await finalizeMeeting(existing, { actor, reason });
        if (ended.status === 'ended') return ended;
        // The checks in the same SQL statement must still hold on a version retry.
        return finalizeMeeting(existing, { actor, reason });
      }
      return null;
    };

    // Periodically sweep active meetings whose participants all timed out (or 1-on-1 calls whose peer dropped offline)
    sweepTimer = setInterval(() => {
      if (disposed) return;
      void (async () => {
        const activeRows = await ctx.db.query<TytalkMeetingRow>(
          `SELECT * FROM meetings WHERE status = 'active' LIMIT 100`
        );
        const now = Date.now();
        for (const mtg of activeRows) {
          const createdMs = new Date(mtg.created_at).getTime();
          if (Number.isFinite(createdMs) && now - createdMs < PARTICIPANT_HEARTBEAT_TTL_MS) {
            continue;
          }
          const remaining = await getActiveCount(mtg.id);
          const sysActor = {
            id: 'system',
            workspaceId: mtg.workspace_id,
            type: 'system' as const,
            username: 'system',
            displayName: 'System',
            roles: ['system'],
            permissions: ['*'],
          };
          if (remaining === 0) {
            await finalizeMeeting(mtg, { actor: sysActor, reason: 'all_left', expectedVersion: Number(mtg.state_version) });
            continue;
          }
          const policyCheck = await evaluateMeetingDurationPolicy(mtg, remaining, now);
          if (policyCheck.expired) {
            await finalizeMeeting(mtg, { actor: sysActor, reason: 'free_tier_duration_limit' });
            continue;
          }
          if (remaining === 1) await reconcileLonePeer(mtg, sysActor, Number(mtg.state_version));
        }
        // Flush any pending transactional outbox events (e.g. crash recovery after accept/end commit)
        await flushPendingOutboxEvents().catch(() => {});
        // Compensate any ended meetings whose remote /close OR end card/event effects failed or crashed mid-finalize.
        // Keyed by ended_at (NOT created_at!) so >2h long meetings still get full 24h compensation window.
        const pendingCloseRows = await ctx.db
          .query<TytalkMeetingRow>(
            `SELECT * FROM meetings
             WHERE status = 'ended'
               AND (close_synced = FALSE OR end_effects_synced = FALSE)
               AND (ended_at IS NULL OR ended_at > NOW() - INTERVAL '24 hours')
             LIMIT 20`
          )
          .catch(() => []);
        for (const endedMtg of pendingCloseRows) {
          const sysActor = {
            id: 'system',
            workspaceId: endedMtg.workspace_id,
            type: 'system' as const,
            username: 'system',
            displayName: 'System',
            roles: ['system'],
            permissions: ['*'],
          };
          if (endedMtg.close_synced === false) {
            await syncEndedMeetingCleanup(endedMtg, sysActor, { maxCloseAttempts: 1 }).catch(() => {});
          }
          if (endedMtg.end_effects_synced === false) {
            await syncEndedMeetingEffects(endedMtg, sysActor, { includeAudit: false }).catch(() => {});
          }
        }
      })().catch(() => {});
    }, 10_000);
    sweepTimer.unref?.();
    // Immediately flush any uncommitted-before-crash outbox events on plugin startup/reboot (P0-1/P0-2)
    const startupOutboxTimer = setTimeout(() => {
      if (!disposed) {
        void flushPendingOutboxEvents().catch(() => {});
      }
    }, 20);
    startupOutboxTimer.unref?.();

    // ==================== Core RTC Actions ====================

    const maskAppId = (raw: string): string => {
      if (!raw) return '';
      if (raw.length <= 8) return `${raw.slice(0, 2)}****`;
      return `${raw.slice(0, 4)}****${raw.slice(-4)}`;
    };

    const serializeConfigResponse = (cfg: ResolvedTytalkConfig, isServerAdmin: boolean) => {
      const quotaMode: 'daily_fair_use' | 'monthly_commercial' =
        cfg.entitlement?.quota_mode === 'monthly_commercial'
          ? 'monthly_commercial'
          : cfg.entitlement?.quota_mode === 'daily_fair_use'
            ? 'daily_fair_use'
            : cfg.mode === 'auto_cloud' && (cfg.entitlement?.plan_code || cfg.planCode || 'free') === 'free'
              ? 'daily_fair_use'
              : 'monthly_commercial';
      const billingPromptsSuppressed =
        cfg.entitlement?.billing_prompts_suppressed ?? (quotaMode === 'daily_fair_use');
      return {
        mode: cfg.mode,
        baseUrl: cfg.baseUrl,
        appId: isServerAdmin ? cfg.appId : maskAppId(cfg.appId),
        hasAppSecret: Boolean(cfg.appSecret),
        defaultProfile: cfg.defaultProfile,
        defaultSlotCount: cfg.defaultSlotCount,
        readOnlyPreview: !isServerAdmin,
        tenantId: cfg.tenantId,
        ns: cfg.ns,
        planCode: cfg.entitlement?.plan_code || cfg.planCode,
        planName: cfg.entitlement?.plan_name || cfg.planName,
        quotaMode,
        billingPromptsSuppressed,
        claimUrl: isServerAdmin ? cfg.claimUrl : '',
        consoleUrl: cfg.consoleUrl,
        upgradeUrl: billingPromptsSuppressed ? '' : cfg.upgradeUrl,
        entitlement: cfg.entitlement,
        groupLimitEnabled: cfg.groupLimitEnabled,
        groupLimitThreshold: cfg.groupLimitThreshold,
        groupLimitMinutes: cfg.groupLimitMinutes,
        ...(cfg.provisionError ? { provisionError: cfg.provisionError } : {}),
      };
    };

    ctx.actions.register('get_config', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const cfg = await getConfigValues(principal.workspaceId, principal);
      if (cfg.appId && cfg.appSecret && cfg.mode === 'auto_cloud') {
        const refreshed = await refreshWorkspaceEntitlement(principal.workspaceId, cfg, false);
        if (refreshed) {
          cfg.entitlement = refreshed;
          cfg.planCode = refreshed.plan_code;
          cfg.planName = refreshed.plan_name;
        }
      }
      const isServerAdmin = principal.isServerAdmin !== false;
      return serializeConfigResponse(cfg, isServerAdmin);
    });

    ctx.actions.register('auto_provision', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.tytalk.configure');
      const rotateSecret = Boolean(payload.rotateSecret);
      const cloudBaseUrl = payload.cloudBaseUrl ? String(payload.cloudBaseUrl).trim() : undefined;
      const provisioned = await provisionWorkspaceOnCloud(principal.workspaceId, principal, {
        rotateSecret,
        cloudBaseUrl,
      });
      await ctx.security.audit({
        principal,
        action: 'rtc.tytalk.cloud.provision',
        resource: provisioned.appId,
        decision: 'allow',
        metadata: {
          workspaceId: principal.workspaceId,
          tenantId: provisioned.tenantId,
          planCode: provisioned.planCode,
          rotateSecret,
        },
      });
      return serializeConfigResponse(provisioned, principal.isServerAdmin !== false);
    });

    ctx.actions.register('refresh_entitlement', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const cfg = await getConfigValues(principal.workspaceId, principal);
      const refreshed = await refreshWorkspaceEntitlement(principal.workspaceId, cfg, true);
      if (refreshed) {
        cfg.entitlement = refreshed;
        cfg.planCode = refreshed.plan_code;
        cfg.planName = refreshed.plan_name;
      }
      return serializeConfigResponse(cfg, principal.isServerAdmin !== false);
    });

    ctx.actions.register('save_config', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.tytalk.configure');
      const baseUrl = String(payload.baseUrl ?? DEFAULT_CLOUD_API_URL)
        .trim()
        .replace(/\/+$/, '');
      if (!/^https?:\/\/.+/.test(baseUrl)) {
        throw new Error('TyTalk 服务地址必须以 http:// 或 https:// 开头');
      }
      const appId = String(payload.appId ?? '').trim();
      const appSecret = payload.appSecret !== undefined ? String(payload.appSecret).trim() : '';
      const defaultProfile = String(payload.defaultProfile ?? 'av_meeting');
      const defaultSlotCount = Math.min(16, Math.max(2, Number(payload.defaultSlotCount ?? 8) || 8));
      const mode: 'auto_cloud' | 'custom' =
        payload.mode === 'auto_cloud' ? 'auto_cloud' : 'custom';
      const groupLimitEnabled =
        payload.groupLimitEnabled !== undefined ? Boolean(payload.groupLimitEnabled) : undefined;
      const groupLimitMinutes =
        payload.groupLimitMinutes !== undefined
          ? Math.min(1440, Math.max(0, Number(payload.groupLimitMinutes) || 0))
          : undefined;

      // Keep global default profile/slotCount (and legacy global creds when server admin saves custom)
      const pairs: Array<[string, string]> = [
        ['defaultProfile', defaultProfile],
        ['defaultSlotCount', String(defaultSlotCount)],
      ];
      if (principal.isServerAdmin !== false && mode === 'custom') {
        pairs.push(['baseUrl', baseUrl], ['appId', appId]);
      }
      for (const [k, v] of pairs) {
        await ctx.db.query(
          `INSERT INTO config (key, value) VALUES ($1, $2)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          [k, v]
        );
      }
      if (appSecret) {
        await ctx.secrets.set(`app_secret:${principal.workspaceId}`, appSecret);
        if (principal.isServerAdmin !== false && mode === 'custom') {
          await ctx.secrets.set('app_secret', appSecret);
        }
      }

      if (appId || mode === 'custom' || groupLimitEnabled !== undefined || groupLimitMinutes !== undefined) {
        await ctx.db.query(
          `INSERT INTO workspace_tytalk_configs
           (workspace_id, mode, base_url, app_id, group_limit_enabled, group_limit_minutes, updated_at)
           VALUES ($1, $2, $3, $4, COALESCE($5, TRUE), COALESCE($6, 60), NOW())
           ON CONFLICT (workspace_id) DO UPDATE SET
             mode = EXCLUDED.mode,
             base_url = EXCLUDED.base_url,
             app_id = CASE WHEN EXCLUDED.app_id <> '' THEN EXCLUDED.app_id ELSE workspace_tytalk_configs.app_id END,
             group_limit_enabled = COALESCE($5, workspace_tytalk_configs.group_limit_enabled),
             group_limit_minutes = COALESCE($6, workspace_tytalk_configs.group_limit_minutes),
             updated_at = NOW()`,
          [
            principal.workspaceId,
            mode,
            baseUrl,
            appId,
            groupLimitEnabled ?? null,
            groupLimitMinutes ?? null,
          ]
        );
      }

      await ctx.security.audit({
        principal,
        action: 'rtc.tytalk.config.save',
        resource: baseUrl,
        decision: 'allow',
        metadata: { workspaceId: principal.workspaceId, mode, appId, updatedSecret: Boolean(appSecret) },
      });

      const saved = await getConfigValues(principal.workspaceId, principal, { skipAutoProvision: true });
      return serializeConfigResponse(saved, principal.isServerAdmin !== false);
    });

    ctx.actions.register('test_connection', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const cfg = await getConfigValues(principal.workspaceId, principal);
      const start = Date.now();
      let readyz: { ok?: boolean; nodes?: number } = {};
      try {
        const res = await fetchWithRetry(`${cfg.baseUrl}/readyz`, {
          signal: AbortSignal.timeout(10_000),
        });
        readyz = (await res.json().catch(() => ({}))) as { ok?: boolean; nodes?: number };
        if (!res.ok) {
          return {
            ok: false,
            latencyMs: Date.now() - start,
            baseUrl: cfg.baseUrl,
            error: `readyz 返回 HTTP ${res.status}`,
          };
        }
      } catch (err) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          baseUrl: cfg.baseUrl,
          error: err instanceof Error ? err.message : String(err),
        };
      }

      let authVerified = false;
      let authMessage = '未填写 App ID / App Secret（仅验证了集群在线状态）';
      if (cfg.appId && cfg.appSecret) {
        try {
          const probe = await tytalkApiFetch<TytalkRoomResponse>(
            cfg.baseUrl,
            '/api/v1/sdk/rooms',
            cfg.appId,
            cfg.appSecret,
            {
              room_name: 'nebulaloom-health-probe',
              profile: cfg.defaultProfile,
              slot_count: cfg.defaultSlotCount,
              publish_policy: 'open',
              get_or_create: true,
            }
          );
          authVerified = Boolean(probe.room?.id);
          authMessage = `App 凭证鉴权成功（探测房间 ID: ${probe.room.id}）`;
        } catch (err) {
          return {
            ok: false,
            latencyMs: Date.now() - start,
            baseUrl: cfg.baseUrl,
            nodes: readyz.nodes ?? 0,
            authVerified: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }

      return {
        ok: true,
        latencyMs: Date.now() - start,
        baseUrl: cfg.baseUrl,
        nodes: readyz.nodes ?? 0,
        authVerified,
        message: `TyTalk 集群在线（${readyz.nodes ?? 0} 个媒体节点）· ${authMessage}`,
      };
    });

    const startMeetingFn = async (
      payload: Record<string, unknown>,
      principal: Parameters<typeof ctx.security.assertPermission>[0]
    ): Promise<{ meeting: Awaited<ReturnType<typeof serializeMeeting>>; session: TytalkJoinSession }> => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const cfg = await getConfigValues(principal.workspaceId, principal);
      const defaultChannel =
        principal.workspaceId === 'ws_default'
          ? 'chn_general'
          : `chn_general_${principal.workspaceId}`;
      const channelId =
        payload.channelId === null || payload.channelId === ''
          ? null
          : payload.channelId
            ? String(payload.channelId)
            : defaultChannel;
      const callType: 'audio' | 'video' = payload.callType === 'audio' ? 'audio' : 'video';
      const mode: 'call' | 'meeting' = payload.mode === 'call' ? 'call' : 'meeting';
      const rawName = String(payload.roomName ?? '').trim();
      const apiRoomName = buildTytalkApiRoomName(rawName, channelId ?? 'private', mode);
      const displayRoomName = rawName || apiRoomName;
      const profile = String(payload.profile ?? cfg.defaultProfile);
      const slotCount = Number(payload.slotCount ?? cfg.defaultSlotCount) || 8;

      // 1. Create or get room on real TyTalk Control Plane using strict ASCII room_name
      const created = await tytalkApiFetch<TytalkRoomResponse>(
        cfg.baseUrl,
        '/api/v1/sdk/rooms',
        cfg.appId,
        cfg.appSecret,
        {
          room_name: apiRoomName,
          profile,
          slot_count: slotCount,
          publish_policy: 'open',
          get_or_create: true,
        }
      );
      const rm = created.room;

      // 2. Mint moderator room token for the meeting host
      const uid = buildTytalkUid(principal.username, principal.id);
      const hostDisplayName = String(principal.displayName || principal.username || '').trim();
      const minted = await tytalkApiFetch<TytalkTokenResponse>(
        cfg.baseUrl,
        `/api/v1/sdk/rooms/${encodeURIComponent(rm.id)}/token`,
        cfg.appId,
        cfg.appSecret,
        {
          uid,
          ...(hostDisplayName ? { display_name: hostDisplayName } : {}),
          role: 'moderator',
          ttl_sec: 14400,
        }
      );

      const id = `tymtg_${randomUUID().slice(0, 8)}`;
      const cardId = channelId ? `card_${id}` : null;
      const shareToken = generateMeetingShareToken();
      const rows = await ctx.db.query<TytalkMeetingRow>(
        `INSERT INTO meetings
         (id, workspace_id, channel_id, tytalk_room_id, room_name, profile, slot_count, base_url, host_id, host_name, status, card_id, call_type, mode, share_token, public_join_enabled)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'active',$11,$12,$13,$14,TRUE)
         RETURNING *`,
        [
          id,
          principal.workspaceId,
          channelId,
          rm.id,
          displayRoomName,
          rm.profile || profile,
          rm.slot_count || slotCount,
          cfg.baseUrl,
          principal.id,
          principal.displayName,
          cardId,
          callType,
          mode,
          shareToken,
        ]
      );
      const saved = rows[0]!;

      // 3. Push clickable A2UI Interactive Meeting Card into IM channel
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      if (messaging && channelId) {
        const canSend = ctx.security.checkPermission(principal, 'im.message.send');
        if (canSend.allowed) {
          await messaging.sendInteractiveCard({
            channelId,
            senderId: principal.id,
            card: buildMeetingCard(saved),
          });
        }
      }

      await ctx.security.audit({
        principal,
        action: 'rtc.tytalk.meeting.start',
        resource: rm.id,
        decision: 'allow',
        metadata: {
          channelId,
          roomName: displayRoomName,
          tytalkRoomName: rm.room_name || apiRoomName,
          baseUrl: cfg.baseUrl,
          callType,
          mode,
        },
      });

      const joinSource = mode === 'call' ? ('caller' as const) : ('meeting_host' as const);
      const initialMic: 'on' | 'off' = mode === 'call' ? 'on' : 'off';
      const initialCamera: 'on' | 'off' = mode === 'call' && callType === 'video' ? 'on' : 'off';

      await markParticipantActive(saved.id, principal.id);
      const nowMs = Date.now();
      upsertParticipantMediaState(saved.id, {
        uid: minted.uid,
        userId: principal.id,
        displayName: principal.displayName,
        role: 'moderator',
        speaking: initialMic === 'on',
        micMuted: initialMic !== 'on',
        joinedAt: nowMs,
        updatedAt: nowMs,
      });
      const initialParticipants = await listMeetingMediaStates(saved.id);

      const { policy: initialMeetingPolicy } = await evaluateMeetingDurationPolicy(saved, 1);
      const session: TytalkJoinSession = {
        provider: 'tytalk',
        meetingId: saved.id,
        baseUrl: cfg.baseUrl,
        roomId: rm.id,
        roomName: displayRoomName,
        roomToken: minted.room_token,
        uid: minted.uid,
        role: minted.role,
        slotCount: rm.slot_count || slotCount,
        iceServers: minted.ice_servers ?? [],
        channelId,
        callType,
        mode,
        joinSource,
        initialMic,
        initialCamera,
        initialParticipants,
        meetingPolicy: initialMeetingPolicy,
        shareToken,
        publicJoinEnabled: true,
      };
      const serialized = await serializeMeeting(saved, principal.id);
      const startRecipients = await resolveMeetingEventRecipients(saved);
      ctx.events.publish('rtc.tytalk.started', serialized, startRecipients, saved.workspace_id);
      ctx.events.publish(
        'rtc.tytalk.roster',
        {
          meetingId: saved.id,
          participants: initialParticipants,
        },
        startRecipients,
        saved.workspace_id
      );
      return { meeting: serialized, session };
    };

    const joinMeetingCore = async (
      payload: Record<string, unknown>,
      principal: Parameters<typeof ctx.security.assertPermission>[0],
      options?: {
        joinSource?: 'callee_accept' | 'manual_join';
        callTypeOverride?: 'audio' | 'video';
        commitInviteId?: string;
      }
    ): Promise<{ session: TytalkJoinSession; meeting?: TytalkMeetingRow; committedInvite?: CallInviteRow }> => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const cfg = await getConfigValues(principal.workspaceId, principal);
      const roomId = String(payload.roomId ?? '').trim();
      const meetingId = payload.meetingId ? String(payload.meetingId) : '';

      let row: TytalkMeetingRow | undefined;
      if (meetingId) {
        const r = await ctx.db.query<TytalkMeetingRow>('SELECT * FROM meetings WHERE id = $1', [
          meetingId,
        ]);
        row = r[0];
      } else if (roomId) {
        const r = await ctx.db.query<TytalkMeetingRow>(
          'SELECT * FROM meetings WHERE tytalk_room_id = $1 ORDER BY created_at DESC LIMIT 1',
          [roomId]
        );
        row = r[0];
      }

      const targetRoomId = row?.tytalk_room_id || roomId;
      if (!targetRoomId) throw new Error('缺少 TyTalk roomId');
      if (row) {
        const hasAccess = await canAccessMeeting(row, principal);
        if (!hasAccess) {
          const canJoinAdhocByRoomCode =
            row.mode === 'meeting' &&
            !row.channel_id &&
            !meetingId &&
            Boolean(roomId) &&
            roomId === row.tytalk_room_id;
          if (!canJoinAdhocByRoomCode) {
            const err = new Error(
              row.mode === 'call'
                ? '无权加入他人的私密通话'
                : '无权加入该私密会议，请先获取会议号或邀请链接'
            );
            err.name = 'PermissionDeniedError';
            throw err;
          }
        }
      }
      if (row && row.status === 'ended') {
        // Self-heal any stale interactive card in IM so the ended state is reflected immediately
        if (row.card_id) {
          const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
          await messaging
            ?.updateInteractiveCard({
              cardId: row.card_id,
              card: buildMeetingCard(row, '该会议或通话已结束'),
            })
            .catch(() => {});
        }
        throw new Error('该会议或通话已结束');
      }

      const baseUrl = row?.base_url || cfg.baseUrl;
      // Strict host rule: ONLY the meeting creator gets moderator role
      const isCreator = Boolean(row && row.host_id === principal.id);
      const uid = buildTytalkUid(principal.username, principal.id);
      const joinDisplayName = String(principal.displayName || principal.username || '').trim();

      const minted = await tytalkApiFetch<TytalkTokenResponse>(
        baseUrl,
        `/api/v1/sdk/rooms/${encodeURIComponent(targetRoomId)}/token`,
        cfg.appId,
        cfg.appSecret,
        {
          uid,
          ...(joinDisplayName ? { display_name: joinDisplayName } : {}),
          role: isCreator ? 'moderator' : 'speaker',
          ttl_sec: 14400,
        }
      );

      // Pre-compute ALL fallible metadata (share token, recipients, duration policy) BEFORE the 4-CTE accept commit
      // so the 4-CTE SQL transaction is the SINGLE, IRREVERSIBLE business commit point (zero post-commit rollback!).
      let rowShareToken: string | null = null;
      let preJoinRecipients: string[] = [];
      let joinPolicy: NebulaMeetingPolicy | undefined;
      if (row) {
        rowShareToken = await ensureMeetingShareToken(row).catch(() => row?.share_token ?? null);
        preJoinRecipients = (await resolveMeetingEventRecipients(row).catch(() => [])) ?? [];
        const approxCount = (await getActiveCount(row.id).catch(() => 0)) + 1;
        joinPolicy = (await evaluateMeetingDurationPolicy(row, approxCount).catch(() => ({ policy: undefined }))).policy;
      }

      // Single atomic 4-CTE SQL transaction AFTER the external TyTalk token RTT completes:
      // 1) Lock meetings(status='active' AND EXISTS ringing invite) + bump state_version
      // 2) Transition call_invites('ringing' -> 'accepted')
      // 3) Upsert meeting_participants(last_seen_at)
      // 4) Insert deterministic 'evt_ans_<inviteId>' into rtc_event_outbox (crash-recoverable event intent!)
      let committedInvite: CallInviteRow | undefined;
      let committedMeetingVersion = Number(row?.state_version ?? 1) || 1;
      if (row && options?.commitInviteId) {
        const nowIso = new Date().toISOString();
        const committedRows = await ctx.db.query<CallInviteRow & { meeting_state_version: number | string }>(
          `WITH locked_meeting AS (
             UPDATE meetings
             SET state_version = state_version + 1
             WHERE id = $2
               AND status = 'active'
               AND EXISTS (
                 SELECT 1 FROM call_invites
                 WHERE id = $1 AND meeting_id = $2 AND status = 'ringing'
               )
             RETURNING id, state_version
           ),
           committed_invite AS (
             UPDATE call_invites
             SET status = 'accepted', responded_at = NOW()
             WHERE id = $1
               AND meeting_id IN (SELECT id FROM locked_meeting)
               AND status = 'ringing'
             RETURNING *
           ),
           upserted_participant AS (
             INSERT INTO meeting_participants (meeting_id, user_id, last_seen_at)
             SELECT ci.meeting_id, $3, $4::timestamptz
             FROM committed_invite ci
             ON CONFLICT (meeting_id, user_id) DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at
             RETURNING meeting_id
           ),
           outbox_event AS (
             INSERT INTO rtc_event_outbox (
               id, workspace_id, meeting_id, meeting_version, topic, payload_json, target_user_ids_json
             )
             SELECT
               'evt_ans_' || ci.id,
               ci.workspace_id,
               ci.meeting_id,
               lm.state_version,
               'rtc.call.answered',
               json_build_object(
                 'eventId', 'evt_ans_' || ci.id,
                 'inviteId', ci.id,
                 'meetingId', ci.meeting_id,
                 'meetingVersion', lm.state_version,
                 'roomId', ci.room_id,
                 'roomName', ci.room_name,
                 'channelId', ci.channel_id,
                 'callType', ci.call_type,
                 'inviterId', ci.inviter_id,
                 'inviterName', ci.inviter_name,
                 'calleeId', ci.callee_id,
                 'calleeName', ci.callee_name,
                 'status', 'accepted',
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
           JOIN locked_meeting lm ON lm.id = ci.meeting_id
           JOIN upserted_participant up ON up.meeting_id = ci.meeting_id`,
          [options.commitInviteId, row.id, principal.id, nowIso]
        );
        const committedRow = committedRows[0];
        if (!committedRow) {
          const [latestMtgRows, latestInvRows] = await Promise.all([
            ctx.db.query<Pick<TytalkMeetingRow, 'status'>>(
              'SELECT status FROM meetings WHERE id = $1 LIMIT 1',
              [row.id]
            ),
            ctx.db.query<Pick<CallInviteRow, 'status'>>(
              'SELECT status FROM call_invites WHERE id = $1 LIMIT 1',
              [options.commitInviteId]
            ),
          ]);
          if (!latestMtgRows[0] || latestMtgRows[0].status !== 'active') {
            throw new Error('该通话已结束');
          }
          if (latestInvRows[0]?.status === 'accepted') {
            throw new Error('该通话已在其他设备接听');
          }
          throw new Error('该呼叫已取消、拒绝或超时');
        }
        committedInvite = committedRow;
        committedMeetingVersion = Number(committedRow.meeting_state_version) || committedMeetingVersion;
        clearRingTimer(options.commitInviteId);
      } else if (row) {
        const latestRows = await ctx.db.query<Pick<TytalkMeetingRow, 'status' | 'state_version'>>(
          'SELECT status, state_version FROM meetings WHERE id = $1 LIMIT 1',
          [row.id]
        );
        if (!latestRows[0] || latestRows[0].status !== 'active') {
          throw new Error('该会议或通话已结束');
        }
        committedMeetingVersion = Number(latestRows[0].state_version ?? 1) || 1;
      }

      const joinSource = options?.joinSource ?? 'manual_join';
      const effectiveCallType: 'audio' | 'video' =
        options?.callTypeOverride ?? (row?.call_type === 'audio' ? 'audio' : 'video');
      // Policy:
      //  - Answering a direct or group call (`callee_accept`) ALWAYS unmutes mic immediately (and camera for video calls)
      //  - Manually joining a shared meeting/call from chat card or room ID (`manual_join`) ALWAYS starts muted
      const initialMic: 'on' | 'off' = joinSource === 'callee_accept' ? 'on' : 'off';
      const initialCamera: 'on' | 'off' =
        joinSource === 'callee_accept' && row?.mode === 'call' && effectiveCallType === 'video'
          ? 'on'
          : 'off';

      // Post-commit phase: the 4-CTE SQL transaction above is the SINGLE, IRREVERSIBLE business commit point
      // (invite='accepted', meeting_participants.last_seen_at=NOW(), outbox='evt_ans_<id>' are all durably committed).
      // Therefore we NEVER silently roll back an already-committed accept (eliminating concurrent outbox dispatch vs rollback split!).
      // Ephemeral cache warm, roster notifications, and immediate outbox flush are strictly non-fatal best-effort.
      let initialParticipants: ParticipantMediaState[] = [];
      if (row) {
        let joined = Boolean(committedInvite);
        try {
          const presence = await markParticipantActiveWithVersion(row.id, principal.id, {
            committedVersion: committedInvite ? committedMeetingVersion : undefined,
          });
          if (!presence) throw new Error('该会议或通话已结束');
          joined = true;
          const { count: activeCount, leases } = presence;
          const nowMs = Date.now();
          const joinerState = upsertParticipantMediaState(row.id, {
            uid: minted.uid,
            userId: principal.id,
            displayName: principal.displayName,
            role: isCreator ? 'moderator' : 'speaker',
            speaking: initialMic === 'on',
            micMuted: initialMic !== 'on',
            joinedAt: nowMs,
            updatedAt: nowMs,
          });
          initialParticipants = await listMeetingMediaStates(row.id, leases);
          const joinRecipients =
            preJoinRecipients.length > 0
              ? Array.from(new Set([...preJoinRecipients, principal.id]))
              : await resolveMeetingEventRecipients(row).catch(() => [principal.id]);
          // Flush durable transactional outbox FIRST so rtc.call.answered (committedMeetingVersion)
          // is dispatched cleanly before same-version join roster/participants notifications.
          if (committedInvite) {
            await flushPendingOutboxEvents(row.id).catch(() => {});
          }
          ctx.events.publish(
            'rtc.tytalk.participants',
            {
              meetingId: row.id,
              meetingVersion: committedMeetingVersion,
              emittedAtMs: nowMs,
              activeCount,
            },
            joinRecipients,
            row.workspace_id
          );
          ctx.events.publish(
            'rtc.tytalk.media_state',
            {
              meetingId: row.id,
              meetingVersion: committedMeetingVersion,
              emittedAtMs: nowMs,
              state: joinerState,
            },
            joinRecipients,
            row.workspace_id
          );
          ctx.events.publish(
            'rtc.tytalk.roster',
            {
              meetingId: row.id,
              meetingVersion: committedMeetingVersion,
              emittedAtMs: nowMs,
              participants: initialParticipants,
            },
            joinRecipients,
            row.workspace_id
          );
        } catch (postJoinErr) {
          // Only a real leave clears the durable lease. Failed joins cannot
          // delete another device's lease or manufacture a peer_left marker.
          if (!joined) throw postJoinErr;
          console.warn('[plugin:official.rtc-tytalk] non-fatal post-commit join side-effect error (commit preserved)', {
            meetingId: row.id,
            inviteId: committedInvite?.id,
            error: postJoinErr instanceof Error ? postJoinErr.message : String(postJoinErr),
          });
        }
      }
      const session: TytalkJoinSession = {
        provider: 'tytalk',
        meetingId: row?.id ?? targetRoomId,
        baseUrl,
        roomId: targetRoomId,
        roomName: row?.room_name ?? minted.room?.room_name ?? targetRoomId,
        roomToken: minted.room_token,
        uid: minted.uid,
        role: isCreator ? 'moderator' : 'speaker',
        slotCount: minted.room?.slot_count ?? row?.slot_count ?? cfg.defaultSlotCount,
        iceServers: minted.ice_servers ?? [],
        channelId: row?.channel_id,
        callType: effectiveCallType,
        mode: row?.mode === 'call' ? 'call' : 'meeting',
        joinSource,
        initialMic,
        initialCamera,
        initialParticipants,
        shareToken: rowShareToken,
        publicJoinEnabled: row ? row.public_join_enabled !== false : true,
        ...(joinPolicy ? { meetingPolicy: joinPolicy } : {}),
      };
      return { session, meeting: row, committedInvite };
    };

    ctx.actions.register('start_meeting', async (payload, { principal }) =>
      startMeetingFn(payload, principal)
    );

    ctx.actions.register('start_call', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const callType: 'audio' | 'video' = payload.callType === 'audio' ? 'audio' : 'video';
      const calleeIds = Array.isArray(payload.calleeIds)
        ? payload.calleeIds.map(String).filter((id) => id && id !== principal.id)
        : [];
      const { available, busyUserIds } = await screenRtcInvites(ctx, principal, calleeIds, callType,
        payload.channelId ? String(payload.channelId) : null);
      if (busyUserIds.length && !available.length) return { busy: true, busyUserIds, invites: [] };
      const started = await startMeetingFn(
        {
          ...payload,
          callType,
          mode: 'call',
          roomName:
            String(payload.roomName ?? '').trim() ||
            `${principal.displayName} 发起的${callType === 'audio' ? '语音' : '视频'}通话`,
        },
        principal
      );

      const mtgRows = await ctx.db.query<TytalkMeetingRow>('SELECT * FROM meetings WHERE id = $1', [
        started.meeting.id,
      ]);
      const invites = mtgRows[0]
        ? await createAndDispatchInvites({
            meeting: mtgRows[0],
            inviter: principal,
            calleeIds: available,
            callType,
          })
        : [];

      return { ...started, invites, busyUserIds };
    });

    ctx.actions.register('get_share_info', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meetingId = String(payload.meetingId ?? '').trim();
      if (!meetingId) throw new Error('缺少 meetingId');
      const rows = await ctx.db.query<TytalkMeetingRow>(
        'SELECT * FROM meetings WHERE id = $1 AND workspace_id = $2 LIMIT 1',
        [meetingId, principal.workspaceId]
      );
      const row = rows[0];
      if (!row) throw new Error('未找到该会议');
      await assertCanAccessMeeting(row, principal, '无权查看该会议的分享信息');
      const shareToken = await ensureMeetingShareToken(row);
      return {
        meetingId: row.id,
        roomId: row.tytalk_room_id,
        roomName: row.room_name,
        hostName: row.host_name,
        status: row.status,
        shareToken,
        publicJoinEnabled: row.public_join_enabled !== false,
        canManageShare:
          row.host_id === principal.id ||
          principal.roles.includes('owner') ||
          principal.roles.includes('admin'),
      };
    });

    ctx.actions.register('update_share_settings', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meetingId = String(payload.meetingId ?? '').trim();
      if (!meetingId) throw new Error('缺少 meetingId');
      const rows = await ctx.db.query<TytalkMeetingRow>(
        'SELECT * FROM meetings WHERE id = $1 AND workspace_id = $2 LIMIT 1',
        [meetingId, principal.workspaceId]
      );
      const row = rows[0];
      if (!row) throw new Error('未找到该会议');
      await assertCanAccessMeeting(row, principal, '无权修改该会议的分享设置');
      const isManager =
        row.host_id === principal.id ||
        principal.roles.includes('owner') ||
        principal.roles.includes('admin');
      if (!isManager) {
        const err = new Error('仅会议主持人或管理员可以修改外部访客分享设置');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const nextEnabled =
        payload.publicJoinEnabled !== undefined
          ? Boolean(payload.publicJoinEnabled)
          : row.public_join_enabled !== false;
      const nextToken = payload.resetToken
        ? generateMeetingShareToken()
        : await ensureMeetingShareToken(row);
      await ctx.db.query(
        'UPDATE meetings SET public_join_enabled = $2, share_token = $3 WHERE id = $1',
        [row.id, nextEnabled, nextToken]
      );
      return {
        meetingId: row.id,
        roomId: row.tytalk_room_id,
        roomName: row.room_name,
        hostName: row.host_name,
        status: row.status,
        shareToken: nextToken,
        publicJoinEnabled: nextEnabled,
        canManageShare: true,
      };
    });

    ctx.actions.register('invite_to_call', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meetingId = String(payload.meetingId ?? '').trim();
      const calleeIds = Array.isArray(payload.calleeIds)
        ? payload.calleeIds.map(String).filter(Boolean)
        : [];
      if (!meetingId || calleeIds.length === 0) {
        throw new Error('请选择要邀请呼叫的成员');
      }
      const rows = await ctx.db.query<TytalkMeetingRow>('SELECT * FROM meetings WHERE id = $1', [
        meetingId,
      ]);
      const mtg = rows[0];
      if (!mtg || mtg.status !== 'active') {
        throw new Error('当前通话已结束或不存在，无法继续呼叫成员');
      }
      await assertCanAccessMeeting(mtg, principal, '仅当前通话成员可邀请其他成员加入');
      const callType: 'audio' | 'video' = mtg.call_type === 'audio' ? 'audio' : 'video';
      const { available, busyUserIds } = await screenRtcInvites(ctx, principal, calleeIds, callType, mtg.channel_id);
      const invites = await createAndDispatchInvites({
        meeting: mtg,
        inviter: principal,
        calleeIds: available,
        callType,
      });

      await ctx.security.audit({
        principal,
        action: 'rtc.tytalk.call.invite',
        resource: mtg.id,
        decision: 'allow',
        metadata: { calleeIds: invites.map((i) => i.calleeId) },
      });

      return { meetingId: mtg.id, invites, busyUserIds };
    });

    ctx.actions.register('respond_call', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const inviteId = String(payload.inviteId ?? '').trim();
      const meetingId = String(payload.meetingId ?? '').trim();
      const decision = payload.decision === 'accept' ? 'accept' : 'decline';

      const invRows = inviteId
        ? await ctx.db.query<CallInviteRow>('SELECT * FROM call_invites WHERE id = $1', [inviteId])
        : meetingId
          ? await ctx.db.query<CallInviteRow>(
              `SELECT * FROM call_invites
               WHERE meeting_id = $1 AND callee_id = $2
               ORDER BY created_at DESC LIMIT 1`,
              [meetingId, principal.id]
            )
          : [];
      const invite = invRows[0];
      if (!invite) throw new Error('未找到对应的通话呼叫记录');
      if (invite.callee_id !== principal.id || invite.workspace_id !== principal.workspaceId) {
        const err = new Error('无权响应他人的通话呼叫');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const busy = payload.decision === 'busy' || (decision === 'accept' &&
        (await busyRtcUsers(ctx, principal.workspaceId, [principal.id], invite.meeting_id)).has(principal.id));
      if (decision === 'decline' || busy) {
        // Atomically lock active meeting + transition ringing -> declined so a decline racing
        // against hangup/end_meeting can NEVER fire rtc.call.declined on an already-ended meeting.
        const updatedRows = await ctx.db.query<CallInviteRow>(
          `WITH locked_meeting AS (
             SELECT id FROM meetings WHERE id = $2 AND status = 'active' FOR UPDATE
           )
           UPDATE call_invites
           SET status = $3, responded_at = NOW()
           WHERE id = $1
             AND meeting_id IN (SELECT id FROM locked_meeting)
             AND status = 'ringing'
           RETURNING *`,
          [invite.id, invite.meeting_id, busy ? 'busy' : 'declined']
        );
        if (!updatedRows[0]) {
          const latestRows = await ctx.db.query<CallInviteRow>(
            'SELECT * FROM call_invites WHERE id = $1 LIMIT 1',
            [invite.id]
          );
          const latest = serializeInvite(latestRows[0] ?? invite);
          return {
            accepted: false,
            status: latest.status,
            invite: latest,
            autoEnded: false,
          };
        }
        clearRingTimer(invite.id);
        const updated = serializeInvite(updatedRows[0]);
        ctx.events.publish(
          'rtc.call.declined',
          updated,
          [updated.inviterId, updated.calleeId],
          invite.workspace_id
        );
        const mtgRows = await ctx.db.query<TytalkMeetingRow>(
          'SELECT * FROM meetings WHERE id = $1',
          [invite.meeting_id]
        );
        const autoEndedMeeting = mtgRows[0]
          ? await maybeAutoEndCall(mtgRows[0], principal, busy ? 'call_busy' : 'call_declined')
          : null;
        return {
          accepted: false,
          status: updated.status,
          invite: updated,
          autoEnded: autoEndedMeeting?.status === 'ended',
        };
      }

      if (invite.status !== 'ringing') {
        throw new Error(
          invite.status === 'accepted' ? '该通话已在其他设备接听' : '该呼叫已取消、拒绝或超时'
        );
      }

      const mtgRows = await ctx.db.query<TytalkMeetingRow>('SELECT * FROM meetings WHERE id = $1', [
        invite.meeting_id,
      ]);
      const mtg = mtgRows[0];
      if (!mtg || mtg.status !== 'active') {
        await ctx.db.query(
          `UPDATE call_invites SET status = 'missed', responded_at = NOW() WHERE id = $1 AND status = 'ringing'`,
          [invite.id]
        );
        throw new Error('该通话已结束');
      }

      // Atomic accept state machine:
      // 1) Invite stays 'ringing' while minting the external TyTalk token (zero pre-registration).
      // 2) After /token returns, joinMeetingCore executes a single 3-CTE SQL transaction (lock active meeting +
      //    bump state_version + commit invite + upsert meeting_participants.last_seen_at), runs post-commit checks
      //    strictly inside its rollback-protected try/catch, and publishes versioned rtc.call.answered on success.
      const { session, committedInvite } = await joinMeetingCore(
        { meetingId: mtg.id, roomId: mtg.tytalk_room_id },
        principal,
        {
          joinSource: 'callee_accept',
          callTypeOverride: invite.call_type === 'audio' ? 'audio' : 'video',
          commitInviteId: invite.id,
        }
      );
      const updated = serializeInvite(committedInvite!);
      return {
        accepted: true,
        status: 'accepted' as const,
        invite: updated,
        session,
        callType: updated.callType,
      };
    });

    ctx.actions.register('cancel_call_invite', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const inviteId = String(payload.inviteId ?? '').trim();
      if (!inviteId) throw new Error('缺少 inviteId');
      clearRingTimer(inviteId);
      const rows = await ctx.db.query<CallInviteRow>(
        `UPDATE call_invites SET status = 'cancelled', responded_at = NOW()
         WHERE id = $1 AND status = 'ringing' RETURNING *`,
        [inviteId]
      );
      if (rows[0]) {
        const serialized = serializeInvite(rows[0]);
        ctx.events.publish('rtc.call.cancelled', serialized, [
          rows[0].callee_id,
          rows[0].inviter_id,
        ]);
        return { ok: true, invite: serialized };
      }
      return { ok: true };
    });

    ctx.actions.register('list_call_invites', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meetingId = String(payload.meetingId ?? '').trim();
      if (!meetingId) return { invites: [] };
      const mtgRows = await ctx.db.query<TytalkMeetingRow>(
        'SELECT * FROM meetings WHERE id = $1 AND workspace_id = $2 LIMIT 1',
        [meetingId, principal.workspaceId]
      );
      const mtg = mtgRows[0];
      if (!mtg) return { invites: [] };
      await assertCanAccessMeeting(mtg, principal, '无权查看他人通话的呼叫记录');
      const rows = await ctx.db.query<CallInviteRow>(
        `SELECT * FROM call_invites WHERE meeting_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [meetingId]
      );
      return { invites: rows.map(serializeInvite) };
    });

    ctx.actions.register('list_pending_incoming_calls', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const rows = await ctx.db.query<CallInviteRow>(
        `SELECT ci.*
         FROM call_invites ci
         JOIN meetings m ON m.id = ci.meeting_id
         WHERE ci.callee_id = $1 AND ci.workspace_id = $2
           AND ci.status = 'ringing'
           AND m.status = 'active'
           AND ci.created_at > NOW() - INTERVAL '60 seconds'
         ORDER BY ci.created_at DESC LIMIT 5`,
        [principal.id, principal.workspaceId]
      );
      return { invites: rows.map(serializeInvite) };
    });

    ctx.actions.register('join_meeting', async (payload, { principal }) => {
      const { session } = await joinMeetingCore(payload, principal, {
        joinSource: 'manual_join',
      });
      return { session };
    });

    ctx.actions.register('update_media_state', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meetingId = String(payload.meetingId ?? '').trim();
      const uid = String(payload.uid ?? '').trim();
      if (!meetingId || !uid) return { ok: false };
      const speaking = Boolean(payload.speaking);
      const micMuted = payload.micMuted === undefined ? !speaking : Boolean(payload.micMuted);
      const existingPrev = participantMediaStates.get(meetingId)?.get(uid);
      const state = upsertParticipantMediaState(meetingId, {
        uid,
        userId: principal.id,
        displayName: principal.displayName,
        role: existingPrev?.role ?? 'speaker',
        speaking,
        micMuted: !speaking || micMuted,
        network: existingPrev?.network,
        joinedAt: existingPrev?.joinedAt ?? Date.now(),
        updatedAt: Date.now(),
      });
      const mediaStates = await listMeetingMediaStates(meetingId);
      ctx.events.publish('rtc.tytalk.media_state', { meetingId, state });
      ctx.events.publish('rtc.tytalk.roster', { meetingId, participants: mediaStates });
      return { ok: true, state, mediaStates };
    });

    ctx.actions.register('update_network_quality', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meetingId = String(payload.meetingId ?? '').trim();
      const uid = String(payload.uid ?? '').trim();
      if (!meetingId || !uid) return { ok: false };
      const rawLevel = String(payload.level ?? 'good');
      const level: ParticipantNetworkQuality['level'] =
        rawLevel === 'excellent' || rawLevel === 'good' || rawLevel === 'fair' || rawLevel === 'poor'
          ? rawLevel
          : 'good';
      const rttMs =
        typeof payload.rttMs === 'number' && Number.isFinite(payload.rttMs)
          ? Math.max(0, Math.round(payload.rttMs))
          : null;
      const lossPct =
        typeof payload.lossPct === 'number' && Number.isFinite(payload.lossPct)
          ? Math.max(0, Math.min(100, Math.round(payload.lossPct * 10) / 10))
          : 0;
      const upKbps =
        typeof payload.upKbps === 'number' && Number.isFinite(payload.upKbps)
          ? Math.max(0, Math.round(payload.upKbps))
          : undefined;
      const downKbps =
        typeof payload.downKbps === 'number' && Number.isFinite(payload.downKbps)
          ? Math.max(0, Math.round(payload.downKbps))
          : undefined;

      const network: ParticipantNetworkQuality = {
        level,
        rttMs,
        lossPct,
        upKbps,
        downKbps,
        updatedAt: Date.now(),
      };
      const existingPrev = participantMediaStates.get(meetingId)?.get(uid);
      const state = upsertParticipantMediaState(meetingId, {
        uid,
        userId: principal.id,
        displayName: principal.displayName,
        role: existingPrev?.role ?? 'speaker',
        speaking: existingPrev?.speaking ?? false,
        micMuted: existingPrev?.micMuted ?? true,
        network,
        joinedAt: existingPrev?.joinedAt ?? Date.now(),
        updatedAt: Date.now(),
      });
      // Ephemeral broadcast (excluded from DB event journal) so peers immediately see each other's signal bars
      ctx.events.publish('rtc.tytalk.network', {
        meetingId,
        uid,
        userId: principal.id,
        displayName: principal.displayName,
        network,
      });
      return { ok: true, state };
    });

    ctx.actions.register('meeting_heartbeat', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meetingId = String(payload.meetingId ?? '').trim();
      if (!meetingId) return { activeCount: 0, ended: false, mediaStates: [] };
      const rows = await ctx.db.query<TytalkMeetingRow>(
        'SELECT * FROM meetings WHERE id = $1',
        [meetingId]
      );
      const existing = rows[0];
      if (!existing || existing.status === 'ended') {
        await clearParticipants(meetingId);
        if (existing) {
          if (existing.close_synced === false) {
            void syncEndedMeetingCleanup(existing, principal, { maxCloseAttempts: 1 }).catch(() => {});
          }
          if (existing.end_effects_synced === false) {
            void syncEndedMeetingEffects(existing, principal, { includeAudit: false }).catch(() => {});
          }
        }
        return {
          activeCount: 0,
          ended: true,
          endReason: existing?.end_reason ?? endedReasons.get(meetingId) ?? 'ended',
          mediaStates: [],
        };
      }
      // Register active presence (locking meetings(status='active') + bumping state_version + renewing last_seen_at) FIRST,
      // THEN confirm callee heartbeat to clear post-accept grace (P1-2).
      const presence = await markParticipantActiveWithVersion(meetingId, principal.id, { renewal: true, reconnecting: payload.reconnecting });
      if (!presence?.count) {
        const latestRows = await ctx.db.query<TytalkMeetingRow>('SELECT * FROM meetings WHERE id = $1', [meetingId]);
        const latest = latestRows[0];
        return {
          activeCount: 0,
          ended: true,
          endReason: latest?.end_reason ?? endedReasons.get(meetingId) ?? 'ended',
          mediaStates: [],
        };
      }
      const { count, beat, leases } = presence;
      if (principal.id !== existing.host_id) {
        await markCalleeHeartbeatConfirmed(meetingId, principal.id);
      }
      // Keep participant's roster/media state fresh alongside heartbeat (and auto-seed older clients!)
      const existingMap = participantMediaStates.get(meetingId);
      let foundSelfInRoster = false;
      if (existingMap) {
        for (const st of existingMap.values()) {
          if (st.userId === principal.id) {
            touchMedia(st, beat);
            foundSelfInRoster = true;
          }
        }
      }
      if (!foundSelfInRoster) {
        const fallbackUid =
          typeof payload.uid === 'string' && payload.uid.trim()
            ? payload.uid.trim()
            : buildTytalkUid(principal.username, principal.id);
        const nowMs = Date.now();
        upsertParticipantMediaState(meetingId, {
          uid: fallbackUid,
          beatVersion: beat.version,
          reconnecting: beat.interrupted,
          userId: principal.id,
          displayName: principal.displayName,
          role: existing.host_id === principal.id ? 'moderator' : 'speaker',
          speaking: false,
          micMuted: true,
          joinedAt: nowMs,
          updatedAt: nowMs,
        });
        ctx.events.publish('rtc.tytalk.roster', {
          meetingId,
          participants: await listMeetingMediaStates(meetingId, leases),
        });
      }
      if (count === 1) {
        const ended = await reconcileLonePeer(existing, principal, beat.version);
        if (ended) return ended;
      }
      const policyResult = await evaluateMeetingDurationPolicy(existing, count);
      if (policyResult.expired) {
        await finalizeMeeting(existing, { actor: principal, reason: 'free_tier_duration_limit' });
        return {
          activeCount: 0,
          ended: true,
          endReason: 'free_tier_duration_limit',
          mediaStates: [],
          meetingPolicy: policyResult.policy,
        };
      }
      return {
        activeCount: count,
        ended: false,
        mediaStates: await listMeetingMediaStates(meetingId, leases),
        meetingPolicy: policyResult.policy,
      };
    });

    ctx.actions.register('leave_meeting', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meetingId = payload.meetingId ? String(payload.meetingId).trim() : '';
      const roomId = payload.roomId ? String(payload.roomId).trim() : '';

      const rows = meetingId
        ? await ctx.db.query<TytalkMeetingRow>('SELECT * FROM meetings WHERE id = $1', [meetingId])
        : roomId
          ? await ctx.db.query<TytalkMeetingRow>(
              'SELECT * FROM meetings WHERE tytalk_room_id = $1 ORDER BY created_at DESC LIMIT 1',
              [roomId]
            )
          : [];
      const existing = rows[0];
      if (!existing || existing.status === 'ended') {
        return { left: true, remainingCount: 0, autoEnded: false };
      }

      const { remaining, removed } = await removeParticipant(existing.id, principal.id);
      if (!removed) return { left: true, remainingCount: remaining, autoEnded: false };

      // Auto-end meeting as soon as the last participant leaves, OR immediately when the peer leaves ANY 1-on-1 DM / direct call!
      if (remaining === 0) {
        const ended = await finalizeMeeting(existing, { actor: principal, reason: 'all_left' });
        if (ended.status !== 'ended') return { left: true, remainingCount: ended.activeCount, autoEnded: false };
        return {
          left: true,
          remainingCount: 0,
          autoEnded: true,
          endReason: 'all_left' as const,
          meeting: ended,
        };
      }
      const endedCall = await maybeAutoEndCall(existing, principal, 'peer_left');
      if (endedCall?.status === 'ended') {
        return {
          left: true,
          remainingCount: 0,
          autoEnded: true,
          endReason: 'peer_left' as const,
          meeting: endedCall,
        };
      }

      ctx.events.publish('rtc.tytalk.participants', {
        meetingId: existing.id,
        activeCount: remaining,
      });
      ctx.events.publish('rtc.tytalk.roster', {
        meetingId: existing.id,
        participants: await listMeetingMediaStates(existing.id),
      });
      return { left: true, remainingCount: remaining, autoEnded: false };
    });

    ctx.actions.register('end_meeting', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const roomId = String(payload.roomId ?? '').trim();
      const meetingId = payload.meetingId ? String(payload.meetingId) : '';

      const rows = meetingId
        ? await ctx.db.query<TytalkMeetingRow>('SELECT * FROM meetings WHERE id = $1', [meetingId])
        : await ctx.db.query<TytalkMeetingRow>(
            'SELECT * FROM meetings WHERE tytalk_room_id = $1 ORDER BY created_at DESC LIMIT 1',
            [roomId]
          );
      const existing = rows[0];
      if (!existing) throw new Error('未找到目标会议');

      // Enforce strict creator-only end rule
      if (existing.host_id !== principal.id) {
        await ctx.security.audit({
          principal,
          action: 'rtc.tytalk.meeting.end',
          resource: existing.id,
          decision: 'deny',
          reason: `Only meeting creator (${existing.host_id}) can manually end this meeting`,
        });
        const err = new Error(
          `仅会议创建者（${existing.host_name}）可以手动结束会议，其他人请点击「离开会议」；所有人离开后会议将自动结束。`
        );
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const updated = await finalizeMeeting(existing, { actor: principal, reason: 'creator_ended' });
      return { meeting: updated };
    });

    ctx.actions.register('list_meetings', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const accessibleChannelIds = Array.from(await getAccessibleChannelIds(principal));
      const rows = await ctx.db.query<TytalkMeetingRow>(
        `SELECT * FROM meetings m
         WHERE m.workspace_id = $1
           AND (
             m.host_id = $2
             OR EXISTS (
               SELECT 1 FROM meeting_participants mp
               WHERE mp.meeting_id = m.id AND mp.user_id = $2
             )
             OR EXISTS (
               SELECT 1 FROM call_invites ci
               WHERE ci.meeting_id = m.id AND (ci.callee_id = $2 OR ci.inviter_id = $2)
             )
             OR (m.channel_id IS NOT NULL AND m.channel_id = ANY($3::text[]))
           )
         ORDER BY CASE WHEN m.status = 'active' THEN 0 ELSE 1 END, m.created_at DESC
         LIMIT 30`,
        [principal.workspaceId, principal.id, accessibleChannelIds]
      );
      const meetings = await Promise.all(rows.map((r) => serializeMeeting(r, principal.id)));
      return { meetings };
    });

    // -----------------------------------------------------------------------
    // In-Meeting File Sharing (Mode A: File Drawer) & Stage Presentation (Mode B)
    // -----------------------------------------------------------------------
    const loadWorkspaceMeeting = async (
      meetingId: string,
      principal: Parameters<typeof ctx.security.assertPermission>[0]
    ) => {
      const cleanId = meetingId.trim();
      if (!cleanId) throw new Error('缺少 meetingId');
      const rows = await ctx.db.query<TytalkMeetingRow>(
        'SELECT * FROM meetings WHERE id = $1 AND workspace_id = $2',
        [cleanId, principal.workspaceId]
      );
      const meeting = rows[0];
      if (!meeting) throw new Error('未找到目标会议');
      await assertCanAccessMeeting(meeting, principal, '无权访问该会议的共享文件与演示舞台');
      return meeting;
    };

    const isMeetingFileManager = (
      principal: Parameters<typeof ctx.security.assertPermission>[0],
      meeting: TytalkMeetingRow,
      ownerId: string
    ) =>
      ownerId === principal.id ||
      meeting.host_id === principal.id ||
      principal.roles.includes('admin') ||
      principal.permissions.includes('*');

    ctx.actions.register('list_meeting_files', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meeting = await loadWorkspaceMeeting(
        String(payload.meetingId ?? ''),
        principal
      );
      const rows = await ctx.db.query<MeetingSharedFileRow>(
        `SELECT * FROM meeting_shared_files
         WHERE meeting_id = $1 AND workspace_id = $2
         ORDER BY created_at DESC LIMIT 100`,
        [meeting.id, principal.workspaceId]
      );
      const activeStage =
        meeting.status === 'active' ? (activeStageByMeeting.get(meeting.id) ?? null) : null;
      return {
        files: rows.map(serializeSharedFile),
        activeStage,
      };
    });

    ctx.actions.register('share_meeting_file', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meeting = await loadWorkspaceMeeting(
        String(payload.meetingId ?? ''),
        principal
      );
      if (meeting.status !== 'active') {
        throw new Error('当前会议已结束，无法继续共享文件');
      }

      const sourceKind: MeetingFileSourceKind = payload.sourceKind === 'doc' ? 'doc' : 'upload';
      const title = String(payload.title ?? '').trim().slice(0, 180);
      if (!title) throw new Error('文件名或文档标题不能为空');

      const storageFileId = payload.storageFileId ? String(payload.storageFileId).trim() : null;
      const docId = payload.docId ? String(payload.docId).trim() : null;
      const docType = payload.docType ? String(payload.docType).trim() : null;
      const mimeType = payload.mimeType ? String(payload.mimeType).trim().slice(0, 140) : null;
      const sizeBytes = Math.max(0, Math.round(Number(payload.sizeBytes ?? 0) || 0));
      const syncToChat = Boolean(payload.syncToChat);
      const presentImmediately = Boolean(payload.presentImmediately);

      if (sourceKind === 'upload' && !storageFileId) {
        throw new Error('本地上传文件缺少 storageFileId');
      }
      if (sourceKind === 'doc' && !docId) {
        throw new Error('知识库文档共享缺少 docId');
      }

      const fileKind = inferMeetingFileKind({ sourceKind, docType, mimeType, title });
      const fileId = `mfile_${randomUUID().slice(0, 10)}`;

      let syncedToChat = false;
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      if (syncToChat && meeting.channel_id && messaging) {
        const canSend = ctx.security.checkPermission(principal, 'im.message.send');
        if (canSend.allowed) {
          const shareCard: InteractiveCard = {
            schemaVersion: 'a2ui/v1',
            cardId: `card_${fileId}`,
            sourcePluginId: 'official.rtc-tytalk',
            header: {
              title: `会议共享文件 · ${title}`,
              subtitle: `来自会议「${meeting.room_name}」`,
              badge: meetingFileKindLabel(fileKind),
              tone: 'info',
            },
            blocks: [
              {
                type: 'fields',
                items: [
                  { label: '文件名称', value: title },
                  { label: '类型 / 大小', value: `${meetingFileKindLabel(fileKind)} · ${formatMeetingFileSize(sizeBytes)}` },
                  { label: '共享人', value: principal.displayName },
                  { label: '来源', value: sourceKind === 'doc' ? 'NebulaLoom 知识库文档' : '会中上传文件' },
                ],
              },
              {
                type: 'status',
                label: presentImmediately
                  ? '已在会议主舞台投屏演示，参会人可实时跟看'
                  : '已同步沉淀到本群，进入会议「文件」抽屉可随时预览或投屏演示',
                tone: 'success',
              },
            ],
          };
          await messaging
            .sendInteractiveCard({
              channelId: meeting.channel_id,
              senderId: principal.id,
              card: shareCard,
            })
            .then(() => {
              syncedToChat = true;
            })
            .catch(() => {});
        }
      }

      const rows = await ctx.db.query<MeetingSharedFileRow>(
        `INSERT INTO meeting_shared_files
         (id, workspace_id, meeting_id, source_kind, file_kind, title, storage_file_id, doc_id, mime_type, size_bytes, shared_by_id, shared_by_name, synced_to_chat)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         RETURNING *`,
        [
          fileId,
          principal.workspaceId,
          meeting.id,
          sourceKind,
          fileKind,
          title,
          storageFileId,
          docId,
          mimeType,
          sizeBytes,
          principal.id,
          principal.displayName,
          syncedToChat,
        ]
      );
      const file = serializeSharedFile(rows[0]!);

      ctx.events.publish('rtc.meeting.file_shared', {
        meetingId: meeting.id,
        file,
      });

      let activeStage: MeetingStagePresentation | null = activeStageByMeeting.get(meeting.id) ?? null;
      if (presentImmediately) {
        const now = Date.now();
        activeStage = {
          meetingId: meeting.id,
          fileId: file.id,
          sourceKind: file.sourceKind,
          fileKind: file.fileKind,
          title: file.title,
          storageFileId: file.storageFileId,
          docId: file.docId,
          mimeType: file.mimeType,
          presenterId: principal.id,
          presenterName: principal.displayName,
          page: 1,
          scrollPct: 0,
          sheetIndex: 0,
          zoom: 1,
          startedAt: now,
          updatedAt: now,
        };
        activeStageByMeeting.set(meeting.id, activeStage);
        ctx.events.publish('rtc.meeting.stage_doc_changed', {
          meetingId: meeting.id,
          stage: activeStage,
        });
      }

      await ctx.security.audit({
        principal,
        action: 'rtc.tytalk.file.share',
        resource: file.id,
        decision: 'allow',
        metadata: {
          meetingId: meeting.id,
          sourceKind,
          fileKind,
          title,
          syncedToChat,
          presentImmediately,
        },
      });

      if (docId) {
        const meetingUri = buildResourceUri({
          workspaceId: principal.workspaceId,
          pluginId: 'official.rtc-tytalk',
          entityType: 'meeting',
          entityId: meeting.id,
        });
        const docUri = buildResourceUri({
          workspaceId: principal.workspaceId,
          pluginId: 'official.docs',
          entityType: 'document',
          entityId: docId,
        });
        await ctx.links
          .link({
            fromUri: meetingUri,
            toUri: docUri,
            relation: 'references',
            label: title,
            principal,
          })
          .catch(() => {});
      }

      return { file, activeStage };
    });

    ctx.actions.register('remove_meeting_file', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meeting = await loadWorkspaceMeeting(
        String(payload.meetingId ?? ''),
        principal
      );
      const fileId = String(payload.fileId ?? '').trim();
      if (!fileId) throw new Error('缺少 fileId');

      const existingRows = await ctx.db.query<MeetingSharedFileRow>(
        `SELECT * FROM meeting_shared_files
         WHERE id = $1 AND meeting_id = $2 AND workspace_id = $3`,
        [fileId, meeting.id, principal.workspaceId]
      );
      const fileRow = existingRows[0];
      if (!fileRow) throw new Error('未找到指定的会议文件');

      if (!isMeetingFileManager(principal, meeting, fileRow.shared_by_id)) {
        const err = new Error('仅文件上传者、会议主持人或管理员可以移除此文件');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      await ctx.db.query(
        'DELETE FROM meeting_shared_files WHERE id = $1 AND meeting_id = $2',
        [fileId, meeting.id]
      );

      ctx.events.publish('rtc.meeting.file_removed', {
        meetingId: meeting.id,
        fileId,
      });

      let stageCleared = false;
      const currentStage = activeStageByMeeting.get(meeting.id);
      if (currentStage && currentStage.fileId === fileId) {
        activeStageByMeeting.delete(meeting.id);
        stageCleared = true;
        ctx.events.publish('rtc.meeting.stage_doc_changed', {
          meetingId: meeting.id,
          stage: null,
        });
      }

      await ctx.security.audit({
        principal,
        action: 'rtc.tytalk.file.remove',
        resource: fileId,
        decision: 'allow',
        metadata: { meetingId: meeting.id, title: fileRow.title, stageCleared },
      });

      return { removed: true, fileId, stageCleared };
    });

    ctx.actions.register('start_stage_presentation', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meeting = await loadWorkspaceMeeting(
        String(payload.meetingId ?? ''),
        principal
      );
      if (meeting.status !== 'active') {
        throw new Error('当前会议已结束，无法投屏演示文件');
      }
      const fileId = String(payload.fileId ?? '').trim();
      if (!fileId) throw new Error('缺少 fileId');

      const rows = await ctx.db.query<MeetingSharedFileRow>(
        `SELECT * FROM meeting_shared_files
         WHERE id = $1 AND meeting_id = $2 AND workspace_id = $3`,
        [fileId, meeting.id, principal.workspaceId]
      );
      const fileRow = rows[0];
      if (!fileRow) throw new Error('未找到可演示的会议文件');
      const file = serializeSharedFile(fileRow);

      const page = Math.max(1, Math.round(Number(payload.page ?? 1) || 1));
      const sheetIndex = Math.max(0, Math.round(Number(payload.sheetIndex ?? 0) || 0));
      const rawZoom = Number(payload.zoom ?? 1);
      const zoom = Number.isFinite(rawZoom) ? Math.min(2.5, Math.max(0.5, rawZoom)) : 1;
      const now = Date.now();

      const stage: MeetingStagePresentation = {
        meetingId: meeting.id,
        fileId: file.id,
        sourceKind: file.sourceKind,
        fileKind: file.fileKind,
        title: file.title,
        storageFileId: file.storageFileId,
        docId: file.docId,
        mimeType: file.mimeType,
        presenterId: principal.id,
        presenterName: principal.displayName,
        page,
        scrollPct: 0,
        sheetIndex,
        zoom,
        startedAt: now,
        updatedAt: now,
      };

      activeStageByMeeting.set(meeting.id, stage);
      ctx.events.publish('rtc.meeting.stage_doc_changed', {
        meetingId: meeting.id,
        stage,
      });

      await ctx.security.audit({
        principal,
        action: 'rtc.tytalk.stage.start',
        resource: file.id,
        decision: 'allow',
        metadata: { meetingId: meeting.id, title: file.title, fileKind: file.fileKind },
      });

      return { stage };
    });

    ctx.actions.register('sync_stage_presentation', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meeting = await loadWorkspaceMeeting(
        String(payload.meetingId ?? ''),
        principal
      );
      const stage = activeStageByMeeting.get(meeting.id);
      if (!stage) {
        return { ok: false, stage: null };
      }
      if (payload.fileId && String(payload.fileId).trim() !== stage.fileId) {
        return { ok: false, stage };
      }
      if (!isMeetingFileManager(principal, meeting, stage.presenterId)) {
        const err = new Error('仅当前主讲人或会议主持人可以同步演示进度');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      if (payload.page !== undefined) {
        const nextPage = Math.round(Number(payload.page));
        if (Number.isFinite(nextPage) && nextPage >= 1) stage.page = nextPage;
      }
      if (payload.scrollPct !== undefined) {
        const nextScroll = Number(payload.scrollPct);
        if (Number.isFinite(nextScroll)) {
          stage.scrollPct = Math.min(1, Math.max(0, Number(nextScroll.toFixed(4))));
        }
      }
      if (payload.sheetIndex !== undefined) {
        const nextSheet = Math.round(Number(payload.sheetIndex));
        if (Number.isFinite(nextSheet) && nextSheet >= 0) stage.sheetIndex = nextSheet;
      }
      if (payload.zoom !== undefined) {
        const nextZoom = Number(payload.zoom);
        if (Number.isFinite(nextZoom)) {
          stage.zoom = Math.min(2.5, Math.max(0.5, Number(nextZoom.toFixed(2))));
        }
      }
      stage.updatedAt = Date.now();

      ctx.events.publish('rtc.meeting.stage_doc_sync', {
        meetingId: meeting.id,
        fileId: stage.fileId,
        presenterId: stage.presenterId,
        page: stage.page,
        scrollPct: stage.scrollPct,
        sheetIndex: stage.sheetIndex,
        zoom: stage.zoom,
        updatedAt: stage.updatedAt,
      });

      return { ok: true, stage };
    });

    ctx.actions.register('stop_stage_presentation', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'rtc.meeting.start');
      const meeting = await loadWorkspaceMeeting(
        String(payload.meetingId ?? ''),
        principal
      );
      const current = activeStageByMeeting.get(meeting.id);
      if (!current) {
        return { stopped: true, stage: null };
      }
      if (!isMeetingFileManager(principal, meeting, current.presenterId)) {
        const err = new Error('仅当前主讲人、会议主持人或管理员可以停止文档投屏');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      activeStageByMeeting.delete(meeting.id);
      ctx.events.publish('rtc.meeting.stage_doc_changed', {
        meetingId: meeting.id,
        stage: null,
      });

      await ctx.security.audit({
        principal,
        action: 'rtc.tytalk.stage.stop',
        resource: current.fileId,
        decision: 'allow',
        metadata: { meetingId: meeting.id, title: current.title },
      });

      return { stopped: true, stage: null };
    });

    const httpError = (statusCode: number, message: string): Error & { statusCode: number } => {
      const err = new Error(message) as Error & { statusCode: number };
      err.statusCode = statusCode;
      return err;
    };

    const loadPublicMeetingByToken = async (rawToken: string): Promise<TytalkMeetingRow | null> => {
      const token = String(rawToken ?? '').trim();
      if (!/^[a-zA-Z0-9_-]{6,64}$/.test(token)) return null;
      const rows = await ctx.db.query<TytalkMeetingRow>(
        'SELECT * FROM meetings WHERE share_token = $1 LIMIT 1',
        [token]
      );
      return rows[0] ?? null;
    };

    const sanitizeGuestDisplayName = (raw: unknown): string => {
      const cleaned = String(raw ?? '')
        .replace(/[\r\n\t]+/g, ' ')
        .trim()
        .slice(0, 32);
      return cleaned || '访客';
    };

    const normalizeGuestId = (raw: unknown): string => {
      const s = String(raw ?? '').trim();
      if (/^gst_[a-zA-Z0-9_-]{6,32}$/.test(s)) return s;
      return `gst_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    };

    // Register standard cap:rtc/v1 capability (supports multi-provider coexistence with WebRTC P2P / custom RTC engines)
    const rtcCapability: RtcCapabilityV1 & RtcBusyProvider & {
      provider: string;
      startMeeting: (input: {
        channelId?: string;
        hostId: string;
        hostName: string;
        workspaceId?: string;
      }) => Promise<unknown>;
      getPublicMeetingInfo: (shareToken: string) => Promise<Record<string, unknown> | null>;
      joinPublicMeeting: (
        shareToken: string,
        input: {
          displayName?: string;
          guestId?: string;
          initialMic?: 'on' | 'off';
          initialCamera?: 'on' | 'off';
        }
      ) => Promise<{ guestId: string; displayName: string; session: TytalkJoinSession }>;
      heartbeatPublicMeeting: (
        shareToken: string,
        input: { guestId: string; uid?: string; displayName?: string; reconnecting?: boolean }
      ) => Promise<Record<string, unknown>>;
      updatePublicMediaState: (
        shareToken: string,
        input: {
          guestId: string;
          uid: string;
          displayName?: string;
          speaking?: boolean;
          micMuted?: boolean;
          network?: {
            level?: string;
            rttMs?: number | null;
            lossPct?: number;
            upKbps?: number;
            downKbps?: number;
          };
        }
      ) => Promise<Record<string, unknown>>;
      leavePublicMeeting: (
        shareToken: string,
        input: { guestId: string }
      ) => Promise<Record<string, unknown>>;
    } = {
      provider: 'tytalk',
      providerId: 'official.rtc-tytalk',
      async _busyUserIds(workspaceId, candidates, exceptMeeting) {
        const rows = await ctx.db.query<{ user_id: string }>(
          `SELECT DISTINCT mp.user_id FROM meeting_participants mp
           JOIN meetings m ON m.id = mp.meeting_id
           WHERE m.workspace_id = $1 AND m.status = 'active' AND mp.user_id = ANY($2::text[])
             AND mp.last_seen_at > NOW() - ($3::int * INTERVAL '1 millisecond')
             AND ($4::text IS NULL OR m.id <> $4)`,
          [workspaceId, candidates, PARTICIPANT_HEARTBEAT_TTL_MS, exceptMeeting ?? null]
        );
        return rows.map(r => r.user_id);
      },
      providerName: 'TyTalk Cloud RTC',
      supportsP2P: false,
      supportsScreenShare: true,
      getPublicMeetingInfo: async (shareToken) => {
        const row = await loadPublicMeetingByToken(shareToken);
        if (!row) return null;
        const activeCount = row.status === 'active' ? await getActiveCount(row.id) : 0;
        return {
          meetingId: row.id,
          roomId: row.tytalk_room_id,
          roomName: row.room_name,
          hostName: row.host_name,
          status: row.status,
          callType: row.call_type === 'audio' ? 'audio' : 'video',
          mode: row.mode === 'call' ? 'call' : 'meeting',
          activeCount,
          publicJoinEnabled: row.public_join_enabled !== false,
          shareToken: row.share_token || shareToken,
          endReason: row.status === 'ended' ? row.end_reason ?? endedReasons.get(row.id) ?? 'ended' : undefined,
          createdAt: typeof row.created_at === 'string' ? row.created_at : row.created_at.toISOString(),
        };
      },
      joinPublicMeeting: async (shareToken, input) => {
        const row = await loadPublicMeetingByToken(shareToken);
        if (!row) throw httpError(404, '会议分享链接无效或已重置');
        if (row.public_join_enabled === false) {
          throw httpError(403, '主持人已关闭外部浏览器链接入会');
        }
        if (row.status === 'ended') {
          throw httpError(410, '该会议已结束');
        }
        const cfg = await getConfigValues(row.workspace_id, undefined, { skipAutoProvision: true });
        const displayName = sanitizeGuestDisplayName(input.displayName);
        const guestId = normalizeGuestId(input.guestId);
        const uid = buildTytalkUid('guest', guestId);
        const baseUrl = row.base_url || cfg.baseUrl;
        const minted = await tytalkApiFetch<TytalkTokenResponse>(
          baseUrl,
          `/api/v1/sdk/rooms/${encodeURIComponent(row.tytalk_room_id)}/token`,
          cfg.appId,
          cfg.appSecret,
          {
            uid,
            ...(displayName ? { display_name: displayName } : {}),
            role: 'speaker',
            ttl_sec: 14400,
          }
        );

        const initialMic: 'on' | 'off' = input.initialMic === 'on' ? 'on' : 'off';
        const initialCamera: 'on' | 'off' = input.initialCamera === 'on' ? 'on' : 'off';
        const activeCount = await markParticipantActive(row.id, guestId);
        if (!activeCount) throw httpError(410, '该会议已结束');
        const nowMs = Date.now();
        const joinerState = upsertParticipantMediaState(row.id, {
          uid: minted.uid,
          userId: guestId,
          displayName,
          role: 'speaker',
          speaking: initialMic === 'on',
          micMuted: initialMic !== 'on',
          joinedAt: nowMs,
          updatedAt: nowMs,
        });
        const initialParticipants = await listMeetingMediaStates(row.id);
        ctx.events.publish('rtc.tytalk.participants', {
          meetingId: row.id,
          activeCount,
        });
        ctx.events.publish('rtc.tytalk.media_state', {
          meetingId: row.id,
          state: joinerState,
        });
        ctx.events.publish('rtc.tytalk.roster', {
          meetingId: row.id,
          participants: initialParticipants,
        });

        const joinPolicy = (await evaluateMeetingDurationPolicy(row, activeCount)).policy;
        const session: TytalkJoinSession = {
          provider: 'tytalk',
          meetingId: row.id,
          baseUrl,
          roomId: row.tytalk_room_id,
          roomName: row.room_name,
          roomToken: minted.room_token,
          uid: minted.uid,
          role: 'speaker',
          slotCount: minted.room?.slot_count ?? row.slot_count ?? cfg.defaultSlotCount,
          iceServers: minted.ice_servers ?? [],
          channelId: null,
          callType: row.call_type === 'audio' ? 'audio' : 'video',
          mode: row.mode === 'call' ? 'call' : 'meeting',
          joinSource: 'manual_join',
          initialMic,
          initialCamera,
          initialParticipants,
          meetingPolicy: joinPolicy,
          shareToken: row.share_token || shareToken,
          publicJoinEnabled: true,
        };
        return { guestId, displayName, session };
      },
      heartbeatPublicMeeting: async (shareToken, input) => {
        const row = await loadPublicMeetingByToken(shareToken);
        if (!row) {
          return { activeCount: 0, ended: true, endReason: 'invalid_link', mediaStates: [] };
        }
        if (row.status === 'ended') {
          await clearParticipants(row.id);
          return {
            activeCount: 0,
            ended: true,
            endReason: row.end_reason ?? endedReasons.get(row.id) ?? 'ended',
            mediaStates: [],
          };
        }
        const guestId = normalizeGuestId(input.guestId);
        const presence = await markParticipantActiveWithVersion(row.id, guestId, { renewal: true, reconnecting: input.reconnecting });
        if (!presence?.count) return { activeCount: 0, ended: true, mediaStates: [] };
        const { count, beat, leases } = presence;
        const existingMap = participantMediaStates.get(row.id);
        let foundSelf = false;
        if (existingMap) {
          for (const st of existingMap.values()) {
            if (st.userId === guestId) {
              touchMedia(st, beat);
              foundSelf = true;
            }
          }
        }
        if (!foundSelf && input.uid) {
          const nowMs = Date.now();
          upsertParticipantMediaState(row.id, {
            uid: String(input.uid).trim(),
            beatVersion: beat.version,
            reconnecting: beat.interrupted,
            userId: guestId,
            displayName: sanitizeGuestDisplayName(input.displayName),
            role: 'speaker',
            speaking: false,
            micMuted: true,
            joinedAt: nowMs,
            updatedAt: nowMs,
          });
          ctx.events.publish('rtc.tytalk.roster', {
            meetingId: row.id,
            participants: await listMeetingMediaStates(row.id, leases),
          });
        }
        const guestActor = {
          id: guestId, workspaceId: row.workspace_id, type: 'user' as const, username: guestId,
          displayName: sanitizeGuestDisplayName(input.displayName), roles: ['guest'], permissions: [],
        };
        if (count === 1) {
          const ended = await reconcileLonePeer(row, guestActor, beat.version);
          if (ended) return ended;
        }
        const policyResult = await evaluateMeetingDurationPolicy(row, count);
        if (policyResult.expired) {
          await finalizeMeeting(row, { actor: guestActor, reason: 'free_tier_duration_limit' });
          return {
            activeCount: 0,
            ended: true,
            endReason: 'free_tier_duration_limit',
            mediaStates: [],
            meetingPolicy: policyResult.policy,
          };
        }
        return {
          activeCount: count,
          ended: false,
          mediaStates: await listMeetingMediaStates(row.id, leases),
          meetingPolicy: policyResult.policy,
        };
      },
      updatePublicMediaState: async (shareToken, input) => {
        const row = await loadPublicMeetingByToken(shareToken);
        if (!row || row.status === 'ended') return { ok: false };
        const guestId = normalizeGuestId(input.guestId);
        const uid = String(input.uid ?? '').trim();
        if (!uid) return { ok: false };
        const existingPrev = participantMediaStates.get(row.id)?.get(uid);
        const displayName = input.displayName
          ? sanitizeGuestDisplayName(input.displayName)
          : existingPrev?.displayName || '访客';

        let network = existingPrev?.network;
        if (input.network && typeof input.network === 'object') {
          const rawLevel = String(input.network.level ?? 'good');
          const level: ParticipantNetworkQuality['level'] =
            rawLevel === 'excellent' || rawLevel === 'good' || rawLevel === 'fair' || rawLevel === 'poor'
              ? rawLevel
              : 'good';
          network = {
            level,
            rttMs:
              typeof input.network.rttMs === 'number' && Number.isFinite(input.network.rttMs)
                ? Math.max(0, Math.round(input.network.rttMs))
                : null,
            lossPct:
              typeof input.network.lossPct === 'number' && Number.isFinite(input.network.lossPct)
                ? Math.max(0, Math.min(100, Math.round(input.network.lossPct * 10) / 10))
                : 0,
            upKbps:
              typeof input.network.upKbps === 'number' && Number.isFinite(input.network.upKbps)
                ? Math.max(0, Math.round(input.network.upKbps))
                : undefined,
            downKbps:
              typeof input.network.downKbps === 'number' && Number.isFinite(input.network.downKbps)
                ? Math.max(0, Math.round(input.network.downKbps))
                : undefined,
            updatedAt: Date.now(),
          };
          ctx.events.publish('rtc.tytalk.network', {
            meetingId: row.id,
            uid,
            userId: guestId,
            displayName,
            network,
          });
        }

        const speaking =
          input.speaking !== undefined ? Boolean(input.speaking) : existingPrev?.speaking ?? false;
        const micMuted =
          input.micMuted !== undefined
            ? !speaking || Boolean(input.micMuted)
            : input.speaking !== undefined
              ? !speaking
              : existingPrev?.micMuted ?? true;

        const state = upsertParticipantMediaState(row.id, {
          uid,
          userId: guestId,
          displayName,
          role: 'speaker',
          speaking,
          micMuted,
          network,
          joinedAt: existingPrev?.joinedAt ?? Date.now(),
          updatedAt: Date.now(),
        });
        const mediaStates = await listMeetingMediaStates(row.id);
        ctx.events.publish('rtc.tytalk.media_state', { meetingId: row.id, state });
        ctx.events.publish('rtc.tytalk.roster', { meetingId: row.id, participants: mediaStates });
        return { ok: true, state, mediaStates };
      },
      leavePublicMeeting: async (shareToken, input) => {
        const row = await loadPublicMeetingByToken(shareToken);
        if (!row || row.status === 'ended') {
          return { left: true, remainingCount: 0, autoEnded: false };
        }
        const guestId = normalizeGuestId(input.guestId);
        const { remaining, removed } = await removeParticipant(row.id, guestId);
        if (!removed) return { left: true, remainingCount: remaining, autoEnded: false };
        const guestActor = {
          id: guestId,
          workspaceId: row.workspace_id,
          type: 'user' as const,
          username: guestId,
          displayName: '访客',
          roles: ['guest'],
          permissions: [],
        };
        const ended = remaining === 0
          ? await finalizeMeeting(row, { actor: guestActor, reason: 'all_left' })
          : await maybeAutoEndCall(row, guestActor, 'peer_left');
        if (ended?.status === 'ended') {
          return { left: true, remainingCount: 0, autoEnded: true, endReason: ended.endReason };
        }
        ctx.events.publish('rtc.tytalk.participants', {
          meetingId: row.id,
          activeCount: remaining,
        });
        ctx.events.publish('rtc.tytalk.roster', {
          meetingId: row.id,
          participants: await listMeetingMediaStates(row.id),
        });
        return { left: true, remainingCount: remaining, autoEnded: false };
      },
      startMeeting: async (input) => {
        const fakePrincipal = {
          id: input.hostId,
          workspaceId: input.workspaceId || 'ws_default',
          type: 'user' as const,
          username: input.hostId,
          displayName: input.hostName,
          roles: ['member'],
          permissions: ['rtc.meeting.start', 'im.message.send'],
        };
        return startMeetingFn({ channelId: input.channelId }, fakePrincipal);
      },
      createRoom: async (input) => {
        const fakePrincipal = {
          id: input.creatorId,
          workspaceId: input.workspaceId,
          type: 'user' as const,
          username: input.creatorId,
          displayName: input.creatorName,
          roles: ['member'],
          permissions: ['rtc.meeting.start', 'im.message.send'],
        };
        const res = await startMeetingFn(
          {
            roomName: input.title,
            channelId: input.channelId,
            callType: input.mode ?? 'audio',
          },
          fakePrincipal
        );
        return {
          meetingId: res.meeting.id,
          roomId: res.meeting.roomId,
          providerId: 'official.rtc-tytalk',
          title: res.meeting.roomName,
          status: res.meeting.status,
        };
      },
      getRoomStatus: async ({ workspaceId, meetingId }) => {
        const rows = await ctx.db.query<TytalkMeetingRow>(
          'SELECT * FROM meetings WHERE id = $1 AND workspace_id = $2',
          [meetingId, workspaceId]
        );
        const m = rows[0];
        if (!m) return null;
        return {
          meetingId: m.id,
          roomId: m.tytalk_room_id,
          providerId: 'official.rtc-tytalk',
          title: m.room_name,
          status: m.status,
          participantCount: 0,
        };
      },
      endRoom: async ({ workspaceId, meetingId }) => {
        await ctx.db.query(
          `UPDATE meetings SET status = 'ended' WHERE id = $1 AND workspace_id = $2`,
          [meetingId, workspaceId]
        );
        return { ok: true, status: 'ended' };
      },
      listActiveRooms: async (workspaceId) => {
        const rows = await ctx.db.query<TytalkMeetingRow>(
          `SELECT * FROM meetings WHERE workspace_id = $1 AND status = 'active' ORDER BY created_at DESC`,
          [workspaceId]
        );
        return rows.map((m) => ({
          meetingId: m.id,
          roomId: m.tytalk_room_id,
          providerId: 'official.rtc-tytalk',
          title: m.room_name,
          channelId: m.channel_id ?? undefined,
          participantCount: 0,
        }));
      },
    };
    ctx.capabilities.register('cap:rtc/v1', rtcCapability, {
      priority: 50,
      providerKey: 'tytalk',
    });

    ctx.entities.registerPreviewResolver('meeting', async (meetingId, { workspaceId, principal }) => {
      if (!ctx.security.checkPermission(principal, 'rtc.meeting.start').allowed) return null;
      const rows = await ctx.db.query<TytalkMeetingRow>(
        'SELECT * FROM meetings WHERE id = $1 AND workspace_id = $2',
        [meetingId, workspaceId]
      );
      const m = rows[0];
      if (!m) return null;
      if (!(await canAccessMeeting(m, principal))) return null;
      return {
        title: m.room_name,
        subtitle: `发起人：${m.host_name} · 房间 ${m.tytalk_room_id}`,
        badge: m.status === 'active' ? '进行中' : '已结束',
        icon: '🎥',
        route: '/tytalk',
      };
    });

    // AI Tool registration
    ctx.tools.register('start_tytalk_meeting', async (args, { principal }) =>
      startMeetingFn(args, principal)
    );

    // Non-blocking boot warm-up for public sandbox so TyTalk Cloud is immediately ready on first visit
    if (
      !process.env.VITEST &&
      process.env.NEBULALOOM_TYTALK_AUTO_PROVISION !== 'false' &&
      isSharedSiteSandboxMode()
    ) {
      const warmupTimer = setTimeout(() => {
        if (!disposed) {
          void getConfigValues('ws_default').catch(() => {});
        }
      }, 1500);
      warmupTimer.unref?.();
    }

    ctx.events.subscribe('kernel.shutdown', () => {
      disposed = true;
      if (sweepTimer) clearInterval(sweepTimer);
      for (const t of ringTimers.values()) clearTimeout(t);
      ringTimers.clear();
      activeStageByMeeting.clear();
    });
  },

  async teardown() {
    // Cleanup handled via disposers/unref timer
  },

  async exportData(ctx) {
    const meetings = await ctx.db.query('SELECT * FROM meetings ORDER BY created_at ASC');
    const sharedFiles = await ctx.db.query(
      'SELECT * FROM meeting_shared_files ORDER BY created_at ASC'
    );
    return { meetings, sharedFiles };
  },
});
