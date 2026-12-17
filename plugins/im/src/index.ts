import { createHash, randomUUID } from 'node:crypto';
import {
  formatUserHandle,
  GLOBAL_WORKSPACE_ID,
  InteractiveCardSchema,
  parseUserHandle,
  type ChatBotDescriptor,
  type ChatBotDirectoryCapabilityV1,
  type ContactsCapabilityV1,
  type FederationCapabilityV1,
  type InteractiveCard,
  type MessagingCapabilityV1,
} from '@nebulaloom/protocol';
import { definePlugin } from '@nebulaloom/sdk';

const DEFAULT_WS = 'ws_default';
const DEFAULT_GENERAL_CHANNEL = 'chn_general';

function generalChannelIdFor(workspaceId: string): string {
  return !workspaceId || workspaceId === DEFAULT_WS
    ? DEFAULT_GENERAL_CHANNEL
    : `chn_general_${workspaceId}`;
}

interface ChannelRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  type: 'direct' | 'group';
  name: string;
  members_json: string;
  scope?: string | null;
  is_external?: boolean | null;
  host_domain?: string | null;
  external_domains_json?: string | null;
  remote_channel_id?: string | null;
  pinned_message_id?: string | null;
  created_by: string;
  created_at: Date | string;
}

export interface ChatAttachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  kind: 'image' | 'video' | 'audio' | 'pdf' | 'file';
}

export interface ChatReactionUser {
  userId: string;
  displayName: string;
}

interface ImSettingsRow extends Record<string, unknown> {
  workspace_id: string;
  read_receipts_enabled: boolean;
  show_group_read_detail: boolean;
  updated_by: string | null;
  updated_at: Date | string;
}

interface MessageReadRow extends Record<string, unknown> {
  message_id: string;
  channel_id: string;
  user_id: string;
  user_name: string;
  read_at: Date | string;
}

interface MessageRow extends Record<string, unknown> {
  id: string;
  seq: number;
  channel_id: string;
  sender_id: string;
  sender_name: string;
  msg_type: 'text' | 'card';
  text_content: string | null;
  card_id: string | null;
  card_json: string | null;
  attachments_json?: string | null;
  reply_to_id?: string | null;
  reactions_json?: string | null;
  recalled?: boolean | null;
  mentions_json?: string | null;
  client_msg_id?: string | null;
  delivery_state?: string | null;
  delivery_error?: string | null;
  delivery_error_code?: string | null;
  created_at: Date | string;
}

function inferAttachmentKind(mimeType: string, filename: string): ChatAttachment['kind'] {
  const m = mimeType.toLowerCase();
  const f = filename.toLowerCase();
  if (m.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/.test(f)) return 'image';
  if (m.startsWith('video/') || /\.(mp4|webm|mov|m4v|ogv)$/.test(f)) return 'video';
  if (m.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|oga|aac|flac|opus)$/.test(f)) return 'audio';
  if (m === 'application/pdf' || f.endsWith('.pdf')) return 'pdf';
  return 'file';
}

function summarizeMessagePreview(r: MessageRow): string {
  if (r.recalled) return `${r.sender_name} 撤回了一条消息`;
  if (r.msg_type === 'card' && r.card_json) {
    try {
      const card = JSON.parse(r.card_json) as InteractiveCard;
      return `[卡片] ${card.header?.title ?? '交互卡片'}`;
    } catch {
      return '[交互卡片]';
    }
  }
  if (r.attachments_json) {
    try {
      const atts = JSON.parse(r.attachments_json) as ChatAttachment[];
      if (atts.length > 0) {
        const first = atts[0]!;
        const tag =
          first.kind === 'image'
            ? '[图片]'
            : first.kind === 'video'
              ? '[视频]'
              : first.kind === 'audio'
                ? '[语音/音频]'
                : '[文件]';
        const suffix = (r.text_content ?? '').trim() || first.filename;
        return `${tag} ${suffix}`.slice(0, 80);
      }
    } catch {
      // fallback
    }
  }
  return (r.text_content ?? '').trim().slice(0, 80);
}

