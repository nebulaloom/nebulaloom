import { expect, it } from 'vitest';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

it('only selects a single signed product AppImage; never publishes bundled build tools', () => {
  const workflow = readFileSync('.github/workflows/release-clients.yml', 'utf8');
  const script = workflow.slice(workflow.indexOf('            APPIMAGE='), workflow.indexOf('          fi\n          ls -lh release-assets', workflow.indexOf('            APPIMAGE=')));
  expect(script.length).toBeGreaterThan(20);
  const root = mkdtempSync(join(tmpdir(), 'nl-appimage-'));
  try {
    mkdirSync(join(root,'appimage/tools'),{recursive:true});
    mkdirSync(join(root,'release-assets'));
    writeFileSync(join(root,'appimage/tools/linuxdeploy.AppImage'),'tool');
    const run = () => spawnSync('bash', ['-ec',script], {cwd:root,env:{...process.env,BUNDLE_DIR:root,TAG:'v1.1.0'}}).status;
    expect(run()).not.toBe(0);
    const app = join(root,'appimage/NebulaLoom_1.1.0_amd64.AppImage');
    writeFileSync(app,'app'); expect(run()).not.toBe(0);
    writeFileSync(app+'.sig','sig'); expect(run()).toBe(0);
    expect(readFileSync(join(root,'release-assets/NebulaLoom-v1.1.0-linux-x64.AppImage'),'utf8')).toBe('app');
    writeFileSync(app.replace('1.1.0','1.0.0'),'old'); expect(run()).not.toBe(0);
  } finally {rmSync(root,{recursive:true,force:true});}
});
