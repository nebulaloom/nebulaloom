import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('NebulaLoom v2.1.0: Personal Identity Linking, Portability & Offline Site-Shutdown Recovery', () => {
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()?.kernel.close();
  });

  async function reqJson<T = Record<string, unknown>>(
    bundle: ServerBundle,
    path: string,
    opts?: { method?: string; token?: string; body?: unknown }
  ): Promise<{ status: number; data: T }> {
    const headers: Record<string, string> = {};
    if (opts?.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await bundle.app.request(path, {
      method: opts?.method ?? 'GET',
      headers,
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as T;
    return { status: res.status, data };
  }

  async function invoke(
    bundle: ServerBundle,
    token: string,
    pluginId: string,
    action: string,
    payload: Record<string, unknown> = {}
  ) {
    return reqJson<{ result?: Record<string, unknown>; error?: string }>(
      bundle,
      `/api/plugins/${pluginId}/actions/${action}`,
      { method: 'POST', token, body: payload }
    );
  }

  async function bootTriad() {
    const prevMode = process.env.NEBULALOOM_DEPLOYMENT_MODE;
    process.env.NEBULALOOM_DEPLOYMENT_MODE = 'cloud-multi-tenant';

    const registry = new Map<string, ServerBundle>();
    const shutDownDomains = new Set<string>();

    const federationFetchFn: typeof fetch = async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const u = new URL(urlStr);
      const host = u.host.toLowerCase();
      if (shutDownDomains.has(host)) {
        return new Response(JSON.stringify({ error: 'Server permanently shut down' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const target = registry.get(host);
      if (!target) {
        return new Response(JSON.stringify({ error: `Unknown host ${host}` }), {
          status: 502,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return target.app.request(`${u.pathname}${u.search}`, {
        method: init?.method ?? 'GET',
        headers: init?.headers,
        body: init?.body,
      });
    };

    const bootNode = async (domain: string, adminUser: string, user: string, name: string) => {
      const bundle = await createNebulaLoomServer({ federationFetchFn });
      servers.push(bundle);
      registry.set(domain.toLowerCase(), bundle);

      const localOwner = (await bundle.kernel.resolvePrincipal())!;
      await bundle.kernel.enablePlugin('official.auth-org', localOwner);
      const adminSess = await bundle.kernel.invokeAction<{ token: string }>(
        'official.auth-org',
        'setup_admin',
        { username: adminUser, displayName: `Admin ${domain}`, password: 'RootPassword123' },
        localOwner
      );
      await reqJson(bundle, '/api/federation/config', {
        method: 'PUT',
        token: adminSess.token,
        body: { publicDomain: domain, federationEnabled: true },
      });

      const reg = await reqJson<{
        session: { token: string; principal: { id: string; username: string } };
      }>(bundle, '/api/auth/register', {
        method: 'POST',
        body: { username: user, displayName: name, password: 'UserPassword123' },
      });
      expect(reg.status).toBe(201);
      return {
        domain,
        bundle,
        token: reg.data.session.token,
        userId: reg.data.session.principal.id,
        username: reg.data.session.principal.username,
      };
    };

    try {
      const oldCorp = await bootNode('old-corp.example', 'admin_old', 'alice', 'Alice (Old Corp)');
      const friendSite = await bootNode('friend.example', 'admin_fr', 'bob', 'Bob Friend');
      const newPersonal = await bootNode('home.alice.example', 'admin_home', 'alice_home', 'Alice Personal');
      return {
        oldCorp,
        friendSite,
        newPersonal,
        shutDownDomains,
        restoreEnv: () => {
          if (prevMode === undefined) delete process.env.NEBULALOOM_DEPLOYMENT_MODE;
          else process.env.NEBULALOOM_DEPLOYMENT_MODE = prevMode;
        },
      };
    } catch (err) {
      if (prevMode === undefined) delete process.env.NEBULALOOM_DEPLOYMENT_MODE;
      else process.env.NEBULALOOM_DEPLOYMENT_MODE = prevMode;
      throw err;
    }
  }

  it('Links accounts across sites via single-use mutual proof-of-control and recovers personal contacts even after old server permanent shutdown', async () => {
    const ctx = await bootTriad();
    try {
      const { oldCorp, friendSite, newPersonal, shutDownDomains } = ctx;

      // 1. Verify cap:identity-portability/v1 advertised
      const health = await reqJson<{ capabilities: string[] }>(oldCorp.bundle, '/api/health');
      expect(health.data.capabilities).toContain('cap:identity-portability/v1');

      // 2. Mutual proof-of-control cross-site account linking (oldCorp <-> newPersonal)
      const challenge = await reqJson<{ ok: boolean; portableToken: string }>(
        oldCorp.bundle,
        '/api/identity/link/challenge',
        { method: 'POST', token: oldCorp.token }
      );
      expect(challenge.status).toBe(200);
      expect(challenge.data.portableToken).toMatch(/^IDLINK-[A-Z0-9]{4}-[A-Z0-9]{4}@old-corp\.example$/);

      const verified = await reqJson<{ ok: boolean; link: { linkedHandle: string; proofType: string } }>(
        newPersonal.bundle,
        '/api/identity/link/verify',
        { method: 'POST', token: newPersonal.token, body: { token: challenge.data.portableToken } }
      );
      expect(verified.status).toBe(200);
      expect(verified.data.link.linkedHandle).toBe('@alice@old-corp.example');
      expect(verified.data.link.proofType).toBe('mutual_challenge');

      // Replay of the same challenge MUST be rejected (400/502)
      const replay = await reqJson(newPersonal.bundle, '/api/identity/link/verify', {
        method: 'POST',
        token: newPersonal.token,
        body: { token: challenge.data.portableToken },
      });
      expect(replay.status).toBeGreaterThanOrEqual(400);

      // Both sides should show the bidirectional verified link
      const oldOverview = await reqJson<{ linkedAccounts: Array<{ linkedHandle: string }> }>(
        oldCorp.bundle,
        '/api/identity/portability/overview',
        { token: oldCorp.token }
      );
      expect(oldOverview.data.linkedAccounts.some((l) => l.linkedHandle === '@alice_home@home.alice.example')).toBe(true);

      // 3. Alice (oldCorp) and Bob (friendSite) become personal cross-site friends
      const reqFriend = await invoke(oldCorp.bundle, oldCorp.token, 'official.auth-org', 'request_contact', {
        handle: '@bob@friend.example',
        note: 'Let us stay in touch',
      });
      expect(reqFriend.status).toBe(200);

      const bobContactsBefore = await invoke(friendSite.bundle, friendSite.token, 'official.auth-org', 'list_contacts', {});
      const pendingFromAlice = (
        (bobContactsBefore.data.result?.pendingIncoming as Array<{ id: string; peerHandle: string; status: string }>) ?? []
      ).find((c) => c.peerHandle === '@alice@old-corp.example');
      expect(pendingFromAlice).toBeTruthy();

      const acceptFriend = await invoke(friendSite.bundle, friendSite.token, 'official.auth-org', 'respond_contact', {
        contactId: pendingFromAlice!.id,
        action: 'accept',
      });
      expect(acceptFriend.status).toBe(200);

      // 4. Alice exports her signed Personal Recovery Bundle (strictly ZERO enterprise data!)
      const exported = await reqJson<{
        ok: boolean;
        bundle: {
          payload: {
            schema: string;
            sourceHandle: string;
            personalContacts: Array<{ peerHandle: string }>;
            excludedEnterpriseData: string[];
          };
          signature: string;
        };
        offlineRecoveryPrivateKeyPem: string;
      }>(oldCorp.bundle, '/api/identity/portability/export', {
        method: 'POST',
        token: oldCorp.token,
        body: { includeOfflineKey: true },
      });
      expect(exported.status).toBe(200);
      expect(exported.data.bundle.payload.schema).toBe('nebulaloom-personal-portability/v1');
      expect(exported.data.bundle.payload.personalContacts.map((c) => c.peerHandle)).toContain('@bob@friend.example');
      expect(exported.data.bundle.payload.excludedEnterpriseData).toContain('organization_docs');
      expect(exported.data.offlineRecoveryPrivateKeyPem).toContain('BEGIN PRIVATE KEY');

      // 5. SIMULATE PERMANENT OLD SERVER SHUTDOWN! old-corp.example is now 100% GONE (503)
      shutDownDomains.add('old-corp.example');

      // Tampered bundle MUST be rejected (400)
      const tampered = structuredClone(exported.data.bundle);
      tampered.payload.sourceHandle = '@ceo@old-corp.example';
      const tamperedRes = await reqJson(newPersonal.bundle, '/api/identity/portability/import-recover', {
        method: 'POST',
        token: newPersonal.token,
        body: {
          bundle: tampered,
          offlineRecoveryPrivateKeyPem: exported.data.offlineRecoveryPrivateKeyPem,
          reason: 'site_shutdown',
        },
      });
      expect(tamperedRes.status).toBe(400);

      // Wrong recovery private key MUST be rejected (403)
      const wrongKeyRes = await reqJson(newPersonal.bundle, '/api/identity/portability/import-recover', {
        method: 'POST',
        token: newPersonal.token,
        body: {
          bundle: exported.data.bundle,
          offlineRecoveryPrivateKeyPem: '-----BEGIN PRIVATE KEY-----\ninvalid\n-----END PRIVATE KEY-----',
          reason: 'site_shutdown',
        },
      });
      expect(wrongKeyRes.status).toBe(403);

      // 6. Real offline recovery on newPersonal -> delivers verified migration notice to Bob on friendSite
      // EVEN THOUGH old-corp.example IS COMPLETELY DEAD!
      const recoverRes = await reqJson<{
        ok: boolean;
        deliveries: Array<{ peerHandle: string; delivered: boolean }>;
        enterprisePermissionsInherited: boolean;
      }>(newPersonal.bundle, '/api/identity/portability/import-recover', {
        method: 'POST',
        token: newPersonal.token,
        body: {
          bundle: exported.data.bundle,
          offlineRecoveryPrivateKeyPem: exported.data.offlineRecoveryPrivateKeyPem,
          reason: 'site_shutdown',
          note: 'Old company server shut down, moved to my personal server!',
          notifyContacts: true,
        },
      });
      expect(recoverRes.status).toBe(200);
      expect(recoverRes.data.enterprisePermissionsInherited).toBe(false);
      expect(recoverRes.data.deliveries).toContainEqual({ peerHandle: '@bob@friend.example', delivered: true });

      // 7. Bob on friendSite sees the verified migration notice & explicitly approves reconnecting!
      const bobNotices = await reqJson<{
        notices: Array<{
          id: string;
          oldHandle: string;
          newHandle: string;
          reason: string;
          signatureVerified: boolean;
          status: string;
        }>;
      }>(friendSite.bundle, '/api/identity/migration-notices', { token: friendSite.token });
      expect(bobNotices.status).toBe(200);
      expect(bobNotices.data.notices).toHaveLength(1);
      const notice = bobNotices.data.notices[0]!;
      expect(notice.oldHandle).toBe('@alice@old-corp.example');
      expect(notice.newHandle).toBe('@alice_home@home.alice.example');
      expect(notice.reason).toBe('site_shutdown');
      expect(notice.signatureVerified).toBe(true);
      expect(notice.status).toBe('pending');

      const acceptNotice = await reqJson<{ ok: boolean; notice: { status: string } }>(
        friendSite.bundle,
        `/api/identity/migration-notices/${notice.id}/respond`,
        { method: 'POST', token: friendSite.token, body: { action: 'accept' } }
      );
      expect(acceptNotice.status).toBe(200);
      expect(acceptNotice.data.notice.status).toBe('accepted');

      // Verify Bob now has an active contact request to Alice's new server handle!
      const bobContactsAfter = await invoke(friendSite.bundle, friendSite.token, 'official.auth-org', 'list_contacts', {});
      const allAfter = [
        ...((bobContactsAfter.data.result?.accepted as Array<{ peerHandle: string }>) ?? []),
        ...((bobContactsAfter.data.result?.pendingOutgoing as Array<{ peerHandle: string }>) ?? []),
      ];
      const reconnected = allAfter.find((c) => c.peerHandle === '@alice_home@home.alice.example');
      expect(reconnected).toBeTruthy();
    } finally {
      ctx.restoreEnv();
    }
  });
});
