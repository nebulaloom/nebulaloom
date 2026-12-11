import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  extractChangelogSection,
  generateUpdaterManifests,
} from '../scripts/generate-updater-manifest.mjs';
import { parseReleaseNotesSummary } from '../apps/web/src/lib/desktop-updater.ts';

describe('Client Auto-Update Manifests & Release Summary Pipeline', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    while (tmpDirs.length > 0) {
      rmSync(tmpDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('extracts matching version highlights from CHANGELOG.md into latest.json, mobile-latest.json & release-summary.md', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nebulaloom-updater-test-'));
    tmpDirs.push(dir);
    const distDir = join(dir, 'release-dist');
    mkdtempSync(join(dir, 'x-'));
    const changelogPath = join(dir, 'CHANGELOG.md');
    writeFileSync(
      changelogPath,
      [
        '# Changelog',
        '',
        '## [v0.1.11] - 2026-12-11',
        '',
        '- 左侧导航栏全面支持拖拽排序与移出任意项',
        '- Free P2P 免费音视频新增 Web 分享链接与二维码',
        '',
        '## [v0.1.10] - 2026-12-10',
        '',
        '- 旧版本更新摘要',
      ].join('\n'),
      'utf8'
    );

    const extracted = extractChangelogSection(readFileSync(changelogPath, 'utf8'), 'v0.1.11');
    expect(extracted).toContain('左侧导航栏全面支持拖拽排序与移出任意项');
    expect(extracted).toContain('Free P2P 免费音视频新增 Web 分享链接与二维码');
    expect(extracted).not.toContain('旧版本更新摘要');

    const dist = mkdtempSync(join(dir, 'dist-'));
    writeFileSync(join(dist, 'NebulaLoom-v0.1.11-macos-arm64.app.tar.gz'), 'fake-dmg-tarball');
    writeFileSync(join(dist, 'NebulaLoom-v0.1.11-macos-arm64.app.tar.gz.sig'), 'fake-ed25519-sig');
    writeFileSync(join(dist, 'NebulaLoom-v0.1.11-android.apk'), 'fake-signed-apk-bytes');

    const summaryOutPath = join(dir, 'release-summary.md');
    const { manifest, mobileManifest } = generateUpdaterManifests({
      rawTag: 'v0.1.11',
      distDir: dist,
      repo: 'nebulaloom/nebulaloom',
      summaryOutPath,
      cwd: dir,
      changelogPath,
      envNotes: '',
    });

    expect(manifest.version).toBe('0.1.11');
    expect(manifest.notes).toContain('左侧导航栏全面支持拖拽排序与移出任意项');
    expect(mobileManifest?.notes).toBe(manifest.notes);
    expect(mobileManifest?.android.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(readFileSync(summaryOutPath, 'utf8')).toContain('Free P2P');
    expect(distDir).toBeTruthy();
  });

  it('parses structured bullet summaries cleanly from updater manifests and full GitHub Release markdown', () => {
    const githubBody = `
## NebulaLoom Desktop & Mobile Clients (v0.1.11)

### What's New / 更新摘要
- **左侧菜单升级**：支持拖拽排序与任意移出
- Free P2P 新增 \`/meet/:token\` 分享链接与二维码
- [客户端更新](https://example.com) 自动提示并展示更新摘要

### Downloads / 全平台客户端下载

| Platform | Package |
| --- | --- |
| macOS | NebulaLoom-v0.1.11.dmg |
`;
    const items = parseReleaseNotesSummary(githubBody);
    expect(items).toEqual([
      '左侧菜单升级：支持拖拽排序与任意移出',
      'Free P2P 新增 /meet/:token 分享链接与二维码',
      '客户端更新 自动提示并展示更新摘要',
    ]);

    // Legacy placeholder boilerplate should yield empty array so UI shows localized clean copy
    expect(
      parseReleaseNotesSummary(
        'NebulaLoom v0.1.10 — In-app desktop auto-update release. See GitHub Releases for full changelog.'
      )
    ).toEqual([]);
  });
});
