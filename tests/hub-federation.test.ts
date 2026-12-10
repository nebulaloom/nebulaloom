import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { initPluginProject, publishPluginFile, validatePluginFile } from '@nebulaloom/cli';
import { createNebulaLoomHub, type HubBundle } from '@nebulaloom/hub';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('NebulaLoom Central Hub Federation, Commercial Licensing & CLI', () => {
  const hubs: HubBundle[] = [];
  const servers: ServerBundle[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()?.kernel.close();
    while (hubs.length > 0) await hubs.pop()?.close();
    while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
  });

  function createHubFetchBridge(hub: HubBundle): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const parsed = new URL(urlStr);
      const pathAndQuery = `${parsed.pathname}${parsed.search}`;
      return hub.app.request(pathAndQuery, init);
    }) as typeof fetch;
  }

  it('Full ecosystem loop: CLI scaffold -> Hub security scan & Ed25519 sign -> Private Org isolation -> Commercial purchase & Offline License -> Self-hosted install', async () => {
    const hub = await createNebulaLoomHub();
    hubs.push(hub);
    const hubFetch = createHubFetchBridge(hub);
    const hubUrl = 'http://hub.nebulaloom.test';

    // 1. Developer registers on Hub & creates a Private Enterprise Organization
    const regRes = await hub.app.request('/hub/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'alice_dev',
        displayName: 'Alice Developer',
        email: 'alice@acme.dev',
        password: 'DevPassword123',
      }),
    });
    expect(regRes.status).toBe(201);
    const { apiToken: devToken } = (await regRes.json()) as { apiToken: string };

    const orgRes = await hub.app.request('/hub/api/orgs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${devToken}` },
      body: JSON.stringify({ slug: 'acme-internal', name: 'Acme Corp Private Registry' }),
    });
    expect(orgRes.status).toBe(201);
    const { org, orgAccessToken } = (await orgRes.json()) as {
      org: { id: string; slug: string };
      orgAccessToken: string;
    };

    // 2. CLI scaffolds & validates a Public Free plugin, a Private Org plugin, and a Commercial plugin
    const tmpRoot = mkdtempSync(join(tmpdir(), 'nebulaloom-cli-'));
    tempDirs.push(tmpRoot);

    const freeProj = initPluginProject({
      dir: join(tmpRoot, 'free-plugin'),
      pluginId: 'acme.daily-standup',
      name: '每日站会同步',
    });
    expect(validatePluginFile(freeProj.entryFile).ok).toBe(true);

    const privProj = initPluginProject({
      dir: join(tmpRoot, 'priv-plugin'),
      pluginId: 'acme.secret-erp',
      name: '内部 ERP 桥接（私有）',
    });

    const commProj = initPluginProject({
      dir: join(tmpRoot, 'comm-plugin'),
      pluginId: 'acme.crm-pro',
      name: '商业 CRM Pro',
      commercial: true,
    });

    // Publish all 3 via CLI -> Hub runs VM sandbox + security scan + Ed25519 signature!
    await publishPluginFile({
      filePath: freeProj.entryFile,
      hubUrl,
      token: devToken,
      visibility: 'public-free',
      fetchFn: hubFetch,
    });
    await publishPluginFile({
      filePath: privProj.entryFile,
      hubUrl,
      token: devToken,
      visibility: 'private',
      orgId: org.id,
      fetchFn: hubFetch,
    });
    await publishPluginFile({
      filePath: commProj.entryFile,
      hubUrl,
      token: devToken,
      visibility: 'commercial',
      priceCents: 29900,
      fetchFn: hubFetch,
    });

    // 3. Hub strictly rejects malicious plugin upload containing child_process
    const maliciousSource = `${readFileSync(freeProj.entryFile, 'utf8')}\nconst x = require('child_process');`;
    const badPubRes = await hub.app.request('/hub/api/plugins/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${devToken}` },
      body: JSON.stringify({ sourceCode: maliciousSource, visibility: 'public-free' }),
    });
    expect(badPubRes.status).toBe(400);

    // 4. Boot Self-Hosted NebulaLoom Server connected to Hub (initially WITHOUT private org token)
    const server = await createNebulaLoomServer({ hubUrl, hubFetchFn: hubFetch });
    servers.push(server);
    const owner = (await server.kernel.resolvePrincipal())!;

    await server.hubClient.configureAndSync({ hubUrl }, owner);

    // Public & commercial plugins are visible; private org plugin is HIDDEN & download returns 403!
    const publicCat = await server.hubClient.fetchCatalog();
    expect(publicCat.plugins.some((p) => p.id === 'acme.daily-standup')).toBe(true);
    expect(publicCat.plugins.some((p) => p.id === 'acme.crm-pro')).toBe(true);
    expect(publicCat.plugins.some((p) => p.id === 'acme.secret-erp')).toBe(false);

    await expect(
      server.hubClient.installPluginFromHub('acme.secret-erp', owner, { autoEnable: true })
    ).rejects.toThrow(/Private plugin access denied/);

    // 5. Install Public Free plugin from Hub -> Ed25519 signature verified + runs live!
    const installedFree = await server.hubClient.installPluginFromHub('acme.daily-standup', owner, {
      autoEnable: true,
    });
    expect(installedFree.record.signatureValid).toBe(true);
    expect(installedFree.record.status).toBe('enabled');

    // 6. Configure Org Private Access Token -> now private org plugin installs cleanly!
    await server.hubClient.configureAndSync({ hubUrl, orgAccessToken }, owner);
    const installedPriv = await server.hubClient.installPluginFromHub('acme.secret-erp', owner, {
      autoEnable: true,
    });
    expect(installedPriv.record.status).toBe('enabled');

    // 7. Commercial Plugin: install without license -> enable blocked -> buy license on Hub -> offline verify & enable!
    await server.hubClient.installPluginFromHub('acme.crm-pro', owner, { autoEnable: false });
    await expect(server.kernel.enablePlugin('acme.crm-pro', owner)).rejects.toThrow(
      /valid offline Ed25519 license/
    );

    // Buyer registers on Hub & purchases license bound to this server's instanceFingerprint
    const buyerReg = await hub.app.request('/hub/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'buyer_org', password: 'BuyerPassword123' }),
    });
    const { apiToken: buyerToken } = (await buyerReg.json()) as { apiToken: string };

    const purchaseRes = await hub.app.request('/hub/api/plugins/acme.crm-pro/purchase', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({
        orgId: 'buyer-enterprise',
        instanceFingerprint: server.kernel.instanceFingerprint,
        maxSeats: 150,
      }),
    });
    expect(purchaseRes.status).toBe(201);
    const { licenseToken, order } = (await purchaseRes.json()) as {
      licenseToken: string;
      order: { developerPayoutCents: number };
    };
    expect(order.developerPayoutCents).toBe(Math.round(29900 * 0.85));

    // Verify Alice Developer received 85% creator revenue share in Hub ledger
    const aliceMe = await hub.app.request('/hub/api/auth/me', {
      headers: { Authorization: `Bearer ${devToken}` },
    });
    const aliceJson = (await aliceMe.json()) as { developer: { balanceCents: number } };
    expect(aliceJson.developer.balanceCents).toBe(Math.round(29900 * 0.85));

    // Apply Ed25519 Offline License completely offline on Self-Hosted Server -> enables & runs!
    const enabledComm = await server.kernel.enablePlugin('acme.crm-pro', owner, { licenseToken });
    expect(enabledComm.status).toBe('enabled');
    expect(enabledComm.licenseStatus).toBe('valid');

    const crmRec = await server.kernel.invokeAction<{ id: string; title: string }>(
      'acme.crm-pro',
      'create_record',
      { title: '大客户签约跟进' },
      owner
    );
    expect(crmRec.title).toBe('大客户签约跟进');
  });
});
