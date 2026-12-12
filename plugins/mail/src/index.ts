import { randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';
import {
  buildResourceUri,
  type AiGatewayCapabilityV1,
  type CalendarCapabilityV1,
  type DocsCapabilityV1,
  type InteractiveCard,
  type MailCapabilityV1,
  type MessagingCapabilityV1,
  type Principal,
  type TasksCapabilityV1,
} from '@nebulaloom/protocol';
import { definePlugin } from '@nebulaloom/sdk';
import { EgressGuard } from '@nebulaloom/security';
import { fetchRecentImapInbox, testImapConnection } from './imap-client.js';

export type MailFolder = 'inbox' | 'sent' | 'drafts' | 'archive' | 'trash';
export type MailAccountProvider = 'local_org' | 'imap_smtp';

export interface MailAccountRecord {
  id: string;
  workspaceId: string;
  ownerId: string;
  scope: 'personal' | 'org_shared';
  provider: MailAccountProvider;
  displayName: string;
  emailAddress: string;
  imapHost: string | null;
  imapPort: number | null;
  imapTls: boolean;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpTls: boolean;
  username: string | null;
  hasPassword: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MailMessageRecord {
  id: string;
  workspaceId: string;
  accountId: string;
  ownerId: string;
  messageUid: string;
  folder: MailFolder;
  fromAddress: string;
  fromName: string;
  to: string[];
  cc: string[];
  subject: string;
  textBody: string;
  htmlBody: string | null;
  snippet: string;
  isRead: boolean;
  isStarred: boolean;
  inReplyTo: string | null;
  threadId: string;
  sentAt: string;
  createdAt: string;
}

interface AccountRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  owner_id: string;
  scope: string;
  provider: string;
  display_name: string;
  email_address: string;
  imap_host: string | null;
  imap_port: number | null;
  imap_tls: boolean;
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_tls: boolean;
  username: string | null;
  has_password: boolean;
  last_sync_at: Date | string | null;
  last_error: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface MessageRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  account_id: string;
  owner_id: string;
  message_uid: string;
  folder: string;
  from_address: string;
  from_name: string;
  to_json: string;
  cc_json: string;
  subject: string;
  text_body: string;
  html_body: string | null;
  snippet: string;
  is_read: boolean;
  is_starred: boolean;
  in_reply_to: string | null;
  thread_id: string;
  sent_at: Date | string;
  created_at: Date | string;
}

const egressGuard = new EgressGuard();

function toIso(v: Date | string | null | undefined): string {
  if (!v) return new Date().toISOString();
  return typeof v === 'string' ? v : v.toISOString();
}

function safeArr(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((x) => String(x).trim()).filter(Boolean);
  if (typeof raw === 'string') {
    try {
      const p = JSON.parse(raw);
      if (Array.isArray(p)) return p.map((x) => String(x).trim()).filter(Boolean);
    } catch {
      return raw
        .split(/[,;\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return [];
}

function makeSnippet(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 140);
}

function rowToAccount(r: AccountRow): MailAccountRecord {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    ownerId: r.owner_id,
    scope: r.scope === 'org_shared' ? 'org_shared' : 'personal',
    provider: r.provider === 'imap_smtp' ? 'imap_smtp' : 'local_org',
    displayName: r.display_name,
    emailAddress: r.email_address,
    imapHost: r.imap_host,
    imapPort: r.imap_port ? Number(r.imap_port) : null,
    imapTls: Boolean(r.imap_tls),
    smtpHost: r.smtp_host,
    smtpPort: r.smtp_port ? Number(r.smtp_port) : null,
    smtpTls: Boolean(r.smtp_tls),
    username: r.username,
    hasPassword: Boolean(r.has_password),
    lastSyncAt: r.last_sync_at ? toIso(r.last_sync_at) : null,
    lastError: r.last_error,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

function rowToMessage(r: MessageRow): MailMessageRecord {
  const folder = (['inbox', 'sent', 'drafts', 'archive', 'trash'].includes(r.folder)
    ? r.folder
    : 'inbox') as MailFolder;
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    accountId: r.account_id,
    ownerId: r.owner_id,
    messageUid: r.message_uid,
    folder,
    fromAddress: r.from_address,
    fromName: r.from_name,
    to: safeArr(r.to_json),
    cc: safeArr(r.cc_json),
    subject: r.subject,
    textBody: r.text_body,
    htmlBody: r.html_body,
    snippet: r.snippet,
    isRead: Boolean(r.is_read),
    isStarred: Boolean(r.is_starred),
    inReplyTo: r.in_reply_to,
    threadId: r.thread_id,
    sentAt: toIso(r.sent_at),
    createdAt: toIso(r.created_at),
  };
}

function assertSafeMailHost(host: string) {
  const clean = host.trim();
  if (!clean) throw new Error('邮件服务器主机名不能为空');
  if (clean === '169.254.169.254' || clean === 'metadata.google.internal') {
    throw new Error(`SSRF 安全拦截：不允许连接云元数据主机 (${clean})`);
  }
  const check = egressGuard.checkUrl(`https://${clean}`, {
    allowedHosts: [clean],
    allowPrivateNetwork: false,
  });
  if (!check.allowed) {
    throw new Error(`SSRF 安全拦截：不允许连接内网或受限邮件主机 (${check.reason ?? clean})`);
  }
}

export const mailPlugin = definePlugin({
  manifest: {
    id: 'official.mail',
    name: '独立邮件客户端与组织邮箱',
    version: '1.0.0',
    description:
      '开箱即用的企业邮箱与个人多账号邮件客户端：支持真实 IMAP/SMTP 加密接入与零配置组织内邮、AI 辅助写信与摘要、邮件一键转待办/归档知识库/转日程/分享到群聊。',
    author: 'NebulaLoom Official',
    category: 'communication',
    runtime: 'in-process-trusted',
    pricing: { model: 'free', licenseCheck: 'none', priceLabel: '官方开源免费' },
    provides: [{ capability: 'cap:mail/v1', description: 'IMAP/SMTP 邮件收发、AI 写信与跨插件流转能力' }],
    consumes: [
      { capability: 'cap:ai-gateway/v1', required: false },
      { capability: 'cap:tasks/v1', required: false },
      { capability: 'cap:docs/v1', required: false },
      { capability: 'cap:calendar/v1', required: false },
      { capability: 'cap:messaging/v1', required: false },
    ],
    permissions: {
      declare: [
        {
          key: 'mail.read',
          name: '阅读邮箱与检索个人/组织共享邮件',
          defaultRoles: ['owner', 'admin', 'manager', 'member', 'intern'],
          riskLevel: 'read',
        },
        {
          key: 'mail.send',
          name: '发送邮件、管理草稿与配置个人 IMAP/SMTP 账号',
          defaultRoles: ['owner', 'admin', 'manager', 'member', 'intern'],
          riskLevel: 'write',
        },
        {
          key: 'mail.org.manage',
          name: '管理组织共享邮箱（如 support@ / hr@）',
          defaultRoles: ['owner', 'admin'],
          riskLevel: 'critical',
        },
      ],
      request: ['im.message.send', 'docs.write', 'tasks.write', 'calendar.write'],
    },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        {
          id: 'org-mail',
          label: '团队邮箱',
          icon: 'mail',
          route: '/mail',
          order: 26,
          requiredPermission: 'mail.read',
        },
      ],
      exposeSlots: ['mail.message.actions'],
      injectSlots: [],
      intents: [],
    },
    hooks: {
      expose: ['mail.beforeSend'],
      subscribe: [],
    },
    ai: {
      tools: [
        {
          name: 'list_recent_emails',
          description: '查看当前用户收件箱中的近期邮件列表与未读状态',
          riskLevel: 'read',
          requiredPermission: 'mail.read',
          inputSchema: {
            type: 'object',
            properties: {
              folder: { type: 'string', enum: ['inbox', 'sent', 'drafts', 'archive'], description: '文件夹，默认 inbox' },
              search: { type: 'string', description: '按主题/发件人/正文过滤' },
            },
          },
        },
        {
          name: 'draft_email_with_ai',
          description: '根据目标意图起草一封专业邮件并保存为草稿（不会自动发出）',
          riskLevel: 'write',
          requiredPermission: 'mail.send',
          inputSchema: {
            type: 'object',
            properties: {
              to: { type: 'array', items: { type: 'string' }, description: '收件人邮箱列表' },
              intent: { type: 'string', description: '希望表达的核心内容与目的' },
              tone: { type: 'string', enum: ['formal', 'friendly', 'concise'], description: '语气风格' },
            },
            required: ['intent'],
          },
        },
        {
          name: 'send_email',
          description: '正式发送一封外部或内部邮件（高危外发动作，触发人工确认门禁）',
          riskLevel: 'critical',
          requiredPermission: 'mail.send',
          inputSchema: {
            type: 'object',
            properties: {
              to: { type: 'array', items: { type: 'string' }, description: '收件人邮箱列表' },
              subject: { type: 'string', description: '邮件主题' },
              text: { type: 'string', description: '邮件正文' },
            },
            required: ['to', 'subject', 'text'],
          },
        },
      ],
    },
  },

  async setup(ctx) {
    await ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS mail_accounts (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        scope TEXT NOT NULL DEFAULT 'personal',
        provider TEXT NOT NULL DEFAULT 'local_org',
        display_name TEXT NOT NULL,
        email_address TEXT NOT NULL,
        imap_host TEXT,
        imap_port INTEGER,
        imap_tls BOOLEAN NOT NULL DEFAULT TRUE,
        smtp_host TEXT,
        smtp_port INTEGER,
        smtp_tls BOOLEAN NOT NULL DEFAULT TRUE,
        username TEXT,
        has_password BOOLEAN NOT NULL DEFAULT FALSE,
        last_sync_at TIMESTAMPTZ,
        last_error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_mail_accounts_ws_owner ON mail_accounts(workspace_id, owner_id);

      CREATE TABLE IF NOT EXISTS mail_messages (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        message_uid TEXT NOT NULL,
        folder TEXT NOT NULL DEFAULT 'inbox',
        from_address TEXT NOT NULL,
        from_name TEXT NOT NULL DEFAULT '',
        to_json TEXT NOT NULL DEFAULT '[]',
        cc_json TEXT NOT NULL DEFAULT '[]',
        subject TEXT NOT NULL DEFAULT '(无主题)',
        text_body TEXT NOT NULL DEFAULT '',
        html_body TEXT,
        snippet TEXT NOT NULL DEFAULT '',
        is_read BOOLEAN NOT NULL DEFAULT FALSE,
        is_starred BOOLEAN NOT NULL DEFAULT FALSE,
        in_reply_to TEXT,
        thread_id TEXT NOT NULL,
        sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_mail_messages_ws_acct_folder
        ON mail_messages(workspace_id, account_id, folder, sent_at DESC);
    `);

    const ensureDefaultLocalAccount = async (principal: Principal): Promise<MailAccountRecord> => {
      const existing = await ctx.db.query<AccountRow>(
        `SELECT * FROM mail_accounts
         WHERE workspace_id = $1 AND owner_id = $2
         ORDER BY created_at ASC LIMIT 1`,
        [principal.workspaceId, principal.id]
      );
      if (existing[0]) return rowToAccount(existing[0]);

      const safeUser = (principal.username || principal.id).replace(/[^a-zA-Z0-9._-]/g, '').toLowerCase() || 'member';
      const email = `${safeUser}@nebulaloom.local`;
      const id = `macct_${randomUUID().slice(0, 10)}`;
      const rows = await ctx.db.query<AccountRow>(
        `INSERT INTO mail_accounts
          (id, workspace_id, owner_id, scope, provider, display_name, email_address)
         VALUES ($1, $2, $3, 'personal', 'local_org', $4, $5)
         RETURNING *`,
        [id, principal.workspaceId, principal.id, `${principal.displayName}（组织内邮）`, email]
      );
      const acct = rowToAccount(rows[0]!);

      // Seed 1 helpful welcome email so inbox is immediately interactive
      const welcomeId = `msg_${randomUUID().slice(0, 10)}`;
      const welcomeBody = [
        `你好 ${principal.displayName}：`,
        '',
        '欢迎使用 NebulaLoom 独立邮箱！你可以：',
        '1. 直接在组织内部收发邮件（零配置开箱即用）；',
        '2. 点击右上角「邮箱配置」接入自己的 QQ / 163 / 阿里企业邮 / Gmail / 自建 IMAP & SMTP 账号（口令通过 AES-256-GCM 加密存储）；',
        '3. 点击邮件顶部操作栏，一键用 AI 总结要点、起草回复，或直接将邮件转为「团队待办」「会议日程」「知识库文档」或「转发至群聊」。',
        '',
        '祝协作高效！',
        'NebulaLoom 团队',
      ].join('\n');
      await ctx.db.query(
        `INSERT INTO mail_messages
          (id, workspace_id, account_id, owner_id, message_uid, folder, from_address, from_name, to_json, subject, text_body, snippet, is_read, thread_id)
         VALUES ($1, $2, $3, $4, $5, 'inbox', 'welcome@nebulaloom.local', 'NebulaLoom 邮件助手', $6, $7, $8, $9, false, $10)`,
        [
          welcomeId,
          principal.workspaceId,
          acct.id,
          principal.id,
          `local:welcome:${acct.id}`,
          JSON.stringify([email]),
          '欢迎启用 NebulaLoom 团队邮箱 · 支持 IMAP/SMTP 与一键转待办/文档',
          welcomeBody,
          makeSnippet(welcomeBody),
          `thr_${welcomeId}`,
        ]
      );
      return acct;
    };

    const listAccessibleAccounts = async (principal: Principal): Promise<MailAccountRecord[]> => {
      await ensureDefaultLocalAccount(principal);
      const rows = await ctx.db.query<AccountRow>(
        `SELECT * FROM mail_accounts
         WHERE workspace_id = $1 AND (owner_id = $2 OR scope = 'org_shared')
         ORDER BY CASE WHEN provider = 'imap_smtp' THEN 0 ELSE 1 END, created_at ASC`,
        [principal.workspaceId, principal.id]
      );
      return rows.map(rowToAccount);
    };

    const assertCanAccessMessage = async (
      messageId: string,
      principal: Principal
    ): Promise<MailMessageRecord> => {
      const [row] = await ctx.db.query<MessageRow>(
        'SELECT * FROM mail_messages WHERE id = $1 AND workspace_id = $2',
        [messageId, principal.workspaceId]
      );
      if (!row) throw new Error('邮件不存在');
      const accounts = await listAccessibleAccounts(principal);
      if (row.owner_id !== principal.id && !accounts.some((a) => a.id === row.account_id)) {
        throw new Error('无权访问该邮件');
      }
      return rowToMessage(row);
    };

    const sendMailCore = async (
      payload: {
        accountId?: string;
        to: string[];
        cc?: string[];
        subject: string;
        text?: string;
        html?: string;
        inReplyTo?: string;
        draftId?: string;
      },
      principal: Principal
    ): Promise<{ message: MailMessageRecord; deliveryMode: 'smtp' | 'local_org' }> => {
      ctx.security.assertPermission(principal, 'mail.send');
      const to = safeArr(payload.to);
      if (to.length === 0) throw new Error('请填写至少一个收件人邮箱地址');
      const cc = safeArr(payload.cc);
      const subject = String(payload.subject ?? '').trim() || '(无主题)';
      const textBody = String(payload.text ?? '').trim();
      const htmlBody = payload.html ? String(payload.html) : null;

      const accounts = await listAccessibleAccounts(principal);
      const account =
        (payload.accountId ? accounts.find((a) => a.id === payload.accountId) : null) ??
        accounts[0]!;

      const hookOut = await ctx.hooks.emit(
        'mail.beforeSend',
        { accountId: account.id, to, cc, subject, text: textBody },
        principal
      );

      let deliveryMode: 'smtp' | 'local_org' = 'local_org';
      let remoteMessageId = `local:${randomUUID()}`;

      if (account.provider === 'imap_smtp' && account.smtpHost) {
        assertSafeMailHost(account.smtpHost);
        const password = (await ctx.secrets.get(`mail_pass:${account.id}`)) ?? '';
        const smtpPort = account.smtpPort ?? (account.smtpTls ? 465 : 587);
        const transport = nodemailer.createTransport({
          host: account.smtpHost,
          port: smtpPort,
          secure: account.smtpTls && smtpPort === 465,
          requireTLS: account.smtpTls && smtpPort !== 465,
          auth: account.username
            ? { user: account.username, pass: password }
            : undefined,
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
          socketTimeout: 15_000,
        });
        const info = await transport.sendMail({
          from: `"${account.displayName}" <${account.emailAddress}>`,
          to: hookOut.to.join(', '),
          cc: hookOut.cc.length > 0 ? hookOut.cc.join(', ') : undefined,
          subject: hookOut.subject,
          text: hookOut.text,
          html: htmlBody ?? undefined,
          inReplyTo: payload.inReplyTo || undefined,
        });
        deliveryMode = 'smtp';
        remoteMessageId = info.messageId || remoteMessageId;
      }

      // Persist copy in sender's Sent folder
      const sentId = `msg_${randomUUID().slice(0, 10)}`;
      const threadId = payload.inReplyTo ? `thr_${payload.inReplyTo}` : `thr_${sentId}`;
      const sentRows = await ctx.db.query<MessageRow>(
        `INSERT INTO mail_messages
          (id, workspace_id, account_id, owner_id, message_uid, folder,
           from_address, from_name, to_json, cc_json, subject, text_body, html_body, snippet,
           is_read, in_reply_to, thread_id)
         VALUES ($1,$2,$3,$4,$5,'sent',$6,$7,$8,$9,$10,$11,$12,$13,true,$14,$15)
         RETURNING *`,
        [
          sentId,
          principal.workspaceId,
          account.id,
          principal.id,
          remoteMessageId,
          account.emailAddress,
          account.displayName,
          JSON.stringify(hookOut.to),
          JSON.stringify(hookOut.cc),
          hookOut.subject,
          hookOut.text,
          htmlBody,
          makeSnippet(hookOut.text || hookOut.subject),
          payload.inReplyTo ?? null,
          threadId,
        ]
      );
      const sentMsg = rowToMessage(sentRows[0]!);

      // Remove draft if sending from a draft
      if (payload.draftId) {
        await ctx.db.query(
          `DELETE FROM mail_messages WHERE id = $1 AND workspace_id = $2 AND folder = 'drafts'`,
          [payload.draftId, principal.workspaceId]
        );
      }

      // Deliver directly into matching workspace recipients' inboxes (supports instant local org mail!)
      const allRecipients = Array.from(new Set([...hookOut.to, ...hookOut.cc].map((s) => s.toLowerCase())));
      if (allRecipients.length > 0) {
        const wsAccounts = await ctx.db.query<AccountRow>(
          'SELECT * FROM mail_accounts WHERE workspace_id = $1',
          [principal.workspaceId]
        );
        const dir = ctx.identity.getDirectoryProvider();
        const wsUsers = await dir.listUsers(principal.workspaceId).catch(() => []);

        for (const recEmail of allRecipients) {
          let targetAcct = wsAccounts.find((a) => a.email_address.toLowerCase() === recEmail);
          // Also auto-provision recipient's local org mailbox if email matches <username>@nebulaloom.local
          if (!targetAcct && recEmail.endsWith('@nebulaloom.local')) {
            const uname = recEmail.split('@')[0]!;
            const matchedUser = wsUsers.find((u) => u.username.toLowerCase() === uname);
            if (matchedUser) {
              const newAcctId = `macct_${randomUUID().slice(0, 10)}`;
              const createdAccts = await ctx.db.query<AccountRow>(
                `INSERT INTO mail_accounts
                  (id, workspace_id, owner_id, scope, provider, display_name, email_address)
                 VALUES ($1,$2,$3,'personal','local_org',$4,$5) RETURNING *`,
                [newAcctId, principal.workspaceId, matchedUser.id, `${matchedUser.displayName}（组织内邮）`, recEmail]
              );
              targetAcct = createdAccts[0];
            }
          }

          if (targetAcct && (deliveryMode === 'local_org' || targetAcct.provider === 'local_org')) {
            const inboxId = `msg_${randomUUID().slice(0, 10)}`;
            await ctx.db.query(
              `INSERT INTO mail_messages
                (id, workspace_id, account_id, owner_id, message_uid, folder,
                 from_address, from_name, to_json, cc_json, subject, text_body, html_body, snippet,
                 is_read, in_reply_to, thread_id)
               VALUES ($1,$2,$3,$4,$5,'inbox',$6,$7,$8,$9,$10,$11,$12,$13,false,$14,$15)`,
              [
                inboxId,
                principal.workspaceId,
                targetAcct.id,
                targetAcct.owner_id,
                `local:${sentId}:${targetAcct.id}`,
                account.emailAddress,
                account.displayName,
                JSON.stringify(hookOut.to),
                JSON.stringify(hookOut.cc),
                hookOut.subject,
                hookOut.text,
                htmlBody,
                makeSnippet(hookOut.text || hookOut.subject),
                payload.inReplyTo ?? null,
                threadId,
              ]
            );
            void ctx.domainEvents
              .emit({
                type: 'mail.message.received',
                resourceUri: buildResourceUri({
                  workspaceId: principal.workspaceId,
                  pluginId: 'official.mail',
                  entityType: 'message',
                  entityId: inboxId,
                }),
                principal,
                data: {
                  messageId: inboxId,
                  from: account.emailAddress,
                  to: recEmail,
                  subject: hookOut.subject,
                },
              })
              .catch(() => {});
          }
        }
      }

      await ctx.security.audit({
        principal,
        action: 'mail.send',
        resource: sentMsg.id,
        decision: 'allow',
        metadata: { to: hookOut.to, subject: hookOut.subject, deliveryMode },
      });
      ctx.events.publish('mail.updated', { action: 'send', messageId: sentMsg.id });
      void ctx.domainEvents
        .emit({
          type: 'mail.message.sent',
          resourceUri: buildResourceUri({
            workspaceId: principal.workspaceId,
            pluginId: 'official.mail',
            entityType: 'message',
            entityId: sentMsg.id,
          }),
          principal,
          data: { messageId: sentMsg.id, to: hookOut.to, subject: hookOut.subject, deliveryMode },
        })
        .catch(() => {});

      return { message: sentMsg, deliveryMode };
    };

    // ==================== Capability SPI (`cap:mail/v1`) ====================

    const mailCap: MailCapabilityV1 = {
      isConfigured: async (workspaceId, userId) => {
        const rows = await ctx.db.query<{ c: string }>(
          userId
            ? `SELECT COUNT(*)::text AS c FROM mail_accounts WHERE workspace_id = $1 AND (owner_id = $2 OR scope = 'org_shared')`
            : `SELECT COUNT(*)::text AS c FROM mail_accounts WHERE workspace_id = $1`,
          userId ? [workspaceId, userId] : [workspaceId]
        );
        return Number(rows[0]?.c ?? 0) > 0;
      },
      sendMail: async (input) => {
        const synthetic: Principal = {
          id: input.actorId,
          workspaceId: input.workspaceId,
          type: 'user',
          username: input.actorId,
          displayName: input.actorId,
          roles: ['member'],
          permissions: ['mail.read', 'mail.send'],
        };
        const { message } = await sendMailCore(
          {
            to: input.to,
            cc: input.cc,
            subject: input.subject,
            text: input.text,
            html: input.html,
          },
          synthetic
        );
        return { messageId: message.id, sentAt: message.sentAt };
      },
    };
    ctx.capabilities.register('cap:mail/v1', mailCap, {
      priority: 100,
      providerKey: 'official.mail',
    });

    ctx.entities.registerPreviewResolver('message', async (msgId, { workspaceId, principal }) => {
      if (!ctx.security.checkPermission(principal, 'mail.read').allowed) return null;
      const [r] = await ctx.db.query<MessageRow>(
        'SELECT * FROM mail_messages WHERE id = $1 AND workspace_id = $2',
        [msgId, workspaceId]
      );
      if (!r) return null;
      const accounts = await listAccessibleAccounts(principal);
      if (r.owner_id !== principal.id && !accounts.some((a) => a.id === r.account_id)) return null;
      return {
        title: r.subject,
        subtitle: `发件人：${r.from_name || r.from_address} · ${r.snippet}`,
        badge: r.folder === 'sent' ? '已发送邮件' : '收件箱邮件',
        icon: '📧',
        route: `/mail?msg=${r.id}`,
        updatedAt: toIso(r.sent_at),
      };
    });

    ctx.search.registerProvider(async (q, principal) => {
      if (!ctx.security.checkPermission(principal, 'mail.read').allowed) return [];
      const accounts = await listAccessibleAccounts(principal);
      const acctIds = new Set(accounts.map((a) => a.id));
      const rows = await ctx.db.query<MessageRow>(
        `SELECT * FROM mail_messages WHERE workspace_id = $1 AND folder != 'trash' ORDER BY sent_at DESC LIMIT 100`,
        [principal.workspaceId]
      );
      return rows
        .filter(
          (r) =>
            (r.owner_id === principal.id || acctIds.has(r.account_id)) &&
            (!q ||
              r.subject.toLowerCase().includes(q) ||
              r.from_address.toLowerCase().includes(q) ||
              r.from_name.toLowerCase().includes(q) ||
              r.text_body.toLowerCase().includes(q))
        )
        .slice(0, 20)
        .map((r) => ({
          id: `mail:${r.id}`,
          pluginId: 'official.mail',
          entityType: 'message',
          title: `📧 ${r.subject}`,
          snippet: `${r.from_name || r.from_address} · ${r.snippet}`,
          route: `/mail?msg=${r.id}`,
          requiredPermission: 'mail.read',
        }));
    });

    // ==================== Actions ====================

    ctx.actions.register('list_accounts', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'mail.read');
      const accounts = await listAccessibleAccounts(principal);
      return { accounts };
    });

    ctx.actions.register('upsert_account', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'mail.send');
      const scope = payload.scope === 'org_shared' ? 'org_shared' : 'personal';
      if (scope === 'org_shared') {
        ctx.security.assertPermission(principal, 'mail.org.manage');
      }
      const provider: MailAccountProvider =
        payload.provider === 'imap_smtp' ? 'imap_smtp' : 'local_org';
      const displayName = String(payload.displayName ?? '').trim();
      const emailAddress = String(payload.emailAddress ?? '').trim().toLowerCase();
      if (!displayName || !emailAddress.includes('@')) {
        throw new Error('请填写有效的显示名称与邮箱地址');
      }

      const imapHost = payload.imapHost ? String(payload.imapHost).trim() : null;
      const smtpHost = payload.smtpHost ? String(payload.smtpHost).trim() : null;
      if (provider === 'imap_smtp') {
        if (!smtpHost) throw new Error('请填写 SMTP 发件服务器地址');
        assertSafeMailHost(smtpHost);
        if (imapHost) assertSafeMailHost(imapHost);
      }

      const imapPort = payload.imapPort ? Number(payload.imapPort) : 993;
      const smtpPort = payload.smtpPort ? Number(payload.smtpPort) : 465;
      const imapTls = payload.imapTls !== false;
      const smtpTls = payload.smtpTls !== false;
      const username = payload.username ? String(payload.username).trim() : emailAddress;
      const password = typeof payload.password === 'string' && payload.password ? payload.password : null;

      const existingId = payload.accountId ? String(payload.accountId).trim() : '';
      let account: MailAccountRecord;
      if (existingId) {
        const rows = await ctx.db.query<AccountRow>(
          `UPDATE mail_accounts
           SET display_name = $1, email_address = $2, provider = $3, scope = $4,
               imap_host = $5, imap_port = $6, imap_tls = $7,
               smtp_host = $8, smtp_port = $9, smtp_tls = $10,
               username = $11, has_password = CASE WHEN $12 THEN true ELSE has_password END,
               updated_at = NOW()
           WHERE id = $13 AND workspace_id = $14 AND (owner_id = $15 OR scope = 'org_shared')
           RETURNING *`,
          [
            displayName,
            emailAddress,
            provider,
            scope,
            imapHost,
            imapPort,
            imapTls,
            smtpHost,
            smtpPort,
            smtpTls,
            username,
            Boolean(password),
            existingId,
            principal.workspaceId,
            principal.id,
          ]
        );
        if (!rows[0]) throw new Error('邮箱账号不存在或无权修改');
        account = rowToAccount(rows[0]);
      } else {
        const id = `macct_${randomUUID().slice(0, 10)}`;
        const rows = await ctx.db.query<AccountRow>(
          `INSERT INTO mail_accounts
            (id, workspace_id, owner_id, scope, provider, display_name, email_address,
             imap_host, imap_port, imap_tls, smtp_host, smtp_port, smtp_tls, username, has_password)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
           RETURNING *`,
          [
            id,
            principal.workspaceId,
            principal.id,
            scope,
            provider,
            displayName,
            emailAddress,
            imapHost,
            imapPort,
            imapTls,
            smtpHost,
            smtpPort,
            smtpTls,
            username,
            Boolean(password),
          ]
        );
        account = rowToAccount(rows[0]!);
      }

      if (password) {
        await ctx.secrets.set(`mail_pass:${account.id}`, password);
      }
      await ctx.security.audit({
        principal,
        action: 'mail.account.upsert',
        resource: account.id,
        decision: 'allow',
        metadata: { emailAddress, provider, scope },
      });
      return { account };
    });

    ctx.actions.register('delete_account', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'mail.send');
      const accountId = String(payload.accountId ?? '').trim();
      await ctx.db.query(
        'DELETE FROM mail_accounts WHERE id = $1 AND workspace_id = $2 AND owner_id = $3',
        [accountId, principal.workspaceId, principal.id]
      );
      await ctx.secrets.delete(`mail_pass:${accountId}`).catch(() => {});
      return { deleted: true, accountId };
    });

    ctx.actions.register('test_account', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'mail.send');
      const accountId = String(payload.accountId ?? '').trim();
      const accounts = await listAccessibleAccounts(principal);
      const acct = accounts.find((a) => a.id === accountId);
      if (!acct) throw new Error('邮箱账号不存在');
      if (acct.provider === 'local_org') {
        return { ok: true, provider: 'local_org', detail: '组织内邮无需外部服务器，已就绪' };
      }

      const password = (await ctx.secrets.get(`mail_pass:${acct.id}`)) ?? '';
      let imapOk = false;
      let mailboxCount = 0;
      let smtpOk = false;

      if (acct.imapHost) {
        assertSafeMailHost(acct.imapHost);
        const imapRes = await testImapConnection({
          host: acct.imapHost,
          port: acct.imapPort ?? 993,
          secure: acct.imapTls,
          username: acct.username || acct.emailAddress,
          password,
        });
        imapOk = imapRes.ok;
        mailboxCount = imapRes.mailboxCount;
      }
      if (acct.smtpHost) {
        assertSafeMailHost(acct.smtpHost);
        const smtpPort = acct.smtpPort ?? 465;
        const transport = nodemailer.createTransport({
          host: acct.smtpHost,
          port: smtpPort,
          secure: acct.smtpTls && smtpPort === 465,
          requireTLS: acct.smtpTls && smtpPort !== 465,
          auth: { user: acct.username || acct.emailAddress, pass: password },
          connectionTimeout: 10_000,
        });
        await transport.verify();
        smtpOk = true;
      }
      return { ok: true, imapOk, smtpOk, mailboxCount };
    });

    ctx.actions.register('sync_inbox', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'mail.read');
      const accountId = String(payload.accountId ?? '').trim();
      const accounts = await listAccessibleAccounts(principal);
      const acct = (accountId ? accounts.find((a) => a.id === accountId) : accounts.find((a) => a.provider === 'imap_smtp')) ?? accounts[0];
      if (!acct) throw new Error('未找到邮箱账号');
      if (acct.provider !== 'imap_smtp' || !acct.imapHost) {
        return { synced: 0, provider: 'local_org' };
      }

      assertSafeMailHost(acct.imapHost);
      const password = (await ctx.secrets.get(`mail_pass:${acct.id}`)) ?? '';
      try {
        const fetched = await fetchRecentImapInbox(
          {
            host: acct.imapHost,
            port: acct.imapPort ?? 993,
            secure: acct.imapTls,
            username: acct.username || acct.emailAddress,
            password,
          },
          Number(payload.limit ?? 15) || 15
        );
        let inserted = 0;
        for (const item of fetched) {
          const dup = await ctx.db.query<{ id: string }>(
            'SELECT id FROM mail_messages WHERE workspace_id = $1 AND account_id = $2 AND message_uid = $3 LIMIT 1',
            [principal.workspaceId, acct.id, item.uid]
          );
          if (dup[0]) continue;
          const msgId = `msg_${randomUUID().slice(0, 10)}`;
          await ctx.db.query(
            `INSERT INTO mail_messages
              (id, workspace_id, account_id, owner_id, message_uid, folder,
               from_address, from_name, to_json, subject, text_body, snippet, is_read, thread_id, sent_at)
             VALUES ($1,$2,$3,$4,$5,'inbox',$6,$7,$8,$9,$10,$11,false,$12,$13)`,
            [
              msgId,
              principal.workspaceId,
              acct.id,
              acct.ownerId,
              item.uid,
              item.fromAddress,
              item.fromName,
              JSON.stringify(item.toAddresses),
              item.subject,
              item.textBody,
              makeSnippet(item.textBody),
              `thr_${msgId}`,
              item.dateIso,
            ]
          );
          inserted++;
        }
        await ctx.db.query(
          'UPDATE mail_accounts SET last_sync_at = NOW(), last_error = NULL, updated_at = NOW() WHERE id = $1',
          [acct.id]
        );
        ctx.events.publish('mail.updated', { action: 'sync', accountId: acct.id, synced: inserted });
        return { synced: inserted, fetched: fetched.length };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await ctx.db.query(
          'UPDATE mail_accounts SET last_error = $1, updated_at = NOW() WHERE id = $2',
          [msg.slice(0, 300), acct.id]
        );
        throw err;
      }
    });

    ctx.actions.register('list_messages', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'mail.read');
      const accounts = await listAccessibleAccounts(principal);
      const acctIds = new Set(accounts.map((a) => a.id));
      const filterAcctId = payload.accountId ? String(payload.accountId).trim() : '';
      const folder = String(payload.folder ?? 'inbox');
      const starredOnly = folder === 'starred' || Boolean(payload.starredOnly);
      const q = String(payload.search ?? '').trim().toLowerCase();

      const rows = await ctx.db.query<MessageRow>(
        'SELECT * FROM mail_messages WHERE workspace_id = $1 ORDER BY sent_at DESC LIMIT 300',
        [principal.workspaceId]
      );
      const accessible = rows
        .map(rowToMessage)
        .filter((m) => (m.ownerId === principal.id || acctIds.has(m.accountId)) && (!filterAcctId || m.accountId === filterAcctId));

      const counts = {
        inboxUnread: accessible.filter((m) => m.folder === 'inbox' && !m.isRead).length,
        inbox: accessible.filter((m) => m.folder === 'inbox').length,
        sent: accessible.filter((m) => m.folder === 'sent').length,
        drafts: accessible.filter((m) => m.folder === 'drafts').length,
        starred: accessible.filter((m) => m.isStarred && m.folder !== 'trash').length,
        archive: accessible.filter((m) => m.folder === 'archive').length,
        trash: accessible.filter((m) => m.folder === 'trash').length,
      };

      const filtered = accessible.filter((m) => {
        if (starredOnly) {
          if (!m.isStarred || m.folder === 'trash') return false;
        } else if (folder && folder !== 'all' && m.folder !== folder) {
          return false;
        }
        if (
          q &&
          !m.subject.toLowerCase().includes(q) &&
          !m.fromAddress.toLowerCase().includes(q) &&
          !m.fromName.toLowerCase().includes(q) &&
          !m.textBody.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      });

      return { messages: filtered, accounts, counts };
    });

    ctx.actions.register('get_message', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'mail.read');
      const messageId = String(payload.messageId ?? '').trim();
      let msg = await assertCanAccessMessage(messageId, principal);
      if (payload.markRead !== false && !msg.isRead) {
        const rows = await ctx.db.query<MessageRow>(
          'UPDATE mail_messages SET is_read = true WHERE id = $1 RETURNING *',
          [messageId]
        );
        if (rows[0]) msg = rowToMessage(rows[0]);
      }
      const mailUri = buildResourceUri({
        workspaceId: principal.workspaceId,
        pluginId: 'official.mail',
        entityType: 'message',
        entityId: msg.id,
      });
      const links = await ctx.links
        .listFor(mailUri, principal, { direction: 'both', includePreviews: true })
        .then((list) =>
          list.map((lk) => ({
            ...lk,
            preview: (lk.fromUri === mailUri ? lk.toPreview : lk.fromPreview) ?? undefined,
          }))
        )
        .catch(() => []);
      return { message: msg, mailUri, links };
    });

    ctx.actions.register('send_mail', async (payload, { principal }) =>
      sendMailCore(
        {
          accountId: payload.accountId ? String(payload.accountId) : undefined,
          to: safeArr(payload.to),
          cc: safeArr(payload.cc),
          subject: String(payload.subject ?? ''),
          text: String(payload.text ?? ''),
          html: payload.html ? String(payload.html) : undefined,
          inReplyTo: payload.inReplyTo ? String(payload.inReplyTo) : undefined,
          draftId: payload.draftId ? String(payload.draftId) : undefined,
        },
        principal
      )
    );

    ctx.actions.register('save_draft', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'mail.send');
      const accounts = await listAccessibleAccounts(principal);
      const account =
        (payload.accountId ? accounts.find((a) => a.id === String(payload.accountId)) : null) ??
        accounts[0]!;
      const to = safeArr(payload.to);
      const cc = safeArr(payload.cc);
      const subject = String(payload.subject ?? '').trim() || '(草稿)';
      const textBody = String(payload.text ?? '');
      const draftId = payload.draftId ? String(payload.draftId).trim() : '';

      if (draftId) {
        const rows = await ctx.db.query<MessageRow>(
          `UPDATE mail_messages
           SET to_json = $1, cc_json = $2, subject = $3, text_body = $4, snippet = $5, sent_at = NOW()
           WHERE id = $6 AND workspace_id = $7 AND folder = 'drafts' RETURNING *`,
          [JSON.stringify(to), JSON.stringify(cc), subject, textBody, makeSnippet(textBody || subject), draftId, principal.workspaceId]
        );
        if (rows[0]) return { message: rowToMessage(rows[0]) };
      }

      const id = `msg_${randomUUID().slice(0, 10)}`;
      const rows = await ctx.db.query<MessageRow>(
        `INSERT INTO mail_messages
          (id, workspace_id, account_id, owner_id, message_uid, folder,
           from_address, from_name, to_json, cc_json, subject, text_body, snippet, is_read, thread_id)
         VALUES ($1,$2,$3,$4,$5,'drafts',$6,$7,$8,$9,$10,$11,$12,true,$13) RETURNING *`,
        [
          id,
          principal.workspaceId,
          account.id,
          principal.id,
          `draft:${id}`,
          account.emailAddress,
          account.displayName,
          JSON.stringify(to),
          JSON.stringify(cc),
          subject,
          textBody,
          makeSnippet(textBody || subject),
          `thr_${id}`,
        ]
      );
      ctx.events.publish('mail.updated', { action: 'draft', messageId: id });
      return { message: rowToMessage(rows[0]!) };
    });

    ctx.actions.register('update_message_flags', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'mail.read');
      const messageId = String(payload.messageId ?? '').trim();
      const cur = await assertCanAccessMessage(messageId, principal);
      const isRead = payload.isRead !== undefined ? Boolean(payload.isRead) : cur.isRead;
      const isStarred = payload.isStarred !== undefined ? Boolean(payload.isStarred) : cur.isStarred;
      const folder =
        typeof payload.folder === 'string' &&
        ['inbox', 'sent', 'drafts', 'archive', 'trash'].includes(payload.folder)
          ? payload.folder
          : cur.folder;
      const rows = await ctx.db.query<MessageRow>(
        `UPDATE mail_messages SET is_read = $1, is_starred = $2, folder = $3 WHERE id = $4 RETURNING *`,
        [isRead, isStarred, folder, messageId]
      );
      ctx.events.publish('mail.updated', { action: 'flags', messageId });
      return { message: rowToMessage(rows[0]!) };
    });

    ctx.actions.register('delete_message', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'mail.send');
      const messageId = String(payload.messageId ?? '').trim();
      const cur = await assertCanAccessMessage(messageId, principal);
      if (cur.folder === 'trash' || payload.permanent) {
        await ctx.db.query('DELETE FROM mail_messages WHERE id = $1', [messageId]);
        return { deleted: true, permanent: true, messageId };
      }
      await ctx.db.query(`UPDATE mail_messages SET folder = 'trash' WHERE id = $1`, [messageId]);
      ctx.events.publish('mail.updated', { action: 'trash', messageId });
      return { deleted: true, permanent: false, messageId };
    });

    // ==================== AI Writing & Summarization ====================

    ctx.actions.register('ai_draft_mail', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'mail.send');
      const intent = String(payload.intent ?? '').trim();
      if (!intent) throw new Error('请简要描述你想写的邮件内容');
      const tone = String(payload.tone ?? 'formal');
      const replyToId = payload.replyToMessageId ? String(payload.replyToMessageId).trim() : '';
      const orig = replyToId ? await assertCanAccessMessage(replyToId, principal).catch(() => null) : null;
      const modelId = typeof payload.modelId === 'string' ? payload.modelId : undefined;

      const toneHint =
        tone === 'friendly'
          ? '亲切自然、友好协作'
          : tone === 'concise'
            ? '简明扼要、直奔主题'
            : '正式得体、专业清晰';

      let subject = orig ? `Re: ${orig.subject.replace(/^Re:\s*/i, '')}` : intent.slice(0, 32);
      let body = orig
        ? `你好 ${orig.fromName || orig.fromAddress}：\n\n收到你关于「${orig.subject}」的邮件。\n\n${intent}\n\n如有需要进一步确认的细节，欢迎随时沟通。\n\n此致\n${principal.displayName}`
        : `你好：\n\n${intent}\n\n期待你的反馈，感谢支持！\n\n此致\n${principal.displayName}`;

      const aiCap = ctx.capabilities.get<AiGatewayCapabilityV1>('cap:ai-gateway/v1');
      if (aiCap) {
        const models = aiCap.listModels();
        const picked = modelId
          ? models.find((m) => m.id === modelId)
          : models.find((m) => m.isDefault) ?? models[0];
        if (picked && picked.provider !== 'mock-demo') {
          try {
            const res = await aiCap.completeText({
              modelId: picked.id,
              systemPrompt: `你是企业专业邮件写作助手。语气风格：${toneHint}。请以 JSON 返回 {"subject": "...", "body": "..."}，不要输出多余文字。`,
              userPrompt: orig
                ? `原邮件主题：${orig.subject}\n原发件人：${orig.fromName}\n原邮件内容：${orig.textBody.slice(0, 1000)}\n\n我的回复意图：${intent}\n署名为：${principal.displayName}`
                : `写信意图：${intent}\n署名为：${principal.displayName}`,
              maxTokens: 1200,
            });
            const jm = res.text.match(/\{[\s\S]*\}/);
            if (jm) {
              const parsed = JSON.parse(jm[0]) as { subject?: string; body?: string };
              if (parsed.subject) subject = parsed.subject;
              if (parsed.body) body = parsed.body;
            }
          } catch {
            // fallback to structured draft above
          }
        }
      }
      return { subject, body };
    });

    ctx.actions.register('ai_summarize_mail', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'mail.read');
      const messageId = String(payload.messageId ?? '').trim();
      const msg = await assertCanAccessMessage(messageId, principal);

      let summary = `• 主题：${msg.subject}\n• 发件人：${msg.fromName || msg.fromAddress}\n• 核心摘要：${msg.snippet}`;
      const aiCap = ctx.capabilities.get<AiGatewayCapabilityV1>('cap:ai-gateway/v1');
      if (aiCap) {
        const models = aiCap.listModels();
        const picked = models.find((m) => m.isDefault) ?? models[0];
        if (picked && picked.provider !== 'mock-demo') {
          try {
            const res = await aiCap.completeText({
              modelId: picked.id,
              systemPrompt: '你是高效的企业邮件助手，请用 3 条简洁中文要点总结邮件核心内容，并列出可执行的跟进待办建议。',
              userPrompt: `主题：${msg.subject}\n发件人：${msg.fromName} <${msg.fromAddress}>\n正文：\n${msg.textBody.slice(0, 3000)}`,
              maxTokens: 600,
            });
            if (res.text.trim()) summary = res.text.trim();
          } catch {
            // keep structured fallback
          }
        }
      }
      return { messageId: msg.id, summary };
    });

    // ==================== Cross-Plugin Lark Synergy Conversions ====================

    ctx.actions.register('convert_to_task', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'mail.read');
      const messageId = String(payload.messageId ?? '').trim();
      const msg = await assertCanAccessMessage(messageId, principal);
      const tasksCap = ctx.capabilities.get<TasksCapabilityV1>('cap:tasks/v1');
      if (!tasksCap) throw new Error('协同待办插件未启用');

      const mailUri = buildResourceUri({
        workspaceId: principal.workspaceId,
        pluginId: 'official.mail',
        entityType: 'message',
        entityId: msg.id,
      });
      const created = await tasksCap.createTask({
        workspaceId: principal.workspaceId,
        title: `[邮件跟进] ${msg.subject}`.slice(0, 80),
        description: `发件人：${msg.fromName} <${msg.fromAddress}>\n时间：${msg.sentAt}\n\n${msg.textBody.slice(0, 1200)}`,
        priority: 'high',
        creatorId: principal.id,
        creatorName: principal.displayName,
        sourceUri: mailUri,
      });
      return { task: created, mailUri };
    });

    ctx.actions.register('save_to_doc', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'mail.read');
      const messageId = String(payload.messageId ?? '').trim();
      const msg = await assertCanAccessMessage(messageId, principal);
      const docsCap = ctx.capabilities.get<DocsCapabilityV1>('cap:docs/v1');
      if (!docsCap) throw new Error('协同知识库插件未启用');

      const mailUri = buildResourceUri({
        workspaceId: principal.workspaceId,
        pluginId: 'official.mail',
        entityType: 'message',
        entityId: msg.id,
      });
      const createdDoc = await docsCap.createDocument({
        workspaceId: principal.workspaceId,
        title: `邮件归档 · ${msg.subject}`.slice(0, 80),
        contentMarkdown: [
          `# ${msg.subject}`,
          '',
          `- **发件人**：${msg.fromName} <${msg.fromAddress}>`,
          `- **收件人**：${msg.to.join(', ')}`,
          `- **时间**：${msg.sentAt}`,
          '',
          '---',
          '',
          msg.textBody,
        ].join('\n'),
        authorId: principal.id,
        authorName: principal.displayName,
      });
      await ctx.links
        .link({
          fromUri: createdDoc.uri,
          toUri: mailUri,
          relation: 'generated_from',
          label: createdDoc.title,
          principal,
        })
        .catch(() => {});
      return { doc: createdDoc, mailUri };
    });

    ctx.actions.register('convert_to_event', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'mail.read');
      const messageId = String(payload.messageId ?? '').trim();
      const msg = await assertCanAccessMessage(messageId, principal);
      const calCap = ctx.capabilities.get<CalendarCapabilityV1>('cap:calendar/v1');
      if (!calCap) throw new Error('团队日历插件未启用');

      const mailUri = buildResourceUri({
        workspaceId: principal.workspaceId,
        pluginId: 'official.mail',
        entityType: 'message',
        entityId: msg.id,
      });
      const startAt = payload.startAt
        ? String(payload.startAt)
        : new Date(Date.now() + 3600_000).toISOString();
      const endAt = payload.endAt
        ? String(payload.endAt)
        : new Date(new Date(startAt).getTime() + 3600_000).toISOString();
      const createdEvent = await calCap.createEvent({
        workspaceId: principal.workspaceId,
        title: `[邮件讨论] ${msg.subject}`.slice(0, 80),
        startAt,
        endAt,
        organizerId: principal.id,
        description: `关联邮件来自 ${msg.fromName} <${msg.fromAddress}>：\n\n${msg.snippet}`,
        sourceUri: mailUri,
      });
      return { event: createdEvent, mailUri };
    });

    ctx.actions.register('share_to_chat', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'mail.read');
      const messageId = String(payload.messageId ?? '').trim();
      const defaultChannel =
        principal.workspaceId === 'ws_default'
          ? 'chn_general'
          : `chn_general_${principal.workspaceId}`;
      const rawCh = String(payload.channelId ?? '').trim();
      const channelId = !rawCh || (rawCh === 'chn_general' && principal.workspaceId !== 'ws_default')
        ? defaultChannel
        : rawCh;
      const msg = await assertCanAccessMessage(messageId, principal);
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      if (!messaging) throw new Error('团队消息插件未启用');

      const card: InteractiveCard = {
        schemaVersion: 'a2ui/v1',
        cardId: `card_mail_${msg.id}_${Date.now()}`,
        sourcePluginId: 'official.mail',
        header: {
          title: `📧 邮件分享：${msg.subject}`,
          subtitle: `发件人：${msg.fromName || msg.fromAddress}`,
          badge: '团队邮箱',
          tone: 'info',
        },
        blocks: [
          {
            type: 'fields',
            items: [
              { label: '发件人', value: `${msg.fromName} <${msg.fromAddress}>` },
              { label: '时间', value: new Date(msg.sentAt).toLocaleString() },
            ],
          },
          { type: 'text', content: msg.snippet },
          {
            type: 'actions',
            actions: [
              {
                id: 'mail_to_task',
                label: '转为待办任务',
                style: 'primary',
                pluginId: 'official.mail',
                action: 'convert_to_task',
                payload: { messageId: msg.id },
              },
              {
                id: 'mail_to_doc',
                label: '归档知识库',
                style: 'secondary',
                pluginId: 'official.mail',
                action: 'save_to_doc',
                payload: { messageId: msg.id },
              },
            ],
          },
        ],
      };

      await messaging.sendInteractiveCard({
        channelId,
        senderId: principal.id,
        card,
      });
      return { shared: true, channelId };
    });

    // ==================== AI Tools ====================

    ctx.tools.register('list_recent_emails', async (args, { principal }) => {
      const accounts = await listAccessibleAccounts(principal);
      const acctIds = new Set(accounts.map((a) => a.id));
      const folder = String(args.folder ?? 'inbox');
      const q = String(args.search ?? '').trim().toLowerCase();
      const rows = await ctx.db.query<MessageRow>(
        'SELECT * FROM mail_messages WHERE workspace_id = $1 AND folder = $2 ORDER BY sent_at DESC LIMIT 30',
        [principal.workspaceId, folder]
      );
      const items = rows
        .map(rowToMessage)
        .filter(
          (m) =>
            (m.ownerId === principal.id || acctIds.has(m.accountId)) &&
            (!q || m.subject.toLowerCase().includes(q) || m.textBody.toLowerCase().includes(q))
        )
        .slice(0, 12)
        .map((m) => ({
          id: m.id,
          from: `${m.fromName} <${m.fromAddress}>`,
          subject: m.subject,
          snippet: m.snippet,
          isRead: m.isRead,
          sentAt: m.sentAt,
        }));
      return { count: items.length, messages: items };
    });

    ctx.tools.register('draft_email_with_ai', async (args, { principal }) => {
      const intent = String(args.intent ?? '').trim();
      const accounts = await listAccessibleAccounts(principal);
      const acct = accounts[0]!;
      const id = `msg_${randomUUID().slice(0, 10)}`;
      const subject = intent.slice(0, 32) || 'AI 邮件草稿';
      const body = `你好：\n\n${intent}\n\n此致\n${principal.displayName}`;
      await ctx.db.query(
        `INSERT INTO mail_messages
          (id, workspace_id, account_id, owner_id, message_uid, folder,
           from_address, from_name, to_json, subject, text_body, snippet, is_read, thread_id)
         VALUES ($1,$2,$3,$4,$5,'drafts',$6,$7,$8,$9,$10,$11,true,$12)`,
        [
          id,
          principal.workspaceId,
          acct.id,
          principal.id,
          `draft:${id}`,
          acct.emailAddress,
          acct.displayName,
          JSON.stringify(safeArr(args.to)),
          subject,
          body,
          makeSnippet(body),
          `thr_${id}`,
        ]
      );
      return { draftId: id, subject, route: '/mail' };
    });

    ctx.tools.register('send_email', async (args, { principal }) => {
      const res = await sendMailCore(
        {
          to: safeArr(args.to),
          subject: String(args.subject ?? ''),
          text: String(args.text ?? ''),
        },
        principal
      );
      return { messageId: res.message.id, deliveryMode: res.deliveryMode, sentAt: res.message.sentAt };
    });
  },
});
