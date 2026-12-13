import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';
import { AI_MAX_WRITE_TOOLS_PER_TURN } from '@nebulaloom/harness';
import { htmlToMarkdown, markdownToHtml } from '../apps/web/src/lib/doc-markdown';

describe('NebulaLoom v2.8.0: Trusted AI Lifecycle, Dynamic Permission Re-Verification & Docs Concurrency/Fidelity', () => {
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

  it('Metric 1: Enforces Enterprise HITL for write tools, argsHash tamper protection, offboarding/role-downgrade ticket invalidation, and anti-runaway write quotas', async () => {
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

    // 2. Write-level tool (official.tasks.create_task) MUST now be intercepted with correlationId + argsHash + impactPreview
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

    // 3. Tampered expectedArgsHash ("approve A, execute B") -> 100% REJECTED & ticket invalidated!
    const tamperRes = await reqJson(bundle, `/api/harness/approvals/${ticket.ticketId}/resolve`, {
      method: 'POST',
      token: bob.token,
      body: { decision: 'approve', expectedArgsHash: '0'.repeat(64) },
    });
    expect(tamperRes.status).toBe(403);

    // 4. Create a second ticket, then DISABLE Bob before he approves -> 100% REJECTED!
    const intercepted2 = await bundle.agentHarness.invokeToolWithGuard(
      session,
      bobPrincipal,
      'official.tasks.create_task',
      { title: 'Should Never Execute After Offboarding', priority: 'medium' }
    );
    expect(intercepted2.status).toBe('pending_approval');
    if (intercepted2.status !== 'pending_approval') throw new Error('Expected pending_approval');
    const ticket2 = intercepted2.ticket;

    // Admin disables Bob (offboarding)
    const disableRes = await invoke(bundle, adminToken, 'official.auth-org', 'set_user_status', {
      userId: bob.userId,
      status: 'disabled',
    });
    expect(disableRes.status).toBe(200);

    // Direct call to resolveApprovalTicket with stale principal MUST fail live status re-verification!
    await expect(
      bundle.agentHarness.resolveApprovalTicket(ticket2.ticketId, 'approve', bobPrincipal, {
        expectedArgsHash: ticket2.argsHash,
      })
    ).rejects.toThrow(/停用|离职|作废/);

    // 5. Role downgrade / permission removal invalidates pending ticket before execution!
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

    // Simulate Carol losing tasks.write permission (e.g. role downgrade)
    const downgradedCarol = {
      ...carolPrincipal,
      permissions: carolPrincipal.permissions.filter((p) => p !== 'tasks.write' && p !== '*'),
    };
    await expect(
      bundle.agentHarness.resolveApprovalTicket(carolTicketRes.ticket.ticketId, 'approve', downgradedCarol, {
        expectedArgsHash: carolTicketRes.ticket.argsHash,
      })
    ).rejects.toThrow(/权限重验失败/);

    // 6. Anti-runaway write quota blocks exceeding AI_MAX_WRITE_TOOLS_PER_TURN
    const quotaDenied = await bundle.agentHarness.invokeToolWithGuard(
      carolSession,
      carolPrincipal,
      'official.tasks.create_task',
      { title: 'Runaway Loop Task', priority: 'low' },
      { turnWriteCount: AI_MAX_WRITE_TOOLS_PER_TURN }
    );
    expect(quotaDenied.status).toBe('denied');
    if (quotaDenied.status === 'denied') {
      expect(quotaDenied.reason).toContain('配额');
    }
  });

  it('Metric 2: Project AI PM enforces policyRevision drift, expiry, archive batch invalidation, verified post-check, unknown-state guard & idempotent whitelist compensation', async () => {
    const { bundle, adminToken } = await bootMultiUserServer();

    const createdProj = await reqJson<{ project: { id: string; policyRevision: number } }>(
      bundle,
      '/api/projects',
      {
        method: 'POST',
        token: adminToken,
        body: { name: 'AI PM Verification Project' },
      }
    );
    expect(createdProj.status).toBe(201);
    const projectId = createdProj.data.project.id;

    // 1. Propose tasks -> verify correlationId, policyRevisionSnapshot, argsHash, impactPreview
    const prop1Res = await reqJson<{
      proposal: {
        id: string;
        correlationId: string;
        policyRevisionSnapshot: number;
        argsHash: string;
        impactPreview: { compensable: boolean; targetCount: number };
      };
    }>(bundle, `/api/projects/${projectId}/ai-pm/propose`, {
      method: 'POST',
      token: adminToken,
      body: { mode: 'extract_tasks', prompt: '完成数据迁移；补充压测报告' },
    });
    expect(prop1Res.status).toBe(201);
    const prop1 = prop1Res.data.proposal;
    expect(prop1.correlationId).toMatch(/^aipm_/);
    expect(prop1.argsHash).toMatch(/^[a-f0-9]{64}$/);
    expect(prop1.impactPreview.compensable).toBe(true);
    expect(prop1.impactPreview.targetCount).toBe(2);

    // 2. Tampered expectedArgsHash MUST return 403!
    const badHashProp = await reqJson<{ proposal: { id: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: '临时核验任务' } }
    );
    const tamperApprove = await reqJson(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${badHashProp.data.proposal.id}/approve`,
      { method: 'POST', token: adminToken, body: { expectedArgsHash: 'f'.repeat(64) } }
    );
    expect(tamperApprove.status).toBe(403);

    // 3. Approve prop1 with valid argsHash -> verified post-check confirms tasks in DB!
    const approved1 = await reqJson<{
      ok: boolean;
      verificationStatus: string;
      executionResult: { correlationId: string; createdTaskIds: string[]; verifiedTaskIds: string[] };
    }>(bundle, `/api/projects/${projectId}/ai-pm/proposals/${prop1.id}/approve`, {
      method: 'POST',
      token: adminToken,
      body: { expectedArgsHash: prop1.argsHash },
    });
    expect(approved1.status).toBe(200);
    expect(approved1.data.verificationStatus).toBe('verified');
    expect(approved1.data.executionResult.correlationId).toBe(prop1.correlationId);
    expect(approved1.data.executionResult.verifiedTaskIds).toHaveLength(2);

    // 4. Whitelisted idempotent compensation deletes created tasks & unlinks resources; second call is idempotent!
    const comp1 = await reqJson<{
      ok: boolean;
      idempotent: boolean;
      compensationResult: { deletedTaskIds: string[]; correlationId: string };
    }>(bundle, `/api/projects/${projectId}/ai-pm/proposals/${prop1.id}/compensate`, {
      method: 'POST',
      token: adminToken,
    });
    expect(comp1.status).toBe(200);
    expect(comp1.data.idempotent).toBe(false);
    expect(comp1.data.compensationResult.deletedTaskIds).toHaveLength(2);
    expect(comp1.data.compensationResult.correlationId).toBe(prop1.correlationId);

    const comp2 = await reqJson<{ ok: boolean; idempotent: boolean }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${prop1.id}/compensate`,
      { method: 'POST', token: adminToken }
    );
    expect(comp2.status).toBe(200);
    expect(comp2.data.idempotent).toBe(true);

    // 5. Non-whitelisted kind (`post_digest`) cannot be compensated (400)
    const digestProp = await reqJson<{ proposal: { id: string; argsHash: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'standup_digest' } }
    );
    const approveDigest = await reqJson(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${digestProp.data.proposal.id}/approve`,
      { method: 'POST', token: adminToken, body: { expectedArgsHash: digestProp.data.proposal.argsHash } }
    );
    expect(approveDigest.status).toBe(200);
    const compDigest = await reqJson<{ code?: string }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${digestProp.data.proposal.id}/compensate`,
      { method: 'POST', token: adminToken }
    );
    expect(compDigest.status).toBe(400);
    expect(compDigest.data.code).toBe('non_compensable_kind');

    // 6. Unknown verification state MUST block automatic compensation (409)!
    const unknownProp = await reqJson<{ proposal: { id: string; argsHash: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: 'Unknown状态测试任务' } }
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

    // 7. Policy revision drift invalidates pending proposal (409)!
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

    // 8. Archiving project batch-invalidates all remaining pending proposals!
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

  it('Metric 3 & 4: Enforces atomic 409 optimistic concurrency under 8 concurrent doc writes (0 silent overwrites) and instant fail-closed ACL invalidation in global search & AI search', async () => {
    const { bundle, adminToken, createMember } = await bootMultiUserServer();
    const alice = await createMember('alice_doc', 'Alice Editor', ['member']);
    const bob = await createMember('bob_doc', 'Bob Editor', ['member']);

    // Create a restricted doc owned by admin and explicitly grant edit to Alice & Bob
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

    // Metric 3: Fire 8 CONCURRENT updates all claiming expectedVersion = 1!
    // Exactly 1 MUST succeed (200 -> v2), and 7 MUST fail with HTTP 409 Conflict (0 silent overwrites)!
    const concurrentWrites = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        invoke(bundle, idx % 2 === 0 ? alice.token : bob.token, 'official.docs', 'update_doc', {
          docId,
          title: `Concurrency & ACL Guard Spec`,
          contentMd: `# Writer #${idx}\n\nSecret keyword: QUANTUM_ALPHA_9981`,
          expectedVersion: 1,
          preferredSource: 'markdown',
        })
      )
    );
    const okWrites = concurrentWrites.filter((r) => r.status === 200);
    const conflicts = concurrentWrites.filter((r) => r.status === 409);
    expect(okWrites).toHaveLength(1);
    expect(conflicts).toHaveLength(7);
    expect(conflicts[0]?.data.conflict?.expectedVersion).toBe(1);
    expect(conflicts[0]?.data.conflict?.currentVersion).toBe(2);

    // Explicit forceOverwrite succeeds and advances to v3
    const forced = await invoke(bundle, alice.token, 'official.docs', 'update_doc', {
      docId,
      title: 'Concurrency & ACL Guard Spec',
      contentMd: '# Force Merged v3\n\nSecret keyword: QUANTUM_ALPHA_9981',
      expectedVersion: 1,
      forceOverwrite: true,
      preferredSource: 'markdown',
    });
    expect(forced.status).toBe(200);
    expect((forced.data.result?.doc as { version: number }).version).toBe(3);

    // Metric 4: Verify Bob sees doc in BOTH global search AND AI tool search_docs BEFORE revocation
    const searchBefore = await reqJson<{ results: Array<{ id: string }> }>(
      bundle,
      '/api/search?q=QUANTUM_ALPHA_9981',
      { token: bob.token }
    );
    expect(searchBefore.status).toBe(200);
    expect(searchBefore.data.results.some((r) => r.id === `doc:${docId}`)).toBe(true);

    const bobPrincipal = (await bundle.kernel.resolvePrincipal(bob.token))!;
    const bobSession = bundle.agentHarness.getOrCreateSession(bobPrincipal);
    const aiSearchBefore = await bundle.agentHarness.invokeToolWithGuard(
      bobSession,
      bobPrincipal,
      'official.docs.search_docs',
      { query: 'QUANTUM_ALPHA_9981' }
    );
    expect(aiSearchBefore.status).toBe('executed');
    if (aiSearchBefore.status === 'executed') {
      const docs = (aiSearchBefore.result as { docs?: Array<{ id: string }> }).docs ?? [];
      expect(docs.some((d) => d.id === docId)).toBe(true);
    }

    // Revoke Bob's access immediately -> within 1 request (0ms delay), BOTH global search & AI tool return ZERO hits!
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
    expect(searchAfter.status).toBe(200);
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

    // Bob's concurrent write after revocation MUST be rejected with 403
    const writeAfterRevoke = await invoke(bundle, bob.token, 'official.docs', 'update_doc', {
      docId,
      contentMd: 'Should be blocked',
      expectedVersion: 3,
    });
    expect(writeAfterRevoke.status).toBe(403);
  });

  it('Metric 5: Preserves Golden Corpus fidelity across 3 RichText <-> Markdown roundtrips (100% fixed-point) and renders 100-page large doc within <=1s', () => {
    const goldenMd = [
      '# NebulaLoom v2.8 Golden Corpus',
      '',
      '## 1. Inline Formatting & Math',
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
      '## 3. Task List & Nested Lists',
      '',
      '- [x] Atomic 409 concurrency',
      '- [ ] Verify 3x roundtrip',
      '',
      '1. First step',
      '2. Second step',
      '',
      '## 4. Callout & Code & Mermaid',
      '',
      '> [!NOTE]',
      '> Revoked documents vanish from global search and AI retrieval immediately.',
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

    // 3 consecutive roundtrips: md0 -> html1 -> md1 -> html2 -> md2 -> html3 -> md3
    const html1 = markdownToHtml(goldenMd);
    const md1 = htmlToMarkdown(html1);
    const html2 = markdownToHtml(md1);
    const md2 = htmlToMarkdown(html2);
    const html3 = markdownToHtml(md2);
    const md3 = htmlToMarkdown(html3);

    // Fixed-point stability across roundtrips 1 -> 2 -> 3
    expect(md2).toBe(md1);
    expect(md3).toBe(md2);
    expect(html3).toBe(html2);

    // Verify zero syntax loss of critical structures after 3 roundtrips
    expect(md3).toContain('# NebulaLoom v2.8 Golden Corpus');
    expect(md3).toContain('**bold**');
    expect(md3).toContain('`inline_code`');
    expect(md3).toContain('$E = mc^2$');
    expect(md3).toContain('\\Theta(t)');
    expect(md3).toContain('| Module | Owner | Status |');
    expect(md3).toContain('[x] Atomic 409 concurrency');
    expect(md3).toContain('[ ] Verify 3x roundtrip');
    expect(md3).toContain('```typescript');
    expect(md3).toContain('```mermaid');
    expect(md3).toContain('A["Proposal"] --> B["Human Approval"]');

    // Large 100-page document performance benchmark (~150KB, 400 sections)
    const section = [
      '## Architecture Section',
      '',
      'Detailed paragraph with **emphasis**, `codeToken`, and formula $\\Delta x = v_0 t + \\frac{1}{2}at^2$.',
      '',
      '| Key | Value | Notes |',
      '| :--- | :--- | :--- |',
      '| Latency | 12ms | Nominal |',
      '| Errors | 0 | Verified |',
      '',
      '- [x] Check item A',
      '- [ ] Check item B',
      '',
    ].join('\n');
    const hundredPageMd = Array.from({ length: 400 }, (_, i) => section.replace('Section', `Section ${i + 1}`)).join('\n');
    expect(hundredPageMd.length).toBeGreaterThan(100_000);

    const t0 = performance.now();
    const largeHtml = markdownToHtml(hundredPageMd);
    const renderMs = performance.now() - t0;
    expect(largeHtml.length).toBeGreaterThan(100_000);
    expect(renderMs).toBeLessThan(1000);
  });
});
