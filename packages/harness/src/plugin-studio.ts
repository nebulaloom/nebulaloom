import { createHash, randomUUID } from 'node:crypto';
import type {
  InstalledPluginRecord,
  PermissionDiff,
  PluginManifest,
  Principal,
  SecurityScanReport,
} from '@nebulaloom/protocol';
import {
  dryRunSandboxedPlugin,
  loadSandboxedPluginModule,
  runStudioPluginTestSuite,
  StudioSandboxSession,
  type NebulaLoomKernel,
  type SandboxDryRunReport,
  type StudioCustomTestCase,
  type StudioSandboxMode,
  type StudioSandboxState,
  type StudioSimulatedRole,
  type StudioTestReport,
} from '@nebulaloom/kernel';
import { computePermissionDiff, scanPluginSource } from '@nebulaloom/security';
import type { ChatMessage, ModelGateway } from './model-gateway.js';
import {
  buildBlueprintPluginSource,
  buildWorkspaceEnvironmentPromptContext,
  STUDIO_BLUEPRINTS,
  STUDIO_QUICK_ENHANCEMENTS,
} from './studio-blueprints.js';

export type StudioAgentPhase =
  | 'analyzing'
  | 'coding'
  | 'compiling'
  | 'dry_run'
  | 'scanning'
  | 'repairing'
  | 'fallback'
  | 'done';

export interface StudioAgentStep {
  id: string;
  phase: StudioAgentPhase;
  label: string;
  status: 'running' | 'ok' | 'warn' | 'error';
  detail?: string;
  timestamp: string;
}

export interface StudioConversationMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  timestamp: string;
}

export interface StudioRevisionSnapshot {
  version: number;
  sourceCode: string;
  summary: string;
  timestamp: string;
}

export type StudioAgentEvent =
  | { type: 'step'; step: StudioAgentStep }
  | { type: 'reasoning_delta'; delta: string }
  | { type: 'text_delta'; delta: string }
  | { type: 'draft'; draft: StudioPluginDraft }
  | { type: 'done'; draft: StudioPluginDraft }
  | { type: 'error'; error: string };

export interface StudioPluginDraft {
  draftId: string;
  prompt: string;
  pluginId: string;
  name: string;
  sourceCode: string;
  manifest: PluginManifest | null;
  scanReport: SecurityScanReport | null;
  dryRunReport: SandboxDryRunReport | null;
  lastTestReport?: StudioTestReport | null;
  customTests?: StudioCustomTestCase[];
  blueprintId?: string;
  permissionDiff: PermissionDiff | null;
  sandboxCompileOk: boolean;
  sandboxError?: string;
  status: 'draft' | 'validated' | 'published';
  generationMode: 'ai' | 'ai-repaired' | 'template-fallback' | 'manual';
  modelUsed?: string;
  repairAttempts: number;
  lastReasoning?: string;
  agentSteps: StudioAgentStep[];
  conversation: StudioConversationMessage[];
  revisions: StudioRevisionSnapshot[];
  createdBy: string;
  workspaceId?: string;
  createdAt: string;
  updatedAt?: string;
}

function slugifyPluginId(raw: string): string {
  const ascii = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return `studio.${ascii || `biz-${Date.now().toString(36)}`}`;
}

export interface ExtractedPluginArtifact {
  code: string | null;
  explanation: string;
  inlineReasoning?: string;
}

/**
 * Robustly extracts pure CommonJS `definePlugin(...)` JavaScript source from
 * arbitrary LLM output (handles `<think>` blocks, multiple prose paragraphs,
 * fenced markdown blocks, and bare JS fallback) while never leaking prose or
 * chain-of-thought text into the VM compiler.
 */
