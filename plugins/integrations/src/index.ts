import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type {
  CardTone,
  InteractiveCard,
  MessagingCapabilityV1,
  Principal,
} from '@nebulaloom/protocol';
import { definePlugin } from '@nebulaloom/sdk';
import { EgressGuard, generateSecureToken, sha256Hex } from '@nebulaloom/security';

const egressGuard = new EgressGuard();

function assertWebhookEgressUrl(targetUrl: string, allowPrivate: boolean): void {
  const parsed = new URL(targetUrl);
  if (parsed.hostname === '169.254.169.254' || parsed.hostname === 'metadata.google.internal') {
    throw new Error(`SSRF Guard: cloud metadata host "${parsed.hostname}" is unconditionally blocked`);
  }
  const check = egressGuard.checkUrl(targetUrl, {
    allowedHosts: [parsed.hostname],
    allowPrivateNetwork: allowPrivate,
  });
  if (!check.allowed) {
    throw new Error(check.reason);
  }
}

export interface InboundWebhookRequest {
  token: string;
  rawBody: string;
  body: Record<string, unknown>;
  signatureHeader?: string;
  timestampHeader?: string;
}

export interface InboundWebhookResult {
  ok: boolean;
  botId: string;
  botName: string;
  channelId: string;
  messageId: string;
}

export interface IntegrationsCapabilityV1 {
  handleInboundWebhook(req: InboundWebhookRequest): Promise<InboundWebhookResult>;
}

interface BotRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  channel_id: string;
  token_hash: string;
  token_preview: string;
  require_hmac: boolean;
  enabled: boolean;
  hit_count: number;
  last_hit_at: Date | string | null;
  created_by: string;
  created_at: Date | string;
}

interface OutboundRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  name: string;
  target_url: string;
  topics_json: string;
  allow_private: boolean;
  enabled: boolean;
  created_by: string;
  created_at: Date | string;
}

interface DeliveryLogRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  direction: 'inbound' | 'outbound';
  target_id: string;
  target_name: string;
  event_topic: string;
  status_code: number;
  ok: boolean;
  latency_ms: number;
  summary: string;
  created_at: Date | string;
}

const SUBSCRIBABLE_TOPICS = [
  'im.message',
  'oa.approval',
  'tasks.updated',
  'docs.updated',
  'rtc.tytalk.started',
  'kernel.plugin.changed',
] as const;

function computeHmacSignature(secret: string, timestamp: string, rawBody: string): string {
  const payload = timestamp ? `${timestamp}.${rawBody}` : rawBody;
  return `sha256=${createHmac('sha256', secret).update(payload, 'utf8').digest('hex')}`;
}

