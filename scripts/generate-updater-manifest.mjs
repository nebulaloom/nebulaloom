#!/usr/bin/env node
/**
 * Generates Tauri v2 static updater manifest (`latest.json`), Android in-app
 * updater manifest (`mobile-latest.json`), and a Markdown release summary snippet
 * from signed desktop/mobile artifacts inside a release directory.
 *
 * Release notes priority:
 *   1. `NEBULALOOM_UPDATER_NOTES` environment variable (explicit override)
 *   2. Matching `## [vX.Y.Z]` / `## vX.Y.Z` section from `CHANGELOG.md`
 *   3. Automatic `git log <prevTag>..HEAD` commit summary fallback
 *
 * Usage:
 *   node scripts/generate-updater-manifest.mjs <releaseTag> [distDir] [repoSlug] [summaryOutPath]
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { directVersionCode } from './android-version-code.mjs';

/**
 * Extracts the release highlights section for `tag` (e.g. `v0.1.11` or `0.1.11`)
 * from a CHANGELOG.md document.
 */
export function extractChangelogSection(changelogText, tag) {
  if (!changelogText || !tag) return '';
  const cleanVer = String(tag).trim().replace(/^v/i, '');
  const escaped = cleanVer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headerRe = new RegExp(`^##\\s+\\[?v?${escaped}\\]?(?:\\s|$|\\s*-)`, 'im');
  const lines = changelogText.replace(/\r\n/g, '\n').split('\n');

  let startIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (headerRe.test(lines[i])) {
      startIdx = i + 1;
      break;
    }
  }
  if (startIdx === -1) return '';

  const body = [];
  for (let i = startIdx; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i])) break;
    body.push(lines[i]);
  }
  return body.join('\n').trim();
}

/**
 * Builds a concise user-facing bullet list from git commits since the previous tag
 * when no matching CHANGELOG.md entry exists.
 */
export function buildGitFallbackNotes(tag, cwd = process.cwd()) {
  try {
    const cleanTag = String(tag).trim();
    const rawTags = execFileSync(
      'git',
      ['tag', '--sort=-v:refname'],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    )
      .split('\n')
      .map((t) => t.trim())
      .filter(Boolean);

    const prevTag = rawTags.find((t) => t !== cleanTag);
    const range = prevTag ? `${prevTag}..HEAD` : 'HEAD~10..HEAD';
    const rawLog = execFileSync(
      'git',
      ['log', range, '--no-merges', '--pretty=format:%s'],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    )
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => s && !/^chore\(release\):/i.test(s) && !/^merge /i.test(s))
      .slice(0, 10);

    if (rawLog.length === 0) return '';
    return rawLog
      .map((subject) => {
        const cleaned = subject.replace(/^[a-z]+(?:\([^)]+\))?!?:\s*/i, '').trim();
        return `- ${cleaned || subject}`;
      })
      .join('\n');
  } catch {
    return '';
  }
}

export function resolveReleaseNotes(tag, opts = {}) {
  const cwd = opts.cwd || process.cwd();
  const envNotes = (opts.envNotes ?? process.env.NEBULALOOM_UPDATER_NOTES ?? '').trim();
  if (envNotes) return envNotes;

  const changelogPath = opts.changelogPath || join(cwd, 'CHANGELOG.md');
  if (existsSync(changelogPath)) {
    try {
      const content = readFileSync(changelogPath, 'utf8');
      const section = extractChangelogSection(content, tag);
      if (section) return section;
    } catch {
      // fall through to git log fallback
    }
  }

  const gitSummary = buildGitFallbackNotes(tag, cwd);
  if (gitSummary) return gitSummary;

  const cleanTag = tag.startsWith('v') ? tag : `v${tag}`;
  return `- NebulaLoom ${cleanTag} 体验优化与稳定性修复`;
}

