#!/usr/bin/env node
import { parseArgs } from 'node:util';
import {
  exportServerLockfile,
  initPluginProject,
  installPluginOnServer,
  publishPluginFile,
  pullPluginFromHub,
  searchHubPlugins,
  syncServerLockfile,
  validatePluginFile,
} from './index.js';

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      id: { type: 'string' },
      name: { type: 'string' },
      commercial: { type: 'boolean', default: false },
      hub: { type: 'string', default: 'https://hub.nebulaloom.com' },
      server: { type: 'string' },
      token: { type: 'string' },
      'org-token': { type: 'string' },
      registry: { type: 'string' },
      out: { type: 'string' },
      lock: { type: 'string' },
      'approve-diff': { type: 'boolean', default: false },
      visibility: { type: 'string', default: 'public-free' },
      price: { type: 'string' },
      org: { type: 'string' },
      notes: { type: 'string' },
    },
  });

  const [group, cmd, target] = positionals;

  if (group !== 'plugin' || !cmd) {
    console.log(`NebulaLoom Developer CLI (RFC-005)
Usage:
  nebulaloom plugin init <dir> --id <namespace.slug> --name <display-name> [--commercial]
  nebulaloom plugin validate <plugin.js>
  nebulaloom plugin publish <plugin.js> --hub <url> --token <dev-token> [--visibility public-free|commercial|private] [--price <cents>] [--org <orgId>] [--notes <text>]
  nebulaloom plugin search [query] [--hub <url>] [--token <dev-token>] [--org-token <org-token>]
  nebulaloom plugin pull <id[@version]> [--hub <url>] [--out <dir>] [--token <dev-token>] [--org-token <org-token>]
  nebulaloom plugin install <id[@version]> --server <url> --token <admin-token> [--registry <id>] [--approve-diff]
  nebulaloom plugin export-lock --server <url> --token <admin-token> [--out nebulaloom-plugins.lock.json]
  nebulaloom plugin sync --lock <file> --server <url> --token <admin-token> [--approve-diff]
`);
    process.exit(0);
  }

  if (cmd === 'init') {
    if (!target || !values.id || !values.name) {
      throw new Error('Usage: nebulaloom plugin init <dir> --id <namespace.slug> --name <name>');
    }
    const created = initPluginProject({
      dir: target,
      pluginId: values.id,
      name: values.name,
      commercial: values.commercial,
    });
    console.log(`✅ Scaffolded NebulaLoom plugin at ${created.entryFile}`);
    return;
  }

  if (cmd === 'validate') {
    if (!target) throw new Error('Usage: nebulaloom plugin validate <plugin.js>');
    const res = validatePluginFile(target);
    if (!res.ok) {
      console.error(`❌ Validation failed: ${res.error ?? 'critical findings'}`);
      if (res.scanReport) console.error(JSON.stringify(res.scanReport.findings, null, 2));
      process.exit(1);
    }
    console.log(
      `✅ Plugin "${res.manifest!.id}" v${res.manifest!.version} passed sandbox + security scan (${res.scanReport!.score}/100). SHA-256: ${res.bundleSha256}`
    );
    return;
  }

  if (cmd === 'publish') {
    if (!target || !values.token) {
      throw new Error('Usage: nebulaloom plugin publish <plugin.js> --token <dev-token> [--hub <url>]');
    }
    const vis =
      values.visibility === 'commercial' || values.visibility === 'private'
        ? values.visibility
        : 'public-free';
    const out = await publishPluginFile({
      filePath: target,
      hubUrl: values.hub!,
      token: values.token,
      visibility: vis,
      priceCents: values.price ? Number(values.price) : undefined,
      orgId: values.org,
      releaseNotes: values.notes,
    });
    console.log('✅ Published & Ed25519-signed on Hub:', JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'search') {
    const out = await searchHubPlugins({
      query: target,
      hubUrl: values.hub!,
      token: values.token,
      orgToken: values['org-token'],
    });
    console.log(`Hub: ${out.hubId} (${out.plugins.length} plugin(s))`);
    for (const p of out.plugins) {
      console.log(
        `  - ${p.id}@${p.latestVersion} [${p.visibility}] (${p.minCoreVersion ?? '>=0.1.0'}) — ${p.name}: ${p.description}`
      );
    }
    return;
  }

  if (cmd === 'pull') {
    if (!target) {
      throw new Error('Usage: nebulaloom plugin pull <id[@version]> [--hub <url>] [--out <dir>]');
    }
    const pulled = await pullPluginFromHub({
      spec: target,
      hubUrl: values.hub!,
      outDir: values.out ?? './plugins-local',
      token: values.token,
      orgToken: values['org-token'],
    });
    console.log(
      `✅ Pulled & verified (Ed25519 + SHA-256) ${pulled.pluginId}@${pulled.version}\n   Bundle: ${pulled.filePath}\n   SHA-256: ${pulled.sha256}`
    );
    return;
  }

  if (cmd === 'install') {
    if (!target || !values.server || !values.token) {
      throw new Error(
        'Usage: nebulaloom plugin install <id[@version]> --server <url> --token <admin-token> [--approve-diff]'
      );
    }
    const res = await installPluginOnServer({
      spec: target,
      serverUrl: values.server,
      token: values.token,
      registryId: values.registry,
      approvePermissionDiff: values['approve-diff'],
    });
    console.log('✅ Server install/upgrade result:', JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'export-lock') {
    if (!values.server || !values.token) {
      throw new Error(
        'Usage: nebulaloom plugin export-lock --server <url> --token <admin-token> [--out nebulaloom-plugins.lock.json]'
      );
    }
    const outFile = values.out ?? 'nebulaloom-plugins.lock.json';
    const res = await exportServerLockfile({
      serverUrl: values.server,
      token: values.token,
      outFile,
    });
    console.log(`✅ Exported lockfile (${res.lockfile.plugins.length} plugins) -> ${res.outFile}`);
    return;
  }

  if (cmd === 'sync') {
    const lockPath = values.lock ?? target;
    if (!lockPath || !values.server || !values.token) {
      throw new Error(
        'Usage: nebulaloom plugin sync --lock <file> --server <url> --token <admin-token> [--approve-diff]'
      );
    }
    const res = await syncServerLockfile({
      lockFilePath: lockPath,
      serverUrl: values.server,
      token: values.token,
      approvePermissionDiff: values['approve-diff'],
    });
    console.log('✅ Lockfile sync complete:', JSON.stringify(res, null, 2));
    if (res.errors.length > 0) process.exit(1);
    return;
  }

  throw new Error(`Unknown command: plugin ${cmd}`);
}

main().catch((err) => {
  console.error('❌', err instanceof Error ? err.message : err);
  process.exit(1);
});