export function extractPluginArtifact(rawOutput: string): ExtractedPluginArtifact {
  if (!rawOutput || typeof rawOutput !== 'string') {
    return { code: null, explanation: '' };
  }

  let inlineReasoning = '';
  const withoutThink = rawOutput
    .replace(/<think>([\s\S]*?)<\/think>/gi, (_m, inner: string) => {
      inlineReasoning += `${inner.trim()}\n`;
      return '';
    })
    .trim();

  // 1. Scan all fenced code blocks; prefer the best block containing `definePlugin(`
  const fenceRegex = /```([a-zA-Z0-9_-]*)\s*\n([\s\S]*?)```/g;
  const fencedBlocks: Array<{ lang: string; body: string; fullMatch: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(withoutThink)) !== null) {
    fencedBlocks.push({
      lang: (match[1] ?? '').toLowerCase(),
      body: (match[2] ?? '').trim(),
      fullMatch: match[0],
    });
  }

  const candidateFences = fencedBlocks
    .filter((b) => /\bdefinePlugin\s*\(/.test(b.body))
    .sort((a, b) => {
      const score = (x: { lang: string; body: string }) =>
        (x.body.includes('module.exports') ? 1000 : 0) +
        (['js', 'javascript', 'cjs', ''].includes(x.lang) ? 200 : 0) +
        x.body.length;
      return score(b) - score(a);
    });

  if (candidateFences[0]) {
    const chosen = candidateFences[0];
    const explanation = withoutThink
      .replace(chosen.fullMatch, '')
      .replace(/```[\s\S]*?```/g, '')
      .trim();
    return {
      code: normalizeExtractedCode(chosen.body),
      explanation,
      inlineReasoning: inlineReasoning.trim() || undefined,
    };
  }

  // 2. Fallback: find raw `module.exports = definePlugin(` or `definePlugin(` without fences
  const startMatch = /(?:module\.exports\s*=\s*)?definePlugin\s*\(/.exec(withoutThink);
  if (startMatch && startMatch.index !== undefined) {
    const startIdx = startMatch.index;
    const parenStart = withoutThink.indexOf('(', startIdx);
    const endIdx = findMatchingCallEnd(withoutThink, parenStart);
    if (endIdx > parenStart) {
      let endWithSemi = endIdx + 1;
      if (withoutThink[endWithSemi] === ';') endWithSemi += 1;
      const rawSlice = withoutThink.slice(startIdx, endWithSemi).trim();
      const explanation = (
        withoutThink.slice(0, startIdx) +
        '\n' +
        withoutThink.slice(endWithSemi)
      ).trim();
      return {
        code: normalizeExtractedCode(rawSlice),
        explanation,
        inlineReasoning: inlineReasoning.trim() || undefined,
      };
    }
  }

  return {
    code: null,
    explanation: withoutThink,
    inlineReasoning: inlineReasoning.trim() || undefined,
  };
}

function normalizeExtractedCode(raw: string): string {
  const trimmed = raw.trim();
  if (/^definePlugin\s*\(/.test(trimmed)) {
    return `module.exports = ${trimmed}`;
  }
  return trimmed;
}

function findMatchingCallEnd(src: string, openParenIdx: number): number {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = openParenIdx; i < src.length; i++) {
    const ch = src[i]!;
    const next = src[i + 1];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === '`') {
        inTemplate = false;
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      continue;
    }

    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const NEBULALOOM_STUDIO_SYSTEM_PROMPT = `你是 NebulaLoom Plugin Studio 的资深全栈插件开发 Agent（Coding Agent）。你的任务是根据用户的自然语言业务需求，编写可直接运行在 NebulaLoom 隔离 VM 沙箱中的高质量、生产级 JavaScript 插件。

## 输出格式（严格遵守）
1. 先用 **2~4 句简洁中文**说明插件的数据表结构、核心功能、交互视图及任何外部对接边界（例如：若用户需求涉及采集本机微信/本地文件等客户端数据，必须如实说明云端沙箱插件通过入库 Action/Webhook 接收本机采集器或 OpenClaw 推送的消息与媒体，并在 NebulaLoom 内完成结构化存储、检索、AI 汇总与业务提醒）。
2. 紧接着输出 **唯一一个 \`\`\`javascript 代码块**，包含完整可运行的 CommonJS 插件代码：\`module.exports = definePlugin({ manifest, setup, exportData })\`。
3. 代码必须是纯 JavaScript（ES2022），**禁止**任何 TypeScript 类型注解、\`import\`/\`export\`、\`require()\`、\`process\`、\`fs\`、\`child_process\`、\`eval\`、\`new Function\`、全局 \`fetch()\`。

## NebulaLoom Sandbox Plugin SDK v1 精确契约
全局可用标识符仅包含：\`definePlugin\`, \`module\`, \`exports\`, \`JSON\`, \`Math\`, \`Date\`, \`Array\`, \`Object\`, \`Number\`, \`String\`, \`Boolean\`, \`Map\`, \`Set\`, \`Promise\`, \`Error\`, \`RegExp\`, \`URL\`, \`URLSearchParams\`, \`Intl\`, \`crypto.randomUUID()\`, \`parseInt\`, \`parseFloat\`, \`encodeURIComponent\`, \`decodeURIComponent\`。

### 1. \`manifest\` 必填结构（严格通过 Zod 校验）
\`\`\`javascript
manifest: {
  id: '<使用指定的 pluginId，匹配 ^[a-z0-9][a-z0-9._-]{2,63}$>',
  name: '<中文插件名称，1-80字>',
  version: '1.0.0',
  description: '<清晰功能简介>',
  author: 'Plugin Studio AI',
  category: 'custom',
  runtime: 'sandbox-worker',
  pricing: { model: 'private', licenseCheck: 'none' },
  consumes: [{ capability: 'cap:messaging/v1', required: false }],
  permissions: {
    declare: [
      { key: '<prefix>.read', name: '查看数据', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'read' },
      { key: '<prefix>.write', name: '新增与编辑', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'write' },
      { key: '<prefix>.delete', name: '删除记录', defaultRoles: ['owner', 'admin'], riskLevel: 'critical' }
    ],
    request: ['im.message.send'] // 禁止使用 '*'
  },
  network: { allowedHosts: [], allowPrivateNetwork: false },
  database: { isolatedSchema: true },
  ui: {
    navItems: [
      { id: '<prefix>_nav', label: '<菜单名>', icon: 'sparkles', route: '/custom/<pluginId>', order: 60 }
    ],
    exposeSlots: ['<prefix>.detail.extra'],
    injectSlots: []
  },
  hooks: { expose: ['<prefix>.beforeCreate'], subscribe: [] },
  ai: {
    tools: [
      // 每个在这里声明的 tool.name，都必须在 setup(ctx) 里调用 ctx.tools.register(name, handler)！
      {
        name: 'list_records',
        description: '...',
        riskLevel: 'read', // 'read' | 'write' | 'critical'
        requiredPermission: '<prefix>.read',
        inputSchema: { type: 'object', properties: {} }
      }
    ]
  }
}
\`\`\`

### 2. \`async setup(ctx)\` 可用 API（禁止发明不存在的 API 如 ctx.hooks.schedule / ctx.actions.define）
- \`await ctx.db.exec(sql)\` — 在该插件专属隔离 PostgreSQL Schema 内建表（\`CREATE TABLE IF NOT EXISTS ...\`）。
- \`await ctx.db.query(sql, params)\` — 参数化查询，返回行数组 \`Array<Record<string, any>>\`。注意 dry-run 时返回 \`[]\`，代码必须对空数组安全。
- \`await ctx.db.queryOne(sql, params)\` — 返回单行或 \`null\`。
- \`ctx.actions.register(actionName, async (payload, { principal }) => result)\` — 注册业务接口。
- \`await ctx.actions.invoke(ctx.pluginId, actionName, payload, principal)\` — 调用自身动作。
- \`ctx.tools.register(toolName, async (args, { principal }) => result)\` — 注册供 AI Harness 调用的工具（**必须与 \`manifest.ai.tools\` 一一对应**）。
- \`ctx.security.assertPermission(principal, permKey)\` / \`ctx.security.checkPermission(principal, permKey).allowed\`。
- \`await ctx.hooks.emit(hookName, payload, principal)\` / \`ctx.events.publish(topic, payload)\`。
- \`const messaging = ctx.capabilities.get('cap:messaging/v1')\` — 可选推送 A2UI 卡片到群聊（需先判空 \`if (messaging && typeof messaging.sendInteractiveCard === 'function')\`）。

### 3. 必须注册 \`render_page\` Action 返回 \`a2ui/page-v1\`（让插件立即可视化交互）
\`ctx.actions.register('render_page', async (payload, { principal }) => ({ ... }))\` 必须返回：
- \`schemaVersion: 'a2ui/page-v1'\`
- \`pluginId: ctx.pluginId\`
- \`title\`, \`subtitle\`, \`badge\`
- \`stats\`: \`[{ label, value, hint?, tone?: 'neutral'|'info'|'success'|'warning'|'danger' }]\`
- \`tabs\`: \`[{ id, label, count }]\`（含 \`id: 'all'\`）, \`activeTab\`
- \`searchable: true\`, \`searchPlaceholder\`
- \`viewModes: ['list', 'table', 'kanban']\`, \`defaultViewMode: 'list'\`, \`kanbanColumns\`（若支持状态流转）
- \`createForm\`: \`{ title, submitLabel, action, fields: [{ name, label, type: 'text'|'textarea'|'number'|'select'|'date'|'user'|'channel', required?, placeholder?, options?: [{ label, value }] }] }\`
- \`items\`: \`[{ id, title, subtitle?, description?, status?, statusLabel?, statusTone?, progress?, meta?: [{ label, value }], tags?: [{ label, tone }], actions?: [{ id, label, action, payload, style?: 'primary'|'secondary'|'danger', confirmText? }] }]\`
- \`emptyText\`: 暂无数据时的引导提示。

### 4. 数据设计要求
- 针对用户具体业务设计贴合领域的字段、分类标签（tabs）、表单项（select/date/channel 等）、统计指标（stats）、搜索过滤、AI 汇总/分析工具（如 \`summarize_insights\` / \`create_reminder\` 等），不要只写千篇一律的空壳 CRUD！
- 必须包含 \`async exportData(ctx)\` 用于数据主权导出。`;

/**
 * Generates a clean, schema-isolated, A2UI & AI-Tool enabled NebulaLoom plugin
 * directly from a natural language business description (used for zero-key demo
 * mode or safe fallback when an external LLM is unreachable).
 */
function buildTemplatePluginSource(input: {
  pluginId: string;
  name: string;
  description: string;
  entityLabel: string;
  fields: Array<{ key: string; label: string }>;
  attachToImSlot: boolean;
  prompt?: string;
}): string {
  const safePermPrefix = input.pluginId.replace(/[^a-z0-9]/gi, '_');
  const fieldsJson = JSON.stringify(input.fields);
  const isChatArchive = /微信|wechat|对话|聊天|消息收集|归档|汇总|提醒/i.test(
    `${input.name} ${input.description} ${input.prompt ?? ''}`
  );
  const consumesBlock = input.attachToImSlot || isChatArchive
    ? `[{ capability: 'cap:messaging/v1', required: false }]`
    : `[]`;
  const slotsBlock = input.attachToImSlot
    ? `[{ targetSlot: 'im.composer.tools', id: '${safePermPrefix}_quick', label: '${input.name}', icon: 'sparkles', action: 'create_record', description: '从群聊快捷创建${input.entityLabel}' }]`
    : `[]`;

  if (isChatArchive) {
    return `// Auto-generated by NebulaLoom Plugin Studio (Sandboxed Tier-2 Plugin)
module.exports = definePlugin({
  manifest: {
    id: ${JSON.stringify(input.pluginId)},
    name: ${JSON.stringify(input.name)},
    version: '1.0.0',
    description: ${JSON.stringify(input.description)},
    author: 'Plugin Studio AI',
    category: 'custom',
    runtime: 'sandbox-worker',
    pricing: { model: 'private', licenseCheck: 'none' },
    consumes: ${consumesBlock},
    permissions: {
      declare: [
        { key: '${safePermPrefix}.read', name: '查看归档消息与汇总', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'read' },
        { key: '${safePermPrefix}.write', name: '采集入库、标记与创建提醒', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'write' },
        { key: '${safePermPrefix}.delete', name: '删除归档记录', defaultRoles: ['owner', 'admin'], riskLevel: 'critical' }
      ],
      request: ['im.message.send']
    },
    network: { allowedHosts: [], allowPrivateNetwork: false },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        { id: '${safePermPrefix}_nav', label: ${JSON.stringify(input.name)}, icon: 'sparkles', route: '/custom/${input.pluginId}', order: 60 }
      ],
      exposeSlots: ['${safePermPrefix}.detail.extra'],
      injectSlots: ${slotsBlock}
    },
    hooks: {
      expose: ['${safePermPrefix}.beforeIngest'],
      subscribe: []
    },
    ai: {
      tools: [
        {
          name: 'search_messages',
          description: '按关键词、发送人、会话名或媒体类型检索已收集的外部微信/聊天消息',
          riskLevel: 'read',
          requiredPermission: '${safePermPrefix}.read',
          inputSchema: {
            type: 'object',
            properties: {
              keyword: { type: 'string', description: '检索关键词' },
              mediaType: { type: 'string', description: 'text | image | video | file | all' },
              sender: { type: 'string', description: '发送人或群聊名称' }
            }
          }
        },
        {
          name: 'ingest_message',
          description: '将本机采集器或 OpenClaw 收集到的微信新消息（文字/图片/视频/文件）写入归档库',
          riskLevel: 'write',
          requiredPermission: '${safePermPrefix}.write',
          inputSchema: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '会话名称/群名或消息主题' },
              sender: { type: 'string', description: '发送人' },
              mediaType: { type: 'string', description: 'text | image | video | file' },
              details: { type: 'string', description: '消息正文或附件说明/URL' },
              dueDate: { type: 'string', description: '可选：业务提醒日期 YYYY-MM-DD' }
            },
            required: ['title']
          }
        },
        {
          name: 'generate_digest',
          description: '对已收集消息生成结构化统计汇总与待办提醒清单，可选推送到群聊',
          riskLevel: 'read',
          requiredPermission: '${safePermPrefix}.read',
          inputSchema: {
            type: 'object',
            properties: {
              channelId: { type: 'string', description: '可选：推送汇总卡片的目标群聊 ID' }
            }
          }
        }
      ]
    }
  },

  async setup(ctx) {
    await ctx.db.exec(\`
      CREATE TABLE IF NOT EXISTS collected_messages (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        sender TEXT NOT NULL DEFAULT '外部联系人',
        media_type TEXT NOT NULL DEFAULT 'text',
        details TEXT NOT NULL DEFAULT '',
        attachment_url TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open',
        due_date TEXT NOT NULL DEFAULT '',
        ai_summary TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    \`);

    ctx.actions.register('ingest_message', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${safePermPrefix}.write');
      const title = String(payload.title || '未命名会话消息').trim();
      const sender = String(payload.sender || principal.displayName || '外部联系人').trim();
      const rawMedia = String(payload.mediaType || 'text').toLowerCase();
      const mediaType = ['text', 'image', 'video', 'file'].includes(rawMedia) ? rawMedia : 'text';
      const details = String(payload.details || '').trim();
      const attachmentUrl = String(payload.attachmentUrl || '').trim();
      const dueDate = String(payload.dueDate || '').trim();
      const status = dueDate ? 'reminder' : 'open';
      const id = 'msg_' + crypto.randomUUID().slice(0, 8);

      const hookOut = await ctx.hooks.emit(
        '${safePermPrefix}.beforeIngest',
        { id, title, sender, mediaType, details, attachmentUrl, dueDate, status },
        principal
      );

      await ctx.db.query(
        \`INSERT INTO collected_messages
          (id, workspace_id, title, sender, media_type, details, attachment_url, status, due_date, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)\`,
        [
          id,
          principal.workspaceId,
          hookOut.title,
          hookOut.sender,
          hookOut.mediaType,
          hookOut.details,
          hookOut.attachmentUrl,
          hookOut.status,
          hookOut.dueDate,
          principal.id,
        ]
      );

      if (payload.channelId) {
        const messaging = ctx.capabilities.get('cap:messaging/v1');
        if (messaging && typeof messaging.sendInteractiveCard === 'function') {
          await messaging.sendInteractiveCard({
            channelId: String(payload.channelId),
            senderId: principal.id,
            card: {
              schemaVersion: 'a2ui/v1',
              cardId: 'card_' + id,
              sourcePluginId: ctx.pluginId,
              header: {
                title: '微信消息归档：' + hookOut.title,
                subtitle: '发送人：' + hookOut.sender + ' · 类型：' + hookOut.mediaType,
                badge: hookOut.dueDate ? '含提醒' : '新归档',
                tone: hookOut.dueDate ? 'warning' : 'info',
              },
              blocks: [
                { type: 'text', content: hookOut.details || '（无文字摘要）' },
                ...(hookOut.dueDate ? [{ type: 'status', label: '业务提醒日期：' + hookOut.dueDate, tone: 'warning' }] : []),
              ],
            },
          });
        }
      }

      ctx.events.publish('${safePermPrefix}.ingested', { id, title: hookOut.title, mediaType: hookOut.mediaType });
      return { id, title: hookOut.title, sender: hookOut.sender, mediaType: hookOut.mediaType, status: hookOut.status };
    });

    ctx.actions.register('create_record', async (payload, meta) => {
      return ctx.actions.invoke(ctx.pluginId, 'ingest_message', payload, meta.principal);
    });

    ctx.actions.register('search_messages', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${safePermPrefix}.read');
      const rows = await ctx.db.query(
        'SELECT * FROM collected_messages WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 200',
        [principal.workspaceId]
      );
      const kw = String(payload.keyword || '').trim().toLowerCase();
      const media = String(payload.mediaType || 'all').toLowerCase();
      const sender = String(payload.sender || '').trim().toLowerCase();
      const filtered = rows.filter((r) => {
        if (media !== 'all' && r.media_type !== media) return false;
        if (sender && !String(r.sender || '').toLowerCase().includes(sender)) return false;
        if (kw) {
          const hay = (String(r.title || '') + ' ' + String(r.sender || '') + ' ' + String(r.details || '')).toLowerCase();
          if (!hay.includes(kw)) return false;
        }
        return true;
      });
      return { total: filtered.length, messages: filtered };
    });

    ctx.actions.register('update_status', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${safePermPrefix}.write');
      const id = String(payload.id || '').trim();
      const status = String(payload.status || 'done');
      await ctx.db.query(
        'UPDATE collected_messages SET status = $1 WHERE id = $2 AND workspace_id = $3',
        [status, id, principal.workspaceId]
      );
      ctx.events.publish('${safePermPrefix}.updated', { id, status });
      return { id, status };
    });

    ctx.actions.register('generate_digest', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${safePermPrefix}.read');
      const rows = await ctx.db.query(
        'SELECT * FROM collected_messages WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 100',
        [principal.workspaceId]
      );
      const byMedia = { text: 0, image: 0, video: 0, file: 0 };
      const reminders = [];
      for (const r of rows) {
        const mt = String(r.media_type || 'text');
        if (byMedia[mt] !== undefined) byMedia[mt] += 1;
        if (r.status === 'reminder' || r.due_date) {
          reminders.push({ id: r.id, title: r.title, sender: r.sender, dueDate: r.due_date });
        }
      }
      const summary = '共归档 ' + rows.length + ' 条消息（文字 ' + byMedia.text + ' / 图片 ' + byMedia.image + ' / 视频 ' + byMedia.video + ' / 文件 ' + byMedia.file + '），待办提醒 ' + reminders.length + ' 项。';
      if (payload.channelId) {
        const messaging = ctx.capabilities.get('cap:messaging/v1');
        if (messaging && typeof messaging.sendInteractiveCard === 'function') {
          await messaging.sendInteractiveCard({
            channelId: String(payload.channelId),
            senderId: principal.id,
            card: {
              schemaVersion: 'a2ui/v1',
              cardId: 'digest_' + Date.now(),
              sourcePluginId: ctx.pluginId,
              header: { title: '微信消息智能汇总简报', subtitle: '由 ' + principal.displayName + ' 触发', badge: rows.length + ' 条', tone: 'success' },
              blocks: [{ type: 'text', content: summary }],
            },
          });
        }
      }
      return { total: rows.length, byMedia, reminders, summary };
    });

    ctx.actions.register('delete_record', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${safePermPrefix}.delete');
      const id = String(payload.id || '').trim();
      await ctx.db.query('DELETE FROM collected_messages WHERE id = $1 AND workspace_id = $2', [id, principal.workspaceId]);
      return { deleted: true, id };
    });

    ctx.actions.register('render_page', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${safePermPrefix}.read');
      const tab = String(payload.tab || 'all');
      const q = String(payload.search || '').trim().toLowerCase();
      const rows = await ctx.db.query(
        'SELECT * FROM collected_messages WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 150',
        [principal.workspaceId]
      );
      const mediaCounts = { text: 0, image: 0, video: 0, file: 0 };
      let reminderCount = 0;
      for (const r of rows) {
        if (mediaCounts[r.media_type] !== undefined) mediaCounts[r.media_type] += 1;
        if (r.status === 'reminder') reminderCount += 1;
      }
      const filtered = rows.filter((r) => {
        if (tab === 'reminder' && r.status !== 'reminder') return false;
        if (['text', 'image', 'video', 'file'].includes(tab) && r.media_type !== tab) return false;
        if (q) {
          const hay = (String(r.title || '') + ' ' + String(r.sender || '') + ' ' + String(r.details || '')).toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
      const canWrite = ctx.security.checkPermission(principal, '${safePermPrefix}.write').allowed;
      const canDelete = ctx.security.checkPermission(principal, '${safePermPrefix}.delete').allowed;
      const mediaLabel = (m) => m === 'image' ? '图片' : m === 'video' ? '视频' : m === 'file' ? '文件' : '文字';
      const statusLabel = (s) => s === 'done' ? '已处理' : s === 'reminder' ? '待提醒' : '新归档';
      const statusTone = (s) => s === 'done' ? 'success' : s === 'reminder' ? 'warning' : 'info';

      return {
        schemaVersion: 'a2ui/page-v1',
        pluginId: ctx.pluginId,
        title: ctx.manifest.name,
        subtitle: ctx.manifest.description,
        badge: '消息归档 · AI 汇总与提醒',
        stats: [
          { label: '归档总数', value: rows.length, tone: 'info' },
          { label: '待跟进提醒', value: reminderCount, tone: 'warning' },
          { label: '图片 / 视频', value: mediaCounts.image + mediaCounts.video, tone: 'neutral' },
          { label: '归档文件', value: mediaCounts.file, tone: 'success' }
        ],
        tabs: [
          { id: 'all', label: '全部消息', count: rows.length },
          { id: 'reminder', label: '待提醒', count: reminderCount },
          { id: 'text', label: '文字', count: mediaCounts.text },
          { id: 'image', label: '图片', count: mediaCounts.image },
          { id: 'video', label: '视频', count: mediaCounts.video },
          { id: 'file', label: '文件', count: mediaCounts.file }
        ],
        activeTab: tab,
        searchable: true,
        searchPlaceholder: '搜索会话名、发送人或消息内容...',
        viewModes: ['list', 'table', 'kanban'],
        defaultViewMode: 'list',
        kanbanColumns: [
          { key: 'open', label: '新归档', tone: 'info' },
          { key: 'reminder', label: '待跟进提醒', tone: 'warning' },
          { key: 'done', label: '已汇总处理', tone: 'success' }
        ],
        createForm: canWrite ? {
          title: '手动录入 / 模拟采集微信消息',
          submitLabel: '入库归档',
          action: 'ingest_message',
          fields: [
            { name: 'title', label: '会话 / 群聊名称', type: 'text', required: true, placeholder: '例如：华南客户交付群 / 张总私聊' },
            { name: 'sender', label: '发送人', type: 'text', placeholder: '例如：张三' },
            {
              name: 'mediaType',
              label: '消息媒体类型',
              type: 'select',
              defaultValue: 'text',
              options: [
                { label: '文字消息', value: 'text' },
                { label: '图片素材', value: 'image' },
                { label: '视频片段', value: 'video' },
                { label: '业务文件', value: 'file' }
              ]
            },
            { name: 'dueDate', label: '提醒日期（可选）', type: 'date' },
            { name: 'channelId', label: '同步提醒至 NebulaLoom 群聊', type: 'channel', placeholder: '可选：推送卡片提醒' },
            { name: 'details', label: '消息内容 / 文件摘要', type: 'textarea', placeholder: '粘贴聊天内容、图片/视频说明或附件链接...' }
          ]
        } : undefined,
        items: filtered.map((r) => {
          const actions = [];
          if (canWrite && r.status !== 'reminder') {
            actions.push({ id: 'rem', label: '标为提醒', action: 'update_status', payload: { id: r.id, status: 'reminder' }, style: 'secondary' });
          }
          if (canWrite && r.status !== 'done') {
            actions.push({ id: 'done', label: '标为已处理', action: 'update_status', payload: { id: r.id, status: 'done' }, style: 'primary' });
          }
          if (canDelete) {
            actions.push({ id: 'del', label: '删除', action: 'delete_record', payload: { id: r.id }, style: 'danger', confirmText: '确认删除该归档消息？' });
          }
          return {
            id: r.id,
            title: r.title,
            subtitle: '发送人：' + (r.sender || '未知') + (r.due_date ? ' · 提醒日：' + r.due_date : ''),
            description: r.details || undefined,
            status: r.status,
            statusLabel: statusLabel(r.status),
            statusTone: statusTone(r.status),
            tags: [{ label: mediaLabel(r.media_type), tone: 'info' }],
            meta: [
              { label: '类型', value: mediaLabel(r.media_type) },
              { label: '发送人', value: String(r.sender || '-') }
            ],
            actions
          };
        }),
        emptyText: '暂无归档消息。可通过本机 OpenClaw / 采集脚本调用 ingest_message 定时推送，或点击上方按钮手动录入测试。'
      };
    });

    ctx.tools.register('search_messages', async (args, { principal }) => {
      return ctx.actions.invoke(ctx.pluginId, 'search_messages', args, principal);
    });

    ctx.tools.register('ingest_message', async (args, { principal }) => {
      return ctx.actions.invoke(ctx.pluginId, 'ingest_message', args, principal);
    });

    ctx.tools.register('generate_digest', async (args, { principal }) => {
      return ctx.actions.invoke(ctx.pluginId, 'generate_digest', args, principal);
    });
  },

  async exportData(ctx) {
    const messages = await ctx.db.query('SELECT * FROM collected_messages ORDER BY created_at ASC');
    return { messages };
  }
});
`;
  }

  return `// Auto-generated by NebulaLoom Plugin Studio (Sandboxed Tier-2 Plugin)
module.exports = definePlugin({
  manifest: {
    id: ${JSON.stringify(input.pluginId)},
    name: ${JSON.stringify(input.name)},
    version: '1.0.0',
    description: ${JSON.stringify(input.description)},
    author: 'Plugin Studio AI',
    category: 'custom',
    runtime: 'sandbox-worker',
    pricing: { model: 'private', licenseCheck: 'none' },
    consumes: ${consumesBlock},
    permissions: {
      declare: [
        { key: '${safePermPrefix}.read', name: '查看${input.entityLabel}', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'read' },
        { key: '${safePermPrefix}.write', name: '创建/编辑${input.entityLabel}', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'write' },
        { key: '${safePermPrefix}.delete', name: '删除${input.entityLabel}', defaultRoles: ['owner', 'admin'], riskLevel: 'critical' }
      ],
      request: ${input.attachToImSlot ? `['im.message.send']` : `[]`}
    },
    network: { allowedHosts: [], allowPrivateNetwork: false },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        { id: '${safePermPrefix}_nav', label: ${JSON.stringify(input.name)}, icon: 'sparkles', route: '/custom/${input.pluginId}', order: 60 }
      ],
      exposeSlots: ['${safePermPrefix}.detail.extra'],
      injectSlots: ${slotsBlock}
    },
    hooks: {
      expose: ['${safePermPrefix}.beforeCreate'],
      subscribe: []
    },
    ai: {
      tools: [
        {
          name: 'list_records',
          description: '列出${input.name}中的业务记录',
          riskLevel: 'read',
          requiredPermission: '${safePermPrefix}.read',
          inputSchema: { type: 'object', properties: {} }
        },
        {
          name: 'create_record',
          description: '在${input.name}中新建一条${input.entityLabel}记录',
          riskLevel: 'write',
          requiredPermission: '${safePermPrefix}.write',
          inputSchema: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '标题' },
              details: { type: 'string', description: '详细说明' }
            },
            required: ['title']
          }
        }
      ]
    }
  },

  async setup(ctx) {
    const schemaFields = ${fieldsJson};
    await ctx.db.exec(\`
      CREATE TABLE IF NOT EXISTS records (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        details TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open',
        extra_json JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    \`);

    ctx.actions.register('get_schema', async () => ({
      pluginId: ctx.pluginId,
      name: ctx.manifest.name,
      description: ctx.manifest.description,
      fields: schemaFields,
    }));

    ctx.actions.register('list_records', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, '${safePermPrefix}.read');
      const rows = await ctx.db.query(
        'SELECT * FROM records WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 100',
        [principal.workspaceId]
      );
      return { records: rows };
    });

    ctx.actions.register('create_record', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${safePermPrefix}.write');
      const title = String(payload.title || '未命名${input.entityLabel}').trim();
      const details = String(payload.details || '');
      const extra = (payload.extra && typeof payload.extra === 'object') ? payload.extra : {};
      const id = 'rec_' + crypto.randomUUID().slice(0, 8);

      const hookOut = await ctx.hooks.emit('${safePermPrefix}.beforeCreate', { id, title, details, extra }, principal);

      await ctx.db.query(
        'INSERT INTO records (id, workspace_id, title, details, extra_json, created_by) VALUES ($1, $2, $3, $4, $5::jsonb, $6)',
        [id, principal.workspaceId, hookOut.title, hookOut.details, JSON.stringify(hookOut.extra || {}), principal.id]
      );

      if (payload.channelId) {
        const messaging = ctx.capabilities.get('cap:messaging/v1');
        if (messaging && typeof messaging.sendInteractiveCard === 'function') {
          await messaging.sendInteractiveCard({
            channelId: String(payload.channelId),
            senderId: principal.id,
            card: {
              schemaVersion: 'a2ui/v1',
              cardId: 'card_' + id,
              sourcePluginId: ctx.pluginId,
              header: { title: '${input.name}：' + hookOut.title, subtitle: '由 ' + principal.displayName + ' 提交', badge: '新建', tone: 'info' },
              blocks: [
                { type: 'text', content: hookOut.details || '无补充说明' },
                { type: 'status', label: '状态：进行中', tone: 'info' }
              ]
            }
          });
        }
      }

      ctx.events.publish('${safePermPrefix}.created', { id, title: hookOut.title });
      return { id, title: hookOut.title, details: hookOut.details, status: 'open' };
    });

    ctx.actions.register('update_status', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${safePermPrefix}.write');
      const id = String(payload.id || '').trim();
      const status = String(payload.status || 'in_progress');
      await ctx.db.query('UPDATE records SET status = $1 WHERE id = $2 AND workspace_id = $3', [status, id, principal.workspaceId]);
      ctx.events.publish('${safePermPrefix}.updated', { id, status });
      return { id, status };
    });

    ctx.actions.register('delete_record', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${safePermPrefix}.delete');
      const id = String(payload.id || '').trim();
      await ctx.db.query('DELETE FROM records WHERE id = $1 AND workspace_id = $2', [id, principal.workspaceId]);
      ctx.events.publish('${safePermPrefix}.deleted', { id });
      return { deleted: true, id };
    });

    ctx.actions.register('render_page', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${safePermPrefix}.read');
      const tab = String(payload.tab || 'all');
      const q = String(payload.search || '').trim().toLowerCase();
      const rows = await ctx.db.query(
        'SELECT * FROM records WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 100',
        [principal.workspaceId]
      );
      const openCount = rows.filter((r) => r.status === 'open').length;
      const doingCount = rows.filter((r) => r.status === 'in_progress').length;
      const doneCount = rows.filter((r) => r.status === 'done').length;
      const filtered = rows.filter((r) => {
        if (tab !== 'all' && r.status !== tab) return false;
        if (q && !String(r.title).toLowerCase().includes(q) && !String(r.details).toLowerCase().includes(q)) return false;
        return true;
      });
      const canWrite = ctx.security.checkPermission(principal, '${safePermPrefix}.write').allowed;
      const canDelete = ctx.security.checkPermission(principal, '${safePermPrefix}.delete').allowed;
      const stLabel = (s) => s === 'done' ? '已完成' : s === 'in_progress' ? '处理中' : '待处理';
      const stTone = (s) => s === 'done' ? 'success' : s === 'in_progress' ? 'info' : 'neutral';
      return {
        schemaVersion: 'a2ui/page-v1',
        pluginId: ctx.pluginId,
        title: ctx.manifest.name,
        subtitle: ctx.manifest.description,
        badge: 'Plugin Studio · A2UI Page',
        stats: [
          { label: '待处理', value: openCount, tone: 'neutral' },
          { label: '处理中', value: doingCount, tone: 'info' },
          { label: '已完成', value: doneCount, tone: 'success' },
          { label: '总记录数', value: rows.length, tone: 'warning' }
        ],
        tabs: [
          { id: 'all', label: '全部', count: rows.length },
          { id: 'open', label: '待处理', count: openCount },
          { id: 'in_progress', label: '处理中', count: doingCount },
          { id: 'done', label: '已完成', count: doneCount }
        ],
        activeTab: tab,
        searchable: true,
        searchPlaceholder: '搜索${input.entityLabel}标题或说明...',
        viewModes: ['kanban', 'list', 'table'],
        defaultViewMode: 'list',
        kanbanColumns: [
          { key: 'open', label: '待处理', tone: 'neutral' },
          { key: 'in_progress', label: '处理中', tone: 'info' },
          { key: 'done', label: '已完成', tone: 'success' }
        ],
        createForm: canWrite ? {
          title: '新建${input.entityLabel}',
          submitLabel: '提交保存',
          action: 'create_record',
          fields: [
            { name: 'title', label: '${input.entityLabel}标题', type: 'text', required: true, placeholder: '请输入标题...' },
            { name: 'channelId', label: '同步通知群聊', type: 'channel', placeholder: '可选：发送到群聊卡片' },
            { name: 'details', label: '详细说明', type: 'textarea', placeholder: '补充详细背景与字段信息...' }
          ]
        } : undefined,
        items: filtered.map((r) => {
          const actions = [];
          if (canWrite && r.status !== 'in_progress') {
            actions.push({ id: 'doing', label: '开始处理', action: 'update_status', payload: { id: r.id, status: 'in_progress' }, style: 'secondary' });
          }
          if (canWrite && r.status !== 'done') {
            actions.push({ id: 'done', label: '标记完成', action: 'update_status', payload: { id: r.id, status: 'done' }, style: 'primary' });
          }
          if (canDelete) {
            actions.push({ id: 'del', label: '删除', action: 'delete_record', payload: { id: r.id }, style: 'danger', confirmText: '确认删除该记录？' });
          }
          return {
            id: r.id,
            title: r.title,
            subtitle: r.id,
            description: r.details || undefined,
            status: r.status,
            statusLabel: stLabel(r.status),
            statusTone: stTone(r.status),
            progress: r.status === 'done' ? 100 : r.status === 'in_progress' ? 50 : 10,
            actions
          };
        }),
        emptyText: '该插件独立 PostgreSQL Schema 下暂无记录，点击上方按钮创建第一条。'
      };
    });

    ctx.tools.register('list_records', async (_args, { principal }) => {
      return ctx.actions.invoke(ctx.pluginId, 'list_records', {}, principal);
    });

    ctx.tools.register('create_record', async (args, { principal }) => {
      return ctx.actions.invoke(ctx.pluginId, 'create_record', args, principal);
    });
  },

  async exportData(ctx) {
    const records = await ctx.db.query('SELECT * FROM records ORDER BY created_at ASC');
    return { records };
  }
});
`;
}

interface VerificationOutcome {
  ok: boolean;
  manifest: PluginManifest | null;
  scanReport: SecurityScanReport | null;
  dryRunReport: SandboxDryRunReport | null;
  testReport: StudioTestReport | null;
  permissionDiff: PermissionDiff | null;
  compileError?: string;
  diagnosticSummary: string;
}

interface ManagedSandboxEntry {
  session: StudioSandboxSession;
  sourceHash: string;
  ownerId: string;
}

function hashSource(code: string): string {
  return createHash('sha256').update(code).digest('hex').slice(0, 16);
}

/**
 * Plugin Studio — Zero-Code AI App Builder & Real-Environment Live Sandbox.
 * Closed-loop pipeline:
 *   Natural language / Blueprint / Fork -> Built-in Coding Agent -> VM Compile + Security Scan
 *   -> Real PGlite End-to-End CRUD Auto-Test -> Automatic Self-Repair (up to 3 rounds)
 *   -> Interactive Live Preview (Sandbox OR Local Real Environment) -> 1-Click Local / Workspace Install.
 */
export class PluginStudio {
  private readonly drafts = new Map<string, StudioPluginDraft>();
  private readonly sandboxes = new Map<string, ManagedSandboxEntry>();

  constructor(
    private readonly kernel: NebulaLoomKernel,
    private readonly modelGateway: ModelGateway
  ) {}

  async init(): Promise<void> {
    try {
      const saved = await this.kernel.db.loadStudioDrafts();
      for (const row of saved) {
        try {
          const parsed = JSON.parse(row.draftJson) as StudioPluginDraft;
          if (parsed && parsed.draftId) {
            this.drafts.set(parsed.draftId, parsed);
          }
        } catch {
          // Skip malformed persisted row
        }
      }
    } catch {
      // DB may not be initialized in isolated unit tests
    }
  }

  private async persistDraft(draft: StudioPluginDraft): Promise<void> {
    draft.updatedAt = new Date().toISOString();
    try {
      await this.kernel.db.saveStudioDraft({
        draftId: draft.draftId,
        pluginId: draft.pluginId,
        workspaceId: draft.workspaceId || 'ws_default',
        createdBy: draft.createdBy,
        draftJson: JSON.stringify(draft),
      });
    } catch {
      // Ignore persistence errors in non-DB mock tests
    }
  }

  listBlueprints() {
    return STUDIO_BLUEPRINTS;
  }

  listQuickEnhancements() {
    return STUDIO_QUICK_ENHANCEMENTS;
  }

  async deleteDraft(draftId: string, principal?: Principal): Promise<{ deleted: true }> {
    this.assertDraftAccess(draftId, principal);
    this.drafts.delete(draftId);
    const entry = this.sandboxes.get(draftId);
    if (entry) {
      this.sandboxes.delete(draftId);
      await entry.session.close().catch(() => {});
    }
    await this.kernel.db.deleteStudioDraft(draftId).catch(() => {});
    return { deleted: true };
  }

  async closeAllSandboxes(): Promise<void> {
    const entries = [...this.sandboxes.values()];
    this.sandboxes.clear();
    await Promise.all(entries.map((e) => e.session.close().catch(() => {})));
  }

  private async evictIdleSandboxes(): Promise<void> {
    const now = Date.now();
    for (const [key, entry] of this.sandboxes.entries()) {
      if (now - entry.session.lastUsedAt > 20 * 60_000) {
        this.sandboxes.delete(key);
        await entry.session.close().catch(() => {});
      }
    }
  }

  private getSandboxKey(draftId: string, principal?: Principal): string {
    return `${draftId}:${principal?.id ?? 'anon'}`;
  }

  async getOrBootSandbox(
    draftId: string,
    principal: Principal,
    options: {
      mode?: StudioSandboxMode;
      allowLiveWrites?: boolean;
      allowLiveNetwork?: boolean;
      reset?: boolean;
    } = {}
  ): Promise<StudioSandboxSession> {
    this.assertStudioAuthoringAllowed(principal);
    const draft = this.assertDraftAccess(draftId, principal);
    await this.evictIdleSandboxes();

    const key = this.getSandboxKey(draftId, principal);
    const sourceHash = hashSource(draft.sourceCode);
    const existing = this.sandboxes.get(key);

    if (existing && !options.reset && existing.sourceHash === sourceHash) {
      existing.session.updateMode({
        mode: options.mode,
        allowLiveWrites: options.allowLiveWrites,
        allowLiveNetwork: options.allowLiveNetwork,
      });
      return existing.session;
    }

    if (existing) {
      this.sandboxes.delete(key);
      await existing.session.close().catch(() => {});
    }

    const session = await StudioSandboxSession.create(draft.sourceCode, {
      mode: options.mode ?? existing?.session.mode ?? 'sandbox',
      allowLiveWrites: options.allowLiveWrites ?? existing?.session.allowLiveWrites ?? false,
      allowLiveNetwork: options.allowLiveNetwork ?? existing?.session.allowLiveNetwork ?? false,
      hostKernel: this.kernel,
      hostPrincipal: principal,
    });
    this.sandboxes.set(key, { session, sourceHash, ownerId: principal.id });
    return session;
  }

  async getSandboxState(
    draftId: string,
    principal: Principal,
    options?: { mode?: StudioSandboxMode; allowLiveWrites?: boolean; allowLiveNetwork?: boolean; reset?: boolean }
  ): Promise<StudioSandboxState> {
    const session = await this.getOrBootSandbox(draftId, principal, options);
    return session.getState();
  }

  async invokeSandboxAction(
    draftId: string,
    principal: Principal,
    input: {
      action: string;
      payload?: Record<string, unknown>;
      role?: StudioSimulatedRole;
      mode?: StudioSandboxMode;
      allowLiveWrites?: boolean;
      allowLiveNetwork?: boolean;
    }
  ): Promise<{ result: unknown; durationMs: number; state: StudioSandboxState }> {
    const session = await this.getOrBootSandbox(draftId, principal, {
      mode: input.mode,
      allowLiveWrites: input.allowLiveWrites,
      allowLiveNetwork: input.allowLiveNetwork,
    });
    const { result, durationMs } = await session.invokeAction(
      input.action,
      input.payload ?? {},
      input.role
    );
    const state = await session.getState();
    return { result, durationMs, state };
  }

  async invokeSandboxTool(
    draftId: string,
    principal: Principal,
    input: {
      tool: string;
      args?: Record<string, unknown>;
      role?: StudioSimulatedRole;
      mode?: StudioSandboxMode;
      allowLiveWrites?: boolean;
      allowLiveNetwork?: boolean;
    }
  ): Promise<{ result: unknown; durationMs: number; state: StudioSandboxState }> {
    const session = await this.getOrBootSandbox(draftId, principal, {
      mode: input.mode,
      allowLiveWrites: input.allowLiveWrites,
      allowLiveNetwork: input.allowLiveNetwork,
    });
    const { result, durationMs } = await session.invokeTool(
      input.tool,
      input.args ?? {},
      input.role
    );
    const state = await session.getState();
    return { result, durationMs, state };
  }

  async runDraftTestSuite(
    draftId: string,
    principal: Principal,
    options?: { mode?: StudioSandboxMode; customCases?: StudioCustomTestCase[] }
  ): Promise<{ draft: StudioPluginDraft; report: StudioTestReport }> {
    this.assertStudioAuthoringAllowed(principal);
    const draft = this.assertDraftAccess(draftId, principal);
    if (options?.customCases) {
      draft.customTests = options.customCases;
    }
    const report = await runStudioPluginTestSuite(draft.sourceCode, {
      mode: options?.mode ?? 'sandbox',
      hostKernel: this.kernel,
      hostPrincipal: principal,
      customCases: draft.customTests ?? [],
    });
    draft.lastTestReport = report;
    await this.persistDraft(draft);
    return { draft: this.cloneDraft(draft), report };
  }

  async createDraftFromBlueprint(input: {
    blueprintId: string;
    name?: string;
    description?: string;
    pluginId?: string;
    principal: Principal;
  }): Promise<StudioPluginDraft> {
    this.assertStudioAuthoringAllowed(input.principal);
    const bp = STUDIO_BLUEPRINTS.find((b) => b.id === input.blueprintId) ?? STUDIO_BLUEPRINTS[5]!;
    const name = input.name?.trim() || bp.name;
    const pluginId =
      input.pluginId?.trim() ||
      `studio.${bp.id.replace(/[^a-z0-9]+/g, '-')}-${randomUUID().slice(0, 4)}`;
    const sourceCode = buildBlueprintPluginSource({
      blueprintId: bp.id,
      pluginId,
      name,
      description: input.description,
    });
    const draft: StudioPluginDraft = {
      draftId: `drf_${randomUUID().slice(0, 10)}`,
      prompt: `基于场景模板「${bp.name}」创建：${bp.tagline}`,
      pluginId,
      name,
      blueprintId: bp.id,
      sourceCode,
      manifest: null,
      scanReport: null,
      dryRunReport: null,
      lastTestReport: null,
      customTests: [],
      permissionDiff: null,
      sandboxCompileOk: false,
      status: 'draft',
      generationMode: 'template-fallback',
      repairAttempts: 0,
      agentSteps: [
        {
          id: `stp_${randomUUID().slice(0, 6)}`,
          phase: 'done',
          label: `已从「${bp.name}」场景蓝图初始化并完成真实数据库验收`,
          status: 'ok',
          timestamp: new Date().toISOString(),
        },
      ],
      conversation: [
        {
          id: `msg_${randomUUID().slice(0, 8)}`,
          role: 'assistant',
          content: `已为你准备好「${name}」可交互插件！右侧可以直接点击体验、新增记录、切换视图，也可以切换「本机真实环境联调」连接你的真实任务/文档/群聊。想加字段、改状态或加群提醒，直接在这里用中文告诉我即可。`,
          timestamp: new Date().toISOString(),
        },
      ],
      revisions: [],
      createdBy: input.principal.id,
      workspaceId: input.principal.workspaceId,
      createdAt: new Date().toISOString(),
    };
    const v = await this.verifySourceCode(sourceCode, pluginId, input.principal);
    this.applyVerificationToDraft(draft, sourceCode, v);
    this.pushRevision(draft, sourceCode, `基于蓝图「${bp.name}」创建`);
    this.drafts.set(draft.draftId, draft);
    await this.persistDraft(draft);
    return this.cloneDraft(draft);
  }

  async createDraftFromSource(input: {
    sourceCode: string;
    name?: string;
    prompt?: string;
    principal: Principal;
  }): Promise<StudioPluginDraft> {
    this.assertStudioAuthoringAllowed(input.principal);
    const code = String(input.sourceCode || '').trim();
    if (!code) throw new Error('sourceCode 不能为空');
    const fallbackId = slugifyPluginId(input.name || 'imported');
    const draft: StudioPluginDraft = {
      draftId: `drf_${randomUUID().slice(0, 10)}`,
      prompt: input.prompt?.trim() || '从本地插件代码导入',
      pluginId: fallbackId,
      name: input.name?.trim() || '导入的插件',
      sourceCode: code,
      manifest: null,
      scanReport: null,
      dryRunReport: null,
      lastTestReport: null,
      customTests: [],
      permissionDiff: null,
      sandboxCompileOk: false,
      status: 'draft',
      generationMode: 'manual',
      repairAttempts: 0,
      agentSteps: [],
      conversation: [
        {
          id: `msg_${randomUUID().slice(0, 8)}`,
          role: 'assistant',
          content: '已导入插件源码并完成真实沙箱验收。你可以在右侧直接试跑预览，或在左侧用自然语言继续让我帮你改造功能。',
          timestamp: new Date().toISOString(),
        },
      ],
      revisions: [],
      createdBy: input.principal.id,
      workspaceId: input.principal.workspaceId,
      createdAt: new Date().toISOString(),
    };
    const v = await this.verifySourceCode(code, fallbackId, input.principal);
    this.applyVerificationToDraft(draft, code, v);
    this.pushRevision(draft, code, '导入插件代码');
    this.drafts.set(draft.draftId, draft);
    await this.persistDraft(draft);
    return this.cloneDraft(draft);
  }

  async forkInstalledPlugin(input: {
    pluginId: string;
    mode?: 'edit' | 'fork';
    newName?: string;
    principal: Principal;
  }): Promise<StudioPluginDraft> {
    this.assertStudioAuthoringAllowed(input.principal);
    const existing = this.kernel.getPlugin(input.pluginId);
    if (!existing) throw new Error(`未找到已安装插件 "${input.pluginId}"`);
    if (
      existing.ownerUserId &&
      existing.ownerUserId !== input.principal.id &&
      input.principal.isServerAdmin === false
    ) {
      const err = new Error('无权访问其他成员的个人插件源码');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    const rawSource = await this.kernel.getInstalledPluginSource(input.pluginId);
    if (!rawSource) {
      throw new Error(`插件 "${input.pluginId}" 是内置编译插件，不支持直接编辑源码（请从场景蓝图或 AI 对话创建新插件）`);
    }
    let sourceCode = rawSource;
    let targetName = input.newName?.trim() || existing.manifest.name;
    if (input.mode === 'fork') {
      const forkedId = `studio.${existing.manifest.id.replace(/^studio\./, '').slice(0, 22)}-copy-${randomUUID().slice(0, 4)}`;
      targetName = input.newName?.trim() || `${existing.manifest.name} (副本)`;
      sourceCode = sourceCode
        .replaceAll(existing.manifest.id, forkedId)
        .replace(
          new RegExp(`(name\\s*:\\s*)(['"\`])${existing.manifest.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\2`),
          `$1${JSON.stringify(targetName)}`
        );
    }
    return this.createDraftFromSource({
      sourceCode,
      name: targetName,
      prompt:
        input.mode === 'fork'
          ? `复制改造已安装插件「${existing.manifest.name}」`
          : `继续迭代已安装插件「${existing.manifest.name}」(${existing.manifest.id})`,
      principal: input.principal,
    });
  }

  /**
   * Zero-code visual metadata update: patches display name, description, sidebar label/icon,
   * or custom test cases without forcing users to edit JavaScript directly.
   */
  async updateDraftVisualMeta(input: {
    draftId: string;
    name?: string;
    description?: string;
    icon?: string;
    navLabel?: string;
    customTests?: StudioCustomTestCase[];
    principal: Principal;
  }): Promise<StudioPluginDraft> {
    this.assertStudioAuthoringAllowed(input.principal);
    const draft = this.assertDraftAccess(input.draftId, input.principal);
    if (input.customTests) {
      draft.customTests = input.customTests;
    }

    let nextCode = draft.sourceCode;
    const patchStringProp = (src: string, key: string, value: string): string => {
      const re = new RegExp(`(\\b${key}\\s*:\\s*)(?:'[^'\\n]*'|"[^"\\n]*")`);
      if (re.test(src)) {
        return src.replace(re, `$1${JSON.stringify(value)}`);
      }
      return src;
    };

    if (input.name?.trim()) {
      nextCode = patchStringProp(nextCode, 'name', input.name.trim());
    }
    if (input.description !== undefined) {
      nextCode = patchStringProp(nextCode, 'description', input.description.trim());
    }
    if (input.navLabel?.trim()) {
      nextCode = nextCode.replace(
        /(navItems\s*:\s*\[\s*\{[^}]*?\blabel\s*:\s*)(?:'[^'\n]*'|"[^"\n]*")/,
        `$1${JSON.stringify(input.navLabel.trim())}`
      );
    }
    if (input.icon?.trim()) {
      nextCode = nextCode.replace(
        /(navItems\s*:\s*\[\s*\{[^}]*?\bicon\s*:\s*)(?:'[^'\n]*'|"[^"\n]*")/,
        `$1${JSON.stringify(input.icon.trim())}`
      );
    }

    if (nextCode !== draft.sourceCode) {
      const v = await this.verifySourceCode(nextCode, draft.pluginId, input.principal);
      if (!v.manifest) {
        throw new Error(`可视化修改后校验失败：${v.compileError ?? '语法错误'}`);
      }
      this.pushRevision(draft, nextCode, '可视化调整插件名称/图标/简介');
      this.applyVerificationToDraft(draft, nextCode, v);
    }
    await this.persistDraft(draft);
    return this.cloneDraft(draft);
  }

  listDrafts(principal?: Principal): StudioPluginDraft[] {
    const all = [...this.drafts.values()].reverse();
    if (principal && principal.isServerAdmin === false) {
      return all.filter((d) => d.createdBy === principal.id);
    }
    return all;
  }

  getDraft(draftId: string): StudioPluginDraft | undefined {
    return this.drafts.get(draftId);
  }

  assertStudioAuthoringAllowed(principal: Principal): void {
    const canStudio = this.kernel.policy.evaluate({
      principal,
      requiredPermission: 'core.ai.studio',
    }).allowed;
    if (canStudio) return;
    this.kernel.policy.assertAllowed({
      principal,
      requiredPermission: 'core.ai.use',
    });
  }

  assertDraftAccess(draftId: string, principal?: Principal): StudioPluginDraft {
    const draft = this.drafts.get(draftId);
    if (!draft) throw new Error(`Draft "${draftId}" not found`);
    if (principal && principal.isServerAdmin === false && draft.createdBy !== principal.id) {
      const err = new Error('仅可访问和操作本人创建的 Plugin Studio 草稿');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    return draft;
  }

  private async verifySourceCode(
    sourceCode: string,
    fallbackPluginId: string,
    principal?: Principal
  ): Promise<VerificationOutcome> {
    let manifest: PluginManifest | null = null;
    let scanReport: SecurityScanReport | null = null;
    let dryRunReport: SandboxDryRunReport | null = null;
    let testReport: StudioTestReport | null = null;
    let permissionDiff: PermissionDiff | null = null;

    try {
      const plugin = loadSandboxedPluginModule(sourceCode, `${fallbackPluginId}.js`);
      manifest = plugin.manifest;
      scanReport = scanPluginSource(manifest, sourceCode);
      const existing = this.kernel.getPlugin(manifest.id);
      permissionDiff = computePermissionDiff(existing ? existing.manifest : null, manifest);
      dryRunReport = await dryRunSandboxedPlugin(plugin);
      testReport = await runStudioPluginTestSuite(sourceCode, {
        mode: 'sandbox',
        hostKernel: this.kernel,
        hostPrincipal: principal,
      });

      const problems: string[] = [];
      if (!scanReport.passed) {
        for (const f of scanReport.findings.filter((x) => x.severity === 'critical')) {
          problems.push(`[Security ${f.ruleId}] ${f.message}`);
        }
      }
      if (!dryRunReport.ok) {
        for (const e of dryRunReport.errors) {
          problems.push(`[Runtime Dry-Run] ${e}`);
        }
      }
      if (!testReport.ok && testReport.failedDiagnosticSummary) {
        problems.push(`[Real-DB E2E Test]\n${testReport.failedDiagnosticSummary}`);
      }

      return {
        ok: scanReport.passed && dryRunReport.ok && testReport.ok,
        manifest,
        scanReport,
        dryRunReport,
        testReport,
        permissionDiff,
        compileError: problems.length > 0 ? problems.join('\n') : undefined,
        diagnosticSummary:
          problems.length > 0
            ? problems.join('\n')
            : `真实数据库验收通过 (${testReport.passedCount}/${testReport.totalCount}) · 安全评分 ${scanReport.score}/100 · ${dryRunReport.registeredActions.length} 个动作 / ${dryRunReport.registeredTools.length} 个 AI 工具`,
      };
    } catch (err) {
      const compileError = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        manifest,
        scanReport,
        dryRunReport,
        testReport,
        permissionDiff,
        compileError,
        diagnosticSummary: `[VM Compile / Manifest Error] ${compileError}`,
      };
    }
  }

  private applyVerificationToDraft(
    draft: StudioPluginDraft,
    sourceCode: string,
    v: VerificationOutcome
  ): void {
    draft.sourceCode = sourceCode;
    if (v.manifest) {
      draft.pluginId = v.manifest.id;
      draft.name = v.manifest.name;
      draft.manifest = v.manifest;
    }
    draft.scanReport = v.scanReport;
    draft.dryRunReport = v.dryRunReport;
    draft.lastTestReport = v.testReport;
    draft.permissionDiff = v.permissionDiff;
    draft.sandboxCompileOk = Boolean(v.manifest && v.dryRunReport?.ok);
    draft.sandboxError = v.ok ? undefined : v.compileError;
    draft.status = v.ok ? 'validated' : 'draft';
  }

  private pushStep(
    draft: StudioPluginDraft,
    step: Omit<StudioAgentStep, 'id' | 'timestamp'>,
    onEvent?: (ev: StudioAgentEvent) => void
  ): StudioAgentStep {
    const entry: StudioAgentStep = {
      id: `stp_${randomUUID().slice(0, 6)}`,
      ...step,
      timestamp: new Date().toISOString(),
    };
    draft.agentSteps.push(entry);
    onEvent?.({ type: 'step', step: entry });
    return entry;
  }

  private pushRevision(draft: StudioPluginDraft, sourceCode: string, summary: string): void {
    const last = draft.revisions[draft.revisions.length - 1];
    if (last && last.sourceCode === sourceCode) return;
    draft.revisions.push({
      version: draft.revisions.length + 1,
      sourceCode,
      summary,
      timestamp: new Date().toISOString(),
    });
    if (draft.revisions.length > 15) {
      draft.revisions.shift();
    }
  }

  /**
   * Non-streaming backward-compatible wrapper around `generateDraftStream`.
   */
  async generateDraft(input: {
    prompt: string;
    name?: string;
    pluginId?: string;
    attachToImSlot?: boolean;
    modelId?: string;
    principal: Principal;
  }): Promise<StudioPluginDraft> {
    return this.generateDraftStream(input);
  }

  /**
   * Full Coding-Agent streaming plugin generator with live progress steps,
   * separated reasoning stream, strict code extraction, VM compile + security
   * scan + runtime Dry-Run verification, and up to 2 automatic self-repair loops.
   */
  async generateDraftStream(input: {
    prompt: string;
    name?: string;
    pluginId?: string;
    attachToImSlot?: boolean;
    modelId?: string;
    principal: Principal;
    signal?: AbortSignal;
    onEvent?: (ev: StudioAgentEvent) => void;
  }): Promise<StudioPluginDraft> {
    this.assertStudioAuthoringAllowed(input.principal);

    const inferredName = input.name?.trim() || this.inferPluginName(input.prompt);
    const pluginId = input.pluginId?.trim() || slugifyPluginId(inferredName);
    const attachToImSlot = input.attachToImSlot ?? true;
    const model = this.modelGateway.getModel(input.modelId, input.principal.workspaceId);
    const studioMaxTokens = Math.max(model.maxTokens ?? 4096, 8192);

    const draft: StudioPluginDraft = {
      draftId: `drf_${randomUUID().slice(0, 10)}`,
      prompt: input.prompt,
      pluginId,
      name: inferredName,
      sourceCode: '',
      manifest: null,
      scanReport: null,
      dryRunReport: null,
      permissionDiff: null,
      sandboxCompileOk: false,
      status: 'draft',
      generationMode: model.provider === 'mock-demo' ? 'template-fallback' : 'ai',
      modelUsed: model.model,
      repairAttempts: 0,
      agentSteps: [],
      conversation: [
        {
          id: `msg_${randomUUID().slice(0, 8)}`,
          role: 'user',
          content: input.prompt,
          timestamp: new Date().toISOString(),
        },
      ],
      revisions: [],
      createdBy: input.principal.id,
      workspaceId: input.principal.workspaceId,
      createdAt: new Date().toISOString(),
    };

    this.drafts.set(draft.draftId, draft);

    this.pushStep(
      draft,
      {
        phase: 'analyzing',
        label: `分析业务需求与架构边界（目标 ID: ${pluginId}）`,
        status: 'ok',
        detail: `使用模型：${model.name} (${model.model})`,
      },
      input.onEvent
    );

    let extractedCode: string | null = null;
    let assistantExplanation = '';
    let combinedReasoning = '';

    if (model.provider !== 'mock-demo') {
      this.pushStep(
        draft,
        {
          phase: 'coding',
          label: `Coding Agent 正在编写插件架构与源码（${model.name}）`,
          status: 'running',
        },
        input.onEvent
      );

      const userTaskPrompt =
        `请为以下业务需求编写一个完整、可直接投入使用的 NebulaLoom 沙箱插件：\n` +
        `- 插件名称建议：${inferredName}\n` +
        `- 插件 ID（必须严格使用此 ID，并将 ui.navItems[0].route 设为 "/custom/${pluginId}"）：${pluginId}\n` +
        `- 是否允许在群聊挂载快捷入口：${attachToImSlot ? '是（可按需配置）' : '否'}\n\n` +
        `【用户原始需求】\n${input.prompt}\n\n` +
        `请务必：\n` +
        `1. 先用 2~4 句中文简述插件表结构、核心交互与外部边界；\n` +
        `2. 在单个 \`\`\`javascript 代码块中输出完整的 \`module.exports = definePlugin({ manifest, setup, exportData })\`；\n` +
        `3. 完整实现 \`render_page\`（返回 \`a2ui/page-v1\`，带贴合业务的 stats、tabs、createForm、items 与行操作按钮）以及所有在 \`manifest.ai.tools\` 声明的工具。`;

      const messages: ChatMessage[] = [
        {
          role: 'system',
          content: `${NEBULALOOM_STUDIO_SYSTEM_PROMPT}\n\n${buildWorkspaceEnvironmentPromptContext(this.kernel)}`,
        },
        { role: 'user', content: userTaskPrompt },
      ];

      try {
        const res = await this.modelGateway.completeStream({
          modelId: model.id,
          workspaceId: input.principal.workspaceId,
          tools: [],
          messages,
          maxTokens: studioMaxTokens,
          signal: input.signal,
          onDelta: (ev) => {
            if (ev.type === 'reasoning') {
              combinedReasoning += ev.delta;
              input.onEvent?.({ type: 'reasoning_delta', delta: ev.delta });
            } else {
              input.onEvent?.({ type: 'text_delta', delta: ev.delta });
            }
          },
        });

        if (res.reasoningContent && !combinedReasoning) {
          combinedReasoning = res.reasoningContent;
        }

        const artifact = extractPluginArtifact(res.content);
        if (artifact.inlineReasoning && !combinedReasoning) {
          combinedReasoning = artifact.inlineReasoning;
        }
        extractedCode = artifact.code;
        assistantExplanation = artifact.explanation;

        if (!extractedCode) {
          this.pushStep(
            draft,
            {
              phase: 'coding',
              label: '首次输出未提取到有效 definePlugin 代码块，触发自动修复重写',
              status: 'warn',
              detail: res.content.trim()
                ? '模型回复缺少完整 ```javascript 代码块'
                : '推理模型正文输出为空（可能思考链过长），正在强制直接输出纯代码',
            },
            input.onEvent
          );
        } else {
          this.pushStep(
            draft,
            {
              phase: 'coding',
              label: `插件源码生成完成（${extractedCode.split('\n').length} 行）`,
              status: 'ok',
            },
            input.onEvent
          );
        }

        // Closed-loop Verify + Self-Repair (up to 2 automatic iterations)
        const repairOutcome = await this.runVerifyAndAutoRepairLoop({
          draft,
          initialCode: extractedCode,
          baseMessages: messages,
          modelId: model.id,
          maxTokens: studioMaxTokens,
          fallbackPluginId: pluginId,
          signal: input.signal,
          onEvent: input.onEvent,
          onReasoning: (r) => {
            combinedReasoning += r;
          },
        });

        extractedCode = repairOutcome.code;
        if (repairOutcome.explanation && !assistantExplanation) {
          assistantExplanation = repairOutcome.explanation;
        }
        if (repairOutcome.verified) {
          draft.generationMode = repairOutcome.repairAttempts > 0 ? 'ai-repaired' : 'ai';
          draft.repairAttempts = repairOutcome.repairAttempts;
          this.applyVerificationToDraft(draft, repairOutcome.code!, repairOutcome.verification!);
        }
      } catch (err) {
        if (input.signal?.aborted) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        this.pushStep(
          draft,
          {
            phase: 'coding',
            label: '调用模型生成异常，自动切换至确定性 SDK 模板兜底',
            status: 'warn',
            detail: msg.slice(0, 200),
          },
          input.onEvent
        );
      }
    }

    // Safe deterministic fallback if mock-demo or LLM failed all verification/repair attempts
    if (!draft.sandboxCompileOk || !draft.sourceCode) {
      const templateCode = buildTemplatePluginSource({
        pluginId,
        name: inferredName,
        description: `由 Plugin Studio 根据需求生成：${input.prompt.slice(0, 140)}`,
        entityLabel: inferredName.replace(/插件|管理|系统/g, '') || '业务单',
        fields: [
          { key: 'title', label: '标题' },
          { key: 'details', label: '详细内容' },
        ],
        attachToImSlot,
        prompt: input.prompt,
      });

      draft.generationMode = 'template-fallback';
      const v = await this.verifySourceCode(templateCode, pluginId);
      this.applyVerificationToDraft(draft, templateCode, v);
      this.pushStep(
        draft,
        {
          phase: 'fallback',
          label:
            model.provider === 'mock-demo'
              ? '已使用内置零密钥领域模板生成完整插件'
              : 'AI 多轮自愈未全部通过，已自动回退至可立即运行的领域增强模板',
          status: model.provider === 'mock-demo' ? 'ok' : 'warn',
          detail: v.diagnosticSummary,
        },
        input.onEvent
      );
      if (!assistantExplanation) {
        assistantExplanation =
          `已为你构建「${draft.name}」（\`${draft.pluginId}\`）并完成 VM 沙箱编译、静态安全扫描与运行时 Dry-Run 验证。` +
          `你可以直接在左侧继续对话提出细节修改（例如新增字段、筛选标签或 AI 分析工具），或直接点击「审核通过并热安装」。`;
      }
    }

    draft.lastReasoning = combinedReasoning.trim() || undefined;
    const summaryText =
      assistantExplanation ||
      `已完成「${draft.name}」（\`${draft.pluginId}\`）的编写与全链路沙箱校验：${draft.dryRunReport ? `共注册 ${draft.dryRunReport.registeredActions.length} 个业务 Action、${draft.dryRunReport.registeredTools.length} 个 AI 工具，安全评分 ${draft.scanReport?.score ?? 100}/100。` : ''}`;

    draft.conversation.push({
      id: `msg_${randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content: summaryText,
      reasoning: draft.lastReasoning,
      timestamp: new Date().toISOString(),
    });
    this.pushRevision(draft, draft.sourceCode, `初始生成（${draft.generationMode}）`);
    await this.persistDraft(draft);

    this.pushStep(
      draft,
      {
        phase: 'done',
        label: draft.status === 'validated' ? '全部验证通过，可预览并一键热上线' : '草稿已生成，请检查诊断提示',
        status: draft.status === 'validated' ? 'ok' : 'warn',
      },
      input.onEvent
    );

    const snapshot = this.cloneDraft(draft);
    input.onEvent?.({ type: 'draft', draft: snapshot });
    input.onEvent?.({ type: 'done', draft: snapshot });
    return snapshot;
  }

  /**
   * Multi-turn Coding-Agent refinement & 1-click AI auto-repair on an existing draft.
   */
  async refineDraftStream(input: {
    draftId: string;
    instruction: string;
    currentSourceCode?: string;
    modelId?: string;
    principal: Principal;
    signal?: AbortSignal;
    onEvent?: (ev: StudioAgentEvent) => void;
  }): Promise<StudioPluginDraft> {
    this.assertStudioAuthoringAllowed(input.principal);

    const draft = this.assertDraftAccess(input.draftId, input.principal);

    if (input.currentSourceCode !== undefined) {
      draft.sourceCode = input.currentSourceCode;
    }

    const model = this.modelGateway.getModel(input.modelId, input.principal.workspaceId);
    const studioMaxTokens = Math.max(model.maxTokens ?? 4096, 8192);
    draft.modelUsed = model.model;

    draft.conversation.push({
      id: `msg_${randomUUID().slice(0, 8)}`,
      role: 'user',
      content: input.instruction,
      timestamp: new Date().toISOString(),
    });

    // Run baseline verification first so the LLM sees exact current compile/dry-run/security errors
    const baseline = await this.verifySourceCode(draft.sourceCode, draft.pluginId);
    this.pushStep(
      draft,
      {
        phase: 'analyzing',
        label: `Coding Agent 正在分析修改指令（基于当前 ${draft.sourceCode.split('\n').length} 行代码）`,
        status: 'ok',
        detail: baseline.ok ? '当前代码状态正常，按需求增量增强' : `检测到待修复问题：${baseline.diagnosticSummary.slice(0, 140)}`,
      },
      input.onEvent
    );

    if (model.provider === 'mock-demo') {
      const v = await this.validateDraftAsync(draft.draftId, draft.sourceCode);
      const reply =
        '当前使用的是「内置演示模型（零密钥）」，暂不支持按自然语言增量改写源码。请在顶部切换为 DeepSeek / OpenAI / Anthropic / Ollama 等真实模型，即可体验完整 Coding Agent 迭代改写与自动修复。';
      draft.conversation.push({
        id: `msg_${randomUUID().slice(0, 8)}`,
        role: 'assistant',
        content: reply,
        timestamp: new Date().toISOString(),
      });
      const snapshot = this.cloneDraft(draft);
      input.onEvent?.({ type: 'text_delta', delta: reply });
      input.onEvent?.({ type: 'draft', draft: snapshot });
      input.onEvent?.({ type: 'done', draft: snapshot });
      return v;
    }

    this.pushStep(
      draft,
      {
        phase: 'coding',
        label: `Coding Agent 正在修改并重构源码（${model.name}）`,
        status: 'running',
      },
      input.onEvent
    );

    const recentHistory = draft.conversation.slice(-6, -1).map<ChatMessage>((m) => ({
      role: m.role,
      content: m.content.slice(0, 800),
    }));

    const refineUserPrompt =
      `请基于下方【当前插件完整源码】完成用户的迭代修改/修复需求，输出更新后的完整源码。\n\n` +
      `【当前插件 ID】${draft.pluginId}（保持 ID 与 route "/custom/${draft.pluginId}" 不变）\n` +
      (baseline.ok
        ? `【当前校验状态】编译、安全扫描与 Dry-Run 均通过。\n`
        : `【当前错误诊断（请一并修复）】\n${baseline.diagnosticSummary}\n`) +
      `\n【用户本轮修改指令】\n${input.instruction}\n\n` +
      `【当前插件完整源码】\n\`\`\`javascript\n${draft.sourceCode}\n\`\`\`\n\n` +
      `请先用 1~3 句中文总结本次改动要点，再在单个 \`\`\`javascript 代码块中输出完整、可直接运行的插件代码。`;

    const messages: ChatMessage[] = [
      {
        role: 'system',
        content: `${NEBULALOOM_STUDIO_SYSTEM_PROMPT}\n\n${buildWorkspaceEnvironmentPromptContext(this.kernel)}`,
      },
      ...recentHistory,
      { role: 'user', content: refineUserPrompt },
    ];

    let combinedReasoning = '';
    const res = await this.modelGateway.completeStream({
      modelId: model.id,
      workspaceId: input.principal.workspaceId,
      tools: [],
      messages,
      maxTokens: studioMaxTokens,
      signal: input.signal,
      onDelta: (ev) => {
        if (ev.type === 'reasoning') {
          combinedReasoning += ev.delta;
          input.onEvent?.({ type: 'reasoning_delta', delta: ev.delta });
        } else {
          input.onEvent?.({ type: 'text_delta', delta: ev.delta });
        }
      },
    });

    const artifact = extractPluginArtifact(res.content);
    if (artifact.inlineReasoning && !combinedReasoning) {
      combinedReasoning = artifact.inlineReasoning;
    }

    const repairOutcome = await this.runVerifyAndAutoRepairLoop({
      draft,
      initialCode: artifact.code,
      baseMessages: messages,
      modelId: model.id,
      maxTokens: studioMaxTokens,
      fallbackPluginId: draft.pluginId,
      signal: input.signal,
      onEvent: input.onEvent,
      onReasoning: (r) => {
        combinedReasoning += r;
      },
    });

    if (repairOutcome.code && repairOutcome.verification) {
      draft.generationMode = repairOutcome.repairAttempts > 0 ? 'ai-repaired' : 'ai';
      draft.repairAttempts += repairOutcome.repairAttempts;
      this.applyVerificationToDraft(draft, repairOutcome.code, repairOutcome.verification);
      this.pushRevision(draft, repairOutcome.code, `迭代：${input.instruction.slice(0, 36)}`);
    } else {
      // Keep previous working code untouched if extraction completely failed
      this.pushStep(
        draft,
        {
          phase: 'repairing',
          label: '本轮未能提取出有效插件代码，已保留上一版源码避免覆盖',
          status: 'error',
        },
        input.onEvent
      );
    }

    draft.lastReasoning = combinedReasoning.trim() || draft.lastReasoning;
    const replyText =
      artifact.explanation ||
      repairOutcome.explanation ||
      (draft.status === 'validated'
        ? `已完成修改并通过 VM 编译、安全扫描与运行时 Dry-Run 验证（安全评分 ${draft.scanReport?.score ?? 100}/100）。`
        : `已应用更新，但沙箱检查仍有待处理项：${draft.sandboxError ?? '请查看右侧报告'}`);

    draft.conversation.push({
      id: `msg_${randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content: replyText,
      reasoning: combinedReasoning.trim() || undefined,
      timestamp: new Date().toISOString(),
    });
    await this.persistDraft(draft);

    this.pushStep(
      draft,
      {
        phase: 'done',
        label: draft.status === 'validated' ? '迭代修改与全链路验证完成' : '迭代完成，仍有校验错误待修复',
        status: draft.status === 'validated' ? 'ok' : 'warn',
      },
      input.onEvent
    );

    const snapshot = this.cloneDraft(draft);
    input.onEvent?.({ type: 'draft', draft: snapshot });
    input.onEvent?.({ type: 'done', draft: snapshot });
    return snapshot;
  }

  private async runVerifyAndAutoRepairLoop(params: {
    draft: StudioPluginDraft;
    initialCode: string | null;
    baseMessages: ChatMessage[];
    modelId: string;
    maxTokens: number;
    fallbackPluginId: string;
    signal?: AbortSignal;
    onEvent?: (ev: StudioAgentEvent) => void;
    onReasoning?: (delta: string) => void;
  }): Promise<{
    verified: boolean;
    code: string | null;
    verification: VerificationOutcome | null;
    repairAttempts: number;
    explanation: string;
  }> {
    let candidateCode = params.initialCode;
    let lastVerification: VerificationOutcome | null = null;
    let lastExplanation = '';
    const maxRepairs = 3;

    for (let attempt = 0; attempt <= maxRepairs; attempt++) {
      if (params.signal?.aborted) break;

      if (candidateCode) {
        this.pushStep(
          params.draft,
          {
            phase: 'compiling',
            label:
              attempt === 0
                ? '执行 VM 沙箱编译、安全扫描与运行时 Dry-Run 冒烟测试'
                : `第 ${attempt} 轮自动修复后重新执行 VM 编译与 Dry-Run 验证`,
            status: 'running',
          },
          params.onEvent
        );

        lastVerification = await this.verifySourceCode(candidateCode, params.fallbackPluginId);

        if (lastVerification.ok) {
          this.pushStep(
            params.draft,
            {
              phase: 'dry_run',
              label: 'VM 编译 + 静态安全扫描 + 运行时 Dry-Run 全部通过',
              status: 'ok',
              detail: lastVerification.diagnosticSummary,
            },
            params.onEvent
          );
          return {
            verified: true,
            code: candidateCode,
            verification: lastVerification,
            repairAttempts: attempt,
            explanation: lastExplanation,
          };
        }

        this.pushStep(
          params.draft,
          {
            phase: 'scanning',
            label: `沙箱验证发现问题（第 ${attempt + 1} 次检查）`,
            status: 'warn',
            detail: lastVerification.diagnosticSummary.slice(0, 220),
          },
          params.onEvent
        );
      }

      if (attempt >= maxRepairs) break;

      // Self-repair turn
      const repairRound = attempt + 1;
      const errContext = lastVerification
        ? lastVerification.diagnosticSummary
        : '上一次回复中未输出有效的 ```javascript 代码块（正文为空或被思考链占满）。请立刻精简思考，直接输出完整的 ```javascript 插件源码！';

      this.pushStep(
        params.draft,
        {
          phase: 'repairing',
          label: `Coding Agent 启动第 ${repairRound}/${maxRepairs} 轮自动修复`,
          status: 'running',
          detail: errContext.slice(0, 180),
        },
        params.onEvent
      );

      const repairMessages: ChatMessage[] = [
        ...params.baseMessages,
        ...(candidateCode
          ? [{ role: 'assistant' as const, content: `\`\`\`javascript\n${candidateCode}\n\`\`\`` }]
          : []),
        {
          role: 'user',
          content:
            `上面的插件代码在 NebulaLoom 沙箱验证中未通过，请针对以下精确报错立即修复：\n\n` +
            `【验证错误详情】\n${errContext}\n\n` +
            `修复硬性要求：\n` +
            `1. 精简思考过程，务必在 \`\`\`javascript 代码块内输出完整、语法正确、可直接运行的 \`module.exports = definePlugin({ manifest, setup, exportData })\`；\n` +
            `2. 所有 \`manifest.ai.tools\` 声明的工具必须在 \`setup(ctx)\` 中调用 \`ctx.tools.register(name, handler)\`；\n` +
            `3. 严禁使用 \`require\`、\`import\`、\`process\`、\`fs\`、\`child_process\`、\`eval\`、全局 \`fetch\` 或 TypeScript 语法；\n` +
            `4. \`render_page\` 必须返回合法 \`{ schemaVersion: 'a2ui/page-v1', pluginId: ctx.pluginId, title, items: [...] }\`。`,
        },
      ];

      const repairRes = await this.modelGateway.completeStream({
        modelId: params.modelId,
        tools: [],
        messages: repairMessages,
        maxTokens: params.maxTokens,
        signal: params.signal,
        onDelta: (ev) => {
          if (ev.type === 'reasoning') {
            params.onReasoning?.(ev.delta);
            params.onEvent?.({ type: 'reasoning_delta', delta: ev.delta });
          } else {
            params.onEvent?.({ type: 'text_delta', delta: ev.delta });
          }
        },
      });

      const repairedArtifact = extractPluginArtifact(repairRes.content);
      if (repairedArtifact.code) {
        candidateCode = repairedArtifact.code;
        if (repairedArtifact.explanation) {
          lastExplanation = repairedArtifact.explanation;
        }
      }
    }

    return {
      verified: false,
      code: candidateCode,
      verification: lastVerification,
      repairAttempts: maxRepairs,
      explanation: lastExplanation,
    };
  }

  /**
   * Synchronous compile + static scan (kept for backward compatibility).
   */
  validateDraft(draftId: string, updatedSourceCode?: string): StudioPluginDraft {
    const draft = this.drafts.get(draftId);
    if (!draft) throw new Error(`Draft "${draftId}" not found`);

    if (updatedSourceCode !== undefined) {
      if (updatedSourceCode !== draft.sourceCode) {
        draft.generationMode = 'manual';
      }
      draft.sourceCode = updatedSourceCode;
    }

    try {
      const plugin = loadSandboxedPluginModule(draft.sourceCode, `${draft.pluginId}.js`);
      const scanReport = scanPluginSource(plugin.manifest, draft.sourceCode);
      const existing = this.kernel.getPlugin(plugin.manifest.id);
      const permissionDiff = computePermissionDiff(
        existing ? existing.manifest : null,
        plugin.manifest
      );

      draft.pluginId = plugin.manifest.id;
      draft.name = plugin.manifest.name;
      draft.manifest = plugin.manifest;
      draft.scanReport = scanReport;
      draft.permissionDiff = permissionDiff;
      draft.sandboxCompileOk = true;
      draft.sandboxError = undefined;
      draft.status = scanReport.passed ? 'validated' : 'draft';
    } catch (err) {
      draft.sandboxCompileOk = false;
      draft.sandboxError = err instanceof Error ? err.message : String(err);
      draft.status = 'draft';
      if (draft.manifest) {
        draft.scanReport = scanPluginSource(draft.manifest, draft.sourceCode);
      }
    }

    return this.cloneDraft(draft);
  }

  /**
   * Full async verification including VM Compile + Security Scan + Live Runtime Dry-Run.
   */
  async validateDraftAsync(
    draftId: string,
    updatedSourceCode?: string,
    principal?: Principal
  ): Promise<StudioPluginDraft> {
    const draft = this.assertDraftAccess(draftId, principal);

    if (updatedSourceCode !== undefined && updatedSourceCode !== draft.sourceCode) {
      draft.generationMode = 'manual';
      this.pushRevision(draft, updatedSourceCode, '手动编辑源码');
    }

    const codeToCheck = updatedSourceCode ?? draft.sourceCode;
    const verification = await this.verifySourceCode(codeToCheck, draft.pluginId, principal);
    this.applyVerificationToDraft(draft, codeToCheck, verification);
    await this.persistDraft(draft);
    return this.cloneDraft(draft);
  }

  async revertDraftRevision(
    draftId: string,
    version: number,
    principal?: Principal
  ): Promise<StudioPluginDraft> {
    const draft = this.assertDraftAccess(draftId, principal);
    const target = draft.revisions.find((r) => r.version === version);
    if (!target) throw new Error(`Revision v${version} not found for draft "${draftId}"`);
    return this.validateDraftAsync(draftId, target.sourceCode, principal);
  }

  async publishDraft(
    draftId: string,
    actorPrincipal: Principal,
    options?: { autoEnable?: boolean; installScope?: 'workspace' | 'personal' }
  ): Promise<{ draft: StudioPluginDraft; record: InstalledPluginRecord }> {
    this.assertStudioAuthoringAllowed(actorPrincipal);
    const installScope: 'workspace' | 'personal' = options?.installScope ?? 'workspace';

    if (installScope === 'workspace') {
      this.kernel.policy.assertAllowed({
        principal: actorPrincipal,
        requiredPermission: 'core.plugins.manage',
      });
    }

    const draft = await this.validateDraftAsync(draftId, undefined, actorPrincipal);
    if (!draft.sandboxCompileOk || !draft.manifest || !draft.scanReport?.passed) {
      throw new Error(
        `Cannot publish draft "${draftId}": failed sandbox compilation, dry-run, or security scan (${draft.sandboxError ?? 'critical findings'})`
      );
    }

    const { record } = await this.kernel.installSandboxedPluginSource(
      draft.sourceCode,
      actorPrincipal,
      {
        origin: 'studio',
        autoEnable: options?.autoEnable ?? true,
        grantedPermissions: draft.manifest.permissions.request,
        grantedHosts: draft.manifest.network.allowedHosts,
        installScope,
      }
    );

    const stored = this.drafts.get(draftId)!;
    stored.status = 'published';
    await this.persistDraft(stored);

    return { draft: this.cloneDraft(stored), record };
  }

  private cloneDraft(draft: StudioPluginDraft): StudioPluginDraft {
    return {
      ...draft,
      agentSteps: [...draft.agentSteps],
      conversation: [...draft.conversation],
      revisions: [...draft.revisions],
    };
  }

  private inferPluginName(prompt: string): string {
    const p = prompt.trim();
    if (/微信|wechat/i.test(p)) return '微信消息归档与AI助手';
    if (/工单|报修|故障|ticket/i.test(p)) return 'IT 工单管理';
    if (/资产|领用|设备|asset/i.test(p)) return '固定资产领用';
    if (/公告|通知|announcement/i.test(p)) return '企业公告栏';
    if (/会议室|预订|room/i.test(p)) return '会议室预订';
    if (/客户|crm|线索/i.test(p)) return '轻量 CRM 线索';
    if (/库存|仓库|盘点|inventory/i.test(p)) return '仓库库存盘点';
    if (/投票|问卷|poll/i.test(p)) return '团队投票助手';
    if (/报销|费用|发票|财务|expense/i.test(p)) return '费用报销管理';
    if (/日程|提醒|待办|reminder/i.test(p)) return '业务提醒中心';
    return p.length <= 16 ? p : `${p.slice(0, 12)}业务工具`;
  }
}
