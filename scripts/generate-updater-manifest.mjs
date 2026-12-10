#!/usr/bin/env node
/**
 * Generates Tauri v2 static updater manifest (`latest.json`) from signed desktop artifacts
 * inside a release directory (default: `release-dist`).
 *
 * Usage:
 *   node scripts/generate-updater-manifest.mjs <releaseTag> [distDir] [repoSlug]
 *
 * Example:
 *   node scripts/generate-updater-manifest.mjs v0.1.7 release-dist nebulaloom/nebulaloom
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const rawTag = (process.argv[2] || process.env.RELEASE_TAG || '').trim();
if (!rawTag) {
  console.error('Usage: node scripts/generate-updater-manifest.mjs <releaseTag> [distDir] [repoSlug]');
  process.exit(1);
}

const tag = rawTag.startsWith('v') ? rawTag : `v${rawTag}`;
const version = tag.replace(/^v/i, '');
const distDir = resolve(process.cwd(), process.argv[3] || 'release-dist');
const repo = (process.argv[4] || process.env.GITHUB_REPOSITORY || 'nebulaloom/nebulaloom').trim();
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
  const assetPath = join(distDir, spec.asset);
  const sigPath = join(distDir, spec.sig);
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
  console.error(
    `[updater-manifest] No signed desktop updater artifacts found in ${distDir}. Missing: ${missing.join(', ')}`
  );
  process.exit(1);
}

if (missing.length > 0) {
  console.warn(`[updater-manifest] Some desktop platforms missing updater sigs: ${missing.join(', ')}`);
}

const notes =
  process.env.NEBULALOOM_UPDATER_NOTES?.trim() ||
  `NebulaLoom ${tag} — In-app desktop auto-update release. See GitHub Releases for full changelog.`;

const manifest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms,
};

const outPath = join(distDir, 'latest.json');
writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(`[updater-manifest] Wrote ${outPath} with ${platformCount} platform(s) for v${version}`);

// Also generate sibling `mobile-latest.json` for native Android in-app APK updater (keeps Tauri `latest.json` schema pure)
const androidAssetName = `NebulaLoom-${tag}-android.apk`;
const androidAssetPath = join(distDir, androidAssetName);
if (existsSync(androidAssetPath)) {
  const apkBytes = readFileSync(androidAssetPath);
  const sha256 = createHash('sha256').update(apkBytes).digest('hex');
  const size = statSync(androidAssetPath).size;
  const mobileManifest = {
    version,
    tag,
    notes,
    pub_date: manifest.pub_date,
    android: {
      fileName: androidAssetName,
      url: `${baseUrl}/${encodeURIComponent(androidAssetName)}`,
      size,
      sha256,
    },
  };
  const mobileOutPath = join(distDir, 'mobile-latest.json');
  writeFileSync(mobileOutPath, `${JSON.stringify(mobileManifest, null, 2)}\n`, 'utf8');
  console.log(
    `[updater-manifest] Wrote ${mobileOutPath} -> ${androidAssetName} (${size} bytes, sha256=${sha256.slice(0, 12)}...)`
  );
} else {
  console.warn(`[updater-manifest] Android APK ${androidAssetName} not found in ${distDir}; skipping mobile-latest.json`);
}
