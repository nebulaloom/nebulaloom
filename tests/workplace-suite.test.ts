import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { A2UiPageDocument } from '@nebulaloom/protocol';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('NebulaLoom Phase 4: A2UI Dynamic Page Engine, Tasks Kanban, Docs Wiki & Search SPI', () => {
  const servers: ServerBundle[] = [];
  const dirsToClean: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()?.kernel.close();
    while (dirsToClean.length > 0) {
      rmSync(dirsToClean.pop()!, { recursive: true, force: true });
    }
  });

  it('official.tasks renders A2UI Page Kanban with RBAC action filtering and bidirectional IM card sync', async () => {
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const localOwner = (await bundle.kernel.resolvePrincipal())!;

    await bundle.kernel.enablePlugin('official.auth-org', localOwner);
    const adminSession = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'setup_admin',
      { username: 'admin', displayName: '管理员', password: 'AdminPassword123' },
      localOwner
    );
    const admin = (await bundle.kernel.resolvePrincipal(adminSession.token))!;

    await bundle.kernel.invokeAction(
      'official.auth-org',
      'create_user',
      { username: 'test1', displayName: '员工 test1', password: 'TestPassword123', roles: ['member'] },
      admin
    );
    const test1Session = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'test1', password: 'TestPassword123' },
      localOwner
    );
    const test1 = (await bundle.kernel.resolvePrincipal(test1Session.token))!;

    // test1 automatically got tasks.read & tasks.write, NOT tasks.delete
    expect(test1.permissions).toContain('tasks.read');
    expect(test1.permissions).toContain('tasks.write');
    expect(test1.permissions).not.toContain('tasks.delete');

    // Create task with IM channel notification
    const created = await bundle.kernel.invokeAction<{
      task: { id: string; cardId: string; status: string };
    }>(
      'official.tasks',
      'create_task',
      {
        title: '完成 NebulaLoom 插件生态压测',
        description: '验证 100 并发下 A2UI 页面渲染与 IM 卡片同步延迟',
        priority: 'p0',
        assigneeId: test1.id,
        channelId: 'chn_general',
      },
      test1
    );
    expect(created.task.status).toBe('todo');
    expect(created.task.cardId).toBeTruthy();

    // Verify interactive A2UI Task Card landed in IM channel
    const imBefore = await bundle.kernel.invokeAction<{
      messages: Array<{ card?: { cardId: string; header: { badge?: string } } }>;
    }>('official.im', 'list_messages', { channelId: 'chn_general' }, test1);
    const cardBefore = imBefore.messages.find((m) => m.card?.cardId === created.task.cardId);
    expect(cardBefore?.card?.header.badge).toContain('待处理');

    // A2UI Page document rendered for member (no delete button) vs admin (has delete button)
    const memberPage = await bundle.kernel.invokeAction<A2UiPageDocument>(
      'official.tasks',
      'render_page',
      { tab: 'all' },
      test1
    );
    expect(memberPage.schemaVersion).toBe('a2ui/page-v1');
    expect(memberPage.kanbanColumns?.length).toBe(3);
    const memberItem = memberPage.items.find((i) => i.id === created.task.id);
    expect(memberItem).toBeDefined();
    expect(memberItem?.actions?.some((a) => a.action === 'delete_task')).toBe(false);
    expect(memberItem?.actions?.some((a) => a.action === 'update_status')).toBe(true);

    const adminPage = await bundle.kernel.invokeAction<A2UiPageDocument>(
      'official.tasks',
      'render_page',
      { tab: 'all', locale: 'en' },
      admin
    );
    expect(adminPage.title).toBe('Collaborative Tasks & Kanban');
    const adminItem = adminPage.items.find((i) => i.id === created.task.id);
    expect(adminItem?.actions?.some((a) => a.action === 'delete_task')).toBe(true);

    // Completing task live-updates the IM card badge!
    await bundle.kernel.invokeAction(
      'official.tasks',
      'update_status',
      { taskId: created.task.id, status: 'done' },
      test1
    );
    const imAfter = await bundle.kernel.invokeAction<{
      messages: Array<{ card?: { cardId: string; header: { badge?: string } } }>;
    }>('official.im', 'list_messages', { channelId: 'chn_general' }, test1);
    const cardAfter = imAfter.messages.find((m) => m.card?.cardId === created.task.cardId);
    expect(cardAfter?.card?.header.badge).toContain('已完成');

    // Direct delete_task call by member is strictly blocked by PolicyEngine
    await expect(
      bundle.kernel.invokeAction('official.tasks', 'delete_task', { taskId: created.task.id }, test1)
    ).rejects.toThrow(/lacks required permission "tasks.delete"/);
  });

  it('official.docs supports revision history rollback, IM card sharing, and ACL-enforced Cmd+K search across Tasks + Docs', async () => {
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const localOwner = (await bundle.kernel.resolvePrincipal())!;

    await bundle.kernel.enablePlugin('official.auth-org', localOwner);
    const adminSession = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'setup_admin',
      { username: 'admin', displayName: '管理员', password: 'AdminPassword123' },
      localOwner
    );
    const admin = (await bundle.kernel.resolvePrincipal(adminSession.token))!;

    await bundle.kernel.invokeAction(
      'official.auth-org',
      'create_user',
      { username: 'alice', displayName: 'Alice', password: 'AlicePassword123', roles: ['member'] },
      admin
    );
    const aliceSession = await bundle.kernel.invokeAction<{ token: string }>(
      'official.auth-org',
      'login',
      { username: 'alice', password: 'AlicePassword123' },
      localOwner
    );
    const alice = (await bundle.kernel.resolvePrincipal(aliceSession.token))!;

    // Create doc v1 -> update to v2 -> rollback to v1 (producing v3 with v1 content)
    const createdDoc = await bundle.kernel.invokeAction<{ doc: { id: string; version: number } }>(
      'official.docs',
      'create_doc',
      {
        spaceId: 'spc_eng',
        title: '微服务网关架构设计',
        contentMd: '# 初始架构 v1\n\n核心关键字：ZeroTrustMesh',
      },
      admin
    );
    expect(createdDoc.doc.version).toBe(1);

    const updatedDoc = await bundle.kernel.invokeAction<{
      doc: { version: number };
      revisions: Array<{ id: string; version: number }>;
    }>(
      'official.docs',
      'update_doc',
      {
        docId: createdDoc.doc.id,
        contentMd: '# 修改后架构 v2\n\n临时草稿内容',
        changeSummary: '重写第二版',
      },
      admin
    );
    expect(updatedDoc.doc.version).toBe(2);
    const rev1 = updatedDoc.revisions.find((r) => r.version === 1)!;
    expect(rev1).toBeDefined();

    const rolledBack = await bundle.kernel.invokeAction<{
      doc: { version: number; contentMd: string };
      revisions: Array<{ version: number }>;
    }>(
      'official.docs',
      'restore_revision',
      { docId: createdDoc.doc.id, revisionId: rev1.id },
      admin
    );
    expect(rolledBack.doc.version).toBe(3);
    expect(rolledBack.doc.contentMd).toContain('ZeroTrustMesh');
    expect(rolledBack.revisions.length).toBe(3);

    // Share doc to IM channel & verify open_doc_link returns exact deep route
    const shared = await bundle.kernel.invokeAction<{ shared: boolean; cardId: string }>(
      'official.docs',
      'share_to_channel',
      { docId: createdDoc.doc.id, channelId: 'chn_general' },
      admin
    );
    expect(shared.shared).toBe(true);

    const openLink = await bundle.kernel.invokeAction<{ openRoute: string }>(
      'official.docs',
      'open_doc_link',
      { docId: createdDoc.doc.id },
      alice
    );
    expect(openLink.openRoute).toBe(`/docs?doc=${createdDoc.doc.id}`);

    // Global Cmd+K search finds the doc for Alice while she has docs.read
    const searchHits1 = await bundle.kernel.search.search('ZeroTrustMesh', alice);
    expect(searchHits1.some((h) => h.pluginId === 'official.docs' && h.route === openLink.openRoute)).toBe(
      true
    );

    // Admin revokes docs.read from member -> Alice sees ZERO doc hits in Cmd+K search!
    await bundle.kernel.invokeAction(
      'official.auth-org',
      'upsert_role',
      {
        key: 'member',
        name: '正式员工',
        permissions: alice.permissions.filter((p) => p !== 'docs.read'),
      },
      admin
    );
    const aliceRestricted = (await bundle.kernel.resolvePrincipal(aliceSession.token))!;
    const searchHits2 = await bundle.kernel.search.search('ZeroTrustMesh', aliceRestricted);
    expect(searchHits2.some((h) => h.pluginId === 'official.docs')).toBe(false);
  });

  it('Plugin Studio generates A2UI Page plugins and upgrade rehydration auto-enables newly shipped official plugins without overriding disabled ones', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'nebulaloom-upgrade-'));
    dirsToClean.push(dataDir);

    // Boot 1: older deployment without official.tasks / official.docs, and admin disables official.oa-approval
    const boot1 = await createNebulaLoomServer({
      dataDir,
      autoEnablePlugins: ['official.im', 'official.oa-approval'],
    });
    const owner1 = (await boot1.kernel.resolvePrincipal())!;
    await boot1.kernel.disablePlugin('official.oa-approval', owner1, 'not needed in this org');

    // Generate & publish a Studio plugin -> verify A2UI Page output
    const draft = await boot1.pluginStudio.generateDraft({
      prompt: 'IT 故障工单报修管理',
      principal: owner1,
    });
    const pub = await boot1.pluginStudio.publishDraft(draft.draftId, owner1);
    const studioPage = await boot1.kernel.invokeAction<A2UiPageDocument>(
      pub.record.manifest.id,
      'render_page',
      { tab: 'all' },
      owner1
    );
    expect(studioPage.schemaVersion).toBe('a2ui/page-v1');
    expect(studioPage.stats?.length).toBeGreaterThan(0);
    expect(studioPage.createForm?.action).toBe('create_record');
    await boot1.kernel.close();

    // Boot 2: upgraded platform adds official.tasks & official.docs in defaultAutoEnable
    const boot2 = await createNebulaLoomServer({ dataDir });
    servers.push(boot2);
    expect(boot2.kernel.getPlugin('official.tasks')?.status).toBe('enabled');
    expect(boot2.kernel.getPlugin('official.docs')?.status).toBe('enabled');
    // Explicitly disabled plugin MUST remain disabled!
    expect(boot2.kernel.getPlugin('official.oa-approval')?.status).toBe('disabled');
  });
});
