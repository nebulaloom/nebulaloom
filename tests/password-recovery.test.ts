import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '../packages/server/src/app.js';
import {
  generateStrongRecoveryPassword,
  resolveLocalAdminSocketPath,
} from '../packages/server/src/password-recovery.js';

const execFileAsync = promisify(execFile);

describe('Server-Local Password Recovery (CLI + One-Shot Env Switch + Audit Chain + Must-Change Gate)', () => {
  const tmpDirs: string[] = [];
  const activeClosers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (activeClosers.length > 0) {
      const fn = activeClosers.pop()!;
      await fn().catch(() => {});
    }
    while (tmpDirs.length > 0) {
      rmSync(tmpDirs.pop()!, { recursive: true, force: true });
    }
  });

  const startTestServer = async (
    dataDir: string,
    extra: Parameters<typeof createNebulaLoomServer>[0] = {}
  ): Promise<ServerBundle> => {
    const bundle = await createNebulaLoomServer({
      dataDir,
      autoEnablePlugins: ['official.auth-org'],
      useWorkerThreadsForUntrusted: false,
      ...extra,
    });
    activeClosers.push(() => bundle.kernel.close());
    return bundle;
  };

  it('generates strong 20-char random passwords with all 4 character classes', () => {
    const pwd = generateStrongRecoveryPassword(20);
    expect(pwd).toHaveLength(20);
    expect(pwd).toMatch(/[A-Z]/);
    expect(pwd).toMatch(/[a-z]/);
    expect(pwd).toMatch(/[0-9]/);
    expect(pwd).toMatch(/[!@#$%^&*\-_=+]/);
  });

  it('supports one-shot NEBULALOOM_RESET_ADMIN_PASSWORD, revokes all active sessions, blocks API until password changed, records intact audit chain, and never re-applies on subsequent restarts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nl-pwd-env-'));
    tmpDirs.push(dir);
    const dataDir = join(dir, 'pgdata');

    // Boot 1: setup admin and create 2 active sessions
    const s1 = await startTestServer(dataDir);
    const setupRes = await s1.app.request('/api/auth/setup-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'admin',
        displayName: 'Super Admin',
        password: 'InitialPassword#1',
      }),
    });
    expect(setupRes.status).toBe(200);
    const setupBody = (await setupRes.json()) as { session: { token: string } };
    const token1 = setupBody.session.token;

    const login2Res = await s1.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'InitialPassword#1' }),
    });
    expect(login2Res.status).toBe(200);
    const token2 = ((await login2Res.json()) as { session: { token: string } }).session.token;

    // Verify no remote unauthenticated password-reset endpoint exists
    const remoteAttempt1 = await s1.app.request('/api/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'hacked' }),
    });
    expect([404, 405]).toContain(remoteAttempt1.status);
    const remoteAttempt2 = await s1.app.request(
      '/api/plugins/official.auth-org/actions/reset_password_local',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', newPassword: 'hacked' }),
      }
    );
    expect(remoteAttempt2.status).toBe(401);

    await s1.kernel.close();
    activeClosers.pop();

    // Boot 2: restart with one-shot NEBULALOOM_RESET_ADMIN_PASSWORD
    const s2 = await startTestServer(dataDir, {
      resetAdminPassword: 'TempRecovery#2026',
    });

    // Both old sessions MUST be invalidated (401)
    const oldSess1 = await s2.app.request('/api/security/audit', {
      headers: { Authorization: `Bearer ${token1}` },
    });
    expect(oldSess1.status).toBe(401);
    const oldSess2 = await s2.app.request('/api/security/audit', {
      headers: { Authorization: `Bearer ${token2}` },
    });
    expect(oldSess2.status).toBe(401);

    // Old password rejected
    const badLogin = await s2.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'InitialPassword#1' }),
    });
    expect(badLogin.status).toBe(400);

    // New recovery password succeeds with mustChangePassword=true
    const tempLoginRes = await s2.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'TempRecovery#2026' }),
    });
    expect(tempLoginRes.status).toBe(200);
    const tempLogin = (await tempLoginRes.json()) as {
      session: { token: string; principal: { mustChangePassword?: boolean } };
    };
    const tempToken = tempLogin.session.token;
    expect(tempLogin.session.principal.mustChangePassword).toBe(true);

    // While mustChangePassword is true, normal APIs are blocked with 403 PasswordChangeRequiredError
    const blockedAudit = await s2.app.request('/api/security/audit', {
      headers: { Authorization: `Bearer ${tempToken}` },
    });
    expect(blockedAudit.status).toBe(403);
    const blockedBody = (await blockedAudit.json()) as { code: string };
    expect(blockedBody.code).toBe('PasswordChangeRequiredError');

    // Setting the exact same temp password is rejected
    const samePwdRes = await s2.app.request('/api/auth/change-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tempToken}`,
      },
      body: JSON.stringify({
        currentPassword: 'TempRecovery#2026',
        newPassword: 'TempRecovery#2026',
      }),
    });
    expect(samePwdRes.status).toBe(400);

    // Changing to a brand-new password succeeds and unlocks the account
    const changePwdRes = await s2.app.request('/api/auth/change-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tempToken}`,
      },
      body: JSON.stringify({
        currentPassword: 'TempRecovery#2026',
        newPassword: 'FinalAdminPassword#99',
      }),
    });
    expect(changePwdRes.status).toBe(200);

    // Audit API is now accessible, chain is intact, and recovery entry is logged without leaking plaintext
    const auditRes = await s2.app.request('/api/security/audit?limit=50', {
      headers: { Authorization: `Bearer ${tempToken}` },
    });
    expect(auditRes.status).toBe(200);
    const auditData = (await auditRes.json()) as {
      entries: Array<{ action: string; metadata?: Record<string, unknown> }>;
      chainVerification: { valid: boolean };
    };
    expect(auditData.chainVerification.valid).toBe(true);
    const recoveryEntry = auditData.entries.find((e) => e.action === 'auth.password.recovery_reset');
    expect(recoveryEntry).toBeTruthy();
    expect(recoveryEntry?.metadata?.source).toBe('env');
    expect(recoveryEntry?.metadata?.revokedSessionCount).toBe(2);
    expect(recoveryEntry?.metadata?.oneShot).toBe(true);
    expect(JSON.stringify(recoveryEntry)).not.toContain('TempRecovery#2026');

    await s2.kernel.close();
    activeClosers.pop();

    // Boot 3: restart with the SAME one-shot env var still set -> MUST be a no-op (one-time flag!)
    const s3 = await startTestServer(dataDir, {
      resetAdminPassword: 'TempRecovery#2026',
    });

    // Existing session & FinalAdminPassword#99 MUST remain valid (not re-reset!)
    const stillValidAudit = await s3.app.request('/api/security/audit', {
      headers: { Authorization: `Bearer ${tempToken}` },
    });
    expect(stillValidAudit.status).toBe(200);

    const loginFinalRes = await s3.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'FinalAdminPassword#99' }),
    });
    expect(loginFinalRes.status).toBe(200);
    const loginFinal = (await loginFinalRes.json()) as {
      session: { principal: { mustChangePassword?: boolean } };
    };
    expect(loginFinal.session.principal.mustChangePassword).toBe(false);
  }, 30_000);

  it('executes local CLI reset-password live against running PGlite server (0600 Unix socket, auto-generated random password) AND offline when stopped', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nl-pwd-cli-'));
    tmpDirs.push(dir);
    const dataDir = join(dir, 'pgdata');
    const cliScript = resolve(process.cwd(), 'packages/server/dist/reset-password.js');

    // Start live server with local 0600 Unix admin socket
    const bundle = await createNebulaLoomServer({
      dataDir,
      autoEnablePlugins: ['official.auth-org'],
      useWorkerThreadsForUntrusted: false,
      enableLocalAdminSocket: true,
    });
    const running = await bundle.listen({ host: '127.0.0.1', port: 0 });
    activeClosers.push(() => running.close());

    // Verify Unix socket has strict 0600 owner-only permissions
    const sockPath = resolveLocalAdminSocketPath(dataDir);
    const sockMode = statSync(sockPath).mode & 0o777;
    expect(sockMode).toBe(0o600);

    // Setup admin + obtain active session token
    const setupRes = await bundle.app.request('/api/auth/setup-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'admin',
        displayName: 'Admin',
        password: 'OldLivePassword#1',
      }),
    });
    expect(setupRes.status).toBe(200);
    const liveToken = ((await setupRes.json()) as { session: { token: string } }).session.token;

    // 1. Run REAL CLI without --password while live PGlite server is running!
    const { stdout: liveOut } = await execFileAsync(
      process.execPath,
      [cliScript, '--username', 'admin', '--data-dir', dataDir],
      { encoding: 'utf8' }
    );
    expect(liveOut).toContain('NebulaLoom 本地密码重置成功');
    expect(liveOut).toContain('本机运行实例 (0600 Unix Socket)');
    expect(liveOut).toContain('已吊销现有会话  : 1 个');
    const pwdMatch = /================ 一次性随机强密码（仅此显示一次） ================\s+([^\s]+)/.exec(
      liveOut
    );
    expect(pwdMatch?.[1]).toBeTruthy();
    const generatedPwd = pwdMatch![1]!;
    expect(generatedPwd.length).toBe(20);

    // Old live session is IMMEDIATELY revoked
    const oldCheck = await bundle.app.request('/api/security/audit', {
      headers: { Authorization: `Bearer ${liveToken}` },
    });
    expect(oldCheck.status).toBe(401);

    // Login with generated strong password works & requires password change
    const newLoginRes = await bundle.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: generatedPwd }),
    });
    expect(newLoginRes.status).toBe(200);
    const newLogin = (await newLoginRes.json()) as {
      session: { principal: { mustChangePassword?: boolean } };
    };
    expect(newLogin.session.principal.mustChangePassword).toBe(true);

    // Audit chain on live running server remains 100% valid
    expect(bundle.kernel.audit.verifyChain().valid).toBe(true);
    expect(
      bundle.kernel.audit
        .list(20)
        .some((e) => e.action === 'auth.password.recovery_reset' && e.metadata?.source === 'cli')
    ).toBe(true);

    // 2. Stop live server and run REAL CLI offline directly against PGlite on disk
    await running.close();
    activeClosers.pop();

    const { stdout: offlineOut } = await execFileAsync(
      process.execPath,
      [
        cliScript,
        '--username',
        'admin',
        '--password',
        'OfflineCliStrong#88',
        '--data-dir',
        dataDir,
      ],
      { encoding: 'utf8' }
    );
    expect(offlineOut).toContain('离线直连数据库');
    expect(offlineOut).toContain('已吊销现有会话  : 1 个');
    expect(offlineOut).not.toContain('OfflineCliStrong#88');

    // Restart server and confirm offline CLI password & intact audit chain persisted
    const sAfter = await startTestServer(dataDir);
    expect(sAfter.kernel.audit.verifyChain().valid).toBe(true);
    const offlineLoginRes = await sAfter.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'OfflineCliStrong#88' }),
    });
    expect(offlineLoginRes.status).toBe(200);
  }, 30_000);
});
