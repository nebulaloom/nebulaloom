import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  exportServerLockfile,
  installPluginOnServer,
  publishPluginFile,
  pullPluginFromHub,
  searchHubPlugins,
  syncServerLockfile,
} from '@nebulaloom/cli';
import { createNebulaLoomHub, type HubServerBundle } from '@nebulaloom/hub';
import {
  compareSemver,
  satisfiesSemverRange,
  validateHubPluginNamespace,
} from '@nebulaloom/protocol';
import { createNebulaLoomServer, type ServerBundle } from '../packages/server/src/app.js';

function makePluginSource(opts: {
  id: string;
  name?: string;
  version: string;
  minCoreVersion?: string;
  requestPerms?: string[];
  allowedHosts?: string[];
  requiredCapabilities?: string[];
  migrations?: Array<{ version: number; name: string; upSql: string }>;
  throwInSetup?: boolean;
}) {
  return `module.exports = definePlugin({
    manifest: {
      id: ${JSON.stringify(opts.id)},
      name: ${JSON.stringify(opts.name ?? opts.id)},
      version: ${JSON.stringify(opts.version)},
      description: 'RFC-005 governance test plugin',
      author: 'Acme Test',
      category: 'business',
      runtime: 'sandbox-worker',
      minCoreVersion: ${JSON.stringify(opts.minCoreVersion ?? '>=0.1.0')},
      consumes: ${JSON.stringify((opts.requiredCapabilities ?? []).map((c) => ({ capability: c, required: true })))},
      permissions: {
        declare: [{ key: 'inv.read', name: 'Read', defaultRoles: ['owner', 'admin', 'member'], riskLevel: 'read' }],
        request: ${JSON.stringify(opts.requestPerms ?? [])}
      },
      network: {
        allowedHosts: ${JSON.stringify(opts.allowedHosts ?? [])},
        allowPrivateNetwork: false
      },
      database: { isolatedSchema: true },
      migrations: ${JSON.stringify(opts.migrations ?? [])},
      ui: { navItems: [], exposeSlots: [], injectSlots: [] },
      ai: { tools: [] }
    },
    async setup(ctx) {
      ${opts.throwInSetup ? `throw new Error('Intentional setup failure in v${opts.version}');` : ''}
      ctx.actions.register('ping', async () => {
        const migs = await ctx.db.query('SELECT version, name FROM plugin_schema_migrations ORDER BY version ASC').catch(() => []);
        return { version: ${JSON.stringify(opts.version)}, migrations: migs };
      });
    }
  });`;
}

