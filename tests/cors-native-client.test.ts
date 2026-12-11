import { describe, expect, it } from 'vitest';
import { createNebulaLoomServer } from '@nebulaloom/server';

describe('Native Desktop (Tauri) & Mobile (Capacitor) CORS Preflight Compatibility', () => {
  it('allows X-NebulaLoom-Locale, Accept-Language, Authorization, Content-Type & Workspace headers for native client origins while blocking untrusted origins', async () => {
    const bundle = await createNebulaLoomServer({
      enableAuthOrg: false,
      autoEnablePlugins: ['official.im', 'official.rtc-tytalk'],
    });
    try {
      const nativeOrigins = [
        'tauri://localhost',
        'http://tauri.localhost',
        'https://tauri.localhost',
        'https://localhost',
        'capacitor://localhost',
      ];

      for (const origin of nativeOrigins) {
        const preflight = await bundle.app.request(
          '/api/plugins/official.rtc-tytalk/actions/start_meeting',
          {
            method: 'OPTIONS',
            headers: {
              Origin: origin,
              'Access-Control-Request-Method': 'POST',
              'Access-Control-Request-Headers':
                'accept-language, authorization, content-type, x-nebulaloom-locale, x-nebulaloom-workspace',
            },
          }
        );
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get('access-control-allow-origin')).toBe(origin);
        expect(preflight.headers.get('access-control-allow-credentials')).toBe('true');

        const allowed = (preflight.headers.get('access-control-allow-headers') || '').toLowerCase();
        expect(allowed).toContain('content-type');
        expect(allowed).toContain('authorization');
        expect(allowed).toContain('accept-language');
        expect(allowed).toContain('x-nebulaloom-locale');
        expect(allowed).toContain('x-nebulaloom-workspace');
      }

      // Actual request with v0.1.10 legacy X-NebulaLoom-Locale header succeeds cleanly
      const bootRes = await bundle.app.request('/api/bootstrap', {
        method: 'GET',
        headers: {
          Origin: 'tauri://localhost',
          'Accept-Language': 'zh-CN',
          'X-NebulaLoom-Locale': 'zh-CN',
        },
      });
      expect(bootRes.status).toBe(200);
      expect(bootRes.headers.get('access-control-allow-origin')).toBe('tauri://localhost');
      expect(bootRes.headers.get('access-control-allow-credentials')).toBe('true');

      // Untrusted external origin MUST NOT receive Access-Control-Allow-Origin
      const evilPreflight = await bundle.app.request('/api/bootstrap', {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://evil.example.com',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type, x-nebulaloom-locale',
        },
      });
      expect(evilPreflight.status).toBe(204);
      expect(evilPreflight.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      await bundle.kernel.close();
    }
  });
});
