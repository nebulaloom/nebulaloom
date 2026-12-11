#!/usr/bin/env node
/**
 * Scheduled / on-demand retention pruner for NebulaLoom client update mirrors.
 * Keeps strictly the newest N versions (default N=2: current + previous) and removes
 * older packages immediately (default `--grace-days 0`) or after a configurable grace
 * window (e.g. `--grace-days 30`).
 *
 * Usage:
 *   node scripts/prune-update-mirror.mjs --dir /opt/nebulaloom/updates --keep 2 --grace-days 0
 *   node scripts/prune-update-mirror.mjs --dir /opt/nebulaloom/updates --keep 2 --grace-days 30 --dry-run
 */
import { pruneUpdateMirrorDir } from './update-mirror-retention.mjs';

function parseArgs(argv) {
  const out = {
    dir: process.env.NEBULALOOM_CLIENT_UPDATE_DIR || '/opt/nebulaloom/updates',
    keep: Number(process.env.NEBULALOOM_UPDATE_KEEP_VERSIONS ?? 2),
    graceDays: Number(process.env.NEBULALOOM_UPDATE_GRACE_DAYS ?? 0),
    dryRun: false,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir' && argv[i + 1]) out.dir = argv[++i];
    else if (a === '--keep' && argv[i + 1]) out.keep = Number(argv[++i]);
    else if (a === '--grace-days' && argv[i + 1]) out.graceDays = Number(argv[++i]);
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--json') out.json = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const report = pruneUpdateMirrorDir({
  dir: args.dir,
  keepVersions: args.keep,
  graceDays: args.graceDays,
  dryRun: args.dryRun,
});

if (args.json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const mode = report.dryRun ? '[DRY-RUN] ' : '';
  console.log(
    `${mode}NebulaLoom mirror prune (${report.dir}): keep=${report.keepVersions}, graceDays=${report.graceDays}, latest=${report.latestVersion || 'none'}`
  );
  console.log(`  kept versions   : ${report.keptVersions.join(', ') || '(none)'}`);
  console.log(
    `  deleted versions: ${report.deletedVersions.join(', ') || '(none)'} (${report.deletedFiles.length} files, ${(report.freedBytes / (1024 * 1024)).toFixed(2)} MB freed)`
  );
  if (report.gracePending.length > 0) {
    for (const p of report.gracePending) {
      console.log(
        `  grace pending   : v${p.version} (${p.files.length} files, scheduled delete after ${p.deleteAfter})`
      );
    }
  }
}
