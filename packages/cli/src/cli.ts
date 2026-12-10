#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { initPluginProject, publishPluginFile, validatePluginFile } from './index.js';

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      id: { type: 'string' },
      name: { type: 'string' },
      commercial: { type: 'boolean', default: false },
      hub: { type: 'string', default: 'http://127.0.0.1:3200' },
      token: { type: 'string' },
      visibility: { type: 'string', default: 'public-free' },
      price: { type: 'string' },
      org: { type: 'string' },
      notes: { type: 'string' },
    },
  });

  const [group, cmd, target] = positionals;

  if (group !== 'plugin' || !cmd) {
    console.log(`NebulaLoom Developer CLI
Usage:
  nebulaloom-cli plugin init <dir> --id <plugin-id> --name <display-name> [--commercial]
  nebulaloom-cli plugin validate <plugin.js>
  nebulaloom-cli plugin publish <plugin.js> --hub <url> --token <dev-token> [--visibility public-free|commercial|private] [--price <cents>] [--org <orgId>]
`);
    process.exit(0);
  }

  if (cmd === 'init') {
    if (!target || !values.id || !values.name) {
      throw new Error('Usage: nebulaloom-cli plugin init <dir> --id <id> --name <name>');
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
    if (!target) throw new Error('Usage: nebulaloom-cli plugin validate <plugin.js>');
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
      throw new Error('Usage: nebulaloom-cli plugin publish <plugin.js> --token <dev-token> [--hub <url>]');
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

  throw new Error(`Unknown command: plugin ${cmd}`);
}

main().catch((err) => {
  console.error('❌', err instanceof Error ? err.message : err);
  process.exit(1);
});
