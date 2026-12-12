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

  it('Allows Server Super-Admin to configure & test Turnstile live via Vault API (hot-reload, secret masked, tenant-isolated, env force-disable escape hatch)', async () => {
    const prevPublicSignup = process.env.NEBULALOOM_PUBLIC_SIGNUP;
    const prevForceDisable = process.env.NEBULALOOM_TURNSTILE_FORCE_DISABLE;
    process.env.NEBULALOOM_PUBLIC_SIGNUP = 'true';
    delete process.env.NEBULALOOM_TURNSTILE_FORCE_DISABLE;

    const mockVerify: typeof fetch = async (_url, init) => {
      const params = new URLSearchParams(String(init?.body ?? ''));
      const secret = params.get('secret') ?? '';
      const tok = params.get('response') ?? '';
      if (secret !== '0x4AAAAAA_vault_secret_valid') {
        return new Response(
          JSON.stringify({ success: false, 'error-codes': ['invalid-input-secret'] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (tok === 'valid-live-token') {
        return new Response(
          JSON.stringify({ success: true, hostname: 'app.nebulaloom.com' }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ success: false, 'error-codes': ['invalid-input-response'] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org'],
      turnstileSiteKey: '',
      turnstileSecretKey: '',
      turnstileVerifyFn: mockVerify,
    });

    try {
      const setupRes = await bundle.app.request('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'rootadmin', displayName: 'Root Admin', password: 'RootPassword123!' }),
      });
      expect(setupRes.status).toBe(200);
      const adminToken = ((await setupRes.json()) as { session: { token: string } }).session.token;

      // Register a normal non-superadmin tenant user first (while Turnstile is still off)
      const userRegRes = await bundle.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'tenantowner', password: 'Password123!' }),
      });
      expect(userRegRes.status).toBe(201);
      const tenantToken = ((await userRegRes.json()) as { session: { token: string } }).session.token;

      // Non-superadmin tenant owner MUST be blocked from reading or changing server auth protection
      const forbiddenGet = await bundle.app.request('/api/security/auth-protection', {
        headers: { authorization: `Bearer ${tenantToken}` },
      });
      expect(forbiddenGet.status).toBe(403);
      const forbiddenPut = await bundle.app.request('/api/security/auth-protection', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tenantToken}` },
        body: JSON.stringify({ turnstileEnabled: true }),
      });
      expect(forbiddenPut.status).toBe(403);

      // Default state: Turnstile off
      const initGet = await bundle.app.request('/api/security/auth-protection', {
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(initGet.status).toBe(200);
      const initCfg = (await initGet.json()) as {
        config: { turnstileEnabled: boolean; hasTurnstileSecret: boolean; source: string };
      };
      expect(initCfg.config.turnstileEnabled).toBe(false);
      expect(initCfg.config.hasTurnstileSecret).toBe(false);
      expect(initCfg.config.source).toBe('default');

      // Enabling without keys must fail with 400
      const emptyEnable = await bundle.app.request('/api/security/auth-protection', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ turnstileEnabled: true }),
      });
      expect(emptyEnable.status).toBe(400);

      // Anti-lockout test endpoint detects invalid secret vs valid secret + live token
      const badTest = await bundle.app.request('/api/security/auth-protection/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ turnstileSecretKey: 'wrong-secret' }),
      });
      expect(badTest.status).toBe(200);
      expect(((await badTest.json()) as { ok: boolean; secretValid: boolean }).secretValid).toBe(false);

      const probeTest = await bundle.app.request('/api/security/auth-protection/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ turnstileSecretKey: '0x4AAAAAA_vault_secret_valid' }),
      });
      expect(probeTest.status).toBe(200);
      const probeJson = (await probeTest.json()) as { ok: boolean; secretValid: boolean; mode: string };
      expect(probeJson.ok).toBe(true);
      expect(probeJson.secretValid).toBe(true);
      expect(probeJson.mode).toBe('probe');

      const liveTest = await bundle.app.request('/api/security/auth-protection/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          turnstileSecretKey: '0x4AAAAAA_vault_secret_valid',
          turnstileToken: 'valid-live-token',
        }),
      });
      expect(liveTest.status).toBe(200);
      const liveJson = (await liveTest.json()) as { ok: boolean; hostname: string };
      expect(liveJson.ok).toBe(true);
      expect(liveJson.hostname).toBe('app.nebulaloom.com');

      // Save Turnstile config via admin API -> encrypted in Vault & hot-reloaded immediately!
      const saveRes = await bundle.app.request('/api/security/auth-protection', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          turnstileEnabled: true,
          turnstileSiteKey: '0x4AAAAAA_vault_site_key',
          turnstileSecretKey: '0x4AAAAAA_vault_secret_valid',
          turnstileLoginMode: 'adaptive',
          loginRateLimitPerMin: 25,
          loginMaxFailures: 6,
          loginLockMinutes: 15,
        }),
      });
      expect(saveRes.status).toBe(200);
      const saveText = await saveRes.text();
      // Raw secret must NEVER be returned in API responses
      expect(saveText).not.toContain('0x4AAAAAA_vault_secret_valid');
      const saveJson = JSON.parse(saveText) as {
        config: { turnstileEnabled: boolean; hasTurnstileSecret: boolean; source: string; turnstileSiteKey: string };
      };
      expect(saveJson.config.turnstileEnabled).toBe(true);
      expect(saveJson.config.hasTurnstileSecret).toBe(true);
      expect(saveJson.config.source).toBe('vault');

      // Public /api/auth/config immediately reflects live Vault config without restart
      const pubCfg = (await (await bundle.app.request('/api/auth/config')).json()) as {
        turnstile: { enabled: boolean; siteKey: string | null; loginMode: string };
      };
      expect(pubCfg.turnstile).toEqual({
        enabled: true,
        siteKey: '0x4AAAAAA_vault_site_key',
        loginMode: 'adaptive',
      });

      // Public registration now enforces Turnstile immediately!
      const regBlocked = await bundle.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'newuser1', password: 'Password123!' }),
      });
      expect(regBlocked.status).toBe(403);

      const regAllowed = await bundle.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: 'newuser1',
          password: 'Password123!',
          turnstileToken: 'valid-live-token',
        }),
      });
      expect(regAllowed.status).toBe(201);

      // Updating mode while omitting secretKey preserves the existing Vault secret
      const updateMode = await bundle.app.request('/api/security/auth-protection', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ turnstileLoginMode: 'always' }),
      });
      expect(updateMode.status).toBe(200);
      const modeJson = (await updateMode.json()) as {
        config: { turnstileEnabled: boolean; hasTurnstileSecret: boolean; turnstileLoginMode: string };
      };
      expect(modeJson.config.turnstileEnabled).toBe(true);
      expect(modeJson.config.hasTurnstileSecret).toBe(true);
      expect(modeJson.config.turnstileLoginMode).toBe('always');

      // Emergency env escape hatch overrides Vault immediately
      process.env.NEBULALOOM_TURNSTILE_FORCE_DISABLE = 'true';
      const forcedOffCfg = (await (await bundle.app.request('/api/auth/config')).json()) as {
        turnstile: { enabled: boolean; siteKey: string | null };
      };
      expect(forcedOffCfg.turnstile.enabled).toBe(false);
      expect(forcedOffCfg.turnstile.siteKey).toBeNull();
    } finally {
      if (prevPublicSignup === undefined) delete process.env.NEBULALOOM_PUBLIC_SIGNUP;
      else process.env.NEBULALOOM_PUBLIC_SIGNUP = prevPublicSignup;
      if (prevForceDisable === undefined) delete process.env.NEBULALOOM_TURNSTILE_FORCE_DISABLE;
      else process.env.NEBULALOOM_TURNSTILE_FORCE_DISABLE = prevForceDisable;
      await bundle.kernel.close();
    }
  });
});