export function generateUpdaterManifests({
  rawTag,
  distDir,
  repo = 'nebulaloom/nebulaloom',
  summaryOutPath,
  cwd = process.cwd(),
  changelogPath,
  envNotes,
  strict = false,
}) {
  const tag = rawTag.startsWith('v') ? rawTag : `v${rawTag}`;
  const version = tag.replace(/^v/i, '');
  const resolvedDistDir = resolve(cwd, distDir || 'release-dist');
  const baseUrl = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}`;

  const specs = [
    {
      platform: 'darwin-aarch64',
      asset: `NebulaLoom-${tag}-macos-arm64.app.tar.gz`,
      sig: `NebulaLoom-${tag}-macos-arm64.app.tar.gz.sig`,
    },
    {
      platform: 'darwin-x86_64',
      asset: `NebulaLoom-${tag}-macos-x64.app.tar.gz`,
      sig: `NebulaLoom-${tag}-macos-x64.app.tar.gz.sig`,
    },
    {
      platform: 'windows-x86_64',
      asset: `NebulaLoom-${tag}-windows-x64-setup.exe`,
      sig: `NebulaLoom-${tag}-windows-x64-setup.exe.sig`,
    },
    {
      platform: 'linux-x86_64',
      asset: `NebulaLoom-${tag}-linux-x64.AppImage`,
      sig: `NebulaLoom-${tag}-linux-x64.AppImage.sig`,
    },
  ];

  const platforms = {};
  const missing = [];

  for (const spec of specs) {
    const assetPath = join(resolvedDistDir, spec.asset);
    const sigPath = join(resolvedDistDir, spec.sig);
    if (existsSync(assetPath) && existsSync(sigPath)) {
      const signature = readFileSync(sigPath, 'utf8').trim();
      if (!signature) {
        missing.push(`${spec.platform} (empty signature file ${spec.sig})`);
        continue;
      }
      platforms[spec.platform] = {
        signature,
        url: `${baseUrl}/${encodeURIComponent(spec.asset)}`,
      };
      console.log(`[updater-manifest] + ${spec.platform} -> ${spec.asset}`);
    } else {
      missing.push(
        `${spec.platform} (asset:${existsSync(assetPath)} sig:${existsSync(sigPath)})`
      );
    }
  }

  const platformCount = Object.keys(platforms).length;
  if (platformCount === 0) {
    throw new Error(
      `[updater-manifest] No signed desktop updater artifacts found in ${resolvedDistDir}. Missing: ${missing.join(', ')}`
    );
  }

  if (missing.length > 0) {
    if (strict) throw new Error(`Missing signed updater artifacts: ${missing.join(', ')}`);
    console.warn(`[updater-manifest] Some desktop platforms missing updater sigs: ${missing.join(', ')}`);
  }

  const notes = resolveReleaseNotes(tag, { cwd, changelogPath, envNotes });
  const pubDate = new Date().toISOString();

  const manifest = {
    version,
    notes,
    pub_date: pubDate,
    platforms,
  };

  const outPath = join(resolvedDistDir, 'latest.json');
  writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(`[updater-manifest] Wrote ${outPath} with ${platformCount} platform(s) for v${version}`);

  if (summaryOutPath) {
    const resolvedSummary = resolve(cwd, summaryOutPath);
    writeFileSync(resolvedSummary, `${notes.trim()}\n`, 'utf8');
    console.log(`[updater-manifest] Wrote release summary to ${resolvedSummary}`);
  }

  // Also generate sibling `mobile-latest.json` for native Android in-app APK updater
  let mobileManifest = null;
  const androidAssetName = `NebulaLoom-${tag}-android.apk`;
  const androidAssetPath = join(resolvedDistDir, androidAssetName);
  if (existsSync(androidAssetPath)) {
    const apkBytes = readFileSync(androidAssetPath);
    const sha256 = createHash('sha256').update(apkBytes).digest('hex');
    const size = statSync(androidAssetPath).size;
    mobileManifest = {
      version,
      tag,
      notes,
      pub_date: pubDate,
      android: {
        channel: 'direct',
        versionCode: directVersionCode(version),
        fileName: androidAssetName,
        url: `${baseUrl}/${encodeURIComponent(androidAssetName)}`,
        size,
        sha256,
      },
    };
    const mobileOutPath = join(resolvedDistDir, 'mobile-latest.json');
    writeFileSync(mobileOutPath, `${JSON.stringify(mobileManifest, null, 2)}\n`, 'utf8');
    console.log(
      `[updater-manifest] Wrote ${mobileOutPath} -> ${androidAssetName} (${size} bytes, sha256=${sha256.slice(0, 12)}...)`
    );
  } else {
    if (strict) throw new Error(`Missing signed APK: ${androidAssetName}`);
    console.warn(`[updater-manifest] Android APK ${androidAssetName} not found in ${resolvedDistDir}; skipping mobile-latest.json`);
  }

  return { manifest, mobileManifest, notes };
}

const isDirectRun =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const rawTag = (process.argv[2] || process.env.RELEASE_TAG || '').trim();
  if (!rawTag) {
    console.error(
      'Usage: node scripts/generate-updater-manifest.mjs <releaseTag> [distDir] [repoSlug] [summaryOutPath]'
    );
    process.exit(1);
  }
  try {
    generateUpdaterManifests({
      rawTag,
      strict: true,
      distDir: process.argv[3] || 'release-dist',
      repo: (process.argv[4] || process.env.GITHUB_REPOSITORY || 'nebulaloom/nebulaloom').trim(),
      summaryOutPath: process.argv[5] || undefined,
    });
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
