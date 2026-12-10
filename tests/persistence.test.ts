import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer } from '@nebulaloom/server';

describe('NebulaLoom Durable Persistence & Restart Rehydration', () => {
  const dirsToClean: string[] = [];

  afterEach(() => {
    while (dirsToClean.length > 0) {
      rmSync(dirsToClean.pop()!, { recursive: true, force: true });
    }
  });

  it('Survives full server restart: auth-org users, quarantined plugins, Studio dynamic bundles, isolated schema data, and audit hash chain', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'nebulaloom-persist-'));
    dirsToClean.push(dataDir);

    // ===== BOOT 1 =====
    const boot1 = await createNebulaLoomServer({ dataDir });
    const localOwner = (await boot1.kernel.resolvePrincipal())!;

    // 1. Publish a brand-new Studio plugin and write business data into its isolated schema
    const draft = await boot1.pluginStudio.generateDraft({
      prompt: '固定资产设备领用管理插件',
      principal: localOwner,
    });
    const pub = await boot1.pluginStudio.publishDraft(draft.draftId, localOwner);
    const customPluginId = pub.record.manifest.id;

    await boot1.kernel.invokeAction(
      customPluginId,
      'create_record',
      { title: 'MacBook Pro M4 领用', details: '研发部测试机' },
      localOwner
    );

    // 2. Quarantine official.integrations
    await boot1.kernel.quarantinePlugin('official.integrations', localOwner, 'maintenance lock');

    // 3. Enable official.auth-org and create super admin
    await boot1.kernel.enablePlugin('official.auth-org', localOwner);
    await boot1.kernel.invokeAction(
      'official.auth-org',
      'setup_admin',
      { username: 'rootadmin', displayName: '企业超管', password: 'PersistPassword#1' },
      localOwner
    );

    // Gracefully shut down Boot 1
    await boot1.kernel.close();

    // ===== BOOT 2 (fresh kernel instance on exact same disk dataDir) =====
    const boot2 = await createNebulaLoomServer({ dataDir });
    try {
      // Auth mode restored automatically to multi-user!
      expect(boot2.kernel.getIdentityProvider().mode).toBe('multi-user');
      expect(await boot2.kernel.resolvePrincipal(null)).toBeNull();

      // Existing admin logs in after restart
      const loginSession = await boot2.kernel.invokeAction<{ token: string }>(
        'official.auth-org',
        'login',
        { username: 'rootadmin', password: 'PersistPassword#1' },
        localOwner
      );
      const adminPrincipal = (await boot2.kernel.resolvePrincipal(loginSession.token))!;
      expect(adminPrincipal.username).toBe('rootadmin');

      // Quarantined plugin remained quarantined after restart!
      expect(boot2.kernel.getPlugin('official.integrations')?.status).toBe('quarantined');

      // Studio dynamic plugin auto-rehydrated via VM sandbox & preserved all DB records!
      const restoredCustom = boot2.kernel.getPlugin(customPluginId);
      expect(restoredCustom?.status).toBe('enabled');

      const listed = await boot2.kernel.invokeAction<{ records: Array<{ title: string }> }>(
        customPluginId,
        'list_records',
        {},
        adminPrincipal
      );
      expect(listed.records.some((r) => r.title === 'MacBook Pro M4 领用')).toBe(true);

      // SHA-256 tamper-evident audit hash-chain across BOTH boots is 100% unbroken!
      expect(boot2.kernel.audit.verifyChain().valid).toBe(true);
    } finally {
      await boot2.kernel.close();
    }
  });
});
