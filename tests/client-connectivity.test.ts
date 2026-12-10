import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createNebulaLoomServer } from '@nebulaloom/server';

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

describe('Native Desktop & Mobile Client Connectivity (CORS, Bearer Auth, Storage, WebSocket)', () => {
  it('allows Tauri, Capacitor, localhost, and NEBULALOOM_CORS_ORIGINS with preflight 204 while rejecting unknown origins', async () => {
    const prevEnv = process.env.NEBULALOOM_CORS_ORIGINS;
    process.env.NEBULALOOM_CORS_ORIGINS = 'https://desktop.corp.internal, https://app.example.org';
    const bundle = await createNebulaLoomServer({ autoEnablePlugins: ['official.im'] });

    try {
      const allowedOrigins = [
        'tauri://localhost',
        'http://tauri.localhost',
        'https://tauri.localhost',
        'capacitor://localhost',
        'http://localhost',
        'https://localhost',
        'https://desktop.corp.internal',
        'https://app.example.org',
      ];

      for (const origin of allowedOrigins) {
        const preflight = await bundle.app.request('/api/bootstrap', {
          method: 'OPTIONS',
          headers: {
            Origin: origin,
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'Content-Type, Authorization',
          },
        });
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
        expect(preflight.headers.get('access-control-allow-credentials')).toBe('true');
        expect(preflight.headers.get('access-control-allow-headers')).toContain('Authorization');
        expect(preflight.headers.get('access-control-allow-methods')).toContain('DELETE');

        const healthRes = await bundle.app.request('/api/health', {
          headers: { Origin: origin },
        });
        expect(healthRes.status).toBe(200);
        expect(healthRes.headers.get('access-control-allow-origin')).toBe(origin);
        expect(healthRes.headers.get('access-control-allow-credentials')).toBe('true');
      }

      // Unknown origin must not receive Access-Control-Allow-Origin
      const blockedPreflight = await bundle.app.request('/api/health', {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.untrusted.example' },
      });
      expect(blockedPreflight.status).toBe(204);
      expect(blockedPreflight.headers.get('access-control-allow-origin')).toBeNull();

      const blockedGet = await bundle.app.request('/api/health', {
        headers: { Origin: 'https://evil.untrusted.example' },
      });
      expect(blockedGet.status).toBe(200);
      expect(blockedGet.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      if (prevEnv === undefined) {
        delete process.env.NEBULALOOM_CORS_ORIGINS;
      } else {
        process.env.NEBULALOOM_CORS_ORIGINS = prevEnv;
      }
      await bundle.kernel.close();
    }
  });

  it('authenticates native clients cross-origin via Bearer token, signed storage URL, ?token= media URL, and /ws?token=', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im'],
    });
    const port = await getFreePort();
    const running = await bundle.listen({ host: '127.0.0.1', port });

    try {
      // 1. Setup admin from a Tauri native origin
      const setupRes = await fetch(`${running.url}/api/auth/setup-admin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'tauri://localhost',
        },
        body: JSON.stringify({
          username: 'admin',
          displayName: 'Org Owner',
          password: 'password123',
        }),
      });
      expect(setupRes.status).toBe(200);
      expect(setupRes.headers.get('access-control-allow-origin')).toBe('tauri://localhost');
      const setupBody = (await setupRes.json()) as {
        session: { token: string; principal: { id: string; username: string } };
      };
      const token = setupBody.session.token;
      expect(token).toBeTruthy();

      // 2. Call /api/bootstrap using Authorization: Bearer (no cookies)
      const bootRes = await fetch(`${running.url}/api/bootstrap`, {
        headers: {
          Origin: 'capacitor://localhost',
          Authorization: `Bearer ${token}`,
        },
      });
      expect(bootRes.status).toBe(200);
      expect(bootRes.headers.get('access-control-allow-origin')).toBe('capacitor://localhost');
      const boot = (await bootRes.json()) as { principal: { username: string } | null };
      expect(boot.principal?.username).toBe('admin');

      // 3. Upload file with Bearer auth and download via signed URL, Bearer header, and ?token= query
      const payload = Buffer.from('native-client-binary-payload', 'utf8');
      const upRes = await fetch(`${running.url}/api/storage/upload`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'tauri://localhost',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          filename: 'attachment.txt',
          mimeType: 'text/plain',
          dataBase64: payload.toString('base64'),
        }),
      });
      expect(upRes.status).toBe(201);
      const { file } = (await upRes.json()) as {
        file: { id: string; signedPath: string };
      };

      // Signed download
      const signedRes = await fetch(`${running.url}${file.signedPath}`, {
        headers: { Origin: 'tauri://localhost' },
      });
      expect(signedRes.status).toBe(200);
      expect(signedRes.headers.get('access-control-allow-origin')).toBe('tauri://localhost');
      expect(await signedRes.text()).toBe('native-client-binary-payload');

      // Bearer download
      const bearerDownload = await fetch(`${running.url}/api/storage/files/${file.id}`, {
        headers: { Authorization: `Bearer ${token}`, Origin: 'capacitor://localhost' },
      });
      expect(bearerDownload.status).toBe(200);
      expect(await bearerDownload.text()).toBe('native-client-binary-payload');

      // Query token download (used by native WebView <img>/<video> tags)
      const queryDownload = await fetch(
        `${running.url}/api/storage/files/${file.id}?token=${encodeURIComponent(token)}`
      );
      expect(queryDownload.status).toBe(200);
      expect(await queryDownload.text()).toBe('native-client-binary-payload');

      // Unauthenticated download must be rejected
      const unauthDownload = await fetch(`${running.url}/api/storage/files/${file.id}`);
      expect(unauthDownload.status).toBe(403);

      // 4. WebSocket /ws rejects unauthenticated connection in multi-user mode
      await expect(
        new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
          ws.addEventListener('open', () => {
            ws.close();
            resolve();
          });
          ws.addEventListener('error', () => reject(new Error('WS rejected')));
        })
      ).rejects.toThrow();

      // 5. WebSocket /ws?token=<sessionToken> succeeds and echoes ws.connected + ws.pong
      const wsResult = await new Promise<{ connectedUserId: string; gotPong: boolean }>(
        (resolve, reject) => {
          const ws = new WebSocket(
            `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`
          );
          let connectedUserId = '';
          const timer = setTimeout(() => {
            ws.close();
            reject(new Error('WebSocket timeout'));
          }, 5000);
          ws.addEventListener('message', (ev) => {
            const msg = JSON.parse(String(ev.data)) as { topic?: string; userId?: string };
            if (msg.topic === 'ws.connected') {
              connectedUserId = msg.userId ?? '';
              ws.send(JSON.stringify({ type: 'ping' }));
            } else if (msg.topic === 'ws.pong') {
              clearTimeout(timer);
              ws.close();
              resolve({ connectedUserId, gotPong: true });
            }
          });
          ws.addEventListener('error', () => {
            clearTimeout(timer);
            reject(new Error('WebSocket error'));
          });
        }
      );
      expect(wsResult.connectedUserId).toBe(setupBody.session.principal.id);
      expect(wsResult.gotPong).toBe(true);

      // 6. WebSocket /ws with Authorization: Bearer header also upgrades with 101 Switching Protocols
      const upgradeStatus = await new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          hostname: '127.0.0.1',
          port,
          path: '/ws',
          headers: {
            Connection: 'Upgrade',
            Upgrade: 'websocket',
            'Sec-WebSocket-Version': '13',
            'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
            Authorization: `Bearer ${token}`,
            Origin: 'tauri://localhost',
          },
        });
        req.on('upgrade', (res, socket) => {
          socket.destroy();
          resolve(res.statusCode ?? 101);
        });
        req.on('response', (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on('error', reject);
        req.end();
      });
      expect(upgradeStatus).toBe(101);
    } finally {
      await running.close();
    }
  });
});
