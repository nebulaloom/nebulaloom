import { describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type OutboundEmailMessage } from '@nebulaloom/server';

function parseSessionCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie') ?? '';
  const m = setCookie.match(/nebulaloom_session=([^;]+)/);
  return m?.[1] ?? '';
}

function parseNamedCookie(res: Response, name: string): string {
  const setCookie = res.headers.get('set-cookie') ?? '';
  const re = new RegExp(`${name}=([^;]+)`);
  return setCookie.match(re)?.[1] ?? '';
}

describe('Three-Layer Identity, Email Activation, Google/GitHub OAuth & Cross-Site Federation', () => {
  it('1. Org-Autonomous Zero-Collision Naming + Managed-Account Takeover Guard', async () => {
    const prevSignup = process.env.NEBULALOOM_PUBLIC_SIGNUP;
    const prevMode = process.env.NEBULALOOM_DEPLOYMENT_MODE;
    process.env.NEBULALOOM_PUBLIC_SIGNUP = 'true';
    process.env.NEBULALOOM_DEPLOYMENT_MODE = 'cloud-multi-tenant';

    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im'],
    });

    try {
      // Setup super-admin
      const setupRes = await bundle.app.request('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: 'admin',
          displayName: 'Platform Admin',
          password: 'SuperSecretAdmin123!',
        }),
      });
      expect(setupRes.status).toBe(200);

      // Register Founder A with independent orgName "Alpha Studio"
      const regA = await bundle.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'alice@alpha.example',
          displayName: 'Alice Founder',
          orgName: 'Alpha Studio',
          password: 'AlphaPassword123!',
        }),
      });
      expect(regA.status).toBe(201);
      const tokenA = parseSessionCookie(regA);
      const jsonA = (await regA.json()) as { workspace: { id: string; name: string; slug: string; inviteCode: string } };
      expect(jsonA.workspace.name).toBe('Alpha Studio');

      // Register Founder B with independent orgName "Beta Labs"
      const regB = await bundle.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'bob@beta.example',
          displayName: 'Bob Founder',
          orgName: 'Beta Labs',
          password: 'BetaPassword123!',
        }),
      });
      expect(regB.status).toBe(201);
      const tokenB = parseSessionCookie(regB);
      const jsonB = (await regB.json()) as { workspace: { id: string; name: string; slug: string; inviteCode: string } };
      expect(jsonB.workspace.name).toBe('Beta Labs');

      // Org A creates member username "daxing"
      const createDaxingA = await bundle.app.request('/api/plugins/official.auth-org/actions/create_user', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          username: 'daxing',
          displayName: 'Alpha Daxing',
          password: 'DaxingPasswordA1!',
          roles: ['member'],
        }),
      });
      expect(createDaxingA.status).toBe(200);
      const daxingARes = (await createDaxingA.json()) as {
        result: { user: { username: string; orgUsername?: string; loginHandle?: string }; loginHandle: string };
      };
      expect(daxingARes.result.loginHandle).toContain('daxing@');
      expect(daxingARes.result.user.orgUsername).toBe('daxing');

      // Org B ALSO creates member username "daxing" -> ZERO cross-org collision!
      const createDaxingB = await bundle.app.request('/api/plugins/official.auth-org/actions/create_user', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenB}` },
        body: JSON.stringify({
          username: 'daxing',
          displayName: 'Beta Daxing',
          password: 'DaxingPasswordB1!',
          roles: ['member'],
        }),
      });
      expect(createDaxingB.status).toBe(200);
      const daxingBRes = (await createDaxingB.json()) as {
        result: { user: { username: string; orgUsername?: string; loginHandle?: string }; loginHandle: string };
      };
      expect(daxingBRes.result.loginHandle).toContain('daxing@');
      expect(daxingBRes.result.loginHandle).not.toBe(daxingARes.result.loginHandle);

      // Duplicate "daxing" inside the SAME Org A MUST still be rejected
      const dupSameOrg = await bundle.app.request('/api/plugins/official.auth-org/actions/create_user', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenA}` },
        body: JSON.stringify({
          username: 'daxing',
          displayName: 'Dup Daxing',
          password: 'DaxingPasswordA2!',
          roles: ['member'],
        }),
      });
      expect(dupSameOrg.status).toBeGreaterThanOrEqual(400);

      // Both daxing@org-a and daxing@org-b can sign in cleanly to their respective orgs
      const loginDaxingA = await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: daxingARes.result.loginHandle,
          password: 'DaxingPasswordA1!',
        }),
      });
      expect(loginDaxingA.status).toBe(200);
      const daxingAToken = parseSessionCookie(loginDaxingA);
      const loginAJson = (await loginDaxingA.json()) as { session: { principal: { workspaceId: string } } };
      expect(loginAJson.session.principal.workspaceId).toBe(jsonA.workspace.id);

      const loginDaxingB = await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: daxingBRes.result.loginHandle,
          password: 'DaxingPasswordB1!',
        }),
      });
      expect(loginDaxingB.status).toBe(200);
      const loginBJson = (await loginDaxingB.json()) as { session: { principal: { workspaceId: string } } };
      expect(loginBJson.session.principal.workspaceId).toBe(jsonB.workspace.id);

      // Security Guard: org_managed account (daxing@org-a) MUST NOT join Org B (prevents Org A admin takeover)
      const takeoverAttempt = await bundle.app.request('/api/workspaces/join', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${daxingAToken}` },
        body: JSON.stringify({ inviteCode: jsonB.workspace.inviteCode }),
      });
      expect(takeoverAttempt.status).toBeGreaterThanOrEqual(400);
    } finally {
      if (prevSignup === undefined) delete process.env.NEBULALOOM_PUBLIC_SIGNUP;
      else process.env.NEBULALOOM_PUBLIC_SIGNUP = prevSignup;
      if (prevMode === undefined) delete process.env.NEBULALOOM_DEPLOYMENT_MODE;
      else process.env.NEBULALOOM_DEPLOYMENT_MODE = prevMode;
    }
  });

  it('2. Decoupled Registration Paths (Invite-Direct Join & 0-Org Personal Account)', async () => {
    const prevSignup = process.env.NEBULALOOM_PUBLIC_SIGNUP;
    const prevMode = process.env.NEBULALOOM_DEPLOYMENT_MODE;
    process.env.NEBULALOOM_PUBLIC_SIGNUP = 'true';
    process.env.NEBULALOOM_DEPLOYMENT_MODE = 'cloud-multi-tenant';

    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im'],
    });

    try {
      await bundle.app.request('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', displayName: 'Admin', password: 'AdminPassword123!' }),
      });

      // Founder creates org
      const founderReg = await bundle.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'founder@team.example',
          displayName: 'Team Founder',
          orgName: 'Core Team',
          password: 'FounderPassword123!',
        }),
      });
      expect(founderReg.status).toBe(201);
      const founderJson = (await founderReg.json()) as { workspace: { id: string; inviteCode: string } };

      // Path B: Invite-direct signup joins Core Team directly WITHOUT creating an extra blank org
      const inviteReg = await bundle.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'member@team.example',
          displayName: 'Invited Member',
          inviteCode: founderJson.workspace.inviteCode,
          createOrg: false,
          password: 'MemberPassword123!',
        }),
      });
      expect(inviteReg.status).toBe(201);
      const inviteToken = parseSessionCookie(inviteReg);
      const inviteBoot = await bundle.app.request('/api/bootstrap', {
        headers: { authorization: `Bearer ${inviteToken}` },
      });
      const inviteBootJson = (await inviteBoot.json()) as {
        principal: { workspaceId: string };
        workspaces: Array<{ id: string }>;
      };
      expect(inviteBootJson.principal.workspaceId).toBe(founderJson.workspace.id);
      expect(inviteBootJson.workspaces).toHaveLength(1);

      // Path C: 0-org personal account (createOrg: false, no inviteCode)
      const personalReg = await bundle.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'solo@personal.example',
          displayName: 'Solo Explorer',
          createOrg: false,
          password: 'SoloPassword123!',
        }),
      });
      expect(personalReg.status).toBe(201);
      const personalToken = parseSessionCookie(personalReg);
      const personalBoot = await bundle.app.request('/api/bootstrap', {
        headers: { authorization: `Bearer ${personalToken}` },
      });
      expect(personalBoot.status).toBe(200);
      const personalBootJson = (await personalBoot.json()) as {
        principal: { workspaceId: string };
        workspaces: Array<{ id: string }>;
      };
      expect(personalBootJson.principal.workspaceId).toBe('__personal__');
      expect(personalBootJson.workspaces).toHaveLength(0);

      // Personal user can log in via email directly
      const personalLogin = await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: 'solo@personal.example',
          password: 'SoloPassword123!',
        }),
      });
      expect(personalLogin.status).toBe(200);
    } finally {
      if (prevSignup === undefined) delete process.env.NEBULALOOM_PUBLIC_SIGNUP;
      else process.env.NEBULALOOM_PUBLIC_SIGNUP = prevSignup;
      if (prevMode === undefined) delete process.env.NEBULALOOM_DEPLOYMENT_MODE;
      else process.env.NEBULALOOM_DEPLOYMENT_MODE = prevMode;
    }
  });

  it('3. Email Activation Flow (202 Pending -> 403 Unverified Login -> 6-Digit Activation)', async () => {
    const prevSignup = process.env.NEBULALOOM_PUBLIC_SIGNUP;
    const prevMode = process.env.NEBULALOOM_DEPLOYMENT_MODE;
    process.env.NEBULALOOM_PUBLIC_SIGNUP = 'true';
    process.env.NEBULALOOM_DEPLOYMENT_MODE = 'cloud-multi-tenant';

    const sentEmails: OutboundEmailMessage[] = [];
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im'],
      customMailSender: async (msg) => {
        sentEmails.push(msg);
      },
    });

    try {
      const setupRes = await bundle.app.request('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', displayName: 'Admin', password: 'AdminPassword123!' }),
      });
      const adminToken = parseSessionCookie(setupRes);

      // Enable email verification + mail provider in Vault via Ops API
      const putCfg = await bundle.app.request('/api/security/auth-providers', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          mailProvider: 'resend',
          mailFrom: 'NebulaLoom <noreply@nebulaloom.com>',
          resendApiKey: 're_test_dummy_key',
          requireEmailVerification: true,
        }),
      });
      expect(putCfg.status).toBe(200);

      // Register -> returns 202 and sends activation email with 6-digit code
      const regRes = await bundle.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'verify.me@example.com',
          displayName: 'Verify User',
          orgName: 'Verified Org',
          password: 'VerifyPassword123!',
        }),
      });
      expect(regRes.status).toBe(202);
      const regJson = (await regRes.json()) as { requiresEmailVerification: boolean; email: string };
      expect(regJson.requiresEmailVerification).toBe(true);
      expect(sentEmails).toHaveLength(1);
      expect(sentEmails[0]!.to).toBe('verify.me@example.com');

      const codeMatch = sentEmails[0]!.text.match(/\b(\d{6})\b/);
      expect(codeMatch?.[1]).toBeTruthy();
      const code = codeMatch![1]!;

      // Unverified login MUST be blocked with HTTP 403
      const blockedLogin = await bundle.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: 'verify.me@example.com',
          password: 'VerifyPassword123!',
        }),
      });
      expect(blockedLogin.status).toBe(403);

      // Activate using the 6-digit code -> issues valid session cookie!
      const verifyRes = await bundle.app.request('/api/auth/verify-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'verify.me@example.com',
          code,
        }),
      });
      expect(verifyRes.status).toBe(200);
      const activeToken = parseSessionCookie(verifyRes);
      expect(activeToken).toBeTruthy();

      const bootRes = await bundle.app.request('/api/bootstrap', {
        headers: { authorization: `Bearer ${activeToken}` },
      });
      expect(bootRes.status).toBe(200);
    } finally {
      if (prevSignup === undefined) delete process.env.NEBULALOOM_PUBLIC_SIGNUP;
      else process.env.NEBULALOOM_PUBLIC_SIGNUP = prevSignup;
      if (prevMode === undefined) delete process.env.NEBULALOOM_DEPLOYMENT_MODE;
      else process.env.NEBULALOOM_DEPLOYMENT_MODE = prevMode;
    }
  });

  it('4. Google & GitHub OAuth 2.0 CSRF State Check + Verified Email Linking', async () => {
    const prevSignup = process.env.NEBULALOOM_PUBLIC_SIGNUP;
    const prevMode = process.env.NEBULALOOM_DEPLOYMENT_MODE;
    process.env.NEBULALOOM_PUBLIC_SIGNUP = 'true';
    process.env.NEBULALOOM_DEPLOYMENT_MODE = 'cloud-multi-tenant';

    const mockOAuthFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'mock-google-token' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === 'https://www.googleapis.com/oauth2/v3/userinfo') {
        return new Response(
          JSON.stringify({
            sub: 'google-sub-1001',
            email: 'oauth.user@gmail.com',
            email_verified: true,
            name: 'OAuth Jane',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://github.com/login/oauth/access_token') {
        return new Response(JSON.stringify({ access_token: 'mock-github-token' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url === 'https://api.github.com/user') {
        return new Response(
          JSON.stringify({ id: 9009, login: 'oauthjane', name: 'OAuth Jane GH' }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url === 'https://api.github.com/user/emails') {
        return new Response(
          JSON.stringify([{ email: 'oauth.user@gmail.com', primary: true, verified: true }]),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    };

    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im'],
      oauthFetchFn: mockOAuthFetch,
    });

    try {
      const setupRes = await bundle.app.request('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', displayName: 'Admin', password: 'AdminPassword123!' }),
      });
      const adminToken = parseSessionCookie(setupRes);

      await bundle.app.request('/api/security/auth-providers', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          googleEnabled: true,
          googleClientId: 'mock-google-client-id',
          googleClientSecret: 'mock-google-secret',
          githubEnabled: true,
          githubClientId: 'mock-github-client-id',
          githubClientSecret: 'mock-github-secret',
        }),
      });

      // Check /api/auth/config advertises both providers
      const cfgRes = await bundle.app.request('/api/auth/config');
      const cfgJson = (await cfgRes.json()) as { providers: { google: boolean; github: boolean } };
      expect(cfgJson.providers.google).toBe(true);
      expect(cfgJson.providers.github).toBe(true);

      // Step A: Google OAuth start -> redirect + state cookie
      const gStart = await bundle.app.request('/api/auth/oauth/google?orgName=Jane%20AI');
      expect(gStart.status).toBe(302);
      const gLocation = gStart.headers.get('location') ?? '';
      expect(gLocation).toContain('accounts.google.com/o/oauth2/v2/auth');
      const gStateCookie = parseNamedCookie(gStart, 'nebulaloom_oauth_state');
      const gStateParam = new URL(gLocation).searchParams.get('state');
      expect(gStateCookie).toBeTruthy();
      expect(gStateParam).toBe(gStateCookie);

      // CSRF test: mismatched state cookie MUST redirect with authError & no session
      const csrfFail = await bundle.app.request(
        `/api/auth/oauth/google/callback?code=abc&state=${encodeURIComponent(gStateParam!)}`,
        { headers: { cookie: 'nebulaloom_oauth_state=tampered' } }
      );
      expect(csrfFail.status).toBe(302);
      expect(csrfFail.headers.get('location')).toContain('authError=');
      expect(parseSessionCookie(csrfFail)).toBe('');

      // Valid Google callback -> creates user & workspace, sets session cookie
      const gCallback = await bundle.app.request(
        `/api/auth/oauth/google/callback?code=valid-code&state=${encodeURIComponent(gStateParam!)}`,
        { headers: { cookie: `nebulaloom_oauth_state=${gStateCookie}` } }
      );
      expect(gCallback.status).toBe(302);
      expect(gCallback.headers.get('location')).toBe('/');
      const googleSession = parseSessionCookie(gCallback);
      expect(googleSession).toBeTruthy();

      const bootGoogle = await bundle.app.request('/api/bootstrap', {
        headers: { authorization: `Bearer ${googleSession}` },
      });
      const bootGoogleJson = (await bootGoogle.json()) as {
        principal: { id: string };
        activeWorkspace: { name: string };
      };
      expect(bootGoogleJson.activeWorkspace.name).toBe('Jane AI');

      // Step B: GitHub OAuth with the SAME verified email links to the EXACT SAME user ID (no duplicate!)
      const ghStart = await bundle.app.request('/api/auth/oauth/github');
      expect(ghStart.status).toBe(302);
      const ghLocation = ghStart.headers.get('location') ?? '';
      const ghState = parseNamedCookie(ghStart, 'nebulaloom_oauth_state');
      const ghCallback = await bundle.app.request(
        `/api/auth/oauth/github/callback?code=gh-code&state=${encodeURIComponent(ghState)}`,
        { headers: { cookie: `nebulaloom_oauth_state=${ghState}` } }
      );
      expect(ghCallback.status).toBe(302);
      const ghSession = parseSessionCookie(ghCallback);
      expect(ghSession).toBeTruthy();

      const bootGh = await bundle.app.request('/api/bootstrap', {
        headers: { authorization: `Bearer ${ghSession}` },
      });
      const bootGhJson = (await bootGh.json()) as { principal: { id: string } };
      expect(bootGhJson.principal.id).toBe(bootGoogleJson.principal.id);
    } finally {
      if (prevSignup === undefined) delete process.env.NEBULALOOM_PUBLIC_SIGNUP;
      else process.env.NEBULALOOM_PUBLIC_SIGNUP = prevSignup;
      if (prevMode === undefined) delete process.env.NEBULALOOM_DEPLOYMENT_MODE;
      else process.env.NEBULALOOM_DEPLOYMENT_MODE = prevMode;
    }
  });

  it('5. Two-Site Open Federation: Mutual Ed25519 Handshake, Cross-Site Org Join & 1-Click Zero-Password SSO', async () => {
    const prevSignup = process.env.NEBULALOOM_PUBLIC_SIGNUP;
    const prevMode = process.env.NEBULALOOM_DEPLOYMENT_MODE;
    const prevFedOpen = process.env.NEBULALOOM_FEDERATION_DEFAULT_OPEN;
    process.env.NEBULALOOM_PUBLIC_SIGNUP = 'true';
    process.env.NEBULALOOM_DEPLOYMENT_MODE = 'cloud-multi-tenant';
    process.env.NEBULALOOM_FEDERATION_DEFAULT_OPEN = 'true';

    // Virtual HTTP router bridging official.example <-> selfhosted.example
    const sites = new Map<string, { app: { request: (path: string, init?: RequestInit) => Promise<Response> | Response } }>();
    const bridgedFetch: typeof fetch = async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const u = new URL(urlStr);
      const target = sites.get(u.host);
      if (!target) {
        return new Response(JSON.stringify({ error: `Unknown test host ${u.host}` }), { status: 404 });
      }
      const headers = new Headers(init?.headers);
      headers.set('host', u.host);
      return await target.app.request(`${u.pathname}${u.search}`, {
        method: init?.method ?? 'GET',
        headers,
        body: init?.body,
      });
    };

    const siteA = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im'],
      federationFetchFn: bridgedFetch,
    });
    const siteB = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im'],
      federationFetchFn: bridgedFetch,
    });
    sites.set('official.example', siteA);
    sites.set('selfhosted.example', siteB);

    try {
      // Configure Site A (Official Cloud)
      const setupA = await siteA.app.request('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', displayName: 'Official Admin', password: 'AdminPassword123!' }),
      });
      const adminTokenA = parseSessionCookie(setupA);
      await siteA.app.request('/api/ops/federation', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminTokenA}` },
        body: JSON.stringify({ federationEnabled: true, publicDomain: 'official.example' }),
      });

      // Site A has a local founder (with email bob@shared.example) owning Org "Official Partner Hub"
      const founderA = await siteA.app.request('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'bob@shared.example',
          displayName: 'Official Bob',
          orgName: 'Official Partner Hub',
          password: 'BobOfficialPassword1!',
        }),
      });
      expect(founderA.status).toBe(201);
      const founderAToken = parseSessionCookie(founderA);
      const founderAJson = (await founderA.json()) as {
        session: { principal: { id: string } };
        workspace: { id: string; inviteCode: string; name: string };
      };

      // Verify Site A's /.well-known/nebulaloom-federation.json advertises handshake & orgJoin
      const wkA = await siteA.app.request('/.well-known/nebulaloom-federation.json');
      expect(wkA.status).toBe(200);
      const wkAJson = (await wkA.json()) as {
        domain: string;
        endpoints: { handshake: string; orgJoin: string };
      };
      expect(wkAJson.domain).toBe('official.example');
      expect(wkAJson.endpoints.handshake).toBe('/api/federation/v1/handshake');
      expect(wkAJson.endpoints.orgJoin).toBe('/api/federation/v1/org-join');

      // Configure Site B (Self-Hosted)
      const setupB = await siteB.app.request('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'bob', displayName: 'Self-Hosted Bob', password: 'SelfHostedPassword1!' }),
      });
      const adminTokenB = parseSessionCookie(setupB);

      // 1-Click Quick-Connect from Site B -> Official Site A (auto-enables federation + bidirectional Ed25519 handshake)
      const qcRes = await siteB.app.request('/api/federation/quick-connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminTokenB}` },
        body: JSON.stringify({
          targetDomain: 'official.example',
          localPublicDomain: 'selfhosted.example',
        }),
      });
      expect(qcRes.status).toBe(200);
      const qcJson = (await qcRes.json()) as {
        ok: boolean;
        outboundReachable: boolean;
        mutualVerified: boolean;
        targetDomain: string;
      };
      expect(qcJson.ok).toBe(true);
      expect(qcJson.outboundReachable).toBe(true);
      expect(qcJson.mutualVerified).toBe(true);
      expect(qcJson.targetDomain).toBe('official.example');

      // Site B user pastes portable cross-site invite `nl-fed://official.example/<CODE>`
      const portableInvite = `nl-fed://official.example/${founderAJson.workspace.inviteCode}`;
      const joinRes = await siteB.app.request('/api/federation/org-invites/accept', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminTokenB}` },
        body: JSON.stringify({ invite: portableInvite }),
      });
      expect(joinRes.status).toBe(200);
      const joinJson = (await joinRes.json()) as {
        ok: boolean;
        kind: string;
        joinedOrg: { id: string; hostOrgUri: string; remoteDomain: string; remoteWorkspaceId: string };
        membership: { userId: string; federatedHandle: string; role: string; homeServer: string };
      };
      expect(joinJson.kind).toBe('federated');
      // Zero-Trust Security Check: remote shadow identity MUST NOT hijack/merge with Site A's local Bob!
      expect(joinJson.membership.userId).not.toBe(founderAJson.session.principal.id);
      expect(joinJson.membership.homeServer).toBe('selfhosted.example');
      expect(joinJson.membership.federatedHandle).toBe('@bob@selfhosted.example');
      expect(joinJson.membership.role).toBe('external_collaborator');
      // Global org URI avoids ws_default collisions
      expect(joinJson.joinedOrg.hostOrgUri).toBe(
        `nl-org://official.example/${founderAJson.workspace.id}`
      );

      // Verify Site B persisted the joined external org in /api/federation/joined-orgs
      const listJoined = await siteB.app.request('/api/federation/joined-orgs', {
        headers: { authorization: `Bearer ${adminTokenB}` },
      });
      const listJoinedJson = (await listJoined.json()) as { items: Array<{ id: string; hostOrgUri: string }> };
      expect(listJoinedJson.items).toHaveLength(1);
      expect(listJoinedJson.items[0]!.hostOrgUri).toBe(joinJson.joinedOrg.hostOrgUri);

      // 1-Click Zero-Password Ed25519 Federated SSO Launch from Site B -> Site A
      const ssoLaunch = await siteB.app.request(
        `/api/federation/joined-orgs/${encodeURIComponent(joinJson.joinedOrg.id)}/sso-launch`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${adminTokenB}` },
        }
      );
      expect(ssoLaunch.status).toBe(200);
      const ssoLaunchJson = (await ssoLaunch.json()) as { launchUrl: string };
      expect(ssoLaunchJson.launchUrl).toContain('https://official.example/api/auth/federated-sso?ticket=');

      // Consume the 1-time SSO ticket on Site A -> sets valid session cookie on Site A!
      const ssoUrl = new URL(ssoLaunchJson.launchUrl);
      const ssoConsume = await siteA.app.request(`${ssoUrl.pathname}${ssoUrl.search}`);
      expect(ssoConsume.status).toBe(302);
      expect(ssoConsume.headers.get('location')).toBe('/');
      const federatedSessionOnA = parseSessionCookie(ssoConsume);
      expect(federatedSessionOnA).toBeTruthy();

      // Replaying the same single-use SSO ticket MUST fail!
      const ssoReplay = await siteA.app.request(`${ssoUrl.pathname}${ssoUrl.search}`);
      expect(ssoReplay.status).toBe(302);
      expect(ssoReplay.headers.get('location')).toContain('authError=');
      expect(parseSessionCookie(ssoReplay)).toBe('');

      // Verify external federated session on Site A sees ONLY the joined org with external provenance!
      const bootOnA = await siteA.app.request('/api/bootstrap', {
        headers: { authorization: `Bearer ${federatedSessionOnA}` },
      });
      expect(bootOnA.status).toBe(200);
      const bootOnAJson = (await bootOnA.json()) as {
        principal: { workspaceId: string; isExternal?: boolean; homeServer?: string };
      };
      expect(bootOnAJson.principal.workspaceId).toBe(founderAJson.workspace.id);
      expect(bootOnAJson.principal.isExternal).toBe(true);
      expect(bootOnAJson.principal.homeServer).toBe('selfhosted.example');

      // Native Desktop/Mobile App In-App SSO Exchange (POST /api/auth/federated-sso/exchange)
      const ssoLaunchNative = await siteB.app.request(
        `/api/federation/joined-orgs/${encodeURIComponent(joinJson.joinedOrg.id)}/sso-launch`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${adminTokenB}` },
        }
      );
      expect(ssoLaunchNative.status).toBe(200);
      const ssoNativeJson = (await ssoLaunchNative.json()) as {
        ticket: string;
        remoteDomain: string;
        remoteBaseUrl: string;
      };
      expect(ssoNativeJson.ticket).toBeTruthy();
      expect(ssoNativeJson.remoteDomain).toBe('official.example');
      const nativeEx = await siteA.app.request('/api/auth/federated-sso/exchange', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ticket: ssoNativeJson.ticket }),
      });
      expect(nativeEx.status).toBe(200);
      const nativeExJson = (await nativeEx.json()) as { ok: boolean; token: string; workspaceId: string };
      expect(nativeExJson.ok).toBe(true);
      expect(nativeExJson.token).toBeTruthy();
      expect(nativeExJson.workspaceId).toBe(founderAJson.workspace.id);
      // Replay of native ticket MUST fail with 401
      const nativeReplay = await siteA.app.request('/api/auth/federated-sso/exchange', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ticket: ssoNativeJson.ticket }),
      });
      expect(nativeReplay.status).toBe(401);

      // Per-org policy check: closing external federation rejects new remote joins
      await siteA.app.request(`/api/workspaces/${founderAJson.workspace.id}/federation-policy`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${founderAToken}` },
        body: JSON.stringify({ allowExternalJoin: false, mode: 'closed' }),
      });
      const blockedJoin = await siteB.app.request('/api/federation/org-invites/accept', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminTokenB}` },
        body: JSON.stringify({ invite: portableInvite }),
      });
      expect(blockedJoin.status).toBeGreaterThanOrEqual(400);
    } finally {
      if (prevSignup === undefined) delete process.env.NEBULALOOM_PUBLIC_SIGNUP;
      else process.env.NEBULALOOM_PUBLIC_SIGNUP = prevSignup;
      if (prevMode === undefined) delete process.env.NEBULALOOM_DEPLOYMENT_MODE;
      else process.env.NEBULALOOM_DEPLOYMENT_MODE = prevMode;
      if (prevFedOpen === undefined) delete process.env.NEBULALOOM_FEDERATION_DEFAULT_OPEN;
      else process.env.NEBULALOOM_FEDERATION_DEFAULT_OPEN = prevFedOpen;
    }
  });
});
