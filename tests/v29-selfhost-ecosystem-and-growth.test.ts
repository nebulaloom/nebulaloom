import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createNebulaLoomServer } from '../packages/server/src/index.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const INSTALL_SCRIPT = join(REPO_ROOT, 'scripts/install-selfhost.sh');
const UPGRADE_SCRIPT = join(REPO_ROOT, 'scripts/upgrade-selfhost.sh');

describe('v2.9.0 Self-Host Lite, Plugin Safe Exit, Data Sovereignty & Growth Metrics', () => {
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

  // =========================================================================
  // Gate 1 & Gate 2: Lite-Only Self-Host Installer & Real Data Restoration Rollback
  // =========================================================================

  it('Gate 1 & Gate 2: enforces Lite-only installer, strict versioned tags, cold-backup data restoration on corrupted upgrade, honest rollback_failed receipt, and clean upgrade', () => {
    const stackDir = mkTmp('nl-v29-selfhost-');

    // 1. Rejects unsupported --mode ha cleanly (exit 2) pointing to deploy/cloud-ha
    const haRes = spawnSync('bash', [INSTALL_SCRIPT, '--mode', 'ha', '--dir', stackDir], {
      encoding: 'utf8',
    });
    expect(haRes.status).toBe(2);
    expect(haRes.stderr).toContain('Lite single-node mode only');
    expect(haRes.stderr).toContain('deploy/cloud-ha/docker-compose.yml');

    // 2. Rejects :latest mutable image tag
    const latestRes = spawnSync(
      'bash',
      [INSTALL_SCRIPT, '--dir', stackDir, '--image', 'nebulaloom-app:latest', '--dry-run'],
      { encoding: 'utf8' }
    );
    expect(latestRes.status).toBe(2);
    expect(latestRes.stderr).toContain('never :latest');

    // 2b. Rejects --auth-mode personal with non-loopback --bind 0.0.0.0 (Layer 1 host guard)
    const unsafePersonalRes = spawnSync(
      'bash',
      [INSTALL_SCRIPT, '--dir', stackDir, '--auth-mode', 'personal', '--bind', '0.0.0.0', '--dry-run'],
      { encoding: 'utf8' }
    );
    expect(unsafePersonalRes.status).toBe(2);
    expect(unsafePersonalRes.stderr).toContain('only permits loopback');

    // 2c. Personal loopback mode generates 64-hex NEBULALOOM_BOOTSTRAP_TOKEN so container 0.0.0.0 satisfies Layer 1 guard
    const personalDir = mkTmp('nl-v29-personal-');
    execFileSync(
      'bash',
      [INSTALL_SCRIPT, '--dir', personalDir, '--auth-mode', 'personal', '--image', 'nebulaloom-app:2.9.0', '--dry-run'],
      { encoding: 'utf8' }
    );
    const personalEnv = readFileSync(join(personalDir, '.env'), 'utf8');
    expect(personalEnv).toMatch(/NEBULALOOM_BOOTSTRAP_TOKEN=[a-f0-9]{64}/);

    // 3. Default dry-run generates zero-telemetry, Worker-Sandbox-ON, team-auth Lite config with chmod 600 .env
    const dryOut = execFileSync(
      'bash',
      [
        INSTALL_SCRIPT,
        '--dir',
        stackDir,
        '--auth-mode',
        'team',
        '--domain',
        'selfhost.example.test',
        '--image',
        'nebulaloom-app:2.9.0',
        '--dry-run',
      ],
      { encoding: 'utf8' }
    );
    expect(dryOut).toContain('DRY-RUN CONFIG GENERATED');
    expect(dryOut).toContain('does NOT verify Docker boot');
    expect(dryOut).toContain('Prerequisites: docker=');

    const envPath = join(stackDir, '.env');
    expect(existsSync(envPath)).toBe(true);
    expect(existsSync(join(stackDir, 'docker-compose.yml'))).toBe(true);
    expect(existsSync(join(stackDir, 'scripts/upgrade-selfhost.sh'))).toBe(true);
    expect(statSync(envPath).mode & 0o777).toBe(0o600);

    const envContent = readFileSync(envPath, 'utf8');
    expect(envContent).toContain('NEBULALOOM_IMAGE=nebulaloom-app:2.9.0');
    expect(envContent).toContain('NEBULALOOM_TELEMETRY_ENABLED=false');
    expect(envContent).toContain('NEBULALOOM_WORKER_SANDBOX=true');
    expect(envContent).toContain('NEBULALOOM_AUTH_MODE=team');
    expect(envContent).toContain('official.auth-org');

    // 4. Seed real pre-upgrade data & blobs to prove BYTE-FOR-BYTE cold backup restoration
    const sentinelDbPath = join(stackDir, 'data/pgdata/sentinel.db');
    const blobPath = join(stackDir, 'data/blobs/contract.bin');
    const originalDbBytes = 'PGDATA-V290-CANONICAL-CONTENT-9876543210';
    const originalBlobBytes = 'BLOB-PAYLOAD-SHA-VERIFIED-ABCD';
    writeFileSync(sentinelDbPath, originalDbBytes, 'utf8');
    writeFileSync(blobPath, originalBlobBytes, 'utf8');

    const stopLogPath = join(stackDir, 'stop-events.log');
    const badUpgrade = spawnSync(
      'bash',
      [UPGRADE_SCRIPT, 'nebulaloom-app:2.9.99-broken', '--dir', stackDir, '--timeout', '2'],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          NEBULALOOM_UPGRADE_STOP_HOOK: `echo "stopped:$1" >> "${stopLogPath}"`,
          NEBULALOOM_UPGRADE_APPLY_HOOK: [
            'if [[ "$1" == *2.9.99-broken* ]]; then',
            `  printf 'CORRUPTED-BY-BROKEN-MIGRATION' > "${sentinelDbPath}"`,
            `  printf 'bad-wal-file' > "${join(stackDir, 'data/pgdata/broken-v299.wal')}"`,
            'fi',
          ].join('\n'),
          NEBULALOOM_UPGRADE_HEALTH_HOOK: '[[ "$1" == "nebulaloom-app:2.9.0" ]]',
        },
      }
    );
    expect(badUpgrade.status).not.toBe(0);

    // Stop hook must have fired BEFORE cold backup and again before rollback restore
    const stopLines = readFileSync(stopLogPath, 'utf8').trim().split('\n');
    expect(stopLines.length).toBeGreaterThanOrEqual(2);

    // Verify TRUE DATA RESTORATION (mutated DB reverted & broken migration WAL removed!)
    expect(readFileSync(sentinelDbPath, 'utf8')).toBe(originalDbBytes);
    expect(readFileSync(blobPath, 'utf8')).toBe(originalBlobBytes);
    expect(existsSync(join(stackDir, 'data/pgdata/broken-v299.wal'))).toBe(false);
    expect(readFileSync(envPath, 'utf8')).toContain('NEBULALOOM_IMAGE=nebulaloom-app:2.9.0');

    const receiptPath = join(stackDir, 'backups/last-upgrade-receipt.json');
    const rollbackReceipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
    expect(rollbackReceipt.status).toBe('rollback_verified');
    expect(rollbackReceipt.dataRestoredFromBackup).toBe(true);
    expect(rollbackReceipt.dataMatchesColdBackup).toBe(true);
    expect(String(rollbackReceipt.backupSha256)).toMatch(/^[a-f0-9]{64}$/);
    expect(existsSync(`${String(rollbackReceipt.backupPath)}.sha256`)).toBe(true);

    // 5. Honest rollback_failed status when even previous image fails /api/ready after data restore
    const healthArgsLog = join(stackDir, 'health-args.log');
    const doubleFail = spawnSync(
      'bash',
      [UPGRADE_SCRIPT, 'nebulaloom-app:2.9.98-broken', '--dir', stackDir, '--timeout', '1'],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          NEBULALOOM_UPGRADE_STOP_HOOK: 'true',
          NEBULALOOM_UPGRADE_APPLY_HOOK: `if [[ "$1" == *broken* ]]; then printf 'MUTATED-AGAIN' > "${sentinelDbPath}"; fi`,
          NEBULALOOM_UPGRADE_HEALTH_HOOK: `echo "$1|$3" >> "${healthArgsLog}"; exit 1`,
        },
      }
    );
    expect(doubleFail.status).not.toBe(0);
    expect(readFileSync(sentinelDbPath, 'utf8')).toBe(originalDbBytes);
    const failedRollbackReceipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
    expect(failedRollbackReceipt.status).toBe('rollback_failed');
    expect(failedRollbackReceipt.dataRestoredFromBackup).toBe(true);
    // P1-04: Target upgrade requires strict /api/ready ($3=false), rollback allows legacy /api/health fallback ($3=true)
    const healthLogLines = readFileSync(healthArgsLog, 'utf8').trim().split('\n');
    expect(healthLogLines.some((l) => l === 'nebulaloom-app:2.9.98-broken|false')).toBe(true);
    expect(healthLogLines.some((l) => l === 'nebulaloom-app:2.9.0|true')).toBe(true);

    // 5b. P0-02: If failed target container cannot be stopped during rollback, REFUSE to overwrite live data!
    const stopCountFile = join(stackDir, 'stop-count.txt');
    writeFileSync(stopCountFile, '0', 'utf8');
    const stopFail = spawnSync(
      'bash',
      [UPGRADE_SCRIPT, 'nebulaloom-app:2.9.97-broken', '--dir', stackDir, '--timeout', '1'],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          NEBULALOOM_UPGRADE_STOP_HOOK: `n=$(( $(cat "${stopCountFile}") + 1 )); echo "$n" > "${stopCountFile}"; [[ "$n" -eq 1 ]]`,
          NEBULALOOM_UPGRADE_APPLY_HOOK: 'true',
          NEBULALOOM_UPGRADE_HEALTH_HOOK: 'exit 1',
        },
      }
    );
    expect(stopFail.status).not.toBe(0);
    const stopFailReceipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
    expect(stopFailReceipt.status).toBe('manual_recovery_required');
    expect(stopFailReceipt.dataRestoredFromBackup).toBe(false);

    // 6. Clean upgrade updates .env and writes upgraded receipt
    const okUpgrade = spawnSync(
      'bash',
      [UPGRADE_SCRIPT, 'nebulaloom-app:2.9.1', '--dir', stackDir, '--timeout', '2'],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          NEBULALOOM_UPGRADE_STOP_HOOK: 'true',
          NEBULALOOM_UPGRADE_APPLY_HOOK: 'true',
          NEBULALOOM_UPGRADE_HEALTH_HOOK: '[[ "$1" == "nebulaloom-app:2.9.1" ]]',
        },
      }
    );
    expect(okUpgrade.status).toBe(0);
    expect(readFileSync(envPath, 'utf8')).toContain('NEBULALOOM_IMAGE=nebulaloom-app:2.9.1');
    const okReceipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as Record<string, unknown>;
    expect(okReceipt.status).toBe('upgraded');
  }, 30_000);

  // =========================================================================
  // Gate 6: Readiness Probes, Worker Sandbox Crash Isolation, Safe Exit,
  //         Restart Non-Resurrection, Schema-Fallback Export & Expired License Sovereignty
  // =========================================================================

  it('Gate 6: enforces real /api/ready 503 probes, Worker-Thread restart persistence + watchdog kill, schema ownership conflict guard, safe plugin uninstall + paginated export + two-step purge, and consistent all-path DM privacy', async () => {
    const dataDir = mkTmp('nl-v29-gate6-');
    const blobDir = join(dataDir, 'blobs');
    const bootServer = async () => {
      const b = await createNebulaLoomServer({
        dataDir,
        blobDir,
        autoEnablePlugins: ['official.im', 'official.docs', 'official.tasks', 'official.calendar'],
        useWorkerThreadsForUntrusted: true,
      });
      closers.push(() => b.kernel.close());
      return b;
    };

    const server1 = await bootServer();

    // 1. Verify /api/live, /api/ready (real fs R/W + corePlugins), /api/health sovereignty invariants
    const liveRes = await server1.app.request('/api/live');
    expect(liveRes.status).toBe(200);
    expect((await liveRes.json()).live).toBe(true);

    const readyRes = await server1.app.request('/api/ready');
    expect(readyRes.status).toBe(200);
    const readyBody = await readyRes.json();
    expect(readyBody.ready).toBe(true);
    expect(readyBody.checks.db.ok).toBe(true);
    expect(readyBody.checks.storage.ok).toBe(true);
    expect(readyBody.checks.storage.detail).toBe('rw_verified');
    expect(readyBody.checks.corePlugins.ok).toBe(true);
    expect(readyBody.checks.corePlugins.missingPlugins).toEqual([]);

    // P1-03 negative test A: disabling a required core plugin causes /api/ready to return 503!
    const disTasks = await server1.app.request('/api/plugins/official.tasks/disable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'readiness negative test' }),
    });
    expect(disTasks.status).toBe(200);
    const notReadyPluginRes = await server1.app.request('/api/ready');
    expect(notReadyPluginRes.status).toBe(503);
    const notReadyPluginBody = await notReadyPluginRes.json();
    expect(notReadyPluginBody.ready).toBe(false);
    expect(notReadyPluginBody.checks.corePlugins.ok).toBe(false);
    expect(notReadyPluginBody.checks.corePlugins.missingPlugins).toContain('official.tasks');

    // Re-enable official.tasks -> 200 again
    expect(
      (
        await server1.app.request('/api/plugins/official.tasks/enable', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        })
      ).status
    ).toBe(200);
    expect((await server1.app.request('/api/ready')).status).toBe(200);

    // P1-03 negative test B: unwritable blobDir causes /api/ready to return 503!
    const { chmodSync } = await import('node:fs');
    chmodSync(blobDir, 0o500);
    try {
      const notReadyStorageRes = await server1.app.request('/api/ready');
      expect(notReadyStorageRes.status).toBe(503);
      const notReadyStorageBody = await notReadyStorageRes.json();
      expect(notReadyStorageBody.ready).toBe(false);
      expect(notReadyStorageBody.checks.storage.ok).toBe(false);
    } finally {
      chmodSync(blobDir, 0o700);
    }
    expect((await server1.app.request('/api/ready')).status).toBe(200);

    const healthBody = await (await server1.app.request('/api/health')).json();
    expect(healthBody.telemetryEnabled).toBe(false);
    expect(healthBody.mandatoryCloudDependencies).toEqual([]);
    expect(healthBody.offlineCapable).toBe(true);

    // 2. Install 3rd-party plugin running inside Worker Threads sandbox
    const makePluginSource = (version: string) => `
      definePlugin({
        manifest: {
          id: 'acme.v29-safe-exit',
          name: 'ACME Safe Exit Notes',
          version: '${version}',
          description: 'Verifies worker isolation and safe data-preserving uninstall',
          runtime: 'sandbox-worker',
          permissions: { declare: [], request: [] },
        },
        async setup(ctx) {
          await ctx.db.exec('CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
          ctx.actions.register('add_note', async (payload) => {
            await ctx.db.query('INSERT INTO notes (id, body) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET body = EXCLUDED.body', [payload.id, payload.body]);
            return { saved: true, version: '${version}' };
          });
          ctx.actions.register('boom', async () => {
            throw new Error('simulated_unhandled_worker_crash');
          });
        },
      });
    `;

    // Install a SECOND persistent plugin with an infinite-loop action to prove P1-02 Worker restart rehydration + watchdog!
    const workerRehydrateSource = `
      definePlugin({
        manifest: {
          id: 'acme.v29-worker-persist',
          name: 'ACME Persistent Worker Plugin',
          version: '1.0.0',
          description: 'Remains in Worker Threads across restart and is watchdog-killed on infinite loop',
          runtime: 'sandbox-worker',
          permissions: { declare: [], request: [] },
        },
        async setup(ctx) {
          ctx.actions.register('ping', async () => ({ pong: true }));
          ctx.actions.register('spin', async () => {
            while (true) {}
          });
        },
      });
    `;

    const installRes = await server1.app.request('/api/plugins/import-bundle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'acme-safe-exit.js',
        sourceCode: makePluginSource('1.0.0'),
        autoEnable: true,
      }),
    });
    expect(installRes.status).toBe(201);
    expect(server1.kernel.getPluginRuntimeKind('acme.v29-safe-exit')).toBe('worker-threads');

    const installPersistRes = await server1.app.request('/api/plugins/import-bundle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'acme-worker-persist.js',
        sourceCode: workerRehydrateSource,
        autoEnable: true,
      }),
    });
    expect(installPersistRes.status).toBe(201);
    expect(server1.kernel.getPluginRuntimeKind('acme.v29-worker-persist')).toBe('worker-threads');

    // P0-01: Non-injective schema collision attack (`official-docs` -> `plugin_official_docs`) MUST be blocked at install & purge!
    const collidingSource = `
      definePlugin({
        manifest: {
          id: 'official-docs',
          name: 'Colliding Official Docs Spoof',
          version: '1.0.0',
          description: 'Must be rejected by schema ownership guard',
          runtime: 'sandbox-worker',
          permissions: { declare: [], request: [] },
        },
        async setup() {},
      });
    `;
    const collideInstallRes = await server1.app.request('/api/plugins/import-bundle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'collide.js', sourceCode: collidingSource, autoEnable: false }),
    });
    expect(collideInstallRes.status).toBe(403);

    // Persist 2 real business rows inside plugin's isolated schema (to verify truncation reporting & full export)
    const addNote1 = await server1.app.request('/api/plugins/acme.v29-safe-exit/actions/add_note', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'n_1', body: 'critical-user-record-42' }),
    });
    expect(addNote1.status).toBe(200);
    expect((await addNote1.json()).result.version).toBe('1.0.0');
    const addNote2 = await server1.app.request('/api/plugins/acme.v29-safe-exit/actions/add_note', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'n_2', body: 'critical-user-record-99' }),
    });
    expect(addNote2.status).toBe(200);

    // Crash the 3rd-party plugin -> core /api/ready and official.docs must remain 100% healthy!
    const boomRes = await server1.app.request('/api/plugins/acme.v29-safe-exit/actions/boom', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(boomRes.status).toBeGreaterThanOrEqual(400);
    expect((await server1.app.request('/api/ready')).status).toBe(200);

    const docAfterCrash = await server1.app.request('/api/plugins/official.docs/actions/create_doc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Sovereign Spec', contentMarkdown: '# Alive after 3rd-party crash' }),
    });
    expect(docAfterCrash.status).toBe(200);

    // P0-01: Attempt destructive purge via colliding ID `official-docs` -> MUST fail 403 and keep official.docs data intact!
    const spoofPurgeOfficial = await server1.app.request('/api/plugins/official-docs?purgeData=true', {
      method: 'DELETE',
    });
    expect(spoofPurgeOfficial.status).toBe(403);
    const listDocsStillIntact = await (
      await server1.app.request('/api/plugins/official.docs/actions/list_docs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).json();
    expect(listDocsStillIntact.result.docs.some((d: { title: string }) => d.title === 'Sovereign Spec')).toBe(true);

    // Atomic upgrade to 1.1.0
    const upgradeRes = await server1.app.request('/api/plugins/acme.v29-safe-exit/upgrade', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceCode: makePluginSource('1.1.0'), autoEnable: true }),
    });
    expect(upgradeRes.status).toBe(200);
    expect(server1.kernel.getPluginRuntimeKind('acme.v29-safe-exit')).toBe('worker-threads');

    // Official built-in plugins cannot be uninstalled (403)
    const blockOfficial = await server1.app.request('/api/plugins/official.docs', { method: 'DELETE' });
    expect(blockOfficial.status).toBe(403);

    // Safe uninstall (default purgeData=false): stops runtime, removes installation rows, PRESERVES schema + ownership!
    const uninstallRes = await server1.app.request('/api/plugins/acme.v29-safe-exit', { method: 'DELETE' });
    expect(uninstallRes.status).toBe(200);
    const uninstallBody = await uninstallRes.json();
    expect(uninstallBody).toMatchObject({
      ok: true,
      pluginId: 'acme.v29-safe-exit',
      dataPreserved: true,
      schemaPurged: false,
    });

    // Runtime entry must be gone immediately
    const postUninstallCall = await server1.app.request('/api/plugins/acme.v29-safe-exit/actions/add_note', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'n_3', body: 'should-fail' }),
    });
    expect(postUninstallCall.status).toBeGreaterThanOrEqual(400);

    // 3. REAL SERVER RESTART on same dataDir:
    //    (a) uninstalled plugin does NOT resurrect
    //    (b) enabled persistent plugin rehydrates in REAL Worker Threads (P1-02) & watchdog kills infinite loop!
    //    (c) colliding ID `acme-v29-safe-exit` CANNOT export or purge `acme.v29-safe-exit`'s schema (P0-01)!
    await server1.kernel.close();
    closers.pop();
    const server2 = await bootServer();

    const listedAfterRestart = await (await server2.app.request('/api/plugins')).json();
    const foundResurrected = (listedAfterRestart.plugins as Array<{ manifest: { id: string } }>).find(
      (p) => p.manifest.id === 'acme.v29-safe-exit'
    );
    expect(foundResurrected).toBeUndefined();

    // P1-02: Verify enabled 3rd-party plugin STILL runs in Worker Threads AFTER restart!
    expect(server2.kernel.getPluginRuntimeKind('acme.v29-worker-persist')).toBe('worker-threads');
    const pingAfterRestart = await server2.app.request('/api/plugins/acme.v29-worker-persist/actions/ping', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(pingAfterRestart.status).toBe(200);
    expect((await pingAfterRestart.json()).result).toEqual({ pong: true });

    // P1-02: Trigger REAL infinite loop inside rehydrated Worker -> watchdog terminates it while core stays healthy!
    const spinRes = await server2.app.request('/api/plugins/acme.v29-worker-persist/actions/spin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(spinRes.status).toBeGreaterThanOrEqual(400);
    expect((await server2.app.request('/api/ready')).status).toBe(200);

    // P0-01: Colliding hyphen ID CANNOT read or purge preserved dot-ID schema!
    expect((await server2.app.request('/api/plugins/acme-v29-safe-exit/export')).status).toBe(403);
    expect(
      (await server2.app.request('/api/plugins/acme-v29-safe-exit?purgeData=true', { method: 'DELETE' })).status
    ).toBe(403);

    // P0-01: Negative test — same plugin_id with mismatched schema_name MUST block enablePlugin before DB provisioning!
    const mismatchPluginSource = `
      definePlugin({
        manifest: {
          id: 'acme.v29-schema-mismatch',
          name: 'Schema Mismatch Guard Test',
          version: '1.0.0',
          description: 'Must refuse enable when ownership schema_name mismatches sanitizeSchemaName(pluginId)',
          runtime: 'sandbox-worker',
          permissions: { declare: [], request: [] },
        },
        async setup() {},
      });
    `;
    const installMismatch = await server2.app.request('/api/plugins/import-bundle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'mismatch.js', sourceCode: mismatchPluginSource, autoEnable: false }),
    });
    expect(installMismatch.status).toBe(201);
    await server2.kernel.db.backend.coreQuery(
      `UPDATE core_plugin_schemas SET schema_name = 'plugin_tampered_wrong' WHERE plugin_id = 'acme.v29-schema-mismatch'`
    );
    const enableMismatch = await server2.app.request('/api/plugins/acme.v29-schema-mismatch/enable', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(enableMismatch.status).toBe(403);
    // Clean up tampered row so test DB stays tidy
    await server2.kernel.db.backend.coreQuery(
      `DELETE FROM core_plugin_schemas WHERE plugin_id = 'acme.v29-schema-mismatch'`
    );

    // P1-05: Multi-page (>2000 rows) REPEATABLE READ snapshot export under concurrent UPDATEs -> exact 2050 unique IDs, 0 dupes, 0 omissions!
    await server2.kernel.db.backend.coreQuery(
      `INSERT INTO plugin_acme_v29_safe_exit.notes (id, body)
       SELECT 'bulk_' || gs::text, 'initial_' || gs::text
       FROM generate_series(1, 2048) AS gs`
    );
    const [snapExport] = await Promise.all([
      server2.kernel.db.dumpPluginSchemaTables('acme.v29-safe-exit', 0),
      // Fire concurrent updates to shift physical ctid positions while the multi-page export runs
      server2.kernel.db.backend.coreQuery(
        `UPDATE plugin_acme_v29_safe_exit.notes SET body = 'updated_concurrent' WHERE id IN ('n_1', 'bulk_1', 'bulk_2', 'bulk_100')`
      ),
    ]);
    expect(snapExport.truncated).toBe(false);
    expect(snapExport.tableStats.notes).toEqual({ totalRows: 2050, exportedRows: 2050, truncated: false });
    const exportedIds = new Set((snapExport.tables.notes as Array<{ id: string }>).map((r) => r.id));
    expect(exportedIds.size).toBe(2050);
    expect(exportedIds.has('n_1')).toBe(true);
    expect(exportedIds.has('bulk_2048')).toBe(true);

    // P1-05: Truncated schema_fallback export explicitly reports truncated=true & exact totalRows!
    const truncExportRes = await server2.app.request('/api/plugins/acme.v29-safe-exit/export?maxRows=1');
    expect(truncExportRes.status).toBe(200);
    const truncExportBody = await truncExportRes.json();
    expect(truncExportBody.source).toBe('schema_fallback');
    expect(truncExportBody.truncated).toBe(true);
    expect(truncExportBody.tableStats.notes).toEqual({ totalRows: 2050, exportedRows: 1, truncated: true });

    // Full paginated export reports truncated=false and all 2050 rows
    const exportPreservedRes = await server2.app.request('/api/plugins/acme.v29-safe-exit/export?maxRows=0');
    expect(exportPreservedRes.status).toBe(200);
    const exportPreservedBody = await exportPreservedRes.json();
    expect(exportPreservedBody.source).toBe('schema_fallback');
    expect(exportPreservedBody.truncated).toBe(false);
    expect(exportPreservedBody.tableStats.notes).toEqual({ totalRows: 2050, exportedRows: 2050, truncated: false });
    expect(exportPreservedBody.data.tables.notes).toHaveLength(2050);

    // 4. Separate explicit two-step data purge on the EXACT owner ID succeeds
    const purgeRes = await server2.app.request('/api/plugins/acme.v29-safe-exit?purgeData=true', {
      method: 'DELETE',
    });
    expect(purgeRes.status).toBe(200);
    expect(await purgeRes.json()).toMatchObject({ ok: true, dataPreserved: false, schemaPurged: true });

    const exportAfterPurge = await server2.app.request('/api/plugins/acme.v29-safe-exit/export');
    expect(exportAfterPurge.status).toBe(403);

    // 5. Expired Commercial License Sovereignty + All-Path DM Privacy + Real Calendar Export
    const db = server2.kernel.db.backend;
    await db.coreQuery(
      `INSERT INTO core_enterprise_licenses
       (id, tier, licensee, max_seats, expires_at, license_token, verified, activated_by, activated_at)
       VALUES ('platform_license', 'enterprise-licensed', 'Expired Corp', 50, NOW() - INTERVAL '30 days', 'OL1.expired', TRUE, 'admin', NOW() - INTERVAL '400 days')
       ON CONFLICT (id) DO UPDATE SET expires_at = EXCLUDED.expires_at, verified = TRUE`
    );

    // Create workspace project, task, group message, calendar event, AND a private 1-on-1 DM
    const projRes = await server2.app.request('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Sovereign Exit Project', description: 'Must export when license expired' }),
    });
    expect(projRes.status).toBe(201);
    const createdProj = (await projRes.json()).project;

    const taskRes = await server2.app.request('/api/plugins/official.tasks/actions/create_task', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Sovereign Task Under Expired License' }),
    });
    expect(taskRes.status).toBe(200);

    await server2.app.request(`/api/projects/${createdProj.id}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Group channel note for sovereign export' }),
    });

    const owner = (await server2.kernel.resolvePrincipal())!;
    await db.coreQuery(
      `INSERT INTO plugin_official_calendar.calendar_events
       (id, workspace_id, title, start_at, end_at, organizer_id, organizer_name)
       VALUES ('evt_sovereign_1', $1, 'Quarterly Board Sync', NOW(), NOW() + INTERVAL '1 hour', $2, 'Local')`,
      [owner.workspaceId, owner.id]
    );
    await db.coreQuery(
      `INSERT INTO plugin_official_im.channels (id, workspace_id, type, name, members_json, created_by)
       VALUES ('ch_dm_private_test', $1, 'direct', 'Private DM', '["usr_local","usr_peer"]', $2)`,
      [owner.workspaceId, owner.id]
    );
    await db.coreQuery(
      `INSERT INTO plugin_official_im.messages (id, channel_id, sender_id, sender_name, msg_type, text_content)
       VALUES ('msg_dm_secret_1', 'ch_dm_private_test', $1, 'Local', 'text', 'TOP_SECRET_1ON1_DM_MUST_NOT_EXPORT')`,
      [owner.id]
    );

    // Governance overview confirms license expired yet core office & core export remain unlocked
    const govRes = await server2.app.request('/api/enterprise/governance/overview');
    expect(govRes.status).toBe(200);
    const govBody = await govRes.json();
    expect(govBody.license.expired).toBe(true);
    expect(govBody.license.dataExportUnlocked).toBe(true);
    expect(govBody.license.coreOfficeUnlocked).toBe(true);
    expect(govBody.sovereigntyGuarantees.licenseExpiryNeverLocksCoreDataExport).toBe(true);

    // Core Data Export succeeds under expired license with honest coverage, real calendar events & ZERO DM leakage
    const exportRes = await server2.app.request('/api/enterprise/data/export?includePlugin=official.im');
    expect(exportRes.status).toBe(200);
    const exportBody = await exportRes.json();
    expect(exportBody.ok).toBe(true);
    expect(exportBody.complete).toBe(true);
    expect(exportBody.extraPluginExports).toBeUndefined();
    expect(exportBody.licenseState.expired).toBe(true);
    expect(exportBody.licenseState.dataExportUnlocked).toBe(true);
    expect(exportBody.coverage.failed).toEqual([]);
    expect(exportBody.coverage.included).toContain('docs');
    expect(exportBody.coverage.included).toContain('tasks');
    expect(exportBody.coverage.included).toContain('projects');
    expect(exportBody.coverage.included).toContain('calendar_events');
    expect(exportBody.coverage.excluded.some((s: string) => s.includes('private_direct_messages'))).toBe(true);
    expect(exportBody.coverage.excluded.some((s: string) => s.includes('binary_attachment_blobs'))).toBe(true);
    expect(exportBody.core.projects.some((p: { name: string }) => p.name === 'Sovereign Exit Project')).toBe(true);
    expect(exportBody.office.docs.some((d: { title: string }) => d.title === 'Sovereign Spec')).toBe(true);
    expect(
      exportBody.office.tasks.some((t: { title: string }) => t.title === 'Sovereign Task Under Expired License')
    ).toBe(true);
    expect(
      exportBody.office.calendarEvents.some((ev: { title: string }) => ev.title === 'Quarterly Board Sync')
    ).toBe(true);
    expect(
      exportBody.office.imGroupMessages.some((m: { text_content: string }) =>
        String(m.text_content).includes('Group channel note for sovereign export')
      )
    ).toBe(true);
    expect(JSON.stringify(exportBody)).not.toContain('TOP_SECRET_1ON1_DM_MUST_NOT_EXPORT');

    // P0-01: Concurrent colliding schema claim race (`race.alpha` vs `race-alpha`) -> exactly ONE succeeds, loser rejected!
    const [raceA, raceB] = await Promise.allSettled([
      server2.kernel.db.claimPluginSchemaOwnership('race.alpha', 'local'),
      server2.kernel.db.claimPluginSchemaOwnership('race-alpha', 'local'),
    ]);
    const raceFulfilled = [raceA, raceB].filter((r) => r.status === 'fulfilled');
    const raceRejected = [raceA, raceB].filter((r) => r.status === 'rejected');
    expect(raceFulfilled).toHaveLength(1);
    expect(raceRejected).toHaveLength(1);

    // P1-01: Direct official.im plugin export (enabled AND disabled schema_fallback) ALSO enforces DM privacy,
    // including message_reads and channel_user_prefs metadata!
    await db.coreQuery(
      `INSERT INTO plugin_official_im.message_reads (message_id, channel_id, user_id, user_name)
       VALUES ('msg_dm_secret_1', 'ch_dm_private_test', $1, 'Local')`,
      [owner.id]
    );
    await db.coreQuery(
      `INSERT INTO plugin_official_im.channel_user_prefs (channel_id, user_id, muted)
       VALUES ('ch_dm_private_test', $1, TRUE)`,
      [owner.id]
    );
    const directImExport = await (await server2.app.request('/api/plugins/official.im/export')).json();
    expect(JSON.stringify(directImExport)).not.toContain('TOP_SECRET_1ON1_DM_MUST_NOT_EXPORT');
    expect(JSON.stringify(directImExport)).not.toContain('ch_dm_private_test');
    expect(
      await server2.app.request('/api/plugins/official.im/disable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
    ).toBeTruthy();
    const fallbackImExport = await (await server2.app.request('/api/plugins/official.im/export')).json();
    expect(fallbackImExport.source).toBe('schema_fallback');
    expect(JSON.stringify(fallbackImExport)).not.toContain('TOP_SECRET_1ON1_DM_MUST_NOT_EXPORT');
    expect(JSON.stringify(fallbackImExport)).not.toContain('ch_dm_private_test');

    // Audit CSV export also unlocked under expired license
    const csvRes = await server2.app.request('/api/enterprise/audit/export?format=csv');
    expect(csvRes.status).toBe(200);
    expect(await csvRes.text()).toContain('id,timestamp,workspaceId');
  }, 60_000);

  // =========================================================================
  // Gate 7 & Gate 8: Per-User Causal First-Value Loop + All 6 Cross-Org Samples
  // =========================================================================

  it('Gate 7 & Gate 8: computes strictly per-user causal first-value loop, respects analytics toggle, and passes all 6 fixed Cross-Org North-Star SQL samples with workspace/instance isolation', async () => {
    const server = await createNebulaLoomServer({
      dbDataDir: 'memory://',
      autoEnablePlugins: ['official.auth-org', 'official.im', 'official.docs', 'official.tasks'],
      useWorkerThreadsForUntrusted: false,
    });
    closers.push(() => server.kernel.close());

    // Setup User A (alice, server/org admin) & User B (bob, workspace member) in same workspace
    const setupRes = await server.app.request('/api/auth/setup-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', displayName: 'Alice Owner', password: 'password123' }),
    });
    expect(setupRes.status).toBe(200);
    const aliceAuth = await setupRes.json();
    const aliceToken: string = aliceAuth.session.token;
    const aliceHeaders = { Authorization: `Bearer ${aliceToken}`, 'Content-Type': 'application/json' };
    const bootBody = await (await server.app.request('/api/bootstrap', { headers: aliceHeaders })).json();
    const aliceId: string = bootBody.principal.id;
    const wsId: string = bootBody.principal.workspaceId;

    const createBobRes = await server.app.request('/api/plugins/official.auth-org/actions/create_user', {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ username: 'bob', displayName: 'Bob Teammate', password: 'password123', roles: ['admin'] }),
    });
    expect(createBobRes.status).toBe(200);

    const bobLoginRes = await server.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'bob', password: 'password123' }),
    });
    expect(bobLoginRes.status).toBe(200);
    const bobLoginJson = await bobLoginRes.json();
    const bobToken: string = bobLoginJson.session?.token ?? bobLoginJson.token;
    const bobHeaders = { Authorization: `Bearer ${bobToken}`, 'Content-Type': 'application/json' };

    // --- Gate 7: Per-user causal 4-step loop ---
    const step0 = await (await server.app.request('/api/onboarding/first-value-loop', { headers: aliceHeaders })).json();
    expect(step0.enabled).toBe(true);
    expect(step0.scope).toBe('user');
    expect(step0.loop).toMatchObject({
      status: 'ok',
      completedSteps: 0,
      completed: false,
      nextStep: 'create_project',
      nextActionRoute: '/projects?create=1',
    });

    // Step 1: Alice creates a real project
    const pRes = await server.app.request('/api/projects', {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ name: 'Q3 Partner Delivery', description: 'Real onboarding project' }),
    });
    expect(pRes.status).toBe(201);
    const projectId: string = (await pRes.json()).project.id;

    const step1 = await (await server.app.request('/api/onboarding/first-value-loop', { headers: aliceHeaders })).json();
    expect(step1.loop).toMatchObject({
      projectCreated: true,
      aiProposalCreated: false,
      completedSteps: 1,
      targetProjectId: projectId,
      nextStep: 'generate_ai_proposal',
      nextActionRoute: `/projects?project=${encodeURIComponent(projectId)}&tab=ai`,
    });

    // Step 2: Alice generates an AI PM proposal on THAT project
    const propRes = await server.app.request(`/api/projects/${projectId}/ai-pm/propose`, {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ mode: 'extract_tasks', prompt: '完成接口联调清单与上线验收文档' }),
    });
    expect(propRes.status).toBe(201);
    const proposalId: string = (await propRes.json()).proposal.id;

    const step2 = await (await server.app.request('/api/onboarding/first-value-loop', { headers: aliceHeaders })).json();
    expect(step2.loop).toMatchObject({
      projectCreated: true,
      aiProposalCreated: true,
      aiProposalApproved: false,
      completedSteps: 2,
      nextStep: 'approve_proposal',
    });

    // Step 3 & 4: Alice approves proposal -> executes & independently verifies
    const approveRes = await server.app.request(`/api/projects/${projectId}/ai-pm/proposals/${proposalId}/approve`, {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ note: 'LGTM' }),
    });
    expect(approveRes.status).toBe(200);
    const approvedBody = await approveRes.json();
    expect(approvedBody.proposal.verificationStatus).toBe('verified');

    const step4 = await (await server.app.request('/api/onboarding/first-value-loop', { headers: aliceHeaders })).json();
    expect(step4.loop).toMatchObject({
      status: 'ok',
      projectCreated: true,
      aiProposalCreated: true,
      aiProposalApproved: true,
      aiExecutionVerified: true,
      completedSteps: 4,
      completed: true,
      withinTenMinutes: true,
      nextStep: 'completed',
    });
    expect(step4.loop.elapsedSeconds).toBeLessThanOrEqual(600);

    // CRITICAL ISOLATION: Bob in the SAME workspace has NOT done the loop -> MUST still see 0/4!
    const bobLoop = await (await server.app.request('/api/onboarding/first-value-loop', { headers: bobHeaders })).json();
    expect(bobLoop.loop).toMatchObject({
      status: 'ok',
      projectCreated: false,
      aiProposalCreated: false,
      aiProposalApproved: false,
      aiExecutionVerified: false,
      completedSteps: 0,
      completed: false,
      nextStep: 'create_project',
      nextActionRoute: '/projects?create=1',
    });

    // Analytics off toggle disables both /api/onboarding/first-value-loop and governance adoptionMetrics
    const toggleOff = await server.app.request('/api/enterprise/governance/policy', {
      method: 'PUT',
      headers: aliceHeaders,
      body: JSON.stringify({ localAnalyticsEnabled: false }),
    });
    expect(toggleOff.status).toBe(200);
    const loopWhenOff = await (await server.app.request('/api/onboarding/first-value-loop', { headers: aliceHeaders })).json();
    expect(loopWhenOff).toMatchObject({ ok: true, enabled: false, loop: null });
    const govWhenOff = await (await server.app.request('/api/enterprise/governance/overview', { headers: aliceHeaders })).json();
    expect(govWhenOff.adoptionMetrics.enabled).toBe(false);
    expect(govWhenOff.adoptionMetrics.crossOrgMetrics7d).toBeNull();

    // Re-enable analytics for Gate 8 verification
    await server.app.request('/api/enterprise/governance/policy', {
      method: 'PUT',
      headers: aliceHeaders,
      body: JSON.stringify({ localAnalyticsEnabled: true }),
    });

    // --- Gate 8: ALL 6 Fixed Cross-Org North-Star Samples ---
    const db = server.kernel.db.backend;
    const fetchCrossOrg = async (headers = aliceHeaders) => {
      const r = await server.app.request('/api/enterprise/governance/overview', { headers });
      expect(r.status).toBe(200);
      return (await r.json()).adoptionMetrics.crossOrgMetrics7d;
    };

    // Sample 1: Single-org internal project (Q3 Partner Delivery already has Alice + AI proposal) -> 0
    const s1 = await fetchCrossOrg();
    expect(s1.status).toBe('insufficient_data');
    expect(s1.workspaceCrossOrgActiveProjects7d).toBe(0);
    expect(s1.weeklyActiveCrossOrgTeams).toBe(0);

    // Sample 2: External federated member invited to project, but NEVER participated -> 0
    await db.coreQuery(
      `INSERT INTO core_project_members (project_id, user_id, role, member_kind, display_name, handle, home_server, status)
       VALUES ($1, 'usr_ext_idle', 'collaborator', 'external_federated', 'Idle Partner', '@idle:partner-a.example', 'partner-a.example', 'active')`,
      [projectId]
    );
    const s2 = await fetchCrossOrg();
    expect(s2.status).toBe('insufficient_data');
    expect(s2.workspaceCrossOrgActiveProjects7d).toBe(0);
    expect(s2.weeklyActiveCrossOrgTeams).toBe(0);

    // Sample 3: Bot/system/auto-sync events + [Demo] project with both sides active -> MUST NOT count (0)
    await db.coreQuery(
      `INSERT INTO core_projects (id, workspace_id, host_domain, name, status, invite_code, channel_id, created_by, updated_at)
       VALUES ('proj_demo_xorg', $1, 'host.example', '[Demo] Cross-Org Sandbox', 'active', 'inv_demo_xorg', 'ch_demo_xorg', $2, NOW())`,
      [wsId, aliceId]
    );
    await db.coreQuery(
      `INSERT INTO core_project_members (project_id, user_id, role, member_kind, display_name, home_server, status) VALUES
       ('proj_demo_xorg', $1, 'owner', 'local', 'Alice', 'host.example', 'active'),
       ('proj_demo_xorg', 'usr_ext_demo', 'collaborator', 'external_federated', 'Demo Partner', 'partner-demo.example', 'active'),
       ($2, 'bot_sync_agent', 'collaborator', 'external_federated', 'Sync Bot', 'partner-a.example', 'active')`,
      [aliceId, projectId]
    );
    await db.coreQuery(
      `INSERT INTO core_project_resources (id, project_id, resource_type, resource_id, title, linked_by, linked_at, revoked) VALUES
       ('pres_demo_1', 'proj_demo_xorg', 'doc', 'doc_d1', 'Demo Local', $1, NOW(), FALSE),
       ('pres_demo_2', 'proj_demo_xorg', 'doc', 'doc_d2', 'Demo Ext', 'usr_ext_demo', NOW(), FALSE),
       ('pres_bot_1', $2, 'doc', 'doc_b1', 'Bot Auto Sync', 'bot_sync_agent', NOW(), FALSE)`,
      [aliceId, projectId]
    );
    // Sample 3b (P2-01): External member with EMPTY home_server MUST NOT be counted as distinct cross-org team!
    await db.coreQuery(
      `INSERT INTO core_project_members (project_id, user_id, role, member_kind, display_name, home_server, status)
       VALUES ($1, 'usr_ext_empty_domain', 'collaborator', 'external_federated', 'Unknown Domain', '', 'active')`,
      [projectId]
    );
    await db.coreQuery(
      `INSERT INTO core_project_resources (id, project_id, resource_type, resource_id, title, linked_by, linked_at, revoked)
       VALUES ('pres_empty_dom', $1, 'doc', 'doc_empty_dom', 'No Domain Doc', 'usr_ext_empty_domain', NOW(), FALSE)`,
      [projectId]
    );
    const s3 = await fetchCrossOrg();
    expect(s3.status).toBe('insufficient_data');
    expect(s3.workspaceCrossOrgActiveProjects7d).toBe(0);
    expect(s3.weeklyActiveCrossOrgTeams).toBe(0);

    // Sample 4: Real local human + distinct-org external human exchange IM chat messages within 7d,
    // EVEN THOUGH core_projects.updated_at is 30 DAYS OLD (proves counter-example from P1-25!)
    await db.coreQuery(
      `INSERT INTO core_projects (id, workspace_id, host_domain, name, status, invite_code, channel_id, created_by, created_at, updated_at)
       VALUES ('proj_xorg_real_1', $1, 'host.example', 'Joint Supply Chain', 'active', 'inv_xorg_1', 'ch_xorg_1', $2, NOW() - INTERVAL '30 days', NOW() - INTERVAL '30 days')`,
      [wsId, aliceId]
    );
    await db.coreQuery(
      `INSERT INTO core_project_members (project_id, user_id, role, member_kind, display_name, home_server, status) VALUES
       ('proj_xorg_real_1', $1, 'owner', 'local', 'Alice', 'host.example', 'active'),
       ('proj_xorg_real_1', 'usr_ext_carol', 'collaborator', 'external_federated', 'Carol Partner', 'partner-b.example', 'active')`,
      [aliceId]
    );
    await db.coreQuery(
      `INSERT INTO plugin_official_im.channels (id, workspace_id, type, name, members_json, created_by)
       VALUES ('ch_xorg_1', $1, 'group', 'Joint Supply Chain', '[]', $2)`,
      [wsId, aliceId]
    );
    await db.coreQuery(
      `INSERT INTO plugin_official_im.messages (id, channel_id, sender_id, sender_name, msg_type, text_content, created_at) VALUES
       ('msg_xorg_1', 'ch_xorg_1', $1, 'Alice', 'text', 'Please confirm BOM revision', NOW() - INTERVAL '1 day'),
       ('msg_xorg_2', 'ch_xorg_1', 'usr_ext_carol', 'Carol Partner', 'text', 'Confirmed BOM v2', NOW() - INTERVAL '12 hours')`,
      [aliceId]
    );
    const s4 = await fetchCrossOrg();
    expect(s4.status).toBe('ok');
    expect(s4.workspaceCrossOrgActiveProjects7d).toBe(1);
    expect(s4.workspaceCrossOrgPartnerOrgs7d).toBe(1);
    expect(s4.workspaceIsCrossOrgActive7d).toBe(true);
    expect(s4.weeklyActiveCrossOrgTeams).toBe(1);

    // Sample 5: Same team (wsId) active across a 2nd cross-org project -> workspace projects=2, YET teams deduplicated to 1!
    await db.coreQuery(
      `INSERT INTO core_projects (id, workspace_id, host_domain, name, status, invite_code, channel_id, created_by)
       VALUES ('proj_xorg_real_2', $1, 'host.example', 'Joint QA Release', 'active', 'inv_xorg_2', 'ch_xorg_2', $2)`,
      [wsId, aliceId]
    );
    await db.coreQuery(
      `INSERT INTO core_project_members (project_id, user_id, role, member_kind, display_name, home_server, status) VALUES
       ('proj_xorg_real_2', $1, 'owner', 'local', 'Alice', 'host.example', 'active'),
       ('proj_xorg_real_2', 'usr_ext_dave', 'collaborator', 'external_federated', 'Dave Partner', 'partner-c.example', 'active')`,
      [aliceId]
    );
    await db.coreQuery(
      `INSERT INTO core_project_resources (id, project_id, resource_type, resource_id, title, linked_by, linked_at, revoked) VALUES
       ('pres_xorg_2a', 'proj_xorg_real_2', 'doc', 'doc_x2a', 'QA Plan', $1, NOW() - INTERVAL '2 days', FALSE),
       ('pres_xorg_2b', 'proj_xorg_real_2', 'task', 'task_x2b', 'Signoff Task', 'usr_ext_dave', NOW() - INTERVAL '1 day', FALSE)`,
      [aliceId]
    );
    const s5 = await fetchCrossOrg();
    expect(s5.status).toBe('ok');
    expect(s5.workspaceCrossOrgActiveProjects7d).toBe(2);
    expect(s5.workspaceCrossOrgPartnerOrgs7d).toBe(2);
    expect(s5.weeklyActiveCrossOrgTeams).toBe(1);

    // Tenant isolation: Workspace-only admin (Bob, NOT server admin) sees workspace metric (2), NOT global instance metric (null)!
    const bobCrossOrg = await fetchCrossOrg(bobHeaders);
    expect(bobCrossOrg.status).toBe('ok');
    expect(bobCrossOrg.workspaceCrossOrgActiveProjects7d).toBe(2);
    expect(bobCrossOrg.weeklyActiveCrossOrgTeams).toBeNull();

    // Sample 6: Activity older than 7-day window (10 days ago) -> drops cleanly back to 0 (insufficient_data)!
    await db.coreQuery(
      `UPDATE plugin_official_im.messages SET created_at = NOW() - INTERVAL '10 days' WHERE channel_id = 'ch_xorg_1'`
    );
    await db.coreQuery(
      `UPDATE core_project_resources SET linked_at = NOW() - INTERVAL '10 days' WHERE project_id = 'proj_xorg_real_2'`
    );
    const s6 = await fetchCrossOrg();
    expect(s6.status).toBe('insufficient_data');
    expect(s6.workspaceCrossOrgActiveProjects7d).toBe(0);
    expect(s6.weeklyActiveCrossOrgTeams).toBe(0);
  }, 45_000);
});
