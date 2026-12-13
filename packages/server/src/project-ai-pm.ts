import { randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import type { Principal } from '@nebulaloom/protocol';
import type { NebulaLoomKernel } from '@nebulaloom/kernel';
import {
  computeCanonicalArgsHash,
  createCorrelationId,
  type ModelGateway,
} from '@nebulaloom/harness';
import type { ProjectAiPolicy, ProjectAiResourceScope } from './project-spaces.js';
import {
  compensateAiPmProposal,
  executeAndVerifyAiPmProposal,
  type AiPmProposalStatus,
  type ApprovedProposalPlan,
} from './project-ai-pm-executor.js';

export type AiPmProposalKind = 'create_tasks' | 'post_digest' | 'followup_reminder';
export type AiPmCadence = 'off' | 'every_6h' | 'daily' | 'weekly';
export type AiPmScheduleMode = 'propose_only' | 'post_digest';

export interface ProjectAiPmDeps {
  kernel: NebulaLoomKernel;
  modelGateway: ModelGateway;
  requirePrincipal: (
    c: Context,
    opts?: { allowMustChangePassword?: boolean }
  ) => Promise<Principal>;
  handleError: (c: Context, err: unknown) => Response;
}

interface ProjectRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  status: string;
  channel_id: string | null;
  ai_policy_json: string;
  policy_revision?: number | string | null;
  expires_at?: string | Date | null;
}

interface ProjectMemberRow extends Record<string, unknown> {
  project_id: string;
  user_id: string;
  role: string;
  member_kind: string;
  display_name: string;
  handle: string;
  status: string;
}

interface ProjectResourceRow extends Record<string, unknown> {
  id: string;
  project_id: string;
  resource_type: string;
  resource_id: string;
  title: string;
  meta_json: string;
  revoked: boolean;
}

interface ProposalRow extends Record<string, unknown> {
  id: string;
  project_id: string;
  workspace_id: string;
  kind: string;
  title: string;
  summary: string;
  payload_json: string;
  boundary_json: string;
  status: string;
  correlation_id?: string | null;
  policy_revision_snapshot?: number | string | null;
  args_hash?: string | null;
  impact_preview_json?: string | null;
  verification_status?: string | null;
  verification_detail?: string | null;
  compensated_at?: string | Date | null;
  compensation_result_json?: string | null;
  approved_plan_json?: string | null;
  approved_expected_count?: number | string | null;
  execution_token?: string | null;
  execution_epoch?: number | string | null;
  execution_lease_expires_at?: string | Date | null;
  created_by: string;
  created_by_name: string;
  reviewed_by: string | null;
  reviewed_by_name: string | null;
  review_note: string | null;
  execution_result_json: string | null;
  created_at: string | Date;
  reviewed_at: string | Date | null;
}

interface ScheduleRow extends Record<string, unknown> {
  project_id: string;
  enabled: boolean;
  cadence: string;
  mode: string;
  last_run_at: string | Date | null;
  next_run_at: string | Date | null;
  updated_by: string;
  updated_at: string | Date;
}

export interface DraftTaskItem {
  title: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  assigneeId?: string;
  assigneeName?: string;
  dueDate?: string;
}

export interface ProposalPayload {
  tasks?: DraftTaskItem[];
  messageText?: string;
}

const DEFAULT_AI_POLICY: ProjectAiPolicy = {
  enabled: true,
  allowExternalMembers: true,
  allowedResourceTypes: ['chat', 'docs', 'tasks', 'meetings'],
};

function toIso(val: string | Date | null | undefined): string | null {
  if (!val) return null;
  return typeof val === 'string' ? val : val.toISOString();
}

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeAiPolicy(raw: unknown): ProjectAiPolicy {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Partial<ProjectAiPolicy>;
  const allowed: ProjectAiResourceScope[] = Array.isArray(obj.allowedResourceTypes)
    ? Array.from(
        new Set(
          obj.allowedResourceTypes.filter(
            (x): x is ProjectAiResourceScope =>
              x === 'chat' || x === 'docs' || x === 'tasks' || x === 'meetings'
          )
        )
      )
    : [...DEFAULT_AI_POLICY.allowedResourceTypes];
  return {
    enabled: obj.enabled !== undefined ? Boolean(obj.enabled) : true,
    allowExternalMembers: obj.allowExternalMembers !== undefined ? Boolean(obj.allowExternalMembers) : true,
    allowedResourceTypes: allowed,
  };
}

function cadenceToMs(cadence: AiPmCadence): number {
  if (cadence === 'every_6h') return 6 * 3600_000;
  if (cadence === 'weekly') return 7 * 24 * 3600_000;
  if (cadence === 'daily') return 24 * 3600_000;
  return 0;
}

function normalizeCadence(raw: unknown): AiPmCadence {
  const s = String(raw ?? 'off').trim().toLowerCase();
  if (s === 'every_6h' || s === 'daily' || s === 'weekly') return s;
  return 'off';
}

function normalizeMode(raw: unknown): AiPmScheduleMode {
  return String(raw ?? 'propose_only').trim().toLowerCase() === 'post_digest'
    ? 'post_digest'
    : 'propose_only';
}

function canManage(role: string): boolean {
  return role === 'owner' || role === 'manager';
}

function canEdit(role: string): boolean {
  return role === 'owner' || role === 'manager' || role === 'collaborator';
}

/**
 * Registers NebulaLoom v2.2.0 AI Project Manager, Periodic Follow-up &
 * Human-in-the-Loop (HITL) Approved Execution routes.
 *
 * Security invariants:
 * 1. Strictly enforces project `aiPolicy` (enabled, allowExternalMembers, allowedResourceTypes).
 * 2. AI proposals NEVER mutate tasks or post to chat until an authorized human member explicitly approves.
 * 3. Atomic single-use approval (`WHERE status = 'pending'`) prevents concurrent double execution.
 * 4. Every task assignee is strictly validated against active project members (never leaks or assigns outside project).
 */
