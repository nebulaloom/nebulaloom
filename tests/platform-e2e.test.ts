import { afterEach, describe, expect, it } from 'vitest';
import { definePlugin } from '@nebulaloom/sdk';
import { issueOfflineLicense } from '@nebulaloom/security';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('NebulaLoom Platform End-to-End Integration', () => {
  const serversToClose: ServerBundle[] = [];

  afterEach(async () => {
    while (serversToClose.length > 0) {
      const s = serversToClose.pop();
      await s?.kernel.close();
    }
  });

  async function bootTestPlatform(safeMode = false) {
    const bundle = await createNebulaLoomServer({ safeMode });
    serversToClose.push(bundle);
    return bundle;
  }

  it('Zero-config mode -> Cross-plugin IM + OA interactive cards + Plugin-to-Plugin Hook extension', async () => {
    const { kernel } = await bootTestPlatform();

    // 1. Starts in zero-config personal single-user mode
    expect(kernel.getIdentityProvider().mode).toBe('local-single-user');
    const owner = (await kernel.resolvePrincipal())!;
    expect(owner.isLocalSingleUser).toBe(true);

    // 2. Register a downstream extension plugin that extends OA's `beforeApprove` hook WITHOUT modifying OA!
    const financeGuardPlugin = definePlugin({
      manifest: {
        id: 'acme.finance-budget-guard',
        name: '财务超额预算校验扩展',
        version: '1.0.0',
        description: '扩展 OA 审批插件：单笔金额超过 50,000 元自动拦截',
        hooks: { expose: [], subscribe: ['oa.approval.beforeApprove'] },
      },
      setup(ctx) {
        ctx.hooks.on<{ amount: number; vetoed: boolean; vetoReason: string }>(
          'oa.approval.beforeApprove',
          (payload) => {
            if (payload.amount > 50000) {
              return { ...payload, vetoed: true, vetoReason: '单笔超过 50,000 元需走 CFO 线下预算会签' };
            }
            return payload;
          }
        );
      },
    });
    await kernel.registerPlugin(financeGuardPlugin, { origin: 'local' });
    await kernel.enablePlugin('acme.finance-budget-guard', owner);

    // 3. Create an approval via OA -> automatically sends A2UI Interactive Card to IM group!
    const createdNormal = await kernel.invokeAction<{
      approval: { id: string; cardId: string };
      cardSentToChannel: boolean;
    }>(
      'official.oa-approval',
      'create_approval',
      { type: 'expense', title: '云服务器采购', amount: 3500, reason: '测试环境', channelId: 'chn_general' },
      owner
    );
    expect(createdNormal.cardSentToChannel).toBe(true);

    const msgsBefore = await kernel.invokeAction<{
      messages: Array<{ type: string; card?: { cardId: string; header: { badge?: string } } }>;
    }>('official.im', 'list_messages', { channelId: 'chn_general' }, owner);
    const cardMsg = msgsBefore.messages.find((m) => m.card?.cardId === createdNormal.approval.cardId);
    expect(cardMsg?.card?.header.badge).toBe('审批中');

    // 4. Approve the normal request -> live updates the A2UI card inside IM chat!
    await kernel.invokeAction(
      'official.oa-approval',
      'decide_approval',
      { approvalId: createdNormal.approval.id, decision: 'approved', comment: '同意' },
      owner
    );
    const msgsAfter = await kernel.invokeAction<{
      messages: Array<{ type: string; card?: { cardId: string; header: { badge?: string } } }>;
    }>('official.im', 'list_messages', { channelId: 'chn_general' }, owner);
    const updatedCardMsg = msgsAfter.messages.find((m) => m.card?.cardId === createdNormal.approval.cardId);
    expect(updatedCardMsg?.card?.header.badge).toBe('已通过');

    // 5. Over-budget approval is vetoed by the downstream extension plugin!
    const createdHuge = await kernel.invokeAction<{ approval: { id: string } }>(
      'official.oa-approval',
      'create_approval',
      { type: 'expense', title: 'GPU 集群采购', amount: 120000, reason: '大额预算' },
      owner
    );
    await expect(
      kernel.invokeAction(
        'official.oa-approval',
        'decide_approval',
        { approvalId: createdHuge.approval.id, decision: 'approved' },
        owner
      )
    ).rejects.toThrow(/CFO 线下预算会签/);
  });

  it('Seamless upgrade from Personal Mode -> Enterprise Multi-User RBAC with dynamic role permissions', async () => {
    const { kernel } = await bootTestPlatform();
    const localOwner = (await kernel.resolvePrincipal())!;

    // Enable official.auth-org -> immediately upgrades platform to multi-user auth!
    await kernel.enablePlugin('official.auth-org', localOwner);
    expect(kernel.getIdentityProvider().mode).toBe('multi-user');
    expect(await kernel.resolvePrincipal(null)).toBeNull();

    // Initialize super admin
    const adminSession = await kernel.invokeAction<{ token: string; principal: typeof localOwner }>(
      'official.auth-org',
      'setup_admin',
      { username: 'admin', displayName: '管理员', password: 'AdminPassword123' },
      localOwner
    );
    const admin = (await kernel.resolvePrincipal(adminSession.token))!;
    expect(admin.username).toBe('admin');

    // Create a restricted intern user
    await kernel.invokeAction(
      'official.auth-org',
      'create_user',
      { username: 'intern1', displayName: '实习生小王', password: 'InternPassword123', roles: ['intern'] },
      admin
    );
    const internSession = await kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'intern1', password: 'InternPassword123' },
      localOwner
    );
    const intern = (await kernel.resolvePrincipal(internSession.token))!;

    // Intern CAN send messages, CANNOT create group chats or approve OA requests
    await expect(
      kernel.invokeAction('official.im', 'send_message', { channelId: 'chn_general', text: '大家好' }, intern)
    ).resolves.toBeDefined();

    await expect(
      kernel.invokeAction('official.im', 'create_group', { name: '非法自建群' }, intern)
    ).rejects.toThrow(/lacks required permission "im.group.create"/);

    // Admin dynamically grants `im.group.create` to `intern` role -> immediately takes effect!
    await kernel.invokeAction(
      'official.auth-org',
      'upsert_role',
      {
        key: 'intern',
        name: '实习生',
        permissions: ['org.directory.read', 'im.chat.read', 'im.message.send', 'im.group.create'],
      },
      admin
    );
    const refreshedIntern = (await kernel.resolvePrincipal(internSession.token))!;
    const grp = await kernel.invokeAction<{ channel: { id: string } }>(
      'official.im',
      'create_group',
      { name: '获批项目讨论群' },
      refreshedIntern
    );
    expect(grp.channel.id).toContain('chn_grp_');

    // Self-service profile update & password change (scrypt verified)
    const updatedProfile = await kernel.invokeAction<{
      user: { displayName: string; email?: string };
    }>(
      'official.auth-org',
      'update_profile',
      { displayName: '正式工程师小王', email: 'wang@company.com' },
      refreshedIntern
    );
    expect(updatedProfile.user.displayName).toBe('正式工程师小王');
    expect(updatedProfile.user.email).toBe('wang@company.com');

    await expect(
      kernel.invokeAction(
        'official.auth-org',
        'change_password',
        { currentPassword: 'WrongPassword', newPassword: 'NewPassword456' },
        refreshedIntern
      )
    ).rejects.toThrow(/当前密码不正确/);

    await kernel.invokeAction(
      'official.auth-org',
      'change_password',
      { currentPassword: 'InternPassword123', newPassword: 'NewPassword456' },
      refreshedIntern
    );
    const relogin = await kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'intern1', password: 'NewPassword456' },
      localOwner
    );
    expect(relogin.token).toBeTruthy();
  });

  it('Commercial Sidecar Plugin requires valid Ed25519 offline license & injects IM Header Slot', async () => {
    const { kernel } = await bootTestPlatform();
    const owner = (await kernel.resolvePrincipal())!;

    const commercialSidecarFixture = definePlugin({
      manifest: {
        id: 'acme.commercial-sidecar',
        name: '企业商业扩展（离线授权测试）',
        version: '1.0.0',
        description: '验证 Ed25519 离线商业授权与 IM 顶栏插槽注入',
        runtime: 'sidecar-bridge',
        pricing: {
          model: 'commercial',
          licenseCheck: 'ed25519-offline',
          priceLabel: '商业离线授权',
        },
        ui: {
          navItems: [],
          exposeSlots: [],
          injectSlots: [
            {
              targetSlot: 'im.header.actions',
              id: 'acme_sidecar_slot_action',
              label: '商业扩展动作',
              action: 'ping',
            },
          ],
        },
      },
      setup(ctx) {
        ctx.actions.register('ping', async () => ({ ok: true }));
      },
    });
    await kernel.registerPlugin(commercialSidecarFixture, { origin: 'marketplace' });

    // Enabling without license fails
    await expect(kernel.enablePlugin('acme.commercial-sidecar', owner)).rejects.toThrow(
      /valid offline Ed25519 license/
    );

    // Issue real Ed25519 offline license bound to this instance fingerprint
    const licenseToken = issueOfflineLicense(
      {
        licenseId: 'lic_sidecar_demo',
        pluginId: 'acme.commercial-sidecar',
        orgId: 'org_demo',
        instanceFingerprint: kernel.instanceFingerprint,
        plan: 'enterprise',
        maxSeats: 100,
        features: ['sidecar'],
        issuedAt: new Date(Date.now() - 1000).toISOString(),
        expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      },
      kernel.devHubPrivateKeyPem!
    );

    await kernel.enablePlugin('acme.commercial-sidecar', owner, { licenseToken });
    const ui = await kernel.getUiBootstrap(owner);
    expect(ui.slots['im.header.actions']?.some((s) => s.id === 'acme_sidecar_slot_action')).toBe(true);
  });

  it('AI Harness hard-intercepts critical tools for Human-in-the-Loop approval & prevents replay', async () => {
    const { kernel, agentHarness } = await bootTestPlatform();
    const owner = (await kernel.resolvePrincipal())!;

    // 1. AI creates an approval (write risk -> executes directly)
    const turn1 = await agentHarness.runTurn({
      principal: owner,
      message: '帮我发起一笔 1500 元的办公采购报销审批',
    });
    expect(turn1.executedTools.length).toBe(1);
    expect(turn1.pendingApprovals.length).toBe(0);

    // 2. AI tries to approve it (critical risk -> MUST be hard-intercepted!)
    const turn2 = await agentHarness.runTurn({
      principal: owner,
      sessionId: turn1.session.id,
      message: '批准审批单 latest',
    });
    expect(turn2.executedTools.length).toBe(0);
    expect(turn2.pendingApprovals.length).toBe(1);
    const ticket = turn2.pendingApprovals[0]!;

    // 3. Another user cannot approve owner's ticket
    const imposter = { ...owner, id: 'usr_attacker', username: 'attacker' };
    await expect(
      agentHarness.resolveApprovalTicket(ticket.ticketId, 'approve', imposter)
    ).rejects.toThrow(/Only the originating user/);

    // 4. Owner confirms -> executes atomically, and replay is rejected!
    const confirmed = await agentHarness.resolveApprovalTicket(ticket.ticketId, 'approve', owner);
    expect((confirmed.result as { approval: { status: string } }).approval.status).toBe('approved');
    await expect(
      agentHarness.resolveApprovalTicket(ticket.ticketId, 'approve', owner)
    ).rejects.toThrow(/already consumed/);
  });

  it('Plugin Studio generates, security-scans, sandboxes, and hot-installs a brand-new business plugin', async () => {
    const { kernel, pluginStudio } = await bootTestPlatform();
    const owner = (await kernel.resolvePrincipal())!;

    const draft = await pluginStudio.generateDraft({
      prompt: '帮我做一个 IT 故障报修工单插件',
      principal: owner,
    });
    expect(draft.sandboxCompileOk).toBe(true);
    expect(draft.scanReport?.passed).toBe(true);

    // Injecting forbidden process.env fails validation & blocks publishing
    const badDraft = pluginStudio.validateDraft(
      draft.draftId,
      `${draft.sourceCode}\nconst leaked = process.env.SECRET;`
    );
    expect(badDraft.sandboxCompileOk).toBe(false);

    // Restore clean code and publish live
    pluginStudio.validateDraft(draft.draftId, draft.sourceCode);
    const published = await pluginStudio.publishDraft(draft.draftId, owner);
    expect(published.record.status).toBe('enabled');
    expect(published.record.schemaName).toMatch(/^plugin_studio_/);

    // Immediately invoke the brand-new custom plugin's isolated DB CRUD actions!
    const rec = await kernel.invokeAction<{ id: string; title: string }>(
      published.record.manifest.id,
      'create_record',
      { title: '三楼 Wi-Fi 断网', details: '需要网管排查交换机' },
      owner
    );
    expect(rec.title).toBe('三楼 Wi-Fi 断网');

    // Audit chain across the entire E2E test remains 100% intact
    expect(kernel.audit.verifyChain().valid).toBe(true);
  });

  it('Layer 7 Safe Mode blocks enabling non-official plugins and Quarantine isolates live plugins', async () => {
    const { kernel } = await bootTestPlatform(true); // safeMode = true
    const owner = (await kernel.resolvePrincipal())!;

    const thirdPartyPlugin = definePlugin({
      manifest: {
        id: 'acme.thirdparty-widget',
        name: '第三方扩展插件',
        version: '1.0.0',
        description: '验证 Safe Mode 拦截非官方插件启用',
      },
      setup() {},
    });
    await kernel.registerPlugin(thirdPartyPlugin, { origin: 'marketplace' });

    // Official plugins can still be enabled in Safe Mode; marketplace/third-party plugins are blocked
    await expect(kernel.enablePlugin('acme.thirdparty-widget', owner)).rejects.toThrow(/Safe Mode/);

    // Enable IM then immediately quarantine it
    await kernel.enablePlugin('official.im', owner);
    const q = await kernel.quarantinePlugin('official.im', owner, 'emergency security hold');
    expect(q.status).toBe('quarantined');
    expect(kernel.getCapability('cap:messaging/v1')).toBeNull();
  });

  it('HTTP Gateway enforces security headers, serves /api/bootstrap, and handles Studio & Audit routes', async () => {
    const { app } = await bootTestPlatform();

    const bootRes = await app.request('/api/bootstrap');
    expect(bootRes.status).toBe(200);
    expect(bootRes.headers.get('x-frame-options')).toBe('DENY');
    expect(bootRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(bootRes.headers.get('content-security-policy')).toContain("default-src 'self'");

    const bootJson = (await bootRes.json()) as {
      authMode: string;
      navItems: Array<{ route: string }>;
      plugins: Array<{ manifest: { id: string } }>;
    };
    expect(bootJson.authMode).toBe('local-single-user');
    expect(bootJson.navItems.some((n) => n.route === '/im')).toBe(true);
    expect(bootJson.plugins.length).toBeGreaterThanOrEqual(4);

    // Audit endpoint verifies live hash chain
    const auditRes = await app.request('/api/security/audit');
    expect(auditRes.status).toBe(200);
    const auditJson = (await auditRes.json()) as { chainVerification: { valid: boolean } };
    expect(auditJson.chainVerification.valid).toBe(true);

    // SSRF Egress firewall test endpoint blocks cloud metadata
    const egressRes = await app.request('/api/security/egress-test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data' }),
    });
    expect(egressRes.status).toBe(200);
    const egressJson = (await egressRes.json()) as { allowed: boolean };
    expect(egressJson.allowed).toBe(false);
  });
});
