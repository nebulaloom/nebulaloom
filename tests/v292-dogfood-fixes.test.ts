import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNebulaLoomServer } from '../packages/server/src/index.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const INSTALL_SCRIPT = join(REPO_ROOT, 'scripts/install-selfhost.sh');

describe('v2.9.2 Self-Host Dogfooding Regression Suite (P0/P1/P2 Fixes)', () => {
  const closers: Array<() => Promise<void>> = [];
  const tempDirs: string[] = [];

  const mkTmp = (prefix: string): string => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(async () => {
    while (closers.length > 0) {
      const fn = closers.pop();
      await fn?.().catch(() => {});
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it('P0-1 + P1-2 + P1-5 + P1-6 + P1-7: setup_admin names workspace, list_users unblocks projects/tasks/calendar, OA respects optional channelId & RBAC, project chat summarizes cards, and data export sets attachment headers', async () => {
    const server = await createNebulaLoomServer({
      dbDataDir: 'memory://',
      autoEnablePlugins: [
        'official.auth-org',
        'official.im',
        'official.docs',
        'official.tasks',
        'official.calendar',
        'official.oa-approval',
      ],
      useWorkerThreadsForUntrusted: false,
    });
    closers.push(() => server.kernel.close());

    // 1. Day 0 setup_admin with custom workspaceName (P1-7)
    const setupRes = await server.app.request('/api/auth/setup-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'alice',
        displayName: '林知夏',
        workspaceName: '星辰研发',
        password: 'AlphaFounder#2026',
      }),
    });
    expect(setupRes.status).toBe(200);
    const setupBody = (await setupRes.json()) as { session: { token: string; principal: { id: string } } };
    const aliceToken = setupBody.session.token;
    const aliceHeaders = {
      Authorization: `Bearer ${aliceToken}`,
      'Content-Type': 'application/json',
    };

    // Verify bootstrap reflects custom team name immediately
    const boot1Res = await server.app.request('/api/bootstrap', { headers: { Authorization: `Bearer ${aliceToken}` } });
    expect(boot1Res.status).toBe(200);
    const boot1 = (await boot1Res.json()) as {
      activeWorkspace: { name: string; memberCount: number };
    };
    expect(boot1.activeWorkspace.name).toBe('星辰研发');
    expect(boot1.activeWorkspace.memberCount).toBe(1);

    // 2. Create active members bob & carol + disabled member dave
    const createMember = async (username: string, displayName: string, password: string) => {
      const r = await server.app.request('/api/plugins/official.auth-org/actions/create_user', {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({ username, displayName, password, roles: ['member'] }),
      });
      expect(r.status).toBe(200);
      const j = (await r.json()) as { result: { user: { id: string } } };
      return j.result.user.id;
    };
    const bobId = await createMember('bob', '陈博', 'BobTeam#2026');
    const carolId = await createMember('carol', '周晚晴', 'CarolTeam#2026');
    const daveId = await createMember('dave', '已离职', 'DaveTeam#2026');

    const disableDave = await server.app.request('/api/plugins/official.auth-org/actions/set_user_status', {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ userId: daveId, status: 'disabled' }),
    });
    expect(disableDave.status).toBe(200);

    // Bootstrap memberCount updates cleanly to 3 active members
    const boot2Res = await server.app.request('/api/bootstrap', { headers: { Authorization: `Bearer ${aliceToken}` } });
    const boot2 = (await boot2Res.json()) as { activeWorkspace: { memberCount: number } };
    expect(boot2.activeWorkspace.memberCount).toBe(3);

    // Login as carol (normal member)
    const carolLoginRes = await server.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'carol', password: 'CarolTeam#2026' }),
    });
    expect(carolLoginRes.status).toBe(200);
    const carolToken = ((await carolLoginRes.json()) as { session: { token: string } }).session.token;
    const carolHeaders = {
      Authorization: `Bearer ${carolToken}`,
      'Content-Type': 'application/json',
    };

    // 3. P0-1 + P1-R1/R2: official.auth-org:list_users works for BOTH admin and regular member,
    // enforces org.users.manage gate on includeDisabled & PII fields, and isolates across workspaces!
    const carolListRes = await server.app.request('/api/plugins/official.auth-org/actions/list_users', {
      method: 'POST',
      headers: carolHeaders,
      body: JSON.stringify({ includeDisabled: true }),
    });
    expect(carolListRes.status).toBe(200);
    const listUsersBody = (await carolListRes.json()) as {
      ok: boolean;
      result: { users: Array<Record<string, unknown>> };
    };
    expect(listUsersBody.ok).toBe(true);
    const usernames = listUsersBody.result.users.map((u) => u.username);
    expect(usernames).toEqual(expect.arrayContaining(['alice', 'bob', 'carol']));
    // Regular member requesting includeDisabled: true MUST still NOT receive disabled users or PII fields
    expect(usernames).not.toContain('dave');
    for (const u of listUsersBody.result.users) {
      expect(u).not.toHaveProperty('passwordHash');
      expect(u).not.toHaveProperty('password_hash');
      expect(u).not.toHaveProperty('directGrants');
      expect(u).not.toHaveProperty('directDenies');
      expect(u).not.toHaveProperty('activeSessions');
      expect(u).not.toHaveProperty('phone');
      expect(u).not.toHaveProperty('email');
      expect(u).not.toHaveProperty('roles');
      expect(u).not.toHaveProperty('status');
    }

    // Admin with org.users.manage MAY request includeDisabled: true and sees dave
    const adminListDisabledRes = await server.app.request('/api/plugins/official.auth-org/actions/list_users', {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ includeDisabled: true }),
    });
    expect(adminListDisabledRes.status).toBe(200);
    const adminUsernames = ((await adminListDisabledRes.json()) as { result: { users: Array<{ username: string }> } }).result.users.map(
      (u) => u.username
    );
    expect(adminUsernames).toContain('dave');

    // Cross-workspace isolation negative test: create a 2nd workspace + member inside it, ensure ws_default member cannot see it
    const ws2Res = await server.app.request('/api/workspaces', {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ name: '第二独立团队' }),
    });
    expect([200, 201]).toContain(ws2Res.status);
    const ws2Id = ((await ws2Res.json()) as { workspace: { id: string } }).workspace.id;
    const ws2MemberRes = await server.app.request('/api/plugins/official.auth-org/actions/create_user', {
      method: 'POST',
      headers: { ...aliceHeaders, 'X-Workspace-Id': ws2Id },
      body: JSON.stringify({ username: 'ws2only', displayName: '异租户成员', password: 'Ws2User#2026', roles: ['member'] }),
    });
    expect(ws2MemberRes.status).toBe(200);
    // Switch alice back to ws_default for remaining ws_default checks
    await server.app.request('/api/workspaces/ws_default/switch', { method: 'POST', headers: aliceHeaders });
    const carolCrossWsCheck = await server.app.request('/api/plugins/official.auth-org/actions/list_users', {
      method: 'POST',
      headers: carolHeaders,
      body: JSON.stringify({}),
    });
    const carolCrossNames = ((await carolCrossWsCheck.json()) as { result: { users: Array<{ username: string }> } }).result.users.map(
      (u) => u.username
    );
    expect(carolCrossNames).not.toContain('ws2only');

    // 4. P0-1 end-to-end: add bob to project & assign + reassign task
    const createProjRes = await server.app.request('/api/projects', {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ name: 'Q1 官网改版', description: 'dogfood' }),
    });
    expect(createProjRes.status).toBe(201);
    const projId = ((await createProjRes.json()) as { project: { id: string; channelId: string } }).project.id;
    const projChannelId = ((await (await server.app.request(`/api/projects/${projId}`, { headers: aliceHeaders })).json()) as {
      project: { channelId: string };
    }).project.channelId;

    const addMemberRes = await server.app.request(`/api/projects/${projId}/members`, {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ userId: bobId, role: 'editor' }),
    });
    expect(addMemberRes.status).toBe(200);

    const createTaskRes = await server.app.request('/api/plugins/official.tasks/actions/create_task', {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ title: '验证自建团队体验', assigneeId: bobId }),
    });
    expect(createTaskRes.status).toBe(200);
    const createdTask = ((await createTaskRes.json()) as { result: { task: { id: string; assigneeId: string; assigneeName: string } } }).result.task;
    expect(createdTask.assigneeId).toBe(bobId);
    expect(createdTask.assigneeName).toBe('陈博');

    // Reassign task from bob to carol via update_task, then unassign cleanly (assigneeId: null)
    const reassignRes = await server.app.request('/api/plugins/official.tasks/actions/update_task', {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ taskId: createdTask.id, assigneeId: carolId }),
    });
    expect(reassignRes.status).toBe(200);
    const reassignedTask = ((await reassignRes.json()) as { result: { task: { assigneeId: string; assigneeName: string } } }).result.task;
    expect(reassignedTask.assigneeId).toBe(carolId);
    expect(reassignedTask.assigneeName).toBe('周晚晴');

    const unassignRes = await server.app.request('/api/plugins/official.tasks/actions/update_task', {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ taskId: createdTask.id, assigneeId: null }),
    });
    expect(unassignRes.status).toBe(200);
    const unassignedTask = ((await unassignRes.json()) as { result: { task: { assigneeId: string | null; assigneeName: string | null } } }).result.task;
    expect(unassignedTask.assigneeId).toBeNull();
    expect(unassignedTask.assigneeName).toBeNull();

    // 5. P1-5: Interactive card in project channel renders non-empty summary in recentMessages
    const oaInProjRes = await server.app.request('/api/plugins/official.oa-approval/actions/create_approval', {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({
        type: 'expense',
        title: '项目压测云主机',
        amount: 680,
        reason: '项目压测',
        channelId: projChannelId,
      }),
    });
    expect(oaInProjRes.status).toBe(200);
    const projDetailRes = await server.app.request(`/api/projects/${projId}`, { headers: aliceHeaders });
    expect(projDetailRes.status).toBe(200);
    const projDetail = (await projDetailRes.json()) as {
      recentMessages: Array<{ id: string; text: string; type?: string; cardTitle?: string; cardBadge?: string }>;
    };
    const cardMsg = projDetail.recentMessages.find((m) => m.cardTitle);
    expect(cardMsg).toBeDefined();
    expect(cardMsg!.text.length).toBeGreaterThan(0);
    expect(cardMsg!.cardTitle).toContain('项目压测云主机');

    // P1-R5: Recalling the card message MUST suppress cardTitle/cardBadge/text completely
    const recallRes = await server.app.request('/api/plugins/official.im/actions/recall_message', {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ messageId: cardMsg!.id }),
    });
    expect(recallRes.status).toBe(200);
    const projDetailAfterRecall = (await (await server.app.request(`/api/projects/${projId}`, { headers: aliceHeaders })).json()) as {
      recentMessages: Array<{ id: string; text: string; type?: string; cardTitle?: string; cardBadge?: string }>;
    };
    const recalledMsg = projDetailAfterRecall.recentMessages.find((m) => m.id === cardMsg!.id);
    expect(recalledMsg).toBeDefined();
    expect(recalledMsg!.text).toBe('[消息已撤回]');
    expect(recalledMsg!.type).toBe('recalled');
    expect(recalledMsg!.cardTitle).toBeUndefined();
    expect(recalledMsg!.cardBadge).toBeUndefined();

    // 6. P1-6: OA submission with empty channelId does NOT broadcast to All-Hands, and normal member cannot self-approve
    const quietOaRes = await server.app.request('/api/plugins/official.oa-approval/actions/create_approval', {
      method: 'POST',
      headers: carolHeaders,
      body: JSON.stringify({
        type: 'expense',
        title: '静默报销测试',
        amount: 120,
        reason: '仅审批中心',
        channelId: '',
      }),
    });
    expect(quietOaRes.status).toBe(200);
    const quietOaBody = (await quietOaRes.json()) as {
      result: { approval: { id: string }; cardSentToChannel: boolean };
    };
    expect(quietOaBody.result.cardSentToChannel).toBe(false);

    const carolDecideRes = await server.app.request('/api/plugins/official.oa-approval/actions/decide_approval', {
      method: 'POST',
      headers: carolHeaders,
      body: JSON.stringify({ approvalId: quietOaBody.result.approval.id, decision: 'approved' }),
    });
    expect(carolDecideRes.status).toBe(403);

    // 7. P1-2: /api/enterprise/data/export sends attachment + nosniff headers
    const exportRes = await server.app.request('/api/enterprise/data/export', {
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get('content-disposition')).toContain('attachment; filename="nebulaloom-core-export-ws_default.json"');
    expect(exportRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(exportRes.headers.get('cache-control')).toBe('private, no-store');
    const exportJson = (await exportRes.json()) as { ok: boolean; complete: boolean };
    expect(exportJson.ok).toBe(true);
    expect(exportJson.complete).toBe(true);
  }, 45_000);

  it('P1-4: /api/federation/quick-connect blocks loopback SSRF with readable error & diagnosis AND zero local state side-effect', async () => {
    const server = await createNebulaLoomServer({
      dbDataDir: 'memory://',
      autoEnablePlugins: ['official.auth-org', 'official.federation'],
      useWorkerThreadsForUntrusted: false,
    });
    closers.push(() => server.kernel.close());

    const setupRes = await server.app.request('/api/auth/setup-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'eve', displayName: '苏晴', password: 'BetaFounder#2026' }),
    });
    const eveToken = ((await setupRes.json()) as { session: { token: string } }).session.token;

    const beforeId = await server.kernel.getInstanceIdentity();
    expect(beforeId.federationEnabled).toBe(false);

    const qcRes = await server.app.request('/api/federation/quick-connect', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${eveToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ targetDomain: '127.0.0.1:3191' }),
    });
    expect(qcRes.status).toBe(502);
    const qcBody = (await qcRes.json()) as { ok: boolean; error?: string; diagnosis?: string };
    expect(qcBody.ok).toBe(false);
    expect(qcBody.diagnosis).toContain('SSRF');
    expect(qcBody.error).toBe(qcBody.diagnosis);

    // Crucial: local federationEnabled MUST NOT have been flipped on a failed SSRF probe!
    const afterId = await server.kernel.getInstanceIdentity();
    expect(afterId.federationEnabled).toBe(false);
  }, 30_000);

  it('P0-R1 + P2-1: install-selfhost.sh persists isolated COMPOSE_PROJECT_NAME + custom --name, rejects unsafe names, and never runs docker compose down on failure', () => {
    const goodDir = mkTmp('nl-v292-name-ok-');
    const okRes = spawnSync(
      'bash',
      [INSTALL_SCRIPT, '--dir', goodDir, '--port', '3198', '--name', 'nebulaloom-team-alpha', '--dry-run'],
      { encoding: 'utf8' }
    );
    expect(okRes.status).toBe(0);
    const envContent = readFileSync(join(goodDir, '.env'), 'utf8');
    expect(envContent).toContain('COMPOSE_PROJECT_NAME=nebulaloom-team-alpha');
    expect(envContent).toContain('NEBULALOOM_CONTAINER_NAME=nebulaloom-team-alpha');
    expect(envContent).toContain('NEBULALOOM_PORT=3198');

    const badDir = mkTmp('nl-v292-name-bad-');
    const badRes = spawnSync(
      'bash',
      [INSTALL_SCRIPT, '--dir', badDir, '--name', '../evil;rm', '--dry-run'],
      { encoding: 'utf8' }
    );
    expect(badRes.status).toBe(2);
    expect(badRes.stderr).toContain('Invalid --name');

    // P0-R1 contract: install-selfhost.sh MUST NOT invoke destructive `docker compose down`
    const scriptText = readFileSync(INSTALL_SCRIPT, 'utf8');
    expect(scriptText).not.toContain('docker compose down');

    // R4 transient Docker query failure: mocked `docker ps` returning exit 1 MUST fail closed (exit 2) immediately in Step 2!
    const fakeBin = mkTmp('nl-v292-fake-docker-');
    const fakeDocker = join(fakeBin, 'docker');
    writeFileSync(
      fakeDocker,
      `#!/usr/bin/env bash
if [[ "\${1:-}" == "compose" && "\${2:-}" == "version" ]]; then
  echo "Docker Compose version v2.29.0"
  exit 0
fi
if [[ "\${1:-}" == "ps" ]]; then
  echo "Cannot connect to the Docker daemon (simulated transient failure)" >&2
  exit 1
fi
exit 0
`,
      'utf8'
    );
    chmodSync(fakeDocker, 0o755);
    const failDir = mkTmp('nl-v292-docker-fail-');
    const failRes = spawnSync(
      'bash',
      [INSTALL_SCRIPT, '--dir', failDir, '--port', '3199'],
      {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ''}` },
      }
    );
    expect(failRes.status).toBe(2);
    expect(failRes.stderr).toContain('Fail-closed Docker ownership inspection failed');

    // R5 clean fresh non-dry-run install where `docker ps` succeeds with EMPTY output MUST NOT trip set -e!
    const okFakeBin = mkTmp('nl-v292-fake-docker-empty-');
    const okFakeDocker = join(okFakeBin, 'docker');
    writeFileSync(
      okFakeDocker,
      `#!/usr/bin/env bash
if [[ "\${1:-}" == "compose" && "\${2:-}" == "version" ]]; then
  echo "Docker Compose version v2.29.0"
  exit 0
fi
if [[ "\${1:-}" == "ps" ]]; then
  exit 0
fi
if [[ "\${1:-}" == "image" && "\${2:-}" == "inspect" ]]; then
  exit 0
fi
if [[ "\${1:-}" == "compose" && "\$*" == *"config --format json"* ]]; then
  echo '{"name":"nebulaloom-lite","services":{"nebulaloom":{"container_name":"nebulaloom-lite"}}}'
  exit 0
fi
if [[ "\${1:-}" == "compose" && "\$*" == *"up -d"* ]]; then
  echo "MOCK_COMPOSE_UP_REACHED"
  exit 99
fi
exit 0
`,
      'utf8'
    );
    chmodSync(okFakeDocker, 0o755);
    const cleanFreshDir = mkTmp('nl-v292-clean-fresh-');
    const cleanFreshRes = spawnSync(
      'bash',
      [INSTALL_SCRIPT, '--dir', cleanFreshDir, '--port', '3199'],
      {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${okFakeBin}:${process.env.PATH ?? ''}` },
      }
    );
    expect(cleanFreshRes.status).toBe(99);
    expect(cleanFreshRes.stdout).toContain('MOCK_COMPOSE_UP_REACHED');
    const cleanEnv = readFileSync(join(cleanFreshDir, '.env'), 'utf8');
    expect(cleanEnv).toContain('COMPOSE_PROJECT_NAME=nebulaloom-lite');
    expect(cleanEnv).toContain('NEBULALOOM_CONTAINER_NAME=nebulaloom-lite');
  });
});