export const imPlugin = definePlugin({
  manifest: {
    id: 'official.im',
    name: '团队即时通讯（IM）',
    version: '1.0.0',
    description:
      '支持单聊、建群、增量消息同步与 A2UI 交互卡片；提供 cap:messaging/v1 能力接口与 UI 扩展插槽，让审批、音视频、网盘等插件无缝融入聊天流。',
    author: 'NebulaLoom Official',
    category: 'communication',
    runtime: 'sandbox-worker',
    pricing: { model: 'free', licenseCheck: 'none' },
    provides: [
      {
        capability: 'cap:messaging/v1',
        description: '标准即时通讯能力（单聊/群聊文本消息与 A2UI 交互卡片推送/更新）',
      },
    ],
    consumes: [{ capability: 'cap:chat-bots/v1', required: false }],
    permissions: {
      declare: [
        {
          key: 'im.chat.read',
          name: '查看会话与聊天记录',
          defaultRoles: ['admin', 'manager', 'member', 'intern'],
          riskLevel: 'read',
        },
        {
          key: 'im.message.send',
          name: '发送聊天消息',
          defaultRoles: ['admin', 'manager', 'member', 'intern'],
          riskLevel: 'write',
        },
        {
          key: 'im.group.create',
          name: '创建团队群聊',
          defaultRoles: ['admin', 'manager', 'member'],
          riskLevel: 'write',
        },
        {
          key: 'im.settings.manage',
          name: '配置消息已读/未读回执策略',
          defaultRoles: ['owner', 'admin'],
          riskLevel: 'critical',
        },
      ],
      request: [],
    },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        {
          id: 'im-workspace',
          label: '团队消息',
          icon: 'message-square',
          route: '/im',
          order: 10,
          requiredPermission: 'im.chat.read',
        },
      ],
      exposeSlots: ['im.header.actions', 'im.composer.tools', 'im.sidebar.footer'],
      injectSlots: [],
    },
    hooks: {
      expose: ['im.message.beforeSend'],
      subscribe: [],
    },
    ai: {
      tools: [
        {
          name: 'list_channels',
          description: '列出当前用户所在的单聊与群聊会话',
          riskLevel: 'read',
          requiredPermission: 'im.chat.read',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'send_message',
          description: '在指定群聊或默认全员群发送文本消息',
          riskLevel: 'write',
          requiredPermission: 'im.message.send',
          inputSchema: {
            type: 'object',
            properties: {
              channelId: { type: 'string', description: '目标会话ID（不填则发往默认协同群）' },
              text: { type: 'string', description: '消息正文' },
            },
            required: ['text'],
          },
        },
      ],
    },
  },

  async setup(ctx) {
    await ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS channels (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        type TEXT NOT NULL,
        name TEXT NOT NULL,
        members_json TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        seq SERIAL NOT NULL,
        channel_id TEXT NOT NULL,
        sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        msg_type TEXT NOT NULL,
        text_content TEXT,
        card_id TEXT,
        card_json TEXT,
        attachments_json TEXT,
        reply_to_id TEXT,
        reactions_json TEXT,
        recalled BOOLEAN NOT NULL DEFAULT FALSE,
        mentions_json TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachments_json TEXT;
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to_id TEXT;
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS reactions_json TEXT;
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS recalled BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS mentions_json TEXT;
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS client_msg_id TEXT;
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS delivery_state TEXT NOT NULL DEFAULT 'server_accepted';
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS delivery_error TEXT;
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS delivery_error_code TEXT;
      ALTER TABLE messages ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
      CREATE INDEX IF NOT EXISTS idx_messages_ch_updated ON messages (channel_id, updated_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_ch_sender_cid ON messages (channel_id, sender_id, client_msg_id) WHERE client_msg_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS channel_user_prefs (
        channel_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        muted BOOLEAN NOT NULL DEFAULT FALSE,
        muted_until TIMESTAMPTZ,
        pinned BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (channel_id, user_id)
      );
      ALTER TABLE channel_user_prefs ADD COLUMN IF NOT EXISTS pinned BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE channels ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT 'workspace';
      ALTER TABLE channels ADD COLUMN IF NOT EXISTS is_external BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE channels ADD COLUMN IF NOT EXISTS host_domain TEXT NOT NULL DEFAULT '';
      ALTER TABLE channels ADD COLUMN IF NOT EXISTS external_domains_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE channels ADD COLUMN IF NOT EXISTS remote_channel_id TEXT;
      ALTER TABLE channels ADD COLUMN IF NOT EXISTS pinned_message_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_messages_ch_seq ON messages (channel_id, seq DESC);

      CREATE TABLE IF NOT EXISTS im_settings (
        workspace_id TEXT PRIMARY KEY,
        read_receipts_enabled BOOLEAN NOT NULL DEFAULT TRUE,
        show_group_read_detail BOOLEAN NOT NULL DEFAULT TRUE,
        updated_by TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS message_reads (
        message_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        user_name TEXT NOT NULL DEFAULT '',
        read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (message_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_message_reads_channel_user ON message_reads(channel_id, user_id);
      CREATE INDEX IF NOT EXISTS idx_message_reads_message ON message_reads(message_id);
    `);

    const getImSettings = async (workspaceId: string) => {
      const rows = await ctx.db.query<ImSettingsRow>(
        'SELECT * FROM im_settings WHERE workspace_id = $1',
        [workspaceId]
      );
      const row = rows[0];
      return {
        readReceiptsEnabled: row ? Boolean(row.read_receipts_enabled) : true,
        showGroupReadDetail: row ? Boolean(row.show_group_read_detail) : true,
        updatedBy: row?.updated_by ?? null,
        updatedAt: row?.updated_at
          ? typeof row.updated_at === 'string'
            ? row.updated_at
            : row.updated_at.toISOString()
          : null,
      };
    };

    const canManageImSettings = (principal: Parameters<typeof ctx.security.assertPermission>[0]) =>
      principal.permissions.includes('*') ||
      ctx.security.checkPermission(principal, 'im.settings.manage').allowed ||
      ctx.security.checkPermission(principal, 'core.plugins.manage').allowed;

    const ensureWorkspaceGeneralChannel = async (workspaceId: string): Promise<string> => {
      const wsId = workspaceId || DEFAULT_WS;
      const chId = generalChannelIdFor(wsId);
      const existingCh = await ctx.db.query<{ id: string }>('SELECT id FROM channels WHERE id = $1', [
        chId,
      ]);
      if (existingCh.length === 0) {
        await ctx.db.query(
          `INSERT INTO channels (id, workspace_id, type, name, members_json, created_by, scope)
           VALUES ($1, $2, 'group', '全员协同大厅', '["*"]', 'system', 'workspace')
           ON CONFLICT (id) DO NOTHING`,
          [chId, wsId]
        );
        const welcomeId = wsId === DEFAULT_WS ? 'msg_welcome' : `msg_welcome_${wsId}`;
        await ctx.db.query(
          `INSERT INTO messages (id, channel_id, sender_id, sender_name, msg_type, text_content)
           VALUES ($1, $2, 'system', 'NebulaLoom 系统', 'text', $3)
           ON CONFLICT (id) DO NOTHING`,
          [
            welcomeId,
            chId,
            '欢迎使用 NebulaLoom 团队消息！你可以在这里单聊、建群，点击下方扩展插槽直接发起群内交互审批卡片，或调用 AI 助手协同办公。',
          ]
        );
      }
      return chId;
    };

    // Ensure default general collaboration group exists
    await ensureWorkspaceGeneralChannel(DEFAULT_WS);

    const getChatBotCap = () =>
      ctx.capabilities.get<ChatBotDirectoryCapabilityV1>('cap:chat-bots/v1');

    const resolveSenderName = async (senderId: string): Promise<string> => {
      if (senderId === 'system') return '系统通知';
      const user = await ctx.identity.getDirectoryProvider().getUserById(senderId);
      if (user?.displayName) return user.displayName;
      const bot = await getChatBotCap()?.getBotById(senderId).catch(() => null);
      if (bot?.name) return bot.name;
      return senderId;
    };

    const getChannelRouting = async (
      channelId: string
    ): Promise<{ targetUsers: string[] | undefined; workspaceId: string | undefined }> => {
      const rows = await ctx.db.query<Pick<ChannelRow, 'members_json' | 'workspace_id'>>(
        'SELECT members_json, workspace_id FROM channels WHERE id = $1',
        [channelId]
      );
      const row = rows[0];
      if (!row) return { targetUsers: undefined, workspaceId: undefined };
      try {
        const members = JSON.parse(row.members_json) as string[];
        return {
          targetUsers: members.includes('*') ? undefined : members,
          workspaceId: row.workspace_id,
        };
      } catch {
        return { targetUsers: undefined, workspaceId: row.workspace_id };
      }
    };

    const getChannelTargetUsers = async (channelId: string): Promise<string[] | undefined> => {
      const r = await getChannelRouting(channelId);
      return r.targetUsers;
    };

    const assertChannelAccess = async (
      channelId: string,
      principal: { id: string; workspaceId: string; permissions: string[]; isExternal?: boolean }
    ): Promise<ChannelRow | null> => {
      const rows = await ctx.db.query<ChannelRow>('SELECT * FROM channels WHERE id = $1', [channelId]);
      const ch = rows[0] ?? null;
      if (!ch) return null;
      if (ch.workspace_id !== principal.workspaceId && ch.workspace_id !== GLOBAL_WORKSPACE_ID) {
        const err = new Error('该会话属于其他团队工作空间，当前空间无权访问');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const members = JSON.parse(ch.members_json) as string[];
      // Strict privacy boundary: 1:1 DMs are ONLY accessible to actual participants (never admin wildcard!)
      if (ch.type === 'direct') {
        if (members.includes(principal.id)) {
          return ch;
        }
        const err = new Error('单聊会话严格隐私隔离，非会话参与者无权访问');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      if (
        (!principal.isExternal && members.includes('*')) ||
        members.includes(principal.id) ||
        principal.permissions.includes('*')
      ) {
        return ch;
      }
      const err = new Error('你不是该私聊/群聊的成员，无权访问');
      err.name = 'PermissionDeniedError';
      throw err;
    };

    const assertStrictChannelMember = async (
      channelId: string,
      principal: { id: string; workspaceId: string; permissions: string[]; isExternal?: boolean }
    ): Promise<ChannelRow> => {
      const ch = await assertChannelAccess(channelId, principal);
      if (!ch) throw new Error('会话不存在');
      const members = JSON.parse(ch.members_json) as string[];
      if (
        members.includes(principal.id) ||
        (!principal.isExternal && ch.type !== 'direct' && members.includes('*'))
      ) {
        return ch;
      }
      const err = new Error('你已不再是该会话的成员，无权访问历史消息');
      err.name = 'PermissionDeniedError';
      throw err;
    };

    const refreshSignedAttachmentUrl = (rawUrl: string): string => {
      if (!rawUrl || !rawUrl.includes('/api/storage/files/')) return rawUrl;
      const storage = ctx.capabilities.get<{
        signDownloadToken?: (blobId: string) => string;
      }>('cap:storage/v1');
      if (!storage?.signDownloadToken) return rawUrl;
      return rawUrl.replace(
        /(\/api\/storage\/files\/)([^?&\s#]+)(?:\?[^#\s]*)?/,
        (_full, prefix: string, rawId: string) => {
          try {
            const blobId = decodeURIComponent(rawId);
            const freshSig = storage.signDownloadToken!(blobId);
            return `${prefix}${encodeURIComponent(blobId)}?sig=${encodeURIComponent(freshSig)}`;
          } catch {
            return _full;
          }
        }
      );
    };

    const serializeMessage = (
      r: MessageRow,
      replyLookup?: Map<string, MessageRow>
    ) => {
      let attachments: ChatAttachment[] | undefined;
      if (!r.recalled && r.attachments_json) {
        try {
          const parsed = JSON.parse(r.attachments_json) as ChatAttachment[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            attachments = parsed.map((att) =>
              att?.url ? { ...att, url: refreshSignedAttachmentUrl(att.url) } : att
            );
          }
        } catch {
          // ignore
        }
      }
      let reactions: Record<string, ChatReactionUser[]> | undefined;
      if (r.reactions_json) {
        try {
          const parsed = JSON.parse(r.reactions_json) as Record<string, ChatReactionUser[]>;
          if (parsed && Object.keys(parsed).length > 0) reactions = parsed;
        } catch {
          // ignore
        }
      }
      let mentions: string[] | undefined;
      if (r.mentions_json) {
        try {
          const parsed = JSON.parse(r.mentions_json) as string[];
          if (Array.isArray(parsed) && parsed.length > 0) mentions = parsed;
        } catch {
          // ignore
        }
      }
      const refRow = r.reply_to_id ? replyLookup?.get(r.reply_to_id) : undefined;
      const replyTo = refRow
        ? {
            id: refRow.id,
            senderName: refRow.sender_name,
            preview: summarizeMessagePreview(refRow),
            recalled: Boolean(refRow.recalled),
          }
        : undefined;

      return {
        id: r.id,
        seq: Number(r.seq),
        channelId: r.channel_id,
        senderId: r.sender_id,
        senderName: r.sender_name,
        type: r.msg_type,
        text: r.recalled ? undefined : (r.text_content ?? undefined),
        card: r.recalled
          ? undefined
          : r.card_json
            ? (JSON.parse(r.card_json) as InteractiveCard)
            : undefined,
        attachments,
        replyToId: r.reply_to_id ?? undefined,
        replyTo,
        reactions,
        mentions,
        recalled: Boolean(r.recalled),
        clientMsgId: r.client_msg_id ?? undefined,
        deliveryState: (r.delivery_state as 'server_accepted' | 'remote_queued' | 'remote_accepted' | 'delivered' | 'failed') || 'server_accepted',
        deliveryError: r.delivery_error ?? undefined,
        deliveryErrorCode: r.delivery_error_code ?? undefined,
        createdAt: typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
      };
    };

    // Implement standard cap:messaging/v1 for cross-plugin interoperability
    const dmDenied = () => Object.assign(new Error('当前无法与对方私聊'), {
      name: 'PermissionDeniedError',
    });

    const assertDirectPair = async (sender: string, peer: string) => {
      const contacts = ctx.capabilities.get<ContactsCapabilityV1>('cap:contacts/v1');
      if (!contacts || sender === peer) return;
      const [mine, theirs] = await Promise.all([
        sender.startsWith('@') ? null : contacts.getContactByPeer(sender, peer),
        peer.startsWith('@') ? null : contacts.getContactByPeer(peer, sender),
      ]);
      if (mine?.status === 'blocked' || theirs?.status === 'blocked') throw dmDenied();
    };

    const assertDirectSend = async (target: string | ChannelRow | null, sender: string) => {
      const channel = typeof target === 'string'
        ? (await ctx.db.query<ChannelRow>('SELECT * FROM channels WHERE id = $1', [target]))[0]
        : target;
      if (channel?.type !== 'direct') return;
      for (const peer of JSON.parse(channel.members_json) as string[]) {
        if (peer !== sender) await assertDirectPair(sender, peer);
      }
    };

    const messagingCapability: MessagingCapabilityV1 = {
      sendTextMessage: async ({
        channelId,
        senderId,
        senderName: explicitName,
        text,
        attachments: rawAttachments,
        replyToId,
        idempotencyKey,
      }) => {
        await assertDirectSend(channelId, senderId);
        const cleanIdem = typeof idempotencyKey === 'string' ? idempotencyKey.trim() : '';
        const msgId = cleanIdem
          ? `msg_idem_${createHash('sha256').update(`${channelId}:${cleanIdem}`).digest('hex').slice(0, 24)}`
          : `msg_${randomUUID().slice(0, 10)}`;
        const senderName = explicitName?.trim() || (await resolveSenderName(senderId));
        const safeText = String(text ?? '').trim();
        const attachments: ChatAttachment[] = Array.isArray(rawAttachments)
          ? rawAttachments
              .filter((a) => Boolean(a && typeof a === 'object' && a.url))
              .slice(0, 9)
              .map((a) => {
                const filename = String(a.filename ?? 'attachment').slice(0, 140);
                const mimeType = String(a.mimeType ?? 'application/octet-stream').slice(0, 100);
                const kind =
                  a.kind === 'image' ||
                  a.kind === 'video' ||
                  a.kind === 'audio' ||
                  a.kind === 'pdf' ||
                  a.kind === 'file'
                    ? a.kind
                    : inferAttachmentKind(mimeType, filename);
                return {
                  id: String(a.id ?? `att_${randomUUID().slice(0, 8)}`),
                  filename,
                  mimeType,
                  sizeBytes: Math.max(0, Number(a.sizeBytes ?? 0) || 0),
                  url: String(a.url).trim(),
                  kind,
                };
              })
          : [];
        const rows = await ctx.db.query<MessageRow>(
          `INSERT INTO messages (id, channel_id, sender_id, sender_name, msg_type, text_content, attachments_json, reply_to_id)
           VALUES ($1, $2, $3, $4, 'text', $5, $6, $7)
           ON CONFLICT (id) DO NOTHING
           RETURNING *`,
          [
            msgId,
            channelId,
            senderId,
            senderName,
            safeText,
            attachments.length > 0 ? JSON.stringify(attachments) : null,
            replyToId ?? null,
          ]
        );
        if (rows.length === 0 && cleanIdem) {
          // Idempotent duplicate across retry or concurrent multi-instance compensation:
          // return existing persisted message WITHOUT inserting a duplicate or re-emitting im.message.created!
          const existingRows = await ctx.db.query<MessageRow>(
            'SELECT * FROM messages WHERE id = $1 LIMIT 1',
            [msgId]
          );
          const existing = existingRows[0];
          if (existing) {
            const savedExisting = serializeMessage(existing);
            return { messageId: savedExisting.id, seq: savedExisting.seq, createdAt: savedExisting.createdAt };
          }
        }
        let replyLookup: Map<string, MessageRow> | undefined;
        if (replyToId) {
          const refRows = await ctx.db.query<MessageRow>('SELECT * FROM messages WHERE id = $1', [
            replyToId,
          ]);
          if (refRows[0]) replyLookup = new Map([[refRows[0].id, refRows[0]]]);
        }
        const bot = await getChatBotCap()?.getBotById(senderId).catch(() => null);
        const saved = {
          ...serializeMessage(rows[0]!, replyLookup),
          ...(bot ? { senderIsBot: true, senderBotProvider: bot.provider } : {}),
        };
        const routing = await getChannelRouting(channelId);
        ctx.events.publish('im.message.created', saved, routing.targetUsers, routing.workspaceId);
        return { messageId: saved.id, seq: saved.seq, createdAt: saved.createdAt };
      },

      sendInteractiveCard: async ({ channelId, senderId, senderName: explicitName, card }) => {
        const validCard = InteractiveCardSchema.parse(card);
        await assertDirectSend(channelId, senderId);
        const msgId = `msg_${randomUUID().slice(0, 10)}`;
        const senderName = explicitName?.trim() || (await resolveSenderName(senderId));
        const rows = await ctx.db.query<MessageRow>(
          `INSERT INTO messages (id, channel_id, sender_id, sender_name, msg_type, card_id, card_json)
           VALUES ($1, $2, $3, $4, 'card', $5, $6) RETURNING *`,
          [msgId, channelId, senderId, senderName, validCard.cardId, JSON.stringify(validCard)]
        );
        const bot = await getChatBotCap()?.getBotById(senderId).catch(() => null);
        const saved = {
          ...serializeMessage(rows[0]!),
          ...(bot ? { senderIsBot: true, senderBotProvider: bot.provider } : {}),
        };
        const routing = await getChannelRouting(channelId);
        ctx.events.publish('im.message.created', saved, routing.targetUsers, routing.workspaceId);
        return { messageId: saved.id, seq: saved.seq, createdAt: saved.createdAt };
      },

      updateInteractiveCard: async ({ cardId, card }) => {
        const validCard = InteractiveCardSchema.parse(card);
        const rows = await ctx.db.query<MessageRow>(
          `UPDATE messages SET card_json = $1, updated_at = NOW() WHERE card_id = $2 RETURNING *`,
          [JSON.stringify(validCard), cardId]
        );
        if (rows.length === 0) return false;
        const updated = serializeMessage(rows[0]!);
        const routing = await getChannelRouting(updated.channelId);
        ctx.events.publish('im.card.updated', updated, routing.targetUsers, routing.workspaceId);
        return true;
      },

      listChannelsForUser: async (userId: string, workspaceId?: string) => {
        if (workspaceId) {
          await ensureWorkspaceGeneralChannel(workspaceId);
        }
        const rows = workspaceId
          ? await ctx.db.query<ChannelRow>(
              'SELECT * FROM channels WHERE workspace_id = $1 OR workspace_id = $2 ORDER BY created_at ASC',
              [workspaceId, GLOBAL_WORKSPACE_ID]
            )
          : await ctx.db.query<ChannelRow>('SELECT * FROM channels ORDER BY created_at ASC');
        return rows
          .map((r) => ({
            id: r.id,
            type: r.type,
            name: r.name,
            memberIds: JSON.parse(r.members_json) as string[],
          }))
          .filter((c) => c.memberIds.includes('*') || c.memberIds.includes(userId));
      },

      createDirectChannel: async ({ userAId, userBId, workspaceId = DEFAULT_WS }) => {
        await assertDirectPair(userAId, userBId);
        const pair = [userAId, userBId].sort();
        const wsPrefix = workspaceId === DEFAULT_WS ? '' : `${workspaceId}_`;
        const deterministicId = `chn_dm_${wsPrefix}${pair.join('_').replace(/[^a-z0-9_]/gi, '')}`;
        const existingDm = await ctx.db.query<ChannelRow>('SELECT * FROM channels WHERE id = $1', [
          deterministicId,
        ]);
        if (existingDm[0]) {
          return {
            id: existingDm[0].id,
            type: 'direct',
            name: existingDm[0].name,
            memberIds: JSON.parse(existingDm[0].members_json) as string[],
          };
        }
        const [nameA, nameB] = await Promise.all([
          resolveSenderName(userAId),
          resolveSenderName(userBId),
        ]);
        const label = `单聊：${nameA} & ${nameB}`;
        await ctx.db.query(
          `INSERT INTO channels (id, workspace_id, type, name, members_json, created_by, scope)
           VALUES ($1, $2, 'direct', $3, $4, $5, 'workspace')`,
          [deterministicId, workspaceId, label, JSON.stringify(pair), userAId]
        );
        const channel = { id: deterministicId, type: 'direct' as const, name: label, memberIds: pair };
        ctx.events.publish('im.channel.created', channel, pair, workspaceId);
        return channel;
      },

      addMembersToChannel: async ({ channelId, memberIds, actorName }) => {
        const rows = await ctx.db.query<ChannelRow>('SELECT * FROM channels WHERE id = $1', [
          channelId,
        ]);
        const ch = rows[0];
        if (!ch || ch.type !== 'group') throw new Error('目标群聊不存在');
        const currentMembers = JSON.parse(ch.members_json) as string[];
        if (currentMembers.includes('*')) {
          return { id: ch.id, name: ch.name, memberIds: currentMembers };
        }
        const addedIds = memberIds.filter((id) => id && !currentMembers.includes(id));
        const nextMembers = Array.from(new Set([...currentMembers, ...memberIds.filter(Boolean)]));
        await ctx.db.query('UPDATE channels SET members_json = $1 WHERE id = $2', [
          JSON.stringify(nextMembers),
          channelId,
        ]);
        if (addedIds.length > 0) {
          const addedNames = await Promise.all(addedIds.map((id) => resolveSenderName(id)));
          await messagingCapability.sendTextMessage({
            channelId,
            senderId: 'system',
            text: `${actorName || '系统'} 邀请了 ${addedNames.join('、')} 加入群聊`,
          });
        }
        const channel = { id: ch.id, type: ch.type, name: ch.name, memberIds: nextMembers };
        ctx.events.publish('im.channel.updated', channel, nextMembers);
        return { id: ch.id, name: ch.name, memberIds: nextMembers };
      },

      removeMemberFromChannel: async ({ channelId, memberId, actorName }) => {
        const rows = await ctx.db.query<ChannelRow>('SELECT * FROM channels WHERE id = $1', [
          channelId,
        ]);
        const ch = rows[0];
        if (!ch || ch.type !== 'group') throw new Error('目标群聊不存在');
        const currentMembers = JSON.parse(ch.members_json) as string[];
        if (currentMembers.includes('*')) {
          return { id: ch.id, name: ch.name, memberIds: currentMembers };
        }
        const nextMembers = currentMembers.filter((id) => id !== memberId);
        await ctx.db.query('UPDATE channels SET members_json = $1 WHERE id = $2', [
          JSON.stringify(nextMembers),
          channelId,
        ]);
        const removedName = await resolveSenderName(memberId);
        await messagingCapability.sendTextMessage({
          channelId,
          senderId: 'system',
          text: `${actorName || '系统'} 将 ${removedName} 移出了群聊`,
        });
        const channel = { id: ch.id, type: ch.type, name: ch.name, memberIds: nextMembers };
        ctx.events.publish('im.channel.updated', channel);
        return { id: ch.id, name: ch.name, memberIds: nextMembers };
      },

      markMessagesRead: async ({ channelId, readerId, readerName, upToMessageId }) => {
        let maxSeq: number | null = null;
        if (upToMessageId) {
          const ref = await ctx.db.query<{ seq: number }>(
            'SELECT seq FROM messages WHERE id = $1 AND channel_id = $2',
            [upToMessageId, channelId]
          );
          if (ref[0]) maxSeq = Number(ref[0].seq);
        }

        const unreadMsgs =
          maxSeq !== null
            ? await ctx.db.query<{ id: string }>(
                `SELECT m.id FROM messages m
                 WHERE m.channel_id = $1
                   AND m.seq <= $2
                   AND m.sender_id <> $3
                   AND m.sender_id <> 'system'
                   AND COALESCE(m.recalled, FALSE) = FALSE
                   AND NOT EXISTS (
                     SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.user_id = $3
                   )`,
                [channelId, maxSeq, readerId]
              )
            : await ctx.db.query<{ id: string }>(
                `SELECT m.id FROM messages m
                 WHERE m.channel_id = $1
                   AND m.sender_id <> $2
                   AND m.sender_id <> 'system'
                   AND COALESCE(m.recalled, FALSE) = FALSE
                   AND NOT EXISTS (
                     SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.user_id = $2
                   )`,
                [channelId, readerId]
              );

        const messageIds = unreadMsgs.map((m) => m.id);
        const readAt = new Date().toISOString();
        for (const mid of messageIds) {
          await ctx.db.query(
            `INSERT INTO message_reads (message_id, channel_id, user_id, user_name, read_at)
             VALUES ($1, $2, $3, $4, NOW())
             ON CONFLICT (message_id, user_id) DO NOTHING`,
            [mid, channelId, readerId, readerName]
          );
        }

        if (messageIds.length > 0) {
          const targetUsers = await getChannelTargetUsers(channelId);
          ctx.events.publish(
            'im.messages.read',
            {
              channelId,
              messageIds,
              readerId,
              readerName,
              readAt,
            },
            targetUsers
          );
        }

        return { channelId, markedCount: messageIds.length, messageIds };
      },

      ensureExternalChannel: async ({
        channelId,
        type,
        name,
        memberIds,
        createdBy,
        hostDomain,
        externalDomains = [],
        remoteChannelId,
      }) => {
        const cleanMembers = Array.from(new Set(memberIds.filter(Boolean)));
        const id = channelId || `chn_ext_${type === 'direct' ? 'dm' : 'grp'}_${randomUUID().slice(0, 10)}`;
        const existing = await ctx.db.query<ChannelRow>('SELECT * FROM channels WHERE id = $1', [id]);
        if (existing[0]) {
          const prevMembers = JSON.parse(existing[0].members_json) as string[];
          const merged = Array.from(new Set([...prevMembers, ...cleanMembers]));
          await ctx.db.query(
            `UPDATE channels
             SET members_json = $1,
                 name = COALESCE(NULLIF($2, ''), name),
                 host_domain = COALESCE(NULLIF($3, ''), host_domain),
                 external_domains_json = $4,
                 remote_channel_id = COALESCE($5, remote_channel_id)
             WHERE id = $6`,
            [
              JSON.stringify(merged),
              name,
              hostDomain,
              JSON.stringify(Array.from(new Set(externalDomains.filter(Boolean)))),
              remoteChannelId ?? null,
              id,
            ]
          );
          return { id, type: existing[0].type, name: name || existing[0].name, memberIds: merged };
        }
        await ctx.db.query(
          `INSERT INTO channels
           (id, workspace_id, type, name, members_json, created_by, scope, is_external, host_domain, external_domains_json, remote_channel_id)
           VALUES ($1, $2, $3, $4, $5, $6, 'external', TRUE, $7, $8, $9)`,
          [
            id,
            GLOBAL_WORKSPACE_ID,
            type,
            name,
            JSON.stringify(cleanMembers),
            createdBy,
            hostDomain,
            JSON.stringify(Array.from(new Set(externalDomains.filter(Boolean)))),
            remoteChannelId ?? null,
          ]
        );
        const channel = {
          id,
          type,
          name,
          memberIds: cleanMembers,
          isExternal: true,
          scope: 'external' as const,
          hostDomain,
          externalDomains,
        };
        const localTargets = cleanMembers.filter((m) => !m.startsWith('@'));
        if (localTargets.length > 0) {
          ctx.events.publish('im.channel.created', channel, localTargets, GLOBAL_WORKSPACE_ID);
        }
        return channel;
      },

      ingestFederatedMessage: async ({
        channelId,
        senderId,
        senderName,
        text,
        card,
        attachments,
        clientMsgId,
      }) => {
        await assertDirectSend(channelId, senderId);
        const normalizedCid =
          typeof clientMsgId === 'string' && clientMsgId.trim()
            ? clientMsgId.trim().slice(0, 120)
            : null;
        if (normalizedCid) {
          const existing = await ctx.db.query<MessageRow>(
            'SELECT * FROM messages WHERE channel_id = $1 AND sender_id = $2 AND client_msg_id = $3 LIMIT 1',
            [channelId, senderId, normalizedCid]
          );
          if (existing[0]) {
            const dup = serializeMessage(existing[0]);
            return { messageId: dup.id, seq: dup.seq, createdAt: dup.createdAt, deduplicated: true };
          }
        }
        const msgId = `msg_${randomUUID().slice(0, 12)}`;
        const validCard = card ? InteractiveCardSchema.parse(card) : null;
        const msgType = validCard ? 'card' : 'text';
        let savedRow: MessageRow | undefined;
        try {
          const rows = await ctx.db.query<MessageRow>(
            `INSERT INTO messages (id, channel_id, sender_id, sender_name, msg_type, text_content, card_id, card_json, attachments_json, client_msg_id, delivery_state)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'delivered')
             RETURNING *`,
            [
              msgId,
              channelId,
              senderId,
              senderName,
              msgType,
              text ?? null,
              validCard?.cardId ?? null,
              validCard ? JSON.stringify(validCard) : null,
              attachments && attachments.length > 0 ? JSON.stringify(attachments) : null,
              normalizedCid,
            ]
          );
          savedRow = rows[0];
        } catch (err) {
          if (normalizedCid && /unique|duplicate/i.test(err instanceof Error ? err.message : String(err))) {
            const existing = await ctx.db.query<MessageRow>(
              'SELECT * FROM messages WHERE channel_id = $1 AND sender_id = $2 AND client_msg_id = $3 LIMIT 1',
              [channelId, senderId, normalizedCid]
            );
            if (existing[0]) {
              const dup = serializeMessage(existing[0]);
              return { messageId: dup.id, seq: dup.seq, createdAt: dup.createdAt, deduplicated: true };
            }
          }
          throw err;
        }
        const saved = serializeMessage(savedRow!);
        const routing = await getChannelRouting(channelId);
        const localTargets = routing.targetUsers?.filter((m) => !m.startsWith('@'));
        ctx.events.publish('im.message.created', saved, localTargets, routing.workspaceId);
        return { messageId: saved.id, seq: saved.seq, createdAt: saved.createdAt, deduplicated: false };
      },

      verifyOutboxDeliveryAllowed: async ({ eventType, payload }) => {
        if (eventType !== 'dm.message' && eventType !== 'group.message.submit' && eventType !== 'group.message.deliver') {
          return { allow: true };
        }
        const localChannelId = String(payload.localChannelId ?? payload.channelId ?? '').trim();
        const localSenderId = String(payload.localSenderId ?? '').trim();
        if (!localChannelId || !localSenderId) {
          return { allow: true };
        }
        const chRows = await ctx.db.query<ChannelRow>('SELECT * FROM channels WHERE id = $1 LIMIT 1', [
          localChannelId,
        ]);
        const ch = chRows[0];
        if (!ch) {
          return {
            allow: false,
            code: 'permission_revoked',
            reason: '会话已不存在或已解散，停止补投',
          };
        }
        const members = JSON.parse(ch.members_json) as string[];
        if (!members.includes('*') && !members.includes(localSenderId)) {
          return {
            allow: false,
            code: 'permission_revoked',
            reason: '发送方已不再属于该会话，停止补投',
          };
        }
        if (ch.type === 'direct') {
          try {
            await assertDirectSend(ch, localSenderId);
          } catch {
            return {
              allow: false,
              code: 'permission_revoked',
              reason: '双方联系人状态已变更或已拉黑，停止补投',
            };
          }
        }
        return { allow: true };
      },

      onOutboxDeliveryStatus: async ({ eventType, payload, status, code, error }) => {
        if (eventType !== 'dm.message' && eventType !== 'group.message.submit' && eventType !== 'group.message.deliver') {
          return;
        }
        const sourceMessageId = String(payload.sourceMessageId ?? '').trim();
        if (!sourceMessageId) return;
        const nextState = status === 'delivered' ? 'remote_accepted' : 'failed';
        const nextCode = status === 'delivered' ? null : (code || 'rejected_by_peer');
        const nextError = status === 'delivered' ? null : (error || '投递失败').slice(0, 280);
        const rows = await ctx.db.query<MessageRow>(
          `UPDATE messages
           SET delivery_state = $1, delivery_error_code = $2, delivery_error = $3, updated_at = NOW()
           WHERE id = $4
           RETURNING *`,
          [nextState, nextCode, nextError, sourceMessageId]
        );
        if (!rows[0]) return;
        const updated = serializeMessage(rows[0]);
        const routing = await getChannelRouting(updated.channelId);
        const localTargets = routing.targetUsers?.filter((m) => !m.startsWith('@'));
        ctx.events.publish('im.message.updated', updated, localTargets, routing.workspaceId);
      },

      getExternalChannel: async (channelId) => {
        const rows = await ctx.db.query<ChannelRow>(
          'SELECT * FROM channels WHERE id = $1 LIMIT 1',
          [channelId]
        );
        const ch = rows[0];
        if (!ch || !(ch.is_external || ch.workspace_id === GLOBAL_WORKSPACE_ID)) return null;
        return {
          id: ch.id,
          type: ch.type,
          name: ch.name,
          memberIds: JSON.parse(ch.members_json) as string[],
          hostDomain: ch.host_domain || '',
          externalDomains: ch.external_domains_json
            ? (JSON.parse(ch.external_domains_json) as string[])
            : [],
          remoteChannelId: ch.remote_channel_id ?? null,
        };
      },
    };

    ctx.capabilities.register('cap:messaging/v1', messagingCapability, {
      priority: 100,
      providerKey: 'official.im',
    });

    ctx.entities.registerPreviewResolver('channel', async (channelId, { workspaceId, principal }) => {
      if (!ctx.security.checkPermission(principal, 'im.chat.read').allowed) return null;
      const rows = await ctx.db.query<ChannelRow>(
        'SELECT * FROM channels WHERE id = $1 AND workspace_id = $2',
        [channelId, workspaceId]
      );
      const ch = rows[0];
      if (!ch) return null;
      const members = JSON.parse(ch.members_json || '[]') as string[];
      if (ch.type === 'direct' && !members.includes(principal.id)) return null;
      return {
        title: ch.name,
        subtitle: ch.type === 'direct' ? '单聊会话' : `团队群聊 · ${members.length} 人`,
        badge: ch.type === 'direct' ? 'DM' : '群聊',
        icon: ch.type === 'direct' ? '💬' : '👥',
        route: `/im?channel=${encodeURIComponent(ch.id)}`,
      };
    });

    ctx.entities.registerPreviewResolver('message', async (messageId, { workspaceId, principal }) => {
      if (!ctx.security.checkPermission(principal, 'im.chat.read').allowed) return null;
      const rows = await ctx.db.query<
        MessageRow & { channel_name: string; channel_type: string; members_json: string }
      >(
        `SELECT m.*, c.name AS channel_name, c.type AS channel_type, c.members_json
         FROM messages m
         JOIN channels c ON c.id = m.channel_id
         WHERE m.id = $1 AND c.workspace_id = $2`,
        [messageId, workspaceId]
      );
      const m = rows[0];
      if (!m) return null;
      const members = JSON.parse(m.members_json || '[]') as string[];
      if (
        !members.includes(principal.id) &&
        (m.channel_type === 'direct' || principal.isExternal || !members.includes('*'))
      ) {
        return null;
      }
      return {
        title: `${m.sender_name} 在 ${m.channel_name}`,
        subtitle: (m.text_content ?? '').slice(0, 120) || '[媒体/卡片消息]',
        badge: '聊天消息',
        icon: '💬',
        route: `/im?channel=${encodeURIComponent(m.channel_id)}`,
        updatedAt: typeof m.created_at === 'string' ? m.created_at : m.created_at.toISOString(),
      };
    });

    // ==================== Actions ====================

    ctx.actions.register('get_im_settings', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.chat.read');
      const settings = await getImSettings(principal.workspaceId);
      return { settings, canManage: canManageImSettings(principal) };
    });

    ctx.actions.register('update_im_settings', async (payload, { principal }) => {
      if (!canManageImSettings(principal)) {
        const err = new Error('仅管理员可配置消息已读/未读回执开关');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const current = await getImSettings(principal.workspaceId);
      const readReceiptsEnabled =
        typeof payload.readReceiptsEnabled === 'boolean'
          ? payload.readReceiptsEnabled
          : current.readReceiptsEnabled;
      const showGroupReadDetail =
        typeof payload.showGroupReadDetail === 'boolean'
          ? payload.showGroupReadDetail
          : current.showGroupReadDetail;

      await ctx.db.query(
        `INSERT INTO im_settings (workspace_id, read_receipts_enabled, show_group_read_detail, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (workspace_id) DO UPDATE SET
           read_receipts_enabled = EXCLUDED.read_receipts_enabled,
           show_group_read_detail = EXCLUDED.show_group_read_detail,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()`,
        [principal.workspaceId, readReceiptsEnabled, showGroupReadDetail, principal.id]
      );

      const settings = await getImSettings(principal.workspaceId);
      await ctx.security.audit({
        principal,
        action: 'im.settings.update',
        resource: principal.workspaceId,
        decision: 'allow',
        metadata: { readReceiptsEnabled, showGroupReadDetail },
      });
      ctx.events.publish('im.settings.updated', {
        workspaceId: principal.workspaceId,
        settings,
      });
      return { settings };
    });

    // The inbox projects only routing metadata. Never fetch messages for another workspace.
    ctx.actions.register('unread_channels', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.chat.read');
      const rows = await ctx.db.query<{ id: string; name: string; type: string; cnt: number; latest: string | Date }>(
        `SELECT c.id, c.name, c.type, COUNT(*)::int AS cnt, MAX(m.created_at) AS latest
         FROM channels c JOIN messages m ON m.channel_id = c.id
         WHERE c.workspace_id = $1
           AND (c.members_json::jsonb @> jsonb_build_array($2::text) OR ($3::boolean = FALSE AND c.members_json::jsonb @> '["*"]'::jsonb))
           AND m.sender_id <> $2 AND m.sender_id <> 'system' AND NOT COALESCE(m.recalled, FALSE)
           AND NOT EXISTS (SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.user_id = $2)
         GROUP BY c.id, c.name, c.type ORDER BY latest DESC, c.id`,
        [principal.workspaceId, principal.id, Boolean(principal.isExternal)]
      );
      return rows.map(row => ({channelId: row.id, name: row.name, type: row.type,
        unreadCount: Number(row.cnt), latest: new Date(row.latest).toISOString()}));
    });

    ctx.actions.register('list_channels', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.chat.read');
      const wsGeneralId = await ensureWorkspaceGeneralChannel(principal.workspaceId);
      const rawBaseChannels = await messagingCapability.listChannelsForUser(
        principal.id,
        principal.workspaceId
      );
      const baseChannels = principal.isExternal
        ? rawBaseChannels.filter((ch) => !ch.memberIds.includes('*') || ch.memberIds.includes(principal.id))
        : rawBaseChannels;
      const directory = ctx.identity.getDirectoryProvider();
      const contactsCap = ctx.capabilities.get<ContactsCapabilityV1>('cap:contacts/v1');
      const [allUsers, allBots, acceptedContacts, channelMetaRows, recentMsgs, unreadRows, imSettings, prefRows] = await Promise.all([
        directory.listUsers(principal.workspaceId).catch(() => []),
        getChatBotCap()?.listBots(principal.workspaceId).catch(() => [] as ChatBotDescriptor[]) ??
          Promise.resolve([] as ChatBotDescriptor[]),
        contactsCap?.listAcceptedContacts(principal.id).catch(() => []) ?? Promise.resolve([]),
        ctx.db.query<ChannelRow>(
          'SELECT id, workspace_id, scope, is_external, host_domain, external_domains_json, remote_channel_id, pinned_message_id FROM channels WHERE workspace_id = $1 OR workspace_id = $2',
          [principal.workspaceId, GLOBAL_WORKSPACE_ID]
        ),
        ctx.db.query<MessageRow>(
          `SELECT DISTINCT ON (channel_id)
             id, seq, channel_id, sender_id, sender_name, msg_type,
             text_content, card_id, card_json, attachments_json, recalled, created_at
           FROM messages
           ORDER BY channel_id, seq DESC`
        ),
        ctx.db.query<{ channel_id: string; cnt: number; mention_cnt: number }>(
          `SELECT m.channel_id,
                  COUNT(*)::int AS cnt,
                  COUNT(*) FILTER (
                    WHERE m.mentions_json IS NOT NULL
                      AND (
                        m.mentions_json LIKE $2
                        OR m.mentions_json LIKE '%"all"%'
                      )
                  )::int AS mention_cnt
           FROM messages m
           WHERE m.sender_id <> $1
             AND m.sender_id <> 'system'
             AND COALESCE(m.recalled, FALSE) = FALSE
             AND NOT EXISTS (
               SELECT 1 FROM message_reads r
               WHERE r.message_id = m.id AND r.user_id = $1
             )
           GROUP BY m.channel_id`,
          [principal.id, `%"${principal.id}"%`]
        ),
        getImSettings(principal.workspaceId),
        ctx.db.query<{ channel_id: string; muted: boolean; muted_until: Date | string | null; pinned: boolean | null }>(
          'SELECT channel_id, muted, muted_until, pinned FROM channel_user_prefs WHERE user_id = $1',
          [principal.id]
        ),
      ]);
      const userMap = new Map(allUsers.map((u) => [u.id, u]));
      const botMap = new Map(allBots.map((b) => [b.id, b]));
      const contactByIdOrHandle = new Map<string, (typeof acceptedContacts)[number]>();
      for (const c of acceptedContacts) {
        if (c.peerUserId) contactByIdOrHandle.set(c.peerUserId, c);
        contactByIdOrHandle.set(c.peerHandle.toLowerCase(), c);
      }
      const metaByChannelId = new Map(channelMetaRows.map((r) => [r.id, r]));
      const unreadMap = new Map(unreadRows.map((r) => [r.channel_id, Number(r.cnt) || 0]));
      const unreadMentionMap = new Map(unreadRows.map((r) => [r.channel_id, Number(r.mention_cnt) || 0]));
      const nowPrefMs = Date.now();
      const prefMap = new Map<string, { muted: boolean; mutedUntil: string | null; pinned: boolean }>();
      for (const pr of prefRows) {
        const untilIso = pr.muted_until
          ? typeof pr.muted_until === 'string'
            ? pr.muted_until
            : pr.muted_until.toISOString()
          : null;
        const activeMute = Boolean(pr.muted) && (!untilIso || Date.parse(untilIso) > nowPrefMs);
        prefMap.set(pr.channel_id, {
          muted: activeMute,
          mutedUntil: activeMute ? untilIso : null,
          pinned: Boolean(pr.pinned),
        });
      }

      const lastByChannel = new Map<string, MessageRow>();
      for (const m of recentMsgs) {
        if (!lastByChannel.has(m.channel_id)) {
          lastByChannel.set(m.channel_id, m);
        }
      }

      const enriched = baseChannels.map((ch) => {
        const last = lastByChannel.get(ch.id);
        const meta = metaByChannelId.get(ch.id);
        const isExternal = Boolean(
          meta?.is_external || meta?.workspace_id === GLOBAL_WORKSPACE_ID || meta?.scope === 'external'
        );
        let externalDomains: string[] = [];
        try {
          const parsed = JSON.parse(meta?.external_domains_json || '[]');
          if (Array.isArray(parsed)) externalDomains = parsed.map(String).filter(Boolean);
        } catch {
          externalDomains = [];
        }
        let peerUser:
          | {
              id: string;
              username: string;
              displayName: string;
              roles: string[];
              isBot?: boolean;
              botProvider?: string;
              online?: boolean;
              isExternal?: boolean;
              peerHandle?: string;
              peerDomain?: string;
            }
          | undefined;
        let displayName = ch.name;

        if (ch.type === 'direct') {
          const peerId = ch.memberIds.find((id) => id !== principal.id) ?? principal.id;
          const peer = userMap.get(peerId);
          const peerBot = botMap.get(peerId);
          const extContact =
            contactByIdOrHandle.get(peerId) ?? contactByIdOrHandle.get(peerId.toLowerCase());
          if (peer && !isExternal) {
            peerUser = {
              id: peer.id,
              username: peer.username,
              displayName: peer.displayName,
              roles: peer.roles,
            };
            displayName = peer.displayName;
          } else if (extContact) {
            peerUser = {
              id: extContact.peerUserId ?? extContact.peerHandle,
              username: extContact.peerUsername,
              displayName: extContact.peerDisplayName,
              roles: ['external'],
              isExternal: true,
              peerHandle: extContact.peerHandle,
              peerDomain: extContact.peerDomain,
            };
            displayName = extContact.peerDisplayName;
          } else if (peerBot) {
            peerUser = {
              id: peerBot.id,
              username: peerBot.handle,
              displayName: peerBot.name,
              roles: ['bot'],
              isBot: true,
              botProvider: peerBot.provider,
              online: peerBot.online,
            };
            displayName = peerBot.name;
          } else if (peer) {
            peerUser = {
              id: peer.id,
              username: peer.username,
              displayName: peer.displayName,
              roles: peer.roles,
              isExternal,
            };
            displayName = peer.displayName;
          }
        }

        const pref = prefMap.get(ch.id);
        return {
          ...ch,
          name: displayName,
          rawName: ch.name,
          peerUser,
          isExternal,
          scope: isExternal ? ('external' as const) : ('workspace' as const),
          hostDomain: meta?.host_domain || '',
          externalDomains,
          muted: Boolean(pref?.muted),
          mutedUntil: pref?.mutedUntil ?? null,
          pinned: Boolean(pref?.pinned),
          pinnedMessageId: meta?.pinned_message_id ?? null,
          unreadCount: unreadMap.get(ch.id) ?? 0,
          unreadMentionCount: unreadMentionMap.get(ch.id) ?? 0,
          lastMessage: last
            ? {
                id: last.id,
                seq: Number(last.seq),
                senderName: last.sender_name,
                preview: summarizeMessagePreview(last),
                createdAt:
                  typeof last.created_at === 'string'
                    ? last.created_at
                    : last.created_at.toISOString(),
              }
            : undefined,
        };
      });

      // Sort pinned conversations first, then by latest message activity
      enriched.sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        const ta = a.lastMessage?.createdAt ? new Date(a.lastMessage.createdAt).getTime() : 0;
        const tb = b.lastMessage?.createdAt ? new Date(b.lastMessage.createdAt).getTime() : 0;
        if (tb !== ta) return tb - ta;
        if (a.id === wsGeneralId) return -1;
        if (b.id === wsGeneralId) return 1;
        return a.name.localeCompare(b.name);
      });

      const totalUnreadCount = enriched.reduce(
        (sum, ch) => sum + (ch.muted ? 0 : ch.unreadCount || 0),
        0
      );
      return { channels: enriched, totalUnreadCount, imSettings };
    });

    ctx.actions.register('set_channel_mute', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.chat.read');
      const channelId = String(payload.channelId ?? '').trim();
      if (!channelId) throw new Error('缺少 channelId');
      await assertChannelAccess(channelId, principal);
      const muted = Boolean(payload.muted);
      const muteMinutes = Number(payload.muteMinutes ?? 0) || 0;
      const mutedUntil =
        muted && muteMinutes > 0
          ? new Date(Date.now() + Math.min(30 * 24 * 60, muteMinutes) * 60_000).toISOString()
          : null;
      await ctx.db.query(
        `INSERT INTO channel_user_prefs (channel_id, user_id, muted, muted_until, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (channel_id, user_id) DO UPDATE SET
           muted = EXCLUDED.muted,
           muted_until = EXCLUDED.muted_until,
           updated_at = NOW()`,
        [channelId, principal.id, muted, mutedUntil]
      );
      ctx.events.publish(
        'im.channel.pref.updated',
        { channelId, userId: principal.id, muted, mutedUntil },
        [principal.id],
        principal.workspaceId
      );
      return { ok: true, channelId, muted, mutedUntil };
    });

    ctx.actions.register('set_channel_pin', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.chat.read');
      const channelId = String(payload.channelId ?? '').trim();
      if (!channelId) throw new Error('缺少 channelId');
      await assertChannelAccess(channelId, principal);
      const pinned = Boolean(payload.pinned);
      await ctx.db.query(
        `INSERT INTO channel_user_prefs (channel_id, user_id, pinned, updated_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (channel_id, user_id) DO UPDATE SET
           pinned = EXCLUDED.pinned,
           updated_at = NOW()`,
        [channelId, principal.id, pinned]
      );
      ctx.events.publish(
        'im.channel.pref.updated',
        { channelId, userId: principal.id, pinned },
        [principal.id],
        principal.workspaceId
      );
      return { ok: true, channelId, pinned };
    });

    ctx.actions.register('pin_message', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.message.send');
      const channelId = String(payload.channelId ?? '').trim();
      if (!channelId) throw new Error('缺少 channelId');
      await assertStrictChannelMember(channelId, principal);
      const rawMsgId = payload.messageId === null || payload.messageId === '' ? null : String(payload.messageId ?? '').trim();
      if (rawMsgId) {
        const [msg] = await ctx.db.query<MessageRow>(
          'SELECT id, recalled FROM messages WHERE id = $1 AND channel_id = $2',
          [rawMsgId, channelId]
        );
        if (!msg) throw new Error('目标消息不存在于当前会话');
        if (msg.recalled) throw new Error('已撤回的消息无法置顶');
      }
      await ctx.db.query('UPDATE channels SET pinned_message_id = $1 WHERE id = $2', [rawMsgId, channelId]);
      ctx.events.publish(
        'im.message.updated',
        { channelId, pinnedMessageId: rawMsgId, actorId: principal.id },
        undefined,
        principal.workspaceId
      );
      return { ok: true, channelId, pinnedMessageId: rawMsgId };
    });

    ctx.actions.register('rename_channel', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.message.send');
      const channelId = String(payload.channelId ?? '').trim();
      const name = String(payload.name ?? '').trim();
      if (!channelId) throw new Error('缺少 channelId');
      if (!name || name.length > 60) throw new Error('群名称长度需在 1-60 字之间');
      const ch = await assertStrictChannelMember(channelId, principal);
      if (ch.type !== 'group') throw new Error('仅群聊支持修改名称');
      const isCreatorOrAdmin =
        ch.created_by === principal.id ||
        principal.permissions.includes('*') ||
        principal.roles.includes('admin') ||
        principal.roles.includes('owner');
      if (!isCreatorOrAdmin) {
        const err = new Error('仅群主或管理员可修改群聊名称');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      await ctx.db.query('UPDATE channels SET name = $1 WHERE id = $2', [name, channelId]);
      ctx.events.publish('im.channel.updated', { channelId, name, actorId: principal.id }, undefined, principal.workspaceId);
      return { ok: true, channelId, name };
    });

    ctx.actions.register('search_messages', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.chat.read');
      const channelId = String(payload.channelId ?? '').trim();
      const query = String(payload.query ?? '').trim();
      if (!channelId) throw new Error('缺少 channelId');
      await assertStrictChannelMember(channelId, principal);
      if (!query) return { messages: [], hasMore: false };
      const limit = Math.min(50, Math.max(1, Number(payload.limit ?? 30) || 30));
      const beforeSeq =
        payload.beforeSeq !== undefined && payload.beforeSeq !== null
          ? Math.max(0, Number(payload.beforeSeq) || 0)
          : null;
      const escaped = query.replace(/[\\%_]/g, (m) => `\\${m}`);
      const likePattern = `%${escaped}%`;
      const rawRows =
        beforeSeq !== null && beforeSeq > 0
          ? await ctx.db.query<MessageRow>(
              `SELECT * FROM messages
               WHERE channel_id = $1
                 AND seq < $2
                 AND COALESCE(recalled, FALSE) = FALSE
                 AND text_content ILIKE $3 ESCAPE '\\'
               ORDER BY seq DESC
               LIMIT $4`,
              [channelId, beforeSeq, likePattern, limit + 1]
            )
          : await ctx.db.query<MessageRow>(
              `SELECT * FROM messages
               WHERE channel_id = $1
                 AND COALESCE(recalled, FALSE) = FALSE
                 AND text_content ILIKE $2 ESCAPE '\\'
               ORDER BY seq DESC
               LIMIT $3`,
              [channelId, likePattern, limit + 1]
            );
      const hasMore = rawRows.length > limit;
      const sliced = hasMore ? rawRows.slice(0, limit) : rawRows;
      return {
        messages: sliced.map((r) => serializeMessage(r)),
        hasMore,
      };
    });

    ctx.actions.register('list_candidates', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.chat.read');
      const dir = ctx.identity.getDirectoryProvider();
      const chatBotCap = getChatBotCap();
      const [users, departments, bots, userChannels] = await Promise.all([
        dir.listUsers(principal.workspaceId),
        dir.listDepartments(principal.workspaceId).catch(() => []),
        chatBotCap?.listBots(principal.workspaceId).catch(() => [] as ChatBotDescriptor[]) ??
          Promise.resolve([] as ChatBotDescriptor[]),
        messagingCapability.listChannelsForUser(principal.id, principal.workspaceId).catch(() => []),
      ]);
      const deptNameById = new Map<string, string>();
      for (const d of departments) {
        deptNameById.set(d.id, d.name);
      }
      const groupBotIds = new Set<string>();
      for (const ch of userChannels) {
        if (ch.type === 'group') {
          for (const mid of ch.memberIds) groupBotIds.add(mid);
        }
      }

      const visibleBots: Array<{
        id: string;
        username: string;
        displayName: string;
        departmentId: null;
        roles: string[];
        isBot: true;
        botProvider: string;
        online: boolean;
        description?: string;
        canDirectChat: boolean;
        canAddToGroup: boolean;
        dmPolicy?: string;
      }> = [];

      for (const b of bots) {
        const accessRes = chatBotCap?.canUserAccessBot
          ? await chatBotCap.canUserAccessBot(b.id, principal).catch(() => ({ allowed: true }))
          : { allowed: true };
        const inSharedGroup = groupBotIds.has(b.id);
        if (!accessRes.allowed && !inSharedGroup) continue;
        const dmRes = chatBotCap?.canUserDirectChat
          ? await chatBotCap.canUserDirectChat(b.id, principal).catch(() => ({ allowed: true }))
          : { allowed: true };
        visibleBots.push({
          id: b.id,
          username: b.handle,
          displayName: b.name,
          departmentId: null,
          roles: ['bot'],
          isBot: true,
          botProvider: b.provider,
          online: b.online,
          description: b.description,
          canDirectChat: dmRes.allowed,
          canAddToGroup: accessRes.allowed,
          dmPolicy: b.dmPolicy,
        });
      }

      return {
        users: [
          ...users
            .filter((u) => u.status === 'active')
            .map((u) => ({
              id: u.id,
              username: u.username,
              displayName: u.displayName,
              email: u.email,
              phone: u.phone,
              jobTitle: u.jobTitle,
              employeeNo: u.employeeNo,
              departmentId: u.departmentId,
              departmentName: u.departmentId ? deptNameById.get(u.departmentId) ?? undefined : undefined,
              roles: u.roles,
              status: u.status,
              isBot: false,
            })),
          ...visibleBots,
        ],
      };
    });

    ctx.actions.register('add_members', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.chat.read');
      const channelId = String(payload.channelId ?? '').trim();
      const toAdd = Array.isArray(payload.memberIds) ? payload.memberIds.map(String).filter(Boolean) : [];
      if (!channelId || toAdd.length === 0) {
        throw new Error('请选择要拉入群聊的成员');
      }
      const rows = await ctx.db.query<ChannelRow>('SELECT * FROM channels WHERE id = $1', [channelId]);
      const ch = rows[0];
      if (!ch) throw new Error('群聊不存在');
      if (ch.type !== 'group') throw new Error('单聊不支持添加成员，请创建群聊');

      const currentMembers = JSON.parse(ch.members_json) as string[];
      if (currentMembers.includes('*')) {
        return {
          channel: { id: ch.id, type: ch.type, name: ch.name, memberIds: currentMembers },
          addedIds: [],
        };
      }
      const isMemberOrAdmin =
        currentMembers.includes(principal.id) || principal.permissions.includes('*');
      if (!isMemberOrAdmin) {
        throw new Error('你不在该群聊中，无权邀请成员');
      }

      const addedIds = toAdd.filter((id) => !currentMembers.includes(id));
      const chatBotCap = getChatBotCap();
      if (chatBotCap?.canUserAccessBot && addedIds.length > 0) {
        const wsBots = await chatBotCap.listBots(principal.workspaceId).catch(() => [] as ChatBotDescriptor[]);
        const botIdSet = new Set(wsBots.map((b) => b.id));
        for (const candidateId of addedIds) {
          if (botIdSet.has(candidateId)) {
            const check = await chatBotCap.canUserAccessBot(candidateId, principal);
            if (!check.allowed) {
              const err = new Error(check.reason ?? '无权将他人未共享的私人机器人拉入群聊');
              err.name = 'PermissionDeniedError';
              throw err;
            }
          }
        }
      }
      const nextMembers = Array.from(new Set([...currentMembers, ...toAdd]));
      await ctx.db.query('UPDATE channels SET members_json = $1 WHERE id = $2', [
        JSON.stringify(nextMembers),
        channelId,
      ]);

      if (addedIds.length > 0) {
        const addedNames = await Promise.all(addedIds.map((id) => resolveSenderName(id)));
        await messagingCapability.sendTextMessage({
          channelId,
          senderId: 'system',
          text: `${principal.displayName} 邀请了 ${addedNames.join('、')} 加入群聊`,
        });
      }

      await ctx.security.audit({
        principal,
        action: 'im.group.add_members',
        resource: channelId,
        decision: 'allow',
        metadata: { addedIds },
      });

      const channel = { id: ch.id, type: ch.type, name: ch.name, memberIds: nextMembers };
      ctx.events.publish('im.channel.updated', channel, nextMembers);
      return { channel, addedIds };
    });

    ctx.actions.register('remove_member', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.chat.read');
      const channelId = String(payload.channelId ?? '').trim();
      const memberId = String(payload.memberId ?? '').trim();
      if (!memberId) throw new Error('缺少成员 ID');
      const rows = await ctx.db.query<ChannelRow>('SELECT * FROM channels WHERE id = $1', [channelId]);
      const ch = rows[0];
      if (!ch || ch.type !== 'group') throw new Error('群聊不存在');
      const currentMembers = JSON.parse(ch.members_json) as string[];
      if (currentMembers.includes('*')) throw new Error('全员协同大厅不支持移出成员');

      const canRemove =
        memberId === principal.id ||
        ch.created_by === principal.id ||
        principal.permissions.includes('*');
      if (!canRemove) {
        throw new Error('仅群主、管理员或成员本人可移出群聊');
      }
      const nextMembers = currentMembers.filter((id) => id !== memberId);
      await ctx.db.query('UPDATE channels SET members_json = $1 WHERE id = $2', [
        JSON.stringify(nextMembers),
        channelId,
      ]);
      const removedName = await resolveSenderName(memberId);
      await messagingCapability.sendTextMessage({
        channelId,
        senderId: 'system',
        text:
          memberId === principal.id
            ? `${removedName} 退出了群聊`
            : `${principal.displayName} 将 ${removedName} 移出了群聊`,
      });
      const channel = { id: ch.id, type: ch.type, name: ch.name, memberIds: nextMembers };
      ctx.events.publish('im.channel.updated', channel);
      return { channel };
    });

    ctx.actions.register('create_group', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.group.create');
      const name = String(payload.name ?? '').trim();
      if (!name) throw new Error('群聊名称不能为空');
      const rawMembers = Array.isArray(payload.memberIds) ? payload.memberIds.map(String) : [];
      const chatBotCap = getChatBotCap();
      if (chatBotCap?.canUserAccessBot && rawMembers.length > 0) {
        const wsBots = await chatBotCap.listBots(principal.workspaceId).catch(() => [] as ChatBotDescriptor[]);
        const botIdSet = new Set(wsBots.map((b) => b.id));
        for (const candidateId of rawMembers) {
          if (botIdSet.has(candidateId)) {
            const check = await chatBotCap.canUserAccessBot(candidateId, principal);
            if (!check.allowed) {
              const err = new Error(check.reason ?? '无权将他人未共享的私人机器人拉入新建群聊');
              err.name = 'PermissionDeniedError';
              throw err;
            }
          }
        }
      }
      const members = Array.from(new Set([principal.id, ...rawMembers]));
      const id = `chn_grp_${randomUUID().slice(0, 8)}`;

      await ctx.db.query(
        `INSERT INTO channels (id, workspace_id, type, name, members_json, created_by)
         VALUES ($1, $2, 'group', $3, $4, $5)`,
        [id, principal.workspaceId, name, JSON.stringify(members), principal.id]
      );

      await ctx.security.audit({
        principal,
        action: 'im.group.create',
        resource: id,
        decision: 'allow',
        metadata: { name, memberCount: members.length },
      });

      const channel = { id, type: 'group' as const, name, memberIds: members };
      ctx.events.publish('im.channel.created', channel, members, principal.workspaceId);
      return { channel };
    });

    /** Cross-organization / federated direct message (requires accepted contact in cap:contacts/v1) */
    ctx.actions.register('create_external_direct', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.chat.read');
      const contactsCap = ctx.capabilities.get<ContactsCapabilityV1>('cap:contacts/v1');
      if (!contactsCap) {
        throw new Error('联系人能力 cap:contacts/v1 未启用');
      }
      const peerRef = String(payload.peerHandle ?? payload.peerUserId ?? '').trim();
      if (!peerRef) throw new Error('请选择外部联系人');
      const contact = await contactsCap.getContactByPeer(principal.id, peerRef);
      if (!contact || contact.status !== 'accepted') {
        const err = new Error('对方尚未成为你的已通过外部好友，请先发送好友申请并等待对方同意');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const localDomain = contactsCap.getLocalDomain();
      const myHandle = formatUserHandle(principal.username, localDomain);
      const peerMemberKey = contact.isRemote ? contact.peerHandle : (contact.peerUserId || contact.peerHandle);
      await assertDirectPair(principal.id, peerMemberKey);
      const pairKey = [myHandle.toLowerCase(), contact.peerHandle.toLowerCase()].sort().join('|');
      const hash = createHash('sha256').update(pairKey).digest('hex').slice(0, 16);
      const channelId = `chn_ext_dm_${hash}`;
      const members = Array.from(new Set([principal.id, peerMemberKey]));
      const externalDomains = Array.from(
        new Set([localDomain, contact.peerDomain].filter((d) => Boolean(d)))
      );

      const channel = await messagingCapability.ensureExternalChannel!({
        channelId,
        type: 'direct',
        name: `外部单聊：${principal.displayName} & ${contact.peerDisplayName}`,
        memberIds: members,
        createdBy: principal.id,
        hostDomain: localDomain,
        externalDomains,
        remoteChannelId: contact.isRemote ? channelId : undefined,
      });

      return {
        channel: {
          ...channel,
          name: contact.peerDisplayName,
          isExternal: true,
          scope: 'external' as const,
          hostDomain: localDomain,
          externalDomains,
          peerUser: {
            id: peerMemberKey,
            username: contact.peerUsername,
            displayName: contact.peerDisplayName,
            roles: ['external'],
            isExternal: true,
            peerHandle: contact.peerHandle,
            peerDomain: contact.peerDomain,
          },
        },
      };
    });

    /** Cross-organization / federated external collaborative group (Host-Authoritative on creator's node) */
    ctx.actions.register('create_external_group', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.group.create');
      const name = String(payload.name ?? '').trim();
      if (!name) throw new Error('外部协作群名称不能为空');
      const contactsCap = ctx.capabilities.get<ContactsCapabilityV1>('cap:contacts/v1');
      if (!contactsCap) throw new Error('联系人能力 cap:contacts/v1 未启用');

      const localDomain = contactsCap.getLocalDomain();
      const myHandle = formatUserHandle(principal.username, localDomain);
      const wsUsers = await ctx.identity
        .getDirectoryProvider()
        .listUsers(principal.workspaceId)
        .catch(() => []);
      const wsUserIds = new Set(wsUsers.map((u) => u.id));

      const rawMemberIds = Array.isArray(payload.memberIds) ? payload.memberIds.map(String) : [];
      const rawPeerHandles = Array.isArray(payload.peerHandles) ? payload.peerHandles.map(String) : [];

      const memberIds = new Set<string>([principal.id]);
      const domains = new Set<string>([localDomain]);
      const remoteInvites: Array<{ handle: string; username: string; domain: string }> = [];

      for (const mid of rawMemberIds) {
        if (!mid) continue;
        if (wsUserIds.has(mid)) {
          memberIds.add(mid);
          continue;
        }
        const contact = await contactsCap.getContactByPeer(principal.id, mid);
        if (!contact || contact.status !== 'accepted') {
          const err = new Error(`成员 "${mid}" 不是本组织同事或已通过的外部好友，无法拉入外部协作群`);
          err.name = 'PermissionDeniedError';
          throw err;
        }
        if (contact.isRemote) {
          memberIds.add(contact.peerHandle);
          domains.add(contact.peerDomain);
          remoteInvites.push({
            handle: contact.peerHandle,
            username: contact.peerUsername,
            domain: contact.peerDomain,
          });
        } else if (contact.peerUserId) {
          memberIds.add(contact.peerUserId);
          domains.add(contact.peerDomain);
        }
      }

      for (const h of rawPeerHandles) {
        const parsed = parseUserHandle(h, localDomain);
        if (!parsed) continue;
        const contact = await contactsCap.getContactByPeer(principal.id, parsed.handle);
        if (!contact || contact.status !== 'accepted') {
          const err = new Error(`外部联系人 "${parsed.handle}" 尚未建立好友关系，请先添加好友`);
          err.name = 'PermissionDeniedError';
          throw err;
        }
        domains.add(contact.peerDomain);
        if (contact.isRemote) {
          memberIds.add(contact.peerHandle);
          remoteInvites.push({
            handle: contact.peerHandle,
            username: contact.peerUsername,
            domain: contact.peerDomain,
          });
        } else if (contact.peerUserId) {
          memberIds.add(contact.peerUserId);
        }
      }

      const channelId = `chn_ext_grp_${randomUUID().slice(0, 10)}`;
      const externalDomains = Array.from(domains).filter(Boolean);
      const channel = await messagingCapability.ensureExternalChannel!({
        channelId,
        type: 'group',
        name,
        memberIds: Array.from(memberIds),
        createdBy: principal.id,
        hostDomain: localDomain,
        externalDomains,
      });

      const fedCap = ctx.capabilities.get<FederationCapabilityV1>('cap:federation/v1');
      if (fedCap && fedCap.isEnabled() && remoteInvites.length > 0) {
        const byDomain = new Map<string, string[]>();
        for (const r of remoteInvites) {
          const list = byDomain.get(r.domain) ?? [];
          list.push(r.username);
          byDomain.set(r.domain, list);
        }
        for (const [remoteDomain, usernames] of byDomain.entries()) {
          await fedCap
            .deliverSignedEvent(remoteDomain, 'group.invite', {
              channelId,
              name,
              hostDomain: localDomain,
              creatorHandle: myHandle,
              creatorDisplayName: principal.displayName,
              targetUsernames: usernames,
              externalDomains,
            })
            .catch(() => {});
        }
      }

      await ctx.security.audit({
        principal,
        action: 'im.external_group.create',
        resource: channelId,
        decision: 'allow',
        metadata: { name, memberCount: channel.memberIds.length, externalDomains },
      });

      return {
        channel: {
          ...channel,
          isExternal: true,
          scope: 'external' as const,
          hostDomain: localDomain,
          externalDomains,
        },
      };
    });

    ctx.actions.register('create_direct', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.chat.read');
      const targetUserId = String(payload.targetUserId ?? '').trim();
      if (!targetUserId) throw new Error('请选择单聊对象');
      const wsUsers = await ctx.identity
        .getDirectoryProvider()
        .listUsers(principal.workspaceId)
        .catch(() => []);
      const targetUser = wsUsers.find((u) => u.id === targetUserId) ?? null;
      const wsBots =
        (await getChatBotCap()?.listBots(principal.workspaceId).catch(() => [] as ChatBotDescriptor[])) ??
        [];
      const targetBot = targetUser ? null : (wsBots.find((b) => b.id === targetUserId) ?? null);
      if (!targetUser && !targetBot && targetUserId !== principal.id) {
        const err = new Error('目标成员不在当前团队空间内，无法发起团队内单聊');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      if (targetBot) {
        const dmCheck = await getChatBotCap()?.canUserDirectChat?.(targetBot.id, principal);
        if (dmCheck && !dmCheck.allowed) {
          const err = new Error(dmCheck.reason ?? '你无权与该 OpenClaw 机器人发起单聊，请在群聊中 @它 使用');
          err.name = 'PermissionDeniedError';
          throw err;
        }
      }
      await assertDirectPair(principal.id, targetUserId);
      const targetName = targetUser?.displayName ?? targetBot?.name ?? targetUserId;
      const peerUser = targetUser
        ? {
            id: targetUser.id,
            username: targetUser.username,
            displayName: targetUser.displayName,
            roles: targetUser.roles,
          }
        : targetBot
          ? {
              id: targetBot.id,
              username: targetBot.handle,
              displayName: targetBot.name,
              roles: ['bot'],
              isBot: true,
              botProvider: targetBot.provider,
              online: targetBot.online,
            }
          : undefined;

      const pair = [principal.id, targetUserId].sort();
      const wsPrefix = principal.workspaceId === DEFAULT_WS ? '' : `${principal.workspaceId}_`;
      const deterministicId = `chn_dm_${wsPrefix}${pair.join('_').replace(/[^a-z0-9_]/gi, '')}`;
      const existingDm = await ctx.db.query<ChannelRow>('SELECT * FROM channels WHERE id = $1', [
        deterministicId,
      ]);
      if (existingDm[0]) {
        return {
          channel: {
            id: existingDm[0].id,
            type: 'direct' as const,
            name: targetName,
            rawName: existingDm[0].name,
            memberIds: JSON.parse(existingDm[0].members_json) as string[],
            peerUser,
          },
        };
      }

      const label = `单聊：${principal.displayName} & ${targetName}`;
      await ctx.db.query(
        `INSERT INTO channels (id, workspace_id, type, name, members_json, created_by, scope)
         VALUES ($1, $2, 'direct', $3, $4, $5, 'workspace')`,
        [deterministicId, principal.workspaceId, label, JSON.stringify(pair), principal.id]
      );
      const channel = {
        id: deterministicId,
        type: 'direct' as const,
        name: targetName,
        rawName: label,
        memberIds: pair,
        peerUser,
      };
      ctx.events.publish('im.channel.created', channel, pair, principal.workspaceId);
      return { channel };
    });

    const resolveChannelMemberCount = async (
      ch: ChannelRow | null | undefined,
      workspaceId: string,
      botMap: Map<string, ChatBotDescriptor>
    ): Promise<number> => {
      if (!ch) return 2;
      const rawMembers = JSON.parse(ch.members_json) as string[];
      if (rawMembers.includes('*')) {
        const activeUsers = await ctx.identity
          .getDirectoryProvider()
          .listUsers(workspaceId)
          .catch(() => []);
        return Math.max(1, activeUsers.filter((u) => u.status === 'active').length);
      }
      if (ch.type === 'direct') {
        // Include bot peer in 1-on-1 DM so bot receipt accurately flips 未读 -> 已读
        return rawMembers.length;
      }
      // Exclude conversational bots from human group read-receipt recipient counts
      return rawMembers.filter((id) => !botMap.has(id)).length;
    };

    ctx.actions.register('list_messages', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.chat.read');
      const defaultChId = await ensureWorkspaceGeneralChannel(principal.workspaceId);
      const channelId = String(payload.channelId ?? defaultChId);
      const ch = await assertChannelAccess(channelId, principal);
      const afterSeq = Math.max(0, Number(payload.afterSeq ?? 0) || 0);
      const updatedSinceRaw =
        typeof payload.updatedSince === 'string' && payload.updatedSince.trim()
          ? payload.updatedSince.trim()
          : null;
      const updatedSinceDate =
        updatedSinceRaw && !Number.isNaN(Date.parse(updatedSinceRaw))
          ? new Date(Date.parse(updatedSinceRaw) - 2000).toISOString()
          : null;
      const serverNow = new Date().toISOString();
      const beforeSeq =
        payload.beforeSeq !== undefined && payload.beforeSeq !== null
          ? Math.max(0, Number(payload.beforeSeq) || 0)
          : null;
      const aroundSeq =
        payload.aroundSeq !== undefined && payload.aroundSeq !== null
          ? Math.max(0, Number(payload.aroundSeq) || 0)
          : null;
      const defaultLimit = afterSeq > 0 ? 200 : 80;
      const limit = Math.min(200, Math.max(1, Number(payload.limit ?? defaultLimit) || defaultLimit));

      if (aroundSeq !== null && aroundSeq > 0) {
        await assertStrictChannelMember(channelId, principal);
      }

      const fetchRowsPromise =
        aroundSeq !== null && aroundSeq > 0
          ? (async () => {
              const half = Math.max(10, Math.floor(limit / 2));
              const [beforeRows, afterRows] = await Promise.all([
                ctx.db.query<MessageRow>(
                  `SELECT * FROM messages WHERE channel_id = $1 AND seq <= $2 ORDER BY seq DESC LIMIT $3`,
                  [channelId, aroundSeq, half + 1]
                ),
                ctx.db.query<MessageRow>(
                  `SELECT * FROM messages WHERE channel_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3`,
                  [channelId, aroundSeq, half]
                ),
              ]);
              return [...beforeRows.reverse(), ...afterRows];
            })()
          : afterSeq > 0
            ? ctx.db.query<MessageRow>(
                `SELECT * FROM messages WHERE channel_id = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3`,
                [channelId, afterSeq, limit]
              )
            : beforeSeq !== null && beforeSeq > 0
              ? ctx.db.query<MessageRow>(
                  `SELECT * FROM messages WHERE channel_id = $1 AND seq < $2 ORDER BY seq DESC LIMIT $3`,
                  [channelId, beforeSeq, limit + 1]
                )
              : ctx.db.query<MessageRow>(
                  `SELECT * FROM messages WHERE channel_id = $1 ORDER BY seq DESC LIMIT $2`,
                  [channelId, limit + 1]
                );

      // On incremental `afterSeq > 0` sync, ALSO fetch older messages that were mutated in-place
      // (interactive cards like ended meetings/approvals, recalled messages, emoji reactions) so
      // local IndexedDB caches NEVER stay stuck on stale card buttons!
      const fetchUpdatedRowsPromise =
        afterSeq > 0
          ? updatedSinceDate
            ? ctx.db.query<MessageRow>(
                `SELECT * FROM messages
                 WHERE channel_id = $1 AND seq <= $2
                   AND (updated_at >= $3::timestamptz OR msg_type = 'card')
                 ORDER BY seq DESC LIMIT 40`,
                [channelId, afterSeq, updatedSinceDate]
              )
            : ctx.db.query<MessageRow>(
                `SELECT * FROM messages
                 WHERE channel_id = $1 AND seq <= $2
                   AND (msg_type = 'card' OR updated_at > created_at)
                 ORDER BY seq DESC LIMIT 40`,
                [channelId, afterSeq]
              )
          : Promise.resolve([] as MessageRow[]);

      const [rawRows, mutatedRows, imSettings, allBots] = await Promise.all([
        fetchRowsPromise,
        fetchUpdatedRowsPromise,
        getImSettings(principal.workspaceId),
        getChatBotCap()?.listBots(principal.workspaceId).catch(() => [] as ChatBotDescriptor[]) ??
          Promise.resolve([] as ChatBotDescriptor[]),
      ]);

      let hasMore = false;
      let rows = rawRows;
      if (aroundSeq !== null && aroundSeq > 0) {
        const half = Math.max(10, Math.floor(limit / 2));
        const beforeCount = rawRows.filter((r) => Number(r.seq) <= aroundSeq).length;
        hasMore = beforeCount > half;
        rows = hasMore ? rawRows.slice(1) : rawRows;
      } else if (afterSeq === 0) {
        if (rawRows.length > limit) {
          hasMore = true;
          rows = rawRows.slice(0, limit).reverse();
        } else {
          rows = [...rawRows].reverse();
        }
      }

      const byId = new Map(rows.map((r) => [r.id, r]));
      // Resolve any reply targets that live outside this incremental/paginated slice
      const missingReplyIds = Array.from(
        new Set(
          rows
            .map((r) => r.reply_to_id)
            .filter((rid): rid is string => Boolean(rid && !byId.has(rid)))
        )
      );
      if (missingReplyIds.length > 0) {
        const replyRows = await ctx.db.query<MessageRow>(
          `SELECT * FROM messages WHERE id = ANY($1::text[])`,
          [missingReplyIds]
        );
        for (const rr of replyRows) byId.set(rr.id, rr);
      }

      const botMap = new Map(allBots.map((b) => [b.id, b]));
      const readsByMsg = new Map<string, string[]>();
      let memberCount = 2;
      let readReceiptUpdates:
        | Record<
            string,
            {
              readByUserIds: string[];
              readCount: number;
              unreadCount: number;
              totalRecipients: number;
            }
          >
        | undefined;

      if (imSettings.readReceiptsEnabled && ch && (rows.length > 0 || afterSeq > 0)) {
        const [readRows, resolvedCount] = await Promise.all([
          ctx.db.query<{ message_id: string; user_id: string }>(
            'SELECT message_id, user_id FROM message_reads WHERE channel_id = $1',
            [channelId]
          ),
          resolveChannelMemberCount(ch, principal.workspaceId, botMap),
        ]);
        memberCount = resolvedCount;
        for (const rr of readRows) {
          const list = readsByMsg.get(rr.message_id) ?? [];
          list.push(rr.user_id);
          readsByMsg.set(rr.message_id, list);
        }

        // On incremental afterSeq sync, also include fresh read-receipt summaries for recent self-sent messages
        if (afterSeq > 0) {
          const recentSelfMsgs = await ctx.db.query<{ id: string }>(
            `SELECT id FROM messages
             WHERE channel_id = $1 AND sender_id = $2 AND COALESCE(recalled, FALSE) = FALSE
             ORDER BY seq DESC LIMIT 40`,
            [channelId, principal.id]
          );
          if (recentSelfMsgs.length > 0) {
            const totalRecipients = Math.max(0, memberCount - 1);
            readReceiptUpdates = {};
            for (const sm of recentSelfMsgs) {
              const readers = (readsByMsg.get(sm.id) ?? []).filter(
                (uid) => uid !== principal.id && (ch.type === 'direct' || !botMap.has(uid))
              );
              readReceiptUpdates[sm.id] = {
                readByUserIds: readers,
                readCount: readers.length,
                unreadCount: Math.max(0, totalRecipients - readers.length),
                totalRecipients,
              };
            }
          }
        }
      }

      const serializeWithReceipt = (r: MessageRow) => {
        const bot = botMap.get(r.sender_id);
        const base = {
          ...serializeMessage(r, byId),
          ...(bot ? { senderIsBot: true, senderBotProvider: bot.provider } : {}),
        };
        if (!imSettings.readReceiptsEnabled || r.recalled || r.sender_id === 'system' || bot) {
          return base;
        }
        const readers = (readsByMsg.get(r.id) ?? []).filter(
          (uid) => uid !== r.sender_id && (ch?.type === 'direct' || !botMap.has(uid))
        );
        const totalRecipients = Math.max(0, memberCount - 1);
        const readCount = readers.length;
        const unreadCount = Math.max(0, totalRecipients - readCount);
        return {
          ...base,
          readReceipt: {
            readByUserIds: readers,
            readCount,
            unreadCount,
            totalRecipients,
          },
        };
      };

      const messages = rows.map(serializeWithReceipt);
      const updatedMessages =
        mutatedRows.length > 0 ? mutatedRows.reverse().map(serializeWithReceipt) : undefined;

      const latestSeq = messages.length > 0 ? messages[messages.length - 1]!.seq : afterSeq;
      let pinnedMessage: ReturnType<typeof serializeMessage> | null = null;
      if (ch?.pinned_message_id) {
        const pinnedRow =
          byId.get(ch.pinned_message_id) ??
          (
            await ctx.db.query<MessageRow>(
              'SELECT * FROM messages WHERE id = $1 AND channel_id = $2',
              [ch.pinned_message_id, channelId]
            )
          )[0];
        if (pinnedRow && !pinnedRow.recalled) {
          pinnedMessage = serializeMessage(pinnedRow, byId);
        }
      }
      return {
        messages,
        imSettings,
        hasMore,
        latestSeq,
        serverNow,
        pinnedMessage,
        ...(readReceiptUpdates ? { readReceiptUpdates } : {}),
        ...(updatedMessages ? { updatedMessages } : {}),
      };
    });

    ctx.actions.register('mark_channel_read', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.chat.read');
      const defaultChId = await ensureWorkspaceGeneralChannel(principal.workspaceId);
      const channelId = String(payload.channelId ?? defaultChId).trim();
      await assertChannelAccess(channelId, principal);
      const upToMessageId = payload.upToMessageId ? String(payload.upToMessageId).trim() : null;

      let maxSeq: number | null = null;
      if (upToMessageId) {
        const ref = await ctx.db.query<{ seq: number }>(
          'SELECT seq FROM messages WHERE id = $1 AND channel_id = $2',
          [upToMessageId, channelId]
        );
        if (ref[0]) maxSeq = Number(ref[0].seq);
      }

      // Single atomic bulk INSERT ... SELECT (eliminates N+1 per-message INSERT round-trips)
      const insertedRows =
        maxSeq !== null
          ? await ctx.db.query<{ message_id: string }>(
              `INSERT INTO message_reads (message_id, channel_id, user_id, user_name, read_at)
               SELECT m.id, $1, $3, $4, NOW()
               FROM messages m
               WHERE m.channel_id = $1
                 AND m.seq <= $2
                 AND m.sender_id <> $3
                 AND m.sender_id <> 'system'
                 AND COALESCE(m.recalled, FALSE) = FALSE
                 AND NOT EXISTS (
                   SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.user_id = $3
                 )
               ON CONFLICT (message_id, user_id) DO NOTHING
               RETURNING message_id`,
              [channelId, maxSeq, principal.id, principal.displayName]
            )
          : await ctx.db.query<{ message_id: string }>(
              `INSERT INTO message_reads (message_id, channel_id, user_id, user_name, read_at)
               SELECT m.id, $1, $2, $3, NOW()
               FROM messages m
               WHERE m.channel_id = $1
                 AND m.sender_id <> $2
                 AND m.sender_id <> 'system'
                 AND COALESCE(m.recalled, FALSE) = FALSE
                 AND NOT EXISTS (
                   SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.user_id = $2
                 )
               ON CONFLICT (message_id, user_id) DO NOTHING
               RETURNING message_id`,
              [channelId, principal.id, principal.displayName]
            );

      const messageIds = insertedRows.map((r) => r.message_id);
      const readAt = new Date().toISOString();

      if (messageIds.length > 0) {
        const targetUsers = await getChannelTargetUsers(channelId);
        ctx.events.publish(
          'im.messages.read',
          {
            channelId,
            messageIds,
            readerId: principal.id,
            readerName: principal.displayName,
            readAt,
          },
          targetUsers
        );
      }

      return { channelId, markedCount: messageIds.length, messageIds };
    });

    ctx.actions.register('get_message_read_status', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.chat.read');
      const messageId = String(payload.messageId ?? '').trim();
      if (!messageId) throw new Error('缺少 messageId');

      const msgRows = await ctx.db.query<MessageRow>('SELECT * FROM messages WHERE id = $1', [
        messageId,
      ]);
      const msg = msgRows[0];
      if (!msg) throw new Error('消息不存在');
      const ch = await assertChannelAccess(msg.channel_id, principal);
      if (!ch) throw new Error('会话不存在');

      const settings = await getImSettings(principal.workspaceId);
      if (!settings.readReceiptsEnabled) {
        return {
          enabled: false,
          showDetail: false,
          messageId,
          readCount: 0,
          unreadCount: 0,
          totalRecipients: 0,
          readBy: [],
          unreadBy: [],
        };
      }

      const allUsers = await ctx.identity
        .getDirectoryProvider()
        .listUsers(principal.workspaceId)
        .catch(() => []);
      const userMap = new Map(allUsers.map((u) => [u.id, u]));

      const rawMembers = JSON.parse(ch.members_json) as string[];
      const recipientIds = rawMembers.includes('*')
        ? allUsers.filter((u) => u.status === 'active' && u.id !== msg.sender_id).map((u) => u.id)
        : rawMembers.filter((id) => id !== msg.sender_id);

      const readRows = await ctx.db.query<MessageReadRow>(
        'SELECT * FROM message_reads WHERE message_id = $1 ORDER BY read_at ASC',
        [messageId]
      );
      const readMap = new Map(
        readRows.filter((r) => r.user_id !== msg.sender_id).map((r) => [r.user_id, r])
      );

      const readBy = [...readMap.values()].map((r) => {
        const u = userMap.get(r.user_id);
        return {
          userId: r.user_id,
          username: u?.username ?? r.user_id,
          displayName: u?.displayName ?? (r.user_name || r.user_id),
          readAt: typeof r.read_at === 'string' ? r.read_at : r.read_at.toISOString(),
        };
      });

      const unreadBy = recipientIds
        .filter((uid) => !readMap.has(uid))
        .map((uid) => {
          const u = userMap.get(uid);
          return {
            userId: uid,
            username: u?.username ?? uid,
            displayName: u?.displayName ?? uid,
          };
        });

      const showDetail =
        ch.type === 'direct' || settings.showGroupReadDetail || canManageImSettings(principal);

      return {
        enabled: true,
        showDetail,
        messageId,
        readCount: readBy.length,
        unreadCount: unreadBy.length,
        totalRecipients: Math.max(recipientIds.length, readBy.length),
        readBy: showDetail ? readBy : [],
        unreadBy: showDetail ? unreadBy : [],
      };
    });

    type SendMessageResult = {
      messageId: string;
      seq: number;
      createdAt: string;
      message: ReturnType<typeof serializeMessage>;
    };
    const recentSentByClientId = new Map<string, { result: SendMessageResult; expiresAt: number }>();
    const recentSentByFingerprint = new Map<string, { result: SendMessageResult; expiresAt: number }>();
    const inFlightSends = new Map<string, Promise<SendMessageResult>>();

    const pruneSendDedupCaches = () => {
      const now = Date.now();
      for (const [k, v] of recentSentByClientId) {
        if (v.expiresAt <= now) recentSentByClientId.delete(k);
      }
      for (const [k, v] of recentSentByFingerprint) {
        if (v.expiresAt <= now) recentSentByFingerprint.delete(k);
      }
    };

    ctx.actions.register('send_message', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.message.send');
      const defaultChId = await ensureWorkspaceGeneralChannel(principal.workspaceId);
      const channelId = String(payload.channelId ?? defaultChId);
      const targetCh = await assertChannelAccess(channelId, principal);
      await assertDirectSend(targetCh, principal.id);

      // Enforce per-bot DM access control even for pre-existing DM channels
      const chatBotCapPre = getChatBotCap();
      if (chatBotCapPre?.canUserDirectChat && principal.id !== 'system') {
        if (targetCh && targetCh.type === 'direct') {
          const dmMembers = JSON.parse(targetCh.members_json) as string[];
          const peerId = dmMembers.find((id) => id !== principal.id);
          if (peerId) {
            const peerBot = await chatBotCapPre.getBotById(peerId).catch(() => null);
            if (peerBot) {
              const dmCheck = await chatBotCapPre.canUserDirectChat(peerBot.id, principal);
              if (!dmCheck.allowed) {
                const err = new Error(
                  dmCheck.reason ?? '你已无权与该 OpenClaw 机器人单聊，请在群聊中 @它 使用'
                );
                err.name = 'PermissionDeniedError';
                throw err;
              }
            }
          }
        }
      }

      const rawText = String(payload.text ?? '').trim();
      const rawAtts = Array.isArray(payload.attachments) ? payload.attachments : [];
      const attachments: ChatAttachment[] = rawAtts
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
              : inferAttachmentKind(mimeType, filename);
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

      if (!rawText && attachments.length === 0) {
        throw new Error('消息内容或附件不能同时为空');
      }

      const replyToId = payload.replyToId ? String(payload.replyToId).trim() : null;
      const clientMsgId =
        typeof payload.clientMsgId === 'string' && payload.clientMsgId.trim()
          ? payload.clientMsgId.trim().slice(0, 80)
          : '';
      const mentions = Array.isArray(payload.mentions)
        ? payload.mentions.map(String).filter(Boolean).slice(0, 30)
        : [];

      pruneSendDedupCaches();
      const now = Date.now();
      const cidKey = clientMsgId ? `cid:${channelId}:${principal.id}:${clientMsgId}` : '';
      const fpKey = !clientMsgId
        ? `fp:${channelId}:${principal.id}:${replyToId ?? ''}:${rawText}:${attachments.map((a) => a.url).join(',')}`
        : '';

      if (cidKey) {
        const hit = recentSentByClientId.get(cidKey);
        if (hit && hit.expiresAt > now) return hit.result;
        const pending = inFlightSends.get(cidKey);
        if (pending) return pending;
      } else if (fpKey) {
        const hit = recentSentByFingerprint.get(fpKey);
        if (hit && hit.expiresAt > now) return hit.result;
        const pending = inFlightSends.get(fpKey);
        if (pending) return pending;
      }

      const dedupKey = cidKey || fpKey;
      const runSend = async (): Promise<SendMessageResult> => {
        // Durable DB-backed idempotency: survives restarts, >60s offline retries, and lost HTTP responses
        if (clientMsgId) {
          const existingRows = await ctx.db.query<MessageRow>(
            'SELECT * FROM messages WHERE channel_id = $1 AND sender_id = $2 AND client_msg_id = $3 LIMIT 1',
            [channelId, principal.id, clientMsgId]
          );
          if (existingRows[0]) {
            let existingReplyLookup: Map<string, MessageRow> | undefined;
            if (existingRows[0].reply_to_id) {
              const refRows = await ctx.db.query<MessageRow>('SELECT * FROM messages WHERE id = $1', [
                existingRows[0].reply_to_id,
              ]);
              if (refRows[0]) existingReplyLookup = new Map([[refRows[0].id, refRows[0]]]);
            }
            const existingSaved = serializeMessage(existingRows[0], existingReplyLookup);
            const dupRes: SendMessageResult = {
              messageId: existingSaved.id,
              seq: existingSaved.seq,
              createdAt: existingSaved.createdAt,
              message: existingSaved,
            };
            if (cidKey) {
              recentSentByClientId.set(cidKey, { result: dupRes, expiresAt: Date.now() + 60_000 });
            }
            return dupRes;
          }
        }

        // Allow downstream plugins (e.g. DLP / encryption / moderation) to intercept before send
        const hooked = await ctx.hooks.emit(
          'im.message.beforeSend',
          { channelId, text: rawText, senderId: principal.id },
          principal
        );

        if (hooked.channelId !== channelId) {
          const redirected = await assertChannelAccess(hooked.channelId, principal);
          await assertDirectSend(redirected, principal.id);
        }
        const msgId = `msg_${randomUUID().slice(0, 10)}`;
        const senderName = await resolveSenderName(principal.id);
        let insertedRow: MessageRow | undefined;
        try {
          const rows = await ctx.db.query<MessageRow>(
            `INSERT INTO messages
             (id, channel_id, sender_id, sender_name, msg_type, text_content, attachments_json, reply_to_id, mentions_json, client_msg_id, delivery_state)
             VALUES ($1, $2, $3, $4, 'text', $5, $6, $7, $8, $9, 'server_accepted') RETURNING *`,
            [
              msgId,
              hooked.channelId,
              principal.id,
              senderName,
              hooked.text,
              attachments.length > 0 ? JSON.stringify(attachments) : null,
              replyToId,
              mentions.length > 0 ? JSON.stringify(mentions) : null,
              clientMsgId || null,
            ]
          );
          insertedRow = rows[0];
        } catch (err) {
          if (clientMsgId && /unique|duplicate/i.test(err instanceof Error ? err.message : String(err))) {
            const raceRows = await ctx.db.query<MessageRow>(
              'SELECT * FROM messages WHERE channel_id = $1 AND sender_id = $2 AND client_msg_id = $3 LIMIT 1',
              [hooked.channelId, principal.id, clientMsgId]
            );
            if (raceRows[0]) {
              const dupSaved = serializeMessage(raceRows[0]);
              return {
                messageId: dupSaved.id,
                seq: dupSaved.seq,
                createdAt: dupSaved.createdAt,
                message: dupSaved,
              };
            }
          }
          throw err;
        }

        let replyLookup: Map<string, MessageRow> | undefined;
        if (replyToId) {
          const refRows = await ctx.db.query<MessageRow>('SELECT * FROM messages WHERE id = $1', [
            replyToId,
          ]);
          if (refRows[0]) replyLookup = new Map([[refRows[0].id, refRows[0]]]);
        }

        const baseSaved = serializeMessage(insertedRow!, replyLookup);
        const [chRows, imSettings, allBots] = await Promise.all([
          ctx.db.query<ChannelRow>('SELECT * FROM channels WHERE id = $1', [hooked.channelId]),
          getImSettings(principal.workspaceId),
          getChatBotCap()?.listBots(principal.workspaceId).catch(() => [] as ChatBotDescriptor[]) ??
            Promise.resolve([] as ChatBotDescriptor[]),
        ]);
        const ch = chRows[0];
        const botMap = new Map(allBots.map((b) => [b.id, b]));
        let saved: ReturnType<typeof serializeMessage> & {
          readReceipt?: {
            readByUserIds: string[];
            readCount: number;
            unreadCount: number;
            totalRecipients: number;
          };
        } = baseSaved;
        if (imSettings.readReceiptsEnabled && principal.id !== 'system' && !botMap.has(principal.id) && ch) {
          const memberCount = await resolveChannelMemberCount(ch, principal.workspaceId, botMap);
          const totalRecipients = Math.max(0, memberCount - 1);
          saved = {
            ...baseSaved,
            readReceipt: {
              readByUserIds: [],
              readCount: 0,
              unreadCount: totalRecipients,
              totalRecipients,
            },
          };
        }

        const targetUsers = await getChannelTargetUsers(hooked.channelId);
        const publishWsId = ch?.workspace_id || principal.workspaceId;
        const localTargets = targetUsers?.filter((id) => !id.startsWith('@'));
        const publish = () => ctx.events.publish('im.message.created', saved, localTargets, publishWsId);
        if (ch?.type !== 'direct') publish();

        // Phase C: Relay message over signed federation (cap:federation/v1) for remote peers in external channels
        // Honest delivery state machine: never claim 'remote_accepted' unless the peer site confirmed receipt!
        let nextDeliveryState: 'server_accepted' | 'remote_queued' | 'remote_accepted' | 'failed' = 'server_accepted';
        let nextDeliveryErrorCode: string | null = null;
        let nextDeliveryError: string | null = null;

        if (ch && (ch.is_external || ch.workspace_id === GLOBAL_WORKSPACE_ID) && principal.id !== 'system') {
          const fedCap = ctx.capabilities.get<FederationCapabilityV1>('cap:federation/v1');
          const contactsCap = ctx.capabilities.get<ContactsCapabilityV1>('cap:contacts/v1');
          if (fedCap && fedCap.isEnabled()) {
            const localDomain = fedCap.getLocalDomain() || contactsCap?.getLocalDomain() || 'local';
            const fromHandle = formatUserHandle(principal.username, localDomain);
            const members = JSON.parse(ch.members_json) as string[];
            const remoteTargets = members
              .map((m) => (m.startsWith('@') ? parseUserHandle(m, localDomain) : null))
              .filter((p): p is NonNullable<typeof p> => Boolean(p && p.isRemote));

            let attemptedRemote = 0;
            let deliveredRemote = 0;
            let queuedRemote = 0;

            if (ch.type === 'direct' && remoteTargets.length > 0) {
              for (const target of remoteTargets) {
                attemptedRemote += 1;
                const delivery = await fedCap
                  .deliverSignedEvent(target.domain, 'dm.message', {
                    channelId: ch.remote_channel_id || ch.id,
                    localChannelId: ch.id,
                    localSenderId: principal.id,
                    sourceMessageId: saved.id,
                    targetUsername: target.username,
                    fromHandle,
                    fromUsername: principal.username,
                    fromDomain: localDomain,
                    fromDisplayName: saved.senderName,
                    text: saved.text ?? '',
                    attachments: saved.attachments,
                    seq: saved.seq,
                  })
                  .catch(() => null);
                if (delivery?.rejected) {
                  // A permanent refusal is not a queued send. Do not publish a ghost message.
                  await ctx.db.query('DELETE FROM messages WHERE id = $1', [saved.id]);
                  throw dmDenied();
                }
                if (delivery?.ok) deliveredRemote += 1;
                else queuedRemote += 1;
              }
            } else if (ch.type === 'group') {
              const hostDomain = (ch.host_domain || '').trim().toLowerCase();
              if (hostDomain && hostDomain !== localDomain && hostDomain !== 'local') {
                attemptedRemote += 1;
                const delivery = await fedCap
                  .deliverSignedEvent(hostDomain, 'group.message.submit', {
                    channelId: ch.remote_channel_id || ch.id,
                    localChannelId: ch.id,
                    localSenderId: principal.id,
                    sourceMessageId: saved.id,
                    fromHandle,
                    fromUsername: principal.username,
                    fromDomain: localDomain,
                    fromDisplayName: saved.senderName,
                    text: saved.text ?? '',
                    attachments: saved.attachments,
                  })
                  .catch(() => null);
                if (delivery?.rejected) {
                  nextDeliveryState = 'failed';
                  nextDeliveryErrorCode = 'rejected_by_peer';
                  nextDeliveryError = '主办方站点拒绝接收该群消息（可能已被移出群聊）';
                } else if (delivery?.ok) {
                  deliveredRemote += 1;
                } else {
                  queuedRemote += 1;
                }
              } else if (remoteTargets.length > 0) {
                const domains = Array.from(new Set(remoteTargets.map((r) => r.domain)));
                for (const d of domains) {
                  attemptedRemote += 1;
                  const delivery = await fedCap
                    .deliverSignedEvent(d, 'group.message.deliver', {
                      channelId: ch.id,
                      localChannelId: ch.id,
                      localSenderId: principal.id,
                      sourceMessageId: saved.id,
                      groupName: ch.name,
                      hostDomain: localDomain,
                      fromHandle,
                      fromDisplayName: saved.senderName,
                      text: saved.text ?? '',
                      attachments: saved.attachments,
                      seq: saved.seq,
                      targetUsernames: remoteTargets
                        .filter((r) => r.domain === d)
                        .map((r) => r.username),
                    })
                    .catch(() => null);
                  if (delivery?.ok) deliveredRemote += 1;
                  else queuedRemote += 1;
                }
              }
            }

            if (attemptedRemote > 0 && nextDeliveryState !== 'failed') {
              if (queuedRemote > 0) {
                nextDeliveryState = 'remote_queued';
                nextDeliveryErrorCode = 'remote_offline';
                nextDeliveryError = '对方站点暂离线，已进入补投队列';
              } else if (deliveredRemote === attemptedRemote) {
                nextDeliveryState = 'remote_accepted';
              }
            }
          }
        }

        if (nextDeliveryState !== 'server_accepted') {
          await ctx.db.query(
            `UPDATE messages
             SET delivery_state = $1, delivery_error_code = $2, delivery_error = $3, updated_at = NOW()
             WHERE id = $4`,
            [nextDeliveryState, nextDeliveryErrorCode, nextDeliveryError, saved.id]
          );
          saved = {
            ...saved,
            deliveryState: nextDeliveryState,
            deliveryErrorCode: nextDeliveryErrorCode ?? undefined,
            deliveryError: nextDeliveryError ?? undefined,
          };
          if (ch?.type !== 'direct') {
            ctx.events.publish('im.message.updated', saved, localTargets, publishWsId);
          }
        }

        if (ch?.type === 'direct') publish();

        // Forward human messages asynchronously to any subscribed chat-bot channel bridges (e.g. OpenClaw)
        const chatBots = getChatBotCap();
        if (chatBots && principal.id !== 'system' && ch) {
          const memberIds = JSON.parse(ch.members_json) as string[];
          const replyRef = replyToId ? replyLookup?.get(replyToId) : undefined;
          void Promise.resolve(
            chatBots.onChatMessage({
              workspaceId: principal.workspaceId,
              channelId: ch.id,
              channelType: ch.type,
              channelName: ch.name,
              memberIds,
              messageId: saved.id,
              seq: saved.seq,
              senderId: principal.id,
              senderName: saved.senderName,
              senderUsername: principal.username,
              text: saved.text ?? '',
              mentions: saved.mentions,
              replyToId: saved.replyToId,
              replyToSenderId: replyRef?.sender_id,
              attachments: saved.attachments,
              createdAt: saved.createdAt,
            })
          ).catch(() => {});
        }

        const result: SendMessageResult = {
          messageId: saved.id,
          seq: saved.seq,
          createdAt: saved.createdAt,
          message: saved,
        };
        if (cidKey) {
          recentSentByClientId.set(cidKey, { result, expiresAt: Date.now() + 60_000 });
        } else if (fpKey) {
          recentSentByFingerprint.set(fpKey, { result, expiresAt: Date.now() + 1_200 });
        }
        return result;
      };

      const promise = runSend().finally(() => {
        if (dedupKey) inFlightSends.delete(dedupKey);
      });
      if (dedupKey) inFlightSends.set(dedupKey, promise);
      return promise;
    });

    ctx.actions.register('toggle_reaction', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.chat.read');
      const messageId = String(payload.messageId ?? '').trim();
      const emoji = String(payload.emoji ?? '').trim().slice(0, 16);
      if (!messageId || !emoji) throw new Error('缺少 messageId 或表情');

      const rows = await ctx.db.query<MessageRow>('SELECT * FROM messages WHERE id = $1', [
        messageId,
      ]);
      const msg = rows[0];
      if (!msg) throw new Error('消息不存在');
      await assertChannelAccess(msg.channel_id, principal);
      if (msg.recalled) throw new Error('已撤回消息不支持表态');

      const reactions: Record<string, ChatReactionUser[]> = msg.reactions_json
        ? (JSON.parse(msg.reactions_json) as Record<string, ChatReactionUser[]>)
        : {};
      const list = reactions[emoji] ?? [];
      const existsIdx = list.findIndex((u) => u.userId === principal.id);
      if (existsIdx >= 0) {
        list.splice(existsIdx, 1);
      } else {
        list.push({ userId: principal.id, displayName: principal.displayName });
      }
      if (list.length === 0) {
        delete reactions[emoji];
      } else {
        reactions[emoji] = list;
      }

      const updatedRows = await ctx.db.query<MessageRow>(
        'UPDATE messages SET reactions_json = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
        [Object.keys(reactions).length > 0 ? JSON.stringify(reactions) : null, messageId]
      );
      const updated = serializeMessage(updatedRows[0]!);
      const targetUsers = await getChannelTargetUsers(msg.channel_id);
      ctx.events.publish('im.message.updated', { ...updated, actorId: principal.id }, targetUsers);
      return { message: updated };
    });

    ctx.actions.register('recall_message', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'im.message.send');
      const messageId = String(payload.messageId ?? '').trim();
      if (!messageId) throw new Error('缺少 messageId');

      const rows = await ctx.db.query<MessageRow>('SELECT * FROM messages WHERE id = $1', [
        messageId,
      ]);
      const msg = rows[0];
      if (!msg) throw new Error('消息不存在');
      await assertChannelAccess(msg.channel_id, principal);

      const canRecall = msg.sender_id === principal.id || principal.permissions.includes('*');
      if (!canRecall) {
        const err = new Error('仅发送者本人或管理员可撤回消息');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const updatedRows = await ctx.db.query<MessageRow>(
        `UPDATE messages
         SET recalled = TRUE, text_content = '', attachments_json = NULL, card_json = NULL, updated_at = NOW()
         WHERE id = $1 RETURNING *`,
        [messageId]
      );
      const updated = serializeMessage(updatedRows[0]!);
      await ctx.security.audit({
        principal,
        action: 'im.message.recall',
        resource: messageId,
        decision: 'allow',
        metadata: { channelId: msg.channel_id },
      });
      const targetUsers = await getChannelTargetUsers(msg.channel_id);
      ctx.events.publish('im.message.updated', { ...updated, actorId: principal.id }, targetUsers);
      return { message: updated };
    });

    // ==================== AI Tools ====================

    ctx.tools.register('list_channels', async (_args, { principal }) => {
      return ctx.actions.invoke(ctx.pluginId, 'list_channels', {}, principal);
    });

    ctx.tools.register('send_message', async (args, { principal }) => {
      const defaultChId = await ensureWorkspaceGeneralChannel(principal.workspaceId);
      return ctx.actions.invoke(
        ctx.pluginId,
        'send_message',
        {
          channelId: args.channelId ?? defaultChId,
          text: args.text,
        },
        principal
      );
    });
  },

  async exportData(ctx) {
    // Enforce member 1-on-1 DM privacy boundary consistently across ALL export paths
    const [channels, messages] = await Promise.all([
      ctx.db.query(`SELECT * FROM channels WHERE type <> 'direct' ORDER BY created_at ASC`),
      ctx.db.query(
        `SELECT m.* FROM messages m
         JOIN channels c ON c.id = m.channel_id
         WHERE c.type <> 'direct'
         ORDER BY m.seq ASC`
      ),
    ]);
    return {
      channels,
      messages,
      excluded: ['private_direct_messages'],
    };
  },
});
