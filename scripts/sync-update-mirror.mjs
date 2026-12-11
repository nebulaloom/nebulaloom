#!/usr/bin/env node
/**
 * Syncs a GitHub Release into a local/self-hosted NebulaLoom update mirror directory
 * and rewrites `latest.json` and `mobile-latest.json` asset URLs to point directly
 * to the mirror base URL (so clients in regions where github.com is blocked update
 * cleanly in <1s without ever touching GitHub).
 *
 * Usage:
 *   node scripts/sync-update-mirror.mjs --tag v0.1.11 --dir /opt/nebulaloom/updates --base-url https://openloom.tytalk.cn/updates
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

function parseArgs(argv) {
  const out = {
    repo: 'nebulaloom/nebulaloom',
    tag: '',
    dir: '',
    baseUrl: '',
    skipDownload: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--repo' && argv[i + 1]) out.repo = argv[++i];
    else if (a === '--tag' && argv[i + 1]) out.tag = argv[++i];
    else if (a === '--dir' && argv[i + 1]) out.dir = argv[++i];
    else if (a === '--base-url' && argv[i + 1]) out.baseUrl = argv[++i];
    else if (a === '--skip-download') out.skipDownload = true;
  }
  return out;
}

function rewriteManifestFile(filePath, mirrorDir, baseUrl) {
  if (!existsSync(filePath)) return false;
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  const data = JSON.parse(readFileSync(filePath, 'utf8'));

  const rewriteEntry = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    let fileName = typeof obj.fileName === 'string' ? obj.fileName.trim() : '';
    if (!fileName && typeof obj.url === 'string') {
      try {
        fileName = decodeURIComponent(new URL(obj.url).pathname.split('/').filter(Boolean).pop() || '');
      } catch {
        fileName = obj.url.split('/').filter(Boolean).pop() || '';
      }
    }
    if (fileName && existsSync(join(mirrorDir, fileName)) && statSync(join(mirrorDir, fileName)).isFile()) {
      obj.url = `${cleanBase}/${fileName}`;
    }
  };

  rewriteEntry(data.android);
  rewriteEntry(data.ios);
  if (data.platforms && typeof data.platforms === 'object') {
    for (const entry of Object.values(data.platforms)) {
      rewriteEntry(entry);
    }
  }
  data.releaseUrl = `${cleanBase}/`;

  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  return true;
}

const args = parseArgs(process.argv.slice(2));
if (!args.dir || !args.baseUrl) {
  console.error(
    'Usage: node scripts/sync-update-mirror.mjs --tag <vX.Y.Z> --dir <mirrorDir> --base-url <https://host/updates> [--repo owner/repo] [--skip-download]'
  );
  process.exit(1);
}

const mirrorDir = resolve(args.dir);
mkdirSync(mirrorDir, { recursive: true });

if (!args.skipDownload) {
  if (!args.tag) {
    console.error('Error: --tag is required unless --skip-download is passed');
    process.exit(1);
  }
  console.log(`Downloading release ${args.tag} from ${args.repo} into ${mirrorDir}...`);
  execFileSync(
    'gh',
    ['release', 'download', args.tag, '-R', args.repo, '-D', mirrorDir, '--clobber'],
    { stdio: 'inherit' }
  );
}

const rewroteLatest = rewriteManifestFile(join(mirrorDir, 'latest.json'), mirrorDir, args.baseUrl);
const rewroteMobile = rewriteManifestFile(join(mirrorDir, 'mobile-latest.json'), mirrorDir, args.baseUrl);

console.log(
  `Mirror sync complete: latest.json=${rewroteLatest ? 'rewritten' : 'missing'}, mobile-latest.json=${rewroteMobile ? 'rewritten' : 'missing'}`
);
