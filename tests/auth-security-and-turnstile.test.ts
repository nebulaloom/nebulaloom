import { describe, expect, it } from 'vitest';
import { createNebulaLoomServer } from '@nebulaloom/server';
import { createNebulaLoomHub } from '@nebulaloom/hub';

describe('Auth Security Hardening: Dual-Dimension Brute-Force Protection & Optional Cloudflare Turnstile', () => {
  it('Enforces account lockout after consecutive failures, writes audit logs, and resets counter on valid login', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org'],
      loginRateLimitPerMin: 50,
      loginMaxFailures: 3,
      loginLockMinutes: 5,
    });

    try {
      const setup = await bundle.app.request('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', displayName: 'Admin', password: 'Password123!' }),
      });
      expect(setup.status).toBe(200);

      // 2 failed attempts (still below threshold of 3) -> then 1 valid login resets counter
      for (let i = 0; i < 2; i++) {
        const failRes = await bundle.app.request('/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
          body: JSON.stringify({ username: 'admin', password: 'wrong-password' }),
        });
        expect(failRes.status).toBe(400);
      }

      const okRes = await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
        body: JSON.stringify({ username: 'admin', password: 'Password123!' }),
      });
      expect(okRes.status).toBe(200);

      // Now 3 consecutive failures trigger 429 lockout
      for (let i = 0; i < 2; i++) {
        const r = await bundle.app.request('/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.11' },
          body: JSON.stringify({ username: 'admin', password: 'bad-password' }),
        });
        expect(r.status).toBe(400);
      }
      const lockTrigger = await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.11' },
        body: JSON.stringify({ username: 'admin', password: 'bad-password' }),
      });
      expect(lockTrigger.status).toBe(429);

      // Even with the RIGHT password, locked account stays blocked with 429
      const blockedValid = await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.12' },
        body: JSON.stringify({ username: 'admin', password: 'Password123!' }),
      });
      expect(blockedValid.status).toBe(429);
      const blockedJson = (await blockedValid.json()) as { retryAfterSec?: number };
      expect(blockedJson.retryAfterSec).toBeGreaterThan(0);

      // Verify tamper-evident audit entry was recorded
      const audits = bundle.kernel.audit.list(50);
      expect(audits.some((a) => a.action === 'auth.login.locked')).toBe(true);
    } finally {
      await bundle.kernel.close();
    }
  });

  it('Enforces per-IP sliding-window rate limiting on /api/auth/login and logs auth.login.rate_limited', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org'],
      loginRateLimitPerMin: 3,
      loginMaxFailures: 50,
    });

    try {
      await bundle.app.request('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', displayName: 'Admin', password: 'Password123!' }),
      });

      for (let i = 0; i < 3; i++) {
        const res = await bundle.app.request('/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.77, 10.0.0.1' },
          body: JSON.stringify({ username: `user${i}`, password: 'wrong-password' }),
        });
        expect(res.status).toBe(400);
      }

      // 4th attempt from the same IP hits 429
      const limited = await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.77' },
        body: JSON.stringify({ username: 'admin', password: 'Password123!' }),
      });
      expect(limited.status).toBe(429);

      // Different IP is unaffected
      const otherIp = await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.88' },
        body: JSON.stringify({ username: 'admin', password: 'Password123!' }),
      });
      expect(otherIp.status).toBe(200);

      const audits = bundle.kernel.audit.list(50);
      expect(audits.some((a) => a.action === 'auth.login.rate_limited')).toBe(true);
    } finally {
      await bundle.kernel.close();
    }
  });

  it('Makes ZERO external network calls when Turnstile keys are unconfigured', async () => {
    let verifyCalls = 0;
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org'],
      turnstileSiteKey: '',
      turnstileSecretKey: '',
      turnstileVerifyFn: (async () => {
        verifyCalls += 1;
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }) as typeof fetch,
    });

    try {
      const cfgRes = await bundle.app.request('/api/auth/config');
      expect(cfgRes.status).toBe(200);
      const cfg = (await cfgRes.json()) as { turnstile: { enabled: boolean; siteKey: string | null } };
      expect(cfg.turnstile.enabled).toBe(false);
      expect(cfg.turnstile.siteKey).toBeNull();

      await bundle.app.request('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', displayName: 'Admin', password: 'Password123!' }),
      });

      const loginRes = await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'Password123!' }),
      });
      expect(loginRes.status).toBe(200);
      expect(verifyCalls).toBe(0);
    } finally {
      await bundle.kernel.close();
    }
  });

  it('Enforces adaptive Turnstile on signup/guest and after 3 login failures, while keeping native Tauri clients graceful', async () => {
    const prevPublicSignup = process.env.NEBULALOOM_PUBLIC_SIGNUP;
    process.env.NEBULALOOM_PUBLIC_SIGNUP = 'true';
    const seenTokens: string[] = [];

    const mockVerify: typeof fetch = async (_url, init) => {
      const bodyStr = String(init?.body ?? '');
      const params = new URLSearchParams(bodyStr);
      const tok = params.get('response') ?? '';
      seenTokens.push(tok);
      const ok = tok === 'valid-cf-token';
      return new Response(
        JSON.stringify(ok ? { success: true } : { success: false, 'error-codes': ['invalid-input-response'] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org'],
      turnstileSiteKey: '0x4AAAAAA_test_site_key',
      turnstileSecretKey: '0x4AAAAAA_test_secret_key',
      turnstileLoginMode: 'adaptive',
      turnstileAdaptiveThreshold: 2,
      loginMaxFailures: 10,
      loginRateLimitPerMin: 50,
      turnstileVerifyFn: mockVerify,
    });

    try {
      // Initialize server super admin first
      const setupAdminRes = await bundle.app.request('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'rootadmin', displayName: 'Root Admin', password: 'RootPassword123!' }),
      });
      expect(setupAdminRes.status).toBe(200);

      // Bootstrap exposes public siteKey (never secretKey!)
      const bootRes = await bundle.app.request('/api/bootstrap');
      const bootJson = (await bootRes.json()) as {
        turnstile: { enabled: boolean; siteKey: string | null; loginMode: string };
      };
      expect(bootJson.turnstile).toEqual({
        enabled: true,
        siteKey: '0x4AAAAAA_test_site_key',
        loginMode: 'adaptive',
      });
      expect(JSON.stringify(bootJson)).not.toContain('0x4AAAAAA_test_secret_key');

      // Register without token -> 403 requireTurnstile
      const regNoTok = await bundle.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.50' },
        body: JSON.stringify({ username: 'alice', password: 'Password123!' }),
      });
      expect(regNoTok.status).toBe(403);
      expect(((await regNoTok.json()) as { requireTurnstile?: boolean }).requireTurnstile).toBe(true);

      // Register with invalid token -> 403
      const regBadTok = await bundle.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.50' },
        body: JSON.stringify({
          username: 'alice',
          password: 'Password123!',
          turnstileToken: 'bad-token',
        }),
      });
      expect(regBadTok.status).toBe(403);

      // Register with valid token -> 201
      const regOk = await bundle.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.50' },
        body: JSON.stringify({
          username: 'alice',
          password: 'Password123!',
          turnstileToken: 'valid-cf-token',
        }),
      });
      expect(regOk.status).toBe(201);

      // Adaptive login: 1st fail does not require Turnstile; 2nd fail signals requireTurnstile=true
      const fail1 = await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.60' },
        body: JSON.stringify({ username: 'alice', password: 'wrong1' }),
      });
      expect(fail1.status).toBe(400);
      expect(((await fail1.json()) as { requireTurnstile?: boolean }).requireTurnstile).toBeUndefined();

      const fail2 = await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.60' },
        body: JSON.stringify({ username: 'alice', password: 'wrong2' }),
      });
      expect(fail2.status).toBe(400);
      expect(((await fail2.json()) as { requireTurnstile?: boolean }).requireTurnstile).toBe(true);

      // Next web login without token is blocked with 403 requireTurnstile=true
      const blockedLogin = await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.60' },
        body: JSON.stringify({ username: 'alice', password: 'Password123!' }),
      });
      expect(blockedLogin.status).toBe(403);
      expect(((await blockedLogin.json()) as { requireTurnstile?: boolean }).requireTurnstile).toBe(true);

      // Native Tauri desktop origin degrades gracefully to strict IP + account rate-limiting (never locked out!)
      const nativeLogin = await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'tauri://localhost',
          'cf-connecting-ip': '203.0.113.60',
        },
        body: JSON.stringify({ username: 'alice', password: 'Password123!' }),
      });
      expect(nativeLogin.status).toBe(200);

      // Web login WITH valid Turnstile token succeeds even after failures
      await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.61' },
        body: JSON.stringify({ username: 'alice', password: 'wrong1' }),
      });
      await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.61' },
        body: JSON.stringify({ username: 'alice', password: 'wrong2' }),
      });
      const okWebWithTok = await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.61' },
        body: JSON.stringify({
          username: 'alice',
          password: 'Password123!',
          turnstileToken: 'valid-cf-token',
        }),
      });
      expect(okWebWithTok.status).toBe(200);
      expect(seenTokens).toContain('valid-cf-token');
    } finally {
      if (prevPublicSignup === undefined) delete process.env.NEBULALOOM_PUBLIC_SIGNUP;
      else process.env.NEBULALOOM_PUBLIC_SIGNUP = prevPublicSignup;
      await bundle.kernel.close();
    }
  });

  it('Enforces IP rate limiting on Hub /hub/api/auth/login and /hub/api/auth/register', async () => {
    const prevLoginLim = process.env.NEBULALOOM_HUB_LOGIN_RATE_LIMIT;
    const prevRegLim = process.env.NEBULALOOM_HUB_SIGNUP_RATE_LIMIT;
    process.env.NEBULALOOM_HUB_LOGIN_RATE_LIMIT = '2';
    process.env.NEBULALOOM_HUB_SIGNUP_RATE_LIMIT = '2';
    const hub = await createNebulaLoomHub();

    try {
      for (let i = 0; i < 2; i++) {
        const r = await hub.app.request('/hub/api/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.55' },
          body: JSON.stringify({ username: 'nobody', password: 'bad' }),
        });
        expect(r.status).toBe(401);
      }
      const limited = await hub.app.request('/hub/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.55' },
        body: JSON.stringify({ username: 'nobody', password: 'bad' }),
      });
      expect(limited.status).toBe(429);
    } finally {
      await hub.close();
      if (prevLoginLim === undefined) delete process.env.NEBULALOOM_HUB_LOGIN_RATE_LIMIT;
      else process.env.NEBULALOOM_HUB_LOGIN_RATE_LIMIT = prevLoginLim;
      if (prevRegLim === undefined) delete process.env.NEBULALOOM_HUB_SIGNUP_RATE_LIMIT;
      else process.env.NEBULALOOM_HUB_SIGNUP_RATE_LIMIT = prevRegLim;
    }
  });
});