function safeEqualSig(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function normalizeTone(raw: unknown): CardTone {
  const s = String(raw ?? 'info').toLowerCase();
  if (s === 'neutral' || s === 'info' || s === 'success' || s === 'warning' || s === 'danger') {
    return s;
  }
  return 'info';
}

const SYSTEM_BOT_PRINCIPAL: Principal = {
  id: 'sys_webhook_bot',
  workspaceId: 'ws_default',
  type: 'system',
  username: 'webhook-bot',
  displayName: 'Webhook 机器人',
  roles: ['system'],
  permissions: ['im.message.send'],
  isLocalSingleUser: false,
};

export const integrationsPlugin = definePlugin({
  manifest: {
    id: 'official.integrations',
    name: '开放集成、群机器人与 Webhook 引擎',
    version: '1.0.0',
    description:
      '群机器人与开放事件订阅平台：支持外部系统通过 Webhook 向任意群聊推送消息或 A2UI 卡片（支持 HMAC-SHA256 验签），以及将组织内事件实时安全推送至外部业务系统（内置 SSRF 出站防火墙与投递日志）。',
    author: 'NebulaLoom Official',
    category: 'business',
    runtime: 'in-process-trusted',
    pricing: { model: 'free', licenseCheck: 'none', priceLabel: '官方开源免费' },
    provides: [
      {
        capability: 'cap:integrations/v1',
        description: '入站自定义群机器人与出站事件签名 Webhook 投递引擎',
      },
    ],
    consumes: [{ capability: 'cap:messaging/v1', required: false }],
    permissions: {
      declare: [
        {
          key: 'integrations.read',
          name: '查看群机器人、Webhook 配置与投递日志',
          defaultRoles: ['owner', 'admin', 'manager'],
          riskLevel: 'read',
        },
        {
          key: 'integrations.manage',
          name: '创建/启停/删除群机器人与出站 Webhook',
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
          id: 'integrations-hub',
          label: '机器人与集成',
          icon: 'webhook',
          route: '/integrations',
          order: 28,
          requiredPermission: 'integrations.read',
        },
      ],
      exposeSlots: [],
      injectSlots: [],
    },
    ai: {
      tools: [
        {
          name: 'list_integrations',
          description: '列出当前组织已配置的自定义入站群机器人、出站事件 Webhook 与近期投递日志',
          riskLevel: 'read',
          requiredPermission: 'integrations.read',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'test_outbound_webhook',
          description: '向指定的出站 Webhook 发送一条带 HMAC-SHA256 签名的测试 Ping 事件',
          riskLevel: 'write',
          requiredPermission: 'integrations.manage',
          inputSchema: {
            type: 'object',
            properties: {
              webhookId: { type: 'string', description: 'Webhook ID（如 wh_xxx）' },
            },
            required: ['webhookId'],
          },
        },
      ],
    },
  },

  async setup(ctx) {
    await ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS inbound_bots (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        channel_id TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        token_preview TEXT NOT NULL,
        require_hmac BOOLEAN NOT NULL DEFAULT FALSE,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        hit_count INTEGER NOT NULL DEFAULT 0,
        last_hit_at TIMESTAMPTZ,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS outbound_webhooks (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        target_url TEXT NOT NULL,
        topics_json TEXT NOT NULL,
        allow_private BOOLEAN NOT NULL DEFAULT FALSE,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS delivery_logs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        direction TEXT NOT NULL,
        target_id TEXT NOT NULL,
        target_name TEXT NOT NULL,
        event_topic TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        ok BOOLEAN NOT NULL,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        summary TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const serializeBot = (b: BotRow) => ({
      id: b.id,
      workspaceId: b.workspace_id,
      name: b.name,
      description: b.description,
      channelId: b.channel_id,
      tokenPreview: b.token_preview,
      requireHmac: Boolean(b.require_hmac),
      enabled: Boolean(b.enabled),
      hitCount: Number(b.hit_count ?? 0),
      lastHitAt: b.last_hit_at
        ? typeof b.last_hit_at === 'string'
          ? b.last_hit_at
          : b.last_hit_at.toISOString()
        : null,
      createdBy: b.created_by,
      createdAt: typeof b.created_at === 'string' ? b.created_at : b.created_at.toISOString(),
    });

    const serializeWebhook = (w: OutboundRow) => ({
      id: w.id,
      workspaceId: w.workspace_id,
      name: w.name,
      targetUrl: w.target_url,
      topics: JSON.parse(w.topics_json) as string[],
      allowPrivate: Boolean(w.allow_private),
      enabled: Boolean(w.enabled),
      createdBy: w.created_by,
      createdAt: typeof w.created_at === 'string' ? w.created_at : w.created_at.toISOString(),
    });

    const serializeLog = (l: DeliveryLogRow) => ({
      id: l.id,
      direction: l.direction,
      targetId: l.target_id,
      targetName: l.target_name,
      eventTopic: l.event_topic,
      statusCode: Number(l.status_code),
      ok: Boolean(l.ok),
      latencyMs: Number(l.latency_ms),
      summary: l.summary,
      createdAt: typeof l.created_at === 'string' ? l.created_at : l.created_at.toISOString(),
    });

    const recordDelivery = async (input: {
      workspaceId: string;
      direction: 'inbound' | 'outbound';
      targetId: string;
      targetName: string;
      eventTopic: string;
      statusCode: number;
      ok: boolean;
      latencyMs: number;
      summary: string;
    }) => {
      const id = `dlv_${randomUUID().slice(0, 10)}`;
      await ctx.db.query(
        `INSERT INTO delivery_logs
          (id, workspace_id, direction, target_id, target_name, event_topic, status_code, ok, latency_ms, summary)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          id,
          input.workspaceId,
          input.direction,
          input.targetId,
          input.targetName,
          input.eventTopic,
          input.statusCode,
          input.ok,
          input.latencyMs,
          input.summary.slice(0, 300),
        ]
      );
    };

    const deliverOutbound = async (
      hook: OutboundRow,
      topic: string,
      payload: unknown
    ): Promise<{ ok: boolean; statusCode: number; latencyMs: number; summary: string }> => {
      const start = Date.now();
      const deliveryId = `ev_${randomUUID().slice(0, 12)}`;
      const timestamp = String(Math.floor(Date.now() / 1000));
      const rawBody = JSON.stringify({
        deliveryId,
        event: topic,
        timestamp,
        workspaceId: hook.workspace_id,
        data: payload,
      });

      try {
        // Layer 4 SSRF Egress Guard (blocks metadata/private IPs unless explicitly opted in; cloud metadata always blocked)
        assertWebhookEgressUrl(hook.target_url, Boolean(hook.allow_private));

        const secret = (await ctx.secrets.get(`wh_secret:${hook.id}`)) ?? '';
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'User-Agent': 'NebulaLoom-Webhooks/1.0',
          'X-NebulaLoom-Event': topic,
          'X-NebulaLoom-Delivery': deliveryId,
          'X-NebulaLoom-Timestamp': timestamp,
        };
        if (secret) {
          headers['X-NebulaLoom-Signature-256'] = computeHmacSignature(secret, timestamp, rawBody);
        }

        const res = await fetch(hook.target_url, {
          method: 'POST',
          headers,
          body: rawBody,
          signal: AbortSignal.timeout(10_000),
        });
        const latencyMs = Date.now() - start;
        const text = await res.text().catch(() => '');
        const summary = res.ok
          ? `HTTP ${res.status} OK${text ? ` · ${text.slice(0, 80)}` : ''}`
          : `HTTP ${res.status} ${text.slice(0, 120)}`;
        await recordDelivery({
          workspaceId: hook.workspace_id,
          direction: 'outbound',
          targetId: hook.id,
          targetName: hook.name,
          eventTopic: topic,
          statusCode: res.status,
          ok: res.ok,
          latencyMs,
          summary,
        });
        return { ok: res.ok, statusCode: res.status, latencyMs, summary };
      } catch (err) {
        const latencyMs = Date.now() - start;
        const msg = err instanceof Error ? err.message : String(err);
        await recordDelivery({
          workspaceId: hook.workspace_id,
          direction: 'outbound',
          targetId: hook.id,
          targetName: hook.name,
          eventTopic: topic,
          statusCode: 0,
          ok: false,
          latencyMs,
          summary: msg,
        });
        return { ok: false, statusCode: 0, latencyMs, summary: msg };
      }
    };

    // Subscribe to real-time kernel/plugin events and fan out to matching outbound webhooks
    for (const topic of SUBSCRIBABLE_TOPICS) {
      ctx.events.subscribe(topic, (eventPayload) => {
        void (async () => {
          const hooks = await ctx.db.query<OutboundRow>(
            'SELECT * FROM outbound_webhooks WHERE enabled = TRUE'
          );
          for (const h of hooks) {
            const topics = JSON.parse(h.topics_json) as string[];
            if (topics.includes('*') || topics.includes(topic)) {
              await deliverOutbound(h, topic, eventPayload);
            }
          }
        })().catch(() => {});
      });
    }

    // Inbound custom group bot capability (called by HTTP `/api/webhooks/in/:token`)
    const capabilityImpl: IntegrationsCapabilityV1 = {
      handleInboundWebhook: async (req) => {
        const start = Date.now();
        const tokenHash = sha256Hex(req.token.trim());
        const [bot] = await ctx.db.query<BotRow>(
          'SELECT * FROM inbound_bots WHERE token_hash = $1 AND enabled = TRUE',
          [tokenHash]
        );
        if (!bot) {
          throw Object.assign(new Error('无效或已停用的 Webhook Bot Token'), { statusCode: 404 });
        }

        if (bot.require_hmac) {
          const secret = await ctx.secrets.get(`bot_hmac:${bot.id}`);
          const provided = (req.signatureHeader ?? '').trim();
          const ts = (req.timestampHeader ?? '').trim();
          if (!secret || !provided) {
            await recordDelivery({
              workspaceId: bot.workspace_id,
              direction: 'inbound',
              targetId: bot.id,
              targetName: bot.name,
              eventTopic: 'webhook.inbound',
              statusCode: 401,
              ok: false,
              latencyMs: Date.now() - start,
              summary: 'Missing X-NebulaLoom-Signature-256 header',
            });
            throw Object.assign(new Error('该机器人开启了 HMAC 签名校验，缺少 X-NebulaLoom-Signature-256'), {
              statusCode: 401,
            });
          }
          const expected = computeHmacSignature(secret, ts, req.rawBody);
          if (!safeEqualSig(expected, provided)) {
            await recordDelivery({
              workspaceId: bot.workspace_id,
              direction: 'inbound',
              targetId: bot.id,
              targetName: bot.name,
              eventTopic: 'webhook.inbound',
              statusCode: 401,
              ok: false,
              latencyMs: Date.now() - start,
              summary: 'HMAC-SHA256 signature mismatch',
            });
            throw Object.assign(new Error('HMAC-SHA256 签名验证失败'), { statusCode: 401 });
          }
        }

        const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        if (!messaging) {
          throw Object.assign(new Error('official.im 未启用，无法向群聊推送机器人消息'), {
            statusCode: 503,
          });
        }

        let messageId = '';
        const body = req.body ?? {};
        const senderId = `bot_${bot.id}`;

        if (body.card && typeof body.card === 'object') {
          const sent = await messaging.sendInteractiveCard({
            channelId: bot.channel_id,
            senderId,
            card: body.card as InteractiveCard,
          });
          messageId = sent.messageId;
        } else if (body.title || Array.isArray(body.fields)) {
          const title = String(body.title ?? `${bot.name} 通知`).trim();
          const content = String(body.text ?? body.markdown ?? body.content ?? '').trim();
          const tone = normalizeTone(body.tone);
          const badge = body.badge ? String(body.badge) : bot.name;
          const fields = Array.isArray(body.fields)
            ? body.fields
                .filter((f): f is { label: string; value: string } => Boolean(f && typeof f === 'object'))
                .map((f) => ({ label: String(f.label ?? ''), value: String(f.value ?? '') }))
            : [];
          const card: InteractiveCard = {
            schemaVersion: 'a2ui/v1',
            cardId: `card_bot_${randomUUID().slice(0, 8)}`,
            sourcePluginId: 'official.integrations',
            header: {
              title: `🤖 ${title}`,
              subtitle: `来自外部机器人：${bot.name}`,
              badge,
              tone,
            },
            blocks: [
              ...(fields.length > 0 ? [{ type: 'fields' as const, items: fields }] : []),
              ...(content ? [{ type: 'text' as const, content }] : []),
            ],
          };
          const sent = await messaging.sendInteractiveCard({
            channelId: bot.channel_id,
            senderId,
            card,
          });
          messageId = sent.messageId;
        } else {
          const text = String(body.text ?? body.message ?? body.content ?? '').trim();
          if (!text) {
            throw Object.assign(new Error('Webhook payload 必须包含 text、title 或 card 字段'), {
              statusCode: 400,
            });
          }
          const sent = await messaging.sendTextMessage({
            channelId: bot.channel_id,
            senderId,
            text: `🤖 [${bot.name}] ${text}`,
          });
          messageId = sent.messageId;
        }

        await ctx.db.query(
          'UPDATE inbound_bots SET hit_count = hit_count + 1, last_hit_at = NOW() WHERE id = $1',
          [bot.id]
        );

        await recordDelivery({
          workspaceId: bot.workspace_id,
          direction: 'inbound',
          targetId: bot.id,
          targetName: bot.name,
          eventTopic: 'webhook.inbound',
          statusCode: 200,
          ok: true,
          latencyMs: Date.now() - start,
          summary: `Delivered to ${bot.channel_id} (msg=${messageId})`,
        });

        await ctx.security.audit({
          principal: { ...SYSTEM_BOT_PRINCIPAL, workspaceId: bot.workspace_id },
          action: 'integrations.inbound_bot.deliver',
          resource: bot.id,
          decision: 'allow',
          metadata: { channelId: bot.channel_id, messageId, hmacVerified: Boolean(bot.require_hmac) },
        });

        return {
          ok: true,
          botId: bot.id,
          botName: bot.name,
          channelId: bot.channel_id,
          messageId,
        };
      },
    };

    ctx.capabilities.register('cap:integrations/v1', capabilityImpl);

    // ==================== Management Actions ====================

    ctx.actions.register('list_overview', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'integrations.read');
      const canManage =
        principal.permissions.includes('*') ||
        ctx.security.checkPermission(principal, 'integrations.manage').allowed;
      const [bots, webhooks, logs] = await Promise.all([
        ctx.db.query<BotRow>(
          'SELECT * FROM inbound_bots WHERE workspace_id = $1 ORDER BY created_at DESC',
          [principal.workspaceId]
        ),
        ctx.db.query<OutboundRow>(
          'SELECT * FROM outbound_webhooks WHERE workspace_id = $1 ORDER BY created_at DESC',
          [principal.workspaceId]
        ),
        canManage
          ? ctx.db.query<DeliveryLogRow>(
              'SELECT * FROM delivery_logs WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 50',
              [principal.workspaceId]
            )
          : Promise.resolve([] as DeliveryLogRow[]),
      ]);
      return {
        bots: bots.map(serializeBot),
        webhooks: webhooks.map(serializeWebhook),
        logs: logs.map(serializeLog),
        canManage,
        availableTopics: [...SUBSCRIBABLE_TOPICS, '*'],
      };
    });

    ctx.actions.register('create_inbound_bot', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'integrations.manage');
      const name = String(payload.name ?? '').trim();
      if (!name) throw new Error('机器人名称不能为空');
      const description = String(payload.description ?? '').trim();
      const defaultChannel =
        principal.workspaceId === 'ws_default'
          ? 'chn_general'
          : `chn_general_${principal.workspaceId}`;
      const channelId = String(payload.channelId ?? defaultChannel).trim() || defaultChannel;
      const requireHmac = Boolean(payload.requireHmac);

      const id = `bot_${randomUUID().slice(0, 8)}`;
      const rawToken = `olbot_${generateSecureToken(20)}`;
      const tokenHash = sha256Hex(rawToken);
      const tokenPreview = `${rawToken.slice(0, 12)}…${rawToken.slice(-4)}`;

      let hmacSecret: string | undefined;
      if (requireHmac) {
        hmacSecret = `olsec_${generateSecureToken(24)}`;
        await ctx.secrets.set(`bot_hmac:${id}`, hmacSecret);
      }

      await ctx.db.query(
        `INSERT INTO inbound_bots
          (id, workspace_id, name, description, channel_id, token_hash, token_preview, require_hmac, enabled, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE,$9)`,
        [
          id,
          principal.workspaceId,
          name,
          description,
          channelId,
          tokenHash,
          tokenPreview,
          requireHmac,
          principal.id,
        ]
      );
      const [row] = await ctx.db.query<BotRow>('SELECT * FROM inbound_bots WHERE id = $1', [id]);

      await ctx.security.audit({
        principal,
        action: 'integrations.inbound_bot.create',
        resource: id,
        decision: 'allow',
        metadata: { name, channelId, requireHmac },
      });

      return {
        bot: serializeBot(row!),
        webhookToken: rawToken,
        webhookPath: `/api/webhooks/in/${rawToken}`,
        hmacSecret,
      };
    });

    ctx.actions.register('toggle_inbound_bot', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'integrations.manage');
      const botId = String(payload.botId ?? '').trim();
      const enabled = Boolean(payload.enabled);
      await ctx.db.query(
        'UPDATE inbound_bots SET enabled = $1 WHERE id = $2 AND workspace_id = $3',
        [enabled, botId, principal.workspaceId]
      );
      return { ok: true, botId, enabled };
    });

    ctx.actions.register('delete_inbound_bot', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'integrations.manage');
      const botId = String(payload.botId ?? '').trim();
      await ctx.db.query('DELETE FROM inbound_bots WHERE id = $1 AND workspace_id = $2', [
        botId,
        principal.workspaceId,
      ]);
      await ctx.secrets.delete(`bot_hmac:${botId}`);
      return { deleted: true, botId };
    });

    ctx.actions.register('create_outbound_webhook', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'integrations.manage');
      const name = String(payload.name ?? '').trim();
      const targetUrl = String(payload.targetUrl ?? '').trim();
      if (!name || !/^https?:\/\/.+/.test(targetUrl)) {
        throw new Error('请填写 Webhook 名称和合法的 http(s):// 目标地址');
      }
      const allowPrivate = Boolean(payload.allowPrivate);
      // Pre-validate against SSRF Egress Guard immediately on creation!
      assertWebhookEgressUrl(targetUrl, allowPrivate);

      const topics =
        Array.isArray(payload.topics) && payload.topics.length > 0
          ? payload.topics.map(String)
          : ['*'];
      const id = `wh_${randomUUID().slice(0, 8)}`;
      const signingSecret = `olwh_${generateSecureToken(24)}`;
      await ctx.secrets.set(`wh_secret:${id}`, signingSecret);

      await ctx.db.query(
        `INSERT INTO outbound_webhooks
          (id, workspace_id, name, target_url, topics_json, allow_private, enabled, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,TRUE,$7)`,
        [
          id,
          principal.workspaceId,
          name,
          targetUrl,
          JSON.stringify(topics),
          allowPrivate,
          principal.id,
        ]
      );
      const [row] = await ctx.db.query<OutboundRow>(
        'SELECT * FROM outbound_webhooks WHERE id = $1',
        [id]
      );

      await ctx.security.audit({
        principal,
        action: 'integrations.outbound_webhook.create',
        resource: id,
        decision: 'allow',
        metadata: { name, targetUrl, topics, allowPrivate },
      });

      return {
        webhook: serializeWebhook(row!),
        signingSecret,
      };
    });

    ctx.actions.register('test_outbound_webhook', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'integrations.manage');
      const webhookId = String(payload.webhookId ?? '').trim();
      const [hook] = await ctx.db.query<OutboundRow>(
        'SELECT * FROM outbound_webhooks WHERE id = $1 AND workspace_id = $2',
        [webhookId, principal.workspaceId]
      );
      if (!hook) throw new Error(`Webhook "${webhookId}" 不存在`);

      return deliverOutbound(hook, 'webhook.ping', {
        message: 'Hello from NebulaLoom Webhook Engine',
        triggeredBy: principal.username,
      });
    });

    ctx.actions.register('delete_outbound_webhook', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'integrations.manage');
      const webhookId = String(payload.webhookId ?? '').trim();
      await ctx.db.query('DELETE FROM outbound_webhooks WHERE id = $1 AND workspace_id = $2', [
        webhookId,
        principal.workspaceId,
      ]);
      await ctx.secrets.delete(`wh_secret:${webhookId}`);
      return { deleted: true, webhookId };
    });

    // ==================== AI Harness Tools ====================

    ctx.tools.register('list_integrations', async (_args, { principal }) =>
      ctx.actions.invoke(ctx.pluginId, 'list_overview', {}, principal)
    );

    ctx.tools.register('test_outbound_webhook', async (args, { principal }) =>
      ctx.actions.invoke(
        ctx.pluginId,
        'test_outbound_webhook',
        { webhookId: args.webhookId },
        principal
      )
    );
  },

  async exportData(ctx) {
    const [bots, webhooks, logs] = await Promise.all([
      ctx.db.query(
        'SELECT id, workspace_id, name, description, channel_id, token_preview, require_hmac, enabled, hit_count, created_at FROM inbound_bots'
      ),
      ctx.db.query('SELECT * FROM outbound_webhooks'),
      ctx.db.query('SELECT * FROM delivery_logs ORDER BY created_at DESC LIMIT 200'),
    ]);
    return { bots, webhooks, logs };
  },
});
