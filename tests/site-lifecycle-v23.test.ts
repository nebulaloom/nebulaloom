import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('NebulaLoom v2.3.0: Self-Host Setup Wizard, Non-Destructive Backup Drill & Upgrade Pipeline', () => {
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

  it('Restricts lifecycle center to site admins, runs isolated restore drill, and generates safe self-host configs', async () => {
    const prevMode = process.env.NEBULALOOM_DEPLOYMENT_MODE;
    process.env.NEBULALOOM_DEPLOYMENT_MODE = 'cloud-multi-tenant';
    try {
      const bundle = await createNebulaLoomServer();
      servers.push(bundle);

      const localOwner = (await bundle.kernel.resolvePrincipal())!;
      await bundle.kernel.enablePlugin('official.auth-org', localOwner);
      const adminSess = await bundle.kernel.invokeAction<{ token: string }>(
        'official.auth-org',
        'setup_admin',
        { username: 'site_admin', displayName: 'Site Admin', password: 'RootPassword123' },
        localOwner
      );

      // Register regular org creator (NOT a site maintainer!)
      const reg = await reqJson<{ session: { token: string } }>(bundle, '/api/auth/register', {
        method: 'POST',
        body: { username: 'org_founder', displayName: 'Org Founder', password: 'UserPassword123' },
      });
      expect(reg.status).toBe(201);
      const orgToken = reg.data.session.token;

      // 1. Health advertises cap:site-lifecycle/v1
      const health = await reqJson<{ capabilities: string[] }>(bundle, '/api/health');
      expect(health.data.capabilities).toContain('cap:site-lifecycle/v1');

      // 2. Regular org founder MUST be denied (403) from server lifecycle endpoints!
      expect((await reqJson(bundle, '/api/admin/site-lifecycle/overview', { token: orgToken })).status).toBe(403);
      expect(
        (await reqJson(bundle, '/api/admin/site-lifecycle/backup-drill', { method: 'POST', token: orgToken })).status
      ).toBe(403);

      // 3. Site admin inspects 5-step upgrade readiness overview
      const overview1 = await reqJson<{
        ok: boolean;
        deploymentProfile: string;
        steps: Array<{ id: string; status: string }>;
        recentDrills: unknown[];
      }>(bundle, '/api/admin/site-lifecycle/overview', { token: adminSess.token });
      expect(overview1.status).toBe(200);
      expect(overview1.data.steps).toHaveLength(5);
      expect(overview1.data.recentDrills).toHaveLength(0);

      // 4. Site admin executes real isolated non-destructive restore drill
      const drillRes = await reqJson<{
        ok: boolean;
        drill: { id: string; status: string; verifiedTables: number; sha256: string; durationMs: number };
      }>(bundle, '/api/admin/site-lifecycle/backup-drill', { method: 'POST', token: adminSess.token });
      expect(drillRes.status).toBe(200);
      expect(drillRes.data.drill.status).toBe('passed');
      expect(drillRes.data.drill.verifiedTables).toBeGreaterThanOrEqual(4);
      expect(drillRes.data.drill.sha256).toMatch(/^[a-f0-9]{64}$/);

      // Drill receipt is now persisted and reflected in overview
      const overview2 = await reqJson<{
        steps: Array<{ id: string; status: string }>;
        recentDrills: Array<{ id: string; status: string }>;
      }>(bundle, '/api/admin/site-lifecycle/overview', { token: adminSess.token });
      expect(overview2.data.recentDrills).toHaveLength(1);
      expect(overview2.data.steps.find((s) => s.id === 'backup_and_drill')?.status).toBe('pass');

      // 5. Setup Wizard rejects shell-injection / invalid domain
      const badWizard = await reqJson(bundle, '/api/admin/site-lifecycle/wizard/generate', {
        method: 'POST',
        token: adminSess.token,
        body: { profile: 'enterprise-ha', domain: 'evil.com; rm -rf /' },
      });
      expect(badWizard.status).toBe(400);

      // Generates valid Enterprise HA .env + Caddyfile with freshly generated keys
      const goodWizard = await reqJson<{
        ok: boolean;
        envTemplate: string;
        composeCommand: string;
        reverseProxyConfig: string;
        migrationChecklist: string[];
      }>(bundle, '/api/admin/site-lifecycle/wizard/generate', {
        method: 'POST',
        token: adminSess.token,
        body: { profile: 'enterprise-ha', domain: 'oa.acme.example', tlsMode: 'caddy-auto', enableFederation: true },
      });
      expect(goodWizard.status).toBe(200);
      expect(goodWizard.data.envTemplate).toContain('NEBULALOOM_PUBLIC_DOMAIN=oa.acme.example');
      expect(goodWizard.data.envTemplate).toContain('NEBULALOOM_PG_ROLE_ISOLATION=true');
      expect(goodWizard.data.composeCommand).toBe('docker compose --profile ha up -d --build');
      expect(goodWizard.data.reverseProxyConfig).toContain('oa.acme.example');
      expect(goodWizard.data.migrationChecklist.length).toBeGreaterThanOrEqual(4);
    } finally {
      if (prevMode === undefined) delete process.env.NEBULALOOM_DEPLOYMENT_MODE;
      else process.env.NEBULALOOM_DEPLOYMENT_MODE = prevMode;
    }
  });
});
