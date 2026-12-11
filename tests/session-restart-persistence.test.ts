import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createNebulaLoomServer } from '@nebulaloom/server';

describe('Session Persistence Across Server Restarts & Native Desktop Auth', () => {
  it('preserves Bearer tokens and cookies across full PGlite server shutdown/restart, supports legacy openloom_session, and sets SameSite appropriately', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'nebulaloom-sess-restart-'));
    const dataDir = join(tempDir, 'pgdata');
    const vaultMasterKey = 'fixed-restart-test-vault-master-key';

    let savedToken = '';
    let savedUserId = '';
    let firstFingerprint = '';

    try {
      // ==================== Instance #1 (Pre-Restart) ====================
      const s1 = await createNebulaLoomServer({
        dataDir,
        vaultMasterKey,
        enableAuthOrg: true,
        autoEnablePlugins: ['official.auth-org', 'official.im', 'official.rtc-tytalk'],
      });
      try {
        firstFingerprint = s1.kernel.instanceFingerprint;

        const setupRes = await s1.app.request('/api/auth/setup-admin', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'tauri://localhost',
            'X-Forwarded-Proto': 'https',
          },
          body: JSON.stringify({
            username: 'admin',
            displayName: 'Admin',
            password: 'password123',
          }),
        });
        expect(setupRes.status).toBe(200);
        const setCookieDesktop = setupRes.headers.get('set-cookie') ?? '';
        expect(setCookieDesktop).toContain('nebulaloom_session=');
        expect(setCookieDesktop).toContain('SameSite=None');
        expect(setCookieDesktop).toContain('Secure');
        expect(setCookieDesktop).toContain('Max-Age=2592000');

        // Same-origin web login keeps SameSite=Strict
        const webLogin = await s1.app.request('/api/auth/login', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-Proto': 'https',
          },
          body: JSON.stringify({ username: 'admin', password: 'password123' }),
        });
        expect(webLogin.status).toBe(200);
        const setCookieWeb = webLogin.headers.get('set-cookie') ?? '';
        expect(setCookieWeb).toContain('SameSite=Strict');
        expect(setCookieWeb).toContain('Secure');

        const loginBody = (await webLogin.json()) as {
          session: { token: string; principal: { id: string } };
        };
        savedToken = loginBody.session.token;
        savedUserId = loginBody.session.principal.id;
        expect(savedToken.length).toBeGreaterThan(20);
      } finally {
        await s1.kernel.close();
      }

      // ==================== Instance #2 (Post-Restart on Same On-Disk PGData) ====================
      const s2 = await createNebulaLoomServer({
        dataDir,
        vaultMasterKey,
        enableAuthOrg: true,
        autoEnablePlugins: ['official.auth-org', 'official.im', 'official.rtc-tytalk'],
      });
      try {
        expect(s2.kernel.instanceFingerprint).toBe(firstFingerprint);

        // 1. Desktop app v0.1.10 Bearer token + X-NebulaLoom-Locale survives restart with HTTP 200
        const bootRes = await s2.app.request('/api/bootstrap', {
          method: 'GET',
          headers: {
            Origin: 'tauri://localhost',
            Authorization: `Bearer ${savedToken}`,
            'X-NebulaLoom-Locale': 'zh-CN',
          },
        });
        expect(bootRes.status).toBe(200);
        const bootBody = (await bootRes.json()) as { principal: { id: string } | null };
        expect(bootBody.principal?.id).toBe(savedUserId);

        // 2. Realtime sync /api/events/since survives restart with HTTP 200 (NO 401!)
        const sinceRes = await s2.app.request('/api/events/since?afterEventSeq=0&limit=50', {
          method: 'GET',
          headers: {
            Origin: 'tauri://localhost',
            Authorization: `Bearer ${savedToken}`,
            Accept: 'application/json',
          },
        });
        expect(sinceRes.status).toBe(200);

        // 3. Plugin action survives restart with HTTP 200
        const channelsRes = await s2.app.request('/api/plugins/official.im/actions/list_channels', {
          method: 'POST',
          headers: {
            Origin: 'tauri://localhost',
            Authorization: `Bearer ${savedToken}`,
            'Content-Type': 'application/json',
            'X-NebulaLoom-Locale': 'zh-CN',
          },
          body: JSON.stringify({}),
        });
        expect(channelsRes.status).toBe(200);

        // 4. Legacy openloom_session cookie ALSO authenticates cleanly and upgrades to nebulaloom_session
        const legacyCookieRes = await s2.app.request('/api/bootstrap', {
          method: 'GET',
          headers: {
            Cookie: `openloom_session=${savedToken}`,
          },
        });
        expect(legacyCookieRes.status).toBe(200);
        const legacyBody = (await legacyCookieRes.json()) as { principal: { id: string } | null };
        expect(legacyBody.principal?.id).toBe(savedUserId);
        expect(legacyCookieRes.headers.get('set-cookie') ?? '').toContain('nebulaloom_session=');

        // 5. After explicit logout, token is cleanly revoked -> 401 on /api/events/since and null principal on /api/bootstrap
        const logoutRes = await s2.app.request('/api/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${savedToken}` },
        });
        expect(logoutRes.status).toBe(200);

        const afterLogoutSince = await s2.app.request('/api/events/since?afterEventSeq=0', {
          method: 'GET',
          headers: { Authorization: `Bearer ${savedToken}` },
        });
        expect(afterLogoutSince.status).toBe(401);

        const afterLogoutBoot = await s2.app.request('/api/bootstrap', {
          method: 'GET',
          headers: { Authorization: `Bearer ${savedToken}` },
        });
        expect(afterLogoutBoot.status).toBe(200);
        const afterLogoutBody = (await afterLogoutBoot.json()) as { principal: null };
        expect(afterLogoutBody.principal).toBeNull();
      } finally {
        await s2.kernel.close();
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
