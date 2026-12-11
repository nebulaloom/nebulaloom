#!/usr/bin/env node
/**
 * Syncs a GitHub Release into a local/self-hosted NebulaLoom update mirror directory,
 * rewrites `latest.json` and `mobile-latest.json` asset URLs to point to the active
 * CDN (`--cdn-base` / `NEBULALOOM_UPDATE_CDN_BASE`) or self-hosted mirror (`--base-url`),
 * and automatically enforces version retention (default keep N=2 latest versions).
 *
 * Usage:
 *   node scripts/sync-update-mirror.mjs \
 *     --tag v0.1.12 \
 *     --dir /opt/nebulaloom/updates \
 *     --base-url https://openloom.tytalk.cn/updates \
 *     [--cdn-base https://cdn.example.com/updates] \
 *     [--keep 2] [--grace-days 0]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pruneUpdateMirrorDir } from './update-mirror-retention.mjs';

function parseArgs(argv) {
  const out = {
    repo: 'nebulaloom/nebulaloom',
    tag: '',
    dir: '',
    baseUrl: '',
    cdnBase: process.env.NEBULALOOM_UPDATE_CDN_BASE || '',
    keep: Number(process.env.NEBULALOOM_UPDATE_KEEP_VERSIONS ?? 2),
    graceDays: Number(process.env.NEBULALOOM_UPDATE_GRACE_DAYS ?? 0),
    skipDownload: false,
    skipPrune: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--repo' && argv[i + 1]) out.repo = argv[++i];
    else if (a === '--tag' && argv[i + 1]) out.tag = argv[++i];
    else if (a === '--dir' && argv[i + 1]) out.dir = argv[++i];
    else if (a === '--base-url' && argv[i + 1]) out.baseUrl = argv[++i];
    else if (a === '--cdn-base' && argv[i + 1]) out.cdnBase = argv[++i];
    else if (a === '--keep' && argv[i + 1]) out.keep = Number(argv[++i]);
    else if (a === '--grace-days' && argv[i + 1]) out.graceDays = Number(argv[++i]);
    else if (a === '--skip-download') out.skipDownload = true;
    else if (a === '--skip-prune') out.skipPrune = true;
  }
  return out;
}

function rewriteManifestFile(filePath, mirrorDir, effectiveBaseUrl) {
  if (!existsSync(filePath)) return null;
  const cleanBase = effectiveBaseUrl.trim().replace(/\/+$/, '');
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
  return String(data.version || data.tag || '').trim().replace(/^v/i, '') || null;
}

const args = parseArgs(process.argv.slice(2));
const effectiveBaseUrl = (args.cdnBase || args.baseUrl || '').trim().replace(/\/+$/, '');
if (!args.dir || !effectiveBaseUrl) {
  console.error(
    'Usage: node scripts/sync-update-mirror.mjs --tag <vX.Y.Z> --dir <mirrorDir> --base-url <https://host/updates> [--cdn-base <https://cdn/updates>] [--keep 2] [--grace-days 0] [--skip-download]'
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

const latestDesktopVer = rewriteManifestFile(join(mirrorDir, 'latest.json'), mirrorDir, effectiveBaseUrl);
const latestMobileVer = rewriteManifestFile(join(mirrorDir, 'mobile-latest.json'), mirrorDir, effectiveBaseUrl);
const activeLatest =
  (args.tag ? args.tag.trim().replace(/^v/i, '') : null) || latestMobileVer || latestDesktopVer;

console.log(
  `Mirror sync complete (base=${effectiveBaseUrl}): latest.json=${latestDesktopVer || 'missing'}, mobile-latest.json=${latestMobileVer || 'missing'}`
);

if (!args.skipPrune) {
  const report = pruneUpdateMirrorDir({
    dir: mirrorDir,
    keepVersions: args.keep,
    graceDays: args.graceDays,
    latestVersion: activeLatest || undefined,
  });
  console.log(
    `Auto-prune complete (keep=${report.keepVersions}, graceDays=${report.graceDays}): kept=[${report.keptVersions.join(', ')}], deleted=[${report.deletedVersions.join(', ')}] (${report.deletedFiles.length} files, ${(report.freedBytes / (1024 * 1024)).toFixed(2)} MB freed)`
  );
  if (report.gracePending.length > 0) {
    console.log(`Grace pending: ${JSON.stringify(report.gracePending)}`);
  }
}