export async function registerProjectAiPmRoutes(
  app: Hono,
  deps: ProjectAiPmDeps
): Promise<void> {
  const { kernel, modelGateway, requirePrincipal, handleError } = deps;
  const db = kernel.db.backend;

  await db.coreExec(`
    CREATE TABLE IF NOT EXISTS core_project_ai_proposals (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL DEFAULT '{}',
      boundary_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending',
      correlation_id TEXT NOT NULL DEFAULT '',
      policy_revision_snapshot INTEGER NOT NULL DEFAULT 1,
      args_hash TEXT NOT NULL DEFAULT '',
      impact_preview_json TEXT NOT NULL DEFAULT '{}',
      verification_status TEXT,
      verification_detail TEXT,
      compensated_at TIMESTAMPTZ,
      compensation_result_json TEXT,
      created_by TEXT NOT NULL,
      created_by_name TEXT NOT NULL DEFAULT '',
      reviewed_by TEXT,
      reviewed_by_name TEXT,
      review_note TEXT,
      execution_result_json TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reviewed_at TIMESTAMPTZ
    );
    ALTER TABLE core_project_ai_proposals ADD COLUMN IF NOT EXISTS correlation_id TEXT NOT NULL DEFAULT '';
    ALTER TABLE core_project_ai_proposals ADD COLUMN IF NOT EXISTS policy_revision_snapshot INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE core_project_ai_proposals ADD COLUMN IF NOT EXISTS args_hash TEXT NOT NULL DEFAULT '';
    ALTER TABLE core_project_ai_proposals ADD COLUMN IF NOT EXISTS impact_preview_json TEXT NOT NULL DEFAULT '{}';
    ALTER TABLE core_project_ai_proposals ADD COLUMN IF NOT EXISTS verification_status TEXT;
    ALTER TABLE core_project_ai_proposals ADD COLUMN IF NOT EXISTS verification_detail TEXT;
    ALTER TABLE core_project_ai_proposals ADD COLUMN IF NOT EXISTS compensated_at TIMESTAMPTZ;
    ALTER TABLE core_project_ai_proposals ADD COLUMN IF NOT EXISTS compensation_result_json TEXT;
    ALTER TABLE core_project_ai_proposals ADD COLUMN IF NOT EXISTS approved_plan_json TEXT;
    ALTER TABLE core_project_ai_proposals ADD COLUMN IF NOT EXISTS approved_expected_count INTEGER;
    ALTER TABLE core_project_ai_proposals ADD COLUMN IF NOT EXISTS execution_token TEXT;
    ALTER TABLE core_project_ai_proposals ADD COLUMN IF NOT EXISTS execution_epoch BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE core_project_ai_proposals ADD COLUMN IF NOT EXISTS execution_lease_expires_at TIMESTAMPTZ;
    ALTER TABLE core_project_ai_proposals ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;
    CREATE INDEX IF NOT EXISTS idx_core_project_ai_prop_proj ON core_project_ai_proposals (project_id, status, created_at DESC);

    CREATE TABLE IF NOT EXISTS core_project_ai_proposal_items (
      id TEXT PRIMARY KEY,
      proposal_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      item_index INTEGER NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      item_kind TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending',
      target_resource_type TEXT,
      target_resource_id TEXT,
      initial_snapshot_json TEXT,
      last_error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (proposal_id, item_index)
    );
    CREATE INDEX IF NOT EXISTS idx_core_project_ai_items_prop
      ON core_project_ai_proposal_items (proposal_id, item_index ASC);

    CREATE TABLE IF NOT EXISTS core_project_ai_schedules (
      project_id TEXT PRIMARY KEY,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      cadence TEXT NOT NULL DEFAULT 'off',
      mode TEXT NOT NULL DEFAULT 'propose_only',
      last_run_at TIMESTAMPTZ,
      next_run_at TIMESTAMPTZ,
      updated_by TEXT NOT NULL DEFAULT 'system',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const makeSysAdmin = (workspaceId: string, actor?: Principal): Principal => ({
    id: actor?.id || 'system_project_ai_pm',
    workspaceId,
    type: 'user',
    username: actor?.username || 'system',
    displayName: actor?.displayName || 'AI Project Manager',
    roles: ['owner'],
    permissions: ['*'],
    isServerAdmin: true,
  });

  const loadContext = async (projectId: string, principal: Principal) => {
    const [project] = await db.coreQuery<ProjectRow>(
      `SELECT * FROM core_projects WHERE id = $1 LIMIT 1`,
      [projectId]
    );
    if (!project) {
      const err = new Error('项目空间不存在');
      err.name = 'NotFoundError';
      throw err;
    }
    if (project.workspace_id !== principal.workspaceId) {
      const err = new Error('该项目空间属于其他团队工作空间');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    const [member] = await db.coreQuery<ProjectMemberRow>(
      `SELECT * FROM core_project_members WHERE project_id = $1 AND user_id = $2 AND status = 'active' LIMIT 1`,
      [projectId, principal.id]
    );
    if (!member) {
      const err = new Error('你不是该项目的活跃成员，无权访问 AI 项目经理');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    const aiPolicy = normalizeAiPolicy(parseJsonSafe(project.ai_policy_json, DEFAULT_AI_POLICY));
    return { project, member, aiPolicy };
  };

  const isProjectExpired = (project: ProjectRow): boolean => {
    if (!project.expires_at) return false;
    const ms =
      project.expires_at instanceof Date
        ? project.expires_at.getTime()
        : Date.parse(String(project.expires_at));
    return Number.isFinite(ms) && ms <= Date.now();
  };

  const assertAiAllowed = (
    project: ProjectRow,
    member: ProjectMemberRow,
    aiPolicy: ProjectAiPolicy,
    principal: Principal
  ) => {
    if (project.status !== 'active') {
      const err = new Error('项目已归档，AI 项目经理已暂停');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    if (isProjectExpired(project)) {
      const err = new Error('项目已过协作有效期，AI 项目经理已自动暂停');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    if (!aiPolicy.enabled) {
      const err = new Error('该项目已关闭项目 AI 助手');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    if ((principal.isExternal || member.member_kind === 'external_federated') && !aiPolicy.allowExternalMembers) {
      const err = new Error('该项目配置为仅主办团队内部成员可调用 AI 项目经理');
      err.name = 'PermissionDeniedError';
      throw err;
    }
  };

  const buildProposalImpactPreview = (
    project: ProjectRow,
    kind: AiPmProposalKind,
    payload: ProposalPayload,
    policyRevision: number,
    actor: Principal
  ) => {
    const taskCount = Array.isArray(payload.tasks) ? payload.tasks.length : 0;
    const compensable = kind === 'create_tasks';
    return {
      kind,
      projectId: project.id,
      policyRevision,
      targetCount: kind === 'create_tasks' ? taskCount : payload.messageText ? 1 : 0,
      compensable,
      permissionIntersection: [
        `user:${actor.id}`,
        `ws:${project.workspace_id}`,
        `project:${project.id}@rev${policyRevision}`,
        'ai_pm:hitl_approved_execution',
      ],
      summary:
        kind === 'create_tasks'
          ? `批准后将创建 ${taskCount} 条项目待办并绑定至当前项目空间（支持幂等撤销补偿）`
          : '批准后将向本项目专属群聊投递 1 条摘要/跟进消息（消息投递不支持自动撤回补偿）',
    };
  };

  const formatProposal = (r: ProposalRow) => ({
    id: r.id,
    projectId: r.project_id,
    kind: r.kind as AiPmProposalKind,
    title: r.title,
    summary: r.summary,
    payload: parseJsonSafe<ProposalPayload>(r.payload_json, {}),
    boundary: parseJsonSafe<Record<string, unknown>>(r.boundary_json, {}),
    status: r.status as AiPmProposalStatus,
    correlationId: r.correlation_id || '',
    policyRevisionSnapshot: Number(r.policy_revision_snapshot ?? 1) || 1,
    argsHash: r.args_hash || '',
    impactPreview: parseJsonSafe<Record<string, unknown> | null>(r.impact_preview_json, null),
    verificationStatus: (r.verification_status as 'accepted' | 'executed' | 'verified' | 'failed' | 'unknown' | null) ?? null,
    verificationDetail: r.verification_detail ?? null,
    compensatedAt: toIso(r.compensated_at),
    compensationResult: parseJsonSafe<Record<string, unknown> | null>(r.compensation_result_json, null),
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    reviewedBy: r.reviewed_by,
    reviewedByName: r.reviewed_by_name,
    reviewNote: r.review_note,
    executionResult: parseJsonSafe<Record<string, unknown> | null>(r.execution_result_json, null),
    createdAt: toIso(r.created_at)!,
    reviewedAt: toIso(r.reviewed_at),
  });

  const formatSchedule = (projectId: string, r?: ScheduleRow) => ({
    projectId,
    enabled: Boolean(r?.enabled),
    cadence: normalizeCadence(r?.cadence),
    mode: normalizeMode(r?.mode),
    lastRunAt: toIso(r?.last_run_at),
    nextRunAt: toIso(r?.next_run_at),
    updatedBy: r?.updated_by || '',
    updatedAt: toIso(r?.updated_at),
  });

  const computeProjectSnapshot = async (
    project: ProjectRow,
    aiPolicy: ProjectAiPolicy,
    actor?: Principal
  ) => {
    const members = await db.coreQuery<ProjectMemberRow>(
      `SELECT * FROM core_project_members WHERE project_id = $1 AND status = 'active' ORDER BY joined_at ASC`,
      [project.id]
    );
    const resources = await db.coreQuery<ProjectResourceRow>(
      `SELECT * FROM core_project_resources WHERE project_id = $1 AND revoked = FALSE ORDER BY linked_at DESC`,
      [project.id]
    );
    const allowedSet = new Set(aiPolicy.allowedResourceTypes);
    const tasks = resources.filter((r) => r.resource_type === 'task');
    const docs = resources.filter((r) => r.resource_type === 'doc');
    const meetings = resources.filter((r) => r.resource_type === 'meeting');

    let todoCount = 0;
    let inProgressCount = 0;
    let doneCount = 0;
    let unassignedCount = 0;
    const openTaskLines: string[] = [];

    for (const t of tasks) {
      const meta = parseJsonSafe<Record<string, unknown>>(t.meta_json, {});
      const st = String(meta.status || 'todo');
      if (st === 'done') doneCount++;
      else if (st === 'in_progress') inProgressCount++;
      else todoCount++;
      if (st !== 'done') {
        if (!meta.assigneeName) unassignedCount++;
        openTaskLines.push(
          `[${st}] ${t.title}${meta.assigneeName ? ` (@${String(meta.assigneeName)})` : ' (待认领)'}`
        );
      }
    }

    let recentMsgs: Array<{ senderName: string; text: string }> = [];
    if (allowedSet.has('chat') && project.channel_id) {
      const msgRes = await kernel
        .invokeAction<{ messages?: Array<{ senderName?: string; text?: string; textContent?: string }> }>(
          'official.im',
          'list_messages',
          { channelId: project.channel_id, limit: 15 },
          makeSysAdmin(project.workspace_id, actor)
        )
        .catch(() => ({ messages: [] }));
      recentMsgs = (msgRes.messages ?? []).slice(-10).map((m) => ({
        senderName: m.senderName || '成员',
        text: (m.text ?? m.textContent ?? '').slice(0, 240),
      }));
    }

    return {
      members,
      tasks,
      docs,
      meetings,
      recentMsgs,
      healthMetrics: {
        memberCount: members.length,
        externalMemberCount: members.filter((m) => m.member_kind === 'external_federated').length,
        totalTasks: tasks.length,
        todoTasks: todoCount,
        inProgressTasks: inProgressCount,
        doneTasks: doneCount,
        unassignedOpenTasks: unassignedCount,
        docCount: docs.length,
        meetingCount: meetings.length,
      },
      openTaskLines,
    };
  };

  /** Builds a deterministic + LLM-assisted bounded AI PM proposal without side effects */
  const buildBoundedProposal = async (input: {
    project: ProjectRow;
    aiPolicy: ProjectAiPolicy;
    mode: 'extract_tasks' | 'standup_digest' | 'risk_followup';
    prompt?: string;
    actor: Principal;
  }): Promise<{ kind: AiPmProposalKind; title: string; summary: string; payload: ProposalPayload; modelUsed: string }> => {
    const { project, aiPolicy, mode, prompt, actor } = input;
    const snap = await computeProjectSnapshot(project, aiPolicy, actor);
    const allowedSet = new Set(aiPolicy.allowedResourceTypes);
    const m = snap.healthMetrics;

    let modelUsed = 'project-ai-pm-local';
    let llmSummary = '';

    const availableModels = modelGateway.listModels(project.workspace_id);
    const preferred =
      availableModels.find((md) => md.isDefault && md.provider !== 'mock-demo' && md.hasApiKey) ??
      availableModels.find((md) => md.provider !== 'mock-demo' && md.hasApiKey) ??
      null;

    if (preferred) {
      try {
        const ctxLines = [
          `项目：${project.name}`,
          `成员：${snap.members.map((mb) => mb.display_name).join('、')}`,
          allowedSet.has('tasks') ? `未完成待办：${snap.openTaskLines.join('；') || '无'}` : '',
          allowedSet.has('chat')
            ? `近期讨论：\n${snap.recentMsgs.map((x) => `- ${x.senderName}: ${x.text}`).join('\n')}`
            : '',
          prompt ? `用户指令：${prompt}` : '',
        ].filter(Boolean);
        const res = await modelGateway.complete({
          modelId: preferred.id,
          workspaceId: project.workspace_id,
          messages: [
            {
              role: 'system',
              content:
                `你是项目空间「${project.name}」的 AI 项目经理。仅基于本项目授权信息生成简洁清晰的中文进度或待办建议（不超过 220 字），绝不编造外部组织信息。`,
            },
            { role: 'user', content: ctxLines.join('\n\n') },
          ],
          tools: [],
          maxTokens: 400,
        });
        llmSummary = res.content?.trim() || '';
        if (llmSummary) modelUsed = preferred.name || preferred.id;
      } catch {
        llmSummary = '';
      }
    }

    if (mode === 'extract_tasks') {
      const drafts: DraftTaskItem[] = [];
      if (prompt?.trim()) {
        const parts = prompt
          .split(/[\n；;]+/)
          .map((s) => s.replace(/^[-*•\d.)\s]+/, '').trim())
          .filter((s) => s.length >= 2)
          .slice(0, 5);
        for (const p of parts) {
          drafts.push({
            title: p.slice(0, 100),
            priority: /紧急|urgent|阻塞|blocker|风险/i.test(p) ? 'urgent' : /高|high|优先/i.test(p) ? 'high' : 'medium',
          });
        }
      }
      if (drafts.length === 0 && allowedSet.has('chat')) {
        for (const msg of snap.recentMsgs.slice(-5)) {
          if (/需要|待办|跟进|确认|安排|完成|修复|对齐|TODO|action/i.test(msg.text)) {
            drafts.push({
              title: `[群聊提炼] ${msg.text.slice(0, 72)}`,
              priority: 'medium',
            });
          }
        }
      }
      if (drafts.length === 0) {
        drafts.push({
          title:
            m.unassignedOpenTasks > 0
              ? `明确「${project.name}」${m.unassignedOpenTasks} 项未认领待办的负责人与截止时间`
              : `推进「${project.name}」下一阶段交付验收与文档归档`,
          priority: m.unassignedOpenTasks > 0 ? 'high' : 'medium',
        });
      }

      return {
        kind: 'create_tasks',
        title: `AI 提炼待办草案（${drafts.length} 项待审批）`,
        summary:
          llmSummary ||
          `基于本项目授权范围（${aiPolicy.allowedResourceTypes.join(' / ')}）提炼出 ${drafts.length} 项待办草案。请人工审核并确认负责人后再正式写入项目待办。`,
        payload: { tasks: drafts },
        modelUsed,
      };
    }

    if (mode === 'risk_followup') {
      const risks: string[] = [];
      if (m.unassignedOpenTasks > 0) risks.push(`有 ${m.unassignedOpenTasks} 项待办尚未指派负责人`);
      if (m.todoTasks > 0) risks.push(`有 ${m.todoTasks} 项待办尚未开始推进`);
      if (m.docCount === 0) risks.push('项目尚未关联核心方案或交付文档');
      const riskText = risks.length > 0 ? risks.join('；') : '当前无明显阻塞项，整体节奏健康';
      const messageText =
        llmSummary ||
        `【AI 项目经理 · 风险巡检】项目「${project.name}」当前待办 ${m.doneTasks}/${m.totalTasks} 已完成（进行中 ${m.inProgressTasks}，待处理 ${m.todoTasks}）。重点关注：${riskText}。`;
      return {
        kind: 'followup_reminder',
        title: `风险与阻塞跟进提醒草案`,
        summary: `检测到 ${risks.length} 条关注点，审批后将发送到本项目专属群聊。`,
        payload: { messageText },
        modelUsed,
      };
    }

    // standup_digest
    const digestText =
      llmSummary ||
      `【AI 项目经理 · 进度简报】项目「${project.name}」\n` +
        `• 活跃成员：${m.memberCount} 人（含 ${m.externalMemberCount} 位跨站外部伙伴）\n` +
        `• 任务进展：总计 ${m.totalTasks} 项｜已完成 ${m.doneTasks}｜进行中 ${m.inProgressTasks}｜待处理 ${m.todoTasks}\n` +
        `• 已授权资料：文档 ${m.docCount} 份｜会议 ${m.meetingCount} 场\n` +
        (snap.openTaskLines.length > 0
          ? `• 当前待推进项：${snap.openTaskLines.slice(0, 4).join('；')}`
          : `• 所有当前待办均已完成。`);

    return {
      kind: 'post_digest',
      title: `项目进度简报草案（待确认发送至项目群）`,
      summary: `汇总了本项目授权范围内的最新任务与成员进度，确认后将发布至项目群聊。`,
      payload: { messageText: digestText },
      modelUsed,
    };
  };

  // ==================== 1. Overview ====================

  app.get('/api/projects/:id/ai-pm/overview', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member, aiPolicy } = await loadContext(c.req.param('id'), principal);
      const [sched] = await db.coreQuery<ScheduleRow>(
        `SELECT * FROM core_project_ai_schedules WHERE project_id = $1 LIMIT 1`,
        [project.id]
      );
      const proposals = await db.coreQuery<ProposalRow>(
        `SELECT * FROM core_project_ai_proposals WHERE project_id = $1 ORDER BY created_at DESC LIMIT 30`,
        [project.id]
      );
      const snap = await computeProjectSnapshot(project, aiPolicy, principal);

      return c.json({
        ok: true,
        aiPolicy,
        canManageSchedule: canManage(member.role),
        canApproveProposals: canEdit(member.role) && project.status === 'active',
        healthMetrics: snap.healthMetrics,
        schedule: formatSchedule(project.id, sched),
        proposals: proposals.map(formatProposal),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 2. Generate HITL Proposal ====================

  app.post('/api/projects/:id/ai-pm/propose', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member, aiPolicy } = await loadContext(c.req.param('id'), principal);
      assertAiAllowed(project, member, aiPolicy, principal);

      const body = (await c.req.json().catch(() => ({}))) as {
        mode?: 'extract_tasks' | 'standup_digest' | 'risk_followup';
        prompt?: string;
      };
      const mode =
        body.mode === 'standup_digest' || body.mode === 'risk_followup' ? body.mode : 'extract_tasks';

      const built = await buildBoundedProposal({
        project,
        aiPolicy,
        mode,
        prompt: body.prompt,
        actor: principal,
      });

      const id = `aipm_${randomUUID().slice(0, 10)}`;
      const correlationId = createCorrelationId('aipm');
      const policyRevision = Number(project.policy_revision ?? 1) || 1;
      const argsHash = computeCanonicalArgsHash(built.kind, built.payload as Record<string, unknown>);
      const impactPreview = buildProposalImpactPreview(
        project,
        built.kind,
        built.payload,
        policyRevision,
        principal
      );
      const [saved] = await db.coreQuery<ProposalRow>(
        `INSERT INTO core_project_ai_proposals
         (id, project_id, workspace_id, kind, title, summary, payload_json, boundary_json, status, correlation_id, policy_revision_snapshot, args_hash, impact_preview_json, created_by, created_by_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9, $10, $11, $12, $13, $14)
         RETURNING *`,
        [
          id,
          project.id,
          project.workspace_id,
          built.kind,
          built.title,
          built.summary,
          JSON.stringify(built.payload),
          JSON.stringify({
            allowedResourceTypes: aiPolicy.allowedResourceTypes,
            allowExternalMembers: aiPolicy.allowExternalMembers,
            modelUsed: built.modelUsed,
            policyRevision,
          }),
          correlationId,
          policyRevision,
          argsHash,
          JSON.stringify(impactPreview),
          principal.id,
          principal.displayName || principal.username,
        ]
      );

      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: principal.id,
          actorType: 'user',
          action: 'project.ai_pm.proposal_created',
          resource: id,
          decision: 'allow',
          metadata: { projectId: project.id, kind: built.kind, mode, correlationId, policyRevision, argsHash },
        })
        .catch(() => {});

      return c.json({ ok: true, proposal: formatProposal(saved!) }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 3. Approve or Reject Proposal (Atomic HITL Gate) ====================

  app.post('/api/projects/:id/ai-pm/proposals/:propId/approve', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member, aiPolicy } = await loadContext(c.req.param('id'), principal);
      assertAiAllowed(project, member, aiPolicy, principal);
      if (!canEdit(member.role)) {
        const err = new Error('只读访客不可批准执行 AI 提案');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const propId = c.req.param('propId');
      const body = (await c.req.json().catch(() => ({}))) as {
        tasks?: DraftTaskItem[];
        messageText?: string;
        note?: string;
        expectedArgsHash?: string;
      };

      // Pre-check proposal, policyRevision drift, argsHash integrity & assignees BEFORE transitioning status
      const [existing] = await db.coreQuery<ProposalRow>(
        `SELECT * FROM core_project_ai_proposals WHERE id = $1 AND project_id = $2 LIMIT 1`,
        [propId, project.id]
      );
      if (!existing) return c.json({ error: '提案不存在' }, 404);
      if (existing.status !== 'pending') {
        return c.json({ error: `该提案当前状态为 ${existing.status}，禁止重复执行` }, 409);
      }

      const correlationId = existing.correlation_id || createCorrelationId('aipm');
      const livePolicyRev = Number(project.policy_revision ?? 1) || 1;
      const snapPolicyRev = Number(existing.policy_revision_snapshot ?? livePolicyRev) || livePolicyRev;

      // 1. Policy revision drift guard (blocks stale proposals after member offboarding/ACL/policy change)
      if (livePolicyRev !== snapPolicyRev) {
        await db.coreQuery(
          `UPDATE core_project_ai_proposals
           SET status = 'invalidated', review_note = $1, reviewed_at = NOW()
           WHERE id = $2 AND status = 'pending'`,
          [`项目策略版本已变更（v${snapPolicyRev} → v${livePolicyRev}），旧提案已自动作废`, propId]
        );
        await kernel.audit
          .record({
            workspaceId: project.workspace_id,
            actorId: principal.id,
            actorType: 'user',
            action: 'project.ai_pm.proposal_invalidated_drift',
            resource: propId,
            decision: 'deny',
            metadata: { projectId: project.id, correlationId, snapPolicyRev, livePolicyRev },
          })
          .catch(() => {});
        return c.json(
          {
            error: `项目成员或安全策略已变更（v${snapPolicyRev} → v${livePolicyRev}），该历史提案已自动作废，请重新生成`,
            code: 'policy_revision_drift',
          },
          409
        );
      }

      const payload = parseJsonSafe<ProposalPayload>(existing.payload_json, {});
      const storedArgsHash = existing.args_hash || computeCanonicalArgsHash(existing.kind, payload as Record<string, unknown>);
      const recomputedStoredHash = computeCanonicalArgsHash(existing.kind, payload as Record<string, unknown>);

      // 2. Tamper-proof argsHash check (prevents "approve A, execute B")
      if (
        (existing.args_hash && existing.args_hash !== recomputedStoredHash) ||
        (body.expectedArgsHash && body.expectedArgsHash !== storedArgsHash)
      ) {
        await db.coreQuery(
          `UPDATE core_project_ai_proposals
           SET status = 'invalidated', review_note = '参数指纹校验失败，已拦截执行', reviewed_at = NOW()
           WHERE id = $1 AND status = 'pending'`,
          [propId]
        );
        await kernel.audit
          .record({
            workspaceId: project.workspace_id,
            actorId: principal.id,
            actorType: 'user',
            action: 'project.ai_pm.proposal_args_hash_mismatch',
            resource: propId,
            decision: 'deny',
            metadata: { projectId: project.id, correlationId, expectedArgsHash: body.expectedArgsHash, storedArgsHash },
          })
          .catch(() => {});
        const err = new Error('提案参数指纹（argsHash）校验失败，疑似参数被篡改，已拦截执行');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const effectiveTasks = Array.isArray(body.tasks) ? body.tasks : payload.tasks ?? [];
      const effectiveMsg = typeof body.messageText === 'string' ? body.messageText.trim() : payload.messageText ?? '';

      const activeMembers = await db.coreQuery<ProjectMemberRow>(
        `SELECT * FROM core_project_members WHERE project_id = $1 AND status = 'active'`,
        [project.id]
      );
      const memberMap = new Map(activeMembers.map((m) => [m.user_id, m]));

      if (existing.kind === 'create_tasks') {
        for (const t of effectiveTasks) {
          if (t.assigneeId && !memberMap.has(t.assigneeId)) {
            return c.json({ error: `指派的负责人 ${t.assigneeId} 不是当前项目活跃成员，已拦截执行` }, 400);
          }
        }
      }

      const approvedPlan: ApprovedProposalPlan = {
        kind: existing.kind,
        tasks: effectiveTasks.filter((t) => String(t.title ?? '').trim()),
        messageText: effectiveMsg,
        expectedCount:
          existing.kind === 'create_tasks'
            ? effectiveTasks.filter((t) => String(t.title ?? '').trim()).length
            : effectiveMsg
              ? 1
              : 0,
      };
      const executionToken = `exec_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

      // Atomic transition: ONLY ONE concurrent caller can claim `pending -> executing`, persist immutable approved plan,
      // and mint a monotonically increasing fencing epoch (`execution_epoch = execution_epoch + 1`)!
      const [claimed] = await db.coreQuery<ProposalRow>(
        `UPDATE core_project_ai_proposals
         SET status = 'executing',
             approved_plan_json = $1,
             approved_expected_count = $2,
             execution_token = $3,
             execution_epoch = COALESCE(execution_epoch, 0) + 1,
             execution_lease_expires_at = clock_timestamp() + INTERVAL '60 seconds',
             reviewed_by = $4,
             reviewed_by_name = $5,
             review_note = $6,
             reviewed_at = NOW()
         WHERE id = $7 AND project_id = $8 AND status = 'pending'
         RETURNING *`,
        [
          JSON.stringify(approvedPlan),
          approvedPlan.expectedCount,
          executionToken,
          principal.id,
          principal.displayName || principal.username,
          String(body.note ?? '').trim().slice(0, 200) || null,
          propId,
          project.id,
        ]
      );
      if (!claimed) {
        return c.json({ error: '该提案已被并发处理，请勿重复执行' }, 409);
      }

      const fenceEpoch = Math.max(1, Number(claimed.execution_epoch ?? 1) || 1);
      const fenceLeaseExpiresAt = toIso(claimed.execution_lease_expires_at) ?? undefined;
      if (existing.kind === 'create_tasks') {
        await kernel.invokeAction(
          'official.tasks',
          'advance_fence_epoch',
          { fenceKey: propId, epoch: fenceEpoch },
          makeSysAdmin(project.workspace_id, principal)
        );
      }

      const execOut = await executeAndVerifyAiPmProposal({
        kernel,
        proposal: claimed,
        project,
        actor: principal,
        plan: approvedPlan,
        members: memberMap,
        snapPolicyRev,
        correlationId,
        executionToken,
        fenceEpoch,
        fenceLeaseExpiresAt,
        resumed: false,
      });

      if (execOut.lostLease || !execOut.finalRow) {
        return c.json({ error: '执行租约已被更新的执行器接管，请刷新提案状态' }, 409);
      }

      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: principal.id,
          actorType: 'user',
          action:
            execOut.finalStatus === 'approved'
              ? 'project.ai_pm.proposal_approved'
              : 'project.ai_pm.proposal_execution_incomplete',
          resource: propId,
          decision: execOut.finalStatus === 'approved' ? 'allow' : 'deny',
          metadata: {
            projectId: project.id,
            kind: existing.kind,
            correlationId,
            policyRevision: livePolicyRev,
            finalStatus: execOut.finalStatus,
            verificationStatus: execOut.verificationStatus,
            verificationDetail: execOut.verificationDetail,
            ...execOut.executionResult,
          },
        })
        .catch(() => {});

      return c.json({
        ok: true,
        proposal: formatProposal(execOut.finalRow),
        executionResult: execOut.executionResult,
        verificationStatus: execOut.verificationStatus,
        verificationDetail: execOut.verificationDetail,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 3a-2. Lease-Guarded Idempotent Resume (Shared Executor with Approve) ====================

  app.post('/api/projects/:id/ai-pm/proposals/:propId/resume', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member, aiPolicy } = await loadContext(c.req.param('id'), principal);
      assertAiAllowed(project, member, aiPolicy, principal);
      if (!canEdit(member.role) && !principal.isServerAdmin) {
        const err = new Error('只读访客不可恢复执行 AI 提案');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const propId = c.req.param('propId');
      const [existing] = await db.coreQuery<ProposalRow>(
        `SELECT * FROM core_project_ai_proposals WHERE id = $1 AND project_id = $2 LIMIT 1`,
        [propId, project.id]
      );
      if (!existing) return c.json({ error: '提案不存在' }, 404);

      if (existing.kind !== 'create_tasks') {
        return c.json(
          {
            error: `提案类型 "${existing.kind}" 暂不支持断点恢复（仅支持任务创建类提案）`,
            code: 'non_resumable_kind',
          },
          400
        );
      }

      if (existing.status === 'approved' && existing.verification_status === 'verified') {
        return c.json({
          ok: true,
          idempotent: true,
          proposal: formatProposal(existing),
          executionResult: parseJsonSafe<Record<string, unknown>>(existing.execution_result_json, {}),
          verificationStatus: existing.verification_status,
          verificationDetail: existing.verification_detail,
        });
      }

      const livePolicyRev = Number(project.policy_revision ?? 1) || 1;
      const snapPolicyRev = Number(existing.policy_revision_snapshot ?? livePolicyRev) || livePolicyRev;
      if (livePolicyRev !== snapPolicyRev) {
        return c.json(
          {
            error: `项目策略已变更（v${snapPolicyRev} → v${livePolicyRev}），禁止继续恢复旧提案`,
            code: 'policy_revision_drift',
          },
          409
        );
      }

      // Lease-guarded atomic claim + monotonic fencing epoch bump:
      // - Allows `partial` / `failed` -> `executing`
      // - Allows crashed `executing` takeover ONLY after `execution_lease_expires_at < NOW()` (NEVER concurrent live overlap!)
      const executionToken = `exec_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const [claimed] = await db.coreQuery<ProposalRow>(
        `UPDATE core_project_ai_proposals
         SET status = 'executing',
             execution_token = $1,
             execution_epoch = COALESCE(execution_epoch, 0) + 1,
             execution_lease_expires_at = clock_timestamp() + INTERVAL '60 seconds'
         WHERE id = $2 AND project_id = $3
           AND (
             status IN ('partial', 'failed')
             OR (status = 'executing' AND execution_lease_expires_at IS NOT NULL AND execution_lease_expires_at < clock_timestamp())
           )
         RETURNING *`,
        [executionToken, propId, project.id]
      );
      if (!claimed) {
        return c.json({ error: '提案正在执行中或状态不允许恢复，请稍后刷新查看结果' }, 409);
      }

      const fenceEpoch = Math.max(1, Number(claimed.execution_epoch ?? 1) || 1);
      const fenceLeaseExpiresAt = toIso(claimed.execution_lease_expires_at) ?? undefined;
      // Immediately advance tasks-layer monotonic fence BEFORE executing so any paused stale runner's SQL INSERT is atomically blocked!
      await kernel.invokeAction(
        'official.tasks',
        'advance_fence_epoch',
        { fenceKey: propId, epoch: fenceEpoch },
        makeSysAdmin(project.workspace_id, principal)
      );

      // Reconstruct immutable approved plan (persisted at approve time; falls back to original payload for pre-v2.8.1 rows)
      const fallbackPayload = parseJsonSafe<ProposalPayload>(claimed.payload_json, {});
      const parsedPlan = parseJsonSafe<ApprovedProposalPlan | null>(claimed.approved_plan_json, null);
      const effectivePlan: ApprovedProposalPlan = parsedPlan ?? {
        kind: claimed.kind,
        tasks: (fallbackPayload.tasks ?? []).filter((t) => String(t.title ?? '').trim()),
        messageText: fallbackPayload.messageText ?? '',
        expectedCount:
          Number(claimed.approved_expected_count ?? 0) ||
          (fallbackPayload.tasks ?? []).filter((t) => String(t.title ?? '').trim()).length,
      };

      const activeMembers = await db.coreQuery<ProjectMemberRow>(
        `SELECT * FROM core_project_members WHERE project_id = $1 AND status = 'active'`,
        [project.id]
      );
      const memberMap = new Map(activeMembers.map((m) => [m.user_id, m]));
      const correlationId = claimed.correlation_id || createCorrelationId('aipm');

      const execOut = await executeAndVerifyAiPmProposal({
        kernel,
        proposal: claimed,
        project,
        actor: principal,
        plan: effectivePlan,
        members: memberMap,
        snapPolicyRev,
        correlationId,
        executionToken,
        fenceEpoch,
        fenceLeaseExpiresAt,
        resumed: true,
      });

      if (execOut.lostLease || !execOut.finalRow) {
        return c.json({ error: '执行租约已被更新的执行器接管，请刷新提案状态' }, 409);
      }

      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: principal.id,
          actorType: 'user',
          action: 'project.ai_pm.proposal_resumed',
          resource: propId,
          decision: execOut.finalStatus === 'approved' ? 'allow' : 'deny',
          metadata: {
            projectId: project.id,
            finalStatus: execOut.finalStatus,
            verificationStatus: execOut.verificationStatus,
            ...execOut.executionResult,
          },
        })
        .catch(() => {});

      return c.json({
        ok: true,
        idempotent: false,
        proposal: formatProposal(execOut.finalRow),
        executionResult: execOut.executionResult,
        verificationStatus: execOut.verificationStatus,
        verificationDetail: execOut.verificationDetail,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 3b. Whitelisted Safe Atomic-CAS Compensation (Closes P0-03 & P0-04) ====================

  app.post('/api/projects/:id/ai-pm/proposals/:propId/compensate', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadContext(c.req.param('id'), principal);
      if (!canManage(member.role) && !principal.isServerAdmin) {
        const err = new Error('仅项目负责人或项目管理员可执行 AI 提案补偿撤销');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const propId = c.req.param('propId');
      const [existing] = await db.coreQuery<ProposalRow>(
        `SELECT * FROM core_project_ai_proposals WHERE id = $1 AND project_id = $2 LIMIT 1`,
        [propId, project.id]
      );
      if (!existing) return c.json({ error: '提案不存在' }, 404);

      const correlationId = existing.correlation_id || createCorrelationId('aipm');

      if (existing.status === 'compensated') {
        return c.json({
          ok: true,
          idempotent: true,
          proposal: formatProposal(existing),
          compensationResult: parseJsonSafe<Record<string, unknown>>(existing.compensation_result_json, {}),
        });
      }

      if (existing.kind !== 'create_tasks') {
        return c.json(
          {
            error: `提案类型 "${existing.kind}" 不在自动补偿白名单内（已发送消息不支持自动撤回补偿）`,
            code: 'non_compensable_kind',
          },
          400
        );
      }

      if (!['approved', 'partial', 'partially_compensated'].includes(existing.status)) {
        return c.json({ error: `提案状态为 ${existing.status}，无法执行补偿` }, 409);
      }

      if (existing.verification_status === 'unknown') {
        return c.json(
          {
            error: '该提案执行回查结果处于 unknown 状态，禁止自动补偿，请先人工核对实际任务列表后再处理',
            code: 'unknown_state_compensation_blocked',
          },
          409
        );
      }

      // Atomic transition into `compensating` (NEVER prematurely mark `compensated` before CAS delete + exact read-back!)
      const [claimed] = await db.coreQuery<ProposalRow>(
        `UPDATE core_project_ai_proposals
         SET status = 'compensating'
         WHERE id = $1 AND project_id = $2 AND status IN ('approved', 'partial', 'partially_compensated')
         RETURNING *`,
        [propId, project.id]
      );
      if (!claimed) {
        const [latest] = await db.coreQuery<ProposalRow>(
          `SELECT * FROM core_project_ai_proposals WHERE id = $1 AND project_id = $2 LIMIT 1`,
          [propId, project.id]
        );
        if (latest?.status === 'compensated') {
          return c.json({
            ok: true,
            idempotent: true,
            proposal: formatProposal(latest),
            compensationResult: parseJsonSafe<Record<string, unknown>>(latest.compensation_result_json, {}),
          });
        }
        return c.json({ error: '该提案正在并发补偿或状态已变更，请稍后刷新' }, 409);
      }

      const compOut = await compensateAiPmProposal({
        kernel,
        proposal: claimed,
        project,
        actor: principal,
        correlationId,
      });

      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: principal.id,
          actorType: 'user',
          action: compOut.fullyCompensated
            ? 'project.ai_pm.proposal_compensated'
            : 'project.ai_pm.proposal_partially_compensated',
          resource: propId,
          decision: compOut.fullyCompensated ? 'allow' : 'deny',
          metadata: { projectId: project.id, finalCompStatus: compOut.finalCompStatus, ...compOut.compensationResult },
        })
        .catch(() => {});

      return c.json({
        ok: true,
        idempotent: false,
        partial: !compOut.fullyCompensated,
        proposal: formatProposal(compOut.finalRow),
        compensationResult: compOut.compensationResult,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/projects/:id/ai-pm/proposals/:propId/reject', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadContext(c.req.param('id'), principal);
      if (!canEdit(member.role)) {
        const err = new Error('只读访客不可审核提案');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const body = (await c.req.json().catch(() => ({}))) as { note?: string };
      const [updated] = await db.coreQuery<ProposalRow>(
        `UPDATE core_project_ai_proposals
         SET status = 'rejected',
             reviewed_by = $1,
             reviewed_by_name = $2,
             review_note = $3,
             reviewed_at = NOW()
         WHERE id = $4 AND project_id = $5 AND status = 'pending'
         RETURNING *`,
        [
          principal.id,
          principal.displayName || principal.username,
          String(body.note ?? '').trim().slice(0, 200) || null,
          c.req.param('propId'),
          project.id,
        ]
      );
      if (!updated) return c.json({ error: '提案不存在或已被处理' }, 409);

      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: principal.id,
          actorType: 'user',
          action: 'project.ai_pm.proposal_rejected',
          resource: updated.id,
          decision: 'allow',
          metadata: { projectId: project.id },
        })
        .catch(() => {});

      return c.json({ ok: true, proposal: formatProposal(updated) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 4. Periodic Project Follow-up Cadence ====================

  app.put('/api/projects/:id/ai-pm/schedule', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadContext(c.req.param('id'), principal);
      if (!canManage(member.role)) {
        const err = new Error('仅项目负责人或管理员可配置周期性跟进策略');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        cadence?: AiPmCadence;
        mode?: AiPmScheduleMode;
      };
      const cadence = normalizeCadence(body.cadence);
      const enabled = cadence !== 'off';
      const mode = normalizeMode(body.mode);
      const nextRunAt = enabled ? new Date(Date.now() + cadenceToMs(cadence)).toISOString() : null;

      const [saved] = await db.coreQuery<ScheduleRow>(
        `INSERT INTO core_project_ai_schedules
         (project_id, enabled, cadence, mode, next_run_at, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())
         ON CONFLICT (project_id) DO UPDATE
         SET enabled = EXCLUDED.enabled,
             cadence = EXCLUDED.cadence,
             mode = EXCLUDED.mode,
             next_run_at = EXCLUDED.next_run_at,
             updated_by = EXCLUDED.updated_by,
             updated_at = NOW()
         RETURNING *`,
        [project.id, enabled, cadence, mode, nextRunAt, principal.id]
      );
      return c.json({ ok: true, schedule: formatSchedule(project.id, saved) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  const executePeriodicCheck = async (
    project: ProjectRow,
    sched: ScheduleRow | undefined,
    actor: Principal
  ) => {
    const aiPolicy = normalizeAiPolicy(parseJsonSafe(project.ai_policy_json, DEFAULT_AI_POLICY));
    if (!aiPolicy.enabled || project.status !== 'active') {
      return { executed: false, reason: 'ai_or_project_inactive' };
    }
    const mode = normalizeMode(sched?.mode);
    const cadence = normalizeCadence(sched?.cadence);
    const built = await buildBoundedProposal({
      project,
      aiPolicy,
      mode: mode === 'post_digest' ? 'standup_digest' : 'risk_followup',
      actor,
    });

    const nextRunAt = cadence !== 'off' ? new Date(Date.now() + cadenceToMs(cadence)).toISOString() : null;
    await db.coreQuery(
      `INSERT INTO core_project_ai_schedules
       (project_id, enabled, cadence, mode, last_run_at, next_run_at, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, NOW(), $5, $6, NOW())
       ON CONFLICT (project_id) DO UPDATE
       SET last_run_at = NOW(), next_run_at = EXCLUDED.next_run_at, updated_at = NOW()`,
      [project.id, cadence !== 'off', cadence, mode, nextRunAt, actor.id]
    );

    if (mode === 'post_digest' && project.channel_id && built.payload.messageText) {
      await kernel.invokeAction(
        'official.im',
        'send_message',
        { channelId: project.channel_id, text: built.payload.messageText },
        makeSysAdmin(project.workspace_id, actor)
      );
      return { executed: true, mode: 'post_digest', posted: true, messageText: built.payload.messageText };
    }

    // Default HITL mode: create pending proposal for human review!
    const id = `aipm_${randomUUID().slice(0, 10)}`;
    const correlationId = createCorrelationId('aipm');
    const policyRevision = Number(project.policy_revision ?? 1) || 1;
    const argsHash = computeCanonicalArgsHash(built.kind, built.payload as Record<string, unknown>);
    const impactPreview = buildProposalImpactPreview(
      project,
      built.kind,
      built.payload,
      policyRevision,
      actor
    );
    const [saved] = await db.coreQuery<ProposalRow>(
      `INSERT INTO core_project_ai_proposals
       (id, project_id, workspace_id, kind, title, summary, payload_json, boundary_json, status, correlation_id, policy_revision_snapshot, args_hash, impact_preview_json, created_by, created_by_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9, $10, $11, $12, $13, $14)
       RETURNING *`,
      [
        id,
        project.id,
        project.workspace_id,
        built.kind,
        `[周期巡检] ${built.title}`,
        built.summary,
        JSON.stringify(built.payload),
        JSON.stringify({
          allowedResourceTypes: aiPolicy.allowedResourceTypes,
          modelUsed: built.modelUsed,
          trigger: 'periodic_check',
          policyRevision,
        }),
        correlationId,
        policyRevision,
        argsHash,
        JSON.stringify(impactPreview),
        actor.id,
        actor.displayName || 'AI 项目经理',
      ]
    );
    return { executed: true, mode: 'propose_only', proposal: formatProposal(saved!) };
  };

  app.post('/api/projects/:id/ai-pm/run-check', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member, aiPolicy } = await loadContext(c.req.param('id'), principal);
      assertAiAllowed(project, member, aiPolicy, principal);
      if (!canManage(member.role)) {
        const err = new Error('仅项目负责人或管理员可立即触发项目巡检');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const [sched] = await db.coreQuery<ScheduleRow>(
        `SELECT * FROM core_project_ai_schedules WHERE project_id = $1 LIMIT 1`,
        [project.id]
      );
      const result = await executePeriodicCheck(project, sched, principal);
      return c.json({ ok: true, ...result });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // Lightweight background ticker for due periodic project follow-ups (unref'd so tests/CLI exit cleanly)
  const ticker = setInterval(() => {
    void (async () => {
      const due = await db
        .coreQuery<ScheduleRow>(
          `SELECT * FROM core_project_ai_schedules
           WHERE enabled = TRUE AND next_run_at IS NOT NULL AND next_run_at <= NOW()
           LIMIT 10`
        )
        .catch(() => []);
      for (const s of due) {
        const [proj] = await db
          .coreQuery<ProjectRow>(`SELECT * FROM core_projects WHERE id = $1 AND status = 'active' LIMIT 1`, [
            s.project_id,
          ])
          .catch(() => []);
        if (!proj) continue;
        await executePeriodicCheck(proj, s, makeSysAdmin(proj.workspace_id)).catch(() => {});
      }
    })();
  }, 60_000);
  ticker.unref?.();
}
