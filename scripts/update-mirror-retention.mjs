import { existsSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ASSET_VERSION_RE =
  /^(?:NebulaLoom-v(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc|pre|canary)[A-Za-z0-9.]*)?)-|SHA256SUMS-v(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc|pre|canary)[A-Za-z0-9.]*)?)\.txt$)/i;
const RETENTION_STATE_FILE = 'retention-state.json';

export function extractVersionFromAssetName(fileName) {
  const m = ASSET_VERSION_RE.exec(String(fileName || '').trim());
  return m?.[1] || m?.[2] || null;
}

export function compareSemverDesc(a, b) {
  const parse = (v) => {
    const clean = String(v || '').trim().replace(/^v/i, '');
    const [core = '0.0.0', pre = ''] = clean.split('-');
    const nums = core.split('.').map((n) => Number.parseInt(n, 10) || 0);
    return { nums, pre };
  };
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < Math.max(pa.nums.length, pb.nums.length, 3); i++) {
    const diff = (pb.nums[i] ?? 0) - (pa.nums[i] ?? 0);
    if (diff !== 0) return diff;
  }
  // Stable releases sort ahead of prereleases of the same core version
  if (!pa.pre && pb.pre) return -1;
  if (pa.pre && !pb.pre) return 1;
  return pb.pre.localeCompare(pa.pre);
}

function readLatestManifestVersion(mirrorDir) {
  for (const name of ['mobile-latest.json', 'latest.json']) {
    const p = join(mirrorDir, name);
    if (!existsSync(p)) continue;
    try {
      const parsed = JSON.parse(readFileSync(p, 'utf8'));
      const raw = String(parsed?.version || parsed?.tag || '').trim().replace(/^v/i, '');
      if (raw) return raw;
    } catch {
      // ignore malformed manifest
    }
  }
  return null;
}

function loadRetentionState(statePath) {
  if (!existsSync(statePath)) return { supersededAt: {} };
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.supersededAt && typeof parsed.supersededAt === 'object') {
      return { supersededAt: { ...parsed.supersededAt } };
    }
  } catch {
    // ignore corrupt state file
  }
  return { supersededAt: {} };
}

/**
 * Enforces mirror version retention policy:
 * - Always keeps the latest `keepVersions` (default N=2: current + previous)
 * - Always protects the active version referenced by `latest.json` / `mobile-latest.json`
 * - Deletes older versions immediately when `graceDays <= 0`, or after `graceDays` (e.g. 30d)
 *   tracked in `retention-state.json`
 */
export function pruneUpdateMirrorDir(options) {
  const mirrorDir = resolve(options.dir);
  const keepVersions = Math.max(1, Math.floor(Number(options.keepVersions ?? 2) || 2));
  const graceDays = Math.max(0, Number(options.graceDays ?? 0) || 0);
  const dryRun = Boolean(options.dryRun);
  const nowMs = Number.isFinite(options.nowMs) ? Number(options.nowMs) : Date.now();
  const explicitLatest = options.latestVersion
    ? String(options.latestVersion).trim().replace(/^v/i, '')
    : null;
  const manifestLatestVersion = explicitLatest || readLatestManifestVersion(mirrorDir);

  if (!existsSync(mirrorDir)) {
    return {
      dir: mirrorDir,
      keepVersions,
      graceDays,
      dryRun,
      latestVersion: manifestLatestVersion,
      keptVersions: [],
      deletedVersions: [],
      deletedFiles: [],
      freedBytes: 0,
      gracePending: [],
    };
  }

  /** @type {Map<string, Array<{ name: string; fullPath: string; size: number; mtimeMs: number }>>} */
  const byVersion = new Map();
  for (const name of readdirSync(mirrorDir)) {
    const version = extractVersionFromAssetName(name);
    if (!version) continue;
    const fullPath = join(mirrorDir, name);
    let st;
    try {
      st = statSync(fullPath);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    const list = byVersion.get(version) ?? [];
    list.push({ name, fullPath, size: st.size, mtimeMs: st.mtimeMs });
    byVersion.set(version, list);
  }

  const allVersions = Array.from(byVersion.keys()).sort((a, b) => {
    // Guarantee the active latest manifest version is always ranked #1
    if (manifestLatestVersion) {
      if (a === manifestLatestVersion && b !== manifestLatestVersion) return -1;
      if (b === manifestLatestVersion && a !== manifestLatestVersion) return 1;
    }
    return compareSemverDesc(a, b);
  });

  const keptVersions = allVersions.slice(0, keepVersions);
  const olderVersions = allVersions.slice(keepVersions);

  const statePath = join(mirrorDir, RETENTION_STATE_FILE);
  const stateExisted = existsSync(statePath);
  const state = loadRetentionState(statePath);

  for (const ver of keptVersions) {
    delete state.supersededAt[ver];
  }
  // Remove stale state entries for versions no longer on disk
  for (const ver of Object.keys(state.supersededAt)) {
    if (!byVersion.has(ver)) {
      delete state.supersededAt[ver];
    }
  }

  const deletedVersions = [];
  const deletedFiles = [];
  const gracePending = [];
  let freedBytes = 0;
  const graceMs = graceDays * 86_400_000;

  for (const ver of olderVersions) {
    const files = byVersion.get(ver) ?? [];
    if (graceDays <= 0) {
      deletedVersions.push(ver);
      for (const f of files) {
        if (!dryRun) {
          unlinkSync(f.fullPath);
        }
        deletedFiles.push(f.name);
        freedBytes += f.size;
      }
      delete state.supersededAt[ver];
      continue;
    }

    let supersededIso = state.supersededAt[ver];
    if (!supersededIso || Number.isNaN(Date.parse(supersededIso))) {
      supersededIso = new Date(nowMs).toISOString();
      state.supersededAt[ver] = supersededIso;
    }
    const supersededMs = Date.parse(supersededIso);
    if (nowMs - supersededMs >= graceMs) {
      deletedVersions.push(ver);
      for (const f of files) {
        if (!dryRun) {
          unlinkSync(f.fullPath);
        }
        deletedFiles.push(f.name);
        freedBytes += f.size;
      }
      delete state.supersededAt[ver];
    } else {
      gracePending.push({
        version: ver,
        files: files.map((f) => f.name),
        supersededAt: supersededIso,
        deleteAfter: new Date(supersededMs + graceMs).toISOString(),
      });
    }
  }

  if (!dryRun && (graceDays > 0 || stateExisted || Object.keys(state.supersededAt).length > 0)) {
    writeFileSync(
      statePath,
      `${JSON.stringify({ updatedAt: new Date(nowMs).toISOString(), supersededAt: state.supersededAt }, null, 2)}\n`,
      'utf8'
    );
  }

  return {
    dir: mirrorDir,
    keepVersions,
    graceDays,
    dryRun,
    latestVersion: manifestLatestVersion,
    keptVersions,
    deletedVersions,
    deletedFiles,
    freedBytes,
    gracePending,
  };
}
