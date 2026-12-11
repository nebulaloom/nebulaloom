import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '../packages/server/src/app.js';
import {
  ClientUpdateError,
  checkLatestClientRelease,
  classifyClientUpdateError,
  resolveDesktopUpdaterEndpoints,
  setServerClientUpdateBaseUrl,
} from '../apps/web/src/lib/app-version.ts';

describe('Self-Hosted Client Update Mirror & Fault-Tolerant Updater', () => {
  const tmpDirs: string[] = [];
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    setServerClientUpdateBaseUrl(null);
    while (servers.length > 0) {
      const s = servers.pop()!;
      await s.kernel.close();
    }
    while (tmpDirs.length > 0) {
      rmSync(tmpDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('serves /updates/mobile-latest.json, /updates/latest.json, HTML index & Range-capable APK with rewritten mirror URLs', async () => {
    const mirrorDir = mkdtempSync(join(tmpdir(), 'nebulaloom-mirror-'));
    tmpDirs.push(mirrorDir);

    const fakeApk = Buffer.from('PK\x03\x04FAKE-NEBULALOOM-APK-PAYLOAD-0123456789');
    const fakeMacTar = Buffer.from('FAKE-MACOS-ARM64-TAR-GZ-PAYLOAD');
    const fakeMacDmg = Buffer.from('FAKE-MACOS-ARM64-DMG-PAYLOAD');

    writeFileSync(join(mirrorDir, 'NebulaLoom-v0.1.11-android.apk'), fakeApk);
    writeFileSync(join(mirrorDir, 'NebulaLoom-v0.1.11-macos-arm64.app.tar.gz'), fakeMacTar);
    writeFileSync(join(mirrorDir, 'NebulaLoom-v0.1.11-macos-arm64.dmg'), fakeMacDmg);
    writeFileSync(
      join(mirrorDir, 'mobile-latest.json'),
      JSON.stringify({
        version: '0.1.11',
        tag: 'v0.1.11',
        notes: '- 修复跨源请求与 401 体验',
        pub_date: '2026-12-11T12:15:58.125Z',
        android: {
          fileName: 'NebulaLoom-v0.1.11-android.apk',
          url: 'https://github.com/nebulaloom/nebulaloom/releases/download/v0.1.11/NebulaLoom-v0.1.11-android.apk',
          size: fakeApk.byteLength,
          sha256: '0bacac050d5b90f808bf038c72e4a4980817fcb7c8b6e692cb504ebf7f0262a6',
        },
      })
    );
    writeFileSync(
      join(mirrorDir, 'latest.json'),
      JSON.stringify({
        version: '0.1.11',
        notes: '- 修复跨源请求与 401 体验',
        pub_date: '2026-12-11T12:15:58.125Z',
        platforms: {
          'darwin-aarch64': {
            signature: 'fake-ed25519-sig',
            url: 'https://github.com/nebulaloom/nebulaloom/releases/download/v0.1.11/NebulaLoom-v0.1.11-macos-arm64.app.tar.gz',
          },
        },
      })
    );

    const server = await createNebulaLoomServer({
      coreVersion: '0.1.11',
      recommendedClientVersion: '0.1.11',
      clientUpdateBaseUrl: 'https://openloom.tytalk.cn/updates',
      clientUpdateDir: mirrorDir,
      autoEnablePlugins: [],
      useWorkerThreadsForUntrusted: false,
    });
    servers.push(server);

    // 1. /api/health advertises clientUpdateBaseUrl
    const health = (await (await server.app.request('/api/health')).json()) as Record<string, unknown>;
    expect(health.clientUpdateBaseUrl).toBe('https://openloom.tytalk.cn/updates');

    // 2. /updates/mobile-latest.json rewrites android.url & releaseUrl away from GitHub
    const mobileRes = await server.app.request('/updates/mobile-latest.json');
    expect(mobileRes.status).toBe(200);
    expect(mobileRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(mobileRes.headers.get('cache-control')).toContain('no-store');
    const mobileJson = (await mobileRes.json()) as {
      version: string;
      releaseUrl: string;
      android: { url: string; sha256: string };
    };
    expect(mobileJson.version).toBe('0.1.11');
    expect(mobileJson.releaseUrl).toBe('https://openloom.tytalk.cn/updates/');
    expect(mobileJson.android.url).toBe(
      'https://openloom.tytalk.cn/updates/NebulaLoom-v0.1.11-android.apk'
    );
    expect(mobileJson.android.url).not.toContain('github.com');

    // 3. /updates/latest.json rewrites Tauri platform bundle URL away from GitHub
    const desktopRes = await server.app.request('/updates/latest.json');
    expect(desktopRes.status).toBe(200);
    const desktopJson = (await desktopRes.json()) as {
      platforms: Record<string, { url: string; signature: string }>;
    };
    expect(desktopJson.platforms['darwin-aarch64']?.url).toBe(
      'https://openloom.tytalk.cn/updates/NebulaLoom-v0.1.11-macos-arm64.app.tar.gz'
    );
    expect(desktopJson.platforms['darwin-aarch64']?.signature).toBe('fake-ed25519-sig');

    // 4. Binary APK download + HEAD + Range partial download
    const headRes = await server.app.request('/updates/NebulaLoom-v0.1.11-android.apk', {
      method: 'HEAD',
    });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-length')).toBe(String(fakeApk.byteLength));
    expect(headRes.headers.get('accept-ranges')).toBe('bytes');

    const rangeRes = await server.app.request('/updates/NebulaLoom-v0.1.11-android.apk', {
      headers: { Range: 'bytes=0-15' },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toBe(`bytes 0-15/${fakeApk.byteLength}`);
    const chunk = Buffer.from(await rangeRes.arrayBuffer());
    expect(chunk.equals(fakeApk.subarray(0, 16))).toBe(true);

    // 5. HTML mirror download center at /updates/
    const indexRes = await server.app.request('/updates/');
    expect(indexRes.status).toBe(200);
    const indexHtml = await indexRes.text();
    expect(indexHtml).toContain('NebulaLoom-v0.1.11-android.apk');
    expect(indexHtml).toContain('NebulaLoom-v0.1.11-macos-arm64.dmg');

    // 6. Traversal and missing file rejected cleanly
    const missingRes = await server.app.request('/updates/nonexistent.apk');
    expect(missingRes.status).toBe(404);
    const badNameRes = await server.app.request('/updates/..hidden');
    expect(badNameRes.status).toBe(400);
  });

  it('prefers server mirror without touching GitHub and never leaks raw AbortError / signal is aborted without reason', async () => {
    // 1. Desktop updater puts server mirror FIRST and GitHub fallback LAST
    expect(resolveDesktopUpdaterEndpoints('https://openloom.tytalk.cn/updates')).toEqual([
      'https://openloom.tytalk.cn/updates/latest.json',
      'https://github.com/nebulaloom/nebulaloom/releases/latest/download/latest.json',
    ]);

    // 2. When mirror responds, github.com is NEVER touched even if github is blocked
    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('github.com')) {
        throw new Error('github.com should not be contacted when mirror succeeds');
      }
      if (url === 'https://openloom.tytalk.cn/updates/mobile-latest.json') {
        return new Response(
          JSON.stringify({
            version: '0.1.11',
            tag: 'v0.1.11',
            notes: '- 镜像直连更新',
            releaseUrl: 'https://openloom.tytalk.cn/updates/',
            android: {
              fileName: 'NebulaLoom-v0.1.11-android.apk',
              url: 'https://openloom.tytalk.cn/updates/NebulaLoom-v0.1.11-android.apk',
              size: 8183276,
              sha256: '0bacac050d5b90f808bf038c72e4a4980817fcb7c8b6e692cb504ebf7f0262a6',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    };

    const upToDate = await checkLatestClientRelease({
      clientUpdateBaseUrl: 'https://openloom.tytalk.cn/updates',
      currentVersion: '0.1.11',
      fetchFn: mockFetch,
    });
    expect(upToDate.hasUpdate).toBe(false);
    expect(upToDate.latestVersion).toBe('0.1.11');
    expect(upToDate.source).toBe('mirror');
    expect(upToDate.androidApk?.url).toBe(
      'https://openloom.tytalk.cn/updates/NebulaLoom-v0.1.11-android.apk'
    );
    expect(requestedUrls).toEqual(['https://openloom.tytalk.cn/updates/mobile-latest.json']);

    const hasUpdate = await checkLatestClientRelease({
      clientUpdateBaseUrl: 'https://openloom.tytalk.cn/updates',
      currentVersion: '0.1.10',
      fetchFn: mockFetch,
    });
    expect(hasUpdate.hasUpdate).toBe(true);

    // 3. Raw AbortError ("signal is aborted without reason") is translated into friendly Chinese/English copy
    const rawAbort = new DOMException('signal is aborted without reason', 'AbortError');
    const classifiedAbort = classifyClientUpdateError(rawAbort, {
      manualDownloadUrl: 'https://openloom.tytalk.cn/updates/',
      phase: 'check',
    });
    expect(classifiedAbort.kind).toBe('timeout');
    expect(classifiedAbort.isNetworkIssue).toBe(true);
    expect(classifiedAbort.messageZh).toBe('检查更新超时（暂时无法连接更新源），可手动下载');
    expect(classifiedAbort.messageZh).not.toMatch(/signal is aborted/i);
    expect(classifiedAbort.manualDownloadUrl).toBe('https://openloom.tytalk.cn/updates/');

    // 4. Offline / Failed to fetch translated to unreachable/offline network state
    const classifiedOffline = classifyClientUpdateError(new TypeError('Failed to fetch'), {
      manualDownloadUrl: 'https://openloom.tytalk.cn/updates/',
      isOffline: true,
    });
    expect(classifiedOffline.kind).toBe('offline');
    expect(classifiedOffline.isNetworkIssue).toBe(true);
    expect(classifiedOffline.messageZh).toContain('网络已断开');

    // 5. Real timeout in checkLatestClientRelease throws ClientUpdateError (never raw AbortError)
    const hangingFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('signal is aborted without reason', 'AbortError'));
        });
      });

    let caught: unknown = null;
    try {
      await checkLatestClientRelease({
        clientUpdateBaseUrl: 'https://openloom.tytalk.cn/updates',
        fetchFn: hangingFetch,
        timeoutMs: 1500,
        allowGitHubFallback: false,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ClientUpdateError);
    const ue = caught as ClientUpdateError;
    expect(ue.kind).toBe('timeout');
    expect(ue.isNetworkIssue).toBe(true);
    expect(ue.messageZh).toBe('检查更新超时（暂时无法连接更新源），可手动下载');
    expect(ue.manualDownloadUrl).toBe('https://openloom.tytalk.cn/updates/');
  });

  it('distinguishes up-to-date, available, and unreachable states in desktop-updater without leaking AbortError', async () => {
    const { checkForClientUpdates } = await import('../apps/web/src/lib/desktop-updater.ts');
    const origFetch = globalThis.fetch;

    try {
      setServerClientUpdateBaseUrl('https://openloom.tytalk.cn/updates');

      // State 1: up-to-date (0.1.11 == 0.1.11)
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'https://openloom.tytalk.cn/updates/mobile-latest.json') {
          return new Response(
            JSON.stringify({
              version: '0.1.11',
              tag: 'v0.1.11',
              releaseUrl: 'https://openloom.tytalk.cn/updates/',
              android: {
                fileName: 'NebulaLoom-v0.1.11-android.apk',
                url: 'https://openloom.tytalk.cn/updates/NebulaLoom-v0.1.11-android.apk',
                size: 8183276,
                sha256: '0bacac050d5b90f808bf038c72e4a4980817fcb7c8b6e692cb504ebf7f0262a6',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        throw new Error(`Unexpected URL: ${url}`);
      }) as typeof fetch;

      const s1 = await checkForClientUpdates();
      expect(s1.status).toBe('up-to-date');
      expect(s1.latestVersion).toBe('0.1.11');
      expect(s1.updateSource).toBe('mirror');
      expect(s1.error).toBeUndefined();

      // State 2: available (newer 0.1.12 on mirror)
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === 'https://openloom.tytalk.cn/updates/mobile-latest.json') {
          return new Response(
            JSON.stringify({
              version: '0.1.12',
              tag: 'v0.1.12',
              notes: '- 新增镜像热更新测试',
              releaseUrl: 'https://openloom.tytalk.cn/updates/',
              android: {
                fileName: 'NebulaLoom-v0.1.12-android.apk',
                url: 'https://openloom.tytalk.cn/updates/NebulaLoom-v0.1.12-android.apk',
                size: 8200000,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        throw new Error(`Unexpected URL: ${url}`);
      }) as typeof fetch;

      const s2 = await checkForClientUpdates();
      expect(s2.status).toBe('available');
      expect(s2.latestVersion).toBe('0.1.12');
      expect(s2.releaseUrl).toBe('https://openloom.tytalk.cn/updates/');

      // State 3a: unreachable due to AbortError ("signal is aborted without reason")
      globalThis.fetch = (async () => {
        throw new DOMException('signal is aborted without reason', 'AbortError');
      }) as typeof fetch;

      const s3 = await checkForClientUpdates();
      expect(s3.status).toBe('unreachable');
      expect(s3.errorKind).toBe('timeout');
      expect(s3.error).toMatch(
        /检查更新超时（暂时无法连接更新源），可手动下载|Update check timed out \(update source temporarily unreachable\)/
      );
      expect(s3.error).not.toMatch(/signal is aborted/i);
      expect(s3.releaseUrl).toBe('https://openloom.tytalk.cn/updates/');

      // State 3b: unreachable due to network offline / Failed to fetch
      globalThis.fetch = (async () => {
        throw new TypeError('Failed to fetch');
      }) as typeof fetch;

      const s4 = await checkForClientUpdates();
      expect(s4.status).toBe('unreachable');
      expect(s4.errorKind).toBe('unreachable');
      expect(s4.error).toMatch(/网络不可达|Network unreachable/i);
      expect(s4.error).not.toMatch(/Failed to fetch/i);
      expect(s4.releaseUrl).toBe('https://openloom.tytalk.cn/updates/');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
