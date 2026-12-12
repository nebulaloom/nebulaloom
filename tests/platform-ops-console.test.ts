import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createNebulaLoomServer } from '@nebulaloom/server';

function parseSessionCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie') ?? '';
  const m = setCookie.match(/nebulaloom_session=([^;]+)/);
  return m?.[1] ?? '';
}

describe('Platform Ops Console (/api/ops/*) — Zero-Content Isolation, RBAC, Quotas & Host Separation', () => {
  it('Enforces super-admin RBAC, strict host separation, ops.html routing, CSP Turnstile allowlist, and Zero-Content privacy', async () => {
    const prevSignup = process.env.NEBULALOOM_PUBLIC_SIGNUP;
    const prevMode = process.env.NEBULALOOM_DEPLOYMENT_MODE;
    process.env.NEBULALOOM_PUBLIC_SIGNUP = 'true';
    process.env.NEBULALOOM_DEPLOYMENT_MODE = 'cloud-multi-tenant';

    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im'],
      webDistDir: resolve(process.cwd(), 'apps/web/dist'),
      opsDomain: 'ops.nebulaloom.com',
      opsStrictHost: true,
    });

    try {
      // 1. Setup super-admin
      const setupRes = await bundle.app.request('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: 'admin',
          displayName: 'Platform Admin',
          password: 'SuperSecretAdmin123!',
        }),
      });
      expect(setupRes.status).toBe(200);
      const adminToken = parseSessionCookie(setupRes);
      expect(adminToken).toBeTruthy();

      // Verify CSP allows Cloudflare Turnstile script origin
      const csp = setupRes.headers.get('content-security-policy') ?? '';
      expect(csp).toContain('https://challenges.cloudflare.com');

      // Verify /api/bootstrap exposes opsConsoleUrl ONLY to server super-admin
      const adminBoot = await bundle.app.request('/api/bootstrap', {
        headers: { authorization: `Bearer ${adminToken}` },
      });
      const adminBootJson = (await adminBoot.json()) as { opsConsoleUrl?: string | null };
      expect(adminBootJson.opsConsoleUrl).toBe('https://ops.nebulaloom.com');

      // 2. Register an ordinary tenant user (becomes workspace admin of their own org, NOT server super-admin)
      const regRes = await bundle.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: 'alice_founder',
          displayName: 'Alice Founder',
          email: 'alice@acme.example',
          password: 'AlicePassword123!',
        }),
      });
      expect(regRes.status).toBe(201);
      const aliceToken = parseSessionCookie(regRes);
      const regJson = (await regRes.json()) as {
        session: { token: string; principal: { id: string; workspaceId: string; isServerAdmin?: boolean } };
        workspace: { id: string };
      };
      expect(regJson.session.principal.isServerAdmin).toBe(false);
      const aliceWsId = regJson.workspace.id;
      const aliceUserId = regJson.session.principal.id;

      // Ordinary workspace admin does NOT see opsConsoleUrl in bootstrap
      const aliceBoot = await bundle.app.request('/api/bootstrap', {
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      const aliceBootJson = (await aliceBoot.json()) as { opsConsoleUrl?: string | null };
      expect(aliceBootJson.opsConsoleUrl).toBeNull();

      // 3. Tenant creates private IM message & uploads a private file (for Zero-Content privacy test)
      const chListRes = await bundle.app.request('/api/plugins/official.im/actions/list_channels', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${aliceToken}` },
        body: JSON.stringify({}),
      });
      expect(chListRes.status).toBe(200);
      const chListJson = (await chListRes.json()) as { result: { channels: Array<{ id: string }> } | Array<{ id: string }> };
      const channelId = Array.isArray(chListJson.result)
        ? chListJson.result[0]!.id
        : chListJson.result.channels[0]!.id;

      const sendMsgRes = await bundle.app.request('/api/plugins/official.im/actions/send_message', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${aliceToken}` },
        body: JSON.stringify({
          channelId,
          text: 'TOP_SECRET_TENANT_MESSAGE_PAYLOAD_999',
        }),
      });
      expect(sendMsgRes.status).toBe(200);

      const uploadForm = new FormData();
      uploadForm.append(
        'file',
        new Blob([Buffer.alloc(128 * 1024, 0x41)], { type: 'application/pdf' }),
        'top-secret-contract-999.pdf'
      );
      const uploadRes = await bundle.app.request('/api/storage/upload', {
        method: 'POST',
        headers: { authorization: `Bearer ${aliceToken}` },
        body: uploadForm,
      });
      expect(uploadRes.status).toBe(201);

      // 4. Unauthenticated -> 401 on ops host
      const unauthRes = await bundle.app.request('/api/ops/overview', {
        headers: { host: 'ops.nebulaloom.com' },
      });
      expect(unauthRes.status).toBe(401);

      // 5. Strict host isolation: app.nebulaloom.com -> 403 even for super-admin!
      const wrongHostRes = await bundle.app.request('/api/ops/overview', {
        headers: {
          host: 'app.nebulaloom.com',
          authorization: `Bearer ${adminToken}`,
        },
      });
      expect(wrongHostRes.status).toBe(403);

      // 6. Ordinary workspace admin -> 403 on EVERY /api/ops/* route even on ops host!
      for (const req of [
        { method: 'GET', path: '/api/ops/overview' },
        { method: 'GET', path: '/api/ops/workspaces' },
        { method: 'PATCH', path: `/api/ops/workspaces/${aliceWsId}/status`, body: { status: 'suspended' } },
        { method: 'PATCH', path: `/api/ops/workspaces/${aliceWsId}/quota`, body: { maxStorageMb: 99 } },
        { method: 'GET', path: '/api/ops/users' },
        { method: 'PATCH', path: `/api/ops/users/${aliceUserId}/status`, body: { status: 'disabled' } },
        { method: 'POST', path: `/api/ops/users/${aliceUserId}/revoke-sessions` },
        { method: 'GET', path: '/api/ops/audit' },
      ]) {
        const res = await bundle.app.request(req.path, {
          method: req.method,
          headers: {
            host: 'ops.nebulaloom.com',
            authorization: `Bearer ${aliceToken}`,
            ...(req.body ? { 'content-type': 'application/json' } : {}),
          },
          ...(req.body ? { body: JSON.stringify(req.body) } : {}),
        });
        expect(res.status).toBe(403);
      }

      // 7. Standalone ops.html serving on ops.nebulaloom.com (with noindex header) vs index.html on app.nebulaloom.com
      const opsHtmlRes = await bundle.app.request('/', {
        headers: { host: 'ops.nebulaloom.com' },
      });
      expect(opsHtmlRes.status).toBe(200);
      expect(opsHtmlRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      const opsHtml = await opsHtmlRes.text();
      expect(opsHtml).toContain('NebulaLoom Ops Console');

      const appHtmlRes = await bundle.app.request('/', {
        headers: { host: 'app.nebulaloom.com' },
      });
      expect(appHtmlRes.status).toBe(200);
      const appHtml = await appHtmlRes.text();
      expect(appHtml).not.toContain('NebulaLoom Ops Console');

      // 8. Super-admin accesses /api/ops/* on ops.nebulaloom.com with CF Access header
      const opsHeaders = {
        host: 'ops.nebulaloom.com',
        authorization: `Bearer ${adminToken}`,
        'cf-access-authenticated-user-email': 'founder@nebulaloom.com',
      };

      const ovRes = await bundle.app.request('/api/ops/overview', { headers: opsHeaders });
      expect(ovRes.status).toBe(200);
      const ovText = await ovRes.text();
      const ov = JSON.parse(ovText) as {
        privacyCharter: string;
        zeroTrust: { detected: boolean; operatorEmail: string | null };
        workspaces: { total: number; active: number };
        users: { total: number; active: number };
        storage: { totalBytes: number; totalFiles: number };
        security: { auditChainValid: boolean };
      };
      expect(ov.privacyCharter).toBe('zero-content-metadata-only');
      expect(ov.zeroTrust.detected).toBe(true);
      expect(ov.zeroTrust.operatorEmail).toBe('founder@nebulaloom.com');
      expect(ov.workspaces.total).toBeGreaterThanOrEqual(2);
      expect(ov.users.total).toBe(2);
      expect(ov.storage.totalFiles).toBe(1);
      expect(ov.storage.totalBytes).toBe(128 * 1024);
      expect(ov.security.auditChainValid).toBe(true);

      const wsListRes = await bundle.app.request('/api/ops/workspaces', { headers: opsHeaders });
      const wsListText = await wsListRes.text();
      const userListRes = await bundle.app.request('/api/ops/users', { headers: opsHeaders });
      const userListText = await userListRes.text();
      const auditRes = await bundle.app.request('/api/ops/audit', { headers: opsHeaders });
      const auditText = await auditRes.text();

      // ZERO-CONTENT PRIVACY GUARANTEE: neither IM message body nor uploaded filename EVER leaks!
      for (const blob of [ovText, wsListText, userListText, auditText]) {
        expect(blob).not.toContain('TOP_SECRET_TENANT_MESSAGE_PAYLOAD_999');
        expect(blob).not.toContain('top-secret-contract-999.pdf');
        expect(blob).not.toContain('AlicePassword123');
      }

      // 9. Per-workspace quota override takes effect IMMEDIATELY on uploads
      const setQuotaRes = await bundle.app.request(`/api/ops/workspaces/${aliceWsId}/quota`, {
        method: 'PATCH',
        headers: { ...opsHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ maxStorageMb: 1, maxMembers: 2 }),
      });
      expect(setQuotaRes.status).toBe(200);

      // Uploading a 1.1 MB file into Alice's workspace must now be rejected with QuotaExceededError (400/413/500 handled)
      const bigForm = new FormData();
      bigForm.append(
        'file',
        new Blob([Buffer.alloc(1150 * 1024, 0x42)], { type: 'application/octet-stream' }),
        'too-big.bin'
      );
      const blockedUpload = await bundle.app.request('/api/storage/upload', {
        method: 'POST',
        headers: { authorization: `Bearer ${aliceToken}` },
        body: bigForm,
      });
      expect(blockedUpload.status).toBeGreaterThanOrEqual(400);
      const blockedUploadBody = await blockedUpload.text();
      expect(blockedUploadBody).toContain('配额上限');

      // Raising quota to 5 MB immediately allows the upload
      const raiseQuotaRes = await bundle.app.request(`/api/ops/workspaces/${aliceWsId}/quota`, {
        method: 'PATCH',
        headers: { ...opsHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ maxStorageMb: 5 }),
      });
      expect(raiseQuotaRes.status).toBe(200);

      const bigForm2 = new FormData();
      bigForm2.append(
        'file',
        new Blob([Buffer.alloc(1150 * 1024, 0x43)], { type: 'application/octet-stream' }),
        'now-allowed.bin'
      );
      const allowedUpload = await bundle.app.request('/api/storage/upload', {
        method: 'POST',
        headers: { authorization: `Bearer ${aliceToken}` },
        body: bigForm2,
      });
      expect(allowedUpload.status).toBe(201);

      // 10. Workspace suspend guardrails & immediate enforcement
      // Cannot suspend ws_default
      const suspendDefaultRes = await bundle.app.request('/api/ops/workspaces/ws_default/status', {
        method: 'PATCH',
        headers: { ...opsHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'suspended', reason: 'test' }),
      });
      expect(suspendDefaultRes.status).toBe(403);

      // Suspend Alice's workspace -> her session can no longer resolve that workspace!
      const suspendAliceWs = await bundle.app.request(`/api/ops/workspaces/${aliceWsId}/status`, {
        method: 'PATCH',
        headers: { ...opsHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'suspended', reason: 'Abuse policy test' }),
      });
      expect(suspendAliceWs.status).toBe(200);

      const aliceBlockedMe = await bundle.app.request('/api/auth/me', {
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      const aliceBlockedJson = (await aliceBlockedMe.json()) as { principal: unknown };
      expect(aliceBlockedJson.principal).toBeNull();

      // Restore Alice's workspace -> session works again
      const restoreAliceWs = await bundle.app.request(`/api/ops/workspaces/${aliceWsId}/status`, {
        method: 'PATCH',
        headers: { ...opsHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'active' }),
      });
      expect(restoreAliceWs.status).toBe(200);
      const aliceRestoredMe = await bundle.app.request('/api/auth/me', {
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      const aliceRestoredJson = (await aliceRestoredMe.json()) as { principal: { id: string } | null };
      expect(aliceRestoredJson.principal?.id).toBe(aliceUserId);

      // 11. User session revocation & disable + self-disable guardrail
      const revokeRes = await bundle.app.request(`/api/ops/users/${aliceUserId}/revoke-sessions`, {
        method: 'POST',
        headers: opsHeaders,
      });
      expect(revokeRes.status).toBe(200);
      const revokeJson = (await revokeRes.json()) as { revokedSessionCount: number };
      expect(revokeJson.revokedSessionCount).toBeGreaterThanOrEqual(1);

      const aliceAfterRevoke = await bundle.app.request('/api/auth/me', {
        headers: { authorization: `Bearer ${aliceToken}` },
      });
      expect(((await aliceAfterRevoke.json()) as { principal: unknown }).principal).toBeNull();

      // Disable Alice -> login rejected
      const disableAlice = await bundle.app.request(`/api/ops/users/${aliceUserId}/status`, {
        method: 'PATCH',
        headers: { ...opsHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'disabled', reason: 'Violation' }),
      });
      expect(disableAlice.status).toBe(200);

      const aliceLoginDisabled = await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'alice_founder', password: 'AlicePassword123!' }),
      });
      expect(aliceLoginDisabled.status).toBe(400);

      // Verify tamper-evident audit chain contains all ops.* events and passes verification
      const opsAuditRes = await bundle.app.request('/api/ops/audit?action=ops.', {
        headers: opsHeaders,
      });
      expect(opsAuditRes.status).toBe(200);
      const opsAuditJson = (await opsAuditRes.json()) as {
        entries: Array<{ action: string }>;
        chainVerification: { valid: boolean };
      };
      expect(opsAuditJson.chainVerification.valid).toBe(true);
      const actions = opsAuditJson.entries.map((e) => e.action);
      expect(actions).toContain('ops.workspace.quota_updated');
      expect(actions).toContain('ops.workspace.status_updated');
      expect(actions).toContain('ops.user.sessions_revoked');
      expect(actions).toContain('ops.user.status_updated');
    } finally {
      if (prevSignup === undefined) delete process.env.NEBULALOOM_PUBLIC_SIGNUP;
      else process.env.NEBULALOOM_PUBLIC_SIGNUP = prevSignup;
      if (prevMode === undefined) delete process.env.NEBULALOOM_DEPLOYMENT_MODE;
      else process.env.NEBULALOOM_DEPLOYMENT_MODE = prevMode;
      await bundle.kernel.close();
    }
  });
});
