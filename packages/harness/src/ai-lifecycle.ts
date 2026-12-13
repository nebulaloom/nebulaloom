import { createHash, randomUUID } from 'node:crypto';
import type {
  AiApprovalTicket,
  AiImpactPreview,
  AiVerificationStatus,
  Principal,
  RiskLevel,
} from '@nebulaloom/protocol';
import type { NebulaLoomKernel, RegisteredAiTool } from '@nebulaloom/kernel';

export const AI_MAX_WRITE_TOOLS_PER_TURN = 5;
export const AI_MAX_WRITE_TOOLS_PER_SESSION = 20;

export function createCorrelationId(prefix = 'corr'): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

function canonicalize(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      out[k] = canonicalize((value as Record<string, unknown>)[k]);
    }
    return out;
  }
  return value;
}

/**
 * Deterministic SHA-256 hash binding an approval ticket to the exact tool name & canonical arguments
 * (prevents "approve A, execute B" parameter tampering).
 */
export function computeCanonicalArgsHash(toolName: string, args: Record<string, unknown>): string {
  const payload = JSON.stringify({ toolName, args: canonicalize(args) });
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

export interface AiToolReadBackVerifierResult {
  verified: boolean;
  detail: string;
}

export type AiToolReadBackVerifier = (input: {
  kernel: NebulaLoomKernel;
  principal: Principal;
  args: Record<string, unknown>;
  result: unknown;
}) => Promise<AiToolReadBackVerifierResult>;

/**
 * Builds a strictly permission-scoped impact preview (never queries or leaks unauthorized records).
 * Only explicitly registered compensable tools report `compensable: true` (never inferred from tool name prefix).
 */
export function buildAiImpactPreview(input: {
  tool: RegisteredAiTool;
  args: Record<string, unknown>;
  principal: Principal;
  projectId?: string;
  policyRevision?: number;
  enterpriseHitlRequired: boolean;
  compensableTools?: ReadonlySet<string>;
}): AiImpactPreview {
  const affectedKeys = Object.keys(input.args ?? {})
    .filter((k) => !/password|secret|token|key|pem/i.test(k))
    .slice(0, 12);
  const intersection: string[] = [
    `user:${input.principal.id}`,
    `ws:${input.principal.workspaceId}`,
    `plugin:${input.tool.pluginId}`,
  ];
  if (input.tool.declaration.requiredPermission) {
    intersection.push(`perm:${input.tool.declaration.requiredPermission}`);
  }
  if (input.projectId) {
    intersection.push(`project:${input.projectId}@rev${input.policyRevision ?? 1}`);
  }
  if (input.enterpriseHitlRequired) {
    intersection.push('enterprise:require_hitl_for_ai_actions');
  }
  const compensable = Boolean(input.compensableTools?.has(input.tool.fullName));
  const compensationNote = compensable ? '已注册白名单补偿处理器' : '不保证可自动撤销';
  const riskZh =
    input.tool.declaration.riskLevel === 'critical'
      ? '高危不可逆/关键操作'
      : input.tool.declaration.riskLevel === 'write'
        ? '写入操作（受企业 HITL 策略管控）'
        : '只读操作';
  return {
    action: input.tool.fullName,
    riskLevel: input.tool.declaration.riskLevel as RiskLevel,
    targetPlugin: input.tool.pluginId,
    affectedKeys,
    permissionIntersection: intersection,
    compensable,
    compensationNote,
    summary: `${riskZh}：将调用 ${input.tool.fullName}（字段：${affectedKeys.join(', ') || '无'}；${compensationNote}）`,
  };
}

/**
 * Evaluates whether workspace enterprise governance requires HITL approval for write-level AI tools.
 * - Missing workspace row or uninitialized governance table (42P01): returns false (preserves local-single-user/default behavior).
 * - Any real DB query failure / unavailability: FAIL-CLOSED (returns true, requiring explicit human approval).
 */
export async function isEnterpriseWriteHitlRequired(
  kernel: NebulaLoomKernel,
  workspaceId: string
): Promise<boolean> {
  try {
    const rows = await kernel.db.backend.coreQuery<{ require_hitl_for_ai_actions: boolean }>(
      `SELECT require_hitl_for_ai_actions FROM core_enterprise_policies WHERE workspace_id = $1 LIMIT 1`,
      [workspaceId]
    );
    if (rows.length === 0) return false;
    return Boolean(rows[0]?.require_hitl_for_ai_actions);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    const msg = err instanceof Error ? err.message : String(err);
    const missingTable =
      code === '42P01' || /relation\s+"?core_enterprise_policies"?\s+does not exist/i.test(msg);
    if (missingTable) {
      // If multi-user/enterprise auth plugin is enabled, missing governance table must fail CLOSED!
      const multiUserEnabled = kernel.getPlugin('official.auth-org')?.status === 'enabled';
      return multiUserEnabled;
    }
    return true;
  }
}

export interface PersistedApprovalTicketRow extends Record<string, unknown> {
  ticket_id: string;
  correlation_id: string;
  session_id: string;
  workspace_id: string;
  actor_id: string;
  plugin_id: string;
  tool_name: string;
  risk_level: string;
  args_json: string;
  args_hash: string;
  project_id: string | null;
  policy_revision: number | string | null;
  impact_preview_json: string;
  summary: string;
  status: string;
  verification_status: string | null;
  verification_detail: string | null;
  created_at: string | Date;
  expires_at: string | Date;
  resolved_at: string | Date | null;
}

export async function ensureAiApprovalTicketTable(kernel: NebulaLoomKernel): Promise<void> {
  await kernel.db.backend.coreExec(`
    CREATE TABLE IF NOT EXISTS core_ai_approval_tickets (
      ticket_id TEXT PRIMARY KEY,
      correlation_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      workspace_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      plugin_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      risk_level TEXT NOT NULL,
      args_json TEXT NOT NULL DEFAULT '{}',
      args_hash TEXT NOT NULL,
      project_id TEXT,
      policy_revision INTEGER,
      impact_preview_json TEXT NOT NULL DEFAULT '{}',
      summary TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      verification_status TEXT,
      verification_detail TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL,
      resolved_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_core_ai_approval_actor
      ON core_ai_approval_tickets (actor_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_core_ai_approval_project
      ON core_ai_approval_tickets (project_id, status);

    CREATE TABLE IF NOT EXISTS core_ai_write_quotas (
      session_id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      write_count INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

export async function getPersistedSessionWriteCount(
  kernel: NebulaLoomKernel,
  sessionId: string
): Promise<number> {
  const rows = await kernel.db.backend.coreQuery<{ write_count: number | string }>(
    `SELECT write_count FROM core_ai_write_quotas WHERE session_id = $1 LIMIT 1`,
    [sessionId]
  );
  return rows[0] ? Number(rows[0].write_count) || 0 : 0;
}

/**
 * Atomically reserves 1 write-quota slot for a session in DB (safe across concurrent calls & multi-instance).
 * Returns `{ allowed: true, writeCount }` if reserved, or `{ allowed: false, writeCount }` when exhausted.
 */
export async function reservePersistedSessionWriteQuota(
  kernel: NebulaLoomKernel,
  sessionId: string,
  workspaceId: string,
  maxPerSession = AI_MAX_WRITE_TOOLS_PER_SESSION
): Promise<{ allowed: boolean; writeCount: number }> {
  const rows = await kernel.db.backend.coreQuery<{ write_count: number | string }>(
    `INSERT INTO core_ai_write_quotas (session_id, workspace_id, write_count, updated_at)
     VALUES ($1, $2, 1, NOW())
     ON CONFLICT (session_id) DO UPDATE
       SET write_count = core_ai_write_quotas.write_count + 1,
           updated_at = NOW()
       WHERE core_ai_write_quotas.write_count < $3
     RETURNING write_count`,
    [sessionId, workspaceId, maxPerSession]
  );
  if (rows.length > 0) {
    return { allowed: true, writeCount: Number(rows[0]!.write_count) || 1 };
  }
  const current = await getPersistedSessionWriteCount(kernel, sessionId);
  return { allowed: false, writeCount: current };
}

function toIso(v: string | Date | null | undefined): string {
  if (!v) return new Date().toISOString();
  return typeof v === 'string' ? v : v.toISOString();
}

export function rowToApprovalTicket(row: PersistedApprovalTicketRow): AiApprovalTicket {
  let args: Record<string, unknown> = {};
  let impactPreview: AiImpactPreview | undefined;
  try {
    args = JSON.parse(row.args_json || '{}') as Record<string, unknown>;
  } catch {
    args = {};
  }
  try {
    const parsed = JSON.parse(row.impact_preview_json || '{}') as Partial<AiImpactPreview>;
    if (parsed.action) impactPreview = parsed as AiImpactPreview;
  } catch {
    impactPreview = undefined;
  }
  return {
    ticketId: row.ticket_id,
    sessionId: row.session_id,
    workspaceId: row.workspace_id,
    actorId: row.actor_id,
    pluginId: row.plugin_id,
    toolName: row.tool_name,
    riskLevel: row.risk_level as RiskLevel,
    args,
    argsHash: row.args_hash,
    correlationId: row.correlation_id,
    projectId: row.project_id ?? undefined,
    policyRevision: row.policy_revision != null ? Number(row.policy_revision) : undefined,
    impactPreview,
    summary: row.summary,
    status: row.status as AiApprovalTicket['status'],
    verificationStatus: (row.verification_status as AiVerificationStatus | null) ?? undefined,
    verificationDetail: row.verification_detail ?? undefined,
    createdAt: toIso(row.created_at),
    expiresAt: toIso(row.expires_at),
  };
}

/**
 * Re-verifies the full dynamic permission intersection right before executing an approved AI ticket:
 *   User live status (not disabled/deleted) ∩ User current permissions ∩ Plugin grants ∩
 *   Workspace match ∩ Project active/unexpired/policyRevision match (when project-bound).
 */
export async function reverifyAiExecutionIntersection(input: {
  kernel: NebulaLoomKernel;
  principal: Principal;
  tool: RegisteredAiTool;
  ticket: AiApprovalTicket;
}): Promise<{ allowed: boolean; reason?: string }> {
  const { kernel, principal, tool, ticket } = input;

  if (ticket.workspaceId && ticket.workspaceId !== principal.workspaceId) {
    return { allowed: false, reason: '工作空间已切换，原审批票据不可跨工作空间执行' };
  }

  if (!kernel.isPluginEnabledForWorkspace(principal.workspaceId, tool.pluginId)) {
    return { allowed: false, reason: `插件 "${tool.pluginId}" 已在当前工作空间停用` };
  }

  // Re-verify live account status & latest directory roles (prevents offboarded / downgraded user execution)
  const dirCap = kernel.getCapability<{
    getUserById?: (id: string) => Promise<{ status?: string } | null>;
  }>('cap:directory/v1');
  if (dirCap?.getUserById && !principal.isLocalSingleUser) {
    try {
      const liveUser = await dirCap.getUserById(principal.id);
      if (!liveUser || liveUser.status !== 'active') {
        return { allowed: false, reason: '当前账号已停用或已离职，原审批票据自动作废' };
      }
    } catch {
      return { allowed: false, reason: '无法校验账号最新状态，按安全默认策略拒绝执行' };
    }
  }

  // Re-evaluate User ∩ Plugin permission intersection with confirmingPrincipal's CURRENT permissions
  if (tool.declaration.requiredPermission) {
    const pluginRec = kernel.getPlugin(tool.pluginId);
    const pluginGranted = [
      ...(pluginRec?.grantedPermissions ?? []),
      ...(pluginRec?.manifest.permissions.declare.map((d) => d.key) ?? []),
    ];
    const check = kernel.policy.evaluate({
      principal,
      requiredPermission: tool.declaration.requiredPermission,
      pluginGrantedPermissions: pluginGranted,
      pluginId: tool.pluginId,
    });
    if (!check.allowed) {
      return { allowed: false, reason: `权限重验失败：${check.reason}` };
    }
  }

  // Re-verify project scope, expiration, membership, and policyRevision drift if bound to a project
  if (ticket.projectId) {
    try {
      const [proj] = await kernel.db.backend.coreQuery<{
        id: string;
        status: string;
        expires_at: string | Date | null;
        policy_revision: number | string | null;
      }>(`SELECT id, status, expires_at, policy_revision FROM core_projects WHERE id = $1 LIMIT 1`, [
        ticket.projectId,
      ]);
      if (!proj || proj.status !== 'active') {
        return { allowed: false, reason: '关联项目空间已归档或不存在，审批票据已失效' };
      }
      if (proj.expires_at && new Date(proj.expires_at).getTime() <= Date.now()) {
        return { allowed: false, reason: '关联项目空间已过协作有效期，审批票据已失效' };
      }
      if (
        ticket.policyRevision !== undefined &&
        Number(proj.policy_revision ?? 1) !== Number(ticket.policyRevision)
      ) {
        return {
          allowed: false,
          reason: `项目安全策略已变更（v${ticket.policyRevision} → v${proj.policy_revision}），请重新生成并确认提案`,
        };
      }
      const [member] = await kernel.db.backend.coreQuery<{ status: string }>(
        `SELECT status FROM core_project_members WHERE project_id = $1 AND user_id = $2 AND status = 'active' LIMIT 1`,
        [ticket.projectId, principal.id]
      );
      if (!member) {
        return { allowed: false, reason: '你已被移出关联项目空间，审批票据已作废' };
      }
    } catch {
      return { allowed: false, reason: '无法校验关联项目最新授权状态，按安全默认策略拒绝执行' };
    }
  }

  return { allowed: true };
}

/**
 * Classifies post-execution tool outcome honestly:
 *   - 'verified': ONLY when an independent business read-back verifier explicitly confirmed persistence
 *   - 'executed': tool completed and returned a structured result, WITHOUT independent business read-back
 *   - 'accepted': tool returned an explicit async acceptance status ('accepted' | 'queued' | 'pending')
 *   - 'failed': tool returned explicit failure (ok: false, error, status: 'failed') or read-back failed
 *   - 'unknown': ambiguous/empty response or read-back error (NEVER auto-compensated!)
 */
export function classifyToolExecutionVerification(
  result: unknown,
  verifierOutcome?: { status: 'verified' | 'failed' | 'unknown'; detail: string }
): {
  status: AiVerificationStatus;
  detail: string;
} {
  if (result === null || result === undefined) {
    return { status: 'unknown', detail: '工具未返回结构化业务回执，状态标记为 unknown（不触发自动补偿）' };
  }
  if (typeof result === 'object') {
    const rec = result as Record<string, unknown>;
    if (rec.ok === false || typeof rec.error === 'string' || rec.status === 'failed') {
      return { status: 'failed', detail: String(rec.error || '工具返回失败回执') };
    }
    if (rec.status === 'accepted' || rec.status === 'queued' || rec.status === 'pending') {
      return {
        status: 'accepted',
        detail: `工具已受理异步请求（status=${String(rec.status)}），尚未完成最终业务核验`,
      };
    }
    if (verifierOutcome) {
      return verifierOutcome;
    }
    const keys = Object.keys(rec);
    if (keys.length > 0) {
      return {
        status: 'executed',
        detail: `工具已执行并返回字段（${keys.slice(0, 6).join(', ')}），未经独立业务回查不标为 verified`,
      };
    }
    return { status: 'unknown', detail: '工具返回空对象回执，状态标记为 unknown（不触发自动补偿）' };
  }
  if (verifierOutcome) {
    return verifierOutcome;
  }
  return { status: 'executed', detail: '工具已返回非空执行结果（未经独立业务回查）' };
}
