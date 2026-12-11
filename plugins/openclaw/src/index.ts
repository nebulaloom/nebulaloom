import { randomUUID } from 'node:crypto';
import type {
  ChatBotDescriptor,
  ChatBotDirectoryCapabilityV1,
  ChatBotDmPolicy,
  ChatBotInboundMessage,
  ChatBotVisibility,
  InteractiveCard,
  MessagingAttachment,
  MessagingCapabilityV1,
} from '@nebulaloom/protocol';
import { InteractiveCardSchema } from '@nebulaloom/protocol';
import { definePlugin } from '@nebulaloom/sdk';
import { EgressGuard, generateSecureToken, sha256Hex } from '@nebulaloom/security';

const egressGuard = new EgressGuard();

interface OpenClawBotRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  name: string;
  handle: string;
  description: string;
  token_hash: string;
  previous_token_hash?: string | null;
  token_preview: string;
  group_trigger_mode: 'mention' | 'all';
  gateway_url: string | null;
  gateway_agent_id: string;
  gateway_protocol: 'auto' | 'openai-chat' | 'hooks-agent';
  allow_private_gateway: boolean;
  visibility: ChatBotVisibility;
  shared_user_ids_json: string;
  dm_policy: ChatBotDmPolicy;
  dm_allow_user_ids_json: string;
  enabled: boolean;
  message_count: number;
  last_seen_at: Date | string | null;
  last_auth_error_code?: string | null;
  last_auth_error_message?: string | null;
  last_auth_error_at?: Date | string | null;
  created_by: string;
  created_at: Date | string;
}

interface OpenClawEventRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  bot_id: string;
  bot_name: string;
  direction: string;
  channel_id: string;
  ok: boolean;
  status_code: number;
  latency_ms: number;
  summary: string;
  created_at: Date | string;
}

export interface OpenClawAuthenticatedBot {
  id: string;
  workspaceId: string;
  name: string;
  handle: string;
  description: string;
  groupTriggerMode: 'mention' | 'all';
  enabled: boolean;
}

export type OpenClawBotActivityStatus = 'thinking' | 'processing' | 'done' | 'idle' | 'error';
export type OpenClawAuthErrorCode = 'missing_token' | 'invalid_token' | 'disabled';
export type OpenClawConnectionState = 'connected' | 'pending' | 'token_invalid' | 'disabled';

export type OpenClawTokenVerificationResult =
  | { ok: true; bot: OpenClawAuthenticatedBot }
  | {
      ok: false;
      status: 401;
      code: OpenClawAuthErrorCode;
      message: string;
      botId?: string;
      botName?: string;
    };

export interface OpenClawChannelCapabilityV1 {
  authenticateBotToken(token: string): Promise<OpenClawAuthenticatedBot | null>;
  verifyBotToken?(
    token: string,
    options?: { botIdHint?: string | null; recordFailure?: boolean }
  ): Promise<OpenClawTokenVerificationResult>;
  attachChannelStream(
    botId: string,
    sendFrame: (frame: Record<string, unknown>) => void,
    closeConnection?: (code?: number, reason?: string) => void
  ): () => void;
  reportBotStatus?(
    botId: string,
    input: {
      channelId: string;
      status: OpenClawBotActivityStatus;
      detail?: string;
    }
  ): Promise<void>;
  sendBotMessage(
    botId: string,
    input: {
      channelId: string;
      text?: string;
      card?: InteractiveCard;
      attachments?: MessagingAttachment[];
      replyToId?: string;
    }
  ): Promise<{
    ok: true;
    botId: string;
    channelId: string;
    messageId: string;
    seq: number;
    createdAt: string;
  }>;
  listBotChannels(botId: string): Promise<
    Array<{
      id: string;
      type: 'direct' | 'group';
      name: string;
      memberIds: string[];
    }>
  >;
  openDirectWithUser(
    botId: string,
    targetUserIdOrUsername: string
  ): Promise<{ id: string; type: 'direct'; name: string; memberIds: string[] }>;
}

function assertGatewayUrlSafe(rawUrl: string, allowPrivate: boolean): string {
  const cleaned = rawUrl.trim().replace(/\/+$/, '');
  const parsed = new URL(cleaned);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('OpenClaw Gateway 地址必须以 http:// 或 https:// 开头');
  }
  if (parsed.hostname === '169.254.169.254' || parsed.hostname === 'metadata.google.internal') {
    throw new Error(`SSRF Guard: cloud metadata host "${parsed.hostname}" is unconditionally blocked`);
  }
  const check = egressGuard.checkUrl(cleaned, {
    allowedHosts: [parsed.hostname],
    allowPrivateNetwork: allowPrivate,
  });
  if (!check.allowed) {
    throw new Error(check.reason);
  }
  return cleaned;
}

function slugifyHandle(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return cleaned || `openclaw-${randomUUID().slice(0, 4)}`;
}

function inferOpenClawAttachmentKind(
  mimeType: string,
  filename: string
): MessagingAttachment['kind'] {
  const mime = mimeType.toLowerCase();
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'heic'].includes(ext)) {
    return 'image';
  }
  if (mime.startsWith('video/') || ['mp4', 'webm', 'mov', 'mkv', 'm4v'].includes(ext)) {
    return 'video';
  }
  if (mime.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus'].includes(ext)) {
    return 'audio';
  }
  if (mime === 'application/pdf' || ext === 'pdf') {
    return 'pdf';
  }
  return 'file';
}

function normalizeOutboundAttachments(raw: unknown): MessagingAttachment[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
    .slice(0, 9)
    .map((a) => {
      const filename = String(a.filename ?? 'attachment').slice(0, 140);
      const mimeType = String(a.mimeType ?? 'application/octet-stream').slice(0, 100);
      const url = String(a.url ?? '').trim();
      const kind =
        a.kind === 'image' ||
        a.kind === 'video' ||
        a.kind === 'audio' ||
        a.kind === 'pdf' ||
        a.kind === 'file'
          ? a.kind
          : inferOpenClawAttachmentKind(mimeType, filename);
      return {
        id: String(a.id ?? `att_${randomUUID().slice(0, 8)}`),
        filename,
        mimeType,
        sizeBytes: Math.max(0, Number(a.sizeBytes ?? 0) || 0),
        url,
        kind,
      };
    })
    .filter((a) => Boolean(a.url));
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeVisibility(raw: unknown, fallback: ChatBotVisibility = 'private'): ChatBotVisibility {
  if (raw === 'private' || raw === 'shared' || raw === 'workspace') return raw;
  return fallback;
}

function normalizeDmPolicy(raw: unknown, fallback: ChatBotDmPolicy = 'shared'): ChatBotDmPolicy {
  if (
    raw === 'shared' ||
    raw === 'owner_only' ||
    raw === 'managers' ||
    raw === 'allowlist' ||
    raw === 'all' ||
    raw === 'disabled'
  ) {
    return raw;
  }
  return fallback;
}

function parseUserIdList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return Array.from(new Set(raw.map((v) => String(v ?? '').trim()).filter(Boolean)));
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return Array.from(new Set(parsed.map((v) => String(v ?? '').trim()).filter(Boolean)));
      }
    } catch {
      return [];
    }
  }
  return [];
}

function isBotTriggeredInGroup(
  bot: OpenClawBotRow,
  event: ChatBotInboundMessage
): boolean {
  const isExplicitMember = event.memberIds.includes(bot.id);
  const isWildcardGroup = event.memberIds.includes('*');

  const lowerText = event.text.toLowerCase();
  const mentions = (event.mentions ?? []).map((m) => m.toLowerCase());
  const nameLower = bot.name.toLowerCase();
  const handleLower = bot.handle.toLowerCase();

  const mentioned =
    mentions.includes(nameLower) ||
    mentions.includes(handleLower) ||
    mentions.includes(bot.id.toLowerCase()) ||
    lowerText.includes(`@${nameLower}`) ||
    lowerText.includes(`@${handleLower}`) ||
    event.replyToSenderId === bot.id;

  if (isExplicitMember) {
    // Once a bot is explicitly invited into a group, group members can @mention it (or trigger on all messages)
    return bot.group_trigger_mode === 'all' || mentioned;
  }
  if (isWildcardGroup) {
    if (!mentioned) return false;
    // In all-hands wildcard channels, private/shared personal bots only answer authorized members unless shared workspace-wide
    const vis = normalizeVisibility(bot.visibility, 'workspace');
    if (vis === 'workspace') return true;
    if (bot.created_by === event.senderId) return true;
    if (vis === 'shared') {
      return parseUserIdList(bot.shared_user_ids_json).includes(event.senderId);
    }
    return false;
  }
  return false;
}

