import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  buildResourceUri,
  domainEventMatches,
  type AiGatewayCapabilityV1,
  type AutomationCapabilityV1,
  type CardTone,
  type DocsCapabilityV1,
  type InteractiveCard,
  type MessagingCapabilityV1,
  type Principal,
  type TasksCapabilityV1,
} from '@nebulaloom/protocol';
import { definePlugin } from '@nebulaloom/sdk';
import { EgressGuard, generateSecureToken, sha256Hex } from '@nebulaloom/security';
import {
  evaluateCondition,
  resolveTemplates,
  runSandboxedTransform,
  type TemplateScope,
} from './sandbox-script.js';
import {
  AUTOMATION_TEMPLATES,
  RECOMMENDED_TASKS,
  buildHeuristicFlowFromPrompt,
  describeCronHuman,
  parseScheduleFromPrompt,
} from './templates.js';
import type {
  AutomationComposerOptions,
  AutomationFlow,
  AutomationRunRecord,
  AutomationRunStatus,
  AutomationStep,
  AutomationStepLog,
  AutomationTriggerConfig,
  AutomationTriggerType,
} from './types.js';

export type {
  AutomationComposerOptions,
  AutomationFlow,
  AutomationRecommendedTask,
  AutomationRunRecord,
  AutomationStep,
  AutomationStepLog,
  AutomationTemplate,
  AutomationTriggerConfig,
  AutomationTriggerType,
  ParsedScheduleInfo,
} from './types.js';
export { describeCronHuman, parseScheduleFromPrompt, RECOMMENDED_TASKS } from './templates.js';

const egressGuard = new EgressGuard();
const MAX_STEPS_PER_FLOW = 20;
const MAX_CHAIN_DEPTH = 3;

interface FlowRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  enabled: boolean;
  trigger_type: AutomationTriggerType;
  trigger_config_json: string;
  steps_json: string;
  webhook_token_hash: string | null;
  webhook_token_preview: string | null;
  require_hmac: boolean;
  created_by_id: string;
  created_by_name: string;
  created_by_roles_json: string;
  created_by_perms_json: string;
  run_count: number;
  last_run_at: Date | string | null;
  last_status: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface RunRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  flow_id: string;
  flow_name: string;
  trigger_source: AutomationRunRecord['triggerSource'];
  status: AutomationRunStatus;
  trigger_payload_json: string;
  step_logs_json: string;
  final_output_json: string | null;
  error_message: string | null;
  duration_ms: number;
  actor_id: string;
  actor_name: string;
  pending_step_index: number | null;
  pending_card_id: string | null;
  started_at: Date | string;
  finished_at: Date | string | null;
}

interface KvRow extends Record<string, unknown> {
  key: string;
  value_json: string;
}

function toIso(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  return typeof v === 'string' ? v : v.toISOString();
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToFlow(r: FlowRow): AutomationFlow {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    name: r.name,
    description: r.description,
    enabled: Boolean(r.enabled),
    triggerType: r.trigger_type,
    triggerConfig: safeJsonParse<AutomationTriggerConfig>(r.trigger_config_json, {}),
    steps: safeJsonParse<AutomationStep[]>(r.steps_json, []),
    webhookTokenPreview: r.webhook_token_preview,
    requireHmac: Boolean(r.require_hmac),
    createdById: r.created_by_id,
    createdByName: r.created_by_name,
    runCount: Number(r.run_count ?? 0),
    lastRunAt: toIso(r.last_run_at),
    lastStatus: r.last_status,
    createdAt: toIso(r.created_at) ?? new Date().toISOString(),
    updatedAt: toIso(r.updated_at) ?? new Date().toISOString(),
  };
}

function rowToRun(r: RunRow): AutomationRunRecord {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    flowId: r.flow_id,
    flowName: r.flow_name,
    triggerSource: r.trigger_source,
    status: r.status,
    triggerPayload: safeJsonParse<Record<string, unknown>>(r.trigger_payload_json, {}),
    stepLogs: safeJsonParse<AutomationStepLog[]>(r.step_logs_json, []),
    finalOutput: r.final_output_json ? safeJsonParse(r.final_output_json, undefined) : undefined,
    errorMessage: r.error_message,
    durationMs: Number(r.duration_ms ?? 0),
    actorId: r.actor_id,
    actorName: r.actor_name,
    pendingStepIndex:
      r.pending_step_index !== null && r.pending_step_index !== undefined
        ? Number(r.pending_step_index)
        : null,
    pendingCardId: r.pending_card_id,
    startedAt: toIso(r.started_at) ?? new Date().toISOString(),
    finishedAt: toIso(r.finished_at),
  };
}

function extractReadableText(val: unknown, depth = 0): string {
  if (val === null || val === undefined || depth > 4) return '';
  if (typeof val === 'string') {
    const s = val.trim();
    return s === '[object Object]' ? '' : s;
  }
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (Array.isArray(val)) {
    return val
      .map((item) => extractReadableText(item, depth + 1))
      .filter(Boolean)
      .join('\n');
  }
  if (typeof val === 'object') {
    const rec = val as Record<string, unknown>;
    for (const key of [
      'text',
      'content',
      'message',
      'summary',
      'contentMarkdown',
      'markdown',
      'body',
      'result',
      'answer',
      'output',
    ]) {
      if (rec[key] !== undefined && rec[key] !== null) {
        const extracted = extractReadableText(rec[key], depth + 1);
        if (extracted) return extracted;
      }
    }
    try {
      const s = JSON.stringify(val, null, 2);
      return s === '{}' || s === '[]' ? '' : s;
    } catch {
      return '';
    }
  }
  return '';
}

function normalizeSteps(raw: unknown): AutomationStep[] {
  if (!Array.isArray(raw)) return [];
  const allowedKinds = new Set([
    'condition',
    'script',
    'ai_process',
    'plugin_action',
    'http_request',
    'approval_gate',
    'emit_event',
  ]);
  return raw.slice(0, MAX_STEPS_PER_FLOW).map((item, idx) => {
    const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const kind = String(obj.kind ?? 'script');
    if (!allowedKinds.has(kind)) {
      throw new Error(`不支持的节点类型 "${kind}"`);
    }
    const rawId = String(obj.id ?? `step_${idx + 1}`)
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '_');
    const config: Record<string, unknown> =
      obj.config && typeof obj.config === 'object' && !Array.isArray(obj.config)
        ? { ...(obj.config as Record<string, unknown>) }
        : {};

    // Normalize common LLM config field aliases on built-in plugin_action presets
    if (kind === 'plugin_action') {
      const preset = String(config.preset ?? '').trim();
      if (preset === 'im.send_message') {
        if (!config.text) {
          const alias = config.content ?? config.message ?? config.body ?? config.summary;
          if (alias !== undefined) config.text = alias;
          else if (idx > 0) config.text = '{{prev.text}}';
        }
      } else if (preset === 'im.send_card') {
        if (!config.summary) {
          const alias = config.content ?? config.text ?? config.message ?? config.body;
          if (alias !== undefined) config.summary = alias;
          else if (idx > 0) config.summary = '{{prev.text}}';
        }
      } else if (preset === 'docs.create_document') {
        if (!config.contentMarkdown) {
          const alias = config.content ?? config.markdown ?? config.text ?? config.body;
          if (alias !== undefined) config.contentMarkdown = alias;
          else if (idx > 0) config.contentMarkdown = '{{prev.text}}';
        }
      } else if (preset === 'tasks.create_task') {
        if (!config.title) {
          const alias = config.name ?? config.subject;
          if (alias !== undefined) config.title = alias;
        }
        if (!config.description) {
          const alias = config.content ?? config.text ?? config.body;
          if (alias !== undefined) config.description = alias;
        }
      }
    }

    return {
      id: rawId || `step_${idx + 1}`,
      name: String(obj.name ?? `步骤 ${idx + 1}`).trim().slice(0, 80) || `步骤 ${idx + 1}`,
      kind: kind as AutomationStep['kind'],
      config,
    };
  });
}

function buildApprovalCard(input: {
  runId: string;
  cardId: string;
  flowName: string;
  title: string;
  summary: string;
  status: 'waiting_approval' | 'approved' | 'rejected';
  deciderName?: string;
}): InteractiveCard {
  const blocks: InteractiveCard['blocks'] = [
    { type: 'text', content: input.summary },
    {
      type: 'status',
      label:
        input.status === 'waiting_approval'
          ? '等待人工审批确认后继续执行后续步骤'
          : input.status === 'approved'
            ? `已由 ${input.deciderName || '成员'} 批准并继续执行`
            : `已由 ${input.deciderName || '成员'} 拒绝并终止执行`,
      tone:
        input.status === 'waiting_approval'
          ? 'warning'
          : input.status === 'approved'
            ? 'success'
            : 'danger',
    },
  ];
  if (input.status === 'waiting_approval') {
    blocks.push({
      type: 'actions',
      actions: [
        {
          id: `auto_approve_${input.runId}`,
          label: '批准继续执行',
          style: 'primary',
          pluginId: 'official.automation',
          action: 'respond_approval',
          payload: { runId: input.runId, decision: 'approve' },
        },
        {
          id: `auto_reject_${input.runId}`,
          label: '拒绝并终止',
          style: 'danger',
          pluginId: 'official.automation',
          action: 'respond_approval',
          payload: { runId: input.runId, decision: 'reject' },
        },
      ],
    });
  }
  return {
    schemaVersion: 'a2ui/v1',
    cardId: input.cardId,
    sourcePluginId: 'official.automation',
    header: {
      title: input.title,
      subtitle: `自动化流：${input.flowName}`,
      badge:
        input.status === 'waiting_approval'
          ? '待确认'
          : input.status === 'approved'
            ? '已批准'
            : '已拒绝',
      tone:
        input.status === 'waiting_approval'
          ? 'warning'
          : input.status === 'approved'
            ? 'success'
            : 'danger',
    },
    blocks,
  };
}

