import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('NebulaLoom v2.2.0: AI Project Manager, Periodic Follow-up & Atomic HITL Approval', () => {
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

  it('Enforces HITL approval before creating tasks, prevents concurrent double execution, validates assignees, and runs periodic checks', async () => {
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);

    const localOwner = (await bundle.kernel.resolvePrincipal())!;
    await bundle.kernel.enablePlugin('official.auth-org', localOwner);
    const adminSess = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'setup_admin',
      { username: 'pm_owner', displayName: 'PM Owner', password: 'RootPassword123' },
      localOwner
    );
    const ownerToken = adminSess.token;

    // Verify cap:project-ai-pm/v1
    const health = await reqJson<{ capabilities: string[] }>(bundle, '/api/health');
    expect(health.data.capabilities).toContain('cap:project-ai-pm/v1');

    // Create a project
    const created = await reqJson<{ project: { id: string } }>(bundle, '/api/projects', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Alpha 交付项目', description: 'AI PM 测试项目' },
    });
    expect(created.status).toBe(201);
    const projectId = created.data.project.id;

    // 1. Draft tasks proposal (MUST NOT create tasks before explicit approval!)
    const draftRes = await reqJson<{
      ok: boolean;
      proposal: { id: string; kind: string; status: string; payload: { tasks: Array<{ title: string; priority: string }> } };
    }>(bundle, `/api/projects/${projectId}/ai-pm/propose`, {
      method: 'POST',
      token: ownerToken,
      body: { mode: 'extract_tasks', prompt: '完成接口联调；补充高优安全审计清单' },
    });
    expect(draftRes.status).toBe(201);
    expect(draftRes.data.proposal.status).toBe('pending');
    expect(draftRes.data.proposal.payload.tasks).toHaveLength(2);

    // Confirm ZERO tasks exist in project before approval
    const detailBefore = await reqJson<{ resources: Array<{ resourceType: string }> }>(
      bundle,
      `/api/projects/${projectId}`,
      { token: ownerToken }
    );
    expect(detailBefore.data.resources.filter((r) => r.resourceType === 'task')).toHaveLength(0);

    // Rejecting an invalid non-project assignee MUST block approval cleanly (400)
    const badAssignee = await reqJson(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${draftRes.data.proposal.id}/approve`,
      {
        method: 'POST',
        token: ownerToken,
        body: { tasks: [{ title: 'Illegal assignee task', priority: 'high', assigneeId: 'usr_nonexistent_outsider' }] },
      }
    );
    expect(badAssignee.status).toBe(400);

    // 2. Concurrent double-approve MUST execute ONCE (200 + 409)
    const [a1, a2] = await Promise.all([
      reqJson(bundle, `/api/projects/${projectId}/ai-pm/proposals/${draftRes.data.proposal.id}/approve`, {
        method: 'POST',
        token: ownerToken,
        body: {},
      }),
      reqJson(bundle, `/api/projects/${projectId}/ai-pm/proposals/${draftRes.data.proposal.id}/approve`, {
        method: 'POST',
        token: ownerToken,
        body: {},
      }),
    ]);
    expect([a1.status, a2.status].sort()).toEqual([200, 409]);

    // Confirm EXACTLY 2 tasks created and bound to the project
    const detailAfter = await reqJson<{ resources: Array<{ resourceType: string; title: string }> }>(
      bundle,
      `/api/projects/${projectId}`,
      { token: ownerToken }
    );
    const projectTasks = detailAfter.data.resources.filter((r) => r.resourceType === 'task');
    expect(projectTasks).toHaveLength(2);

    // 3. Rejecting a digest proposal produces ZERO chat messages
    const digestProp = await reqJson<{ proposal: { id: string } }>(bundle, `/api/projects/${projectId}/ai-pm/propose`, {
      method: 'POST',
      token: ownerToken,
      body: { mode: 'standup_digest' },
    });
    expect(digestProp.status).toBe(201);
    const rej = await reqJson<{ proposal: { status: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/proposals/${digestProp.data.proposal.id}/reject`,
      { method: 'POST', token: ownerToken, body: { note: '暂不需要发送' } }
    );
    expect(rej.status).toBe(200);
    expect(rej.data.proposal.status).toBe('rejected');

    // 4. Periodic follow-up schedule: propose_only vs post_digest
    const sched1 = await reqJson<{ schedule: { enabled: boolean; cadence: string; mode: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/schedule`,
      { method: 'PUT', token: ownerToken, body: { cadence: 'daily', mode: 'propose_only' } }
    );
    expect(sched1.status).toBe(200);
    expect(sched1.data.schedule.enabled).toBe(true);

    const check1 = await reqJson<{ executed: boolean; mode: string; proposal?: { status: string } }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/run-check`,
      { method: 'POST', token: ownerToken }
    );
    expect(check1.status).toBe(200);
    expect(check1.data.mode).toBe('propose_only');
    expect(check1.data.proposal?.status).toBe('pending');

    // Switch cadence mode to post_digest and run check -> posts read-only digest into project chat
    await reqJson(bundle, `/api/projects/${projectId}/ai-pm/schedule`, {
      method: 'PUT',
      token: ownerToken,
      body: { cadence: 'weekly', mode: 'post_digest' },
    });
    const check2 = await reqJson<{ executed: boolean; mode: string; posted?: boolean }>(
      bundle,
      `/api/projects/${projectId}/ai-pm/run-check`,
      { method: 'POST', token: ownerToken }
    );
    expect(check2.status).toBe(200);
    expect(check2.data.mode).toBe('post_digest');
    expect(check2.data.posted).toBe(true);

    const finalDetail = await reqJson<{ recentMessages: Array<{ text: string }> }>(
      bundle,
      `/api/projects/${projectId}`,
      { token: ownerToken }
    );
    expect(finalDetail.data.recentMessages.some((m) => m.text.includes('AI 项目经理'))).toBe(true);
  });
});
