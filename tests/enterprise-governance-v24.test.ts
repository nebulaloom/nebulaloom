import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';
import { issueOfflineLicense } from '@nebulaloom/security';

describe('NebulaLoom v2.4.0: Enterprise Governance, Ed25519 Licensing, Compliance Export & SDK DevEx', () => {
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

  it('Enforces governance baseline, verifies audit chain & CSV export, activates Ed25519 commercial license, and exports MIT SDK package', async () => {
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);

    const localOwner = (await bundle.kernel.resolvePrincipal())!;
    await bundle.kernel.enablePlugin('official.auth-org', localOwner);
    const adminSess = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'setup_admin',
      { username: 'ent_admin', displayName: 'Enterprise Admin', password: 'RootPassword123' },
      localOwner
    );

    // 1. Health advertises cap:enterprise-governance/v1
    const health = await reqJson<{ capabilities: string[] }>(bundle, '/api/health');
    expect(health.data.capabilities).toContain('cap:enterprise-governance/v1');

    // 2. Governance overview returns valid audit chain, plugin matrix, and privacy-safe metrics
    const overview = await reqJson<{
      ok: boolean;
      auditChain: { valid: boolean; checkedEntries: number };
      adoptionMetrics: { privacyGuarantee: string; enabledPluginsCount: number };
      pluginEcosystemMatrix: Array<{ id: string; compatibleWithCore: boolean }>;
      license: { tier: string; verified: boolean };
    }>(bundle, '/api/enterprise/governance/overview', { token: adminSess.token });
    expect(overview.status).toBe(200);
    expect(overview.data.auditChain.valid).toBe(true);
    expect(overview.data.adoptionMetrics.privacyGuarantee).toBe('aggregated_counts_only_zero_pii_zero_plaintext');
    expect(overview.data.pluginEcosystemMatrix.length).toBeGreaterThan(0);
    expect(overview.data.license.tier).toBe('community-noncommercial');

    // 3. Update workspace governance baseline
    const policyRes = await reqJson<{
      ok: boolean;
      policy: { externalCollaborationMode: string; auditRetentionDays: number; dlpRedactSecrets: boolean };
    }>(bundle, '/api/enterprise/governance/policy', {
      method: 'PUT',
      token: adminSess.token,
      body: { externalCollaborationMode: 'allowlist', auditRetentionDays: 365, dlpRedactSecrets: true },
    });
    expect(policyRes.status).toBe(200);
    expect(policyRes.data.policy.externalCollaborationMode).toBe('allowlist');
    expect(policyRes.data.policy.auditRetentionDays).toBe(365);

    // 4. Export compliance audit log as CSV
    const csvRes = await bundle.app.request('/api/enterprise/audit/export?format=csv&limit=20', {
      headers: { Authorization: `Bearer ${adminSess.token}` },
    });
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();
    expect(csvText).toContain('id,timestamp,workspaceId,actorId,action,resource,decision,hash');
    expect(csvText).toContain('enterprise.policy.updated');

    // 5. Reject forged commercial license, then verify & activate a genuine Ed25519 offline commercial license
    const forged = await reqJson(bundle, '/api/enterprise/license/activate', {
      method: 'POST',
      token: adminSess.token,
      body: { licenseToken: 'OL1.ZmFrZQ.invalid_sig' },
    });
    expect(forged.status).toBe(400);

    const privKeyPem = await bundle.kernel.getInstancePrivateKeyPem();
    const realLicense = issueOfflineLicense(
      {
        licenseId: 'lic_acme_2026',
        pluginId: 'platform.enterprise',
        orgId: 'Acme Global Corp',
        instanceFingerprint: bundle.kernel.instanceFingerprint,
        plan: 'enterprise',
        maxSeats: 200,
        features: ['sso', 'ha-cluster', 'audit-export'],
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 365 * 86_400_000).toISOString(),
      },
      privKeyPem
    );

    const activated = await reqJson<{ ok: boolean; license: { tier: string; verified: boolean; maxSeats: number } }>(
      bundle,
      '/api/enterprise/license/activate',
      { method: 'POST', token: adminSess.token, body: { licenseToken: realLicense } }
    );
    expect(activated.status).toBe(200);
    expect(activated.data.license.tier).toBe('enterprise-licensed');
    expect(activated.data.license.verified).toBe(true);
    expect(activated.data.license.maxSeats).toBe(200);

    // 6. Developer Experience: MIT SDK scaffold export (blocks path traversal, generates valid files)
    const badExport = await reqJson(bundle, '/api/studio/export-sdk-package', {
      method: 'POST',
      token: adminSess.token,
      body: { pluginId: '../etc/passwd' },
    });
    expect(badExport.status).toBe(400);

    const sdkExport = await reqJson<{
      ok: boolean;
      packageName: string;
      sdkLicense: string;
      files: Record<string, string>;
    }>(bundle, '/api/studio/export-sdk-package', {
      method: 'POST',
      token: adminSess.token,
      body: { pluginId: 'acme.crm-sync', name: 'Acme CRM Sync' },
    });
    expect(sdkExport.status).toBe(200);
    expect(sdkExport.data.packageName).toBe('nebulaloom-plugin-acme-crm-sync');
    expect(sdkExport.data.sdkLicense).toBe('MIT');
    expect(sdkExport.data.files['package.json']).toContain('"license": "MIT"');
    expect(sdkExport.data.files['src/index.ts']).toContain("definePlugin");
  });
});
