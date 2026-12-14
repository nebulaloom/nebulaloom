#!/usr/bin/env node
/**
 * Syncs a semantic release version (e.g. "2.9.1" or "v2.9.1") across:
 *   - root package.json & client packages (web / desktop / mobile / tauri / iOS pbxproj)
 *   - Lite self-host Compose, install-selfhost.sh, install.sh -> mirrored byte-identically to portal/install.sh
 *   - Portal homepage, i18n-packs.js, self-host guide & docs/SELF_HOSTING.md (preserving future-version upgrade examples!)
 *
 * Also prints the computed Android numeric VERSION_CODE (major*10000 + minor*100 + patch).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const rawArg = (process.argv[2] || process.env.NEBULALOOM_RELEASE_VERSION || '').trim();
const version = rawArg.replace(/^v/i, '');
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/.test(version)) {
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

// Strict bounded semver helpers — NEVER consume .tar.gz or -linux-amd64 / -linux-arm64 suffixes!
const tag = `v${version}`;
const VER_CORE = String.raw`\d+\.\d+\.\d+(?:-(?!linux-(?:amd64|arm64)\b)[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?`;
const TAG_RE = `v${VER_CORE}`;

const replaceRules = [
  {
    rel: 'deploy/lite/docker-compose.yml',
    rules: [
      [new RegExp(`(ghcr\\.io/nebulaloom/nebulaloom:)${TAG_RE}`, 'g'), `$1${tag}`],
    ],
  },
  {
    rel: 'scripts/install-selfhost.sh',
    rules: [
      [new RegExp(`(ghcr\\.io/nebulaloom/nebulaloom:)${TAG_RE}`, 'g'), `$1${tag}`],
    ],
  },
  {
    rel: 'scripts/install.sh',
    rules: [
      [new RegExp(`(VERSION_TAG="\\$\\{NEBULALOOM_RELEASE_TAG:-)${TAG_RE}(\\}")`, 'g'), `$1${tag}$2`],
      [new RegExp(`(\\(default: )${TAG_RE}(\\))`, 'g'), `$1${tag}$2`],
      [new RegExp(`(--version )${TAG_RE}(?=[\\s"']|$)`, 'g'), `$1${tag}`],
      [new RegExp(`(tag like )${TAG_RE}(?=\\))`, 'g'), `$1${tag}`],
    ],
  },
  {
    rel: 'portal/i18n-packs.js',
    rules: [
      // Exactly 2 capture groups ($1 and $2) — preserves closing quote cleanly!
      [new RegExp(`(const v = tag \\|\\| ')${TAG_RE}(')`, 'g'), `$1${tag}$2`],
    ],
  },
  {
    rel: 'portal/index.html',
    rules: [
      [new RegExp(`(i18n-packs\\.js\\?v=)${VER_CORE}`, 'g'), `$1${version}`],
      [new RegExp(`(const MEDIA_VER = ')${VER_CORE}(')`, 'g'), `$1${version}$2`],
      [new RegExp(`(/(?:videos|screens)/[^"'?\\s]+\\?v=)${VER_CORE}`, 'g'), `$1${version}`],
      [new RegExp(`(let latestTag = ')${TAG_RE}(')`, 'g'), `$1${tag}$2`],
      [new RegExp(`(<span id="releaseBadge">NebulaLoom )${TAG_RE}`, 'g'), `$1${tag}`],
      [new RegExp(`(install-nebulaloom\\.sh --version )${TAG_RE}(?=[\\s<]|$)`, 'g'), `$1${tag}`],
    ],
  },
  {
    rel: 'portal/self-host/index.html',
    rules: [
      [new RegExp(`(const DEFAULT_TAG = ')${TAG_RE}(')`, 'g'), `$1${tag}$2`],
      [new RegExp(`(<span id="versionPill">Self-Host Lite · )${TAG_RE}`, 'g'), `$1${tag}`],
      [new RegExp(`(<span class="v-tag">)${TAG_RE}(</span>)`, 'g'), `$1${tag}$2`],
      [new RegExp(`(releases/download/)${TAG_RE}(/)`, 'g'), `$1${tag}$2`],
      [new RegExp(`(nebulaloom-lite-)${TAG_RE}(?=\\.tar\\.gz)`, 'g'), `$1${tag}`],
      [new RegExp(`(nebulaloom-offline-)${TAG_RE}(?=-linux-(?:amd64|arm64)\\.tar\\.gz)`, 'g'), `$1${tag}`],
      [new RegExp(`(--offline-tar \\./nebulaloom-image-)${TAG_RE}(?=-linux-(?:amd64|arm64)\\.tar)`, 'g'), `$1${tag}`],
      [new RegExp(`(--image ghcr\\.io/nebulaloom/nebulaloom:)${TAG_RE}(?=[\\s\\\\]|$)`, 'g'), `$1${tag}`],
      [new RegExp(`(--version )${TAG_RE}(?=[\\s\\\\]|$)`, 'g'), `$1${tag}`],
      [new RegExp(`(--expected-version )${VER_CORE}(?=[\\s\\\\]|$)`, 'g'), `$1${version}`],
    ],
  },
  {
    rel: 'docs/SELF_HOSTING.md',
    rules: [
      [new RegExp(`(releases/tag/)${TAG_RE}(?=\\))`, 'g'), `$1${tag}`],
      [new RegExp(`(nebulaloom-lite-)${TAG_RE}(?=\\.tar\\.gz)`, 'g'), `$1${tag}`],
      [new RegExp(`(nebulaloom-offline-)${TAG_RE}(?=-linux-(?:amd64|arm64)\\.tar\\.gz)`, 'g'), `$1${tag}`],
      [new RegExp(`(--offline-tar \\./nebulaloom-image-)${TAG_RE}(?=-linux-(?:amd64|arm64)\\.tar)`, 'g'), `$1${tag}`],
      [new RegExp(`(--image ghcr\\.io/nebulaloom/nebulaloom:)${TAG_RE}(?=[\\s\\\\\`]|$)`, 'g'), `$1${tag}`],
      [new RegExp(`(公开多架构镜像 \`ghcr\\.io/nebulaloom/nebulaloom:)${TAG_RE}(\`)`, 'g'), `$1${tag}$2`],
      [new RegExp(`(拉取固定多架构镜像 \`ghcr\\.io/nebulaloom/nebulaloom:)${TAG_RE}(\`)`, 'g'), `$1${tag}$2`],
      [new RegExp(`(版本号与 \`)${VER_CORE}(\` 精确一致)`, 'g'), `$1${version}$2`],
      [new RegExp(`(--version )${TAG_RE}(?=[\\s\\\\\`]|$)`, 'g'), `$1${tag}`],
      [new RegExp(`(--expected-version )${VER_CORE}(?=[\\s\\\\\`]|$)`, 'g'), `$1${version}`],
      [new RegExp(`(/nebulaloom/)${TAG_RE}(?=[\\s\\\\\`]|$)`, 'g'), `$1${tag}`],
    ],
  },
];

for (const entry of replaceRules) {
  const abs = resolve(rootDir, entry.rel);
  if (!existsSync(abs)) continue;
  const prev = readFileSync(abs, 'utf8');
  let next = prev;
  for (const [re, rep] of entry.rules) {
    next = next.replace(re, rep);
  }
  if (next !== prev) {
    writeFileSync(abs, next, 'utf8');
    console.log(`Synced ${entry.rel} -> ${tag}`);
  }
}

// Always mirror scripts/install.sh -> portal/install.sh byte-identically
const srcInstall = resolve(rootDir, 'scripts/install.sh');
const dstInstall = resolve(rootDir, 'portal/install.sh');
if (existsSync(srcInstall)) {
  const srcBytes = readFileSync(srcInstall);
  const dstBytes = existsSync(dstInstall) ? readFileSync(dstInstall) : null;
  if (!dstBytes || !srcBytes.equals(dstBytes)) {
    writeFileSync(dstInstall, srcBytes);
    console.log('Mirrored scripts/install.sh -> portal/install.sh');
  }
}

const [maj = 0, min = 0, pat = 0] = version.split('-')[0].split('.').map((n) => Number(n) || 0);
const versionCode = Math.max(1, maj * 10000 + min * 100 + pat);
console.log(`VERSION=${version}`);
console.log(`VERSION_CODE=${versionCode}`);