describe('RFC-005: Release Handshake, Namespace Governance, Atomic Upgrade/Rollback, Migrations, Multi-Registry & Lockfile Sync', () => {
  const hubs: HubServerBundle[] = [];
  const servers: ServerBundle[] = [];
  const tmpDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()!.kernel.close();
    while (hubs.length > 0) await hubs.pop()!.close();
    while (tmpDirs.length > 0) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  });

  it('validates SemVer ranges and enforces Hub plugin namespace rules', () => {
    expect(compareSemver('0.1.9', '0.1.8')).toBe(1);
    expect(compareSemver('0.2.0', '0.1.99')).toBe(1);
    expect(satisfiesSemverRange('0.1.9', '>=0.1.0')).toBe(true);
    expect(satisfiesSemverRange('0.1.9', '>=0.2.0')).toBe(false);
    expect(satisfiesSemverRange('0.2.5', '^0.2.0')).toBe(true);
    expect(satisfiesSemverRange('0.3.0', '^0.2.0')).toBe(false);
    expect(satisfiesSemverRange('1.4.2', '>=1.0.0 <2.0.0')).toBe(true);

    // official.* reserved
    expect(
      validateHubPluginNamespace('official.im-fake', {
        publisherUsername: 'alice',
        publisherVerified: false,
      }).valid
    ).toBe(false);
    expect(
      validateHubPluginNamespace('official.calendar', {
        publisherUsername: 'nebulaloom',
        publisherVerified: true,
      }).valid
    ).toBe(true);

    // bare single-segment rejected
    expect(
      validateHubPluginNamespace('myplugin', {
        publisherUsername: 'alice',
        publisherVerified: false,
      }).valid
    ).toBe(false);

    // org.<slug>.* bound to matching orgSlug
    expect(
      validateHubPluginNamespace('org.acmecorp.erp', {
        publisherUsername: 'alice',
        publisherVerified: false,
        orgSlug: 'othercorp',
      }).valid
    ).toBe(false);
    expect(
      validateHubPluginNamespace('org.acmecorp.erp', {
        publisherUsername: 'alice',
        publisherVerified: false,
        orgSlug: 'acmecorp',
      }).valid
    ).toBe(true);
  });

  it('exposes RFC-005 Server-App compatibility handshake on /api/health and /api/bootstrap, and blocks incompatible minCoreVersion & missing required capabilities', async () => {
    const server = await createNebulaLoomServer({
      coreVersion: '0.1.9',
      minClientVersion: '0.1.5',
      recommendedClientVersion: '0.1.9',
      clientUpdateBaseUrl: 'https://updates.internal.corp/nebulaloom',
      autoEnablePlugins: ['official.im'],
      useWorkerThreadsForUntrusted: false,
    });
    servers.push(server);

    const health = (await (await server.app.request('/api/health')).json()) as Record<string, unknown>;
    expect(health.coreVersion).toBe('0.1.9');
    expect(health.protocolVersion).toBe(2);
    expect(health.minClientVersion).toBe('0.1.5');
    expect(health.recommendedClientVersion).toBe('0.1.9');
    expect(health.clientUpdateBaseUrl).toBe('https://updates.internal.corp/nebulaloom');

    const boot = (await (await server.app.request('/api/bootstrap')).json()) as Record<string, unknown>;
    expect(boot.coreVersion).toBe('0.1.9');
    expect(boot.protocolVersion).toBe(2);
    expect(boot.minClientVersion).toBe('0.1.5');
    expect(boot.clientUpdateBaseUrl).toBe('https://updates.internal.corp/nebulaloom');

    // minCoreVersion >=9.0.0 must be rejected with 409
    const badCoreSrc = makePluginSource({
      id: 'acme.future-only',
      version: '1.0.0',
      minCoreVersion: '>=9.0.0',
    });
    const badCoreRes = await server.app.request('/api/plugins/import-bundle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceCode: badCoreSrc, autoEnable: true }),
    });
    expect(badCoreRes.status).toBe(409);
    const badCoreBody = (await badCoreRes.json()) as { code: string; error: string };
    expect(badCoreBody.code).toBe('PluginCompatibilityError');

    // Missing required consumes capability must fail enable with missingCapabilities array
    const missingCapSrc = makePluginSource({
      id: 'acme.needs-quantum',
      version: '1.0.0',
      requiredCapabilities: ['cap:quantum/v1'],
    });
    const missingCapRes = await server.app.request('/api/plugins/import-bundle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceCode: missingCapSrc, autoEnable: true }),
    });
    expect(missingCapRes.status).toBe(409);
    const missingCapBody = (await missingCapRes.json()) as { code: string; missingCapabilities: string[] };
    expect(missingCapBody.code).toBe('MissingCapabilitiesError');
    expect(missingCapBody.missingCapabilities).toContain('cap:quantum/v1');
  });

  it('runs full Hub namespace check, declarative migrations, atomic upgrade + permission Diff approval + auto-rollback + manual rollback, Multi-Registry updates & CLI lockfile sync', async () => {
    const hubA = await createNebulaLoomHub({ hubId: 'official-test-hub' });
    const hubB = await createNebulaLoomHub({ hubId: 'corp-private-hub' });
    hubs.push(hubA, hubB);

    const hubAUrl = 'http://official.hub.local';
    const hubBUrl = 'http://corp.hub.local';

    const multiFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(hubAUrl)) {
        return hubA.app.request(url.slice(hubAUrl.length) || '/', init);
      }
      if (url.startsWith(hubBUrl)) {
        return hubB.app.request(url.slice(hubBUrl.length) || '/', init);
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    // Register developer + org on Hub A & Hub B
    const devRegA = await hubA.app.request('/hub/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'acme_dev',
        displayName: 'Acme Dev',
        email: 'acme@example.dev',
        password: 'password123',
      }),
    });
    expect(devRegA.status).toBe(201);
    const devTokenA = ((await devRegA.json()) as { apiToken: string }).apiToken;

    const orgResA = await hubA.app.request('/hub/api/orgs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${devTokenA}` },
      body: JSON.stringify({ slug: 'acmecorp', name: 'Acme Corp' }),
    });
    const { org: orgA, orgAccessToken: orgTokenA } = (await orgResA.json()) as {
      org: { id: string; slug: string };
      orgAccessToken: string;
    };

    // Namespace governance on Hub A
    const officialSpoof = await hubA.app.request('/hub/api/plugins/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${devTokenA}` },
      body: JSON.stringify({
        sourceCode: makePluginSource({ id: 'official.spoofed', version: '1.0.0' }),
        visibility: 'public-free',
      }),
    });
    expect(officialSpoof.status).toBe(400);

    const bareId = await hubA.app.request('/hub/api/plugins/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${devTokenA}` },
      body: JSON.stringify({
        sourceCode: makePluginSource({ id: 'bareplugin', version: '1.0.0' }),
        visibility: 'public-free',
      }),
    });
    expect(bareId.status).toBe(400);

    const wrongOrgNs = await hubA.app.request('/hub/api/plugins/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${devTokenA}` },
      body: JSON.stringify({
        sourceCode: makePluginSource({ id: 'org.othercorp.erp', version: '1.0.0' }),
        visibility: 'private',
        orgId: orgA.id,
      }),
    });
    expect(wrongOrgNs.status).toBe(400);

    const validOrgNs = await hubA.app.request('/hub/api/plugins/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${devTokenA}` },
      body: JSON.stringify({
        sourceCode: makePluginSource({ id: 'org.acmecorp.erp', version: '1.0.0' }),
        visibility: 'private',
        orgId: orgA.id,
      }),
    });
    expect(validOrgNs.status).toBe(201);

    // Publish acme.inventory v1.0.0 on Hub A with declarative migration v1
    const v1Source = makePluginSource({
      id: 'acme.inventory',
      name: 'Acme Inventory',
      version: '1.0.0',
      migrations: [
        { version: 1, name: 'init_items', upSql: 'CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, name TEXT);' },
      ],
    });
    const tmpDir = mkdtempSync(join(tmpdir(), 'nl-rfc005-'));
    tmpDirs.push(tmpDir);
    const v1File = join(tmpDir, 'inv-v1.js');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(v1File, v1Source, 'utf8');
    await publishPluginFile({
      filePath: v1File,
      hubUrl: hubAUrl,
      token: devTokenA,
      visibility: 'public-free',
      releaseNotes: 'Initial v1.0.0 release',
      fetchFn: multiFetch,
    });

    // Publish corp.audit-bridge v1.0.0 on secondary private Hub B
    const devRegB = await hubB.app.request('/hub/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'corp_dev',
        displayName: 'Corp Dev',
        email: 'corp@example.dev',
        password: 'password123',
      }),
    });
    expect(devRegB.status).toBe(201);
    const devTokenB = ((await devRegB.json()) as { apiToken: string }).apiToken;
    const corpSrc = makePluginSource({ id: 'corp.audit-bridge', name: 'Corp Audit Bridge', version: '1.0.0' });
    const corpPub = await hubB.app.request('/hub/api/plugins/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${devTokenB}` },
      body: JSON.stringify({ sourceCode: corpSrc, visibility: 'public-free' }),
    });
    expect(corpPub.status).toBe(201);

    // Boot Server A connected to BOTH Hub A (official) & Hub B (corp)
    const serverA = await createNebulaLoomServer({
      coreVersion: '0.1.9',
      hubUrl: hubAUrl,
      hubFetchFn: multiFetch,
      autoEnablePlugins: ['official.im'],
      useWorkerThreadsForUntrusted: false,
    });
    servers.push(serverA);

    const cfgA = await serverA.app.request('/api/hub/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hubUrl: hubAUrl, orgAccessToken: orgTokenA }),
    });
    expect(cfgA.status).toBe(200);

    const addRegB = await serverA.app.request('/api/hub/registries', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'corp', name: 'Corp Private Hub', url: hubBUrl }),
    });
    expect(addRegB.status).toBe(201);

    // Merged catalog returns plugins from BOTH registries!
    const catBody = (await (await serverA.app.request('/api/hub/catalog')).json()) as {
      plugins: Array<{ id: string; registryId: string }>;
      registriesQueried: string[];
    };
    expect(catBody.registriesQueried).toContain('official');
    expect(catBody.registriesQueried).toContain('corp');
    expect(catBody.plugins.some((p) => p.id === 'acme.inventory')).toBe(true);
    expect(catBody.plugins.some((p) => p.id === 'corp.audit-bridge')).toBe(true);

    // Install acme.inventory@1.0.0 on Server A
    const installV1 = await serverA.app.request('/api/hub/install', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pluginId: 'acme.inventory', autoEnable: true }),
    });
    expect(installV1.status).toBe(201);

    // Verify migration v1 ran inside plugin schema
    const pingV1 = (await (
      await serverA.app.request('/api/plugins/acme.inventory/actions/ping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).json()) as { result: { version: string; migrations: Array<{ version: number }> } };
    expect(pingV1.result.version).toBe('1.0.0');
    expect(pingV1.result.migrations.map((m) => m.version)).toEqual([1]);

    // Publish acme.inventory v1.1.0 (compatible, adds permission + host + migration v2)
    // AND v2.0.0 (requires Core >= 9.0.0, incompatible!)
    const v11Source = makePluginSource({
      id: 'acme.inventory',
      name: 'Acme Inventory',
      version: '1.1.0',
      requestPerms: ['im.message.send'],
      allowedHosts: ['api.acme.example'],
      migrations: [
        { version: 1, name: 'init_items', upSql: 'CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, name TEXT);' },
        { version: 2, name: 'add_sku', upSql: 'ALTER TABLE items ADD COLUMN IF NOT EXISTS sku TEXT;' },
      ],
    });
    const pub11 = await hubA.app.request('/hub/api/plugins/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${devTokenA}` },
      body: JSON.stringify({ sourceCode: v11Source, visibility: 'public-free', releaseNotes: 'Adds SKU + IM notify' }),
    });
    expect(pub11.status).toBe(201);

    const v20Source = makePluginSource({
      id: 'acme.inventory',
      name: 'Acme Inventory',
      version: '2.0.0',
      minCoreVersion: '>=9.0.0',
    });
    const pub20 = await hubA.app.request('/hub/api/plugins/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${devTokenA}` },
      body: JSON.stringify({ sourceCode: v20Source, visibility: 'public-free', releaseNotes: 'Future core only' }),
    });
    expect(pub20.status).toBe(201);

    // GET /api/hub/updates must filter out v2.0.0 and offer v1.1.0 with permissionDiff!
    const updBody = (await (await serverA.app.request('/api/hub/updates')).json()) as {
      updates: Array<{
        pluginId: string;
        currentVersion: string;
        availableVersion: string;
        requiresPermissionApproval: boolean;
        permissionDiff: { addedPermissions: string[]; addedHosts: string[] };
      }>;
    };
    const invUpd = updBody.updates.find((u) => u.pluginId === 'acme.inventory');
    expect(invUpd).toBeDefined();
    expect(invUpd!.currentVersion).toBe('1.0.0');
    expect(invUpd!.availableVersion).toBe('1.1.0');
    expect(invUpd!.requiresPermissionApproval).toBe(true);
    expect(invUpd!.permissionDiff.addedPermissions).toContain('im.message.send');
    expect(invUpd!.permissionDiff.addedHosts).toContain('api.acme.example');

    // Upgrade to v1.1.0 WITHOUT approvePermissionDiff -> HTTP 202 pending_approval (no silent escalation!)
    const pendingRes = await serverA.app.request('/api/plugins/acme.inventory/upgrade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: '1.1.0', approvePermissionDiff: false }),
    });
    expect(pendingRes.status).toBe(202);
    const pendingBody = (await pendingRes.json()) as { status: string; requiresPermissionApproval: boolean };
    expect(pendingBody.status).toBe('pending_approval');
    expect(pendingBody.requiresPermissionApproval).toBe(true);

    // Upgrade WITH approvePermissionDiff: true -> atomic upgrade succeeds + migration v2 applied!
    const approvedRes = await serverA.app.request('/api/plugins/acme.inventory/upgrade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: '1.1.0', approvePermissionDiff: true }),
    });
    expect(approvedRes.status).toBe(200);
    const pingV11 = (await (
      await serverA.app.request('/api/plugins/acme.inventory/actions/ping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).json()) as { result: { version: string; migrations: Array<{ version: number }> } };
    expect(pingV11.result.version).toBe('1.1.0');
    expect(pingV11.result.migrations.map((m) => m.version)).toEqual([1, 2]);

    // Broken v1.2.0 fails in setup() -> AUTOMATICALLY rolls back to v1.1.0!
    const brokenV12 = makePluginSource({
      id: 'acme.inventory',
      name: 'Acme Inventory',
      version: '1.2.0',
      requestPerms: ['im.message.send'],
      allowedHosts: ['api.acme.example'],
      throwInSetup: true,
    });
    const brokenRes = await serverA.app.request('/api/plugins/acme.inventory/upgrade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceCode: brokenV12, approvePermissionDiff: true }),
    });
    expect(brokenRes.status).toBe(400);
    const brokenBody = (await brokenRes.json()) as { rolledBack?: boolean; error: string };
    expect(brokenBody.rolledBack).toBe(true);

    const afterAutoRb = (await (
      await serverA.app.request('/api/plugins/acme.inventory/actions/ping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).json()) as { result: { version: string } };
    expect(afterAutoRb.result.version).toBe('1.1.0');

    // Manual 1-click rollback back to v1.0.0 snapshot!
    const snapsRes = (await (await serverA.app.request('/api/plugins/acme.inventory/snapshots')).json()) as {
      snapshots: Array<{ id: string; version: string }>;
    };
    expect(snapsRes.snapshots.some((s) => s.version === '1.0.0')).toBe(true);
    const v1Snap = snapsRes.snapshots.find((s) => s.version === '1.0.0')!;
    const manualRb = await serverA.app.request('/api/plugins/acme.inventory/rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ snapshotId: v1Snap.id }),
    });
    expect(manualRb.status).toBe(200);
    const afterManualRb = (await (
      await serverA.app.request('/api/plugins/acme.inventory/actions/ping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).json()) as { result: { version: string } };
    expect(afterManualRb.result.version).toBe('1.0.0');

    // CLI full loop: search -> pull (Ed25519 + SHA-256 verified) -> install -> export-lock -> sync onto fresh Server B!
    const searched = await searchHubPlugins({ query: 'inventory', hubUrl: hubAUrl, fetchFn: multiFetch });
    expect(searched.plugins.some((p) => p.id === 'acme.inventory')).toBe(true);

    const pulled = await pullPluginFromHub({
      spec: 'acme.inventory@1.1.0',
      hubUrl: hubAUrl,
      outDir: join(tmpDir, 'pulled'),
      fetchFn: multiFetch,
    });
    expect(pulled.verified).toBe(true);
    expect(readFileSync(pulled.filePath, 'utf8')).toContain('1.1.0');

    const serverAFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      return serverA.app.request(url.replace(/^http:\/\/server-a\.local/, '') || '/', init);
    };
    await installPluginOnServer({
      spec: 'acme.inventory@1.1.0',
      serverUrl: 'http://server-a.local',
      token: 'local-owner',
      approvePermissionDiff: true,
      fetchFn: serverAFetch,
    });

    const lockPath = join(tmpDir, 'nebulaloom-plugins.lock.json');
    const exported = await exportServerLockfile({
      serverUrl: 'http://server-a.local',
      token: 'local-owner',
      outFile: lockPath,
      fetchFn: serverAFetch,
    });
    expect(exported.lockfile.schemaVersion).toBe(1);
    expect(exported.lockfile.plugins.some((p) => p.id === 'acme.inventory' && p.version === '1.1.0')).toBe(true);

    // Boot fresh Server B & sync lockfile via CLI!
    const serverB = await createNebulaLoomServer({
      coreVersion: '0.1.9',
      hubUrl: hubAUrl,
      hubFetchFn: multiFetch,
      autoEnablePlugins: ['official.im'],
      useWorkerThreadsForUntrusted: false,
    });
    servers.push(serverB);
    const serverBFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      return serverB.app.request(url.replace(/^http:\/\/server-b\.local/, '') || '/', init);
    };
    const synced = await syncServerLockfile({
      lockFilePath: lockPath,
      serverUrl: 'http://server-b.local',
      token: 'local-owner',
      approvePermissionDiff: true,
      fetchFn: serverBFetch,
    });
    expect(synced.errors).toEqual([]);
    expect(synced.applied.some((a) => a.id === 'acme.inventory' && a.version === '1.1.0')).toBe(true);

    const pingB = (await (
      await serverB.app.request('/api/plugins/acme.inventory/actions/ping', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).json()) as { result: { version: string; migrations: Array<{ version: number }> } };
    expect(pingB.result.version).toBe('1.1.0');
    expect(pingB.result.migrations.map((m) => m.version)).toEqual([1, 2]);
  });
});
