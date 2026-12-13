import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';
import {
  AI_MAX_WRITE_TOOLS_PER_SESSION,
  AI_MAX_WRITE_TOOLS_PER_TURN,
  classifyToolExecutionVerification,
  isEnterpriseWriteHitlRequired,
} from '@nebulaloom/harness';
import type { DocsCapabilityV1 } from '@nebulaloom/protocol';
import { htmlToMarkdown, markdownToHtml } from '../apps/web/src/lib/doc-markdown';

describe('NebulaLoom v2.8.1: Trusted AI Execution/Compensation Consistency, Honest Verification & Docs Concurrency/ACL/Fidelity', () => {
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()?.kernel.close();
  });

  async function reqJson<T = Record<string, unknown>>(
    bundle: ServerBundle,
    path: string,
    opts?: { method?: string; token?: string; body?: unknown }
  ): Promise<{ status: number; data: T }> {
    const headers: Record<string, string> = {};
    if (opts?.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await bundle.app.request(path, {
      method: opts?.method ?? 'GET',
      headers,
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as T;
    return { status: res.status, data };
  }

  async function invoke(
    bundle: ServerBundle,
    token: string,
    pluginId: string,
    action: string,
    payload: Record<string, unknown> = {}
  ) {
    return reqJson<{ result?: Record<string, unknown>; error?: string; code?: string; conflict?: Record<string, unknown> }>(
      bundle,
      `/api/plugins/${pluginId}/actions/${action}`,
      { method: 'POST', token, body: payload }
    );
  }

  async function bootMultiUserServer() {
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const localOwner = (await bundle.kernel.resolvePrincipal())!;
    await bundle.kernel.enablePlugin('official.auth-org', localOwner);
    const adminSess = await bundle.kernel.invokeAction<{ token: string; principal: { id: string; workspaceId: string } }>(
      'official.auth-org',
      'setup_admin',
      { username: 'v28_admin', displayName: 'V28 Admin', password: 'AdminPassword123' },
      localOwner
    );

    const createMember = async (username: string, displayName: string, roles = ['member']) => {
      const res = await invoke(bundle, adminSess.token, 'official.auth-org', 'create_user', {
        username,
        displayName,
        password: 'MemberPassword123',
        roles,
      });
      expect(res.status).toBe(200);
      const userId = String((res.data.result?.user as { id: string }).id);
      const login = await reqJson<{ session: { token: string; principal: { id: string; workspaceId: string } } }>(
        bundle,
        '/api/auth/login',
        {
          method: 'POST',
          body: { username, password: 'MemberPassword123', workspaceId: adminSess.principal.workspaceId },
        }
      );
      expect(login.status).toBe(200);
      return {
        userId,
        token: login.data.session.token,
        workspaceId: login.data.session.principal.workspaceId,
      };
    };

    return {
      bundle,
      adminToken: adminSess.token,
      adminId: adminSess.principal.id,
      workspaceId: adminSess.principal.workspaceId,
      createMember,
    };
  }

  it('Harness Reliability (P1-01..04): honest executed vs verified semantics, compensability honesty, fail-closed policy/ticket persistence, at-most-once approval & real DB-backed session quotas', async () => {
    // 0. Pure classification honesty check: generic return is 'executed', NEVER falsely 'verified'!
    expect(classifyToolExecutionVerification({ id: '123' }).status).toBe('executed');
    expect(classifyToolExecutionVerification({ status: 'accepted', jobId: 'j1' }).status).toBe('accepted');
    expect(classifyToolExecutionVerification(null).status).toBe('unknown');
    expect(classifyToolExecutionVerification({ ok: false, error: 'boom' }).status).toBe('failed');
    expect(
      classifyToolExecutionVerification({ id: '123' }, { status: 'verified', detail: 'read-back ok' }).status
    ).toBe('verified');

    const { bundle, adminToken, createMember } = await bootMultiUserServer();
    const bob = await createMember('bob_ai', 'Bob AI User', ['manager']);
    const bobPrincipal = (await bundle.kernel.resolvePrincipal(bob.token))!;

    // 1. Enable Enterprise Governance HITL for ALL AI write actions
    const govRes = await reqJson(bundle, '/api/enterprise/governance/policy', {
      method: 'PUT',
      token: adminToken,
      body: { requireHitlForAiActions: true },
    });
    expect(govRes.status).toBe(200);

    // 2. Write-level tool (official.tasks.create_task) intercepted with correlationId + argsHash + HONEST impactPreview
    const session = bundle.agentHarness.getOrCreateSession(bobPrincipal);
    const intercepted = await bundle.agentHarness.invokeToolWithGuard(
      session,
      bobPrincipal,
      'official.tasks.create_task',
      { title: 'Enterprise HITL Task', priority: 'high' }
    );
    expect(intercepted.status).toBe('pending_approval');
    if (intercepted.status !== 'pending_approval') throw new Error('Expected pending_approval');
    const ticket = intercepted.ticket;
    expect(ticket.correlationId).toMatch(/^ai_/);
    expect(ticket.argsHash).toMatch(/^[a-f0-9]{64}$/);
    expect(ticket.impactPreview?.permissionIntersection).toContain('enterprise:require_hitl_for_ai_actions');
    // P1-03: Generic harness tools without registered compensator must NOT falsely claim compensable=true
    expect(ticket.impactPreview?.compensable).toBe(false);
    expect(ticket.impactPreview?.compensationNote).toContain('不保证');

    // 3. Tampered expectedArgsHash ("approve A, execute B") -> 100% REJECTED & ticket invalidated!
    const tamperRes = await reqJson(bundle, `/api/harness/approvals/${ticket.ticketId}/resolve`, {
      method: 'POST',
      token: bob.token,
      body: { decision: 'approve', expectedArgsHash: '0'.repeat(64) },
    });
    expect(tamperRes.status).toBe(403);

    // 4. Independent read-back verification + at-most-once concurrent approval on valid ticket
    const validIntercept = await bundle.agentHarness.invokeToolWithGuard(
      session,
      bobPrincipal,
      'official.tasks.create_task',
      { title: 'Verified By Readback Task', priority: 'high' }
    );
    expect(validIntercept.status).toBe('pending_approval');
    if (validIntercept.status !== 'pending_approval') throw new Error('Expected pending_approval');

    const concurrentApprovals = await Promise.allSettled([
      bundle.agentHarness.resolveApprovalTicket(validIntercept.ticket.ticketId, 'approve', bobPrincipal, {
        expectedArgsHash: validIntercept.ticket.argsHash,
      }),
      bundle.agentHarness.resolveApprovalTicket(validIntercept.ticket.ticketId, 'approve', bobPrincipal, {
        expectedArgsHash: validIntercept.ticket.argsHash,
      }),
    ]);
    const fulfilled = concurrentApprovals.filter((r) => r.status === 'fulfilled');
    const rejected = concurrentApprovals.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    // Built-in independent read-back verifier confirms task persisted in official.tasks -> genuinely 'verified'
    if (fulfilled[0]?.status === 'fulfilled') {
      expect(fulfilled[0].value.ticket.verificationStatus).toBe('verified');
    }

    // 5. Offboarding invalidates pending ticket before execution!
    const intercepted2 = await bundle.agentHarness.invokeToolWithGuard(
      session,
      bobPrincipal,
      'official.tasks.create_task',
      { title: 'Should Never Execute After Offboarding', priority: 'medium' }
    );
    expect(intercepted2.status).toBe('pending_approval');
    if (intercepted2.status !== 'pending_approval') throw new Error('Expected pending_approval');
    await invoke(bundle, adminToken, 'official.auth-org', 'set_user_status', {
      userId: bob.userId,
      status: 'disabled',
    });
    await expect(
      bundle.agentHarness.resolveApprovalTicket(intercepted2.ticket.ticketId, 'approve', bobPrincipal, {
        expectedArgsHash: intercepted2.ticket.argsHash,
      })
    ).rejects.toThrow(/停用|离职|作废/);

    // 6. Role downgrade invalidates pending ticket before execution!
    const carol = await createMember('carol_ai', 'Carol AI User', ['manager']);
    const carolPrincipal = (await bundle.kernel.resolvePrincipal(carol.token))!;
    const carolSession = bundle.agentHarness.getOrCreateSession(carolPrincipal);
    const carolTicketRes = await bundle.agentHarness.invokeToolWithGuard(
      carolSession,
      carolPrincipal,
      'official.tasks.create_task',
      { title: 'Should Fail After Downgrade', priority: 'low' }
    );
    expect(carolTicketRes.status).toBe('pending_approval');
    if (carolTicketRes.status !== 'pending_approval') throw new Error('Expected pending_approval');
    const downgradedCarol = {
      ...carolPrincipal,
      permissions: carolPrincipal.permissions.filter((p) => p !== 'tasks.write' && p !== '*'),
    };
    await expect(
      bundle.agentHarness.resolveApprovalTicket(carolTicketRes.ticket.ticketId, 'approve', downgradedCarol, {
        expectedArgsHash: carolTicketRes.ticket.argsHash,
      })
    ).rejects.toThrow(/权限重验失败/);

    // 7. Fail-closed checks: DB failure on policy lookup returns true (fail-closed) & DB failure on ticket insert denies execution
    const origCoreQuery = bundle.kernel.db.backend.coreQuery.bind(bundle.kernel.db.backend);
    bundle.kernel.db.backend.coreQuery = async <T extends Record<string, unknown>>(sql: string, params?: unknown[]) => {
      if (sql.includes('core_enterprise_policies')) throw new Error('simulated DB connection lost');
      return origCoreQuery<T>(sql, params);
    };
    expect(await isEnterpriseWriteHitlRequired(bundle.kernel, carolPrincipal.workspaceId)).toBe(true);
    bundle.kernel.db.backend.coreQuery = origCoreQuery;

    bundle.kernel.db.backend.coreQuery = async <T extends Record<string, unknown>>(sql: string, params?: unknown[]) => {
      if (sql.includes('INSERT INTO core_ai_approval_tickets')) throw new Error('disk full');
      return origCoreQuery<T>(sql, params);
    };
    const persistFail = await bundle.agentHarness.invokeToolWithGuard(
      carolSession,
      carolPrincipal,
      'official.tasks.create_task',
      { title: 'Must Not Execute On Persist Failure', priority: 'low' }
    );
    expect(persistFail.status).toBe('denied');
    if (persistFail.status === 'denied') expect(persistFail.reason).toContain('持久化失败');
    bundle.kernel.db.backend.coreQuery = origCoreQuery;

    // 8. Real DB-backed session write quota exhaustion (turn off HITL, execute 20 real writes -> #21 denied!)
    await reqJson(bundle, '/api/enterprise/governance/policy', {
      method: 'PUT',
      token: adminToken,
      body: { requireHitlForAiActions: false },
    });
    const quotaSession = bundle.agentHarness.getOrCreateSession(carolPrincipal);
    for (let i = 0; i < AI_MAX_WRITE_TOOLS_PER_SESSION; i += 1) {
      const r = await bundle.agentHarness.invokeToolWithGuard(
        quotaSession,
        carolPrincipal,
        'official.tasks.create_task',
        { title: `Quota Task ${i + 1}`, priority: 'low' }
      );
      expect(r.status).toBe('executed');
    }
    const overSessionQuota = await bundle.agentHarness.invokeToolWithGuard(
      quotaSession,
      carolPrincipal,
      'official.tasks.create_task',
      { title: 'Quota Task 21 Must Fail', priority: 'low' }
    );
    expect(overSessionQuota.status).toBe('denied');
    if (overSessionQuota.status === 'denied') {
      expect(overSessionQuota.reason).toContain('配额');
    }

    // Per-turn cap still enforced at AI_MAX_WRITE_TOOLS_PER_TURN
    const freshSession = bundle.agentHarness.getOrCreateSession(carolPrincipal);
    const overTurnQuota = await bundle.agentHarness.invokeToolWithGuard(
      freshSession,
      carolPrincipal,
      'official.tasks.create_task',
      { title: 'Turn Cap Exceeded', priority: 'low' },
      { turnWriteCount: AI_MAX_WRITE_TOOLS_PER_TURN }
    );
    expect(overTurnQuota.status).toBe('denied');
  });

  it('Project AI PM Consistency (P0-01, P0-02, P1-05..07): fault-injected partial execution & idempotent resume, independent IM read-back, human-edit guard & partial compensation recovery', async () => {
    const { bundle, adminToken } = await bootMultiUserServer();

    const createdProj = await reqJson<{ project: { id: string; policyRevision: number } }>(
      bundle,
      '/api/projects',
      { method: 'POST', token: adminToken, body: { name: 'AI PM Consistency Project' } }
    );
    expect(createdProj.status).toBe(201);
    const projectId = createdProj.data.project.id;

    // 1. P0-01 Fault Injection: 3-task proposal fails on item #2 -> MUST enter `partial` (NOT `approved`),
    //    then `/resume` creates ONLY the missing item #2 with ZERO duplicates and reaches `approved` + `verified`!
    const propFaultRes = await reqJson<{
      proposal: { id: string; argsHash: string; correlationId: string };
    }>(bundle, `/api/projects/${projectId}/ai-pm/propose`, {
      method: 'POST',
      token: adminToken,
      body: { mode: 'extract_tasks', prompt: '完成子项Alpha；完成子项Beta；完成子项Gamma' },
    });
    expect(propFaultRes.status).toBe(201);
    const faultProp = propFaultRes.data.proposal;

    const origInvokeAction = bundle.kernel.invokeAction.bind(bundle.kernel);
    let createCallCount = 0;
    bundle.kernel.invokeAction = (async (pluginId: string, action: string, payload: Record<string, unknown>, principal) => {
      if (pluginId === 'official.tasks' && action === 'create_task') {
        createCallCount += 1;
        if (createCallCount === 2) {
          throw new Error('Injected transient tasks DB outage on item #2');
        }
      }
      return origInvokeAction(pluginId, action, payload, principal);
    }) as typeof bundle.kernel.invokeAction;

    const partialApprove = await reqJson<{
      proposal: { status: string; verificationStatus: string };
      executionResult: { expectedCount: number; createdTaskIds: string[]; verifiedTaskIds: string[] };
    }>(bundle, `/api/projects/${projectId}/ai-pm/proposals/${faultProp.id}/approve`, {
      method: 'POST',
      token: adminToken,
      body: { expectedArgsHash: faultProp.argsHash },
    });
    bundle.kernel.invokeAction = origInvokeAction;

    expect(partialApprove.status).toBe(200);
    expect(partialApprove.data.proposal.status).toBe('partial');
    expect(partialApprove.data.proposal.verificationStatus).toBe('failed');
    expect(partialApprove.data.executionResult.expectedCount).toBe(3);
    expect(partialApprove.data.executionResult.createdTaskIds).toHaveLength(2);
    expect(partialApprove.data.executionResult.verifiedTaskIds).toHaveLength(2);

    // Resume after outage recovers -> creates ONLY missing item #2 (total tasks = 3, zero duplicates!)
    const resumed = await reqJson<{
      proposal: { status: string; verificationStatus: string };
      executionResult: { createdTaskIds: string[]; verifiedTaskIds: string[]; resumed: boolean };
    }>(bundle, `/api/projects/${projectId}/ai-pm/proposals/${faultProp.id}/resume`, {
      method: 'POST',
      token: adminToken,
    });
    expect(resumed.status).toBe(200);
    expect(resumed.data.proposal.status).toBe('approved');
    expect(resumed.data.proposal.verificationStatus).toBe('verified');
    expect(resumed.data.executionResult.createdTaskIds).toHaveLength(3);
    expect(resumed.data.executionResult.verifiedTaskIds).toHaveLength(3);

    // Idempotent second resume call creates 0 extra tasks
    const resumedAgain = await reqJson<{ idempotent: boolean }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${faultProp.id}/resume`,
      { method: 'POST', token: adminToken }
    );
    expect(resumedAgain.status).toBe(200);
    expect(resumedAgain.data.idempotent).toBe(true);

    // 2. P0-02 Human-Edit Guard during Compensation:
    //    Human edits task #0 (moves status to `in_progress` & edits title) -> compensation MUST NOT delete task #0,
    //    deletes untouched tasks #1 & #2, and enters `partially_compensated` (NEVER falsely `compensated`)!
    const [editedTaskId, untouchedTask1, untouchedTask2] = resumed.data.executionResult.createdTaskIds;
    const editRes = await invoke(bundle, adminToken, 'official.tasks', 'update_task', {
      taskId: editedTaskId,
      title: '完成子项Alpha（已被人工接管推进）',
      status: 'in_progress',
    });
    expect(editRes.status).toBe(200);

    const compGuarded = await reqJson<{
      partial: boolean;
      proposal: { status: string };
      compensationResult: { deletedTaskIds: string[]; manualReviewTaskIds: string[]; failedTaskIds: string[] };
    }>(bundle, `/api/projects/${projectId}/ai-pm/proposals/${faultProp.id}/compensate`, {
      method: 'POST',
      token: adminToken,
    });
    expect(compGuarded.status).toBe(200);
    expect(compGuarded.data.partial).toBe(true);
    expect(compGuarded.data.proposal.status).toBe('partially_compensated');
    expect(compGuarded.data.compensationResult.manualReviewTaskIds).toEqual([editedTaskId]);
    expect(compGuarded.data.compensationResult.deletedTaskIds.sort()).toEqual([untouchedTask1, untouchedTask2].sort());

    // Confirm human-edited task STILL exists in official.tasks, while untouched tasks are gone!
    const liveTasksAfterComp = await invoke(bundle, adminToken, 'official.tasks', 'list_tasks', {});
    const liveTaskIds = ((liveTasksAfterComp.data.result?.tasks as Array<{ id: string }>) ?? []).map((t) => t.id);
    expect(liveTaskIds).toContain(editedTaskId);
    expect(liveTaskIds).not.toContain(untouchedTask1);
    expect(liveTaskIds).not.toContain(untouchedTask2);

    // 3. P0-02 Compensation Delete Failure & Retry Recovery:
    const propCompFailRes = await reqJson<{ proposal: { id: string; argsHash: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: '可重试补偿任务A；可重试补偿任务B' } }
    );
    const propCompFail = propCompFailRes.data.proposal;
    const approved2 = await reqJson<{ executionResult: { createdTaskIds: string[] } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${propCompFail.id}/approve`,
      { method: 'POST', token: adminToken, body: { expectedArgsHash: propCompFail.argsHash } }
    );
    expect(approved2.status).toBe(200);

    let delCalls = 0;
    bundle.kernel.invokeAction = (async (pluginId: string, action: string, payload: Record<string, unknown>, principal) => {
      if (pluginId === 'official.tasks' && action === 'delete_task_if_unmodified') {
        delCalls += 1;
        if (delCalls === 2) throw new Error('Transient delete_task_if_unmodified failure');
      }
      return origInvokeAction(pluginId, action, payload, principal);
    }) as typeof bundle.kernel.invokeAction;

    const compPart = await reqJson<{
      partial: boolean;
      proposal: { status: string };
      compensationResult: { deletedTaskIds: string[]; failedTaskIds: string[] };
    }>(bundle, `/api/projects/${projectId}/ai-pm/proposals/${propCompFail.id}/compensate`, {
      method: 'POST',
      token: adminToken,
    });
    bundle.kernel.invokeAction = origInvokeAction;

    expect(compPart.status).toBe(200);
    expect(compPart.data.partial).toBe(true);
    expect(compPart.data.proposal.status).toBe('partially_compensated');
    expect(compPart.data.compensationResult.deletedTaskIds).toHaveLength(1);
    expect(compPart.data.compensationResult.failedTaskIds).toHaveLength(1);

    // Retry compensation -> finishes remaining task and transitions cleanly to `compensated`!
    const compRetry = await reqJson<{
      partial: boolean;
      idempotent: boolean;
      proposal: { status: string };
      compensationResult: { deletedTaskIds: string[]; failedTaskIds: string[] };
    }>(bundle, `/api/projects/${projectId}/ai-pm/proposals/${propCompFail.id}/compensate`, {
      method: 'POST',
      token: adminToken,
    });
    expect(compRetry.status).toBe(200);
    expect(compRetry.data.partial).toBe(false);
    expect(compRetry.data.proposal.status).toBe('compensated');
    expect(compRetry.data.compensationResult.deletedTaskIds).toHaveLength(2);
    expect(compRetry.data.compensationResult.failedTaskIds).toHaveLength(0);

    // Next call is idempotent short-circuit
    const compIdem = await reqJson<{ idempotent: boolean }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${propCompFail.id}/compensate`,
      { method: 'POST', token: adminToken }
    );
    expect(compIdem.status).toBe(200);
    expect(compIdem.data.idempotent).toBe(true);

    // 4. P1-06 Independent IM read-back verification + non-compensable kind guard (400)
    const digestProp = await reqJson<{ proposal: { id: string; argsHash: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'standup_digest' } }
    );
    const approveDigest = await reqJson<{
      verificationStatus: string;
      verificationDetail: string;
      executionResult: { deliveryStage: string; messageId: string };
    }>(bundle, `/api/projects/${projectId}/ai-pm/proposals/${digestProp.data.proposal.id}/approve`, {
      method: 'POST',
      token: adminToken,
      body: { expectedArgsHash: digestProp.data.proposal.argsHash },
    });
    expect(approveDigest.status).toBe(200);
    expect(approveDigest.data.verificationStatus).toBe('verified');
    expect(approveDigest.data.executionResult.deliveryStage).toBe('server_persisted');
    expect(approveDigest.data.verificationDetail).toContain('本站持久化落库');

    const compDigest = await reqJson<{ code?: string }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${digestProp.data.proposal.id}/compensate`,
      { method: 'POST', token: adminToken }
    );
    expect(compDigest.status).toBe(400);
    expect(compDigest.data.code).toBe('non_compensable_kind');

    // 5. Unknown state guard (409), policyRevision drift (409), and archive batch invalidation
    const unknownProp = await reqJson<{ proposal: { id: string; argsHash: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: 'Unknown状态保护任务' } }
    );
    await reqJson(bundle, `/api/projects/${projectId}/ai-pm/proposals/${unknownProp.data.proposal.id}/approve`, {
      method: 'POST',
      token: adminToken,
      body: { expectedArgsHash: unknownProp.data.proposal.argsHash },
    });
    await bundle.kernel.db.backend.coreQuery(
      `UPDATE core_project_ai_proposals SET verification_status = 'unknown' WHERE id = $1`,
      [unknownProp.data.proposal.id]
    );
    const compUnknown = await reqJson<{ code?: string }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${unknownProp.data.proposal.id}/compensate`,
      { method: 'POST', token: adminToken }
    );
    expect(compUnknown.status).toBe(409);
    expect(compUnknown.data.code).toBe('unknown_state_compensation_blocked');

    const driftProp = await reqJson<{ proposal: { id: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: '策略漂移前提案' } }
    );
    await reqJson(bundle, `/api/projects/${projectId}`, {
      method: 'PATCH',
      token: adminToken,
      body: { description: 'Updated policy description bumping policyRevision' },
    });
    const approveDrifted = await reqJson<{ code?: string }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${driftProp.data.proposal.id}/approve`,
      { method: 'POST', token: adminToken, body: {} }
    );
    expect(approveDrifted.status).toBe(409);
    expect(approveDrifted.data.code).toBe('policy_revision_drift');

    const preArchiveProp = await reqJson<{ proposal: { id: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: '归档前待审批提案' } }
    );
    await reqJson(bundle, `/api/projects/${projectId}/archive`, {
      method: 'POST',
      token: adminToken,
      body: {},
    });
    const [archivedRow] = await bundle.kernel.db.backend.coreQuery<{ status: string }>(
      `SELECT status FROM core_project_ai_proposals WHERE id = $1`,
      [preArchiveProp.data.proposal.id]
    );
    expect(archivedRow?.status).toBe('invalidated');
  });

  it('OpenClaw Targeted P0 Gates B..F: task created + ledger write failure (0 duplicates), partial ledger init recovery, mid-resume drift/field mismatch, atomic CAS TOCTOU human-edit & missing-snapshot protection, and >200-task workspace exact lookup', async () => {
    const { bundle, adminToken } = await bootMultiUserServer();
    const createdProj = await reqJson<{ project: { id: string } }>(bundle, '/api/projects', {
      method: 'POST',
      token: adminToken,
      body: { name: 'P0 Targeted Gates Project' },
    });
    expect(createdProj.status).toBe(201);
    const projectId = createdProj.data.project.id;

    // Gate B: Task created in official.tasks, THEN ledger update fails -> /resume MUST reuse exact task via idempotencyKey (0 duplicates, 0 orphans)!
    const gateBPropRes = await reqJson<{ proposal: { id: string; argsHash: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: '账本落库中断任务1；账本落库中断任务2' } }
    );
    const gateBProp = gateBPropRes.data.proposal;
    const origCoreQuery = bundle.kernel.db.backend.coreQuery.bind(bundle.kernel.db.backend);
    let ledgerWriteFails = 0;
    bundle.kernel.db.backend.coreQuery = async <T extends Record<string, unknown>>(sql: string, params?: unknown[]) => {
      if (sql.includes("SET status = 'created', target_resource_type = 'task'") && ledgerWriteFails === 0) {
        ledgerWriteFails += 1;
        throw new Error('Injected ledger persistence failure AFTER task creation');
      }
      return origCoreQuery<T>(sql, params);
    };
    const gateBPartial = await reqJson<{ proposal: { status: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${gateBProp.id}/approve`,
      { method: 'POST', token: adminToken, body: { expectedArgsHash: gateBProp.argsHash } }
    );
    bundle.kernel.db.backend.coreQuery = origCoreQuery;
    expect(gateBPartial.status).toBe(200);
    expect(gateBPartial.data.proposal.status).toBe('partial');

    const gateBResume = await reqJson<{
      proposal: { status: string; verificationStatus: string };
      executionResult: { createdTaskIds: string[]; verifiedTaskIds: string[] };
    }>(bundle, `/api/projects/${projectId}/ai-pm/proposals/${gateBProp.id}/resume`, {
      method: 'POST',
      token: adminToken,
    });
    expect(gateBResume.status).toBe(200);
    expect(gateBResume.data.proposal.status).toBe('approved');
    expect(gateBResume.data.proposal.verificationStatus).toBe('verified');
    expect(gateBResume.data.executionResult.verifiedTaskIds).toHaveLength(2);
    // Directly inspect business table: strictly 1 task titled '账本落库中断任务1' (ZERO duplicates!)
    const allTasksB = await invoke(bundle, adminToken, 'official.tasks', 'list_tasks', { search: '账本落库中断任务1' });
    expect(((allTasksB.data.result?.tasks as Array<{ id: string }>) ?? [])).toHaveLength(1);

    // Gate C: Ledger initialization interrupted after item #0 (1 of 3 items inserted) -> /resume MUST execute all 3 items (NEVER shrink expectedCount to 1!)
    const gateCPropRes = await reqJson<{ proposal: { id: string; argsHash: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: '计划项一；计划项二；计划项三' } }
    );
    const gateCProp = gateCPropRes.data.proposal;
    let initInserts = 0;
    bundle.kernel.db.backend.coreQuery = async <T extends Record<string, unknown>>(sql: string, params?: unknown[]) => {
      if (sql.includes('INSERT INTO core_project_ai_proposal_items')) {
        initInserts += 1;
        if (initInserts >= 2) throw new Error('Injected ledger init interruption on item #2/#3');
      }
      return origCoreQuery<T>(sql, params);
    };
    const gateCPartial = await reqJson<{
      proposal: { status: string; verificationStatus: string };
      executionResult: { expectedCount: number; ledgerCount: number };
    }>(bundle, `/api/projects/${projectId}/ai-pm/proposals/${gateCProp.id}/approve`, {
      method: 'POST',
      token: adminToken,
      body: { expectedArgsHash: gateCProp.argsHash },
    });
    bundle.kernel.db.backend.coreQuery = origCoreQuery;
    expect(gateCPartial.status).toBe(200);
    expect(gateCPartial.data.proposal.status).toBe('partial');
    expect(gateCPartial.data.proposal.verificationStatus).toBe('failed');
    expect(gateCPartial.data.executionResult.expectedCount).toBe(3);
    expect(gateCPartial.data.executionResult.ledgerCount).toBe(1);

    const gateCResume = await reqJson<{
      proposal: { status: string; verificationStatus: string };
      executionResult: { expectedCount: number; verifiedTaskIds: string[] };
    }>(bundle, `/api/projects/${projectId}/ai-pm/proposals/${gateCProp.id}/resume`, {
      method: 'POST',
      token: adminToken,
    });
    expect(gateCResume.status).toBe(200);
    expect(gateCResume.data.proposal.status).toBe('approved');
    expect(gateCResume.data.proposal.verificationStatus).toBe('verified');
    expect(gateCResume.data.executionResult.expectedCount).toBe(3);
    expect(gateCResume.data.executionResult.verifiedTaskIds).toHaveLength(3);

    // Gate D: Mid-resume field drift MUST NOT mark verified, AND mid-resume policy drift aborts remaining writes!
    const gateDPropRes = await reqJson<{ proposal: { id: string; argsHash: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: '漂移校验任务A；漂移校验任务B' } }
    );
    const gateDProp = gateDPropRes.data.proposal;
    const origInvokeAction = bundle.kernel.invokeAction.bind(bundle.kernel);
    let gateDCreates = 0;
    bundle.kernel.invokeAction = (async (pluginId: string, action: string, payload: Record<string, unknown>, principal) => {
      if (pluginId === 'official.tasks' && action === 'create_task') {
        gateDCreates += 1;
        if (gateDCreates === 2) throw new Error('Fail second item before resume');
      }
      return origInvokeAction(pluginId, action, payload, principal);
    }) as typeof bundle.kernel.invokeAction;
    const gateDPart = await reqJson<{ executionResult: { createdTaskIds: string[] } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${gateDProp.id}/approve`,
      { method: 'POST', token: adminToken, body: { expectedArgsHash: gateDProp.argsHash } }
    );
    bundle.kernel.invokeAction = origInvokeAction;
    expect(gateDPart.status).toBe(200);
    const firstTaskD = gateDPart.data.executionResult.createdTaskIds[0]!;
    // Mutate task #0's title in tasks DB before resume -> resume MUST detect field mismatch and NOT mark verified!
    await invoke(bundle, adminToken, 'official.tasks', 'update_task', {
      taskId: firstTaskD,
      title: '被外部篡改的标题',
    });
    const gateDResume = await reqJson<{
      proposal: { status: string; verificationStatus: string };
      executionResult: { fieldMismatchIds?: string[] };
    }>(bundle, `/api/projects/${projectId}/ai-pm/proposals/${gateDProp.id}/resume`, {
      method: 'POST',
      token: adminToken,
    });
    expect(gateDResume.status).toBe(200);
    expect(gateDResume.data.proposal.status).toBe('partial');
    expect(gateDResume.data.proposal.verificationStatus).not.toBe('verified');
    expect(gateDResume.data.executionResult.fieldMismatchIds).toContain(firstTaskD);

    // Non-create_tasks kind MUST reject /resume with 400!
    const digestRes = await reqJson<{ proposal: { id: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'standup_digest' } }
    );
    const resumeDigest = await reqJson<{ code?: string }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${digestRes.data.proposal.id}/resume`,
      { method: 'POST', token: adminToken }
    );
    expect(resumeDigest.status).toBe(400);
    expect(resumeDigest.data.code).toBe('non_resumable_kind');

    // Gate E: Atomic CAS delete TOCTOU human-edit protection + missing initial_snapshot_json -> manual_review_required!
    const gateEPropRes = await reqJson<{ proposal: { id: string; argsHash: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: '原子保护任务1；缺快照保护任务2' } }
    );
    const gateEProp = gateEPropRes.data.proposal;
    const gateEApproved = await reqJson<{ executionResult: { createdTaskIds: string[] } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${gateEProp.id}/approve`,
      { method: 'POST', token: adminToken, body: { expectedArgsHash: gateEProp.argsHash } }
    );
    const [toctouTaskId, missingSnapTaskId] = gateEApproved.data.executionResult.createdTaskIds;

    // Nullify initial_snapshot_json on item #1 (simulating legacy pre-v2.8.1 task with missing trusted snapshot)
    await origCoreQuery(
      `UPDATE core_project_ai_proposal_items SET initial_snapshot_json = NULL WHERE proposal_id = $1 AND target_resource_id = $2`,
      [gateEProp.id, missingSnapTaskId]
    );
    // Intercept RIGHT BEFORE delete_task_if_unmodified fires to simulate human edit landing in the TOCTOU window!
    let injectedEditDone = false;
    bundle.kernel.invokeAction = (async (pluginId: string, action: string, payload: Record<string, unknown>, principal) => {
      if (pluginId === 'official.tasks' && action === 'delete_task_if_unmodified' && payload.taskId === toctouTaskId && !injectedEditDone) {
        injectedEditDone = true;
        await origInvokeAction(
          'official.tasks',
          'update_task',
          { taskId: toctouTaskId, title: '并发毫秒级人工编辑内容' },
          principal
        );
      }
      return origInvokeAction(pluginId, action, payload, principal);
    }) as typeof bundle.kernel.invokeAction;

    const gateEComp = await reqJson<{
      partial: boolean;
      proposal: { status: string };
      compensationResult: { deletedTaskIds: string[]; manualReviewTaskIds: string[] };
    }>(bundle, `/api/projects/${projectId}/ai-pm/proposals/${gateEProp.id}/compensate`, {
      method: 'POST',
      token: adminToken,
    });
    bundle.kernel.invokeAction = origInvokeAction;

    expect(gateEComp.status).toBe(200);
    expect(gateEComp.data.partial).toBe(true);
    expect(gateEComp.data.proposal.status).toBe('partially_compensated');
    expect(gateEComp.data.compensationResult.deletedTaskIds).toHaveLength(0);
    expect(gateEComp.data.compensationResult.manualReviewTaskIds.sort()).toEqual(
      [toctouTaskId, missingSnapTaskId].sort()
    );
    // Verify BOTH tasks + project resource links remain 100% intact in DB!
    const exactCheckE = await invoke(bundle, adminToken, 'official.tasks', 'get_tasks_by_ids', {
      taskIds: [toctouTaskId, missingSnapTaskId],
    });
    const tasksE = (exactCheckE.data.result?.tasks as Array<{ id: string; title: string }>) ?? [];
    expect(tasksE).toHaveLength(2);
    expect(tasksE.find((t) => t.id === toctouTaskId)?.title).toBe('并发毫秒级人工编辑内容');
    const activeLinksE = await origCoreQuery<{ resource_id: string }>(
      `SELECT resource_id FROM core_project_resources WHERE project_id = $1 AND resource_type = 'task' AND revoked = FALSE AND resource_id IN ($2, $3)`,
      [projectId, toctouTaskId, missingSnapTaskId]
    );
    expect(activeLinksE).toHaveLength(2);

    // Gate F: >200 tasks workspace (210 newer tasks pushed ahead of an older AI PM task) ->
    // older task drops out of list_tasks LIMIT 200, yet exact get_tasks_by_ids STILL verifies & accurately compensates!
    const gateFPropRes = await reqJson<{ proposal: { id: string; argsHash: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: '超200条工作区老任务验证' } }
    );
    const gateFProp = gateFPropRes.data.proposal;
    const gateFApproved = await reqJson<{
      proposal: { status: string; verificationStatus: string };
      executionResult: { createdTaskIds: string[] };
    }>(bundle, `/api/projects/${projectId}/ai-pm/proposals/${gateFProp.id}/approve`, {
      method: 'POST',
      token: adminToken,
      body: { expectedArgsHash: gateFProp.argsHash },
    });
    expect(gateFApproved.data.proposal.verificationStatus).toBe('verified');
    const oldTaskId = gateFApproved.data.executionResult.createdTaskIds[0]!;

    // Bulk insert 210 newer tasks directly so oldTaskId falls completely outside list_tasks (ORDER BY updated_at DESC LIMIT 200)!
    const adminPrincipal = (await bundle.kernel.resolvePrincipal(adminToken))!;
    const [taskSchemaRow] = await origCoreQuery<{ table_schema: string }>(
      `SELECT table_schema FROM information_schema.tables WHERE table_name = 'tasks' LIMIT 1`
    );
    const taskSchema = taskSchemaRow!.table_schema;
    const bulkValues: string[] = [];
    for (let i = 0; i < 210; i += 1) {
      bulkValues.push(
        `('tsk_bulk_${i}', '${adminPrincipal.workspaceId}', 'Bulk Filler ${i}', '', 'p2', 'todo', 'system', 'System', NOW() + INTERVAL '5 minutes', NOW() + INTERVAL '5 minutes')`
      );
    }
    await origCoreQuery(
      `INSERT INTO "${taskSchema}".tasks (id, workspace_id, title, description, priority, status, created_by, created_by_name, created_at, updated_at) VALUES ${bulkValues.join(',')}`
    );

    // Confirm oldTaskId is NOT in list_tasks (proving LIMIT 200 misses it!)
    const top200 = await invoke(bundle, adminToken, 'official.tasks', 'list_tasks', {});
    expect(((top200.data.result?.tasks as Array<{ id: string }>) ?? []).some((t) => t.id === oldTaskId)).toBe(false);

    // Human edits oldTaskId (even though it's outside top 200) -> compensate MUST detect the edit via atomic CAS (NEVER misclassify as already deleted!)
    await invoke(bundle, adminToken, 'official.tasks', 'update_task', {
      taskId: oldTaskId,
      status: 'in_progress',
    });
    const gateFComp = await reqJson<{
      partial: boolean;
      proposal: { status: string };
      compensationResult: { deletedTaskIds: string[]; manualReviewTaskIds: string[] };
    }>(bundle, `/api/projects/${projectId}/ai-pm/proposals/${gateFProp.id}/compensate`, {
      method: 'POST',
      token: adminToken,
    });
    expect(gateFComp.status).toBe(200);
    expect(gateFComp.data.partial).toBe(true);
    expect(gateFComp.data.proposal.status).toBe('partially_compensated');
    expect(gateFComp.data.compensationResult.manualReviewTaskIds).toEqual([oldTaskId]);
    const stillExistsF = await invoke(bundle, adminToken, 'official.tasks', 'get_tasks_by_ids', {
      taskIds: [oldTaskId],
    });
    expect((stillExistsF.data.result?.tasks as Array<{ id: string }>) ?? []).toHaveLength(1);

    // ==================== OpenClaw Final 3 Residual P0 Verification Cases ====================
    // Case 1 (Residual P0-01): Stale runner loses lease mid-execution -> MUST return 409 and write ZERO further tasks/ledger/links!
    const stalePropRes = await reqJson<{ proposal: { id: string; argsHash: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: '失租旧执行器项1；失租旧执行器项2' } }
    );
    const staleProp = stalePropRes.data.proposal;
    let staleLeaseExpiredOnce = false;
    bundle.kernel.invokeAction = (async (pluginId: string, action: string, payload: Record<string, unknown>, principal) => {
      const res = await origInvokeAction(pluginId, action, payload, principal);
      // Right after item #0 creates its task, simulate lease takeover by a newer execution_token!
      if (pluginId === 'official.tasks' && action === 'create_task' && !staleLeaseExpiredOnce) {
        staleLeaseExpiredOnce = true;
        await origCoreQuery(
          `UPDATE core_project_ai_proposals
           SET execution_token = 'exec_newer_winner', execution_lease_expires_at = NOW() + INTERVAL '60 seconds'
           WHERE id = $1`,
          [staleProp.id]
        );
      }
      return res;
    }) as typeof bundle.kernel.invokeAction;

    const staleOut = await reqJson(bundle, `/api/projects/${projectId}/ai-pm/proposals/${staleProp.id}/approve`, {
      method: 'POST',
      token: adminToken,
      body: { expectedArgsHash: staleProp.argsHash },
    });
    bundle.kernel.invokeAction = origInvokeAction;
    expect(staleOut.status).toBe(409);
    // Item #1 MUST NOT have been created by the fenced stale runner!
    const staleItem2Tasks = await invoke(bundle, adminToken, 'official.tasks', 'list_tasks', { search: '失租旧执行器项2' });
    expect(((staleItem2Tasks.data.result?.tasks as Array<{ id: string }>) ?? [])).toHaveLength(0);
    const [staleRowAfter] = await origCoreQuery<{ execution_token: string; status: string }>(
      `SELECT execution_token, status FROM core_project_ai_proposals WHERE id = $1`,
      [staleProp.id]
    );
    expect(staleRowAfter?.execution_token).toBe('exec_newer_winner');
    expect(staleRowAfter?.status).toBe('executing');

    // Case 1b (Atomic Write-Boundary TOCTOU Test):
    // Stale runner passes ALL pre-checks (`assertStillLeaseOwner` + ledger `executing`), then RIGHT BEFORE
    // SQL `INSERT INTO tasks` fires, a newer runner takes over and advances `fenceEpoch` -> PostgreSQL write-boundary
    // monotonic fence MUST atomically reject `INSERT INTO tasks` with ZERO rows written to `tasks`!
    const toctouFencePropRes = await reqJson<{ proposal: { id: string; argsHash: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: '写入边界原子围栏任务' } }
    );
    const toctouFenceProp = toctouFencePropRes.data.proposal;
    let fenceAdvancedBeforeInsert = false;
    bundle.kernel.invokeAction = (async (pluginId: string, action: string, payload: Record<string, unknown>, principal) => {
      // Intercept AFTER pre-checks have ALREADY passed, right BEFORE create_task executes SQL INSERT!
      if (pluginId === 'official.tasks' && action === 'create_task' && !fenceAdvancedBeforeInsert) {
        fenceAdvancedBeforeInsert = true;
        await origCoreQuery(
          `UPDATE core_project_ai_proposals
           SET execution_token = 'exec_toctou_takeover', execution_epoch = COALESCE(execution_epoch, 0) + 1,
               execution_lease_expires_at = NOW() + INTERVAL '60 seconds'
           WHERE id = $1`,
          [toctouFenceProp.id]
        );
        await origInvokeAction(
          'official.tasks',
          'advance_fence_epoch',
          { fenceKey: toctouFenceProp.id, epoch: Number(payload.fenceEpoch ?? 1) + 1 },
          principal
        );
      }
      return origInvokeAction(pluginId, action, payload, principal);
    }) as typeof bundle.kernel.invokeAction;

    const toctouFenceOut = await reqJson(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${toctouFenceProp.id}/approve`,
      { method: 'POST', token: adminToken, body: { expectedArgsHash: toctouFenceProp.argsHash } }
    );
    bundle.kernel.invokeAction = origInvokeAction;
    expect(toctouFenceOut.status).toBe(409);
    // Confirm ZERO tasks were inserted into `tasks` table by the stale runner!
    const fencedTasks = await invoke(bundle, adminToken, 'official.tasks', 'list_tasks', {
      search: '写入边界原子围栏任务',
    });
    expect(((fencedTasks.data.result?.tasks as Array<{ id: string }>) ?? [])).toHaveLength(0);

    // Case 1c (Zero-Window Gap Between Lease Takeover & advance_fence_epoch):
    // Even if a successor took over after Runner 1's lease expired AND `advance_fence_epoch` HAS NOT RUN YET,
    // Runner 1's own `fenceLeaseExpiresAt <= NOW()` inside PostgreSQL CTE MUST atomically block `INSERT INTO tasks` (0 rows)!
    const gapPropRes = await reqJson<{ proposal: { id: string; argsHash: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: '租约过期零窗口拦截任务' } }
    );
    const gapProp = gapPropRes.data.proposal;
    const pastDeadline = new Date(Date.now() - 2000).toISOString();
    let expiredLeaseInjected = false;
    bundle.kernel.invokeAction = (async (pluginId: string, action: string, payload: Record<string, unknown>, principal) => {
      // Simulate Runner 1's lease having just expired BEFORE `advance_fence_epoch` is ever called by Runner 2!
      if (pluginId === 'official.tasks' && action === 'create_task' && !expiredLeaseInjected) {
        expiredLeaseInjected = true;
        return origInvokeAction(
          pluginId,
          action,
          { ...payload, fenceLeaseExpiresAt: pastDeadline },
          principal
        );
      }
      return origInvokeAction(pluginId, action, payload, principal);
    }) as typeof bundle.kernel.invokeAction;

    const gapOut = await reqJson(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${gapProp.id}/approve`,
      { method: 'POST', token: adminToken, body: { expectedArgsHash: gapProp.argsHash } }
    );
    bundle.kernel.invokeAction = origInvokeAction;
    expect(gapOut.status).toBe(409);
    const gapTasks = await invoke(bundle, adminToken, 'official.tasks', 'list_tasks', {
      search: '租约过期零窗口拦截任务',
    });
    expect(((gapTasks.data.result?.tasks as Array<{ id: string }>) ?? [])).toHaveLength(0);

    // Case 2 (Residual P0-02): Approved plan left assigneeId & dueDate NULL; human populates them -> MUST NOT be marked `verified`!
    const nullFieldPropRes = await reqJson<{ proposal: { id: string; argsHash: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: '空字段校验任务A；空字段校验任务B' } }
    );
    const nullFieldProp = nullFieldPropRes.data.proposal;
    let nfCalls = 0;
    bundle.kernel.invokeAction = (async (pluginId: string, action: string, payload: Record<string, unknown>, principal) => {
      if (pluginId === 'official.tasks' && action === 'create_task') {
        nfCalls += 1;
        if (nfCalls === 2) throw new Error('Fail item #2 so we can test resume field check');
      }
      return origInvokeAction(pluginId, action, payload, principal);
    }) as typeof bundle.kernel.invokeAction;
    const nfPart = await reqJson<{ executionResult: { createdTaskIds: string[] } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${nullFieldProp.id}/approve`,
      { method: 'POST', token: adminToken, body: { expectedArgsHash: nullFieldProp.argsHash } }
    );
    bundle.kernel.invokeAction = origInvokeAction;
    const nfTask0 = nfPart.data.executionResult.createdTaskIds[0]!;
    // Human populates previously-NULL assigneeId & dueDate on task #0
    await invoke(bundle, adminToken, 'official.tasks', 'update_task', {
      taskId: nfTask0,
      assigneeId: adminPrincipal.id,
      dueDate: '2027-01-15',
    });
    const nfResume = await reqJson<{
      proposal: { status: string; verificationStatus: string };
      executionResult: { fieldMismatchIds?: string[] };
    }>(bundle, `/api/projects/${projectId}/ai-pm/proposals/${nullFieldProp.id}/resume`, {
      method: 'POST',
      token: adminToken,
    });
    expect(nfResume.status).toBe(200);
    expect(nfResume.data.proposal.status).toBe('partial');
    expect(nfResume.data.proposal.verificationStatus).not.toBe('verified');
    expect(nfResume.data.executionResult.fieldMismatchIds).toContain(nfTask0);

    // Case 3 (Residual P0-03): Ledger persistence fails after create_task -> human edits task -> /resume gets `reused: true`
    // MUST NOT poison initial_snapshot_json with edited version -> subsequent /compensate MUST protect human edits (`manual_review_required`)!
    const poisonPropRes = await reqJson<{ proposal: { id: string; argsHash: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: '防快照投毒任务' } }
    );
    const poisonProp = poisonPropRes.data.proposal;
    let createdTaskIdBeforeLedgerFail = '';
    let ledgerFailCount = 0;
    bundle.kernel.invokeAction = (async (pluginId: string, action: string, payload: Record<string, unknown>, principal) => {
      const res = await origInvokeAction(pluginId, action, payload, principal);
      if (pluginId === 'official.tasks' && action === 'create_task' && !createdTaskIdBeforeLedgerFail) {
        createdTaskIdBeforeLedgerFail = String((res as { task?: { id?: string } })?.task?.id ?? '');
      }
      return res;
    }) as typeof bundle.kernel.invokeAction;
    bundle.kernel.db.backend.coreQuery = async <T extends Record<string, unknown>>(sql: string, params?: unknown[]) => {
      if (sql.includes("SET status = 'created', target_resource_type = 'task'") && ledgerFailCount === 0) {
        ledgerFailCount += 1;
        throw new Error('Ledger write failed after task creation');
      }
      return origCoreQuery<T>(sql, params);
    };
    const poisonApprove = await reqJson<{ proposal: { status: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${poisonProp.id}/approve`,
      { method: 'POST', token: adminToken, body: { expectedArgsHash: poisonProp.argsHash } }
    );
    bundle.kernel.invokeAction = origInvokeAction;
    bundle.kernel.db.backend.coreQuery = origCoreQuery;
    expect(poisonApprove.data.proposal.status).toBe('failed');
    expect(createdTaskIdBeforeLedgerFail).toMatch(/^tsk_/);

    // Human edits the newly created task BEFORE /resume runs!
    await invoke(bundle, adminToken, 'official.tasks', 'update_task', {
      taskId: createdTaskIdBeforeLedgerFail,
      title: '防快照投毒任务（人工紧急补充需求）',
      status: 'in_progress',
    });

    // Now /resume runs -> create_task returns { reused: true, version: 2 } -> MUST set initial_snapshot_json = NULL!
    const poisonResume = await reqJson<{ proposal: { status: string; verificationStatus: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${poisonProp.id}/resume`,
      { method: 'POST', token: adminToken }
    );
    expect(poisonResume.status).toBe(200);
    expect(poisonResume.data.proposal.verificationStatus).not.toBe('verified');
    const [poisonLedger] = await origCoreQuery<{ initial_snapshot_json: string | null }>(
      `SELECT initial_snapshot_json FROM core_project_ai_proposal_items WHERE proposal_id = $1 LIMIT 1`,
      [poisonProp.id]
    );
    expect(poisonLedger?.initial_snapshot_json).toBeNull();

    // Subsequent /compensate MUST protect the human-edited task (manual_review_required, NEVER delete!)
    const poisonComp = await reqJson<{
      partial: boolean;
      proposal: { status: string };
      compensationResult: { deletedTaskIds: string[]; manualReviewTaskIds: string[] };
    }>(bundle, `/api/projects/${projectId}/ai-pm/proposals/${poisonProp.id}/compensate`, {
      method: 'POST',
      token: adminToken,
    });
    expect(poisonComp.status).toBe(200);
    expect(poisonComp.data.partial).toBe(true);
    expect(poisonComp.data.proposal.status).toBe('partially_compensated');
    expect(poisonComp.data.compensationResult.deletedTaskIds).toHaveLength(0);
    expect(poisonComp.data.compensationResult.manualReviewTaskIds).toEqual([createdTaskIdBeforeLedgerFail]);
    const survivedTask = await invoke(bundle, adminToken, 'official.tasks', 'get_tasks_by_ids', {
      taskIds: [createdTaskIdBeforeLedgerFail],
    });
    expect(((survivedTask.data.result?.tasks as Array<{ title: string }>) ?? [])[0]?.title).toBe(
      '防快照投毒任务（人工紧急补充需求）'
    );
  });

  it('Docs Unified CAS, Atomic Revisions & Multi-Consumer ACL Enforcement (P1-08, P1-10, P1-23, P1-24)', async () => {
    const { bundle, adminToken, workspaceId, createMember } = await bootMultiUserServer();
    const alice = await createMember('alice_doc', 'Alice Editor', ['member']);
    const bob = await createMember('bob_doc', 'Bob Editor', ['member']);

    const createdDoc = await invoke(bundle, adminToken, 'official.docs', 'create_doc', {
      title: 'Concurrency & ACL Guard Spec',
      contentMd: '# Initial v1\n\nSecret keyword: QUANTUM_ALPHA_9981',
    });
    expect(createdDoc.status).toBe(200);
    const docId = String((createdDoc.data.result?.doc as { id: string }).id);

    await invoke(bundle, adminToken, 'official.docs', 'update_share_settings', {
      docId,
      shareScope: 'restricted',
    });
    await invoke(bundle, adminToken, 'official.docs', 'upsert_doc_collaborator', {
      docId,
      userId: alice.userId,
      accessLevel: 'edit',
    });
    await invoke(bundle, adminToken, 'official.docs', 'upsert_doc_collaborator', {
      docId,
      userId: bob.userId,
      accessLevel: 'edit',
    });

    // 1. 8 concurrent updates with expectedVersion = 1 -> strictly 1x 200, 7x 409!
    const concurrentWrites = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        invoke(bundle, idx % 2 === 0 ? alice.token : bob.token, 'official.docs', 'update_doc', {
          docId,
          title: 'Concurrency & ACL Guard Spec',
          contentMd: `# Writer #${idx}\n\nSecret keyword: QUANTUM_ALPHA_9981`,
          expectedVersion: 1,
          preferredSource: 'markdown',
        })
      )
    );
    expect(concurrentWrites.filter((r) => r.status === 200)).toHaveLength(1);
    const conflicts = concurrentWrites.filter((r) => r.status === 409);
    expect(conflicts).toHaveLength(7);
    expect(conflicts[0]?.data.conflict?.currentVersion).toBe(2);

    // 2. P1-08 Unified CAS: even legacy calls OMITTING expectedVersion cannot silently overwrite under concurrency!
    const legacyConcurrent = await Promise.all(
      Array.from({ length: 4 }, (_, idx) =>
        invoke(bundle, idx % 2 === 0 ? alice.token : bob.token, 'official.docs', 'update_doc', {
          docId,
          contentMd: `# Legacy Writer #${idx}\n\nSecret keyword: QUANTUM_ALPHA_9981`,
          preferredSource: 'markdown',
        })
      )
    );
    expect(legacyConcurrent.filter((r) => r.status === 200)).toHaveLength(1);
    expect(legacyConcurrent.filter((r) => r.status === 409)).toHaveLength(3);

    // 3. P1-08 appendContent CAS retry loop preserves ALL 4 concurrent appends AND records matching revisions!
    const docsCap = bundle.kernel.getCapability<DocsCapabilityV1>('cap:docs/v1')!;
    const alicePrincipal = (await bundle.kernel.resolvePrincipal(alice.token))!;
    const appendResults = await Promise.all(
      ['APPEND_TOKEN_1', 'APPEND_TOKEN_2', 'APPEND_TOKEN_3', 'APPEND_TOKEN_4'].map((tok) =>
        docsCap.appendContent!({
          workspaceId,
          docId,
          markdown: tok,
          authorId: alicePrincipal.id,
          principal: alicePrincipal,
        })
      )
    );
    expect(appendResults.every((r) => r.ok)).toBe(true);
    const afterAppends = await invoke(bundle, alice.token, 'official.docs', 'get_doc', { docId });
    const appendedDoc = afterAppends.data.result?.doc as { version: number; contentMd: string };
    expect(appendedDoc.version).toBe(7); // v1 -> v2 (8x) -> v3 (4x) -> v4..v7 (4 appends)
    for (const tok of ['APPEND_TOKEN_1', 'APPEND_TOKEN_2', 'APPEND_TOKEN_3', 'APPEND_TOKEN_4']) {
      expect(appendedDoc.contentMd).toContain(tok);
    }
    const revisions = (afterAppends.data.result?.revisions as Array<{ version: number }>) ?? [];
    expect(revisions.map((r) => r.version).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7]);

    // 4. forceOverwrite manage gate + exact overwrittenVersion audit + prior revision preserved!
    const unauthorizedForce = await invoke(bundle, alice.token, 'official.docs', 'update_doc', {
      docId,
      title: 'Concurrency & ACL Guard Spec',
      contentMd: '# Unauthorized Force Overwrite',
      expectedVersion: 1,
      forceOverwrite: true,
      preferredSource: 'markdown',
    });
    expect(unauthorizedForce.status).toBe(403);

    const forced = await invoke(bundle, adminToken, 'official.docs', 'update_doc', {
      docId,
      title: 'Concurrency & ACL Guard Spec',
      contentMd: '# Force Merged v8\n\nSecret keyword: QUANTUM_ALPHA_9981',
      expectedVersion: 1,
      forceOverwrite: true,
      preferredSource: 'markdown',
    });
    expect(forced.status).toBe(200);
    expect((forced.data.result?.doc as { version: number }).version).toBe(8);
    const auditLogs = bundle.kernel.audit.list(50);
    const forceAudit = auditLogs.find((a) => a.action === 'docs.update.force_overwrite' && a.resource === docId);
    expect(forceAudit?.metadata?.overwrittenVersion).toBe(7);
    expect(auditLogs.some((a) => a.action === 'docs.update.force_overwrite_denied' && a.resource === docId)).toBe(true);

    // 5. Multi-Consumer ACL Enforcement BEFORE & AFTER revocation:
    //    Global search, AI search_docs, cap:docs/v1.searchDocuments (used by automation), cap:docs/v1.getDocument, restore_revision
    const bobPrincipal = (await bundle.kernel.resolvePrincipal(bob.token))!;
    const bobSession = bundle.agentHarness.getOrCreateSession(bobPrincipal);

    const searchBefore = await reqJson<{ results: Array<{ id: string }> }>(
      bundle,
      '/api/search?q=QUANTUM_ALPHA_9981',
      { token: bob.token }
    );
    expect(searchBefore.data.results.some((r) => r.id === `doc:${docId}`)).toBe(true);

    const capSearchBefore = await docsCap.searchDocuments({
      workspaceId,
      query: 'QUANTUM_ALPHA_9981',
      principal: bobPrincipal,
    });
    expect(capSearchBefore.some((d) => d.id === docId)).toBe(true);

    // Anonymous/omitted principal on cap:docs/v1 MUST fail-closed and NEVER leak restricted docs!
    const capAnonSearch = await docsCap.searchDocuments({ workspaceId, query: 'QUANTUM_ALPHA_9981' });
    expect(capAnonSearch.some((d) => d.id === docId)).toBe(false);
    expect(await docsCap.getDocument({ workspaceId, docId })).toBeNull();

    // Revoke Bob's collaborator access -> post-commit read across EVERY consumer returns 0 hits / null / 403!
    const revokeBob = await invoke(bundle, adminToken, 'official.docs', 'remove_doc_collaborator', {
      docId,
      userId: bob.userId,
    });
    expect(revokeBob.status).toBe(200);

    const searchAfter = await reqJson<{ results: Array<{ id: string }> }>(
      bundle,
      '/api/search?q=QUANTUM_ALPHA_9981',
      { token: bob.token }
    );
    expect(searchAfter.data.results.some((r) => r.id === `doc:${docId}`)).toBe(false);

    const aiSearchAfter = await bundle.agentHarness.invokeToolWithGuard(
      bobSession,
      bobPrincipal,
      'official.docs.search_docs',
      { query: 'QUANTUM_ALPHA_9981' }
    );
    expect(aiSearchAfter.status).toBe('executed');
    if (aiSearchAfter.status === 'executed') {
      const docs = (aiSearchAfter.result as { docs?: Array<{ id: string }> }).docs ?? [];
      expect(docs.some((d) => d.id === docId)).toBe(false);
    }

    const capSearchAfter = await docsCap.searchDocuments({
      workspaceId,
      query: 'QUANTUM_ALPHA_9981',
      principal: bobPrincipal,
    });
    expect(capSearchAfter.some((d) => d.id === docId)).toBe(false);
    expect(await docsCap.getDocument({ workspaceId, docId, principal: bobPrincipal })).toBeNull();

    const restoreAfterRevoke = await invoke(bundle, bob.token, 'official.docs', 'restore_revision', {
      docId,
      revisionId: 'rev_nonexistent_probe',
    });
    expect(restoreAfterRevoke.status).toBe(403);

    const writeAfterRevoke = await invoke(bundle, bob.token, 'official.docs', 'update_doc', {
      docId,
      contentMd: 'Should be blocked',
      expectedVersion: 8,
    });
    expect(writeAfterRevoke.status).toBe(403);
  });

  it('Markdown Semantic Structural Fidelity & Pure Conversion Microbenchmark (P1-11, P1-12 — cleanly separated from browser render)', () => {
    const goldenMd = [
      '# NebulaLoom v2.8.1 Semantic Corpus',
      '',
      '## 1. Inline Formatting, Escapes & Math',
      '',
      'Price is \\$100 and **bold** + *italic* + ~~strike~~ + `inline_code` with inline formula $E = mc^2$ and link [NebulaLoom](https://nebulaloom.com).',
      '',
      '$$',
      '\\Theta(t) = W_{\\text{core}} + \\sum_{i=1}^{N} \\alpha_i x_i',
      '$$',
      '',
      '## 2. Aligned GFM Table',
      '',
      '| Module | Owner | Status |',
      '| :--- | :---: | ---: |',
      '| AI Harness | Platform | Ready |',
      '| Docs Engine | Core | Verified |',
      '',
      '## 3. Multi-Level Nested & Task Lists',
      '',
      '- [x] Atomic 409 concurrency',
      '  - [ ] Nested verification sub-item',
      '- [ ] Verify 3x roundtrip',
      '',
      '1. Top ordered step',
      '   1. Sub ordered step',
      '2. Second top step',
      '',
      '## 4. Custom Callouts, Code & Mermaid',
      '',
      '> [!WARNING] 权限边界提醒',
      '> Revoked documents vanish from global search, AI retrieval, and automation consumers immediately after commit.',
      '',
      '```typescript',
      'export function add(a: number, b: number): number {',
      '  return a + b;',
      '}',
      '```',
      '',
      '```mermaid',
      'flowchart TD',
      '  A["Proposal"] --> B["Human Approval"]',
      '  B --> C["Verified Execution"]',
      '```',
    ].join('\n');

    // A. 3 consecutive converter roundtrips: fixed-point idempotence
    const html1 = markdownToHtml(goldenMd);
    const md1 = htmlToMarkdown(html1);
    const html2 = markdownToHtml(md1);
    const md2 = htmlToMarkdown(html2);
    const html3 = markdownToHtml(md2);
    const md3 = htmlToMarkdown(html3);

    expect(md2).toBe(md1);
    expect(md3).toBe(md2);
    expect(html3).toBe(html2);

    // B. Original semantic structural equivalence (checks structure lost on pass 1, not just pass 2==3!)
    expect(md3).toContain('# NebulaLoom v2.8.1 Semantic Corpus');
    expect(md3).toContain('$100');
    expect(md3).toContain('**bold**');
    expect(md3).toContain('*italic*');
    expect(md3).toContain('~~strike~~');
    expect(md3).toContain('`inline_code`');
    expect(md3).toContain('[NebulaLoom](https://nebulaloom.com)');
    expect(md3).toContain('$E = mc^2$');
    expect(md3).toContain('\\Theta(t) = W_{\\text{core}} + \\sum_{i=1}^{N} \\alpha_i x_i');
    // Table alignments left / center / right preserved!
    expect(md3).toMatch(/\|\s*:?-{3,}\s*\|\s*:-{3,}:\s*\|\s*-{3,}:\s*\|/);
    // Multi-level task & ordered list hierarchy preserved!
    expect(md3).toContain('- [x] Atomic 409 concurrency');
    expect(md3).toMatch(/^\s{2,}-\s+\[ \]\s+Nested verification sub-item/m);
    expect(md3).toContain('- [ ] Verify 3x roundtrip');
    expect(md3).toMatch(/^1\.\s+Top ordered step/m);
    expect(md3).toMatch(/^\s{2,}1\.\s+Sub ordered step/m);
    // Custom Callout type AND custom title preserved!
    expect(md3).toContain('> [!WARNING] 权限边界提醒');
    // Code fence language + Mermaid full graph body preserved!
    expect(md3).toContain('```typescript');
    expect(md3).toContain('return a + b;');
    expect(md3).toContain('```mermaid');
    expect(md3).toContain('flowchart TD');
    expect(md3).toContain('A["Proposal"] --> B["Human Approval"]');
    expect(md3).toContain('B --> C["Verified Execution"]');

    // C. Pure Markdown->HTML string conversion microbenchmark (~150KB, 400 sections).
    //    NOTE: Explicitly measures string conversion only; real browser DOM paint & typing p95 are verified separately in Chromium.
    const section = [
      '## Architecture Section',
      '',
      'Detailed paragraph with **emphasis**, `codeToken`, and formula $\\Delta x = v_0 t + \\frac{1}{2}at^2$.',
      '',
      '| Key | Value | Notes |',
      '| :--- | :---: | ---: |',
      '| Latency | 12ms | Nominal |',
      '| Errors | 0 | Verified |',
      '',
      '- [x] Check item A',
      '- [ ] Check item B',
      '',
    ].join('\n');
    const largeMd = Array.from({ length: 400 }, (_, i) => section.replace('Section', `Section ${i + 1}`)).join('\n');
    expect(largeMd.length).toBeGreaterThan(100_000);

    const t0 = performance.now();
    const largeHtml = markdownToHtml(largeMd);
    const convertMs = performance.now() - t0;
    expect(largeHtml.length).toBeGreaterThan(100_000);
    expect(convertMs).toBeLessThan(1000);
  });
});