function stripBotMention(text: string, bot: OpenClawBotRow): string {
  let out = text;
  for (const token of [bot.name, bot.handle]) {
    if (!token) continue;
    const re = new RegExp(`@${escapeRegExp(token)}\\s*`, 'gi');
    out = out.replace(re, '');
  }
  return out.trim() || text.trim();
}

export const openclawPlugin = definePlugin({
  manifest: {
    id: 'official.openclaw',
    name: 'OpenClaw 频道与机器人桥接',
    version: '1.0.0',
    description:
      '将 NebulaLoom 接入 OpenClaw 作为原生 Channel：支持为 OpenClaw 创建可单聊、可拉入任意群聊的双向机器人（支持 WebSocket 长连接 Channel 流与直连 OpenClaw Gateway 双模式）。',
    author: 'NebulaLoom Official',
    category: 'business',
    runtime: 'in-process-trusted',
    pricing: { model: 'free', licenseCheck: 'none', priceLabel: '官方开源免费' },
    provides: [
      {
        capability: 'cap:openclaw/v1',
        description: 'OpenClaw Channel WebSocket 流与 Bot HTTP 收发协议网关',
      },
      {
        capability: 'cap:chat-bots/v1',
        description: '一等聊天机器人目录（可与用户单聊、拉入群聊并实时接收/回复消息）',
      },
    ],
    consumes: [{ capability: 'cap:messaging/v1', required: false }],
    permissions: {
      declare: [
        {
          key: 'openclaw.read',
          name: '查看 OpenClaw 频道机器人与在线状态',
          defaultRoles: ['owner', 'admin', 'manager', 'member'],
          riskLevel: 'read',
        },
        {
          key: 'openclaw.create',
          name: '接入个人 OpenClaw 机器人并管理共享与单聊权限',
          defaultRoles: ['owner', 'admin', 'manager', 'member'],
          riskLevel: 'write',
        },
        {
          key: 'openclaw.manage',
          name: '管理全组织共享 OpenClaw 机器人与密钥',
          defaultRoles: ['owner', 'admin'],
          riskLevel: 'critical',
        },
      ],
      request: ['im.message.send'],
    },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        {
          id: 'openclaw-channel',
          label: 'OpenClaw 频道',
          icon: 'bot',
          route: '/openclaw',
          order: 27,
          requiredPermission: 'openclaw.read',
        },
      ],
      exposeSlots: [],
      injectSlots: [],
    },
    ai: {
      tools: [
        {
          name: 'list_openclaw_bots',
          description: '列出当前组织已接入的 OpenClaw 频道机器人、在线连接状态与所在群聊',
          riskLevel: 'read',
          requiredPermission: 'openclaw.read',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
    },
  },

  async setup(ctx) {
    await ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS openclaw_bots (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        handle TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        token_hash TEXT NOT NULL UNIQUE,
        token_preview TEXT NOT NULL,
        group_trigger_mode TEXT NOT NULL DEFAULT 'mention',
        gateway_url TEXT,
        gateway_agent_id TEXT NOT NULL DEFAULT 'main',
        gateway_protocol TEXT NOT NULL DEFAULT 'auto',
        allow_private_gateway BOOLEAN NOT NULL DEFAULT TRUE,
        visibility TEXT NOT NULL DEFAULT 'private',
        shared_user_ids_json TEXT NOT NULL DEFAULT '[]',
        dm_policy TEXT NOT NULL DEFAULT 'shared',
        dm_allow_user_ids_json TEXT NOT NULL DEFAULT '[]',
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        message_count INTEGER NOT NULL DEFAULT 0,
        last_seen_at TIMESTAMPTZ,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE openclaw_bots ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'workspace';
      ALTER TABLE openclaw_bots ADD COLUMN IF NOT EXISTS shared_user_ids_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE openclaw_bots ADD COLUMN IF NOT EXISTS dm_policy TEXT NOT NULL DEFAULT 'shared';
      ALTER TABLE openclaw_bots ALTER COLUMN dm_policy SET DEFAULT 'shared';
      ALTER TABLE openclaw_bots ADD COLUMN IF NOT EXISTS dm_allow_user_ids_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE openclaw_bots ADD COLUMN IF NOT EXISTS previous_token_hash TEXT;
      ALTER TABLE openclaw_bots ADD COLUMN IF NOT EXISTS last_auth_error_code TEXT;
      ALTER TABLE openclaw_bots ADD COLUMN IF NOT EXISTS last_auth_error_message TEXT;
      ALTER TABLE openclaw_bots ADD COLUMN IF NOT EXISTS last_auth_error_at TIMESTAMPTZ;
      CREATE INDEX IF NOT EXISTS idx_openclaw_bots_ws ON openclaw_bots(workspace_id);

      CREATE TABLE IF NOT EXISTS openclaw_events (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        bot_name TEXT NOT NULL,
        direction TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        ok BOOLEAN NOT NULL,
        status_code INTEGER NOT NULL DEFAULT 200,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        summary TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_openclaw_events_ws ON openclaw_events(workspace_id, created_at DESC);
    `);

    // Legacy data migration: bots shared with specific members under the old default
    // `dm_policy='managers'` (or temporary `'all'` override on `visibility='shared'`)
    // are migrated to canonical `dm_policy='shared'` so "shared = can 1-on-1 DM".
    await ctx.db
      .query(
        `UPDATE openclaw_bots
         SET dm_policy = 'shared'
         WHERE (
           dm_policy = 'managers'
           AND TRIM(COALESCE(shared_user_ids_json, '')) NOT IN ('', '[]')
         ) OR (
           visibility = 'shared'
           AND dm_policy = 'all'
         )`
      )
      .catch(() => {});

    // Active WebSocket OpenClaw Channel stream connections keyed by botId
    interface StreamClientEntry {
      sendFrame: (frame: Record<string, unknown>) => void;
      close?: (code?: number, reason?: string) => void;
    }
    const streamClients = new Map<string, Set<StreamClientEntry>>();

    const isBotStreamOnline = (botId: string): boolean => (streamClients.get(botId)?.size ?? 0) > 0;

    const disconnectBotStreams = (botId: string, code: number, reason: string) => {
      const set = streamClients.get(botId);
      if (!set || set.size === 0) return;
      for (const entry of Array.from(set)) {
        try {
          entry.close?.(code, reason);
        } catch {
          // ignore close errors
        }
      }
      streamClients.delete(botId);
    };

    const publishBotActivity = async (params: {
      bot: Pick<OpenClawBotRow, 'id' | 'name' | 'handle' | 'workspace_id'>;
      channelId: string;
      status: OpenClawBotActivityStatus;
      detail?: string;
      memberIds?: string[];
    }) => {
      let targetUsers: string[] | undefined;
      if (params.memberIds && !params.memberIds.includes('*')) {
        targetUsers = params.memberIds;
      } else if (!params.memberIds) {
        const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        const channels = messaging
          ? await messaging.listChannelsForUser(params.bot.id).catch(() => [])
          : [];
        const ch = channels.find((c) => c.id === params.channelId);
        if (ch && !ch.memberIds.includes('*')) {
          targetUsers = ch.memberIds;
        }
      }

      ctx.events.publish(
        'im.bot.status',
        {
          channelId: params.channelId,
          botId: params.bot.id,
          botName: params.bot.name,
          botHandle: params.bot.handle,
          provider: 'openclaw',
          status: params.status,
          detail: params.detail ?? '',
          updatedAt: new Date().toISOString(),
        },
        targetUsers
      );
    };

    const recordEvent = async (input: {
      workspaceId: string;
      botId: string;
      botName: string;
      direction: string;
      channelId: string;
      ok: boolean;
      statusCode: number;
      latencyMs: number;
      summary: string;
    }) => {
      await ctx.db
        .query(
          `INSERT INTO openclaw_events
           (id, workspace_id, bot_id, bot_name, direction, channel_id, ok, status_code, latency_ms, summary)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            `oclev_${randomUUID().slice(0, 10)}`,
            input.workspaceId,
            input.botId,
            input.botName,
            input.direction,
            input.channelId,
            input.ok,
            input.statusCode,
            input.latencyMs,
            input.summary.slice(0, 260),
          ]
        )
        .catch(() => {});
    };

    const toDescriptor = (b: OpenClawBotRow): ChatBotDescriptor => ({
      id: b.id,
      handle: b.handle,
      name: b.name,
      description: b.description,
      provider: 'openclaw',
      online: isBotStreamOnline(b.id) || Boolean(b.gateway_url),
      groupTriggerMode: b.group_trigger_mode === 'all' ? 'all' : 'mention',
      ownerId: b.created_by,
      visibility: normalizeVisibility(b.visibility, 'workspace'),
      dmPolicy: normalizeDmPolicy(b.dm_policy, 'shared'),
    });

    type PrincipalLike = {
      id: string;
      workspaceId: string;
      roles: string[];
      permissions: string[];
    };

    const isWorkspaceBotAdmin = (principal: PrincipalLike): boolean =>
      principal.permissions.includes('*') ||
      principal.permissions.includes('openclaw.manage') ||
      principal.roles.includes('owner') ||
      principal.roles.includes('admin');

    const canCreatePersonalBot = (principal: PrincipalLike): boolean =>
      isWorkspaceBotAdmin(principal) || principal.permissions.includes('openclaw.create');

    const canManageBot = (b: OpenClawBotRow, principal: PrincipalLike): boolean => {
      if (b.workspace_id !== principal.workspaceId) return false;
      if (b.created_by === principal.id) return true;
      return normalizeVisibility(b.visibility, 'workspace') === 'workspace' && isWorkspaceBotAdmin(principal);
    };

    const canAccessBot = (b: OpenClawBotRow, principal: PrincipalLike): boolean => {
      if (b.workspace_id !== principal.workspaceId) return false;
      if (b.created_by === principal.id) return true;
      const vis = normalizeVisibility(b.visibility, 'workspace');
      if (vis === 'workspace') return true;
      if (vis === 'shared') {
        return parseUserIdList(b.shared_user_ids_json).includes(principal.id);
      }
      return false;
    };

    const evaluateDmAccess = (
      b: OpenClawBotRow,
      principal: PrincipalLike
    ): { allowed: boolean; reason?: string } => {
      if (b.workspace_id !== principal.workspaceId) {
        return { allowed: false, reason: '该 OpenClaw 机器人不在当前团队空间内' };
      }
      if (!b.enabled) {
        return { allowed: false, reason: '该 OpenClaw 机器人已停用，无法发起单聊' };
      }
      const policy = normalizeDmPolicy(b.dm_policy, 'shared');
      if (policy === 'disabled') {
        return {
          allowed: false,
          reason: '该 OpenClaw 机器人已关闭单聊权限，仅支持在群聊中 @它 对话',
        };
      }
      if (b.created_by === principal.id) {
        return { allowed: true };
      }
      if (!canAccessBot(b, principal)) {
        return {
          allowed: false,
          reason: '该 OpenClaw 机器人未对你共享，无法发起单聊',
        };
      }
      if (policy === 'owner_only') {
        return {
          allowed: false,
          reason: '该 OpenClaw 机器人仅限创建者本人单聊；如需协作请在所在群聊中 @它 使用',
        };
      }
      if (policy === 'managers') {
        if (isWorkspaceBotAdmin(principal)) return { allowed: true };
        const allowIds = parseUserIdList(b.dm_allow_user_ids_json);
        if (allowIds.includes(principal.id)) return { allowed: true };
        return {
          allowed: false,
          reason: '该 OpenClaw 机器人仅限创建者与管理员单聊；普通成员请在群聊中 @它 使用，或联系所有者切换为「被共享即可单聊」策略',
        };
      }
      if (policy === 'allowlist') {
        const allowIds = parseUserIdList(b.dm_allow_user_ids_json);
        if (
          allowIds.includes(principal.id) ||
          (normalizeVisibility(b.visibility, 'workspace') === 'workspace' && isWorkspaceBotAdmin(principal))
        ) {
          return { allowed: true };
        }
        return {
          allowed: false,
          reason: '你不在该 OpenClaw 机器人的单聊白名单内；请在群聊中 @它 使用，或联系机器人所有者开通单聊权限',
        };
      }
      // policy === 'shared' | 'all' (already scoped by canAccessBot above: shared/workspace members can DM)
      return { allowed: true };
    };

    const evaluateDmAccessForSenderId = async (
      b: OpenClawBotRow,
      senderId: string
    ): Promise<{ allowed: boolean; reason?: string }> => {
      const dir = ctx.identity.getDirectoryProvider();
      const user = await dir.getUserById(senderId).catch(() => null);
      const roles = user?.roles ?? [];
      const permissions =
        roles.includes('owner') || roles.includes('admin') ? ['openclaw.manage'] : [];
      return evaluateDmAccess(b, {
        id: senderId,
        workspaceId: b.workspace_id,
        roles,
        permissions,
      });
    };

    const resolveBotEventTargets = (b: OpenClawBotRow): string[] | undefined => {
      const vis = normalizeVisibility(b.visibility, 'workspace');
      if (vis === 'workspace') return undefined;
      const targets = new Set<string>([b.created_by]);
      if (vis === 'shared') {
        for (const uid of parseUserIdList(b.shared_user_ids_json)) targets.add(uid);
      }
      return Array.from(targets);
    };

    const SAFE_BRIDGE_SUMMARY_RE =
      /^(已向频道|已转发|已投递至 OpenClaw Gateway|Gateway |OpenClaw Channel 未在线|HTTP \d{3}（)/;

    const sanitizeBridgeSummary = (e: OpenClawEventRow): string => {
      const raw = String(e.summary ?? '').trim();
      if (SAFE_BRIDGE_SUMMARY_RE.test(raw)) return raw;
      if (!e.ok) {
        return e.status_code > 0
          ? `桥接投递失败（HTTP ${e.status_code}）`
          : '桥接投递异常';
      }
      if (e.direction === 'to_openclaw_stream') return '已转发消息至在线连接器（历史正文已脱敏）';
      if (e.direction === 'to_openclaw_gateway') return '已投递至 OpenClaw Gateway（历史正文已脱敏）';
      if (e.direction === 'from_openclaw') return '机器人已回复消息（历史正文已脱敏）';
      return '桥接事件已完成（历史正文已脱敏）';
    };

    const serializeBot = async (
      b: OpenClawBotRow,
      viewer?: PrincipalLike,
      accessibleChannelIds?: Set<string>,
      ownerNameMap?: Map<string, string>
    ) => {
      const canEdit = viewer ? canManageBot(b, viewer) : true;
      const isOwner = viewer ? b.created_by === viewer.id : true;
      const dmCheck = viewer ? evaluateDmAccess(b, viewer) : { allowed: true };
      const visibility = normalizeVisibility(b.visibility, 'workspace');
      const dmPolicy = normalizeDmPolicy(b.dm_policy, 'shared');
      const sharedUserIds = parseUserIdList(b.shared_user_ids_json);
      const dmAllowUserIds = parseUserIdList(b.dm_allow_user_ids_json);
      const hasGatewayToken = canEdit
        ? Boolean(await ctx.secrets.get(`gw_token:${b.id}`).catch(() => null))
        : false;
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      const channels = messaging
        ? await messaging.listChannelsForUser(b.id, b.workspace_id).catch(() => [])
        : [];
      const joinedGroups = channels
        .filter(
          (c) =>
            c.type === 'group' &&
            c.memberIds.includes(b.id) &&
            (!accessibleChannelIds || accessibleChannelIds.has(c.id))
        )
        .map((c) => ({ id: c.id, name: c.name }));
      const streamCount = streamClients.get(b.id)?.size ?? 0;
      const isOnline = Boolean(b.enabled) && (streamCount > 0 || Boolean(b.gateway_url));
      const lastAuthErrorCode = b.last_auth_error_code?.trim() || null;
      const connectionState: OpenClawConnectionState = !b.enabled
        ? 'disabled'
        : isOnline
          ? 'connected'
          : lastAuthErrorCode === 'invalid_token'
            ? 'token_invalid'
            : 'pending';
      const lastAuthError =
        lastAuthErrorCode && !isOnline
          ? {
              code: lastAuthErrorCode,
              message: b.last_auth_error_message?.trim() || '',
              at: b.last_auth_error_at
                ? typeof b.last_auth_error_at === 'string'
                  ? b.last_auth_error_at
                  : b.last_auth_error_at.toISOString()
                : null,
            }
          : null;

      return {
        id: b.id,
        workspaceId: b.workspace_id,
        name: b.name,
        handle: b.handle,
        description: b.description,
        createdBy: b.created_by,
        ownerName: ownerNameMap?.get(b.created_by) ?? b.created_by,
        isOwner,
        canEdit,
        visibility,
        sharedUserIds: canEdit ? sharedUserIds : [],
        sharedCount: sharedUserIds.length,
        dmPolicy,
        dmAllowUserIds: canEdit ? dmAllowUserIds : [],
        dmAllowCount: dmAllowUserIds.length,
        canDirectChat: dmCheck.allowed,
        dmDeniedReason: dmCheck.allowed ? null : (dmCheck.reason ?? null),
        tokenPreview: canEdit ? b.token_preview : '••••••',
        groupTriggerMode: b.group_trigger_mode === 'all' ? 'all' : 'mention',
        gatewayUrl: canEdit ? (b.gateway_url ?? '') : '',
        gatewayAgentId: canEdit ? (b.gateway_agent_id || 'main') : 'main',
        gatewayProtocol: canEdit ? (b.gateway_protocol || 'auto') : 'auto',
        allowPrivateGateway: canEdit ? Boolean(b.allow_private_gateway) : true,
        hasGatewayToken,
        enabled: Boolean(b.enabled),
        streamConnections: streamCount,
        online: isOnline,
        connectionState,
        lastAuthError,
        connectionMode:
          streamCount > 0
            ? 'channel-stream'
            : b.gateway_url
              ? 'gateway-direct'
              : 'unconnected',
        messageCount: Number(b.message_count ?? 0),
        joinedGroups,
        lastSeenAt: b.last_seen_at
          ? typeof b.last_seen_at === 'string'
            ? b.last_seen_at
            : b.last_seen_at.toISOString()
          : null,
        createdAt: typeof b.created_at === 'string' ? b.created_at : b.created_at.toISOString(),
      };
    };

    const sendBotMessageCore = async (
      bot: OpenClawBotRow,
      input: {
        channelId: string;
        text?: string;
        card?: InteractiveCard;
        attachments?: MessagingAttachment[];
        replyToId?: string;
      }
    ) => {
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      if (!messaging) {
        throw new Error('official.im 插件未启用，无法发送机器人消息');
      }
      const channelId = String(input.channelId ?? '').trim();
      if (!channelId) throw new Error('channelId 不能为空');

      const attachments = normalizeOutboundAttachments(input.attachments);
      let sent: { messageId: string; seq: number; createdAt: string };
      let summary = '';
      if (input.card) {
        const validCard = InteractiveCardSchema.parse(input.card);
        sent = await messaging.sendInteractiveCard({
          channelId,
          senderId: bot.id,
          senderName: bot.name,
          card: validCard,
        });
        summary = '已向频道投递交互卡片';
      } else {
        const text = String(input.text ?? '').trim();
        if (!text && attachments.length === 0) {
          throw new Error('消息文本 text、attachments 或 card 不能同时为空');
        }
        sent = await messaging.sendTextMessage({
          channelId,
          senderId: bot.id,
          senderName: bot.name,
          text,
          attachments: attachments.length > 0 ? attachments : undefined,
          replyToId: input.replyToId,
        });
        summary =
          attachments.length > 0
            ? `已向频道回复消息（${text.length} 字符，含 ${attachments.length} 个附件）`
            : `已向频道回复消息（${text.length} 字符）`;
      }

      await ctx.db.query(
        'UPDATE openclaw_bots SET message_count = message_count + 1, last_seen_at = NOW() WHERE id = $1',
        [bot.id]
      );
      await messaging
        .markMessagesRead?.({
          channelId,
          readerId: bot.id,
          readerName: bot.name,
        })
        .catch(() => {});
      await publishBotActivity({
        bot,
        channelId,
        status: 'done',
        detail: '处理完成',
      }).catch(() => {});
      await recordEvent({
        workspaceId: bot.workspace_id,
        botId: bot.id,
        botName: bot.name,
        direction: 'from_openclaw',
        channelId,
        ok: true,
        statusCode: 200,
        latencyMs: 0,
        summary,
      });

      return {
        ok: true as const,
        botId: bot.id,
        channelId,
        messageId: sent.messageId,
        seq: sent.seq,
        createdAt: sent.createdAt,
      };
    };

    const dispatchToDirectGateway = async (
      bot: OpenClawBotRow,
      event: ChatBotInboundMessage,
      cleanText: string
    ) => {
      const rawGatewayUrl = (bot.gateway_url ?? '').trim();
      if (!rawGatewayUrl) return;

      const start = Date.now();
      let safeUrl: string;
      try {
        safeUrl = assertGatewayUrlSafe(rawGatewayUrl, Boolean(bot.allow_private_gateway));
      } catch (err) {
        await recordEvent({
          workspaceId: bot.workspace_id,
          botId: bot.id,
          botName: bot.name,
          direction: 'to_openclaw_gateway',
          channelId: event.channelId,
          ok: false,
          statusCode: 403,
          latencyMs: Date.now() - start,
          summary: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      const gwToken = (await ctx.secrets.get(`gw_token:${bot.id}`).catch(() => null))?.trim() ?? '';
      const agentId = bot.gateway_agent_id || 'main';
      const sessionKey = `nebulaloom:${event.channelType}:${event.channelId}`;

      const useHooks =
        bot.gateway_protocol === 'hooks-agent' ||
        (bot.gateway_protocol === 'auto' && safeUrl.includes('/hooks/'));

      const endpoint = useHooks
        ? safeUrl.includes('/hooks/')
          ? safeUrl
          : `${safeUrl}/hooks/agent`
        : safeUrl.endsWith('/chat/completions')
          ? safeUrl
          : `${safeUrl}/v1/chat/completions`;

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-NebulaLoom-Channel': event.channelId,
        'X-NebulaLoom-Bot-Id': bot.id,
        'x-openclaw-agent-id': agentId,
        'x-openclaw-session-key': sessionKey,
      };
      if (gwToken) {
        headers.Authorization = `Bearer ${gwToken}`;
      }

      const attachments = Array.isArray(event.attachments) ? event.attachments : [];
      const attachmentTextBlock =
        attachments.length > 0
          ? attachments
              .map(
                (att, idx) =>
                  `[附件 ${idx + 1}: ${att.filename} (${att.mimeType}, ${att.sizeBytes} bytes, url=${att.url})]`
              )
              .join('\n')
          : '';
      const effectivePrompt = [cleanText, attachmentTextBlock].filter(Boolean).join('\n');

      const requestBody = useHooks
        ? {
            message: effectivePrompt,
            name: `NebulaLoom:${event.channelName}`,
            agentId,
            sessionKey,
            channel: 'nebulaloom',
            to: event.channelId,
            deliver: false,
            metadata: {
              source: 'nebulaloom',
              botId: bot.id,
              channelId: event.channelId,
              channelType: event.channelType,
              channelName: event.channelName,
              messageId: event.messageId,
              senderId: event.senderId,
              senderName: event.senderName,
              senderUsername: event.senderUsername,
              attachments,
            },
          }
        : {
            model: `openclaw:${agentId}`,
            user: sessionKey,
            stream: false,
            messages: [
              {
                role: 'user',
                content:
                  event.channelType === 'group'
                    ? `[群聊「${event.channelName}」中 ${event.senderName} (@${event.senderUsername}) 说]: ${effectivePrompt}`
                    : effectivePrompt,
              },
            ],
          };

      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(requestBody),
          signal: AbortSignal.timeout(45_000),
        });
        const textBody = await res.text();
        let parsed: Record<string, unknown> = {};
        try {
          parsed = textBody ? (JSON.parse(textBody) as Record<string, unknown>) : {};
        } catch {
          parsed = {};
        }

        if (!res.ok) {
          await recordEvent({
            workspaceId: bot.workspace_id,
            botId: bot.id,
            botName: bot.name,
            direction: 'to_openclaw_gateway',
            channelId: event.channelId,
            ok: false,
            statusCode: res.status,
            latencyMs: Date.now() - start,
            summary: `HTTP ${res.status}（Gateway 返回异常）`,
          });
          return;
        }

        // Extract synchronous reply if Gateway returned OpenAI chat completion or { reply / text / output }
        const choices = Array.isArray(parsed.choices)
          ? (parsed.choices as Array<{ message?: { content?: string } }>)
          : [];
        const replyText =
          choices[0]?.message?.content?.trim() ||
          (typeof parsed.reply === 'string' ? parsed.reply.trim() : '') ||
          (typeof parsed.text === 'string' ? parsed.text.trim() : '') ||
          (typeof parsed.output === 'string' ? parsed.output.trim() : '');

        await recordEvent({
          workspaceId: bot.workspace_id,
          botId: bot.id,
          botName: bot.name,
          direction: 'to_openclaw_gateway',
          channelId: event.channelId,
          ok: true,
          statusCode: res.status,
          latencyMs: Date.now() - start,
          summary: replyText
            ? `Gateway 同步回复成功（${replyText.length} 字符）`
            : '已投递至 OpenClaw Gateway',
        });

            if (replyText) {
              await sendBotMessageCore(bot, {
                channelId: event.channelId,
                text: replyText,
                replyToId: event.channelType === 'group' ? event.messageId : undefined,
              });
            } else {
              await publishBotActivity({
                bot,
                channelId: event.channelId,
                status: 'done',
                detail: '处理完成',
                memberIds: event.memberIds,
              });
            }
          } catch (err) {
            await recordEvent({
              workspaceId: bot.workspace_id,
              botId: bot.id,
              botName: bot.name,
              direction: 'to_openclaw_gateway',
              channelId: event.channelId,
              ok: false,
              statusCode: 0,
              latencyMs: Date.now() - start,
              summary: err instanceof Error ? err.message : String(err),
            });
            await publishBotActivity({
              bot,
              channelId: event.channelId,
              status: 'error',
              detail: '处理异常',
              memberIds: event.memberIds,
            });
          }
    };

    // ==================== Register cap:chat-bots/v1 ====================

    const chatBotDirectoryCap: ChatBotDirectoryCapabilityV1 = {
      listBots: async (workspaceId: string) => {
        const rows = await ctx.db.query<OpenClawBotRow>(
          'SELECT * FROM openclaw_bots WHERE workspace_id = $1 AND enabled = TRUE ORDER BY created_at ASC',
          [workspaceId]
        );
        return rows.map(toDescriptor);
      },

      getBotById: async (botId: string) => {
        const rows = await ctx.db.query<OpenClawBotRow>(
          'SELECT * FROM openclaw_bots WHERE id = $1',
          [botId]
        );
        return rows[0] ? toDescriptor(rows[0]) : null;
      },

      canUserAccessBot: async (botId, principal) => {
        const rows = await ctx.db.query<OpenClawBotRow>(
          'SELECT * FROM openclaw_bots WHERE id = $1',
          [botId]
        );
        const bot = rows[0];
        if (!bot || !bot.enabled) {
          return { allowed: false, reason: '该 OpenClaw 机器人不存在或已停用' };
        }
        return canAccessBot(bot, principal)
          ? { allowed: true }
          : { allowed: false, reason: '该 OpenClaw 机器人为他人私有接入，尚未对你共享' };
      },

      canUserDirectChat: async (botId, principal) => {
        const rows = await ctx.db.query<OpenClawBotRow>(
          'SELECT * FROM openclaw_bots WHERE id = $1',
          [botId]
        );
        const bot = rows[0];
        if (!bot) {
          return { allowed: false, reason: '该 OpenClaw 机器人不存在' };
        }
        return evaluateDmAccess(bot, principal);
      },

      onChatMessage: async (event: ChatBotInboundMessage) => {
        // Never trigger on bot's own messages (prevents infinite loops)
        if (event.senderId.startsWith('bot_ocl_')) return;

        const bots = await ctx.db.query<OpenClawBotRow>(
          'SELECT * FROM openclaw_bots WHERE workspace_id = $1 AND enabled = TRUE',
          [event.workspaceId]
        );
        if (bots.length === 0) return;

        for (const bot of bots) {
          let matched = false;
          if (event.channelType === 'direct') {
            if (event.memberIds.includes(bot.id)) {
              const dmCheck = await evaluateDmAccessForSenderId(bot, event.senderId);
              matched = dmCheck.allowed;
            }
          } else {
            matched = isBotTriggeredInGroup(bot, event);
          }
          if (!matched) continue;

          const cleanText =
            event.channelType === 'group' ? stripBotMention(event.text, bot) : event.text.trim();

          const liveStreams = streamClients.get(bot.id);
          if (liveStreams && liveStreams.size > 0) {
            const frame = {
              type: 'message',
              eventId: `evt_${randomUUID().slice(0, 12)}`,
              botId: bot.id,
              botHandle: bot.handle,
              botName: bot.name,
              chatType: event.channelType,
              channelId: event.channelId,
              channelName: event.channelName,
              messageId: event.messageId,
              seq: event.seq,
              senderId: event.senderId,
              senderName: event.senderName,
              senderUsername: event.senderUsername,
              text: cleanText,
              rawText: event.text,
              mentions: event.mentions ?? [],
              replyToId: event.replyToId ?? null,
              attachments: event.attachments ?? [],
              timestamp: event.createdAt,
            };
            for (const client of liveStreams) {
              try {
                client.sendFrame(frame);
              } catch {
                // ignore broken socket
              }
            }
            await ctx.db
              .query('UPDATE openclaw_bots SET last_seen_at = NOW() WHERE id = $1', [bot.id])
              .catch(() => {});
            const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
            await messaging
              ?.markMessagesRead?.({
                channelId: event.channelId,
                readerId: bot.id,
                readerName: bot.name,
                upToMessageId: event.messageId,
              })
              .catch(() => {});
            await publishBotActivity({
              bot,
              channelId: event.channelId,
              status: 'thinking',
              detail: '正在思考处理中...',
              memberIds: event.memberIds,
            });
            await recordEvent({
              workspaceId: bot.workspace_id,
              botId: bot.id,
              botName: bot.name,
              direction: 'to_openclaw_stream',
              channelId: event.channelId,
              ok: true,
              statusCode: 200,
              latencyMs: 0,
              summary:
                event.channelType === 'direct'
                  ? '已转发单聊消息至在线连接器'
                  : '已转发群聊消息至在线连接器',
            });
          } else if (bot.gateway_url) {
            const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
            await messaging
              ?.markMessagesRead?.({
                channelId: event.channelId,
                readerId: bot.id,
                readerName: bot.name,
                upToMessageId: event.messageId,
              })
              .catch(() => {});
            await publishBotActivity({
              bot,
              channelId: event.channelId,
              status: 'thinking',
              detail: '正在思考处理中...',
              memberIds: event.memberIds,
            });
            await dispatchToDirectGateway(bot, event, cleanText);
          } else {
            await recordEvent({
              workspaceId: bot.workspace_id,
              botId: bot.id,
              botName: bot.name,
              direction: 'unconnected',
              channelId: event.channelId,
              ok: false,
              statusCode: 503,
              latencyMs: 0,
              summary: 'OpenClaw Channel 未在线且未配置直连 Gateway URL',
            });
            if (event.channelType === 'direct') {
              await sendBotMessageCore(bot, {
                channelId: event.channelId,
                text: `⚠️ 当前 OpenClaw 频道尚未建立连接。请在左侧「OpenClaw 频道」中复制配置接入你的 OpenClaw Channel 插件（WebSocket 长连接），或配置 OpenClaw Gateway 地址后即可开始对话。`,
              }).catch(() => {});
            }
          }
        }
      },
    };

    ctx.capabilities.register('cap:chat-bots/v1', chatBotDirectoryCap);

    // ==================== Register cap:openclaw/v1 (HTTP & WS Gateway SPI) ====================

    const verifyBotTokenCore = async (
      rawToken: string,
      options?: { botIdHint?: string | null; recordFailure?: boolean }
    ): Promise<OpenClawTokenVerificationResult> => {
      const token = rawToken.trim();
      if (!token) {
        return {
          ok: false,
          status: 401,
          code: 'missing_token',
          message: '缺少 OpenClaw Bot Token，请在本地配置中填写有效的 botToken',
        };
      }
      const hash = sha256Hex(token);
      const rows = await ctx.db.query<OpenClawBotRow>(
        'SELECT * FROM openclaw_bots WHERE token_hash = $1',
        [hash]
      );
      const bot = rows[0];
      if (bot) {
        if (!bot.enabled) {
          const msg = '该 OpenClaw 机器人已被管理员停用，无法建立连接';
          if (options?.recordFailure) {
            await ctx.db
              .query(
                `UPDATE openclaw_bots
                 SET last_auth_error_code = 'disabled', last_auth_error_message = $1, last_auth_error_at = NOW()
                 WHERE id = $2`,
                [msg, bot.id]
              )
              .catch(() => {});
          }
          return {
            ok: false,
            status: 401,
            code: 'disabled',
            message: msg,
            botId: bot.id,
            botName: bot.name,
          };
        }
        await ctx.db
          .query(
            `UPDATE openclaw_bots
             SET last_seen_at = NOW(),
                 last_auth_error_code = NULL,
                 last_auth_error_message = NULL,
                 last_auth_error_at = NULL
             WHERE id = $1`,
            [bot.id]
          )
          .catch(() => {});
        return {
          ok: true,
          bot: {
            id: bot.id,
            workspaceId: bot.workspace_id,
            name: bot.name,
            handle: bot.handle,
            description: bot.description,
            groupTriggerMode: bot.group_trigger_mode === 'all' ? 'all' : 'mention',
            enabled: Boolean(bot.enabled),
          },
        };
      }

      // Token does not match any active token_hash -> check previous_token_hash or explicit botIdHint
      // so the bot's card in UI immediately shows "Token 失效" instead of misleading "待连接"
      let matchedStaleBot: OpenClawBotRow | undefined;
      const byPrevRows = await ctx.db.query<OpenClawBotRow>(
        'SELECT * FROM openclaw_bots WHERE previous_token_hash = $1 LIMIT 1',
        [hash]
      );
      matchedStaleBot = byPrevRows[0];
      if (!matchedStaleBot && options?.botIdHint?.trim()) {
        const byHintRows = await ctx.db.query<OpenClawBotRow>(
          'SELECT * FROM openclaw_bots WHERE id = $1 LIMIT 1',
          [options.botIdHint.trim()]
        );
        matchedStaleBot = byHintRows[0];
      }

      const invalidMsg = 'Token 失效或已重置 (HTTP 401 invalid_token)，请在 NebulaLoom 重置或复制最新 Token 更新本地配置';
      if (matchedStaleBot && options?.recordFailure) {
        await ctx.db
          .query(
            `UPDATE openclaw_bots
             SET last_auth_error_code = 'invalid_token',
                 last_auth_error_message = $1,
                 last_auth_error_at = NOW()
             WHERE id = $2`,
            [invalidMsg, matchedStaleBot.id]
          )
          .catch(() => {});
        const targets = resolveBotEventTargets(matchedStaleBot);
        ctx.events.publish(
          'openclaw.bot.status',
          {
            botId: matchedStaleBot.id,
            online: false,
            connectionState: 'token_invalid',
            authErrorCode: 'invalid_token',
          },
          targets,
          matchedStaleBot.workspace_id
        );
      }

      return {
        ok: false,
        status: 401,
        code: 'invalid_token',
        message: invalidMsg,
        ...(matchedStaleBot ? { botId: matchedStaleBot.id, botName: matchedStaleBot.name } : {}),
      };
    };

    const openclawChannelCap: OpenClawChannelCapabilityV1 = {
      verifyBotToken: verifyBotTokenCore,

      authenticateBotToken: async (rawToken: string) => {
        const res = await verifyBotTokenCore(rawToken, { recordFailure: false });
        return res.ok ? res.bot : null;
      },

      attachChannelStream: (botId, sendFrame, closeConnection) => {
        let set = streamClients.get(botId);
        if (!set) {
          set = new Set();
          streamClients.set(botId, set);
        }
        const entry: StreamClientEntry = { sendFrame, close: closeConnection };
        set.add(entry);
        void ctx.db
          .query(
            `UPDATE openclaw_bots
             SET last_seen_at = NOW(),
                 last_auth_error_code = NULL,
                 last_auth_error_message = NULL,
                 last_auth_error_at = NULL
             WHERE id = $1`,
            [botId]
          )
          .catch(() => {});
        ctx.events.publish('openclaw.bot.status', {
          botId,
          online: true,
          connectionState: 'connected',
          streamConnections: set.size,
        });

        return () => {
          const cur = streamClients.get(botId);
          if (!cur) return;
          cur.delete(entry);
          if (cur.size === 0) streamClients.delete(botId);
          ctx.events.publish('openclaw.bot.status', {
            botId,
            online: (streamClients.get(botId)?.size ?? 0) > 0,
            streamConnections: streamClients.get(botId)?.size ?? 0,
          });
        };
      },

      reportBotStatus: async (botId, input) => {
        const channelId = String(input.channelId ?? '').trim();
        if (!channelId) return;
        const rows = await ctx.db.query<OpenClawBotRow>(
          'SELECT * FROM openclaw_bots WHERE id = $1 AND enabled = TRUE',
          [botId]
        );
        const bot = rows[0];
        if (!bot) return;
        const allowed: OpenClawBotActivityStatus[] = ['thinking', 'processing', 'done', 'idle', 'error'];
        const status: OpenClawBotActivityStatus = allowed.includes(input.status)
          ? input.status
          : 'thinking';
        await publishBotActivity({
          bot,
          channelId,
          status,
          detail: input.detail ? String(input.detail).slice(0, 120) : undefined,
        });
      },

      sendBotMessage: async (botId, input) => {
        const rows = await ctx.db.query<OpenClawBotRow>(
          'SELECT * FROM openclaw_bots WHERE id = $1 AND enabled = TRUE',
          [botId]
        );
        const bot = rows[0];
        if (!bot) {
          const err = new Error('OpenClaw 机器人不存在或已停用') as Error & { statusCode?: number };
          err.statusCode = 404;
          throw err;
        }
        return sendBotMessageCore(bot, input);
      },

      listBotChannels: async (botId) => {
        const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        if (!messaging) return [];
        return messaging.listChannelsForUser(botId);
      },

      openDirectWithUser: async (botId, targetUserIdOrUsername) => {
        const rows = await ctx.db.query<OpenClawBotRow>(
          'SELECT * FROM openclaw_bots WHERE id = $1 AND enabled = TRUE',
          [botId]
        );
        const bot = rows[0];
        if (!bot) throw new Error('OpenClaw 机器人不存在或已停用');
        const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        if (!messaging?.createDirectChannel) {
          throw new Error('official.im 插件未启用或不支持创建单聊');
        }
        const dir = ctx.identity.getDirectoryProvider();
        let targetUser = await dir.getUserById(targetUserIdOrUsername).catch(() => null);
        if (!targetUser) {
          const all = await dir.listUsers(bot.workspace_id).catch(() => []);
          targetUser =
            all.find(
              (u) =>
                u.username.toLowerCase() === targetUserIdOrUsername.toLowerCase() ||
                u.displayName === targetUserIdOrUsername
            ) ?? null;
        }
        if (!targetUser) {
          throw new Error(`未找到目标用户 "${targetUserIdOrUsername}"`);
        }
        return messaging.createDirectChannel({
          userAId: bot.id,
          userBId: targetUser.id,
          workspaceId: bot.workspace_id,
        });
      },
    };

    ctx.capabilities.register('cap:openclaw/v1', openclawChannelCap);

    // ==================== Management Actions ====================

    ctx.actions.register('list_bots', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'openclaw.read');
      const canManage = isWorkspaceBotAdmin(principal);
      const canCreate = canCreatePersonalBot(principal);
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      const dir = ctx.identity.getDirectoryProvider();
      const [viewerChannels, wsUsers, allBotRows] = await Promise.all([
        messaging
          ? messaging.listChannelsForUser(principal.id, principal.workspaceId).catch(() => [])
          : Promise.resolve([]),
        dir.listUsers(principal.workspaceId).catch(() => []),
        ctx.db.query<OpenClawBotRow>(
          'SELECT * FROM openclaw_bots WHERE workspace_id = $1 ORDER BY created_at DESC',
          [principal.workspaceId]
        ),
      ]);
      const accessibleChannelIds = new Set(viewerChannels.map((c) => c.id));
      const ownerNameMap = new Map<string, string>();
      for (const u of wsUsers) {
        ownerNameMap.set(u.id, u.displayName || u.username);
      }

      const visibleBotRows = allBotRows.filter((b) => canAccessBot(b, principal));
      const manageableBotIds = new Set(
        visibleBotRows.filter((b) => canManageBot(b, principal)).map((b) => b.id)
      );

      const eventRows =
        manageableBotIds.size > 0
          ? await ctx.db.query<OpenClawEventRow>(
              'SELECT * FROM openclaw_events WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 80',
              [principal.workspaceId]
            )
          : [];

      const bots = await Promise.all(
        visibleBotRows.map((b) => serializeBot(b, principal, accessibleChannelIds, ownerNameMap))
      );

      // Privacy rule:
      //  - Only bot owners / workspace-bot managers see bridge telemetry for bots they manage.
      //  - Even then, events are filtered to channels the viewer belongs to (never other members' private DMs),
      //    and all legacy summaries containing message content are redacted on read.
      const events = eventRows
        .filter(
          (e) =>
            manageableBotIds.has(e.bot_id) &&
            (!e.channel_id || accessibleChannelIds.has(e.channel_id))
        )
        .slice(0, 30)
        .map((e) => ({
          id: e.id,
          botId: e.bot_id,
          botName: e.bot_name,
          direction: e.direction,
          channelId: e.channel_id,
          ok: Boolean(e.ok),
          statusCode: Number(e.status_code),
          latencyMs: Number(e.latency_ms),
          summary: sanitizeBridgeSummary(e),
          createdAt: typeof e.created_at === 'string' ? e.created_at : e.created_at.toISOString(),
        }));

      return {
        bots,
        events,
        canManage,
        canCreate,
      };
    });

    ctx.actions.register('create_bot', async (payload, { principal }) => {
      if (!canCreatePersonalBot(principal)) {
        ctx.security.assertPermission(principal, 'openclaw.create');
      }
      const name = String(payload.name ?? '').trim();
      if (!name) throw new Error('机器人名称不能为空');
      const handle = slugifyHandle(String(payload.handle ?? name));
      const description = String(payload.description ?? '').trim();
      const groupTriggerMode: 'mention' | 'all' =
        payload.groupTriggerMode === 'all' ? 'all' : 'mention';
      const visibility = normalizeVisibility(payload.visibility, 'private');
      const sharedUserIds =
        visibility === 'shared'
          ? parseUserIdList(payload.sharedUserIds).filter((uid) => uid !== principal.id)
          : [];
      // "Shared = can DM": shared/workspace bots default to 'shared' (never 'managers');
      // private bots default to 'owner_only'.
      const defaultDmPolicy: ChatBotDmPolicy = visibility === 'private' ? 'owner_only' : 'shared';
      const dmPolicy = normalizeDmPolicy(payload.dmPolicy, defaultDmPolicy);
      const dmAllowUserIds =
        dmPolicy === 'allowlist' || dmPolicy === 'managers'
          ? parseUserIdList(payload.dmAllowUserIds).filter((uid) => uid !== principal.id)
          : [];
      const allowPrivateGateway = payload.allowPrivateGateway !== false;
      const rawGatewayUrl = String(payload.gatewayUrl ?? '').trim();
      const gatewayUrl = rawGatewayUrl
        ? assertGatewayUrlSafe(rawGatewayUrl, allowPrivateGateway)
        : null;
      const gatewayAgentId = String(payload.gatewayAgentId ?? 'main').trim() || 'main';
      const gatewayProtocol: 'auto' | 'openai-chat' | 'hooks-agent' =
        payload.gatewayProtocol === 'openai-chat' || payload.gatewayProtocol === 'hooks-agent'
          ? payload.gatewayProtocol
          : 'auto';
      const gatewayToken = String(payload.gatewayToken ?? '').trim();

      const id = `bot_ocl_${randomUUID().slice(0, 8)}`;
      const rawToken = `ocl_${generateSecureToken(24)}`;
      const tokenHash = sha256Hex(rawToken);
      const tokenPreview = `${rawToken.slice(0, 10)}…${rawToken.slice(-4)}`;

      const rows = await ctx.db.query<OpenClawBotRow>(
        `INSERT INTO openclaw_bots
         (id, workspace_id, name, handle, description, token_hash, token_preview, group_trigger_mode, gateway_url, gateway_agent_id, gateway_protocol, allow_private_gateway, visibility, shared_user_ids_json, dm_policy, dm_allow_user_ids_json, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         RETURNING *`,
        [
          id,
          principal.workspaceId,
          name,
          handle,
          description,
          tokenHash,
          tokenPreview,
          groupTriggerMode,
          gatewayUrl,
          gatewayAgentId,
          gatewayProtocol,
          allowPrivateGateway,
          visibility,
          JSON.stringify(sharedUserIds),
          dmPolicy,
          JSON.stringify(dmAllowUserIds),
          principal.id,
        ]
      );
      if (gatewayToken) {
        await ctx.secrets.set(`gw_token:${id}`, gatewayToken);
      }

      // Optionally join initial groups right away (only groups the creator belongs to)
      const initialGroupIds = Array.isArray(payload.groupIds)
        ? payload.groupIds.map(String).filter(Boolean)
        : [];
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      if (messaging?.addMembersToChannel && initialGroupIds.length > 0) {
        const myChannels = await messaging
          .listChannelsForUser(principal.id, principal.workspaceId)
          .catch(() => []);
        const myChannelSet = new Set(myChannels.map((c) => c.id));
        for (const gid of initialGroupIds) {
          if (!myChannelSet.has(gid)) continue;
          await messaging
            .addMembersToChannel({
              channelId: gid,
              memberIds: [id],
              actorName: principal.displayName,
            })
            .catch(() => {});
        }
      }

      await ctx.security.audit({
        principal,
        action: 'openclaw.bot.create',
        resource: id,
        decision: 'allow',
        metadata: {
          name,
          handle,
          groupTriggerMode,
          visibility,
          dmPolicy,
          hasGatewayUrl: Boolean(gatewayUrl),
        },
      });

      const createdRow = rows[0]!;
      const ownerNameMap = new Map([[principal.id, principal.displayName]]);
      const bot = await serializeBot(createdRow, principal, undefined, ownerNameMap);
      ctx.events.publish(
        'openclaw.bot.changed',
        { action: 'create', botId: id },
        resolveBotEventTargets(createdRow),
        principal.workspaceId
      );
      return { bot, botToken: rawToken };
    });

    ctx.actions.register('update_bot', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'openclaw.read');
      const botId = String(payload.botId ?? '').trim();
      const existingRows = await ctx.db.query<OpenClawBotRow>(
        'SELECT * FROM openclaw_bots WHERE id = $1 AND workspace_id = $2',
        [botId, principal.workspaceId]
      );
      const cur = existingRows[0];
      if (!cur) throw new Error('OpenClaw 机器人不存在');
      if (!canManageBot(cur, principal)) {
        const err = new Error('仅该机器人的所有者或全员共享机器人管理员可修改配置');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const name = payload.name !== undefined ? String(payload.name).trim() || cur.name : cur.name;
      const handle =
        payload.handle !== undefined ? slugifyHandle(String(payload.handle)) : cur.handle;
      const description =
        payload.description !== undefined ? String(payload.description).trim() : cur.description;
      const groupTriggerMode: 'mention' | 'all' =
        payload.groupTriggerMode === 'all'
          ? 'all'
          : payload.groupTriggerMode === 'mention'
            ? 'mention'
            : cur.group_trigger_mode;
      const curVisibility = normalizeVisibility(cur.visibility, 'workspace');
      const curDmPolicy = normalizeDmPolicy(cur.dm_policy, 'shared');
      const visibility =
        payload.visibility !== undefined
          ? normalizeVisibility(payload.visibility, curVisibility)
          : curVisibility;
      const sharedUserIds =
        payload.sharedUserIds !== undefined
          ? parseUserIdList(payload.sharedUserIds).filter((uid) => uid !== cur.created_by)
          : parseUserIdList(cur.shared_user_ids_json);
      // When upgrading visibility to shared/workspace without an explicit dmPolicy,
      // automatically promote owner_only/managers -> 'shared' so shared members can DM right away.
      const autoPromotedDmPolicy: ChatBotDmPolicy =
        visibility !== 'private' &&
        curVisibility === 'private' &&
        (curDmPolicy === 'owner_only' || curDmPolicy === 'managers')
          ? 'shared'
          : curDmPolicy;
      const dmPolicy =
        payload.dmPolicy !== undefined
          ? normalizeDmPolicy(payload.dmPolicy, 'shared')
          : autoPromotedDmPolicy;
      const dmAllowUserIds =
        payload.dmAllowUserIds !== undefined
          ? parseUserIdList(payload.dmAllowUserIds).filter((uid) => uid !== cur.created_by)
          : parseUserIdList(cur.dm_allow_user_ids_json);
      const allowPrivateGateway =
        typeof payload.allowPrivateGateway === 'boolean'
          ? payload.allowPrivateGateway
          : Boolean(cur.allow_private_gateway);
      const rawGatewayUrl =
        payload.gatewayUrl !== undefined ? String(payload.gatewayUrl).trim() : (cur.gateway_url ?? '');
      const gatewayUrl = rawGatewayUrl
        ? assertGatewayUrlSafe(rawGatewayUrl, allowPrivateGateway)
        : null;
      const gatewayAgentId =
        payload.gatewayAgentId !== undefined
          ? String(payload.gatewayAgentId).trim() || 'main'
          : cur.gateway_agent_id;
      const gatewayProtocol: 'auto' | 'openai-chat' | 'hooks-agent' =
        payload.gatewayProtocol === 'openai-chat' ||
        payload.gatewayProtocol === 'hooks-agent' ||
        payload.gatewayProtocol === 'auto'
          ? payload.gatewayProtocol
          : cur.gateway_protocol;
      const enabled = typeof payload.enabled === 'boolean' ? payload.enabled : Boolean(cur.enabled);

      const updatedRows = await ctx.db.query<OpenClawBotRow>(
        `UPDATE openclaw_bots
         SET name = $1, handle = $2, description = $3, group_trigger_mode = $4,
             gateway_url = $5, gateway_agent_id = $6, gateway_protocol = $7,
             allow_private_gateway = $8, enabled = $9,
             visibility = $10, shared_user_ids_json = $11, dm_policy = $12, dm_allow_user_ids_json = $13
         WHERE id = $14 RETURNING *`,
        [
          name,
          handle,
          description,
          groupTriggerMode,
          gatewayUrl,
          gatewayAgentId,
          gatewayProtocol,
          allowPrivateGateway,
          enabled,
          visibility,
          JSON.stringify(sharedUserIds),
          dmPolicy,
          JSON.stringify(dmAllowUserIds),
          botId,
        ]
      );
      if (typeof payload.gatewayToken === 'string' && payload.gatewayToken.trim()) {
        await ctx.secrets.set(`gw_token:${botId}`, payload.gatewayToken.trim());
      }
      await ctx.security.audit({
        principal,
        action: 'openclaw.bot.update',
        resource: botId,
        decision: 'allow',
        metadata: {
          name,
          groupTriggerMode,
          visibility,
          dmPolicy,
          enabled,
          hasGatewayUrl: Boolean(gatewayUrl),
        },
      });
      let updated = updatedRows[0]!;
      if (!enabled && cur.enabled) {
        disconnectBotStreams(botId, 4403, 'disabled');
      } else if (enabled && !cur.enabled && cur.last_auth_error_code === 'disabled') {
        const cleared = await ctx.db
          .query<OpenClawBotRow>(
            `UPDATE openclaw_bots
             SET last_auth_error_code = NULL, last_auth_error_message = NULL, last_auth_error_at = NULL
             WHERE id = $1 RETURNING *`,
            [botId]
          )
          .catch(() => []);
        if (cleared[0]) updated = cleared[0];
      }
      const bot = await serializeBot(updated, principal);
      const prevTargets = resolveBotEventTargets(cur);
      const nextTargets = resolveBotEventTargets(updated);
      const combinedTargets =
        prevTargets === undefined || nextTargets === undefined
          ? undefined
          : Array.from(new Set([...prevTargets, ...nextTargets]));
      ctx.events.publish(
        'openclaw.bot.changed',
        { action: 'update', botId },
        combinedTargets,
        principal.workspaceId
      );
      return { bot };
    });

    ctx.actions.register('rotate_token', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'openclaw.read');
      const botId = String(payload.botId ?? '').trim();
      const existing = await ctx.db.query<OpenClawBotRow>(
        'SELECT * FROM openclaw_bots WHERE id = $1 AND workspace_id = $2',
        [botId, principal.workspaceId]
      );
      const cur = existing[0];
      if (!cur) throw new Error('OpenClaw 机器人不存在');
      if (!canManageBot(cur, principal)) {
        const err = new Error('仅该机器人的所有者或管理员可重置 Token');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const rawToken = `ocl_${generateSecureToken(24)}`;
      const tokenHash = sha256Hex(rawToken);
      const tokenPreview = `${rawToken.slice(0, 10)}…${rawToken.slice(-4)}`;
      const hadLiveOrPastConn = isBotStreamOnline(botId) || Boolean(cur.last_seen_at);
      const rotatedNotice = hadLiveOrPastConn
        ? 'Token 已重置，旧 Token 已失效，请更新本地 OpenClaw 配置中的 botToken'
        : null;
      const rows = await ctx.db.query<OpenClawBotRow>(
        `UPDATE openclaw_bots
         SET previous_token_hash = token_hash,
             token_hash = $1,
             token_preview = $2,
             last_auth_error_code = $3,
             last_auth_error_message = $4,
             last_auth_error_at = $5
         WHERE id = $6 AND workspace_id = $7 RETURNING *`,
        [
          tokenHash,
          tokenPreview,
          hadLiveOrPastConn ? 'invalid_token' : null,
          rotatedNotice,
          hadLiveOrPastConn ? new Date().toISOString() : null,
          botId,
          principal.workspaceId,
        ]
      );
      if (!rows[0]) throw new Error('OpenClaw 机器人不存在');
      disconnectBotStreams(botId, 4401, 'token_rotated');
      await ctx.security.audit({
        principal,
        action: 'openclaw.bot.rotate_token',
        resource: botId,
        decision: 'allow',
      });
      const targets = resolveBotEventTargets(rows[0]);
      ctx.events.publish(
        'openclaw.bot.status',
        {
          botId,
          online: false,
          connectionState: hadLiveOrPastConn ? 'token_invalid' : 'pending',
        },
        targets,
        principal.workspaceId
      );
      return { bot: await serializeBot(rows[0], principal), botToken: rawToken };
    });

    ctx.actions.register('delete_bot', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'openclaw.read');
      const botId = String(payload.botId ?? '').trim();
      const existing = await ctx.db.query<OpenClawBotRow>(
        'SELECT * FROM openclaw_bots WHERE id = $1 AND workspace_id = $2',
        [botId, principal.workspaceId]
      );
      const cur = existing[0];
      if (!cur) return { ok: true };
      if (!canManageBot(cur, principal)) {
        const err = new Error('仅该机器人的所有者或管理员可删除此机器人');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      await ctx.db.query('DELETE FROM openclaw_bots WHERE id = $1 AND workspace_id = $2', [
        botId,
        principal.workspaceId,
      ]);
      disconnectBotStreams(botId, 4401, 'bot_deleted');
      await ctx.secrets.delete(`gw_token:${botId}`).catch(() => {});
      await ctx.security.audit({
        principal,
        action: 'openclaw.bot.delete',
        resource: botId,
        decision: 'allow',
      });
      ctx.events.publish(
        'openclaw.bot.changed',
        { action: 'delete', botId },
        resolveBotEventTargets(cur),
        principal.workspaceId
      );
      return { ok: true };
    });

    ctx.actions.register('join_group', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'openclaw.read');
      const botId = String(payload.botId ?? '').trim();
      const channelId = String(payload.channelId ?? '').trim();
      if (!botId || !channelId) throw new Error('缺少 botId 或 channelId');
      const rows = await ctx.db.query<OpenClawBotRow>(
        'SELECT * FROM openclaw_bots WHERE id = $1 AND workspace_id = $2',
        [botId, principal.workspaceId]
      );
      const bot = rows[0];
      if (!bot) throw new Error('OpenClaw 机器人不存在');
      if (!canAccessBot(bot, principal)) {
        const err = new Error('该 OpenClaw 机器人未对你共享，无法拉入群聊');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      if (!messaging?.addMembersToChannel) {
        throw new Error('official.im 插件未启用');
      }
      const myChannels = await messaging
        .listChannelsForUser(principal.id, principal.workspaceId)
        .catch(() => []);
      if (!myChannels.some((c) => c.id === channelId)) {
        const err = new Error('你不在该群聊中，无权将机器人拉入此群');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const channel = await messaging.addMembersToChannel({
        channelId,
        memberIds: [botId],
        actorName: principal.displayName,
      });
      return { ok: true, channel };
    });

    ctx.actions.register('leave_group', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'openclaw.read');
      const botId = String(payload.botId ?? '').trim();
      const channelId = String(payload.channelId ?? '').trim();
      if (!botId || !channelId) throw new Error('缺少 botId 或 channelId');
      const rows = await ctx.db.query<OpenClawBotRow>(
        'SELECT * FROM openclaw_bots WHERE id = $1 AND workspace_id = $2',
        [botId, principal.workspaceId]
      );
      const bot = rows[0];
      if (!bot) throw new Error('OpenClaw 机器人不存在');
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      if (!messaging?.removeMemberFromChannel) {
        throw new Error('official.im 插件未启用');
      }
      if (!canManageBot(bot, principal)) {
        const myChannels = await messaging
          .listChannelsForUser(principal.id, principal.workspaceId)
          .catch(() => []);
        if (!myChannels.some((c) => c.id === channelId)) {
          const err = new Error('无权将机器人移出你未加入的群聊');
          err.name = 'PermissionDeniedError';
          throw err;
        }
      }
      const channel = await messaging.removeMemberFromChannel({
        channelId,
        memberId: botId,
        actorName: principal.displayName,
      });
      return { ok: true, channel };
    });

    ctx.actions.register('open_dm', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'openclaw.read');
      const botId = String(payload.botId ?? '').trim();
      const rows = await ctx.db.query<OpenClawBotRow>(
        'SELECT * FROM openclaw_bots WHERE id = $1 AND workspace_id = $2',
        [botId, principal.workspaceId]
      );
      const bot = rows[0];
      if (!bot) throw new Error('OpenClaw 机器人不存在');
      const dmCheck = evaluateDmAccess(bot, principal);
      if (!dmCheck.allowed) {
        const err = new Error(dmCheck.reason ?? '无权与该 OpenClaw 机器人单聊');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      if (!messaging?.createDirectChannel) {
        throw new Error('official.im 插件未启用');
      }
      const channel = await messaging.createDirectChannel({
        userAId: principal.id,
        userBId: botId,
        workspaceId: principal.workspaceId,
      });
      return { channel };
    });

    ctx.tools.register('list_openclaw_bots', async (_args, { principal }) =>
      ctx.actions.invoke(ctx.pluginId, 'list_bots', {}, principal)
    );
  },

  async exportData(ctx) {
    const [bots, events] = await Promise.all([
      ctx.db.query(
        'SELECT id, workspace_id, name, handle, description, group_trigger_mode, gateway_url, gateway_agent_id, enabled, message_count, created_at FROM openclaw_bots ORDER BY created_at ASC'
      ),
      ctx.db.query('SELECT * FROM openclaw_events ORDER BY created_at DESC LIMIT 200'),
    ]);
    return { bots, events };
  },
});
