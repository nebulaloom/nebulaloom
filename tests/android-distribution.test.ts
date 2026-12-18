import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { directVersionCode } from '../scripts/android-version-code.mjs';
import { checkLatestClientRelease, isVerifiedDirectApk } from '../apps/web/src/lib/app-version';

const read = (path: string) => readFileSync(path, 'utf8');
const apk = { fileName: 'NebulaLoom-v2.10.3-android.apk', url: 'https://example.org/NebulaLoom-v2.10.3-android.apk',
  sha256: 'd'.repeat(64), size: 12345, channel: 'direct' };

describe('Android distribution boundaries', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });
  it('separates allocations and refuses reused codes or missing release records', () => {
    expect(directVersionCode('2.10.2')).toBe(21002);
    expect(directVersionCode('v2.10.3')).toBe(21005);
    const rows = [{ version: '2.10.2', channel: 'play', code: 21004 }];
    expect(() => directVersionCode('2.10.3', rows)).toThrow(/Allocate/);
    expect(() => directVersionCode('2.10.3', [...rows, { version: '2.10.3', channel: 'direct', code: 21004 }])).toThrow(/reused/);
    const workflow = read('.github/workflows/release-clients.yml');
    expect(workflow).toContain(':app:assembleDirectRelease');
    expect(workflow).toContain('scripts/verify-direct-apk.sh');
    expect(workflow).not.toContain('keytool -genkeypair');
    expect(workflow.slice(workflow.indexOf('  check-play:'), workflow.indexOf('  build-ios:'))).not.toMatch(/upload-artifact|secrets\.|bundlePlayRelease/);
  });

  it('accepts only the matching standalone APK metadata', () => {
    expect(isVerifiedDirectApk(apk, 'v2.10.3')).toBe(true);
    for (const change of [{ sha256: '' }, { size: 0 }, { fileName: 'release.aab' }, { channel: 'play' },
      { url: 'https://example.org/file.aab' }, { sha256: '0'.repeat(63) }]) {
      expect(isVerifiedDirectApk({ ...apk, ...change }, 'v2.10.3')).toBe(false);
    }
    expect(isVerifiedDirectApk(apk, 'v2.10.2')).toBe(false);
  });

  it('falls through incomplete mirrors and prefers the exact GitHub APK with a digest', async () => {
    const fetchJson = vi.fn();
    vi.stubGlobal('window', { Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android',
      Plugins: { NebulaLoomUpdater: { fetchJson } } } });
    const urls: string[] = [];
    const result = await checkLatestClientRelease({ currentVersion: '2.10.2', clientUpdateBaseUrls: ['https://example.org'],
      fetchFn: async input => {
        urls.push(String(input));
        return String(input).includes('api.github.com')
          ? Response.json({ tag_name: 'v2.10.3', assets: [
            { name: 'unrelated.apk', browser_download_url: 'https://example.org/unrelated.apk' },
            { name: apk.fileName, browser_download_url: apk.url, size: apk.size, digest: 'sha256:' + apk.sha256 },
          ] })
          : Response.json({ version: '2.10.3', android: { ...apk, sha256: '' } });
      } });
    expect(result.source).toBe('github');
    expect(result.androidApk).toMatchObject({ fileName: apk.fileName, sha256: apk.sha256 });
    expect(urls).not.toContain('https://example.org/latest.json');
  });

  it('Play mode blocks native APK upgrades even when a stale bridge is present, and requires HTTPS', async () => {
    vi.stubGlobal('__NEBULALOOM_PLAY__', true);
    vi.stubGlobal('window', { location: { protocol: 'https:', hostname: 'localhost' }, Capacitor: {
      isNativePlatform: () => true, getPlatform: () => 'android', Plugins: { NebulaLoomUpdater: {} } } });
    const request = vi.fn(); vi.stubGlobal('fetch', request);
    const updater = await import('../apps/web/src/lib/desktop-updater');
    const server = await import('../apps/web/src/lib/server-connection');
    expect(updater.isAndroidInAppUpdater()).toBe(false);
    expect((await updater.checkForClientUpdates()).releaseUrl).toContain('play.google.com');
    await updater.downloadAndInstallDesktopUpdate();
    await expect(server.probeServerHealth('http://192.168.1.1')).rejects.toThrow(/HTTPS/);
    expect(request).not.toHaveBeenCalled();
  });

  it('sends the active team to Play on every switch without registering a legacy polling device', async () => {
    const configure = vi.fn(async () => ({ supported: true, distribution: 'play', deviceId: 'old-device' }));
    const storage = new Map<string, string>();
    vi.stubGlobal('window', { location: { protocol: 'https:', hostname: 'localhost' },
      localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) },
      Capacitor: { isNativePlatform: () => true, getPlatform: () => 'android',
        Plugins: { NebulaLoomPush: { configureBackgroundSync: configure } } } });
    const request = vi.fn(); vi.stubGlobal('fetch', request);
    const server = await import('../apps/web/src/lib/server-connection');
    const profile = server.saveServerProfile({ name: 'Test', url: 'https://example.org', token: 'local-test' });
    server.setActiveServerId(profile.id);
    const { syncNativeBackgroundPushSession } = await import('../apps/web/src/lib/mobile-push');
    for (const workspaceId of ['first', 'second']) {
      await syncNativeBackgroundPushSession({ userId: 'user', instanceId: 'server', workspaceId });
      expect(configure).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceId, userId: 'user' }));
    }
    expect(request).not.toHaveBeenCalled();
  });
});
