#!/usr/bin/env node
/**
 * Syncs a semantic release version (e.g. "0.1.6" or "v0.1.6") across:
 *   - root package.json
 *   - apps/web/package.json
 *   - apps/desktop/package.json
 *   - apps/desktop/src-tauri/tauri.conf.json (macOS About/Info.plist, Windows/Linux bundles)
 *   - apps/mobile/package.json
 *   - apps/mobile/ios/App/App.xcodeproj/project.pbxproj (MARKETING_VERSION)
 *
 * Also prints the computed Android numeric VERSION_CODE (major*10000 + minor*100 + patch).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const rawArg = (process.argv[2] || process.env.NEBULALOOM_RELEASE_VERSION || '').trim();
const version = rawArg.replace(/^v/i, '');
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`Usage: node scripts/sync-client-version.mjs <semver>  (got "${rawArg}")`);
  process.exit(1);
}

const rootDir = resolve(process.cwd());
const jsonFiles = [
  'package.json',
  'apps/web/package.json',
  'apps/desktop/package.json',
  'apps/desktop/src-tauri/tauri.conf.json',
  'apps/mobile/package.json',
];

for (const rel of jsonFiles) {
  const abs = resolve(rootDir, rel);
  if (!existsSync(abs)) continue;
  const data = JSON.parse(readFileSync(abs, 'utf8'));
  data.version = version;
  writeFileSync(abs, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  console.log(`Synced ${rel} -> ${version}`);
}

const pbxprojPath = resolve(rootDir, 'apps/mobile/ios/App/App.xcodeproj/project.pbxproj');
if (existsSync(pbxprojPath)) {
  const prev = readFileSync(pbxprojPath, 'utf8');
  const next = prev.replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${version};`);
  if (next !== prev) {
    writeFileSync(pbxprojPath, next, 'utf8');
    console.log(`Synced apps/mobile/ios/App/App.xcodeproj/project.pbxproj -> ${version}`);
  }
}

const [maj = 0, min = 0, pat = 0] = version.split('-')[0].split('.').map((n) => Number(n) || 0);
const versionCode = Math.max(1, maj * 10000 + min * 100 + pat);
console.log(`VERSION=${version}`);
console.log(`VERSION_CODE=${versionCode}`);