function assertSafeHttpUrl(urlStr: string): void {
  const parsed = new URL(urlStr);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('HTTP 节点仅支持 http:// 或 https:// 协议');
  }
  if (parsed.hostname === '169.254.169.254' || parsed.hostname === 'metadata.google.internal') {
    throw new Error(`SSRF Guard: 禁止访问云元数据地址 "${parsed.hostname}"`);
  }
  const check = egressGuard.checkUrl(urlStr, {
    allowedHosts: [parsed.hostname],
    allowPrivateNetwork: false,
  });
  if (!check.allowed) {
    throw new Error(`SSRF Guard 阻断：${check.reason}`);
  }
}

/**
 * Official Programmable Automation & Custom Business/Data-Processing Plugin (`official.automation`).
 *
 * Bridges NebulaLoom Protocol v2 (`ctx.scheduler`, `ctx.domainEvents`, `ctx.capabilities`, `ctx.links`)
 * with a locked-down `node:vm` custom JavaScript transform sandbox + stateful per-flow KV + AI LLM steps
 * + Human-in-the-Loop IM confirmation cards + HMAC-signed Webhook ingress.
 */
export const automationPlugin = definePlugin({
  manifest: {
    id: 'official.automation',
    name: '自动化与业务流（Automation）',
    version: '1.0.0',
    description:
      '可编程组织自动化中枢：支持定时 Cron、跨插件事件、Webhook 与手动触发；内置安全 JS 沙箱脚本与状态记忆、AI 智能节点、跨插件能力编排及人工审批门禁。',
    author: 'NebulaLoom Official',
    category: 'ai',
    runtime: 'in-process-trusted',
    pricing: { model: 'free', licenseCheck: 'none', priceLabel: '开源免费 · 自动化引擎' },
    provides: [
      {
        capability: 'cap:automation/v1',
        description: '可编程自动化工作流、自定义业务数据脚本与 Webhook/Cron/事件编排引擎',
      },
    ],
    consumes: [
      { capability: 'cap:messaging/v1', required: false },
      { capability: 'cap:docs/v1', required: false },
      { capability: 'cap:tasks/v1', required: false },
      { capability: 'cap:ai-gateway/v1', required: false },
    ],
    permissions: {
      declare: [
        {
          key: 'automation.flow.read',
          name: '查看工作区自动化流与执行日志',
          defaultRoles: ['owner', 'admin', 'manager', 'member', 'intern'],
          riskLevel: 'read',
        },
        {
          key: 'automation.flow.manage',
          name: '创建、编排、运行自动化流与沙箱业务脚本',
          defaultRoles: ['owner', 'admin', 'manager', 'member'],
          riskLevel: 'write',
        },
      ],
      request: ['im.message.send', 'docs.write', 'tasks.write'],
    },
    network: {
      allowedHosts: ['*'],
      allowPrivateNetwork: false,
    },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        {
          id: 'automation-hub',
          label: '自动化流',
          icon: 'workflow',
          route: '/automation',
          order: 28,
          requiredPermission: 'automation.flow.read',
        },
      ],
      exposeSlots: [],
      injectSlots: [],
      intents: [
        {
          id: 'run_automation_on_resource',
          label: '交给自动化流处理',
          icon: 'workflow',
          acceptsTypes: ['docs.document', 'tasks.task', 'im.message', 'oa.approval'],
          action: 'list_flows',
          requiredPermission: 'automation.flow.read',
          description: '触发当前工作区的自动化工作流处理此业务资源',
        },
      ],
    },
    ai: {
      tools: [
        {
          name: 'list_automation_flows',
          description: '列出当前工作区已配置的自动化任务流与自定义数据处理工作流',
          riskLevel: 'read',
          requiredPermission: 'automation.flow.read',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'run_automation_flow',
          description: '立即触发执行指定的自动化业务流（支持传入自定义 JSON payload）',
          riskLevel: 'write',
          requiredPermission: 'automation.flow.manage',
          inputSchema: {
            type: 'object',
            properties: {
              flowId: { type: 'string', description: '自动化流 ID' },
              payload: { type: 'object', description: '触发输入参数（可选）' },
            },
            required: ['flowId'],
          },
        },
        {
          name: 'generate_automation_flow',
          description: '根据自然语言需求一键生成新的自动化流与自定义沙箱数据处理脚本草稿',
          riskLevel: 'write',
          requiredPermission: 'automation.flow.manage',
          inputSchema: {
            type: 'object',
            properties: {
              prompt: { type: 'string', description: '业务自动化需求描述' },
              autoSave: { type: 'boolean', description: '是否直接保存为工作区自动化流（默认 true）' },
            },
            required: ['prompt'],
          },
        },
      ],
    },
  },

  async setup(ctx) {
    await ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS automation_flows (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        trigger_type TEXT NOT NULL DEFAULT 'manual',
        trigger_config_json TEXT NOT NULL DEFAULT '{}',
        steps_json TEXT NOT NULL DEFAULT '[]',
        webhook_token_hash TEXT,
        webhook_token_preview TEXT,
        require_hmac BOOLEAN NOT NULL DEFAULT FALSE,
        created_by_id TEXT NOT NULL,
        created_by_name TEXT NOT NULL,
        created_by_roles_json TEXT NOT NULL DEFAULT '["member"]',
        created_by_perms_json TEXT NOT NULL DEFAULT '[]',
        run_count INTEGER NOT NULL DEFAULT 0,
        last_run_at TIMESTAMPTZ,
        last_status TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_auto_flows_ws ON automation_flows(workspace_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_auto_flows_wh ON automation_flows(webhook_token_hash);

      CREATE TABLE IF NOT EXISTS automation_runs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        flow_id TEXT NOT NULL,
        flow_name TEXT NOT NULL,
        trigger_source TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'running',
        trigger_payload_json TEXT NOT NULL DEFAULT '{}',
        step_logs_json TEXT NOT NULL DEFAULT '[]',
        final_output_json TEXT,
        error_message TEXT,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        actor_id TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        pending_step_index INTEGER,
        pending_card_id TEXT,
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        finished_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS idx_auto_runs_ws_flow ON automation_runs(workspace_id, flow_id, started_at DESC);

      CREATE TABLE IF NOT EXISTS automation_kv (
        workspace_id TEXT NOT NULL,
        flow_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (workspace_id, flow_id, key)
      );
    `);

    const jobKeyForFlow = (flowId: string) => `flow:${flowId}`;

    const resolveFlowCreatorPrincipal = (row: FlowRow): Principal => ({
      id: row.created_by_id,
      workspaceId: row.workspace_id,
      type: 'user',
      username: row.created_by_id,
      displayName: row.created_by_name,
      roles: safeJsonParse<string[]>(row.created_by_roles_json, ['member']),
      permissions: safeJsonParse<string[]>(row.created_by_perms_json, [
        'automation.flow.read',
        'automation.flow.manage',
        'im.message.send',
        'docs.write',
        'tasks.write',
      ]),
      // Background triggers never inherit instance-global server-admin powers
      isServerAdmin: false,
    });

    const loadFlowState = async (
      workspaceId: string,
      flowId: string
    ): Promise<Record<string, unknown>> => {
      const rows = await ctx.db.query<KvRow>(
        `SELECT key, value_json FROM automation_kv WHERE workspace_id = $1 AND flow_id = $2`,
        [workspaceId, flowId]
      );
      const out: Record<string, unknown> = {};
      for (const r of rows) {
        out[r.key] = safeJsonParse(r.value_json, null);
      }
      return out;
    };

    const saveFlowState = async (
      workspaceId: string,
      flowId: string,
      nextState: Record<string, unknown>
    ): Promise<void> => {
      await ctx.db.query(
        `DELETE FROM automation_kv WHERE workspace_id = $1 AND flow_id = $2`,
        [workspaceId, flowId]
      );
      for (const [k, v] of Object.entries(nextState).slice(0, 100)) {
        await ctx.db.query(
          `INSERT INTO automation_kv (workspace_id, flow_id, key, value_json, updated_at)
           VALUES ($1, $2, $3, $4, NOW())`,
          [workspaceId, flowId, k, JSON.stringify(v ?? null)]
        );
      }
    };

    const resolveWorkspaceChannelId = (raw: unknown, workspaceId?: string): string => {
      const ws = workspaceId || 'ws_default';
      const wsGeneral = ws === 'ws_default' ? 'chn_general' : `chn_general_${ws}`;
      const val = String(raw ?? '').trim();
      if (!val || (val === 'chn_general' && ws !== 'ws_default')) return wsGeneral;
      return val;
    };

    const executePluginActionStep = async (
      step: AutomationStep,
      resolvedCfg: Record<string, unknown>,
      principal: Principal,
      flowUri: string,
      dryRun: boolean,
      prevOutput?: unknown
    ): Promise<unknown> => {
      const preset = String(resolvedCfg.preset ?? 'plugin.invoke').trim();

      if (preset === 'im.send_message') {
        const channelId = resolveWorkspaceChannelId(resolvedCfg.channelId, principal.workspaceId);
        const text =
          extractReadableText(resolvedCfg.text) ||
          extractReadableText(resolvedCfg.content) ||
          extractReadableText(resolvedCfg.message) ||
          extractReadableText(resolvedCfg.body) ||
          extractReadableText(resolvedCfg.summary) ||
          extractReadableText(prevOutput);
        if (!text) throw new Error('im.send_message 缺少消息正文 (text)');
        if (dryRun) return { dryRun: true, preset, channelId, text };
        const im = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        if (!im) throw new Error('IM 插件 (cap:messaging/v1) 未启用');
        return im.sendTextMessage({
          channelId,
          senderId: principal.id,
          senderName: `${principal.displayName} · 自动化`,
          text,
        });
      }

      if (preset === 'im.send_card') {
        const channelId = resolveWorkspaceChannelId(resolvedCfg.channelId, principal.workspaceId);
        const title = String(resolvedCfg.title ?? step.name).trim();
        const subtitle = String(resolvedCfg.subtitle ?? '由 NebulaLoom 自动化流推送').trim();
        const summary =
          extractReadableText(resolvedCfg.summary) ||
          extractReadableText(resolvedCfg.text) ||
          extractReadableText(resolvedCfg.content) ||
          extractReadableText(resolvedCfg.message) ||
          extractReadableText(resolvedCfg.body) ||
          extractReadableText(prevOutput) ||
          '执行完成';
        const badge = String(resolvedCfg.badge ?? '自动化').trim();
        const rawTone = String(resolvedCfg.tone ?? 'info');
        const tone = (['info', 'success', 'warning', 'danger', 'neutral'].includes(rawTone)
          ? rawTone
          : 'info') as CardTone;
        const card: InteractiveCard = {
          schemaVersion: 'a2ui/v1',
          cardId: `card_auto_${randomUUID().slice(0, 10)}`,
          sourcePluginId: 'official.automation',
          header: { title, subtitle, badge, tone },
          blocks: [{ type: 'text', content: summary }],
        };
        if (dryRun) return { dryRun: true, preset, channelId, card };
        const im = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        if (!im) throw new Error('IM 插件 (cap:messaging/v1) 未启用');
        return im.sendInteractiveCard({
          channelId,
          senderId: principal.id,
          senderName: `${principal.displayName} · 自动化`,
          card,
        });
      }

      if (preset === 'docs.create_document') {
        const title =
          String(resolvedCfg.title ?? resolvedCfg.name ?? `自动化文档 · ${new Date().toISOString().slice(0, 10)}`).trim();
        const contentMarkdown =
          extractReadableText(resolvedCfg.contentMarkdown) ||
          extractReadableText(resolvedCfg.content) ||
          extractReadableText(resolvedCfg.markdown) ||
          extractReadableText(resolvedCfg.text) ||
          extractReadableText(resolvedCfg.body) ||
          extractReadableText(prevOutput);
        const spaceId = resolvedCfg.spaceId ? String(resolvedCfg.spaceId).trim() : undefined;
        if (dryRun) return { dryRun: true, preset, title, contentMarkdownPreview: contentMarkdown.slice(0, 300) };
        const docs = ctx.capabilities.get<DocsCapabilityV1>('cap:docs/v1');
        if (!docs) throw new Error('知识库插件 (cap:docs/v1) 未启用');
        const created = await docs.createDocument({
          workspaceId: principal.workspaceId,
          spaceId,
          title,
          docType: 'rich_text',
          contentMarkdown,
          authorId: principal.id,
          authorName: principal.displayName,
        });
        if (created.uri) {
          void ctx.links
            ?.link({
              fromUri: created.uri,
              toUri: flowUri,
              relation: 'generated_from',
              principal,
            })
            .catch(() => {});
        }
        return created;
      }

      if (preset === 'docs.search_documents') {
        const query = String(resolvedCfg.query ?? '').trim();
        const limit = Math.min(30, Math.max(1, Number(resolvedCfg.limit ?? 10) || 10));
        const docs = ctx.capabilities.get<DocsCapabilityV1>('cap:docs/v1');
        if (!docs) throw new Error('知识库插件 (cap:docs/v1) 未启用');
        const items = await docs.searchDocuments({
          workspaceId: principal.workspaceId,
          query,
          limit,
          principal,
        });
        return { count: items.length, docs: items };
      }

      if (preset === 'tasks.list_tasks') {
        const status = resolvedCfg.status ? String(resolvedCfg.status).trim() : undefined;
        const limit = Math.min(100, Math.max(1, Number(resolvedCfg.limit ?? 50) || 50));
        const tasks = ctx.capabilities.get<TasksCapabilityV1>('cap:tasks/v1');
        if (!tasks) throw new Error('任务插件 (cap:tasks/v1) 未启用');
        const list = await tasks.listTasks({
          workspaceId: principal.workspaceId,
          status: status || undefined,
          limit,
        });
        return { count: list.length, tasks: list };
      }

      if (preset === 'tasks.create_task') {
        const title = String(resolvedCfg.title ?? resolvedCfg.name ?? resolvedCfg.subject ?? '').trim();
        if (!title) throw new Error('tasks.create_task 缺少任务标题 (title)');
        const description =
          extractReadableText(resolvedCfg.description) ||
          extractReadableText(resolvedCfg.content) ||
          extractReadableText(resolvedCfg.text) ||
          extractReadableText(resolvedCfg.body) ||
          undefined;
        const rawPrio = String(resolvedCfg.priority ?? 'medium');
        const priority = (['low', 'medium', 'high', 'urgent'].includes(rawPrio)
          ? rawPrio
          : 'medium') as 'low' | 'medium' | 'high' | 'urgent';
        if (dryRun) return { dryRun: true, preset, title, priority, description };
        const tasks = ctx.capabilities.get<TasksCapabilityV1>('cap:tasks/v1');
        if (!tasks) throw new Error('任务插件 (cap:tasks/v1) 未启用');
        const created = await tasks.createTask({
          workspaceId: principal.workspaceId,
          title,
          description,
          priority,
          creatorId: principal.id,
          creatorName: principal.displayName,
          sourceUri: flowUri,
        });
        if (created.uri) {
          void ctx.links
            ?.link({
              fromUri: created.uri,
              toUri: flowUri,
              relation: 'generated_from',
              principal,
            })
            .catch(() => {});
        }
        return created;
      }

      // Generic cross-plugin action call (works with ANY installed official or Studio custom plugin!)
      const targetPluginId = String(resolvedCfg.targetPluginId ?? '').trim();
      const targetAction = String(resolvedCfg.targetAction ?? '').trim();
      const actionPayload =
        resolvedCfg.payload && typeof resolvedCfg.payload === 'object'
          ? (resolvedCfg.payload as Record<string, unknown>)
          : {};
      if (!targetPluginId || !targetAction) {
        throw new Error('plugin.invoke 需要指定 targetPluginId 和 targetAction');
      }
      if (dryRun) {
        return { dryRun: true, targetPluginId, targetAction, payload: actionPayload };
      }
      return ctx.actions.invoke(targetPluginId, targetAction, actionPayload, principal);
    };

    const executeFlowPipeline = async (opts: {
      flow: AutomationFlow;
      principal: Principal;
      triggerSource: AutomationRunRecord['triggerSource'];
      triggerPayload: Record<string, unknown>;
      dryRun?: boolean;
      existingRun?: AutomationRunRecord;
      startStepIndex?: number;
      chainDepth?: number;
    }): Promise<AutomationRunRecord> => {
      const { flow, principal, triggerSource } = opts;
      const dryRun = Boolean(opts.dryRun);
      const startIndex = opts.startStepIndex ?? 0;
      const chainDepth = opts.chainDepth ?? 0;
      const startedMs = Date.now();
      const runId = opts.existingRun?.id ?? `arun_${randomUUID().slice(0, 12)}`;
      const flowUri = buildResourceUri({
        workspaceId: flow.workspaceId,
        pluginId: 'official.automation',
        entityType: 'flow',
        entityId: flow.id,
      });

      if (!opts.existingRun) {
        await ctx.db.query(
          `INSERT INTO automation_runs
            (id, workspace_id, flow_id, flow_name, trigger_source, status, trigger_payload_json, step_logs_json, actor_id, actor_name)
           VALUES ($1, $2, $3, $4, $5, 'running', $6, '[]', $7, $8)`,
          [
            runId,
            flow.workspaceId,
            flow.id,
            flow.name,
            triggerSource,
            JSON.stringify(opts.triggerPayload ?? {}),
            principal.id,
            principal.displayName,
          ]
        );
      }

      const stepLogs: AutomationStepLog[] = opts.existingRun ? [...opts.existingRun.stepLogs] : [];
      const stepsMap: Record<string, { output: unknown }> = {};
      let prevOutput: unknown = opts.triggerPayload;
      for (const prior of stepLogs) {
        stepsMap[prior.stepId] = { output: prior.output };
        if (prior.output !== undefined) prevOutput = prior.output;
      }

      let status: AutomationRunStatus = 'succeeded';
      let errorMessage: string | null = null;
      let pendingStepIndex: number | null = null;
      let pendingCardId: string | null = null;

      let flowState = await loadFlowState(flow.workspaceId, flow.id);
      let stateChanged = false;

      for (let i = startIndex; i < flow.steps.length; i++) {
        const step = flow.steps[i]!;
        const stepStart = Date.now();
        const scope: TemplateScope = {
          trigger: opts.triggerPayload,
          steps: stepsMap,
          prev: prevOutput,
          workspaceId: flow.workspaceId,
          flowId: flow.id,
          flowName: flow.name,
          now: new Date().toISOString(),
        };

        try {
          if (step.kind === 'condition') {
            const evalRes = evaluateCondition(scope, {
              path: typeof step.config.path === 'string' ? step.config.path : undefined,
              operator: step.config.operator as Parameters<typeof evaluateCondition>[1]['operator'],
              value: step.config.value,
            });
            stepLogs.push({
              stepId: step.id,
              stepName: step.name,
              kind: step.kind,
              status: evalRes.matched ? 'ok' : 'skipped',
              durationMs: Date.now() - stepStart,
              output: evalRes,
            });
            stepsMap[step.id] = { output: evalRes };
            if (!evalRes.matched) {
              status = 'skipped';
              break;
            }
          } else if (step.kind === 'script') {
            const code = String(step.config.code ?? '');
            const timeoutMs = Number(step.config.timeoutMs ?? 1500) || 1500;
            const res = runSandboxedTransform({
              code,
              scope,
              initialState: flowState,
              timeoutMs,
            });
            if (res.stateDirty && !dryRun) {
              flowState = res.nextState;
              stateChanged = true;
            }
            stepLogs.push({
              stepId: step.id,
              stepName: step.name,
              kind: step.kind,
              status: 'ok',
              durationMs: Date.now() - stepStart,
              output: res.output,
              logs: res.logs,
            });
            stepsMap[step.id] = { output: res.output };
            prevOutput = res.output;
          } else if (step.kind === 'ai_process') {
            const resolved = resolveTemplates(step.config, scope);
            const prompt = String(resolved.prompt ?? '').trim() || JSON.stringify(prevOutput);
            const systemPrompt =
              typeof resolved.systemPrompt === 'string' ? resolved.systemPrompt : undefined;
            const modelId = typeof resolved.modelId === 'string' ? resolved.modelId : undefined;
            const containsSensitiveData = Boolean(resolved.containsSensitiveData);

            const aiCap = ctx.capabilities.get<AiGatewayCapabilityV1>('cap:ai-gateway/v1');
            let aiOut: { text: string; modelId: string; provider: string; model: string };
            if (aiCap) {
              const res = await aiCap.completeText({
                modelId: modelId || undefined,
                systemPrompt,
                userPrompt: prompt,
                containsSensitiveData,
                maxTokens: 1500,
              });
              aiOut = {
                text: res.text,
                modelId: res.modelId,
                provider: res.provider,
                model: res.model,
              };
            } else {
              aiOut = {
                text: `[离线摘要] ${prompt.slice(0, 260)}`,
                modelId: 'offline-fallback',
                provider: 'mock-demo',
                model: 'fallback',
              };
            }
            stepLogs.push({
              stepId: step.id,
              stepName: step.name,
              kind: step.kind,
              status: 'ok',
              durationMs: Date.now() - stepStart,
              output: aiOut,
            });
            stepsMap[step.id] = { output: aiOut };
            prevOutput = aiOut;
          } else if (step.kind === 'plugin_action') {
            const resolved = resolveTemplates(step.config, scope);
            const output = await executePluginActionStep(step, resolved, principal, flowUri, dryRun, prevOutput);
            stepLogs.push({
              stepId: step.id,
              stepName: step.name,
              kind: step.kind,
              status: 'ok',
              durationMs: Date.now() - stepStart,
              output,
            });
            stepsMap[step.id] = { output };
            prevOutput = output;
          } else if (step.kind === 'http_request') {
            const resolved = resolveTemplates(step.config, scope);
            const url = String(resolved.url ?? '').trim();
            if (!url) throw new Error('HTTP 节点缺少 url');
            assertSafeHttpUrl(url);
            const method = String(resolved.method ?? 'POST').toUpperCase();
            if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
              throw new Error(`不支持的 HTTP 方法: ${method}`);
            }
            const headersObj: Record<string, string> = { 'User-Agent': 'NebulaLoom-Automation/1.0' };
            if (resolved.headers && typeof resolved.headers === 'object') {
              for (const [k, v] of Object.entries(resolved.headers as Record<string, unknown>)) {
                headersObj[k] = String(v ?? '');
              }
            }
            let bodyText: string | undefined;
            if (method !== 'GET' && resolved.body !== undefined && resolved.body !== '') {
              bodyText =
                typeof resolved.body === 'string' ? resolved.body : JSON.stringify(resolved.body);
              if (!headersObj['Content-Type'] && !headersObj['content-type']) {
                headersObj['Content-Type'] = 'application/json';
              }
            }
            if (dryRun) {
              const out = { dryRun: true, method, url, bodyPreview: bodyText?.slice(0, 300) };
              stepLogs.push({
                stepId: step.id,
                stepName: step.name,
                kind: step.kind,
                status: 'ok',
                durationMs: Date.now() - stepStart,
                output: out,
              });
              stepsMap[step.id] = { output: out };
              prevOutput = out;
            } else {
              const resp = await fetch(url, {
                method,
                headers: headersObj,
                body: bodyText,
                signal: AbortSignal.timeout(10_000),
              });
              const rawText = (await resp.text()).slice(0, 256 * 1024);
              let parsedBody: unknown = rawText;
              try {
                parsedBody = rawText ? JSON.parse(rawText) : null;
              } catch {
                // plain text
              }
              const out = { status: resp.status, ok: resp.ok, body: parsedBody };
              if (!resp.ok) {
                throw new Error(`HTTP ${resp.status}: ${rawText.slice(0, 200)}`);
              }
              stepLogs.push({
                stepId: step.id,
                stepName: step.name,
                kind: step.kind,
                status: 'ok',
                durationMs: Date.now() - stepStart,
                output: out,
              });
              stepsMap[step.id] = { output: out };
              prevOutput = out;
            }
          } else if (step.kind === 'approval_gate') {
            const resolved = resolveTemplates(step.config, scope);
            const channelId = resolveWorkspaceChannelId(resolved.channelId, principal.workspaceId);
            const title = String(resolved.title ?? `人工确认：${flow.name}`).trim();
            const summary = String(resolved.summary ?? '请确认是否继续执行该自动化流程。').trim();

            if (dryRun) {
              const out = { dryRun: true, wouldPauseForApproval: true, channelId, title, summary };
              stepLogs.push({
                stepId: step.id,
                stepName: step.name,
                kind: step.kind,
                status: 'ok',
                durationMs: Date.now() - stepStart,
                output: out,
              });
              stepsMap[step.id] = { output: out };
              prevOutput = out;
            } else {
              const cardId = `card_auto_gate_${runId}`;
              const im = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
              if (im) {
                await im.sendInteractiveCard({
                  channelId,
                  senderId: principal.id,
                  senderName: `${principal.displayName} · 自动化门禁`,
                  card: buildApprovalCard({
                    runId,
                    cardId,
                    flowName: flow.name,
                    title,
                    summary,
                    status: 'waiting_approval',
                  }),
                });
              }
              stepLogs.push({
                stepId: step.id,
                stepName: step.name,
                kind: step.kind,
                status: 'waiting_approval',
                durationMs: Date.now() - stepStart,
                output: { channelId, cardId, title, summary },
              });
              status = 'waiting_approval';
              pendingStepIndex = i;
              pendingCardId = cardId;
              break;
            }
          } else if (step.kind === 'emit_event') {
            const resolved = resolveTemplates(step.config, scope);
            const eventType = String(resolved.eventType ?? 'automation.custom').trim();
            const data =
              resolved.data && typeof resolved.data === 'object'
                ? (resolved.data as Record<string, unknown>)
                : { value: resolved.data ?? prevOutput };
            if (dryRun) {
              const out = { dryRun: true, eventType, data };
              stepLogs.push({
                stepId: step.id,
                stepName: step.name,
                kind: step.kind,
                status: 'ok',
                durationMs: Date.now() - stepStart,
                output: out,
              });
              stepsMap[step.id] = { output: out };
              prevOutput = out;
            } else {
              if (chainDepth >= MAX_CHAIN_DEPTH) {
                throw new Error(`自动化流链式事件深度超出上限 (${MAX_CHAIN_DEPTH})，已防止死循环`);
              }
              const emitted = await ctx.domainEvents.emit({
                type: eventType,
                data: { ...data, _automationChainDepth: chainDepth + 1 },
                resourceUri: flowUri,
                principal,
                workspaceId: flow.workspaceId,
              });
              stepLogs.push({
                stepId: step.id,
                stepName: step.name,
                kind: step.kind,
                status: 'ok',
                durationMs: Date.now() - stepStart,
                output: { eventId: emitted.eventId, type: emitted.type },
              });
              stepsMap[step.id] = { output: { eventId: emitted.eventId, type: emitted.type } };
              prevOutput = { eventId: emitted.eventId, type: emitted.type };
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          stepLogs.push({
            stepId: step.id,
            stepName: step.name,
            kind: step.kind,
            status: 'failed',
            durationMs: Date.now() - stepStart,
            error: msg,
          });
          status = 'failed';
          errorMessage = `[${step.name}] ${msg}`;
          break;
        }
      }

      if (stateChanged && !dryRun) {
        await saveFlowState(flow.workspaceId, flow.id, flowState);
      }

      const durationMs = Math.max(1, Date.now() - startedMs + (opts.existingRun?.durationMs ?? 0));
      const finishedAt = status === 'waiting_approval' ? null : new Date().toISOString();

      const updatedRows = await ctx.db.query<RunRow>(
        `UPDATE automation_runs
         SET status = $1,
             step_logs_json = $2,
             final_output_json = $3,
             error_message = $4,
             duration_ms = $5,
             pending_step_index = $6,
             pending_card_id = $7,
             finished_at = $8
         WHERE id = $9 AND workspace_id = $10
         RETURNING *`,
        [
          status,
          JSON.stringify(stepLogs),
          prevOutput !== undefined ? JSON.stringify(prevOutput) : null,
          errorMessage,
          durationMs,
          pendingStepIndex,
          pendingCardId,
          finishedAt,
          runId,
          flow.workspaceId,
        ]
      );

      if (!dryRun) {
        await ctx.db.query(
          `UPDATE automation_flows
           SET run_count = run_count + $1, last_run_at = NOW(), last_status = $2, updated_at = NOW()
           WHERE id = $3 AND workspace_id = $4`,
          [opts.existingRun ? 0 : 1, status, flow.id, flow.workspaceId]
        );
      }

      ctx.events.publish(
        'automation.run.updated',
        {
          runId,
          flowId: flow.id,
          flowName: flow.name,
          status,
          durationMs,
        },
        undefined,
        flow.workspaceId
      );

      return rowToRun(updatedRows[0]!);
    };

    const syncFlowSchedule = async (flow: AutomationFlow): Promise<void> => {
      const key = jobKeyForFlow(flow.id);
      if (!flow.enabled || flow.triggerType !== 'schedule') {
        await ctx.scheduler.cancel(key, flow.workspaceId).catch(() => {});
        return;
      }

      const cronExpr = flow.triggerConfig.cronExpr?.trim();
      const intervalMs = Number(flow.triggerConfig.intervalMs ?? 0);
      if (cronExpr) {
        await ctx.scheduler.schedule({
          jobKey: key,
          workspaceId: flow.workspaceId,
          cron: cronExpr,
          payload: { flowId: flow.id, workspaceId: flow.workspaceId },
        });
      } else if (Number.isFinite(intervalMs) && intervalMs >= 1000) {
        await ctx.scheduler.schedule({
          jobKey: key,
          workspaceId: flow.workspaceId,
          intervalMs: Math.floor(intervalMs),
          payload: { flowId: flow.id, workspaceId: flow.workspaceId },
        });
      }
    };

    const registerScheduleHandlerForFlow = (flowId: string) => {
      const key = jobKeyForFlow(flowId);
      ctx.scheduler.registerHandler(key, async (job) => {
        const wsId = String(job.payload.workspaceId ?? job.workspaceId);
        const rows = await ctx.db.query<FlowRow>(
          `SELECT * FROM automation_flows WHERE id = $1 AND workspace_id = $2 AND enabled = TRUE`,
          [flowId, wsId]
        );
        const row = rows[0];
        if (!row) return;
        const flow = rowToFlow(row);
        const principal = resolveFlowCreatorPrincipal(row);
        await executeFlowPipeline({
          flow,
          principal,
          triggerSource: 'schedule',
          triggerPayload: {
            scheduledAt: new Date().toISOString(),
            jobKey: job.jobKey,
            cronExpr: flow.triggerConfig.cronExpr,
          },
        });
      });
    };

    // Rehydrate schedule handlers for all existing enabled scheduled flows on boot
    try {
      const existingScheduled = await ctx.db.query<FlowRow>(
        `SELECT * FROM automation_flows WHERE trigger_type = 'schedule' AND enabled = TRUE`
      );
      for (const r of existingScheduled) {
        registerScheduleHandlerForFlow(r.id);
      }
    } catch {
      // ignore on fresh schema
    }

    // Subscribe to ALL cross-plugin domain events and dispatch matching workspace automation flows
    ctx.domainEvents.on('*', async (ev) => {
      const evDepth = Number((ev.data as Record<string, unknown> | undefined)?._automationChainDepth ?? 0);
      if (evDepth >= MAX_CHAIN_DEPTH) return;

      try {
        const rows = await ctx.db.query<FlowRow>(
          `SELECT * FROM automation_flows
           WHERE workspace_id = $1 AND enabled = TRUE AND trigger_type = 'domain_event'`,
          [ev.workspaceId]
        );
        for (const r of rows) {
          const flow = rowToFlow(r);
          const pattern = String(flow.triggerConfig.eventPattern ?? '').trim();
          const matched =
            pattern &&
            (domainEventMatches(pattern, ev.type) ||
              (pattern.includes('*') &&
                new RegExp(
                  `^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^.]+')}$`
                ).test(ev.type)));
          if (!matched) continue;
          const principal = resolveFlowCreatorPrincipal(r);
          await executeFlowPipeline({
            flow,
            principal,
            triggerSource: 'domain_event',
            triggerPayload: {
              eventId: ev.eventId,
              type: ev.type,
              sourcePluginId: ev.sourcePluginId,
              resourceUri: ev.resourceUri,
              actorId: ev.actorId,
              data: ev.data,
              timestamp: ev.timestamp,
            },
            chainDepth: evDepth + 1,
          }).catch((err) => {
            ctx.logger.warn('Domain-event automation flow failed', {
              flowId: flow.id,
              eventType: ev.type,
              error: err instanceof Error ? err.message : String(err),
            });
          });
        }
      } catch {
        // ignore transient DB issues during shutdown
      }
    });

    // ==================== Actions ====================

    ctx.actions.register('list_templates', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.read');
      return { templates: AUTOMATION_TEMPLATES, recommendedTasks: RECOMMENDED_TASKS };
    });

    ctx.actions.register('list_connectors', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.read');
      const hasIm = Boolean(ctx.capabilities.get('cap:messaging/v1'));
      const hasDocs = Boolean(ctx.capabilities.get('cap:docs/v1'));
      const hasTasks = Boolean(ctx.capabilities.get('cap:tasks/v1'));
      const hasCalendar = Boolean(ctx.capabilities.get('cap:calendar/v1'));
      const hasBase = Boolean(ctx.capabilities.get('cap:base/v1'));
      const hasMinutes = Boolean(ctx.capabilities.get('cap:minutes/v1'));
      const hasMail = Boolean(ctx.capabilities.get('cap:mail/v1'));
      const hasRtc = Boolean(ctx.capabilities.get('cap:rtc/v1'));
      const hasOpenclaw = Boolean(ctx.capabilities.get('cap:openclaw/v1'));
      const aiCap = ctx.capabilities.get<AiGatewayCapabilityV1>('cap:ai-gateway/v1');
      const models = aiCap ? aiCap.listModels() : [];
      return {
        connectors: [
          {
            id: 'sandbox',
            name: 'JS 隔离沙箱与持久化 KV',
            nameEn: 'Isolated JS VM & Persistent KV',
            kind: 'runtime',
            active: true,
            description: '内置 1500ms 隔离脚本引擎与跨次运行状态存储，支持数据清洗、去重与历史对比。',
            descriptionEn: 'Built-in 1500ms isolated VM with persistent per-flow KV state for ETL and delta checks.',
          },
          {
            id: 'im',
            name: '团队消息（IM 群聊与卡片）',
            nameEn: 'Team Messaging (IM & A2UI Cards)',
            kind: 'plugin',
            active: hasIm,
            description: '向任意群聊发送汇总播报、A2UI 交互卡片与人工审批确认门禁。',
            descriptionEn: 'Deliver digests, interactive A2UI cards, and Human-in-the-Loop approval gates to chat.',
          },
          {
            id: 'docs',
            name: '协同知识库（Docs）',
            nameEn: 'Knowledge Base (Docs)',
            kind: 'plugin',
            active: hasDocs,
            description: '检索企业知识库上下文，并将周报、纪要、调研结果自动归档为知识文档。',
            descriptionEn: 'Search internal docs for grounding and automatically archive generated reports.',
          },
          {
            id: 'tasks',
            name: '协同待办与看板（Tasks）',
            nameEn: 'Collaborative Tasks & Kanban',
            kind: 'plugin',
            active: hasTasks,
            description: '拉取未完成/逾期任务统计，或在审批、告警触发后自动创建关联待办。',
            descriptionEn: 'Inspect open/overdue tasks or automatically create linked follow-up tasks.',
          },
          {
            id: 'calendar',
            name: '团队日历与会议预约（Calendar）',
            nameEn: 'Team Calendar & Scheduling',
            kind: 'plugin',
            active: hasCalendar,
            description: '探测成员空闲时段、自动创建团队日程并绑定音视频会议与议程文档。',
            descriptionEn: 'Check availability, schedule events, and auto-link meetings & agendas.',
          },
          {
            id: 'base',
            name: '多维表格与表单（Base）',
            nameEn: 'Multi-Base & Forms',
            kind: 'plugin',
            active: hasBase,
            description: '读写多维数据表记录、触发看板/甘特流转并由 AI 生成数据汇总洞察。',
            descriptionEn: 'Query/create structured Base records, formulas, and AI table summaries.',
          },
          {
            id: 'minutes',
            name: '智能会议纪要（Minutes）',
            nameEn: 'AI Meeting Minutes',
            kind: 'plugin',
            active: hasMinutes,
            description: '记录会议逐字稿、提炼决议与风险，一键批量派发行动项到团队待办。',
            descriptionEn: 'Capture meeting transcripts, extract decisions, and batch-dispatch action items.',
          },
          {
            id: 'mail',
            name: '团队邮箱与 IMAP/SMTP（Mail）',
            nameEn: 'Team Mail (IMAP / SMTP)',
            kind: 'plugin',
            active: hasMail,
            description: '收发外部或组织内部邮件，自动分诊来信并联动待办、知识库与群聊。',
            descriptionEn: 'Send & sync emails via IMAP/SMTP or local org mail and trigger workflows.',
          },
          {
            id: 'rtc',
            name: '实时音视频会议（P2P / TyTalk）',
            nameEn: 'Voice & Video Meetings (P2P / TyTalk)',
            kind: 'plugin',
            active: hasRtc,
            description: '订阅会议结束等实时领域事件，自动触发会后纪要与待办沉淀。',
            descriptionEn: 'React to meeting lifecycle events to auto-generate minutes and follow-ups.',
          },
          {
            id: 'openclaw',
            name: 'OpenClaw 机器人通道',
            nameEn: 'OpenClaw Bot Channel',
            kind: 'plugin',
            active: hasOpenclaw,
            description: '与企业内部或个人 OpenClaw Agent 双向联动，编排复杂业务处理。',
            descriptionEn: 'Coordinate with OpenClaw bots across DMs and team channels.',
          },
          {
            id: 'http',
            name: 'HTTP 联网请求（SSRF 防火墙）',
            nameEn: 'HTTP Egress (SSRF Guarded)',
            kind: 'connector',
            active: true,
            description: '安全请求外部 API 或数据源，自动阻断私网/元数据地址防 SSRF。',
            descriptionEn: 'Call external APIs safely behind Layer-2 SSRF egress firewall.',
          },
          {
            id: 'webhook',
            name: '入站 Webhook（HMAC-SHA256）',
            nameEn: 'Inbound Webhooks (HMAC-SHA256)',
            kind: 'connector',
            active: true,
            description: '为每个流程签发专属回调地址与签名密钥，接入监控、GitHub 与外部业务系统。',
            descriptionEn: 'Per-flow signed webhook URLs for alerts, GitHub, CRM, and external callbacks.',
          },
        ],
        models,
      };
    });

    ctx.actions.register('list_flows', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.read');
      const rows = await ctx.db.query<FlowRow>(
        `SELECT * FROM automation_flows WHERE workspace_id = $1 ORDER BY updated_at DESC`,
        [principal.workspaceId]
      );
      return { flows: rows.map(rowToFlow) };
    });

    ctx.actions.register('get_flow', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.read');
      const flowId = String(payload.flowId ?? '').trim();
      const rows = await ctx.db.query<FlowRow>(
        `SELECT * FROM automation_flows WHERE id = $1 AND workspace_id = $2`,
        [flowId, principal.workspaceId]
      );
      if (!rows[0]) throw new Error('自动化流不存在');
      const state = await loadFlowState(principal.workspaceId, flowId);
      return { flow: rowToFlow(rows[0]), state };
    });

    ctx.actions.register('create_flow', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.manage');
      const name = String(payload.name ?? '').trim();
      if (!name) throw new Error('请填写自动化流名称');
      const description = String(payload.description ?? '').trim();
      const triggerType = (['manual', 'schedule', 'domain_event', 'webhook'].includes(
        String(payload.triggerType ?? 'manual')
      )
        ? String(payload.triggerType)
        : 'manual') as AutomationTriggerType;
      const triggerConfig =
        payload.triggerConfig && typeof payload.triggerConfig === 'object'
          ? (payload.triggerConfig as AutomationTriggerConfig)
          : {};
      const steps = normalizeSteps(payload.steps);
      const enabled = payload.enabled !== false;
      const requireHmac = Boolean(triggerConfig.requireHmac ?? payload.requireHmac ?? false);
      const flowId = `aflow_${randomUUID().slice(0, 12)}`;

      let plainWebhookToken: string | undefined;
      let tokenHash: string | null = null;
      let tokenPreview: string | null = null;
      if (triggerType === 'webhook') {
        plainWebhookToken = `nlhook_${generateSecureToken(24)}`;
        tokenHash = sha256Hex(plainWebhookToken);
        tokenPreview = `${plainWebhookToken.slice(0, 12)}...${plainWebhookToken.slice(-4)}`;
        await ctx.secrets.set(`webhook_secret:${flowId}`, plainWebhookToken);
      }

      const rows = await ctx.db.query<FlowRow>(
        `INSERT INTO automation_flows
          (id, workspace_id, name, description, enabled, trigger_type, trigger_config_json, steps_json,
           webhook_token_hash, webhook_token_preview, require_hmac,
           created_by_id, created_by_name, created_by_roles_json, created_by_perms_json)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         RETURNING *`,
        [
          flowId,
          principal.workspaceId,
          name.slice(0, 80),
          description.slice(0, 400),
          enabled,
          triggerType,
          JSON.stringify(triggerConfig),
          JSON.stringify(steps),
          tokenHash,
          tokenPreview,
          requireHmac,
          principal.id,
          principal.displayName,
          JSON.stringify(principal.roles),
          JSON.stringify(principal.permissions),
        ]
      );
      const flow = rowToFlow(rows[0]!);

      if (flow.triggerType === 'schedule') {
        registerScheduleHandlerForFlow(flow.id);
        await syncFlowSchedule(flow);
      }

      await ctx.security.audit({
        principal,
        action: 'automation.flow.create',
        resource: flow.id,
        decision: 'allow',
        metadata: { name: flow.name, triggerType: flow.triggerType, stepCount: flow.steps.length },
      });

      return {
        flow,
        webhookToken: plainWebhookToken,
        webhookPath: plainWebhookToken ? `/api/automation/hooks/${plainWebhookToken}` : undefined,
      };
    });

    ctx.actions.register('update_flow', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.manage');
      const flowId = String(payload.flowId ?? '').trim();
      const existingRows = await ctx.db.query<FlowRow>(
        `SELECT * FROM automation_flows WHERE id = $1 AND workspace_id = $2`,
        [flowId, principal.workspaceId]
      );
      const existing = existingRows[0];
      if (!existing) throw new Error('自动化流不存在');

      const name =
        payload.name !== undefined ? String(payload.name).trim().slice(0, 80) : existing.name;
      if (!name) throw new Error('自动化流名称不能为空');
      const description =
        payload.description !== undefined
          ? String(payload.description).trim().slice(0, 400)
          : existing.description;
      const enabled = payload.enabled !== undefined ? Boolean(payload.enabled) : existing.enabled;
      const triggerType = (payload.triggerType !== undefined
        ? String(payload.triggerType)
        : existing.trigger_type) as AutomationTriggerType;
      const triggerConfig =
        payload.triggerConfig && typeof payload.triggerConfig === 'object'
          ? (payload.triggerConfig as AutomationTriggerConfig)
          : safeJsonParse<AutomationTriggerConfig>(existing.trigger_config_json, {});
      const steps =
        payload.steps !== undefined
          ? normalizeSteps(payload.steps)
          : safeJsonParse<AutomationStep[]>(existing.steps_json, []);
      const requireHmac =
        payload.requireHmac !== undefined
          ? Boolean(payload.requireHmac)
          : Boolean(triggerConfig.requireHmac ?? existing.require_hmac);

      let tokenHash = existing.webhook_token_hash;
      let tokenPreview = existing.webhook_token_preview;
      let plainWebhookToken: string | undefined;
      if (triggerType === 'webhook' && !tokenHash) {
        plainWebhookToken = `nlhook_${generateSecureToken(24)}`;
        tokenHash = sha256Hex(plainWebhookToken);
        tokenPreview = `${plainWebhookToken.slice(0, 12)}...${plainWebhookToken.slice(-4)}`;
        await ctx.secrets.set(`webhook_secret:${flowId}`, plainWebhookToken);
      }

      const rows = await ctx.db.query<FlowRow>(
        `UPDATE automation_flows
         SET name = $1, description = $2, enabled = $3, trigger_type = $4,
             trigger_config_json = $5, steps_json = $6, webhook_token_hash = $7,
             webhook_token_preview = $8, require_hmac = $9, updated_at = NOW()
         WHERE id = $10 AND workspace_id = $11
         RETURNING *`,
        [
          name,
          description,
          enabled,
          triggerType,
          JSON.stringify(triggerConfig),
          JSON.stringify(steps),
          tokenHash,
          tokenPreview,
          requireHmac,
          flowId,
          principal.workspaceId,
        ]
      );
      const flow = rowToFlow(rows[0]!);
      if (flow.triggerType === 'schedule') {
        registerScheduleHandlerForFlow(flow.id);
      }
      await syncFlowSchedule(flow);

      return {
        flow,
        webhookToken: plainWebhookToken,
        webhookPath: plainWebhookToken ? `/api/automation/hooks/${plainWebhookToken}` : undefined,
      };
    });

    ctx.actions.register('toggle_flow', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.manage');
      const flowId = String(payload.flowId ?? '').trim();
      const enabled = Boolean(payload.enabled);
      const rows = await ctx.db.query<FlowRow>(
        `UPDATE automation_flows SET enabled = $1, updated_at = NOW()
         WHERE id = $2 AND workspace_id = $3 RETURNING *`,
        [enabled, flowId, principal.workspaceId]
      );
      if (!rows[0]) throw new Error('自动化流不存在');
      const flow = rowToFlow(rows[0]);
      if (flow.triggerType === 'schedule') {
        registerScheduleHandlerForFlow(flow.id);
      }
      await syncFlowSchedule(flow);
      return { flow };
    });

    ctx.actions.register('rotate_webhook_token', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.manage');
      const flowId = String(payload.flowId ?? '').trim();
      const plainWebhookToken = `nlhook_${generateSecureToken(24)}`;
      const tokenHash = sha256Hex(plainWebhookToken);
      const tokenPreview = `${plainWebhookToken.slice(0, 12)}...${plainWebhookToken.slice(-4)}`;
      const rows = await ctx.db.query<FlowRow>(
        `UPDATE automation_flows
         SET webhook_token_hash = $1, webhook_token_preview = $2, updated_at = NOW()
         WHERE id = $3 AND workspace_id = $4 RETURNING *`,
        [tokenHash, tokenPreview, flowId, principal.workspaceId]
      );
      if (!rows[0]) throw new Error('自动化流不存在');
      await ctx.secrets.set(`webhook_secret:${flowId}`, plainWebhookToken);
      return {
        flow: rowToFlow(rows[0]),
        webhookToken: plainWebhookToken,
        webhookPath: `/api/automation/hooks/${plainWebhookToken}`,
      };
    });

    ctx.actions.register('delete_flow', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.manage');
      const flowId = String(payload.flowId ?? '').trim();
      await ctx.scheduler.cancel(jobKeyForFlow(flowId), principal.workspaceId).catch(() => {});
      await ctx.db.query(
        `DELETE FROM automation_kv WHERE workspace_id = $1 AND flow_id = $2`,
        [principal.workspaceId, flowId]
      );
      await ctx.db.query(
        `DELETE FROM automation_runs WHERE workspace_id = $1 AND flow_id = $2`,
        [principal.workspaceId, flowId]
      );
      await ctx.db.query(
        `DELETE FROM automation_flows WHERE id = $1 AND workspace_id = $2`,
        [flowId, principal.workspaceId]
      );
      await ctx.secrets.delete(`webhook_secret:${flowId}`).catch(() => {});
      return { ok: true };
    });

    ctx.actions.register('run_flow', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.manage');
      const flowId = String(payload.flowId ?? '').trim();
      const dryRun = Boolean(payload.dryRun);
      const rows = await ctx.db.query<FlowRow>(
        `SELECT * FROM automation_flows WHERE id = $1 AND workspace_id = $2`,
        [flowId, principal.workspaceId]
      );
      if (!rows[0]) throw new Error('自动化流不存在');
      const flow = rowToFlow(rows[0]);
      const triggerPayload =
        payload.payload && typeof payload.payload === 'object'
          ? (payload.payload as Record<string, unknown>)
          : flow.triggerConfig.samplePayload ?? {};

      const run = await executeFlowPipeline({
        flow,
        principal,
        triggerSource: dryRun ? 'dry_run' : 'manual',
        triggerPayload,
        dryRun,
      });
      return { run };
    });

    ctx.actions.register('respond_approval', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.manage');
      const runId = String(payload.runId ?? '').trim();
      const decision = payload.decision === 'approve' ? 'approve' : 'reject';

      const runRows = await ctx.db.query<RunRow>(
        `SELECT * FROM automation_runs WHERE id = $1 AND workspace_id = $2`,
        [runId, principal.workspaceId]
      );
      const runRow = runRows[0];
      if (!runRow) throw new Error('自动化运行记录不存在');
      if (runRow.status !== 'waiting_approval' || runRow.pending_step_index === null) {
        throw new Error('该自动化任务不在等待人工确认状态');
      }

      const flowRows = await ctx.db.query<FlowRow>(
        `SELECT * FROM automation_flows WHERE id = $1 AND workspace_id = $2`,
        [runRow.flow_id, principal.workspaceId]
      );
      if (!flowRows[0]) throw new Error('关联的自动化流已被删除');
      const flow = rowToFlow(flowRows[0]);
      const existingRun = rowToRun(runRow);
      const gateLog = existingRun.stepLogs[runRow.pending_step_index];
      const gateOutput = (gateLog?.output ?? {}) as {
        title?: string;
        summary?: string;
        cardId?: string;
      };

      const updateImCard = async (cardStatus: 'approved' | 'rejected') => {
        if (!existingRun.pendingCardId) return;
        const im = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        if (!im) return;
        await im
          .updateInteractiveCard({
            cardId: existingRun.pendingCardId,
            card: buildApprovalCard({
              runId: existingRun.id,
              cardId: existingRun.pendingCardId,
              flowName: flow.name,
              title: gateOutput.title ?? `人工确认：${flow.name}`,
              summary: gateOutput.summary ?? '',
              status: cardStatus,
              deciderName: principal.displayName,
            }),
          })
          .catch(() => {});
      };

      if (decision === 'reject') {
        if (gateLog) {
          gateLog.status = 'failed';
          gateLog.error = `由 ${principal.displayName} 拒绝继续执行`;
        }
        const upd = await ctx.db.query<RunRow>(
          `UPDATE automation_runs
           SET status = 'rejected', step_logs_json = $1, error_message = $2,
               pending_step_index = NULL, finished_at = NOW()
           WHERE id = $3 AND workspace_id = $4 RETURNING *`,
          [
            JSON.stringify(existingRun.stepLogs),
            `由 ${principal.displayName} 拒绝终止`,
            runId,
            principal.workspaceId,
          ]
        );
        await updateImCard('rejected');
        return { run: rowToRun(upd[0]!) };
      }

      if (gateLog) {
        gateLog.status = 'ok';
        gateLog.output = {
          ...(gateOutput ?? {}),
          approvedBy: principal.displayName,
          approvedAt: new Date().toISOString(),
        };
      }
      await updateImCard('approved');

      const resumed = await executeFlowPipeline({
        flow,
        principal,
        triggerSource: 'approval_resume',
        triggerPayload: existingRun.triggerPayload,
        existingRun,
        startStepIndex: runRow.pending_step_index + 1,
      });
      return { run: resumed };
    });

    ctx.actions.register('list_runs', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.read');
      const flowId = payload.flowId ? String(payload.flowId).trim() : '';
      const limit = Math.min(80, Math.max(1, Number(payload.limit ?? 30) || 30));
      const rows = flowId
        ? await ctx.db.query<RunRow>(
            `SELECT * FROM automation_runs
             WHERE workspace_id = $1 AND flow_id = $2
             ORDER BY started_at DESC LIMIT $3`,
            [principal.workspaceId, flowId, limit]
          )
        : await ctx.db.query<RunRow>(
            `SELECT * FROM automation_runs
             WHERE workspace_id = $1
             ORDER BY started_at DESC LIMIT $2`,
            [principal.workspaceId, limit]
          );
      return { runs: rows.map(rowToRun) };
    });

    ctx.actions.register('clear_flow_state', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.manage');
      const flowId = String(payload.flowId ?? '').trim();
      await ctx.db.query(
        `DELETE FROM automation_kv WHERE workspace_id = $1 AND flow_id = $2`,
        [principal.workspaceId, flowId]
      );
      return { ok: true };
    });

    ctx.actions.register('test_script', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.manage');
      const code = String(payload.code ?? '');
      const sampleInput =
        payload.sampleInput && typeof payload.sampleInput === 'object'
          ? (payload.sampleInput as Record<string, unknown>)
          : {};
      const res = runSandboxedTransform({
        code,
        scope: {
          trigger: sampleInput,
          steps: {},
          prev: sampleInput,
          workspaceId: principal.workspaceId,
          flowId: 'preview',
          flowName: 'Script Preview',
          now: new Date().toISOString(),
        },
        initialState: {},
        timeoutMs: 1500,
      });
      return { ok: true, output: res.output, logs: res.logs, nextState: res.nextState };
    });

    ctx.actions.register('generate_flow_from_prompt', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.manage');
      const prompt = String(payload.prompt ?? '').trim();
      if (!prompt) throw new Error('请描述你想自动化的业务场景或数据处理逻辑');
      const modelId = typeof payload.modelId === 'string' && payload.modelId.trim() ? payload.modelId.trim() : undefined;
      const composerOptions: AutomationComposerOptions = {
        useSandbox: payload.useSandbox !== false,
        useKnowledgeBase: Boolean(payload.useKnowledgeBase),
        skills: Array.isArray(payload.skills)
          ? payload.skills.map((s) => String(s)).filter(Boolean)
          : undefined,
        channelId: typeof payload.channelId === 'string' && payload.channelId.trim() ? payload.channelId.trim() : undefined,
        triggerOverride:
          typeof payload.triggerOverride === 'string' &&
          ['manual', 'schedule', 'domain_event', 'webhook'].includes(payload.triggerOverride)
            ? (payload.triggerOverride as AutomationTriggerType)
            : undefined,
        modelId,
        timezoneOffsetMinutes:
          typeof payload.timezoneOffsetMinutes === 'number' && Number.isFinite(payload.timezoneOffsetMinutes)
            ? payload.timezoneOffsetMinutes
            : 480,
      };
      const autoCreate = Boolean(payload.autoCreate);

      const heuristic = buildHeuristicFlowFromPrompt(prompt, composerOptions);
      let generated: {
        name: string;
        description: string;
        triggerType: AutomationTriggerType;
        triggerConfig: Record<string, unknown>;
        steps: AutomationStep[];
      } = {
        name: heuristic.name,
        description: heuristic.description,
        triggerType: heuristic.triggerType,
        triggerConfig: heuristic.triggerConfig,
        steps: heuristic.steps,
      };
      let usedAiModel = 'heuristic-planner';

      const aiCap = ctx.capabilities.get<AiGatewayCapabilityV1>('cap:ai-gateway/v1');
      if (aiCap) {
        const models = aiCap.listModels();
        const picked = modelId
          ? models.find((m) => m.id === modelId)
          : models.find((m) => m.isDefault) ?? models[0];
        if (picked && picked.provider !== 'mock-demo') {
          try {
            const scheduleHint = heuristic.parsedSchedule
              ? `用户已指定定时规则：${heuristic.parsedSchedule.labelZh}（推荐 UTC Cron: "${heuristic.parsedSchedule.cronExpr}"）`
              : '';
            const sys = `你是 NebulaLoom 组织自动化工作流架构师。请根据用户需求返回一个严格的 JSON 对象（不要额外解释，仅输出 JSON），结构如下：
{
  "name": "简短中文名称",
  "description": "一句话说明",
  "triggerType": "manual" | "schedule" | "domain_event" | "webhook",
  "triggerConfig": { "cronExpr"?: "0 1 * * 1-5", "scheduleLabel"?: "工作日 09:00", "eventPattern"?: "tasks.task.*", "samplePayload"?: {} },
  "steps": [
    {
      "id": "step_id_snake_case",
      "name": "步骤中文名",
      "kind": "condition" | "script" | "ai_process" | "plugin_action" | "http_request" | "approval_gate" | "emit_event",
      "config": {}
    }
  ]
}
规则：
- ${scheduleHint || '如果用户描述了定时任务，请设置 triggerType="schedule" 及 UTC 5 段 cronExpr 与 scheduleLabel。'}
- script 节点的 config.code 必须定义同步函数 function run({ trigger, steps, prev, state, utils }) { ... return {...}; }，禁止使用 process/require/fetch/async。
- plugin_action 支持的 preset 与严格字段规范：
  * "im.send_message": { "preset": "im.send_message", "channelId": "chn_general", "text": "{{steps.<ai_step_id>.output.text}}" }（正文必须用 text 字段）
  * "im.send_card": { "preset": "im.send_card", "channelId": "chn_general", "title": "标题", "summary": "{{steps.<ai_step_id>.output.text}}" }
  * "docs.create_document": { "preset": "docs.create_document", "title": "文档标题", "contentMarkdown": "{{steps.<ai_step_id>.output.text}}" }
  * "docs.search_documents": { "preset": "docs.search_documents", "query": "关键词", "limit": 10 }
  * "tasks.list_tasks": { "preset": "tasks.list_tasks", "status": "todo", "limit": 50 }
  * "tasks.create_task": { "preset": "tasks.create_task", "title": "任务标题", "description": "详情", "priority": "medium" }
- ai_process 节点输出格式为 { "text": "...", "modelId": "..." }，后续节点引用 AI 输出请使用 {{steps.<id>.output.text}} 或 {{prev.text}}。
- ${composerOptions.useKnowledgeBase ? '用户已勾选「企业知识库」，请包含 docs.search_documents 或 docs.create_document 步骤。' : ''}
- ${composerOptions.channelId ? `推送群消息请使用 channelId: "${composerOptions.channelId}"。` : ''}
- ${modelId ? `ai_process 节点请设置 modelId: "${modelId}"。` : ''}
- 可用模板插值 {{trigger.xxx}}、{{steps.<id>.output.xxx}}、{{prev.text}}。`;
            const res = await aiCap.completeText({
              modelId: picked.id,
              systemPrompt: sys,
              userPrompt: prompt,
              maxTokens: 2000,
            });
            const jsonMatch = res.text.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
              const parsed = JSON.parse(jsonMatch[0]) as {
                name?: string;
                description?: string;
                triggerType?: AutomationTriggerType;
                triggerConfig?: Record<string, unknown>;
                steps?: unknown[];
              };
              const validSteps = normalizeSteps(parsed.steps ?? []);
              if (parsed.name && validSteps.length > 0) {
                const resolvedTrigger = (
                  composerOptions.triggerOverride ??
                  (['manual', 'schedule', 'domain_event', 'webhook'].includes(
                    String(parsed.triggerType ?? '')
                  )
                    ? parsed.triggerType
                    : generated.triggerType)
                ) as AutomationTriggerType;
                const mergedTriggerConfig: Record<string, unknown> =
                  parsed.triggerConfig && typeof parsed.triggerConfig === 'object'
                    ? { ...generated.triggerConfig, ...parsed.triggerConfig }
                    : { ...generated.triggerConfig };
                if (resolvedTrigger === 'schedule' && typeof mergedTriggerConfig.cronExpr === 'string') {
                  if (!mergedTriggerConfig.scheduleLabel) {
                    mergedTriggerConfig.scheduleLabel = describeCronHuman(
                      mergedTriggerConfig.cronExpr,
                      composerOptions.timezoneOffsetMinutes ?? 480
                    ).zh;
                  }
                }
                generated = {
                  name: String(parsed.name).slice(0, 80),
                  description: String(parsed.description ?? prompt).slice(0, 400),
                  triggerType: resolvedTrigger,
                  triggerConfig: mergedTriggerConfig,
                  steps: validSteps.map((st) =>
                    st.kind === 'ai_process' && modelId && !st.config.modelId
                      ? { ...st, config: { ...st.config, modelId } }
                      : st
                  ),
                };
                usedAiModel = `${picked.name} (${picked.model})`;
              }
            }
          } catch {
            // Fall back cleanly to deterministic heuristic planner
          }
        }
      }

      const finalSchedule =
        generated.triggerType === 'schedule' && typeof generated.triggerConfig.cronExpr === 'string'
          ? {
              detected: true,
              cronExpr: generated.triggerConfig.cronExpr,
              ...describeCronHuman(
                generated.triggerConfig.cronExpr,
                composerOptions.timezoneOffsetMinutes ?? 480
              ),
            }
          : undefined;

      if (autoCreate) {
        const flowId = `aflow_${randomUUID().slice(0, 12)}`;
        const requireHmac = Boolean(generated.triggerConfig.requireHmac ?? false);
        let plainWebhookToken: string | undefined;
        let tokenHash: string | null = null;
        let tokenPreview: string | null = null;
        if (generated.triggerType === 'webhook') {
          plainWebhookToken = `nlhook_${generateSecureToken(24)}`;
          tokenHash = sha256Hex(plainWebhookToken);
          tokenPreview = `${plainWebhookToken.slice(0, 12)}...${plainWebhookToken.slice(-4)}`;
          await ctx.secrets.set(`webhook_secret:${flowId}`, plainWebhookToken);
        }
        const rows = await ctx.db.query<FlowRow>(
          `INSERT INTO automation_flows
            (id, workspace_id, name, description, enabled, trigger_type, trigger_config_json, steps_json,
             webhook_token_hash, webhook_token_preview, require_hmac,
             created_by_id, created_by_name, created_by_roles_json, created_by_perms_json)
           VALUES ($1, $2, $3, $4, true, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
           RETURNING *`,
          [
            flowId,
            principal.workspaceId,
            generated.name.slice(0, 80),
            generated.description.slice(0, 400),
            generated.triggerType,
            JSON.stringify(generated.triggerConfig),
            JSON.stringify(generated.steps),
            tokenHash,
            tokenPreview,
            requireHmac,
            principal.id,
            principal.displayName,
            JSON.stringify(principal.roles),
            JSON.stringify(principal.permissions),
          ]
        );
        const createdFlow = rowToFlow(rows[0]!);
        if (createdFlow.triggerType === 'schedule') {
          registerScheduleHandlerForFlow(createdFlow.id);
          await syncFlowSchedule(createdFlow);
        }
        await ctx.security.audit({
          principal,
          action: 'automation.flow.create',
          resource: createdFlow.id,
          decision: 'allow',
          metadata: {
            name: createdFlow.name,
            triggerType: createdFlow.triggerType,
            generatedBy: usedAiModel,
            viaComposer: true,
          },
        });
        return {
          flow: createdFlow,
          draft: generated,
          generatedBy: usedAiModel,
          parsedSchedule: finalSchedule,
          webhookPath: plainWebhookToken ? `/api/automation/hooks/${plainWebhookToken}` : undefined,
        };
      }

      return { draft: generated, generatedBy: usedAiModel, parsedSchedule: finalSchedule };
    });

    // ==================== Capability SPI (`cap:automation/v1`) ====================

    const automationCapability: AutomationCapabilityV1 = {
      handleWebhookTrigger: async (req) => {
        const tokenHash = sha256Hex(req.token);
        const rows = await ctx.db.query<FlowRow>(
          `SELECT * FROM automation_flows WHERE webhook_token_hash = $1 AND trigger_type = 'webhook'`,
          [tokenHash]
        );
        const row = rows[0];
        if (!row) {
          const err = new Error('无效的自动化 Webhook Token') as Error & { statusCode?: number };
          err.statusCode = 404;
          throw err;
        }
        if (!row.enabled) {
          const err = new Error('该自动化流已停用') as Error & { statusCode?: number };
          err.statusCode = 403;
          throw err;
        }
        if (row.require_hmac) {
          const secret = (await ctx.secrets.get(`webhook_secret:${row.id}`)) ?? req.token;
          const sig = String(req.signatureHeader ?? '').trim();
          const ts = String(req.timestampHeader ?? '').trim();
          const base = ts ? `${ts}.${req.rawBody}` : req.rawBody;
          const expected = `sha256=${createHmac('sha256', secret).update(base).digest('hex')}`;
          const valid =
            sig.length === expected.length &&
            timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
          if (!valid) {
            const err = new Error('HMAC-SHA256 签名校验失败') as Error & { statusCode?: number };
            err.statusCode = 401;
            throw err;
          }
        }

        const flow = rowToFlow(row);
        const principal = resolveFlowCreatorPrincipal(row);
        const run = await executeFlowPipeline({
          flow,
          principal,
          triggerSource: 'webhook',
          triggerPayload: req.body,
        });
        return {
          ok: run.status !== 'failed',
          flowId: flow.id,
          flowName: flow.name,
          runId: run.id,
          status: run.status,
          output: run.finalOutput,
        };
      },

      triggerFlow: async (input) => {
        const rows = await ctx.db.query<FlowRow>(
          `SELECT * FROM automation_flows WHERE id = $1 AND workspace_id = $2`,
          [input.flowId, input.workspaceId]
        );
        if (!rows[0]) throw new Error('自动化流不存在');
        const flow = rowToFlow(rows[0]);
        const principal = resolveFlowCreatorPrincipal(rows[0]);
        const run = await executeFlowPipeline({
          flow,
          principal: {
            ...principal,
            id: input.actorId || principal.id,
            displayName: input.actorName || principal.displayName,
          },
          triggerSource: 'ai_tool',
          triggerPayload: input.payload ?? flow.triggerConfig.samplePayload ?? {},
        });
        return { runId: run.id, status: run.status, output: run.finalOutput };
      },
    };

    ctx.capabilities.register('cap:automation/v1', automationCapability, {
      priority: 100,
      providerKey: 'official.automation',
    });

    // Protocol v2 Entity Preview Resolver
    ctx.entities.registerPreviewResolver('flow', async (flowId, { workspaceId, principal }) => {
      if (!ctx.security.checkPermission(principal, 'automation.flow.read').allowed) return null;
      const rows = await ctx.db.query<FlowRow>(
        `SELECT * FROM automation_flows WHERE id = $1 AND workspace_id = $2`,
        [flowId, workspaceId]
      );
      const r = rows[0];
      if (!r) return null;
      return {
        title: r.name,
        subtitle: r.description || `${r.trigger_type} · 已执行 ${r.run_count} 次`,
        badge: r.enabled ? '自动化运行中' : '已暂停',
        icon: '⚡',
        route: '/automation',
        updatedAt: toIso(r.updated_at) ?? undefined,
      };
    });

    // ==================== AI Tools ====================

    ctx.tools.register('list_automation_flows', async (_args, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.read');
      const rows = await ctx.db.query<FlowRow>(
        `SELECT * FROM automation_flows WHERE workspace_id = $1 ORDER BY updated_at DESC`,
        [principal.workspaceId]
      );
      return {
        flows: rows.map((r) => ({
          id: r.id,
          name: r.name,
          description: r.description,
          enabled: r.enabled,
          triggerType: r.trigger_type,
          runCount: r.run_count,
          lastStatus: r.last_status,
        })),
      };
    });

    ctx.tools.register('run_automation_flow', async (args, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.manage');
      const flowId = String(args.flowId ?? '').trim();
      const rows = await ctx.db.query<FlowRow>(
        `SELECT * FROM automation_flows WHERE id = $1 AND workspace_id = $2`,
        [flowId, principal.workspaceId]
      );
      if (!rows[0]) throw new Error(`未找到自动化流 "${flowId}"`);
      const flow = rowToFlow(rows[0]);
      const run = await executeFlowPipeline({
        flow,
        principal,
        triggerSource: 'ai_tool',
        triggerPayload:
          args.payload && typeof args.payload === 'object'
            ? (args.payload as Record<string, unknown>)
            : flow.triggerConfig.samplePayload ?? {},
      });
      return { runId: run.id, status: run.status, output: run.finalOutput, error: run.errorMessage };
    });

    ctx.tools.register('generate_automation_flow', async (args, { principal }) => {
      ctx.security.assertPermission(principal, 'automation.flow.manage');
      const prompt = String(args.prompt ?? '').trim();
      if (!prompt) throw new Error('prompt is required');
      const draft = buildHeuristicFlowFromPrompt(prompt);
      if (args.autoSave === false) {
        return { saved: false, draft };
      }
      const created = await ctx.actions.invoke<{ flow: AutomationFlow }>(
        'official.automation',
        'create_flow',
        { ...draft, enabled: true },
        principal
      );
      return { saved: true, flow: created.flow };
    });
  },
});
