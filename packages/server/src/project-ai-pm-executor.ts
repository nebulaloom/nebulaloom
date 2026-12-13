import { randomUUID } from 'node:crypto';
import type { Principal } from '@nebulaloom/protocol';
import type { NebulaLoomKernel } from '@nebulaloom/kernel';

export type AiPmProposalStatus =
  | 'pending'
  | 'executing'
  | 'approved'
  | 'partial'
  | 'failed'
  | 'rejected'
  | 'invalidated'
  | 'compensating'
  | 'partially_compensated'
  | 'compensated';

export interface ExecutorDraftTaskItem {
  title: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  assigneeId?: string;
  assigneeName?: string;
  dueDate?: string;
}

export interface ApprovedProposalPlan {
  kind: string;
  tasks: ExecutorDraftTaskItem[];
  messageText: string;
  expectedCount: number;
}

export interface ExecutorProjectRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  name: string;
  status: string;
  channel_id: string | null;
  policy_revision?: number | string | null;
  expires_at?: string | Date | null;
}

export interface ExecutorMemberRow extends Record<string, unknown> {
  project_id: string;
  user_id: string;
  role: string;
  display_name: string;
  status: string;
}

export interface ExecutorProposalRow extends Record<string, unknown> {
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

interface ProposalItemRow extends Record<string, unknown> {
  id: string;
  proposal_id: string;
  project_id: string;
  workspace_id: string;
  item_index: number | string;
  idempotency_key: string;
  item_kind: string;
  payload_json: string;
  status: string;
  target_resource_type: string | null;
  target_resource_id: string | null;
  initial_snapshot_json: string | null;
  last_error: string | null;
}

interface TaskSnapshot {
  version: number;
  title: string;
  status: string;
  priority: string;
  assigneeId: string | null;
  dueDate: string | null;
  description: string | null;
  updatedAt: string | null;
}

interface LiveTaskRecord {
  id: string;
  version?: number;
  title?: string;
  status?: string;
  priority?: string;
  assigneeId?: string | null;
  dueDate?: string | null;
  description?: string | null;
  updatedAt?: string | null;
}

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function canEditRole(role: string): boolean {
  return role === 'owner' || role === 'manager' || role === 'collaborator';
}

function normalizeExpectedPriority(raw: string | undefined): string {
  const s = String(raw ?? 'p2').trim().toLowerCase();
  if (s === 'urgent' || s === 'p0') return 'p0';
  if (s === 'high' || s === 'p1') return 'p1';
  if (s === 'low' || s === 'p3') return 'p3';
  return 'p2';
}

/**
 * Fencing guard: verifies that `executionToken` is STILL the active, unexpired lease holder
 * for `proposalId` before EVERY mutating step (ledger write, task create, resource link, commit).
 */
async function assertStillLeaseOwner(
  kernel: NebulaLoomKernel,
  proposalId: string,
  executionToken: string
): Promise<boolean> {
  const rows = await kernel.db.backend.coreQuery<{ id: string }>(
    `SELECT id FROM core_project_ai_proposals
     WHERE id = $1
       AND status = 'executing'
       AND execution_token = $2
       AND (execution_lease_expires_at IS NULL OR execution_lease_expires_at > clock_timestamp())
     LIMIT 1`,
    [proposalId, executionToken]
  );
  return rows.length > 0;
}

export function makeAiPmSysAdmin(workspaceId: string, actor?: Principal): Principal {
  return {
    id: actor?.id || 'system_project_ai_pm',
    workspaceId,
    type: 'user',
    username: actor?.username || 'system',
    displayName: actor?.displayName || 'AI Project Manager',
    roles: ['owner'],
    permissions: ['*'],
    isServerAdmin: true,
  };
}

/**
 * Live per-item authorization guard shared by BOTH `/approve` and `/resume`.
 * Re-verifies project active state, expiry, policyRevision, and actor membership right before every side effect.
 */
export async function checkLiveProjectAuthorization(
  kernel: NebulaLoomKernel,
  projectId: string,
  expectedPolicyRev: number,
  actor: Principal
): Promise<{ ok: boolean; reason?: string }> {
  const db = kernel.db.backend;
  const [freshProj] = await db.coreQuery<ExecutorProjectRow>(
    `SELECT * FROM core_projects WHERE id = $1 LIMIT 1`,
    [projectId]
  );
  if (!freshProj || freshProj.status !== 'active') {
    return { ok: false, reason: '执行过程中项目已归档或停用，已中止后续写入' };
  }
  if (freshProj.expires_at && new Date(freshProj.expires_at).getTime() <= Date.now()) {
    return { ok: false, reason: '执行过程中项目协作有效期已到期，已中止后续写入' };
  }
  const curRev = Number(freshProj.policy_revision ?? 1) || 1;
  if (curRev !== expectedPolicyRev) {
    return {
      ok: false,
      reason: `执行过程中项目安全策略版本漂移（v${expectedPolicyRev} → v${curRev}），已中止后续写入`,
    };
  }
  if (!actor.isServerAdmin) {
    const [freshMember] = await db.coreQuery<ExecutorMemberRow>(
      `SELECT * FROM core_project_members WHERE project_id = $1 AND user_id = $2 AND status = 'active' LIMIT 1`,
      [projectId, actor.id]
    );
    if (!freshMember || !canEditRole(freshMember.role)) {
      return { ok: false, reason: '执行过程中审批人权限已被变更或移除，已中止后续写入' };
    }
  }
  return { ok: true };
}

/**
 * Unified, idempotent execution + independent business read-back verifier shared by `/approve` AND `/resume`.
 *
 * Guarantees:
 * 1. Always reads the immutable `approved_plan_json` & `approved_expected_count` persisted at approval claim time.
 * 2. Always reconciles all `approved_expected_count` rows in `core_project_ai_proposal_items` (recovers partial ledger init).
 * 3. Passes deterministic `idempotencyKey` down to `official.tasks.create_task` so DB primary key guarantees
 *    at-most-once task creation even if ledger persistence fails after task creation!
 * 4. Re-verifies live authorization before EVERY item.
 * 5. Reads back exact task IDs via `official.tasks.get_tasks_by_ids` (NEVER `list_tasks` LIMIT 200) and checks
 *    existence + `core_project_resources` link + title/assigneeId/dueDate against the immutable approved plan!
 * 6. Commits final proposal state gated on `WHERE id = $5 AND execution_token = $6` (stale runner cannot overwrite).
 */
export async function executeAndVerifyAiPmProposal(input: {
  kernel: NebulaLoomKernel;
  proposal: ExecutorProposalRow;
  project: ExecutorProjectRow;
  actor: Principal;
  plan: ApprovedProposalPlan;
  members: Map<string, ExecutorMemberRow>;
  snapPolicyRev: number;
  correlationId: string;
  executionToken: string;
  fenceEpoch: number;
  fenceLeaseExpiresAt?: string;
  resumed: boolean;
}): Promise<{
  finalRow: ExecutorProposalRow | null;
  lostLease: boolean;
  executionResult: Record<string, unknown>;
  verificationStatus: 'verified' | 'failed' | 'unknown';
  verificationDetail: string;
  finalStatus: AiPmProposalStatus;
}> {
  const {
    kernel,
    proposal,
    project,
    actor,
    plan,
    members,
    snapPolicyRev,
    correlationId,
    executionToken,
    fenceEpoch,
    fenceLeaseExpiresAt,
    resumed,
  } = input;
  const db = kernel.db.backend;
  const sys = makeAiPmSysAdmin(project.workspace_id, actor);
  const executionResult: Record<string, unknown> = { correlationId, ...(resumed ? { resumed: true } : {}) };
  let finalStatus: AiPmProposalStatus = 'failed';
  let verificationStatus: 'verified' | 'failed' | 'unknown' = 'unknown';
  let verificationDetail = '';

  if (proposal.kind === 'create_tasks') {
    const nonEmptyTasks = plan.tasks.filter((t) => String(t.title ?? '').trim());
    const expectedCount = Math.max(nonEmptyTasks.length, Number(plan.expectedCount) || 0);
    const itemErrors: Array<{ itemIndex: number; title: string; error: string }> = [];
    let authAbortedReason: string | null = null;
    let ledgerInitFailed = false;

    // 0. Fence check BEFORE any ledger mutation
    if (!(await assertStillLeaseOwner(kernel, proposal.id, executionToken))) {
      return {
        finalRow: null,
        lostLease: true,
        executionResult,
        verificationStatus: 'unknown',
        verificationDetail: '执行租约已过期或被新执行器接管，旧执行器已安全中止',
        finalStatus: 'executing',
      };
    }

    // 1. Always reconcile EVERY item of the immutable approved plan into the ledger (fenced on active execution_token!)
    for (let idx = 0; idx < nonEmptyTasks.length; idx += 1) {
      if (!(await assertStillLeaseOwner(kernel, proposal.id, executionToken))) {
        return {
          finalRow: null,
          lostLease: true,
          executionResult,
          verificationStatus: 'unknown',
          verificationDetail: '账本初始化阶段检测到执行租约失效，旧执行器已中止',
          finalStatus: 'executing',
        };
      }
      const item = nonEmptyTasks[idx]!;
      const idemKey = `${proposal.id}:task:${idx}`;
      try {
        await db.coreQuery(
          `INSERT INTO core_project_ai_proposal_items
           (id, proposal_id, project_id, workspace_id, item_index, idempotency_key, item_kind, payload_json, status)
           SELECT $1, $2, $3, $4, $5, $6, 'create_task', $7, 'pending'
           WHERE EXISTS (
             SELECT 1 FROM core_project_ai_proposals p
             WHERE p.id = $2 AND p.status = 'executing' AND p.execution_token = $8
               AND (p.execution_lease_expires_at IS NULL OR p.execution_lease_expires_at > clock_timestamp())
           )
           ON CONFLICT (proposal_id, item_index) DO NOTHING`,
          [
            `pipi_${randomUUID().slice(0, 12)}`,
            proposal.id,
            project.id,
            project.workspace_id,
            idx,
            idemKey,
            JSON.stringify(item),
            executionToken,
          ]
        );
      } catch (initErr) {
        ledgerInitFailed = true;
        const msg = initErr instanceof Error ? initErr.message : String(initErr);
        itemErrors.push({ itemIndex: idx, title: item.title, error: `账本初始化失败: ${msg}` });
      }
    }

    const ledgerRows = await db.coreQuery<ProposalItemRow>(
      `SELECT * FROM core_project_ai_proposal_items WHERE proposal_id = $1 ORDER BY item_index ASC`,
      [proposal.id]
    );

    // 2. Execute each incomplete item with live lease fencing + live authorization re-check + DB-level idempotencyKey
    for (const row of ledgerRows) {
      if (row.status === 'verified' || row.status === 'compensated') continue;
      if (!(await assertStillLeaseOwner(kernel, proposal.id, executionToken))) {
        return {
          finalRow: null,
          lostLease: true,
          executionResult,
          verificationStatus: 'unknown',
          verificationDetail: '执行循环中检测到租约过期或被接管，已立即停止后续业务写入',
          finalStatus: 'executing',
        };
      }
      const itemIdx = Number(row.item_index);
      const plannedItem = nonEmptyTasks[itemIdx] ?? parseJsonSafe<ExecutorDraftTaskItem>(row.payload_json, { title: '', priority: 'medium' });
      const title = String(plannedItem.title ?? '').trim();
      if (!title) continue;

      const liveAuth = await checkLiveProjectAuthorization(kernel, project.id, snapPolicyRev, actor);
      if (!liveAuth.ok) {
        authAbortedReason = liveAuth.reason || '执行前授权重验失败';
        await db.coreQuery(
          `UPDATE core_project_ai_proposal_items SET status = 'failed', last_error = $1, updated_at = NOW()
           WHERE id = $2 AND EXISTS (
             SELECT 1 FROM core_project_ai_proposals p
             WHERE p.id = $3 AND p.status = 'executing' AND p.execution_token = $4
               AND (p.execution_lease_expires_at IS NULL OR p.execution_lease_expires_at > clock_timestamp())
           )`,
          [authAbortedReason, row.id, proposal.id, executionToken]
        ).catch(() => {});
        itemErrors.push({ itemIndex: itemIdx, title, error: authAbortedReason });
        continue;
      }

      const assignee = plannedItem.assigneeId ? members.get(plannedItem.assigneeId) : undefined;
      let taskId = row.target_resource_id;
      let taskTitle = title;
      let taskStatus = 'todo';
      let taskPriority: string = plannedItem.priority || 'medium';

      if (!taskId) {
        const fencedExec = await db.coreQuery<{ id: string }>(
          `UPDATE core_project_ai_proposal_items SET status = 'executing', last_error = NULL, updated_at = NOW()
           WHERE id = $1 AND EXISTS (
             SELECT 1 FROM core_project_ai_proposals p
             WHERE p.id = $2 AND p.status = 'executing' AND p.execution_token = $3
               AND (p.execution_lease_expires_at IS NULL OR p.execution_lease_expires_at > clock_timestamp())
           )
           RETURNING id`,
          [row.id, proposal.id, executionToken]
        );
        if (fencedExec.length === 0) {
          return {
            finalRow: null,
            lostLease: true,
            executionResult,
            verificationStatus: 'unknown',
            verificationDetail: '任务创建前执行租约已失效，已阻断旧执行器创建业务任务',
            finalStatus: 'executing',
          };
        }
        try {
          // Business-side DB idempotency key + monotonic fencing token guarantees at-most-once task creation
          // AND atomically blocks stale runners right at the SQL INSERT INTO tasks boundary (zero TOCTOU window)!
          const res = await kernel.invokeAction<{ task?: LiveTaskRecord; reused?: boolean }>(
            'official.tasks',
            'create_task',
            {
              idempotencyKey: row.idempotency_key,
              fenceKey: proposal.id,
              fenceEpoch,
              fenceLeaseExpiresAt,
              title,
              description: `[AI 项目经理提案 · ${project.name} · ${correlationId}]`,
              priority: plannedItem.priority || 'medium',
              assigneeId: assignee?.user_id,
              dueDate: plannedItem.dueDate || undefined,
              channelId: project.channel_id || undefined,
            },
            sys
          );
          if (!res.task?.id) {
            throw new Error('任务服务未返回新建任务 ID');
          }
          taskId = res.task.id;
          taskTitle = res.task.title || title;
          taskStatus = res.task.status || 'todo';
          taskPriority = res.task.priority || plannedItem.priority || 'medium';

          // Residual P0-03 guard: when `res.reused === true` (e.g. ledger write previously failed after create_task),
          // NEVER capture a human-modified live row as the trusted initial snapshot! Only trust version === 1 AND
          // exact match against the immutable approved plan; otherwise persist initial_snapshot_json = NULL so
          // subsequent compensation safely routes to `manual_review_required`!
          const expectedAssigneeId = assignee?.user_id ?? null;
          const expectedDueDate = plannedItem.dueDate || null;
          const expectedPriorityNorm = normalizeExpectedPriority(plannedItem.priority);
          const reusedMatchesUnmodifiedOriginal =
            Number(res.task.version ?? 0) === 1 &&
            (res.task.title ?? '') === title &&
            (res.task.status ?? '') === 'todo' &&
            normalizeExpectedPriority(res.task.priority) === expectedPriorityNorm &&
            (res.task.assigneeId ?? null) === expectedAssigneeId &&
            (res.task.dueDate ?? null) === expectedDueDate;

          const snapshotJson =
            !res.reused || reusedMatchesUnmodifiedOriginal
              ? JSON.stringify({
                  version: Number(res.task.version ?? 1) || 1,
                  title: taskTitle,
                  status: taskStatus,
                  priority: taskPriority,
                  assigneeId: res.task.assigneeId ?? expectedAssigneeId,
                  dueDate: res.task.dueDate ?? expectedDueDate,
                  description: res.task.description ?? `[AI 项目经理提案 · ${project.name} · ${correlationId}]`,
                  updatedAt: res.task.updatedAt ?? null,
                } satisfies TaskSnapshot)
              : null;

          const fencedCreated = await db.coreQuery<{ id: string }>(
            `UPDATE core_project_ai_proposal_items
             SET status = 'created', target_resource_type = 'task', target_resource_id = $1,
                 initial_snapshot_json = $2, last_error = NULL, updated_at = NOW()
             WHERE id = $3 AND EXISTS (
               SELECT 1 FROM core_project_ai_proposals p
               WHERE p.id = $4 AND p.status = 'executing' AND p.execution_token = $5
                 AND (p.execution_lease_expires_at IS NULL OR p.execution_lease_expires_at > clock_timestamp())
             )
             RETURNING id`,
            [taskId, snapshotJson, row.id, proposal.id, executionToken]
          );
          if (fencedCreated.length === 0) {
            return {
              finalRow: null,
              lostLease: true,
              executionResult,
              verificationStatus: 'unknown',
              verificationDetail: '账本落库时检测到执行租约已失效，旧执行器已中止',
              finalStatus: 'executing',
            };
          }
        } catch (taskErr) {
          if ((taskErr as { code?: string } | null)?.code === 'fence_epoch_stale') {
            return {
              finalRow: null,
              lostLease: true,
              executionResult,
              verificationStatus: 'unknown',
              verificationDetail: '任务写入边界原子围栏拦截过期租约，旧执行器已安全中止（零业务写入）',
              finalStatus: 'executing',
            };
          }
          const msg = taskErr instanceof Error ? taskErr.message : String(taskErr);
          await db.coreQuery(
            `UPDATE core_project_ai_proposal_items SET status = 'failed', last_error = $1, updated_at = NOW()
             WHERE id = $2 AND EXISTS (
               SELECT 1 FROM core_project_ai_proposals p
               WHERE p.id = $3 AND p.status = 'executing' AND p.execution_token = $4
                 AND (p.execution_lease_expires_at IS NULL OR p.execution_lease_expires_at > clock_timestamp())
             )`,
            [msg.slice(0, 500), row.id, proposal.id, executionToken]
          ).catch(() => {});
          itemErrors.push({ itemIndex: itemIdx, title, error: msg });
          continue;
        }
      }

      if (taskId && row.status !== 'linked') {
        if (!(await assertStillLeaseOwner(kernel, proposal.id, executionToken))) {
          return {
            finalRow: null,
            lostLease: true,
            executionResult,
            verificationStatus: 'unknown',
            verificationDetail: '关联资源前检测到执行租约已失效，旧执行器已中止',
            finalStatus: 'executing',
          };
        }
        try {
          await db.coreQuery(
            `INSERT INTO core_project_resources
             (id, project_id, resource_type, resource_id, title, access_level, meta_json, linked_by, linked_by_name)
             SELECT $1, $2, 'task', $3, $4, 'edit', $5, $6, $7
             WHERE EXISTS (
               SELECT 1 FROM core_project_ai_proposals p
               WHERE p.id = $8 AND p.status = 'executing' AND p.execution_token = $9
                 AND (p.execution_lease_expires_at IS NULL OR p.execution_lease_expires_at > clock_timestamp())
             )
             ON CONFLICT (project_id, resource_type, resource_id) DO NOTHING`,
            [
              `pres_${randomUUID().slice(0, 10)}`,
              project.id,
              taskId,
              taskTitle,
              JSON.stringify({
                status: taskStatus,
                priority: taskPriority,
                assigneeName: assignee?.display_name ?? null,
                fromAiProposalId: proposal.id,
                correlationId,
              }),
              actor.id,
              actor.displayName || actor.username,
              proposal.id,
              executionToken,
            ]
          );
          await db.coreQuery(
            `UPDATE core_project_ai_proposal_items SET status = 'linked', last_error = NULL, updated_at = NOW()
             WHERE id = $1 AND EXISTS (
               SELECT 1 FROM core_project_ai_proposals p
               WHERE p.id = $2 AND p.status = 'executing' AND p.execution_token = $3
                 AND (p.execution_lease_expires_at IS NULL OR p.execution_lease_expires_at > clock_timestamp())
             )`,
            [row.id, proposal.id, executionToken]
          );
        } catch (linkErr) {
          const msg = linkErr instanceof Error ? linkErr.message : String(linkErr);
          await db.coreQuery(
            `UPDATE core_project_ai_proposal_items SET last_error = $1, updated_at = NOW()
             WHERE id = $2 AND EXISTS (
               SELECT 1 FROM core_project_ai_proposals p
               WHERE p.id = $3 AND p.status = 'executing' AND p.execution_token = $4
                 AND (p.execution_lease_expires_at IS NULL OR p.execution_lease_expires_at > clock_timestamp())
             )`,
            [`任务已创建但项目资源关联失败：${msg.slice(0, 400)}`, row.id, proposal.id, executionToken]
          ).catch(() => {});
          itemErrors.push({ itemIndex: itemIdx, title, error: `资源关联失败: ${msg}` });
        }
      }
    }

    // 3. Complete Business Read-Back Verification via exact IDs (`get_tasks_by_ids`, NEVER LIMIT 200!)
    //    Checks expectedCount === ledgerCount === createdCount === liveExists === linked === keyFieldsMatched!
    const updatedLedger = await db.coreQuery<ProposalItemRow>(
      `SELECT * FROM core_project_ai_proposal_items WHERE proposal_id = $1 ORDER BY item_index ASC`,
      [proposal.id]
    );
    const createdTaskIds = updatedLedger
      .map((r) => r.target_resource_id)
      .filter((id): id is string => Boolean(id));

    executionResult.expectedCount = expectedCount;
    executionResult.ledgerCount = updatedLedger.length;
    executionResult.createdTaskIds = createdTaskIds;
    executionResult.createdCount = createdTaskIds.length;
    if (itemErrors.length > 0) executionResult.itemErrors = itemErrors;

    if (expectedCount === 0) {
      finalStatus = 'approved';
      verificationStatus = 'verified';
      verificationDetail = '无待创建任务项';
    } else if (createdTaskIds.length === 0) {
      finalStatus = 'failed';
      verificationStatus = 'failed';
      verificationDetail = authAbortedReason || itemErrors[0]?.error || '未能创建任何任务';
    } else {
      try {
        const [lookupRes, linkedRows] = await Promise.all([
          kernel.invokeAction<{ tasks?: LiveTaskRecord[] }>(
            'official.tasks',
            'get_tasks_by_ids',
            { taskIds: createdTaskIds },
            sys
          ),
          db.coreQuery<{ resource_id: string }>(
            `SELECT resource_id FROM core_project_resources
             WHERE project_id = $1 AND resource_type = 'task' AND revoked = FALSE`,
            [project.id]
          ),
        ]);
        const liveMap = new Map((lookupRes.tasks ?? []).map((t) => [t.id, t]));
        const linkedSet = new Set(linkedRows.map((r) => r.resource_id));
        const verifiedTaskIds: string[] = [];
        const fieldMismatchIds: string[] = [];
        const unlinkedTaskIds: string[] = [];
        const missingTaskIds: string[] = [];

        for (const row of updatedLedger) {
          const tid = row.target_resource_id;
          if (!tid) continue;
          const live = liveMap.get(tid);
          const isLinked = linkedSet.has(tid);
          const itemIdx = Number(row.item_index);
          const expected = nonEmptyTasks[itemIdx] ?? parseJsonSafe<ExecutorDraftTaskItem>(row.payload_json, { title: '', priority: 'medium' });
          const expectedTitle = String(expected.title ?? '').trim();
          const expectedAssignee = expected.assigneeId || null;
          const expectedDue = expected.dueDate || null;

          if (!live) {
            missingTaskIds.push(tid);
            continue;
          }
          if (!isLinked) {
            unlinkedTaskIds.push(tid);
            continue;
          }
          // Residual P0-02: Strict exact equality (NO wildcard when expectedAssignee or expectedDue is null!)
          const titleOk = (live.title ?? '') === expectedTitle;
          const assigneeOk = (live.assigneeId ?? null) === expectedAssignee;
          const dueOk = (live.dueDate ?? null) === expectedDue;
          if (!titleOk || !assigneeOk || !dueOk) {
            fieldMismatchIds.push(tid);
            await db.coreQuery(
              `UPDATE core_project_ai_proposal_items SET status = 'failed', last_error = '回查任务字段与批准计划不一致', updated_at = NOW()
               WHERE id = $1 AND EXISTS (
                 SELECT 1 FROM core_project_ai_proposals p
                 WHERE p.id = $2 AND p.status = 'executing' AND p.execution_token = $3
                   AND (p.execution_lease_expires_at IS NULL OR p.execution_lease_expires_at > clock_timestamp())
               )`,
              [row.id, proposal.id, executionToken]
            ).catch(() => {});
            continue;
          }
          verifiedTaskIds.push(tid);
          await db.coreQuery(
            `UPDATE core_project_ai_proposal_items SET status = 'verified', last_error = NULL, updated_at = NOW()
             WHERE id = $1 AND EXISTS (
               SELECT 1 FROM core_project_ai_proposals p
               WHERE p.id = $2 AND p.status = 'executing' AND p.execution_token = $3
                 AND (p.execution_lease_expires_at IS NULL OR p.execution_lease_expires_at > clock_timestamp())
             )`,
            [row.id, proposal.id, executionToken]
          ).catch(() => {});
        }

        executionResult.verifiedTaskIds = verifiedTaskIds;
        executionResult.linkedCount = createdTaskIds.filter((id) => linkedSet.has(id)).length;
        if (unlinkedTaskIds.length > 0) executionResult.unlinkedTaskIds = unlinkedTaskIds;
        if (fieldMismatchIds.length > 0) executionResult.fieldMismatchIds = fieldMismatchIds;
        if (missingTaskIds.length > 0) executionResult.missingTaskIds = missingTaskIds;

        if (
          !ledgerInitFailed &&
          updatedLedger.length === expectedCount &&
          createdTaskIds.length === expectedCount &&
          verifiedTaskIds.length === expectedCount &&
          itemErrors.length === 0 &&
          unlinkedTaskIds.length === 0 &&
          fieldMismatchIds.length === 0 &&
          missingTaskIds.length === 0
        ) {
          finalStatus = 'approved';
          verificationStatus = 'verified';
          verificationDetail = `已精确 ID 独立回查确认全部 ${verifiedTaskIds.length}/${expectedCount} 条任务落库、关联项目且关键字段一致`;
        } else {
          finalStatus = 'partial';
          verificationStatus =
            itemErrors.length > 0 || unlinkedTaskIds.length > 0 || fieldMismatchIds.length > 0 || ledgerInitFailed
              ? 'failed'
              : 'unknown';
          verificationDetail = `部分完成：核验通过 ${verifiedTaskIds.length}/${expectedCount}（账本 ${updatedLedger.length}，已建 ${createdTaskIds.length}，字段不符 ${fieldMismatchIds.length}，失败 ${itemErrors.length}）`;
        }
      } catch (readErr) {
        finalStatus = 'partial';
        verificationStatus = 'unknown';
        verificationDetail = `任务精确回查异常（${readErr instanceof Error ? readErr.message : String(readErr)}），状态标记为 unknown（禁止自动补偿）`;
      }
    }
  } else if ((proposal.kind === 'post_digest' || proposal.kind === 'followup_reminder') && project.channel_id) {
    if (!(await assertStillLeaseOwner(kernel, proposal.id, executionToken))) {
      return {
        finalRow: null,
        lostLease: true,
        executionResult,
        verificationStatus: 'unknown',
        verificationDetail: '发送群消息前检测到执行租约已失效，旧执行器已中止',
        finalStatus: 'executing',
      };
    }
    const plannedMsg = plan.messageText;
    if (plannedMsg) {
      await db.coreQuery(
        `INSERT INTO core_project_ai_proposal_items
         (id, proposal_id, project_id, workspace_id, item_index, idempotency_key, item_kind, payload_json, status)
         SELECT $1, $2, $3, $4, 0, $5, $6, $7, 'pending'
         WHERE EXISTS (
           SELECT 1 FROM core_project_ai_proposals p
           WHERE p.id = $2 AND p.status = 'executing' AND p.execution_token = $8
             AND (p.execution_lease_expires_at IS NULL OR p.execution_lease_expires_at > clock_timestamp())
         )
         ON CONFLICT (proposal_id, item_index) DO NOTHING`,
        [
          `pipi_${randomUUID().slice(0, 12)}`,
          proposal.id,
          project.id,
          project.workspace_id,
          `${proposal.id}:msg:0`,
          proposal.kind,
          JSON.stringify({ messageText: plannedMsg }),
          executionToken,
        ]
      );
      const [msgItem] = await db.coreQuery<ProposalItemRow>(
        `SELECT * FROM core_project_ai_proposal_items WHERE proposal_id = $1 AND item_index = 0 LIMIT 1`,
        [proposal.id]
      );
      let messageId = msgItem?.target_resource_id ?? null;
      if (!messageId) {
        if (!(await assertStillLeaseOwner(kernel, proposal.id, executionToken))) {
          return {
            finalRow: null,
            lostLease: true,
            executionResult,
            verificationStatus: 'unknown',
            verificationDetail: '发送消息前执行租约已失效，旧执行器已中止',
            finalStatus: 'executing',
          };
        }
        try {
          const sent = await kernel.invokeAction<{ message?: { id?: string } }>(
            'official.im',
            'send_message',
            { channelId: project.channel_id, text: plannedMsg },
            actor
          );
          messageId = sent?.message?.id ?? null;
          if (messageId && msgItem) {
            const fencedMsg = await db.coreQuery<{ id: string }>(
              `UPDATE core_project_ai_proposal_items
               SET status = 'created', target_resource_type = 'message', target_resource_id = $1, updated_at = NOW()
               WHERE id = $2 AND EXISTS (
                 SELECT 1 FROM core_project_ai_proposals p
                 WHERE p.id = $3 AND p.status = 'executing' AND p.execution_token = $4
                   AND (p.execution_lease_expires_at IS NULL OR p.execution_lease_expires_at > clock_timestamp())
               )
               RETURNING id`,
              [messageId, msgItem.id, proposal.id, executionToken]
            );
            if (fencedMsg.length === 0) {
              return {
                finalRow: null,
                lostLease: true,
                executionResult,
                verificationStatus: 'unknown',
                verificationDetail: '群消息账本落库时检测到执行租约已失效，旧执行器已中止',
                finalStatus: 'executing',
              };
            }
          }
        } catch (sendErr) {
          const msg = sendErr instanceof Error ? sendErr.message : String(sendErr);
          if (msgItem) {
            await db.coreQuery(
              `UPDATE core_project_ai_proposal_items SET status = 'failed', last_error = $1, updated_at = NOW()
               WHERE id = $2 AND EXISTS (
                 SELECT 1 FROM core_project_ai_proposals p
                 WHERE p.id = $3 AND p.status = 'executing' AND p.execution_token = $4
                   AND (p.execution_lease_expires_at IS NULL OR p.execution_lease_expires_at > clock_timestamp())
               )`,
              [msg.slice(0, 500), msgItem.id, proposal.id, executionToken]
            ).catch(() => {});
          }
          finalStatus = 'failed';
          verificationStatus = 'failed';
          verificationDetail = `项目群消息发送失败：${msg}`;
        }
      }

      if (messageId) {
        executionResult.postedChannelId = project.channel_id;
        executionResult.posted = true;
        executionResult.messageId = messageId;
        executionResult.deliveryStage = 'server_persisted';
        try {
          const readBack = await kernel.invokeAction<{ messages?: Array<{ id?: string }> }>(
            'official.im',
            'list_messages',
            { channelId: project.channel_id, limit: 30 },
            actor
          );
          const existsInChannel = (readBack.messages ?? []).some((m) => m.id === messageId);
          if (existsInChannel) {
            finalStatus = 'approved';
            verificationStatus = 'verified';
            verificationDetail = `已独立回查确认项目群聊消息在本站持久化落库（${messageId}；仅确认本站落库，远端/对端送达状态以消息状态机为准）`;
            if (msgItem) {
              await db.coreQuery(
                `UPDATE core_project_ai_proposal_items SET status = 'verified', updated_at = NOW()
                 WHERE id = $1 AND EXISTS (
                   SELECT 1 FROM core_project_ai_proposals p
                   WHERE p.id = $2 AND p.status = 'executing' AND p.execution_token = $3
                     AND (p.execution_lease_expires_at IS NULL OR p.execution_lease_expires_at > clock_timestamp())
                 )`,
                [msgItem.id, proposal.id, executionToken]
              );
            }
          } else {
            finalStatus = 'partial';
            verificationStatus = 'unknown';
            verificationDetail = `发送返回消息 ID（${messageId}），但独立回查未在项目频道确认落库，标记为 unknown`;
          }
        } catch {
          finalStatus = 'partial';
          verificationStatus = 'unknown';
          verificationDetail = `消息已提交（${messageId}），但独立回查频道消息异常，标记为 unknown`;
        }
      } else if (finalStatus !== 'failed') {
        finalStatus = 'partial';
        verificationStatus = 'unknown';
        verificationDetail = '消息接口未返回消息 ID，状态标记为 unknown';
      }
    } else {
      finalStatus = 'approved';
      verificationStatus = 'verified';
      verificationDetail = '无待发送消息正文';
    }
  } else {
    finalStatus = 'failed';
    verificationStatus = 'failed';
    verificationDetail = '项目未绑定可发送群聊或提案类型不受支持';
  }

  const itemRowsFinal = await db.coreQuery<ProposalItemRow>(
    `SELECT * FROM core_project_ai_proposal_items WHERE proposal_id = $1 ORDER BY item_index ASC`,
    [proposal.id]
  );
  executionResult.items = itemRowsFinal.map((r) => ({
    itemIndex: Number(r.item_index),
    idempotencyKey: r.idempotency_key,
    status: r.status,
    targetResourceType: r.target_resource_type,
    targetResourceId: r.target_resource_id,
    lastError: r.last_error,
  }));

  // Guarded final commit: ONLY the active, UNEXPIRED lease owner (`execution_token`) may commit final proposal state!
  const [finalRow] = await db.coreQuery<ExecutorProposalRow>(
    `UPDATE core_project_ai_proposals
     SET status = $1,
         execution_result_json = $2,
         verification_status = $3,
         verification_detail = $4,
         verified_at = CASE WHEN $3 = 'verified' THEN clock_timestamp() ELSE verified_at END,
         execution_lease_expires_at = NULL
     WHERE id = $5 AND execution_token = $6 AND status = 'executing'
       AND (execution_lease_expires_at IS NULL OR execution_lease_expires_at > clock_timestamp())
     RETURNING *`,
    [finalStatus, JSON.stringify(executionResult), verificationStatus, verificationDetail, proposal.id, executionToken]
  );

  return {
    finalRow: finalRow ?? null,
    lostLease: !finalRow,
    executionResult,
    verificationStatus,
    verificationDetail,
    finalStatus,
  };
}

/**
 * Atomic CAS conditional compensation engine (closes P0-03 & P0-04):
 * 1. Exact ID lookup via `official.tasks.get_tasks_by_ids` (NEVER `list_tasks` LIMIT 200!).
 * 2. Missing/untrusted initial snapshot -> ALWAYS `manual_review_required` (NEVER auto-deleted!).
 * 3. Uses atomic SQL conditional delete `official.tasks.delete_task_if_unmodified` (version + fields CAS)
 *    so a human edit arriving between pre-check and DELETE CANNOT be lost!
 * 4. Revokes `core_project_resources` ONLY after confirmed delete or confirmed primary-key absence.
 * 5. Post-delete exact ID read-back confirms every deleted task is genuinely gone before marking `compensated`.
 */
export async function compensateAiPmProposal(input: {
  kernel: NebulaLoomKernel;
  proposal: ExecutorProposalRow;
  project: ExecutorProjectRow;
  actor: Principal;
  correlationId: string;
}): Promise<{
  finalRow: ExecutorProposalRow;
  fullyCompensated: boolean;
  compensationResult: Record<string, unknown>;
  finalCompStatus: AiPmProposalStatus;
}> {
  const { kernel, proposal, project, actor, correlationId } = input;
  const db = kernel.db.backend;
  const sys = makeAiPmSysAdmin(project.workspace_id, actor);

  const ledgerRows = await db.coreQuery<ProposalItemRow>(
    `SELECT * FROM core_project_ai_proposal_items WHERE proposal_id = $1 ORDER BY item_index ASC`,
    [proposal.id]
  );
  const execRes = parseJsonSafe<{ createdTaskIds?: string[] }>(proposal.execution_result_json, {});
  const prevComp = parseJsonSafe<{ deletedTaskIds?: string[] }>(proposal.compensation_result_json, {});

  const targets: Array<{ rowId?: string; taskId: string; status: string; snapshot: TaskSnapshot | null }> =
    ledgerRows.length > 0
      ? ledgerRows
          .filter((r) => Boolean(r.target_resource_id))
          .map((r) => ({
            rowId: r.id,
            taskId: r.target_resource_id!,
            status: r.status,
            snapshot: parseJsonSafe<TaskSnapshot | null>(r.initial_snapshot_json, null),
          }))
      : (Array.isArray(execRes.createdTaskIds) ? execRes.createdTaskIds : []).map((tid) => ({
          taskId: tid,
          status: prevComp.deletedTaskIds?.includes(tid) ? 'compensated' : 'verified',
          snapshot: null,
        }));

  const deletedTaskIds: string[] = [];
  const failedTaskIds: string[] = [];
  const manualReviewTaskIds: string[] = [];
  const skippedTaskIds: string[] = [];

  for (const target of targets) {
    if (target.status === 'compensated') {
      deletedTaskIds.push(target.taskId);
      continue;
    }

    // P0-03: Missing trusted initial snapshot (e.g. legacy pre-v2.8.1 row) MUST ALWAYS go to manual_review_required!
    const snap = target.snapshot;
    if (!snap || !Number.isFinite(Number(snap.version)) || Number(snap.version) < 1 || !snap.title || !snap.status) {
      manualReviewTaskIds.push(target.taskId);
      if (target.rowId) {
        await db.coreQuery(
          `UPDATE core_project_ai_proposal_items
           SET status = 'manual_review_required',
               last_error = '缺少可信初始快照或版本号，禁止自动删除，请人工核对处理',
               updated_at = NOW()
           WHERE id = $1`,
          [target.rowId]
        ).catch(() => {});
      }
      continue;
    }

    if (target.rowId) {
      await db.coreQuery(
        `UPDATE core_project_ai_proposal_items SET status = 'compensating', updated_at = NOW() WHERE id = $1`,
        [target.rowId]
      ).catch(() => {});
    }

    try {
      // Atomic single-SQL CAS conditional delete (eliminates check-then-delete TOCTOU race!)
      const delRes = await kernel.invokeAction<{
        deleted: boolean;
        outcome: 'deleted' | 'modified' | 'already_absent';
      }>(
        'official.tasks',
        'delete_task_if_unmodified',
        {
          taskId: target.taskId,
          expectedVersion: snap.version,
          expectedTitle: snap.title,
          expectedStatus: snap.status,
          expectedPriority: snap.priority,
          expectedAssigneeId: snap.assigneeId ?? '',
          expectedDueDate: snap.dueDate ?? '',
        },
        sys
      );

      if (delRes.outcome === 'modified') {
        manualReviewTaskIds.push(target.taskId);
        if (target.rowId) {
          await db.coreQuery(
            `UPDATE core_project_ai_proposal_items
             SET status = 'manual_review_required',
                 last_error = '任务已被成员人工编辑或推进（原子条件删除已拦截），请人工核对处理',
                 updated_at = NOW()
             WHERE id = $1`,
            [target.rowId]
          ).catch(() => {});
        }
        continue;
      }

      // Confirmed either atomically deleted OR genuinely absent by primary-key lookup -> safe to revoke project link!
      await db.coreQuery(
        `UPDATE core_project_resources SET revoked = TRUE, revoked_at = NOW()
         WHERE project_id = $1 AND resource_type = 'task' AND resource_id = $2 AND revoked = FALSE`,
        [project.id, target.taskId]
      );
      deletedTaskIds.push(target.taskId);
      if (target.rowId) {
        await db.coreQuery(
          `UPDATE core_project_ai_proposal_items SET status = 'compensated', last_error = NULL, updated_at = NOW() WHERE id = $1`,
          [target.rowId]
        ).catch(() => {});
      }
    } catch (delErr) {
      const msg = delErr instanceof Error ? delErr.message : String(delErr);
      failedTaskIds.push(target.taskId);
      skippedTaskIds.push(target.taskId);
      if (target.rowId) {
        await db.coreQuery(
          `UPDATE core_project_ai_proposal_items SET status = 'failed', last_error = $1, updated_at = NOW() WHERE id = $2`,
          [`补偿条件删除失败：${msg.slice(0, 400)}`, target.rowId]
        ).catch(() => {});
      }
    }
  }

  // P0-04: Post-compensation exact ID read-back (`get_tasks_by_ids`, NEVER LIMIT 200!)
  let readBackUncertain = false;
  if (deletedTaskIds.length > 0) {
    try {
      const afterLookup = await kernel.invokeAction<{ tasks?: LiveTaskRecord[] }>(
        'official.tasks',
        'get_tasks_by_ids',
        { taskIds: deletedTaskIds },
        sys
      );
      const stillAlive = new Set((afterLookup.tasks ?? []).map((t) => t.id));
      for (let i = deletedTaskIds.length - 1; i >= 0; i -= 1) {
        const tid = deletedTaskIds[i]!;
        if (stillAlive.has(tid)) {
          deletedTaskIds.splice(i, 1);
          failedTaskIds.push(tid);
          skippedTaskIds.push(tid);
          const matchRow = targets.find((t) => t.taskId === tid)?.rowId;
          if (matchRow) {
            await db.coreQuery(
              `UPDATE core_project_ai_proposal_items SET status = 'failed', last_error = '精确回查发现任务仍存在，补偿未完成', updated_at = NOW() WHERE id = $1`,
              [matchRow]
            ).catch(() => {});
          }
        }
      }
    } catch {
      readBackUncertain = true;
      for (const tid of deletedTaskIds) {
        if (!failedTaskIds.includes(tid)) failedTaskIds.push(tid);
      }
    }
  }

  const fullyCompensated = !readBackUncertain && failedTaskIds.length === 0 && manualReviewTaskIds.length === 0;
  const finalCompStatus: AiPmProposalStatus = fullyCompensated ? 'compensated' : 'partially_compensated';

  const compensationResult = {
    correlationId,
    deletedTaskIds,
    failedTaskIds,
    manualReviewTaskIds,
    skippedTaskIds,
    fullyCompensated,
    ...(readBackUncertain ? { readBackUncertain: true } : {}),
    compensatedBy: actor.id,
    compensatedAt: new Date().toISOString(),
  };

  const [finalRow] = await db.coreQuery<ExecutorProposalRow>(
    `UPDATE core_project_ai_proposals
     SET status = $1,
         compensated_at = CASE WHEN $1 = 'compensated' THEN NOW() ELSE compensated_at END,
         compensation_result_json = $2
     WHERE id = $3
     RETURNING *`,
    [finalCompStatus, JSON.stringify(compensationResult), proposal.id]
  );

  return {
    finalRow: finalRow!,
    fullyCompensated,
    compensationResult,
    finalCompStatus,
  };
}
