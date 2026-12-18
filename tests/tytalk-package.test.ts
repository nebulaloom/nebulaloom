import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TytalkRoom } from '@tytalk/sdk';

const read = (path: string) => readFileSync(resolve(path), 'utf8');

describe('TyTalk client package boundary', () => {
  it('uses one exact SDK release for the browser, native shells and contract tests', () => {
    const web = JSON.parse(read('apps/web/package.json')).dependencies['@tytalk/sdk'];
    const tests = JSON.parse(read('package.json')).devDependencies['@tytalk/sdk'];
    expect(web).toMatch(/^\d+\.\d+\.\d+$/);
    expect(tests).toBe(web);
    expect(read('apps/web/src/components/TytalkRoomPanel.tsx')).toContain("from '@tytalk/sdk'");
    for (const ext of ['js', 'ts', 'd.ts']) {
      expect(existsSync(resolve(`apps/web/src/lib/tytalk-sdk.${ext}`))).toBe(false);
    }
    // Compare the package manifests, not absolute store paths or peer suffixes.
    for (const path of ['apps/web/node_modules', 'node_modules']) {
      const pkg = JSON.parse(read(`${path}/@tytalk/sdk/package.json`));
      expect(pkg.name).toBe('@tytalk/sdk');
      expect(pkg.version).toBe(web);
    }
    expect(typeof TytalkRoom.prototype.getVideoStream).toBe('function');
    expect(typeof TytalkRoom.prototype.reconnect).toBe('function');
  });
});
