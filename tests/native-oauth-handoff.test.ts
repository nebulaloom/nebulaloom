import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { SecretVault } from '@nebulaloom/security';
import { createNebulaLoomServer } from '@nebulaloom/server';
import {
  nativeOAuthCoordinator,
  parseManualNativeOAuthInput,
  parseNativeOAuthCallbackUrl,
  validateNativeAuthorizeUrl,
} from '../apps/web/src/lib/native-oauth';
import {
  getActiveServerId,
  getActiveServerToken,
  saveServerProfile,
  setActiveServerId,
} from '../apps/web/src/lib/server-connection';

function sha256Base64Url(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('base64url');
}

function makePkce() {
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = sha256Base64Url(codeVerifier);
  return { codeVerifier, codeChallenge };
}

function parseAllSetCookies(res: Response): Record<string, string> {
  const raw = res.headers.get('set-cookie') ?? '';
  const out: Record<string, string> = {};
  const matches = raw.matchAll(/(?:^|,\s*)([A-Za-z0-9_-]+)=([^;]+)/g);
  for (const m of matches) {
    if (m[1] && m[2] !== undefined) {
      out[m[1]] = m[2];
    }
  }
  return out;
}

function buildCookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .filter(([, v]) => Boolean(v))
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function extractReturnUrlFromBridgeHtml(html: string): string {
  const m = html.match(/id="returnBtn"[^>]*href="([^"]+)"/);
  if (!m?.[1]) return '';
  return m[1]
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function createMockOAuthFetch(counters?: { tokenCalls: number }): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      if (counters) counters.tokenCalls += 1;
      return new Response(JSON.stringify({ access_token: 'mock-google-access-token' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.startsWith('https://www.googleapis.com/oauth2/v3/userinfo')) {
      return new Response(
        JSON.stringify({
          sub: 'google-sub-native-001',
          email: 'native.google@example.com',
          email_verified: true,
          name: 'Native Google User',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url.startsWith('https://github.com/login/oauth/access_token')) {
      if (counters) counters.tokenCalls += 1;
      return new Response(JSON.stringify({ access_token: 'mock-gh-access-token' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url === 'https://api.github.com/user') {
      return new Response(
        JSON.stringify({
          id: 998877,
          login: 'nativegh',
          name: 'Native GitHub User',
          email: 'native.github@example.com',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url === 'https://api.github.com/user/emails') {
      return new Response(
        JSON.stringify([{ email: 'native.github@example.com', primary: true, verified: true }]),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;
}

describe('Native Client OAuth Handoff (v2.10.1 Full Security, Concurrency & Coordinator Matrix)', () => {
  const setupServerWithOAuth = async (counters?: { tokenCalls: number }) => {
    const prevEnv = {
      NEBULALOOM_PUBLIC_SIGNUP: process.env.NEBULALOOM_PUBLIC_SIGNUP,
      NEBULALOOM_DEPLOYMENT_MODE: process.env.NEBULALOOM_DEPLOYMENT_MODE,
      NEBULALOOM_OAUTH_GOOGLE_CLIENT_ID: process.env.NEBULALOOM_OAUTH_GOOGLE_CLIENT_ID,
      NEBULALOOM_OAUTH_GOOGLE_CLIENT_SECRET: process.env.NEBULALOOM_OAUTH_GOOGLE_CLIENT_SECRET,
      NEBULALOOM_OAUTH_GITHUB_CLIENT_ID: process.env.NEBULALOOM_OAUTH_GITHUB_CLIENT_ID,
      NEBULALOOM_OAUTH_GITHUB_CLIENT_SECRET: process.env.NEBULALOOM_OAUTH_GITHUB_CLIENT_SECRET,
    };
    process.env.NEBULALOOM_PUBLIC_SIGNUP = 'true';
    process.env.NEBULALOOM_DEPLOYMENT_MODE = 'cloud-multi-tenant';
    process.env.NEBULALOOM_OAUTH_GOOGLE_CLIENT_ID = 'google-client-id-test';
    process.env.NEBULALOOM_OAUTH_GOOGLE_CLIENT_SECRET = 'google-client-secret-test';
    process.env.NEBULALOOM_OAUTH_GITHUB_CLIENT_ID = 'github-client-id-test';
    process.env.NEBULALOOM_OAUTH_GITHUB_CLIENT_SECRET = 'github-client-secret-test';

    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im'],
      oauthFetchFn: createMockOAuthFetch(counters),
    });

    await bundle.app.request('/api/auth/setup-admin', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'admin',
        displayName: 'Platform Admin',
        password: 'SuperSecretAdmin123!',
      }),
    });

    const cleanup = async () => {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    };

    return { bundle, cleanup };
  };

  it('1. P0-02 + T01: Atomic pending->processing ownership, deferred session minting (0 orphan users before exchange), strict nonce CSP, and 10-way concurrent exchange race', async () => {
    const counters = { tokenCalls: 0 };
    const { bundle, cleanup } = await setupServerWithOAuth(counters);
    try {
      const { codeVerifier, codeChallenge } = makePkce();

      // Verify CORS preflight for all native WebView origins
      for (const origin of [
        'tauri://localhost',
        'http://tauri.localhost',
        'https://tauri.localhost',
        'capacitor://localhost',
        'https://localhost',
      ]) {
        const pre = await bundle.app.request('/api/auth/oauth/native/init', {
          method: 'OPTIONS',
          headers: {
            origin,
            'access-control-request-method': 'POST',
            'access-control-request-headers': 'content-type,x-nebulaloom-client',
          },
        });
        expect(pre.status).toBe(204);
        expect(pre.headers.get('access-control-allow-origin')).toBe(origin);
      }

      // Verify /api/bootstrap advertises { google: true, github: true, nativeHandoff: true }
      const preBoot = await bundle.app.request('/api/bootstrap', {
        headers: { origin: 'tauri://localhost' },
      });
      expect(preBoot.status).toBe(200);
      const preBootJson = (await preBoot.json()) as {
        oauthProviders?: { google: boolean; github: boolean; nativeHandoff?: boolean };
      };
      expect(preBootJson.oauthProviders).toEqual({
        google: true,
        github: true,
        nativeHandoff: true,
      });

      // Init desktop loopback handoff
      const initRes = await bundle.app.request('/api/auth/oauth/native/init', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'tauri://localhost',
          host: 'app.nebulaloom.com',
          'x-forwarded-proto': 'https',
        },
        body: JSON.stringify({
          provider: 'google',
          codeChallenge,
          returnMode: 'loopback',
          loopbackPort: 54321,
          orgName: 'Desktop Team',
          createOrg: true,
        }),
      });
      expect(initRes.status).toBe(200);
      const initJson = (await initRes.json()) as {
        ok: boolean;
        handoffId: string;
        authorizeUrl: string;
        expiresInSec: number;
        exchangeWindowSec: number;
      };
      expect(initJson.ok).toBe(true);
      expect(initJson.exchangeWindowSec).toBe(120);
      expect(
        validateNativeAuthorizeUrl(
          initJson.authorizeUrl,
          'https://app.nebulaloom.com',
          'google',
          initJson.handoffId
        )
      ).toBe(initJson.authorizeUrl);

      const authUrl = new URL(initJson.authorizeUrl);
      const startRes = await bundle.app.request(authUrl.pathname + authUrl.search, {
        headers: { host: 'app.nebulaloom.com', 'x-forwarded-proto': 'https' },
      });
      expect(startRes.status).toBe(302);
      const googleRedirect = new URL(startRes.headers.get('location') || '');
      const state = googleRedirect.searchParams.get('state') || '';
      const cookies = parseAllSetCookies(startRes);
      const cookieHeader = buildCookieHeader(cookies);
      expect(cookieHeader).toContain('nebulaloom_oauth_state_');

      // T01: 5 concurrent duplicate callbacks on the SAME handoff -> strictly ONE claims pending->processing!
      const cbRace = await Promise.all(
        Array.from({ length: 5 }, () =>
          bundle.app.request(
            `/api/auth/oauth/google/callback?code=google-auth-code-123&state=${encodeURIComponent(state)}`,
            {
              headers: {
                host: 'app.nebulaloom.com',
                'x-forwarded-proto': 'https',
                cookie: cookieHeader,
              },
            }
          )
        )
      );
      const cbHtmls = await Promise.all(cbRace.map((r) => r.text()));
      const successBridges = cbHtmls.filter((h) => Boolean(extractReturnUrlFromBridgeHtml(h)));
      expect(successBridges).toHaveLength(1);
      // External Google token endpoint called STRICTLY ONCE!
      expect(counters.tokenCalls).toBe(1);

      const winnerIdx = cbHtmls.findIndex((h) => Boolean(extractReturnUrlFromBridgeHtml(h)));
      const winnerRes = cbRace[winnerIdx]!;
      const bridgeHtml = cbHtmls[winnerIdx]!;

      // P1-04 + P2-03: No meta refresh, strict nonce CSP with exact loopback connect-src, no web session cookie
      expect(bridgeHtml).not.toContain('http-equiv="refresh"');
      expect(parseAllSetCookies(winnerRes).nebulaloom_session).toBeUndefined();
      const csp = winnerRes.headers.get('content-security-policy') || '';
      expect(csp).toContain("default-src 'none'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain('connect-src http://127.0.0.1:54321');
      expect(csp).toMatch(/script-src 'nonce-[A-Za-z0-9+/=]+'/);

      const returnUrl = extractReturnUrlFromBridgeHtml(bridgeHtml);
      const parsedCb = parseNativeOAuthCallbackUrl(returnUrl);
      expect(parsedCb?.handoff).toBe(initJson.handoffId);
      expect(parsedCb?.code).toBeTruthy();

      // P0-02 + P2-02: Verify ZERO orphan account/org was created BEFORE PKCE /exchange completes,
      // and plaintext PII columns (user_label, invite_code, org_name) were wiped upon ready transition!
      const usersBefore = await bundle.kernel.db.coreQuery<{ email: string }>(
        `SELECT email FROM plugin_official_auth_org.users WHERE email = 'native.google@example.com'`
      ).catch(() => []);
      expect(usersBefore).toHaveLength(0);
      const readyRow = await bundle.kernel.db.coreQuery<{
        user_label: string | null;
        invite_code: string | null;
        org_name: string | null;
        encrypted_token: string | null;
      }>(
        `SELECT user_label, invite_code, org_name, encrypted_token FROM core_oauth_native_handoffs WHERE handoff_id = $1`,
        [initJson.handoffId]
      );
      expect(readyRow[0]?.user_label).toBeNull();
      expect(readyRow[0]?.invite_code).toBeNull();
      expect(readyRow[0]?.org_name).toBeNull();
      expect(readyRow[0]?.encrypted_token?.startsWith('v2.')).toBe(true);

      // 10-way concurrent atomic /exchange race -> strictly 1 succeeds, 9 fail
      const raceResults = await Promise.all(
        Array.from({ length: 10 }, () =>
          bundle.app.request('/api/auth/oauth/native/exchange', {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: 'tauri://localhost' },
            body: JSON.stringify({
              handoffId: initJson.handoffId,
              code: parsedCb!.code,
              codeVerifier,
            }),
          })
        )
      );
      const winners = raceResults.filter((r) => r.status === 200);
      const losers = raceResults.filter((r) => r.status === 400);
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(9);

      const exJson = (await winners[0]!.json()) as {
        ok: boolean;
        provider: string;
        session: { token: string };
      };
      expect(exJson.ok).toBe(true);
      expect(exJson.provider).toBe('google');
      expect(exJson.session.token).toBeTruthy();

      // Exchanged token works cleanly on /api/bootstrap
      const authedBoot = await bundle.app.request('/api/bootstrap', {
        headers: {
          origin: 'tauri://localhost',
          authorization: `Bearer ${exJson.session.token}`,
        },
      });
      expect(authedBoot.status).toBe(200);
      const authedJson = (await authedBoot.json()) as {
        principal: { email?: string; displayName?: string } | null;
      };
      expect(authedJson.principal?.email).toBe('native.google@example.com');
      expect(authedJson.principal?.displayName).toBe('Native Google User');
    } finally {
      await cleanup();
    }
  });

  it('2. P1-02 + T12 + T14: Isolated per-attempt CSRF cookies, unverified callback never mutates handoff, mobile deeplink + Web OAuth regression', async () => {
    const { bundle, cleanup } = await setupServerWithOAuth();
    try {
      const pkce1 = makePkce();
      const init1 = await bundle.app.request('/api/auth/oauth/native/init', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'capacitor://localhost',
          host: 'app.nebulaloom.com',
          'x-forwarded-proto': 'https',
        },
        body: JSON.stringify({
          provider: 'github',
          codeChallenge: pkce1.codeChallenge,
          returnMode: 'deeplink',
        }),
      });
      const { handoffId: h1, authorizeUrl: url1 } = (await init1.json()) as {
        handoffId: string;
        authorizeUrl: string;
      };

      // Open browser TWICE for the same handoff (simulating "Reopen Browser") -> distinct per-attempt CSRF cookies!
      const s1 = await bundle.app.request(new URL(url1).pathname + new URL(url1).search, {
        headers: { host: 'app.nebulaloom.com', 'x-forwarded-proto': 'https' },
      });
      const state1 = new URL(s1.headers.get('location') || '').searchParams.get('state') || '';
      const cookies1 = parseAllSetCookies(s1);

      const s2 = await bundle.app.request(new URL(url1).pathname + new URL(url1).search, {
        headers: { host: 'app.nebulaloom.com', 'x-forwarded-proto': 'https' },
      });
      const state2 = new URL(s2.headers.get('location') || '').searchParams.get('state') || '';
      const cookies2 = parseAllSetCookies(s2);

      // T12: Unverified callback (missing CSRF cookie) with error=access_denied MUST NOT delete pending handoff!
      const forgedErr = await bundle.app.request(
        `/api/auth/oauth/github/callback?error=access_denied&state=${encodeURIComponent(state1)}`,
        { headers: { host: 'app.nebulaloom.com', 'x-forwarded-proto': 'https' } }
      );
      expect(forgedErr.status).toBe(200);
      expect(await forgedErr.text()).toContain('浏览器安全校验未通过');

      // P1-01: Verified cancel from OLD tab (attempt 1) MUST NOT kill newer active attempt 2!
      const staleTabCancel = await bundle.app.request(
        `/api/auth/oauth/github/callback?error=access_denied&state=${encodeURIComponent(state1)}`,
        {
          headers: {
            host: 'app.nebulaloom.com',
            'x-forwarded-proto': 'https',
            cookie: buildCookieHeader(cookies1),
          },
        }
      );
      expect(staleTabCancel.status).toBe(200);
      expect(await staleTabCancel.text()).toContain('旧授权窗口已失效');

      // Legitimate attempt 2 with combined cookies still succeeds!
      const combinedCookies = buildCookieHeader({ ...cookies1, ...cookies2 });
      const cb2 = await bundle.app.request(
        `/api/auth/oauth/github/callback?code=gh-code-123&state=${encodeURIComponent(state2)}`,
        {
          headers: {
            host: 'app.nebulaloom.com',
            'x-forwarded-proto': 'https',
            cookie: combinedCookies,
          },
        }
      );
      expect(cb2.status).toBe(200);
      const html2 = await cb2.text();
      const deepLink = extractReturnUrlFromBridgeHtml(html2);
      expect(deepLink.startsWith('nebulaloom://oauth/callback?')).toBe(true);
      expect(cb2.headers.get('content-security-policy')).toContain("connect-src 'none'");
      const parsed = parseNativeOAuthCallbackUrl(deepLink)!;
      expect(parsed.handoff).toBe(h1);

      const ex2 = await bundle.app.request('/api/auth/oauth/native/exchange', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'capacitor://localhost' },
        body: JSON.stringify({ handoffId: h1, code: parsed.code, codeVerifier: pkce1.codeVerifier }),
      });
      expect(ex2.status).toBe(200);

      // Regular Web OAuth unchanged (302 to / with session cookie, blocks cross-origin returnTo)
      const webStart = await bundle.app.request('/api/auth/oauth/google?returnTo=//evil.com/pwn', {
        headers: { host: 'app.nebulaloom.com', 'x-forwarded-proto': 'https' },
      });
      expect(webStart.status).toBe(302);
      const webState = new URL(webStart.headers.get('location') || '').searchParams.get('state') || '';
      const webCookies = parseAllSetCookies(webStart);
      const webCb = await bundle.app.request(
        `/api/auth/oauth/google/callback?code=web-code&state=${encodeURIComponent(webState)}`,
        {
          headers: {
            host: 'app.nebulaloom.com',
            'x-forwarded-proto': 'https',
            cookie: buildCookieHeader(webCookies),
          },
        }
      );
      expect(webCb.status).toBe(302);
      expect(webCb.headers.get('location')).toBe('/');
      expect(parseAllSetCookies(webCb).nebulaloom_session).toBeTruthy();
    } finally {
      await cleanup();
    }
  });

  it('3. Strict validation, XSS escaping in error return-to-app, cancel auth, and 5-attempt lockout', async () => {
    const { bundle, cleanup } = await setupServerWithOAuth();
    try {
      const { codeChallenge } = makePkce();

      // Rejects non-43-char codeChallenge, invalid returnMode, invalid port
      expect(
        (
          await bundle.app.request('/api/auth/oauth/native/init', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ provider: 'google', codeChallenge: 'short', returnMode: 'deeplink' }),
          })
        ).status
      ).toBe(400);
      expect(
        (
          await bundle.app.request('/api/auth/oauth/native/init', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ provider: 'google', codeChallenge, returnMode: 'https://evil.com' }),
          })
        ).status
      ).toBe(400);
      expect(
        (
          await bundle.app.request('/api/auth/oauth/native/init', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ provider: 'google', codeChallenge, returnMode: 'loopback', loopbackPort: 80 }),
          })
        ).status
      ).toBe(400);

      // T14: Verified cancel callback with XSS payload returns safely escaped bridge page to App
      const pkceErr = makePkce();
      const initErr = await bundle.app.request('/api/auth/oauth/native/init', {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: 'app.nebulaloom.com', 'x-forwarded-proto': 'https' },
        body: JSON.stringify({
          provider: 'google',
          codeChallenge: pkceErr.codeChallenge,
          returnMode: 'loopback',
          loopbackPort: 51234,
        }),
      });
      const { authorizeUrl: errAuthUrl, handoffId: errHandoffId } = (await initErr.json()) as {
        authorizeUrl: string;
        handoffId: string;
      };
      const startErr = await bundle.app.request(new URL(errAuthUrl).pathname + new URL(errAuthUrl).search, {
        headers: { host: 'app.nebulaloom.com', 'x-forwarded-proto': 'https' },
      });
      const errState = new URL(startErr.headers.get('location') || '').searchParams.get('state') || '';
      const errCookies = parseAllSetCookies(startErr);

      const xssErr = '</script><img src=x onerror=alert(1)>';
      const cbErr = await bundle.app.request(
        `/api/auth/oauth/google/callback?error=${encodeURIComponent(xssErr)}&state=${encodeURIComponent(errState)}`,
        {
          headers: {
            host: 'app.nebulaloom.com',
            'x-forwarded-proto': 'https',
            cookie: buildCookieHeader(errCookies),
          },
        }
      );
      expect(cbErr.status).toBe(200);
      const errHtml = await cbErr.text();
      expect(errHtml).not.toContain('</script><img');
      const errReturnUrl = extractReturnUrlFromBridgeHtml(errHtml);
      expect(parseNativeOAuthCallbackUrl(errReturnUrl)?.handoff).toBe(errHandoffId);
      expect(parseNativeOAuthCallbackUrl(errReturnUrl)?.error).toContain('授权已取消或失败');

      // 5 failed exchange attempts permanently burn handoff
      const pkceLock = makePkce();
      const initLock = await bundle.app.request('/api/auth/oauth/native/init', {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: 'app.nebulaloom.com', 'x-forwarded-proto': 'https' },
        body: JSON.stringify({
          provider: 'google',
          codeChallenge: pkceLock.codeChallenge,
          returnMode: 'deeplink',
        }),
      });
      const { authorizeUrl: lockUrl, handoffId: lockId } = (await initLock.json()) as {
        authorizeUrl: string;
        handoffId: string;
      };
      // Unauthorized cancel must NOT remove pending handoff
      await bundle.app.request('/api/auth/oauth/native/cancel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ handoffId: lockId, codeVerifier: randomBytes(32).toString('base64url') }),
      });

      const startLock = await bundle.app.request(new URL(lockUrl).pathname + new URL(lockUrl).search, {
        headers: { host: 'app.nebulaloom.com', 'x-forwarded-proto': 'https' },
      });
      const lockState = new URL(startLock.headers.get('location') || '').searchParams.get('state') || '';
      const lockCookies = parseAllSetCookies(startLock);
      const cbLock = await bundle.app.request(
        `/api/auth/oauth/google/callback?code=ok&state=${encodeURIComponent(lockState)}`,
        {
          headers: {
            host: 'app.nebulaloom.com',
            'x-forwarded-proto': 'https',
            cookie: buildCookieHeader(lockCookies),
          },
        }
      );
      const validCode = parseNativeOAuthCallbackUrl(extractReturnUrlFromBridgeHtml(await cbLock.text()))!.code!;

      for (let i = 0; i < 5; i += 1) {
        const bad = await bundle.app.request('/api/auth/oauth/native/exchange', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            handoffId: lockId,
            code: randomBytes(32).toString('base64url'),
            codeVerifier: pkceLock.codeVerifier,
          }),
        });
        expect(bad.status).toBe(400);
      }
      const burned = await bundle.app.request('/api/auth/oauth/native/exchange', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          handoffId: lockId,
          code: validCode,
          codeVerifier: pkceLock.codeVerifier,
        }),
      });
      expect(burned.status).toBe(400);
    } finally {
      await cleanup();
    }
  });

  it('4. P0-01 + T02/T03/T05/T06/T09/T10: NativeOAuthCoordinator lifecycle — server switch isolation, cancel abort, single-commit dedupe, browser open failure cleanup, and 5xx/429 retry recovery', async () => {
    // Minimal simulated native mobile window environment
    const store = new Map<string, string>();
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const prevFetch = globalThis.fetch;

    let browserOpenShouldFail = false;
    let openedUrls: string[] = [];
    let ackedUrls: string[] = [];
    let mobileCancelCount = 0;
    const mockWindow = {
      location: { protocol: 'capacitor:', hostname: 'localhost', href: 'capacitor://localhost/' },
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'ios',
        Plugins: {
          NebulaLoomAuth: {
            openExternalBrowser: async ({ url }: { url: string }) => {
              if (browserOpenShouldFail) throw new Error('Simulated browser launch failure');
              openedUrls.push(url);
              return { opened: true };
            },
            cancelExternalBrowser: async () => {
              mobileCancelCount += 1;
              return { ok: true };
            },
            peekPendingCallbackUrl: async () => ({ url: null }),
            ackPendingCallbackUrl: async ({ url }: { url: string }) => {
              ackedUrls.push(url);
              return { ok: true };
            },
          },
        },
      },
    };
    (globalThis as Record<string, unknown>).window = mockWindow;

    try {
      const serverA = saveServerProfile({ name: 'Official Cloud', url: 'https://app.nebulaloom.com' });
      const serverB = saveServerProfile({ name: 'Self-Host', url: 'https://openloom.tytalk.cn' });
      setActiveServerId(serverA.id);

      let resolveExchange: ((r: Response) => void) | null = null;
      let exchangeStartedResolve!: () => void;
      const exchangeStarted = new Promise<void>((r) => {
        exchangeStartedResolve = r;
      });
      let resolveSlowInit: ((r: Response) => void) | null = null;
      let initStartedResolve!: () => void;
      const initStarted = new Promise<void>((r) => {
        initStartedResolve = r;
      });
      let slowInitMode = false;
      let exchangeAttempts = 0;
      let exchangeMode: 'slow' | '503_retryable_then_ok' | '500_consumed' | 'ok' = 'slow';
      let currentHandoff = 'handoff_tx_aaaaaaaaaaaaaaaa1111';
      const validCode = 'code_valid_bbbbbbbbbbbbbbbbbbbbbbbbbbbb1111';

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.endsWith('/api/auth/oauth/native/init')) {
          if (slowInitMode) {
            return await new Promise<Response>((resolve) => {
              resolveSlowInit = resolve;
              initStartedResolve();
            });
          }
          return new Response(
            JSON.stringify({
              ok: true,
              handoffId: currentHandoff,
              authorizeUrl: `https://app.nebulaloom.com/api/auth/oauth/google?handoff=${currentHandoff}`,
              expiresInSec: 600,
              exchangeWindowSec: 120,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (u.endsWith('/api/auth/oauth/native/cancel')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (u.endsWith('/api/auth/oauth/native/exchange')) {
          exchangeAttempts += 1;
          if (exchangeMode === 'slow') {
            return await new Promise<Response>((resolve) => {
              resolveExchange = resolve;
              exchangeStartedResolve();
            });
          }
          if (exchangeMode === '503_retryable_then_ok' && exchangeAttempts === 1) {
            return new Response(
              JSON.stringify({ error: 'Temporary 503', retryable: true, consumed: false }),
              { status: 503 }
            );
          }
          if (exchangeMode === '500_consumed') {
            return new Response(
              JSON.stringify({ error: 'IdP error after consume', retryable: false, consumed: true }),
              { status: 500 }
            );
          }
          return new Response(
            JSON.stringify({
              ok: true,
              provider: 'google',
              session: { token: `tok_${currentHandoff}` },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response('Not Found', { status: 404 });
      }) as typeof fetch;

      let authSuccessCount = 0;
      const unsub = nativeOAuthCoordinator.subscribeAuthSuccess(() => {
        authSuccessCount += 1;
      });

      // P0-01: Cancel during initializing phase MUST prevent stale init response from activating or opening browser!
      slowInitMode = true;
      const slowInitPromise = nativeOAuthCoordinator.start({ provider: 'google' });
      await initStarted;
      nativeOAuthCoordinator.invalidate('cancelled');
      resolveSlowInit!(
        new Response(
          JSON.stringify({
            ok: true,
            handoffId: 'handoff_stale_init_000000000',
            authorizeUrl: 'https://app.nebulaloom.com/api/auth/oauth/google?handoff=handoff_stale_init_000000000',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );
      await slowInitPromise;
      expect(nativeOAuthCoordinator.getSnapshot().pending).toBeNull();
      expect(openedUrls).toHaveLength(0);
      expect(mobileCancelCount).toBeGreaterThanOrEqual(1);
      slowInitMode = false;

      // T03: Switch server mid-exchange -> MUST NOT switch back to Server A or write token!
      await nativeOAuthCoordinator.start({ provider: 'google' });
      // Public snapshot MUST omit codeVerifier (P2-02)
      expect('codeVerifier' in (nativeOAuthCoordinator.getSnapshot().pending ?? {})).toBe(false);
      expect(openedUrls).toHaveLength(1);
      const slowPromise = nativeOAuthCoordinator.handleCallback({
        handoff: currentHandoff,
        code: validCode,
        sourceMode: 'deeplink',
        rawUrl: `nebulaloom://oauth/callback?handoff=${currentHandoff}&code=${validCode}`,
      });
      await exchangeStarted;
      setActiveServerId(serverB.id);
      nativeOAuthCoordinator.invalidate('server_changed');
      resolveExchange!(
        new Response(
          JSON.stringify({ ok: true, provider: 'google', session: { token: 'stale_tok_A' } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );
      await slowPromise;
      expect(getActiveServerId()).toBe(serverB.id);
      expect(getActiveServerToken()).toBeNull();
      expect(authSuccessCount).toBe(0);

      // T09: Browser open failure cleans up transaction and sets browser_open_failed
      setActiveServerId(serverA.id);
      currentHandoff = 'handoff_tx_browserfail_22222222';
      browserOpenShouldFail = true;
      await nativeOAuthCoordinator.start({ provider: 'google' });
      expect(nativeOAuthCoordinator.getSnapshot().failureKind).toBe('browser_open_failed');
      expect(nativeOAuthCoordinator.getSnapshot().pending).toBeNull();
      browserOpenShouldFail = false;

      // P0-02 Scheme B: Consumed 500 error MUST set delivery_unknown & canRetryExchange=false (never lie retry works!)
      currentHandoff = 'handoff_tx_consumed_4444444444';
      exchangeAttempts = 0;
      exchangeMode = '500_consumed';
      ackedUrls = [];
      await nativeOAuthCoordinator.start({ provider: 'google' });
      const consumedUrl = `nebulaloom://oauth/callback?handoff=${currentHandoff}&code=${validCode}`;
      await nativeOAuthCoordinator.handleCallback({
        handoff: currentHandoff,
        code: validCode,
        sourceMode: 'deeplink',
        rawUrl: consumedUrl,
      });
      expect(nativeOAuthCoordinator.getSnapshot().failureKind).toBe('delivery_unknown');
      expect(nativeOAuthCoordinator.getSnapshot().canRetryExchange).toBe(false);
      expect(ackedUrls).toEqual([consumedUrl]);

      // T10 + P1-04 (delayed ACK) + T05/T06: Proven-unconsumed 503 preserves native callback (NO premature ACK),
      // then concurrent retry + manual paste commits STRICTLY ONCE and ACKs AFTER token save!
      currentHandoff = 'handoff_tx_retry_33333333333333';
      exchangeAttempts = 0;
      exchangeMode = '503_retryable_then_ok';
      ackedUrls = [];
      await nativeOAuthCoordinator.start({ provider: 'google' });
      const retryUrl = `nebulaloom://oauth/callback?handoff=${currentHandoff}&code=${validCode}`;
      await nativeOAuthCoordinator.handleCallback({
        handoff: currentHandoff,
        code: validCode,
        sourceMode: 'deeplink',
        rawUrl: retryUrl,
      });
      expect(nativeOAuthCoordinator.getSnapshot().phase).toBe('retryable_error');
      expect(nativeOAuthCoordinator.getSnapshot().canRetryExchange).toBe(true);
      expect(ackedUrls).toHaveLength(0); // Delayed ACK: NOT acked on retryable 503!
      expect(authSuccessCount).toBe(0);

      await Promise.all([
        nativeOAuthCoordinator.retryLastExchange(),
        nativeOAuthCoordinator.submitManualCode(`${currentHandoff}.${validCode}`),
      ]);
      expect(authSuccessCount).toBe(1);
      expect(getActiveServerId()).toBe(serverA.id);
      expect(getActiveServerToken()).toBe(`tok_${currentHandoff}`);
      expect(ackedUrls).toEqual([retryUrl]); // ACKed strictly AFTER token commit!

      unsub();
      nativeOAuthCoordinator.invalidate('other_auth');
    } finally {
      globalThis.fetch = prevFetch;
      if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWindow;
    }
  });

  it('5. P1-06 + P1-07: Strict callback URL & authorizeUrl contracts reject spoofing, duplicate params, extra path segments, and contradictory fields', () => {
    const validH = 'abcdefghijklmnop1234';
    const validC = '1234567890abcdef1234567890abcdef';

    expect(
      parseNativeOAuthCallbackUrl(`nebulaloom://oauth/callback?handoff=${validH}&code=${validC}`)
    ).toMatchObject({ handoff: validH, code: validC, sourceMode: 'deeplink' });

    expect(
      parseNativeOAuthCallbackUrl(`http://127.0.0.1:54321/oauth/callback?handoff=${validH}&error=denied`)
    ).toMatchObject({ handoff: validH, error: 'denied', sourceMode: 'loopback', sourcePort: 54321 });

    // Rejects subpath spoofing, duplicate params, userinfo, contradictory code+error, untrusted origin
    expect(parseNativeOAuthCallbackUrl(`nebulaloom://oauth/callback/evil?handoff=${validH}&code=${validC}`)).toBeNull();
    expect(parseNativeOAuthCallbackUrl(`nebulaloom://oauth/callback?handoff=${validH}&handoff=other&code=${validC}`)).toBeNull();
    expect(parseNativeOAuthCallbackUrl(`nebulaloom://oauth/callback?handoff=${validH}&code=${validC}&error=bad`)).toBeNull();
    expect(parseNativeOAuthCallbackUrl(`http://user:pass@127.0.0.1:54321/oauth/callback?handoff=${validH}&code=${validC}`)).toBeNull();
    expect(parseNativeOAuthCallbackUrl(`https://evil.example.com/oauth/callback?handoff=${validH}&code=${validC}`)).toBeNull();
    expect(parseManualNativeOAuthInput(`${validH}.${validC}`)).toMatchObject({
      handoff: validH,
      code: validC,
      sourceMode: 'manual',
    });

    // Strict authorizeUrl validation
    expect(() =>
      validateNativeAuthorizeUrl(
        `https://evil.com/api/auth/oauth/google?handoff=${validH}`,
        'https://app.nebulaloom.com',
        'google',
        validH
      )
    ).toThrow();
    expect(() =>
      validateNativeAuthorizeUrl(
        `http://app.nebulaloom.com/api/auth/oauth/google?handoff=${validH}`,
        'http://app.nebulaloom.com',
        'google',
        validH
      )
    ).toThrow();
  });

  it('6. R3-01 + R3-02 + R3-05: Multi-replica atomic Vault root key convergence, Vault outage Fail-Closed 503 + recovery without restart, and DB outcome_unknown', async () => {
    const prevOAuthSecret = process.env.NEBULALOOM_OAUTH_SECRET;
    delete process.env.NEBULALOOM_OAUTH_SECRET;
    const prevEnv = {
      NEBULALOOM_PUBLIC_SIGNUP: process.env.NEBULALOOM_PUBLIC_SIGNUP,
      NEBULALOOM_DEPLOYMENT_MODE: process.env.NEBULALOOM_DEPLOYMENT_MODE,
      NEBULALOOM_OAUTH_GOOGLE_CLIENT_ID: process.env.NEBULALOOM_OAUTH_GOOGLE_CLIENT_ID,
      NEBULALOOM_OAUTH_GOOGLE_CLIENT_SECRET: process.env.NEBULALOOM_OAUTH_GOOGLE_CLIENT_SECRET,
    };
    process.env.NEBULALOOM_PUBLIC_SIGNUP = 'true';
    process.env.NEBULALOOM_DEPLOYMENT_MODE = 'cloud-multi-tenant';
    process.env.NEBULALOOM_OAUTH_GOOGLE_CLIENT_ID = 'google-client-id-r3';
    process.env.NEBULALOOM_OAUTH_GOOGLE_CLIENT_SECRET = 'google-client-secret-r3';

    try {
      const sharedMasterKey = 'shared-cluster-master-key-for-r3-tests-123456';
      const mockFetch = createMockOAuthFetch();
      const bundleA = await createNebulaLoomServer({
        vaultMasterKey: sharedMasterKey,
        autoEnablePlugins: ['official.auth-org', 'official.im'],
        oauthFetchFn: mockFetch,
      });
      await bundleA.app.request('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: 'admin',
          displayName: 'Cluster Admin',
          password: 'SuperSecretAdmin123!',
        }),
      });

      // R3-01a: Concurrent SecretVault.getOrCreateSecret across 2 independent vault handles sharing SQL store
      const vault1 = new SecretVault(sharedMasterKey, bundleA.kernel.db.createVaultStore());
      const vault2 = new SecretVault(sharedMasterKey, bundleA.kernel.db.createVaultStore());
      const [sec1, sec2] = await Promise.all([
        vault1.getOrCreateSecret('core', 'r3_concurrent_key_test', () => randomBytes(32).toString('hex')),
        vault2.getOrCreateSecret('core', 'r3_concurrent_key_test', () => randomBytes(32).toString('hex')),
      ]);
      expect(sec1).toBe(sec2);
      expect(sec1.length).toBe(64);

      // R3-01b: Two independent server replicas sharing dbBackend + vaultMasterKey initialize OAuth root concurrently;
      // Replica A signs state -> Replica B verifies state & encrypts handoff -> Fresh restarted Replica C exchanges!
      const bundleB = await createNebulaLoomServer({
        dbBackend: bundleA.kernel.db.backend,
        vaultMasterKey: sharedMasterKey,
        autoEnablePlugins: ['official.auth-org', 'official.im'],
        oauthFetchFn: mockFetch,
      });

      const pkce = makePkce();
      const [initA, initB] = await Promise.all([
        bundleA.app.request('/api/auth/oauth/native/init', {
          method: 'POST',
          headers: { 'content-type': 'application/json', host: 'app.nebulaloom.com', 'x-forwarded-proto': 'https' },
          body: JSON.stringify({
            provider: 'google',
            codeChallenge: pkce.codeChallenge,
            returnMode: 'deeplink',
          }),
        }),
        bundleB.app.request('/api/auth/oauth/native/init', {
          method: 'POST',
          headers: { 'content-type': 'application/json', host: 'app.nebulaloom.com', 'x-forwarded-proto': 'https' },
          body: JSON.stringify({
            provider: 'google',
            codeChallenge: makePkce().codeChallenge,
            returnMode: 'deeplink',
          }),
        }),
      ]);
      expect(initA.status).toBe(200);
      expect(initB.status).toBe(200);

      const initAJson = (await initA.json()) as { handoffId: string; authorizeUrl: string };
      // Replica A signs OAuth state
      const startA = await bundleA.app.request(
        new URL(initAJson.authorizeUrl).pathname + new URL(initAJson.authorizeUrl).search,
        { headers: { host: 'app.nebulaloom.com', 'x-forwarded-proto': 'https' } }
      );
      expect(startA.status).toBe(302);
      const stateFromA = new URL(startA.headers.get('location') || '').searchParams.get('state') || '';
      const cookiesFromA = parseAllSetCookies(startA);

      // Replica B verifies Replica A's state and encrypts the ready handoff
      const cbOnB = await bundleB.app.request(
        `/api/auth/oauth/google/callback?code=cross-replica-code&state=${encodeURIComponent(stateFromA)}`,
        {
          headers: {
            host: 'app.nebulaloom.com',
            'x-forwarded-proto': 'https',
            cookie: buildCookieHeader(cookiesFromA),
          },
        }
      );
      expect(cbOnB.status).toBe(200);
      const cbParsed = parseNativeOAuthCallbackUrl(extractReturnUrlFromBridgeHtml(await cbOnB.text()))!;
      expect(cbParsed.handoff).toBe(initAJson.handoffId);
      expect(cbParsed.code).toBeTruthy();

      // R3-02: Fresh restarted Replica C suffers transient Vault outage BEFORE key cache is populated ->
      // MUST fail closed with HTTP 503 (never cache ephemeral key, never consume handoff!) and recover cleanly!
      const bundleC = await createNebulaLoomServer({
        dbBackend: bundleA.kernel.db.backend,
        vaultMasterKey: sharedMasterKey,
        autoEnablePlugins: ['official.auth-org', 'official.im'],
        oauthFetchFn: mockFetch,
      });
      const origGetOrCreate = bundleC.kernel.vault.getOrCreateSecret.bind(bundleC.kernel.vault);
      let vaultDown = true;
      bundleC.kernel.vault.getOrCreateSecret = async (ns, k, gen) => {
        if (vaultDown) throw new Error('Simulated Vault offline');
        return origGetOrCreate(ns, k, gen);
      };

      const initWhileDown = await bundleC.app.request('/api/auth/oauth/native/init', {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: 'app.nebulaloom.com', 'x-forwarded-proto': 'https' },
        body: JSON.stringify({
          provider: 'google',
          codeChallenge: makePkce().codeChallenge,
          returnMode: 'deeplink',
        }),
      });
      expect(initWhileDown.status).toBe(503);

      const startWhileDown = await bundleC.app.request('/api/auth/oauth/google', {
        headers: { host: 'app.nebulaloom.com', 'x-forwarded-proto': 'https' },
      });
      expect(startWhileDown.status).toBe(503);

      const cbWhileDown = await bundleC.app.request(
        `/api/auth/oauth/google/callback?code=x&state=${encodeURIComponent(stateFromA)}`,
        { headers: { host: 'app.nebulaloom.com', 'x-forwarded-proto': 'https' } }
      );
      expect(cbWhileDown.status).toBe(503);

      const exWhileDown = await bundleC.app.request('/api/auth/oauth/native/exchange', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          handoffId: initAJson.handoffId,
          code: cbParsed.code,
          codeVerifier: pkce.codeVerifier,
        }),
      });
      expect(exWhileDown.status).toBe(503);
      const exDownJson = (await exWhileDown.json()) as { retryable?: boolean; consumed?: boolean };
      expect(exDownJson.retryable).toBe(true);
      expect(exDownJson.consumed).toBe(false);

      // Vault recovers -> SAME Replica C instance (without restart!) now succeeds exchanging Replica B's handoff!
      vaultDown = false;
      const exRecovered = await bundleC.app.request('/api/auth/oauth/native/exchange', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          handoffId: initAJson.handoffId,
          code: cbParsed.code,
          codeVerifier: pkce.codeVerifier,
        }),
      });
      expect(exRecovered.status).toBe(200);
      const exRecJson = (await exRecovered.json()) as { ok: boolean; session: { token: string } };
      expect(exRecJson.ok).toBe(true);
      expect(exRecJson.session.token).toBeTruthy();

      // R3-05: Uncertain DB error during DELETE ... RETURNING MUST return 503 { retryable: false, outcomeUnknown: true }
      // and MUST NEVER falsely claim consumed: false!
      const pkceDbErr = makePkce();
      const origCoreQuery = bundleC.kernel.db.coreQuery.bind(bundleC.kernel.db);
      bundleC.kernel.db.coreQuery = (async <T = Record<string, unknown>>(sql: string, params?: unknown[]) => {
        if (sql.includes('DELETE FROM core_oauth_native_handoffs') && sql.includes('RETURNING provider')) {
          throw new Error('Simulated DB connection drop during DELETE commit');
        }
        return origCoreQuery<T>(sql, params);
      }) as typeof bundleC.kernel.db.coreQuery;

      const exDbUnknown = await bundleC.app.request('/api/auth/oauth/native/exchange', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          handoffId: 'handoff_db_unknown_1234567890',
          code: randomBytes(32).toString('base64url'),
          codeVerifier: pkceDbErr.codeVerifier,
        }),
      });
      bundleC.kernel.db.coreQuery = origCoreQuery;
      expect(exDbUnknown.status).toBe(503);
      const exDbUnknownJson = (await exDbUnknown.json()) as {
        retryable?: boolean;
        consumed?: boolean;
        outcomeUnknown?: boolean;
      };
      expect(exDbUnknownJson.retryable).toBe(false);
      expect(exDbUnknownJson.outcomeUnknown).toBe(true);
      expect(exDbUnknownJson.consumed).not.toBe(false);
    } finally {
      if (prevOAuthSecret === undefined) delete process.env.NEBULALOOM_OAUTH_SECRET;
      else process.env.NEBULALOOM_OAUTH_SECRET = prevOAuthSecret;
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('7. R3-03 + R3-04 + R3-06 + R3-07: Sync final commit immune to hung ACK + server switch, response body read timeout, foreground no-implicit-retry on 503, and 429 Retry-After enforcement', async () => {
    const store = new Map<string, string>();
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const prevDocument = (globalThis as Record<string, unknown>).document;
    const prevFetch = globalThis.fetch;

    const windowListeners = new Map<string, Set<() => void>>();
    const docListeners = new Map<string, Set<() => void>>();
    let bufferedCallbackUrl: string | null = null;
    let resolveHungAck: (() => void) | null = null;
    let ackHungMode = false;

    const mockWindow = {
      location: { protocol: 'capacitor:', hostname: 'localhost', href: 'capacitor://localhost/' },
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
      addEventListener: (ev: string, fn: () => void) => {
        if (!windowListeners.has(ev)) windowListeners.set(ev, new Set());
        windowListeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        windowListeners.get(ev)?.delete(fn);
      },
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => 'ios',
        Plugins: {
          NebulaLoomAuth: {
            openExternalBrowser: async () => ({ opened: true }),
            cancelExternalBrowser: async () => ({ ok: true }),
            peekPendingCallbackUrl: async () => ({ url: bufferedCallbackUrl }),
            ackPendingCallbackUrl: async ({ url }: { url: string }) => {
              if (ackHungMode) {
                await new Promise<void>((r) => {
                  resolveHungAck = r;
                });
              }
              if (bufferedCallbackUrl === url) bufferedCallbackUrl = null;
              return { ok: true };
            },
          },
        },
      },
    };
    const mockDocument = {
      visibilityState: 'visible',
      addEventListener: (ev: string, fn: () => void) => {
        if (!docListeners.has(ev)) docListeners.set(ev, new Set());
        docListeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        docListeners.get(ev)?.delete(fn);
      },
    };
    (globalThis as Record<string, unknown>).window = mockWindow;
    (globalThis as Record<string, unknown>).document = mockDocument;

    // Force fresh native listener registration on this mock window/document
    (nativeOAuthCoordinator as unknown as { nativeListenersBound: boolean }).nativeListenersBound = false;

    try {
      const serverA = saveServerProfile({ name: 'Official Cloud', url: 'https://app.nebulaloom.com' });
      const serverB = saveServerProfile({ name: 'Self-Host', url: 'https://openloom.tytalk.cn' });
      setActiveServerId(serverA.id);

      let currentHandoff = 'handoff_r3_sync_11111111111111';
      const validCode = 'code_r3_valid_2222222222222222222222222222';
      let fetchMode: 'ok' | 'init_body_stall' | 'exchange_body_stall' | '503_then_ok' | '429_then_ok' = 'ok';
      let exchangeAttempts = 0;
      let onBodyStallStarted: (() => void) | null = null;

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.endsWith('/api/auth/oauth/native/init')) {
          if (fetchMode === 'init_body_stall') {
            return {
              ok: true,
              status: 200,
              headers: new Headers({ 'content-type': 'application/json' }),
              text: () => {
                onBodyStallStarted?.();
                return new Promise<string>(() => {});
              },
              body: { cancel: async () => {} },
            } as unknown as Response;
          }
          return new Response(
            JSON.stringify({
              ok: true,
              handoffId: currentHandoff,
              authorizeUrl: `https://app.nebulaloom.com/api/auth/oauth/google?handoff=${currentHandoff}`,
              expiresInSec: 600,
              exchangeWindowSec: 120,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (u.endsWith('/api/auth/oauth/native/cancel')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (u.endsWith('/api/auth/oauth/native/exchange')) {
          exchangeAttempts += 1;
          if (fetchMode === 'exchange_body_stall') {
            return {
              ok: true,
              status: 200,
              headers: new Headers({ 'content-type': 'application/json' }),
              text: () => {
                onBodyStallStarted?.();
                return new Promise<string>(() => {});
              },
              body: { cancel: async () => {} },
            } as unknown as Response;
          }
          if (fetchMode === '503_then_ok' && exchangeAttempts === 1) {
            return new Response(
              JSON.stringify({ error: 'Vault busy', retryable: true, consumed: false }),
              { status: 503, headers: { 'content-type': 'application/json' } }
            );
          }
          if (fetchMode === '429_then_ok' && exchangeAttempts === 1) {
            return new Response(
              JSON.stringify({ error: 'Rate limited', retryable: true, consumed: false }),
              { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '30' } }
            );
          }
          return new Response(
            JSON.stringify({
              ok: true,
              provider: 'google',
              session: { token: `tok_${currentHandoff}` },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response('Not Found', { status: 404 });
      }) as typeof fetch;

      let authSuccessCount = 0;
      const unsub = nativeOAuthCoordinator.subscribeAuthSuccess(() => {
        authSuccessCount += 1;
      });

      // R3-03: Sync final commit completes immediately BEFORE hung native ACK resolves;
      // switching server + later resolving ACK MUST NOT emit late authSuccess or mutate state!
      ackHungMode = true;
      fetchMode = 'ok';
      await nativeOAuthCoordinator.start({ provider: 'google' });
      const cbUrl1 = `nebulaloom://oauth/callback?handoff=${currentHandoff}&code=${validCode}`;
      bufferedCallbackUrl = cbUrl1;
      await nativeOAuthCoordinator.handleCallback({
        handoff: currentHandoff,
        code: validCode,
        sourceMode: 'deeplink',
        rawUrl: cbUrl1,
      });
      expect(authSuccessCount).toBe(1);
      expect(getActiveServerToken()).toBe(`tok_${currentHandoff}`);
      expect(nativeOAuthCoordinator.getSnapshot().phase).toBe('completed');
      expect(resolveHungAck).not.toBeNull();

      // Switch server while old ACK is still pending, then resolve the hung ACK
      setActiveServerId(serverB.id);
      nativeOAuthCoordinator.invalidate('server_changed');
      resolveHungAck!();
      await Promise.resolve();
      await Promise.resolve();
      expect(authSuccessCount).toBe(1);
      expect(getActiveServerId()).toBe(serverB.id);
      expect(nativeOAuthCoordinator.getSnapshot().phase).toBe('idle');
      ackHungMode = false;

      // R3-06: 503 preserves native callback, firing focus + visibilitychange MUST NOT implicitly re-exchange!
      setActiveServerId(serverA.id);
      currentHandoff = 'handoff_r3_503_fg_2222222222222';
      exchangeAttempts = 0;
      fetchMode = '503_then_ok';
      await nativeOAuthCoordinator.start({ provider: 'google' });
      const cbUrl503 = `nebulaloom://oauth/callback?handoff=${currentHandoff}&code=${validCode}`;
      bufferedCallbackUrl = cbUrl503;
      await nativeOAuthCoordinator.handleCallback({
        handoff: currentHandoff,
        code: validCode,
        sourceMode: 'deeplink',
        rawUrl: cbUrl503,
      });
      expect(nativeOAuthCoordinator.getSnapshot().phase).toBe('retryable_error');
      expect(nativeOAuthCoordinator.getSnapshot().canRetryExchange).toBe(true);
      expect(bufferedCallbackUrl).toBe(cbUrl503);
      expect(exchangeAttempts).toBe(1);

      // Fire window focus & document visibilitychange -> MUST NOT trigger implicit re-exchange!
      for (const fn of windowListeners.get('focus') ?? []) fn();
      for (const fn of docListeners.get('visibilitychange') ?? []) fn();
      await Promise.resolve();
      await Promise.resolve();
      expect(exchangeAttempts).toBe(1);
      expect(nativeOAuthCoordinator.getSnapshot().phase).toBe('retryable_error');

      // Explicit user Retry DOES succeed!
      await nativeOAuthCoordinator.retryLastExchange();
      expect(exchangeAttempts).toBe(2);
      expect(authSuccessCount).toBe(2);
      expect(bufferedCallbackUrl).toBeNull();

      // R3-07 + R3-04: Fake timers for Retry-After (30s) enforcement AND response body read timeout (15s)
      vi.useFakeTimers();
      try {
        // R3-07: 429 with Retry-After: 30 blocks early retryLastExchange & manual submit until 30s elapsed
        currentHandoff = 'handoff_r3_429_333333333333333';
        exchangeAttempts = 0;
        fetchMode = '429_then_ok';
        await nativeOAuthCoordinator.start({ provider: 'google' });
        const cbUrl429 = `nebulaloom://oauth/callback?handoff=${currentHandoff}&code=${validCode}`;
        bufferedCallbackUrl = cbUrl429;
        await nativeOAuthCoordinator.handleCallback({
          handoff: currentHandoff,
          code: validCode,
          sourceMode: 'deeplink',
          rawUrl: cbUrl429,
        });
        expect(nativeOAuthCoordinator.getSnapshot().phase).toBe('retryable_error');
        expect(exchangeAttempts).toBe(1);

        // Immediately clicking Retry or pasting manual code BEFORE 30s MUST NOT issue fetch
        await nativeOAuthCoordinator.retryLastExchange();
        await nativeOAuthCoordinator.submitManualCode(`${currentHandoff}.${validCode}`);
        expect(exchangeAttempts).toBe(1);
        expect(nativeOAuthCoordinator.getSnapshot().error).toContain('秒');

        // Advance past 30s Retry-After -> Retry now succeeds!
        await vi.advanceTimersByTimeAsync(31_000);
        await nativeOAuthCoordinator.retryLastExchange();
        expect(exchangeAttempts).toBe(2);
        expect(authSuccessCount).toBe(3);

        // R3-04a: Init HTTP headers arrive (200) but response body stalls -> times out at 15s -> idle/retryable
        currentHandoff = 'handoff_r3_init_stall_44444444';
        fetchMode = 'init_body_stall';
        const initStallReady = new Promise<void>((r) => {
          onBodyStallStarted = r;
        });
        const stalledInitPromise = nativeOAuthCoordinator.start({ provider: 'google' });
        await initStallReady;
        await vi.advanceTimersByTimeAsync(15_500);
        await stalledInitPromise;
        expect(nativeOAuthCoordinator.getSnapshot().phase).toBe('idle');
        expect(nativeOAuthCoordinator.getSnapshot().failureKind).toBe('retryable');

        // R3-04b: Exchange HTTP headers arrive (200) but response body stalls -> times out at 15s -> delivery_unknown
        currentHandoff = 'handoff_r3_ex_stall_5555555555';
        fetchMode = 'exchange_body_stall';
        await nativeOAuthCoordinator.start({ provider: 'google' });
        const exStallReady = new Promise<void>((r) => {
          onBodyStallStarted = r;
        });
        const stalledExPromise = nativeOAuthCoordinator.handleCallback({
          handoff: currentHandoff,
          code: validCode,
          sourceMode: 'deeplink',
          rawUrl: `nebulaloom://oauth/callback?handoff=${currentHandoff}&code=${validCode}`,
        });
        await exStallReady;
        await vi.advanceTimersByTimeAsync(15_500);
        await stalledExPromise;
        expect(nativeOAuthCoordinator.getSnapshot().phase).toBe('idle');
        expect(nativeOAuthCoordinator.getSnapshot().failureKind).toBe('delivery_unknown');
        expect(nativeOAuthCoordinator.getSnapshot().canRetryExchange).toBe(false);
      } finally {
        vi.useRealTimers();
      }

      unsub();
      nativeOAuthCoordinator.invalidate('other_auth');
    } finally {
      globalThis.fetch = prevFetch;
      if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWindow;
      if (prevDocument === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDocument;
    }
  });
});
