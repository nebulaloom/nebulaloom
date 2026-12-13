import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';
import { parseScan, projectQrValue } from '../apps/web/src/lib/scan';

describe('NebulaLoom v2.0.0: Cross-Site Project Spaces, External Isolation & Project AI Boundary', () => {
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()?.kernel.close();
  });

  async function reqJson<T = Record<string, unknown>>(
    bundle: ServerBundle,
    path: string,
    opts?: { method?: string; token?: string; body?: unknown }
  ): Promise<{ status: number; data: T; headers: Headers }> {
    const headers: Record<string, string> = {};
    if (opts?.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await bundle.app.request(path, {
      method: opts?.method ?? 'GET',
      headers,
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as T;
    return { status: res.status, data, headers: res.headers };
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

  async function bootFederatedPair() {
    const prevMode = process.env.NEBULALOOM_DEPLOYMENT_MODE;
    process.env.NEBULALOOM_DEPLOYMENT_MODE = 'cloud-multi-tenant';

    const registry = new Map<string, ServerBundle>();
    const federationFetchFn: typeof fetch = async (input, init) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const u = new URL(urlStr);
      const target = registry.get(u.host.toLowerCase());
      if (!target) {
        return new Response(JSON.stringify({ error: `Unknown host ${u.host}` }), {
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

    const bootNode = async (domain: string, adminUser: string, memberUser: string, memberName: string) => {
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

      // Enable federation on this site
      const fedCfg = await reqJson(bundle, '/api/federation/config', {
        method: 'PUT',
        token: adminSess.token,
        body: { publicDomain: domain, federationEnabled: true },
      });
      expect(fedCfg.status).toBe(200);

      // Register member (creates their own org workspace)
      const reg = await reqJson<{
        session: { token: string; principal: { id: string; username: string; workspaceId: string } };
      }>(bundle, '/api/auth/register', {
        method: 'POST',
        body: {
          username: memberUser,
          displayName: memberName,
          password: 'UserPassword123',
        },
      });
      expect(reg.status).toBe(201);

      return {
        domain,
        bundle,
        adminToken: adminSess.token,
        userToken: reg.data.session.token,
        userId: reg.data.session.principal.id,
        workspaceId: reg.data.session.principal.workspaceId,
        username: reg.data.session.principal.username,
      };
    };

    try {
      const hostSite = await bootNode('official.example', 'admin_host', 'alice', 'Alice Host');
      const partnerSite = await bootNode('partner.example', 'admin_partner', 'bob', 'Bob Partner');
      return {
        hostSite,
        partnerSite,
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

  it('Advertises cap:projects/v1 and additive federation project endpoints', async () => {
    const ctx = await bootFederatedPair();
    try {
      const health = await reqJson<{ capabilities: string[] }>(ctx.hostSite.bundle, '/api/health');
      expect(health.status).toBe(200);
      expect(health.data.capabilities).toContain('cap:projects/v1');

      const wellKnown = await reqJson<{
        endpoints: { projectPreview?: string; projectJoin?: string; projectLeave?: string };
      }>(ctx.hostSite.bundle, '/.well-known/nebulaloom-federation.json');
      expect(wellKnown.status).toBe(200);
      expect(wellKnown.data.endpoints.projectPreview).toBe('/api/federation/v1/project-invite-preview');
      expect(wellKnown.data.endpoints.projectJoin).toBe('/api/federation/v1/project-join');
      expect(wellKnown.data.endpoints.projectLeave).toBe('/api/federation/v1/project-leave');
    } finally {
      ctx.restoreEnv();
    }
  });

  it('Enforces full cross-site project lifecycle: preview, join, SSO redirectPath, strict external isolation, Project AI boundary & atomic revocation', async () => {
    const ctx = await bootFederatedPair();
    try {
      const { hostSite, partnerSite } = ctx;

      // 1. Alice creates a Cross-Site Project Space on official.example
      const createRes = await reqJson<{
        ok: boolean;
        project: {
          id: string;
          name: string;
          inviteCode: string;
          inviteLink: string;
          channelId: string;
        };
      }>(hostSite.bundle, '/api/projects', {
        method: 'POST',
        token: hostSite.userToken,
        body: {
          name: 'Q4 联合交付项目',
          description: '与外部伙伴联合推进交付与验收',
          externalJoinPolicy: 'open',
        },
      });
      expect(createRes.status).toBe(201);
      const project = createRes.data.project;
      expect(project.inviteCode).toMatch(/^PRJ-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      expect(project.inviteLink).toContain(`https://official.example/?projectInvite=${project.inviteCode}`);
      expect(project.channelId).toBeTruthy();

      // 2. Alice creates 3 docs in her workspace:
      //    (a) internalSecretDoc with org_edit (MUST NEVER be visible to external project collaborators!)
      //    (b) projectDoc (private, explicitly linked to the project)
      //    (c) independentDoc (private, later explicitly shared outside project to prove atomic revoke preserves it)
      const secretDocRes = await invoke(hostSite.bundle, hostSite.userToken, 'official.docs', 'create_doc', {
        title: '公司薪酬与内部财务机密',
        contentMd: 'SECRET_COMPENSATION_998877',
      });
      expect(secretDocRes.status).toBe(200);
      const secretDocId = (secretDocRes.data.result?.doc as { id: string }).id;
      await invoke(hostSite.bundle, hostSite.userToken, 'official.docs', 'update_share_settings', {
        docId: secretDocId,
        visibility: 'org_edit',
      });

      const projectDocRes = await invoke(hostSite.bundle, hostSite.userToken, 'official.docs', 'create_doc', {
        title: '联合交付里程碑方案',
        contentMd: 'Milestone M1: Launch cross-site project space',
      });
      expect(projectDocRes.status).toBe(200);
      const projectDocId = (projectDocRes.data.result?.doc as { id: string }).id;

      const independentDocRes = await invoke(hostSite.bundle, hostSite.userToken, 'official.docs', 'create_doc', {
        title: '长期独立商务协议',
        contentMd: 'Master Services Agreement (independent grant)',
      });
      expect(independentDocRes.status).toBe(200);
      const independentDocId = (independentDocRes.data.result?.doc as { id: string }).id;

      // Link projectDoc, create project task, send project chat message
      const linkDocRes = await reqJson(hostSite.bundle, `/api/projects/${project.id}/resources`, {
        method: 'POST',
        token: hostSite.userToken,
        body: { resourceType: 'doc', resourceId: projectDocId, accessLevel: 'edit' },
      });
      expect(linkDocRes.status).toBe(201);

      const taskRes = await reqJson<{ ok: boolean; task: { id: string } }>(
        hostSite.bundle,
        `/api/projects/${project.id}/tasks`,
        {
          method: 'POST',
          token: hostSite.userToken,
          body: { title: '完成跨站联调验收', priority: 'high' },
        }
      );
      expect(taskRes.status).toBe(201);
      const taskId = taskRes.data.task.id;

      const chatRes = await reqJson(hostSite.bundle, `/api/projects/${project.id}/chat`, {
        method: 'POST',
        token: hostSite.userToken,
        body: { text: '欢迎加入 Q4 联合交付项目！' },
      });
      expect(chatRes.status).toBe(200);

      // 3. Bob on partner.example previews the cross-site project invite BEFORE confirming
      const previewRes = await reqJson<{
        ok: boolean;
        kind: string;
        name: string;
        domain: string;
        resourceSummary: { docs: number; tasks: number; meetings: number };
        members?: unknown;
      }>(partnerSite.bundle, '/api/projects/invites/preview', {
        method: 'POST',
        token: partnerSite.userToken,
        body: { invite: project.inviteLink },
      });
      expect(previewRes.status).toBe(200);
      expect(previewRes.data.kind).toBe('federated');
      expect(previewRes.data.name).toBe('Q4 联合交付项目');
      expect(previewRes.data.domain).toBe('official.example');
      expect(previewRes.data.resourceSummary).toEqual({ docs: 1, tasks: 1, meetings: 0 });
      // Privacy check: preview never exposes member directory
      expect(previewRes.data.members).toBeUndefined();

      // 4. Bob confirms and joins the cross-site project
      const acceptRes = await reqJson<{
        ok: boolean;
        kind: string;
        remoteProject: { id: string; remoteProjectId: string; remoteDomain: string };
        membership: { userId: string; role: string; federatedHandle: string };
      }>(partnerSite.bundle, '/api/projects/invites/accept', {
        method: 'POST',
        token: partnerSite.userToken,
        body: { invite: project.inviteLink },
      });
      expect(acceptRes.status).toBe(200);
      expect(acceptRes.data.kind).toBe('federated');
      expect(acceptRes.data.remoteProject.remoteProjectId).toBe(project.id);
      const bobShadowUserId = acceptRes.data.membership.userId;
      const remoteProjectRecordId = acceptRes.data.remoteProject.id;

      // Grant Bob an independent explicit doc permission on independentDoc BEFORE linking it to the project
      const indepGrant = await invoke(
        hostSite.bundle,
        hostSite.userToken,
        'official.docs',
        'upsert_doc_collaborator',
        {
          docId: independentDocId,
          principalId: bobShadowUserId,
          displayName: 'Bob Partner',
          username: '@bob@partner.example',
          accessLevel: 'view',
        }
      );
      expect(indepGrant.status).toBe(200);

      // Now also link independentDoc to the project (ledger should mark had_prior_grant = true)
      const linkIndepRes = await reqJson(hostSite.bundle, `/api/projects/${project.id}/resources`, {
        method: 'POST',
        token: hostSite.userToken,
        body: { resourceType: 'doc', resourceId: independentDocId, accessLevel: 'read' },
      });
      expect(linkIndepRes.status).toBe(201);

      // 5. Bob launches 1-click SSO from partner.example -> official.example
      const ssoLaunch1 = await reqJson<{
        ok: boolean;
        ticket: string;
        launchUrl: string;
        redirectPath: string;
      }>(partnerSite.bundle, `/api/projects/remote/${remoteProjectRecordId}/sso-launch`, {
        method: 'POST',
        token: partnerSite.userToken,
      });
      expect(ssoLaunch1.status).toBe(200);
      expect(ssoLaunch1.data.redirectPath).toBe(`/projects?projectId=${encodeURIComponent(project.id)}`);

      // Verify browser SSO redirect lands directly on /projects?projectId=...
      const browserRedirect = await hostSite.bundle.app.request(
        `/api/auth/federated-sso?ticket=${encodeURIComponent(ssoLaunch1.data.ticket)}`
      );
      expect(browserRedirect.status).toBe(302);
      expect(browserRedirect.headers.get('location')).toBe(`/projects?projectId=${encodeURIComponent(project.id)}`);

      // Verify native single-use JSON ticket exchange & replay rejection
      const ssoLaunch2 = await reqJson<{ ticket: string }>(
        partnerSite.bundle,
        `/api/projects/remote/${remoteProjectRecordId}/sso-launch`,
        { method: 'POST', token: partnerSite.userToken }
      );
      const nativeEx = await reqJson<{ ok: boolean; token: string; redirectPath: string }>(
        hostSite.bundle,
        '/api/auth/federated-sso/exchange',
        { method: 'POST', body: { ticket: ssoLaunch2.data.ticket } }
      );
      expect(nativeEx.status).toBe(200);
      expect(nativeEx.data.redirectPath).toBe(`/projects?projectId=${encodeURIComponent(project.id)}`);
      const bobHostToken = nativeEx.data.token;

      // Replaying the same ticket MUST fail with 401
      const replayEx = await reqJson(hostSite.bundle, '/api/auth/federated-sso/exchange', {
        method: 'POST',
        body: { ticket: ssoLaunch2.data.ticket },
      });
      expect(replayEx.status).toBe(401);

      // 6. Verify Bob CAN collaborate inside the project (detail, chat, task, linked doc)
      const bobDetail = await reqJson<{
        project: { id: string; myRole: string };
        recentMessages: Array<{ text: string }>;
      }>(hostSite.bundle, `/api/projects/${project.id}`, { token: bobHostToken });
      expect(bobDetail.status).toBe(200);
      expect(bobDetail.data.project.myRole).toBe('collaborator');
      expect(bobDetail.data.recentMessages.some((m) => m.text.includes('Q4 联合交付项目'))).toBe(true);

      const bobChat = await reqJson(hostSite.bundle, `/api/projects/${project.id}/chat`, {
        method: 'POST',
        token: bobHostToken,
        body: { text: '收到，partner.example 已到位！' },
      });
      expect(bobChat.status).toBe(200);

      const bobTaskUpdate = await reqJson(hostSite.bundle, `/api/projects/${project.id}/tasks/${taskId}`, {
        method: 'PATCH',
        token: bobHostToken,
        body: { status: 'in_progress' },
      });
      expect(bobTaskUpdate.status).toBe(200);

      const bobReadLinkedDoc = await invoke(hostSite.bundle, bobHostToken, 'official.docs', 'get_doc', {
        docId: projectDocId,
      });
      expect(bobReadLinkedDoc.status).toBe(200);
      expect((bobReadLinkedDoc.data.result?.doc as { title: string }).title).toBe('联合交付里程碑方案');

      // 7. STRICT EXTERNAL ISOLATION CHECKS (Must NEVER leak host org internal data!)
      // (a) Cannot read host's unlinked org_edit secretDoc
      const bobReadSecretDoc = await invoke(hostSite.bundle, bobHostToken, 'official.docs', 'get_doc', {
        docId: secretDocId,
      });
      expect(bobReadSecretDoc.status).toBe(403);

      const bobListDocs = await invoke(hostSite.bundle, bobHostToken, 'official.docs', 'list_docs', {});
      expect(bobListDocs.status).toBe(200);
      const bobDocIds = ((bobListDocs.data.result?.docs as Array<{ id: string }>) ?? []).map((d) => d.id);
      expect(bobDocIds).toContain(projectDocId);
      expect(bobDocIds).not.toContain(secretDocId);

      // (b) Cannot see or read host org's '*' 全员协同大厅 channel
      const aliceChannels = await invoke(hostSite.bundle, hostSite.userToken, 'official.im', 'list_channels', {});
      const hostAllHands = (
        (aliceChannels.data.result?.channels as Array<{ id: string; memberIds?: string[] }>) ?? []
      ).find((ch) => (ch.memberIds ?? []).includes('*'));
      expect(hostAllHands).toBeTruthy();

      const bobChannels = await invoke(hostSite.bundle, bobHostToken, 'official.im', 'list_channels', {});
      expect(bobChannels.status).toBe(200);
      const bobChannelIds = ((bobChannels.data.result?.channels as Array<{ id: string }>) ?? []).map((ch) => ch.id);
      expect(bobChannelIds).toContain(project.channelId);
      expect(bobChannelIds).not.toContain(hostAllHands!.id);

      const bobPeekAllHands = await invoke(hostSite.bundle, bobHostToken, 'official.im', 'list_messages', {
        channelId: hostAllHands!.id,
      });
      expect(bobPeekAllHands.status).toBe(403);

      // (c) External collaborator cannot create new projects inside host workspace
      const bobCreateProj = await reqJson(hostSite.bundle, '/api/projects', {
        method: 'POST',
        token: bobHostToken,
        body: { name: 'Unauthorized Host Project' },
      });
      expect(bobCreateProj.status).toBe(403);

      // 8. PROJECT AI ASSISTANT STRICT PERMISSION BOUNDARY
      // Default policy allows external members, scoped strictly to project data
      const bobAiOk = await reqJson<{
        ok: boolean;
        reply: string;
        boundary: { allowedResourceTypes: string[]; citedSources: Array<{ type: string; count: number }> };
      }>(hostSite.bundle, `/api/projects/${project.id}/ai-chat`, {
        method: 'POST',
        token: bobHostToken,
        body: { prompt: '请汇总当前项目进展' },
      });
      expect(bobAiOk.status).toBe(200);
      expect(bobAiOk.data.reply).toContain('Q4 联合交付项目');
      expect(bobAiOk.data.reply).not.toContain('SECRET_COMPENSATION_998877');

      // Restrict AI policy: disallow external members & allow ONLY 'tasks'
      const restrictAi = await reqJson(hostSite.bundle, `/api/projects/${project.id}`, {
        method: 'PATCH',
        token: hostSite.userToken,
        body: {
          aiPolicy: {
            enabled: true,
            allowExternalMembers: false,
            allowedResourceTypes: ['tasks'],
          },
        },
      });
      expect(restrictAi.status).toBe(200);

      // External partner is now blocked from Project AI
      const bobAiBlocked = await reqJson(hostSite.bundle, `/api/projects/${project.id}/ai-chat`, {
        method: 'POST',
        token: bobHostToken,
        body: { prompt: '帮我查一下任务' },
      });
      expect(bobAiBlocked.status).toBe(403);

      // Host owner still succeeds and citedSources strictly respects ['tasks']
      const aliceAiTasksOnly = await reqJson<{
        boundary: { citedSources: Array<{ type: string; count: number }> };
      }>(hostSite.bundle, `/api/projects/${project.id}/ai-chat`, {
        method: 'POST',
        token: hostSite.userToken,
        body: { prompt: '只看待办进度' },
      });
      expect(aliceAiTasksOnly.status).toBe(200);
      expect(aliceAiTasksOnly.data.boundary.citedSources.map((s) => s.type)).toEqual(['tasks']);

      // Disable Project AI completely
      await reqJson(hostSite.bundle, `/api/projects/${project.id}`, {
        method: 'PATCH',
        token: hostSite.userToken,
        body: { aiPolicy: { enabled: false, allowExternalMembers: false, allowedResourceTypes: ['tasks'] } },
      });
      const aliceAiDisabled = await reqJson(hostSite.bundle, `/api/projects/${project.id}/ai-chat`, {
        method: 'POST',
        token: hostSite.userToken,
        body: { prompt: '还在吗' },
      });
      expect(aliceAiDisabled.status).toBe(403);

      // 9. ATOMIC REVOCATION ON REMOTE LEAVE (Must revoke project doc + session, preserve independent doc grant!)
      const remoteLeave = await reqJson<{ ok: boolean; remoteNotified: boolean }>(
        partnerSite.bundle,
        `/api/projects/remote/${remoteProjectRecordId}/leave`,
        { method: 'POST', token: partnerSite.userToken }
      );
      expect(remoteLeave.status).toBe(200);
      expect(remoteLeave.data.remoteNotified).toBe(true);

      // Bob's old host session token MUST now be immediately rejected (401)
      const bobAfterLeave = await reqJson(hostSite.bundle, `/api/projects/${project.id}`, {
        token: bobHostToken,
      });
      expect(bobAfterLeave.status).toBe(401);

      // Verify projectDoc collaborator was revoked, while independentDoc collaborator was PRESERVED!
      const projDocShare = await invoke(hostSite.bundle, hostSite.userToken, 'official.docs', 'get_share_settings', {
        docId: projectDocId,
      });
      const projDocMembers = ((projDocShare.data.result?.members as Array<{ principalId: string }>) ?? []).map(
        (m) => m.principalId
      );
      expect(projDocMembers).not.toContain(bobShadowUserId);

      const indepDocShare = await invoke(hostSite.bundle, hostSite.userToken, 'official.docs', 'get_share_settings', {
        docId: independentDocId,
      });
      const indepDocMembers = ((indepDocShare.data.result?.members as Array<{ principalId: string }>) ?? []).map(
        (m) => m.principalId
      );
      expect(indepDocMembers).toContain(bobShadowUserId);

      // 10. ARCHIVE & RESTORE LIFECYCLE
      // Re-join Bob first so we can verify archive atomically revokes external members
      const rejoinRes = await reqJson(partnerSite.bundle, '/api/projects/invites/accept', {
        method: 'POST',
        token: partnerSite.userToken,
        body: { invite: project.inviteLink },
      });
      expect(rejoinRes.status).toBe(200);

      const archiveRes = await reqJson<{ ok: boolean; revokedExternalMembers: number; project: { status: string } }>(
        hostSite.bundle,
        `/api/projects/${project.id}/archive`,
        { method: 'POST', token: hostSite.userToken, body: { revokeExternal: true } }
      );
      expect(archiveRes.status).toBe(200);
      expect(archiveRes.data.project.status).toBe('archived');
      expect(archiveRes.data.revokedExternalMembers).toBe(1);

      // External join against archived project MUST fail
      const previewArchived = await reqJson(partnerSite.bundle, '/api/projects/invites/preview', {
        method: 'POST',
        token: partnerSite.userToken,
        body: { invite: project.inviteLink },
      });
      expect(previewArchived.status).toBeGreaterThanOrEqual(400);

      // Restore returns project to active
      const restoreRes = await reqJson<{ ok: boolean; project: { status: string } }>(
        hostSite.bundle,
        `/api/projects/${project.id}/restore`,
        { method: 'POST', token: hostSite.userToken }
      );
      expect(restoreRes.status).toBe(200);
      expect(restoreRes.data.project.status).toBe('active');
    } finally {
      ctx.restoreEnv();
    }
  });

  it('Parses project space QR codes and links under strict scan trust boundary', () => {
    const code = 'PRJ-ABCD-2345';
    expect(parseScan(projectQrValue(code))).toEqual({ kind: 'project', invite: code, domain: '' });
    for (const raw of [
      projectQrValue(code, 'app.nebulaloom.com'),
      `nl-proj://app.nebulaloom.com/${code}`,
      `${code}@app.nebulaloom.com`,
      `https://app.nebulaloom.com/?projectCode=${code}`,
    ]) {
      expect(parseScan(raw)).toEqual({
        kind: 'project',
        invite: `${code}@app.nebulaloom.com`,
        domain: 'app.nebulaloom.com',
      });
    }
    // Reject malformed/ambiguous project links
    expect(parseScan(`https://app.nebulaloom.com/?projectInvite=${code}&extra=1`)).toBeNull();
    expect(parseScan(`https://app.nebulaloom.com/projects?projectInvite=${code}`)).toBeNull();
    expect(parseScan(`https://bad..host/?projectInvite=${code}`)).toBeNull();
  });
});
