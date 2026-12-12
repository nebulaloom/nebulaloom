import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('Enterprise Document Sharing: Selectable Targets, Collaborator ACL & Public Links', () => {
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()?.kernel.close();
  });

  it('requires explicit share targets, supports multi-target DM + specific group delivery with note, enforces ACL, and serves revocable public read-only links', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im', 'official.docs'],
    });
    servers.push(bundle);

    // Bootstrap multi-user org: admin (owner) + two colleagues (alice, bob)
    const adminSetup = await bundle.kernel.invokeAction<{
      token: string;
      user: { id: string; username: string };
    }>('official.auth-org', 'setup_admin', {
      username: 'admin',
      displayName: '管理员',
      password: 'Password123!',
    });
    const admin = (await bundle.kernel.resolvePrincipal(adminSetup.token))!;

    await bundle.kernel.invokeAction(
      'official.auth-org',
      'create_user',
      {
        username: 'alice',
        displayName: '爱丽丝',
        password: 'Password123!',
        roles: ['member'],
      },
      admin
    );
    await bundle.kernel.invokeAction(
      'official.auth-org',
      'create_user',
      {
        username: 'bob',
        displayName: '鲍勃',
        password: 'Password123!',
        roles: ['member'],
      },
      admin
    );

    const aliceLogin = await bundle.kernel.invokeAction<{ token: string; user: { id: string } }>(
      'official.auth-org',
      'login',
      { username: 'alice', password: 'Password123!' }
    );
    const bobLogin = await bundle.kernel.invokeAction<{ token: string; user: { id: string } }>(
      'official.auth-org',
      'login',
      { username: 'bob', password: 'Password123!' }
    );
    const alice = (await bundle.kernel.resolvePrincipal(aliceLogin.token))!;
    const bob = (await bundle.kernel.resolvePrincipal(bobLogin.token))!;

    // Create a custom project group (separate from chn_general)
    const grp = await bundle.kernel.invokeAction<{ channel: { id: string; name: string } }>(
      'official.im',
      'create_group',
      { name: '架构评审专属群', memberIds: [alice.id] },
      admin
    );

    // Create a restricted document owned by admin
    const created = await bundle.kernel.invokeAction<{ doc: { id: string } }>(
      'official.docs',
      'create_doc',
      {
        spaceId: 'spc_eng',
        title: '核心架构机密方案',
        contentHtml: '<h1>机密架构</h1><p>仅指定协作者可见。</p>',
        shareScope: 'restricted',
      },
      admin
    );
    const docId = created.doc.id;

    // 1. Restricted doc is hidden from bob in list_docs, search, and get_doc
    const bobDocs = await bundle.kernel.invokeAction<{ docs: Array<{ id: string }> }>(
      'official.docs',
      'list_docs',
      {},
      bob
    );
    expect(bobDocs.docs.some((d) => d.id === docId)).toBe(false);
    await expect(
      bundle.kernel.invokeAction('official.docs', 'get_doc', { docId }, bob)
    ).rejects.toThrow(/无权访问/);

    // 2. share_to_targets MUST NOT auto-share when no recipients are selected
    await expect(
      bundle.kernel.invokeAction(
        'official.docs',
        'share_to_targets',
        { docId, channelIds: [], userIds: [] },
        admin
      )
    ).rejects.toThrow(/请至少选择/);

    // 3. Share explicitly to Alice (1-on-1 DM + auto-grant view) AND custom group, with custom note
    const generalBefore = await bundle.kernel.invokeAction<{ messages: unknown[] }>(
      'official.im',
      'list_messages',
      { channelId: 'chn_general' },
      admin
    );
    const shareRes = await bundle.kernel.invokeAction<{
      shared: boolean;
      sentCount: number;
      deliveries: Array<{ channelId: string; targetType: string; targetId: string }>;
    }>(
      'official.docs',
      'share_to_targets',
      {
        docId,
        channelIds: [grp.channel.id],
        userIds: [alice.id],
        note: '请评审第 1 节架构边界',
        grantAccess: 'view',
      },
      admin
    );
    expect(shareRes.shared).toBe(true);
    expect(shareRes.sentCount).toBe(2);

    // Verify chn_general was NOT polluted!
    const generalAfter = await bundle.kernel.invokeAction<{ messages: unknown[] }>(
      'official.im',
      'list_messages',
      { channelId: 'chn_general' },
      admin
    );
    expect(generalAfter.messages.length).toBe(generalBefore.messages.length);

    // Verify custom group received the card with the custom note
    const grpMsgs = await bundle.kernel.invokeAction<{
      messages: Array<{ card?: { blocks: Array<{ type: string; content?: string }> } }>;
    }>('official.im', 'list_messages', { channelId: grp.channel.id }, alice);
    expect(
      grpMsgs.messages.some((m) =>
        m.card?.blocks.some((b) => b.content?.includes('请评审第 1 节架构边界'))
      )
    ).toBe(true);

    // Verify Alice received the 1-on-1 DM card and now has READ-ONLY access (can view, cannot edit)
    const dmDelivery = shareRes.deliveries.find((d) => d.targetType === 'user');
    expect(dmDelivery).toBeTruthy();
    const dmMsgs = await bundle.kernel.invokeAction<{ messages: Array<{ card?: unknown }> }>(
      'official.im',
      'list_messages',
      { channelId: dmDelivery!.channelId },
      alice
    );
    expect(dmMsgs.messages.some((m) => Boolean(m.card))).toBe(true);

    const aliceDoc = await bundle.kernel.invokeAction<{
      accessLevel: string;
      canEdit: boolean;
    }>('official.docs', 'get_doc', { docId }, alice);
    expect(aliceDoc.accessLevel).toBe('view');
    expect(aliceDoc.canEdit).toBe(false);

    await expect(
      bundle.kernel.invokeAction(
        'official.docs',
        'update_doc',
        { docId, title: '试图篡改' },
        alice
      )
    ).rejects.toThrow(/只读权限/);

    // 4. Upgrade Alice to edit collaborator -> Alice can now edit & save
    await bundle.kernel.invokeAction(
      'official.docs',
      'upsert_doc_collaborator',
      { docId, principalId: alice.id, accessLevel: 'edit' },
      admin
    );
    const updatedByAlice = await bundle.kernel.invokeAction<{
      doc: { version: number };
      creator: { id: string; name: string };
      contributors: Array<{ authorId: string; authorName: string; editCount: number; latestVersion: number }>;
      totalRevisions: number;
      stats: { charCount: number; readMinutes: number };
    }>(
      'official.docs',
      'update_doc',
      { docId, contentHtml: '<h1>机密架构</h1><p>爱丽丝已补充评审意见。</p>' },
      alice
    );
    expect(updatedByAlice.doc.version).toBe(2);
    expect(updatedByAlice.creator.name).toBe('管理员');
    expect(updatedByAlice.totalRevisions).toBe(2);
    expect(updatedByAlice.contributors.length).toBe(2);
    expect(updatedByAlice.contributors.map((c) => c.authorName)).toContain('管理员');
    expect(updatedByAlice.contributors.map((c) => c.authorName)).toContain('爱丽丝');
    expect(updatedByAlice.stats.charCount).toBeGreaterThan(5);

    // Verify get_doc also exposes full creator + contributors provenance
    const fetchedWithProv = await bundle.kernel.invokeAction<{
      creator: { id: string; name: string };
      contributors: Array<{ authorId: string; authorName: string; editCount: number }>;
      totalRevisions: number;
    }>('official.docs', 'get_doc', { docId }, admin);
    expect(fetchedWithProv.creator.name).toBe('管理员');
    expect(fetchedWithProv.contributors.length).toBe(2);
    expect(fetchedWithProv.totalRevisions).toBe(2);

    // 5. Public read-only link lifecycle (enable -> anonymous HTTP 200 -> regenerate revokes old -> disable revokes)
    const pubOn = await bundle.kernel.invokeAction<{
      shareScope: string;
      publicShareToken: string | null;
      publicPath: string | null;
    }>(
      'official.docs',
      'update_share_settings',
      { docId, shareScope: 'public_view' },
      admin
    );
    expect(pubOn.shareScope).toBe('public_view');
    expect(pubOn.publicShareToken).toMatch(/^docpub_/);

    const anonRes1 = await bundle.app.request(`/api/docs/public/${pubOn.publicShareToken}`);
    expect(anonRes1.status).toBe(200);
    const anonJson1 = (await anonRes1.json()) as {
      doc: { title: string; version: number; contributors: Array<{ authorName: string }> };
    };
    expect(anonJson1.doc.title).toBe('核心架构机密方案');
    expect(anonJson1.doc.version).toBe(2);
    expect(anonJson1.doc.contributors.length).toBe(2);

    // Regenerate token: old token returns 404, new token returns 200
    const pubRotated = await bundle.kernel.invokeAction<{ publicShareToken: string }>(
      'official.docs',
      'update_share_settings',
      { docId, shareScope: 'public_view', regeneratePublicToken: true },
      admin
    );
    expect(pubRotated.publicShareToken).not.toBe(pubOn.publicShareToken);

    const oldTokenRes = await bundle.app.request(`/api/docs/public/${pubOn.publicShareToken}`);
    expect(oldTokenRes.status).toBe(404);
    const newTokenRes = await bundle.app.request(`/api/docs/public/${pubRotated.publicShareToken}`);
    expect(newTokenRes.status).toBe(200);

    const temporary = await bundle.kernel.invokeAction<{publicShareToken:string;publicExpiresAt:string}>(
      'official.docs','update_share_settings',{docId,shareScope:'public_view',expiresInHours:24},admin);
    expect(temporary.publicShareToken).not.toBe(pubRotated.publicShareToken);
    expect(Date.parse(temporary.publicExpiresAt)).toBeGreaterThan(Date.now());
    const guestPath = `/api/docs/public/${temporary.publicShareToken}`;
    expect((await bundle.app.request(guestPath)).headers.get('cache-control')).toContain('no-store');
    const db = await bundle.kernel.db.createPluginDatabase('official.docs');
    await db.query("UPDATE documents SET public_expires_at=NOW()-interval '1 second' WHERE id=$1",[docId]);
    expect((await bundle.app.request(guestPath)).status).toBe(404);
    await expect(bundle.kernel.invokeAction('official.docs','update_share_settings',
      {docId,shareScope:'public_view',expiresInHours:-1},admin)).rejects.toThrow();
    const renewed=await bundle.kernel.invokeAction<{publicShareToken:string}>('official.docs','update_share_settings',
      {docId,shareScope:'public_view',expiresInHours:24},admin);
    expect(renewed.publicShareToken).not.toBe(temporary.publicShareToken);
    expect((await bundle.app.request(guestPath)).status).toBe(404);
    // Switch back to restricted -> public link revoked immediately
    await bundle.kernel.invokeAction(
      'official.docs',
      'update_share_settings',
      { docId, shareScope: 'restricted' },
      admin
    );
    const revokedRes = await bundle.app.request(`/api/docs/public/${renewed.publicShareToken}`);
    expect(revokedRes.status).toBe(404);
  });
});
