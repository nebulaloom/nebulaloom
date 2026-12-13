import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('NebulaLoom v2.7.0: 3-Site Matrix — Resource Ownership, Offboarding Cascade, Key Rotation vs Fingerprint Conflict & Recovery Audit', () => {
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

  async function createTriSiteHarness() {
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
      const cfgRes = await reqJson(bundle, '/api/federation/config', {
        method: 'PUT',
        token: adminSess.token,
        body: { publicDomain: domain, federationEnabled: true },
      });
      expect(cfgRes.status).toBe(200);

      const reg = await reqJson<{
        session: { token: string; principal: { id: string; username: string; workspaceId: string } };
      }>(bundle, '/api/auth/register', {
        method: 'POST',
        body: { username: user, displayName: name, password: 'UserPassword123' },
      });
      expect(reg.status).toBe(201);
      const identity = await bundle.kernel.getInstanceIdentity();

      return {
        domain,
        bundle,
        adminToken: adminSess.token,
        token: reg.data.session.token,
        userId: reg.data.session.principal.id,
        username: reg.data.session.principal.username,
        workspaceId: reg.data.session.principal.workspaceId,
        instanceFingerprint: identity.instanceFingerprint,
      };
    };

    const siteA = await bootNode('cloud-a.example', 'admin_a', 'alice_a', 'Alice (Site A)');
    const siteB = await bootNode('selfhost-b.example', 'admin_b', 'bob_b', 'Bob (Site B)');
    const siteC = await bootNode('partner-c.example', 'admin_c', 'carol_c', 'Carol (Site C)');

    return {
      siteA,
      siteB,
      siteC,
      registry,
      shutDownDomains,
      bootExtraNodeForDomain: async (domain: string, adminUser: string, user: string, name: string) =>
        bootNode(domain, adminUser, user, name),
      restoreEnv: () => {
        if (prevMode === undefined) delete process.env.NEBULALOOM_DEPLOYMENT_MODE;
        else process.env.NEBULALOOM_DEPLOYMENT_MODE = prevMode;
      },
    };
  }

  it('Enforces unified project ownership/policyRevision/expiresAt and cascades org offboarding to projects, IM & docs across A+B+C', async () => {
    const h = await createTriSiteHarness();
    try {
      const { siteA, siteB, siteC } = h;

      // Provision two internal teammates in Alice's workspace on Site A
      const createA2 = await invoke(siteA.bundle, siteA.token, 'official.auth-org', 'create_user', {
        username: 'a_dev',
        displayName: 'Dev Member A2',
        password: 'MemberPassword123',
        roles: ['member'],
      });
      expect(createA2.status).toBe(200);
      const a2Id = String((createA2.data.result?.user as { id: string }).id);

      const createA3 = await invoke(siteA.bundle, siteA.token, 'official.auth-org', 'create_user', {
        username: 'a_qa',
        displayName: 'QA Member A3',
        password: 'MemberPassword123',
        roles: ['member'],
      });
      expect(createA3.status).toBe(200);
      const a3Id = String((createA3.data.result?.user as { id: string }).id);

      const a2Login = await reqJson<{ session: { token: string } }>(siteA.bundle, '/api/auth/login', {
        method: 'POST',
        body: { username: 'a_dev', password: 'MemberPassword123', workspaceId: siteA.workspaceId },
      });
      expect(a2Login.status).toBe(200);
      const a2Token = a2Login.data.session.token;

      // Alice creates a Project Space with future expiresAt + retain_audit retentionPolicy
      const futureIso = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
      const createdProj = await reqJson<{
        ok: boolean;
        project: {
          id: string;
          projectId: string;
          originSiteId: string;
          ownerWorkspaceId: string;
          policyRevision: number;
          expiresAt: string | null;
          expired: boolean;
          retentionPolicy: string;
          portableInvite: string;
          inviteCode: string;
          channelId: string;
        };
      }>(siteA.bundle, '/api/projects', {
        method: 'POST',
        token: siteA.token,
        body: {
          name: 'Tri-Site Delivery Matrix',
          externalJoinPolicy: 'open',
          expiresAt: futureIso,
          retentionPolicy: 'retain_audit',
          initialMemberIds: [a2Id, a3Id],
        },
      });
      expect(createdProj.status).toBe(201);
      const proj = createdProj.data.project;
      expect(proj.originSiteId).toBe(siteA.instanceFingerprint);
      expect(proj.ownerWorkspaceId).toBe(siteA.workspaceId);
      expect(proj.projectId).toBe(proj.id);
      expect(proj.policyRevision).toBe(1);
      expect(proj.retentionPolicy).toBe('retain_audit');
      expect(proj.expired).toBe(false);

      // Ensure A2 and A3 are active project members
      await reqJson(siteA.bundle, `/api/projects/${proj.id}/members`, {
        method: 'POST',
        token: siteA.token,
        body: { userId: a2Id, role: 'collaborator' },
      });
      await reqJson(siteA.bundle, `/api/projects/${proj.id}/members`, {
        method: 'POST',
        token: siteA.token,
        body: { userId: a3Id, role: 'collaborator' },
      });

      // Bob on Site B joins via portable cross-site invite
      const bobJoin = await reqJson<{ ok: boolean; remoteProject: { remoteProjectId: string } }>(
        siteB.bundle,
        '/api/projects/invites/accept',
        {
          method: 'POST',
          token: siteB.token,
          body: { invite: proj.portableInvite },
        }
      );
      expect(bobJoin.status).toBe(200);

      // Alice links a doc resource -> verify resource carries originSiteId + bumped policyRevision
      const docCreate = await invoke(siteA.bundle, siteA.token, 'official.docs', 'create_doc', {
        title: 'Matrix Architecture Spec',
        contentMd: 'Confidential tri-site architecture',
      });
      expect(docCreate.status).toBe(200);
      const docId = String((docCreate.data.result?.doc as { id: string }).id);

      const linked = await reqJson<{
        ok: boolean;
        resource: { originSiteId: string; ownerWorkspaceId: string; policyRevision: number };
      }>(siteA.bundle, `/api/projects/${proj.id}/resources`, {
        method: 'POST',
        token: siteA.token,
        body: { resourceType: 'doc', resourceId: docId, title: 'Matrix Architecture Spec', accessLevel: 'read' },
      });
      expect(linked.status).toBe(201);
      expect(linked.data.resource.originSiteId).toBe(siteA.instanceFingerprint);
      expect(linked.data.resource.ownerWorkspaceId).toBe(siteA.workspaceId);

      // Verify A2 currently can read the doc
      const docBefore = await invoke(siteA.bundle, a2Token, 'official.docs', 'get_doc', { docId });
      expect(docBefore.status).toBe(200);

      // OFFBOARDING CASCADE 1: Disable A2 in auth-org
      const disableA2 = await invoke(siteA.bundle, siteA.token, 'official.auth-org', 'set_user_status', {
        userId: a2Id,
        status: 'disabled',
      });
      expect(disableA2.status).toBe(200);

      // OFFBOARDING CASCADE 2: Delete A3 in auth-org
      const deleteA3 = await invoke(siteA.bundle, siteA.token, 'official.auth-org', 'delete_user', {
        userId: a3Id,
      });
      expect(deleteA3.status).toBe(200);

      // Give async eventBus listener a short tick to settle DB cascade
      await new Promise((r) => setTimeout(r, 80));

      const detailAfterCascade = await reqJson<{
        project: { policyRevision: number };
        members: Array<{ userId: string; status: string }>;
      }>(siteA.bundle, `/api/projects/${proj.id}`, { token: siteA.token });
      expect(detailAfterCascade.status).toBe(200);
      const activeIds = detailAfterCascade.data.members.map((m) => m.userId);
      expect(activeIds).not.toContain(a2Id);
      expect(activeIds).not.toContain(a3Id);
      expect(detailAfterCascade.data.project.policyRevision).toBeGreaterThan(2);

      // A2's token is also invalidated on org disable -> cannot read project or doc
      const docAfterDisable = await invoke(siteA.bundle, a2Token, 'official.docs', 'get_doc', { docId });
      expect(docAfterDisable.status).toBeGreaterThanOrEqual(401);

      // EXPIRATION ENFORCEMENT: Expire the project via PATCH -> Carol (Site C) join MUST be rejected (403)
      const pastIso = new Date(Date.now() - 120_000).toISOString();
      const patchExpire = await reqJson<{ project: { expired: boolean; policyRevision: number } }>(
        siteA.bundle,
        `/api/projects/${proj.id}`,
        {
          method: 'PATCH',
          token: siteA.token,
          body: { expiresAt: pastIso },
        }
      );
      expect(patchExpire.status).toBe(200);
      expect(patchExpire.data.project.expired).toBe(true);

      // Note: fetch an invite string using the project code we saved before expiry
      const carolJoinExpired = await reqJson<{ error?: string }>(siteC.bundle, '/api/projects/invites/accept', {
        method: 'POST',
        token: siteC.token,
        body: { invite: proj.portableInvite },
      });
      expect(carolJoinExpired.status).toBeGreaterThanOrEqual(400);
    } finally {
      h.restoreEnv();
    }
  });

  it('Permits same-fingerprint Ed25519 key rotation across peers while freezing auto-trust on peer fingerprint conflict (domain swap)', async () => {
    const h = await createTriSiteHarness();
    try {
      const { siteA, siteB, siteC } = h;

      // 1. Site A connects & pins both Site B and Site C
      const connectB = await reqJson<{ ok: boolean; mutualVerified: boolean }>(
        siteA.bundle,
        '/api/federation/quick-connect',
        { method: 'POST', token: siteA.adminToken, body: { targetDomain: siteB.domain } }
      );
      expect(connectB.status).toBe(200);
      expect(connectB.data.ok).toBe(true);

      const connectC = await reqJson<{ ok: boolean; mutualVerified: boolean }>(
        siteA.bundle,
        '/api/federation/quick-connect',
        { method: 'POST', token: siteA.adminToken, body: { targetDomain: siteC.domain } }
      );
      expect(connectC.status).toBe(200);
      expect(connectC.data.ok).toBe(true);

      // 2. Site B performs legitimate key rotation (PRESERVES instanceFingerprint!)
      const rotateB = await reqJson<{
        ok: boolean;
        identity: { instanceFingerprint: string; publicKeyPem: string };
      }>(siteB.bundle, '/api/federation/rotate-key', {
        method: 'POST',
        token: siteB.adminToken,
      });
      expect(rotateB.status).toBe(200);
      expect(rotateB.data.identity.instanceFingerprint).toBe(siteB.instanceFingerprint);

      // Site A re-connects & exchanges project invite with rotated Site B -> MUST succeed seamlessly!
      const connectBAfterRotate = await reqJson<{ ok: boolean; mutualVerified: boolean }>(
        siteA.bundle,
        '/api/federation/quick-connect',
        { method: 'POST', token: siteA.adminToken, body: { targetDomain: siteB.domain } }
      );
      expect(connectBAfterRotate.status).toBe(200);
      expect(connectBAfterRotate.data.ok).toBe(true);
      expect(connectBAfterRotate.data.mutualVerified).toBe(true);

      const projOnB = await reqJson<{ project: { portableInvite: string } }>(siteB.bundle, '/api/projects', {
        method: 'POST',
        token: siteB.token,
        body: { name: 'Post-Rotation Cross-Site Project' },
      });
      expect(projOnB.status).toBe(201);

      const alicePreviewB = await reqJson<{ ok: boolean; projectId: string }>(
        siteA.bundle,
        '/api/projects/invites/preview',
        {
          method: 'POST',
          token: siteA.token,
          body: { invite: projOnB.data.project.portableInvite },
        }
      );
      expect(alicePreviewB.status).toBe(200);

      // 3. Domain Transfer / Server Replacement Attack on partner-c.example:
      // Boot a brand-new server claiming partner-c.example (has DIFFERENT instanceFingerprint!)
      const hijackedC = await h.bootExtraNodeForDomain(
        'partner-c.example',
        'admin_c2',
        'impostor_c',
        'Impostor C'
      );
      expect(hijackedC.instanceFingerprint).not.toBe(siteC.instanceFingerprint);

      // Site A attempts quick-connect OR S2S interaction with swapped partner-c.example -> MUST fail/freeze!
      const connectHijackedC = await reqJson<{ ok: boolean; diagnosis: string }>(
        siteA.bundle,
        '/api/federation/quick-connect',
        { method: 'POST', token: siteA.adminToken, body: { targetDomain: 'partner-c.example' } }
      );
      expect(connectHijackedC.data.ok).toBe(false);
      expect(connectHijackedC.data.diagnosis).toMatch(/指纹|fingerprint/i);

      const peersBeforeRetrust = await reqJson<{
        ok: boolean;
        peers: Array<{ domain: string; trustStatus: string; conflictFingerprint: string | null }>;
      }>(siteA.bundle, '/api/federation/peers', { token: siteA.adminToken });
      expect(peersBeforeRetrust.status).toBe(200);
      const peerC = peersBeforeRetrust.data.peers.find((p) => p.domain === 'partner-c.example');
      expect(peerC?.trustStatus).toBe('fingerprint_conflict');
      expect(peerC?.conflictFingerprint).toBe(hijackedC.instanceFingerprint);

      // Explicit admin approval re-trusts partner-c.example with the new fingerprint
      const retrustRes = await reqJson<{ ok: boolean }>(
        siteA.bundle,
        '/api/federation/peers/partner-c.example/retrust',
        { method: 'POST', token: siteA.adminToken }
      );
      expect(retrustRes.status).toBe(200);

      const connectAfterRetrust = await reqJson<{ ok: boolean }>(
        siteA.bundle,
        '/api/federation/quick-connect',
        { method: 'POST', token: siteA.adminToken, body: { targetDomain: 'partner-c.example' } }
      );
      expect(connectAfterRetrust.status).toBe(200);
      expect(connectAfterRetrust.data.ok).toBe(true);
    } finally {
      h.restoreEnv();
    }
  });

  it('Hardens v2.1 offline recovery kit with anti-replay (409), recipient block enforcement, and explicit index-vs-trust guarantees', async () => {
    const h = await createTriSiteHarness();
    try {
      const { siteA, siteB, siteC, shutDownDomains } = h;

      // 1. Alice (Site A) adds Bob (Site B) and Carol (Site C) as personal cross-site friends
      for (const peer of [
        { handle: `@${siteB.username}@${siteB.domain}`, target: siteB },
        { handle: `@${siteC.username}@${siteC.domain}`, target: siteC },
      ]) {
        const reqF = await invoke(siteA.bundle, siteA.token, 'official.auth-org', 'request_contact', {
          handle: peer.handle,
          note: 'Hi friend',
        });
        expect(reqF.status).toBe(200);
        const list = await invoke(peer.target.bundle, peer.target.token, 'official.auth-org', 'list_contacts', {});
        const inc = (
          (list.data.result?.pendingIncoming as Array<{ id: string; peerHandle: string }>) ?? []
        ).find((c) => c.peerHandle === `@${siteA.username}@${siteA.domain}`);
        expect(inc).toBeTruthy();
        const acc = await invoke(peer.target.bundle, peer.target.token, 'official.auth-org', 'respond_contact', {
          contactId: inc!.id,
          decision: 'accept',
        });
        expect(acc.status).toBe(200);
      }

      // 2. Carol (Site C) BLOCKS Alice BEFORE Alice migrates!
      const carolContacts = await invoke(siteC.bundle, siteC.token, 'official.auth-org', 'list_contacts', {});
      const aliceEntryOnC = (
        (carolContacts.data.result?.accepted as Array<{ id: string; peerHandle: string }>) ?? []
      ).find((c) => c.peerHandle === `@${siteA.username}@${siteA.domain}`);
      expect(aliceEntryOnC).toBeTruthy();
      const blk = await invoke(siteC.bundle, siteC.token, 'official.auth-org', 'block_contact', {
        contactId: aliceEntryOnC!.id,
      });
      expect(blk.status).toBe(200);

      // 3. Alice exports offline recovery kit on Site A, then Site A shuts down!
      const exported = await reqJson<{
        bundle: Record<string, unknown>;
        offlineRecoveryPrivateKeyPem: string;
      }>(siteA.bundle, '/api/identity/portability/export', {
        method: 'POST',
        token: siteA.token,
        body: { includeOfflineKey: true },
      });
      expect(exported.status).toBe(200);

      // Register a fresh account for Alice on Site B (migrated_alice) to perform recovery
      const regAliceNew = await reqJson<{
        session: { token: string; principal: { id: string } };
      }>(siteB.bundle, '/api/auth/register', {
        method: 'POST',
        body: { username: 'alice_new', displayName: 'Alice New', password: 'NewPassword123' },
      });
      expect(regAliceNew.status).toBe(201);
      const aliceNewToken = regAliceNew.data.session.token;

      shutDownDomains.add(siteA.domain);

      // 4. Offline recovery on Site B:
      // - Bob gets migration notice
      // - Carol (who BLOCKED Alice) MUST NOT receive migration notice!
      // - Explicit honesty flags returned
      const recoverRes = await reqJson<{
        ok: boolean;
        identityIndexRestored: boolean;
        trustRelationshipsAutoRestored: boolean;
        requiresRecipientApproval: boolean;
        enterprisePermissionsInherited: boolean;
        deliveries: Array<{ peerHandle: string; delivered: boolean; error?: string }>;
      }>(siteB.bundle, '/api/identity/portability/import-recover', {
        method: 'POST',
        token: aliceNewToken,
        body: {
          bundle: exported.data.bundle,
          offlineRecoveryPrivateKeyPem: exported.data.offlineRecoveryPrivateKeyPem,
          reason: 'site_shutdown',
          notifyContacts: true,
        },
      });
      expect(recoverRes.status).toBe(200);
      expect(recoverRes.data.identityIndexRestored).toBe(true);
      expect(recoverRes.data.trustRelationshipsAutoRestored).toBe(false);
      expect(recoverRes.data.requiresRecipientApproval).toBe(true);
      expect(recoverRes.data.enterprisePermissionsInherited).toBe(false);

      const bobDelivery = recoverRes.data.deliveries.find(
        (d) => d.peerHandle === `@${siteB.username}@${siteB.domain}`
      );
      const carolDelivery = recoverRes.data.deliveries.find(
        (d) => d.peerHandle === `@${siteC.username}@${siteC.domain}`
      );
      expect(bobDelivery?.delivered).toBe(true);
      expect(carolDelivery?.delivered).toBe(false);

      // Carol has zero pending migration notices
      const carolOverview = await reqJson<{ migrationNotices: unknown[] }>(
        siteC.bundle,
        '/api/identity/portability/overview',
        { token: siteC.token }
      );
      expect(carolOverview.data.migrationNotices.length).toBe(0);

      // Anti-replay + expiry verification: sending the exact same signed statementId twice fails with HTTP 409!
      const { signHttpRequest } = await import('@nebulaloom/security');
      const { generateKeyPairSync, createHash, sign } = await import('node:crypto');
      const { publicKey, privateKey } = generateKeyPairSync('ed25519');
      const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
      const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
      const recoveryFp = createHash('sha256')
        .update(pubPem.trim())
        .digest('hex')
        .slice(0, 32)
        .match(/.{1,4}/g)!
        .join(':')
        .toUpperCase();
      const sortObj = (v: unknown): unknown =>
        Array.isArray(v)
          ? v.map(sortObj)
          : v && typeof v === 'object'
            ? Object.fromEntries(
                Object.entries(v as Record<string, unknown>)
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([k, val]) => [k, sortObj(val)])
              )
            : v;
      const makeSignedStmt = (overrides: Record<string, unknown> = {}) => {
        const unsignedStmt = {
          statementId: `stmt_replay_test_${Date.now()}`,
          oldHandle: `@bob_old@${siteA.domain}`,
          oldDomain: siteA.domain,
          newHandle: `@${siteB.username}@${siteB.domain}`,
          newDomain: siteB.domain,
          newDisplayName: 'Bob Replay Test',
          recoveryPublicKeyPem: pubPem,
          recoveryFingerprint: recoveryFp,
          reason: 'migration',
          note: 'test anti-replay',
          issuedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          ...overrides,
        };
        const sig = sign(null, Buffer.from(JSON.stringify(sortObj(unsignedStmt)), 'utf8'), privPem).toString('base64');
        return { ...unsignedStmt, signature: sig };
      };

      const siteBPrivPem = await siteB.bundle.kernel.getInstancePrivateKeyPem();
      const sendS2sStmt = async (stmt: Record<string, unknown>) => {
        const payloadStr = JSON.stringify({
          targetUsername: siteC.username,
          statement: stmt,
        });
        const s2sHeaders = signHttpRequest({
          method: 'POST',
          path: '/api/federation/v1/identity-migration-notice',
          body: payloadStr,
          origin: siteB.domain,
          privateKeyPem: siteBPrivPem,
        });
        return siteC.bundle.app.request('/api/federation/v1/identity-migration-notice', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...s2sHeaders },
          body: payloadStr,
        });
      };

      const validStmt = makeSignedStmt();
      const firstS2s = await sendS2sStmt(validStmt);
      expect(firstS2s.status).toBe(200);
      const secondReplayS2s = await sendS2sStmt(validStmt);
      expect(secondReplayS2s.status).toBe(409);

      // Expired migration statement MUST also be rejected with 409
      const expiredStmt = makeSignedStmt({
        statementId: `stmt_expired_${Date.now()}`,
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const expiredS2s = await sendS2sStmt(expiredStmt);
      expect(expiredS2s.status).toBe(409);
    } finally {
      h.restoreEnv();
    }
  });
});
