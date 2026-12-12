import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('Phase B: Cross-Org Global Contacts, External IM & Controlled Doc Sharing', () => {
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()?.kernel.close();
  });

  async function invoke(
    bundle: ServerBundle,
    token: string,
    pluginId: string,
    action: string,
    payload: Record<string, unknown> = {}
  ) {
    const res = await bundle.app.request(`/api/plugins/${pluginId}/actions/${action}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const body = (await res.json()) as { result?: unknown; error?: string };
    return { status: res.status, body };
  }

  async function bootMultiOrgServer() {
    const prevMode = process.env.NEBULALOOM_DEPLOYMENT_MODE;
    process.env.NEBULALOOM_DEPLOYMENT_MODE = 'cloud-multi-tenant';
    try {
      const bundle = await createNebulaLoomServer({});
      servers.push(bundle);

      const localOwner = (await bundle.kernel.resolvePrincipal())!;
      await bundle.kernel.enablePlugin('official.auth-org', localOwner);
      await bundle.kernel.invokeAction(
        'official.auth-org',
        'setup_admin',
        { username: 'rootadmin', displayName: 'Root Admin', password: 'RootPassword123' },
        localOwner
      );

      const register = async (username: string, displayName: string) => {
        const res = await bundle.app.request('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, displayName, password: 'UserPassword123' }),
        });
        expect(res.status).toBe(201);
        const data = (await res.json()) as {
          session: { token: string; principal: { id: string; username: string; workspaceId: string } };
          workspace: { id: string };
        };
        return {
          token: data.session.token,
          userId: data.session.principal.id,
          username: data.session.principal.username,
          workspaceId: data.workspace.id,
        };
      };

      const alice = await register('alice', 'Alice Org A');
      const bob = await register('bob', 'Bob Org B');
      const carol = await register('carol', 'Carol Org C');

      expect(alice.workspaceId).not.toBe(bob.workspaceId);
      expect(bob.workspaceId).not.toBe(carol.workspaceId);

      return {
        bundle,
        alice,
        bob,
        carol,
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

  it('Enforces contact approval before cross-org external DM & group chat, keeping strict isolation from uninvited orgs', async () => {
    const ctx = await bootMultiOrgServer();
    try {
      const { bundle, alice, bob, carol } = ctx;

      // 1. Contact card & handle lookup
      const cardRes = await invoke(bundle, bob.token, 'official.auth-org', 'my_contact_card');
      expect(cardRes.status).toBe(200);
      const bobCard = cardRes.body.result as { handle: string; cardCode: string };
      expect(bobCard.handle).toMatch(/^@bob@/);

      const lookupRes = await invoke(bundle, alice.token, 'official.auth-org', 'lookup_handle', {
        handle: bobCard.handle,
      });
      expect(lookupRes.status).toBe(200);
      expect((lookupRes.body.result as { found: boolean }).found).toBe(true);

      // 2. External DM BEFORE friend acceptance must be denied (403)
      const preDm = await invoke(bundle, alice.token, 'official.im', 'create_external_direct', {
        peerHandle: bobCard.handle,
      });
      expect(preDm.status).toBe(403);

      // 3. Friend request -> Bob receives pendingIncoming -> Bob accepts -> both accepted
      const reqRes = await invoke(bundle, alice.token, 'official.auth-org', 'request_contact', {
        handle: bobCard.handle,
        note: 'Supply chain sync',
      });
      expect(reqRes.status).toBe(200);

      const bobContactsBefore = (
        await invoke(bundle, bob.token, 'official.auth-org', 'list_contacts')
      ).body.result as {
        pendingIncoming: Array<{ id: string; peerHandle: string; note: string }>;
        accepted: Array<{ id: string }>;
      };
      expect(bobContactsBefore.pendingIncoming.length).toBe(1);
      expect(bobContactsBefore.pendingIncoming[0]!.note).toBe('Supply chain sync');

      const acceptRes = await invoke(bundle, bob.token, 'official.auth-org', 'respond_contact', {
        contactId: bobContactsBefore.pendingIncoming[0]!.id,
        decision: 'accept',
      });
      expect(acceptRes.status).toBe(200);

      // 4. Cross-org external DM works and shows isExternal=true for both Alice (Org A) & Bob (Org B)
      const dmRes = await invoke(bundle, alice.token, 'official.im', 'create_external_direct', {
        peerHandle: bobCard.handle,
      });
      expect(dmRes.status).toBe(200);
      const dmChannel = (dmRes.body.result as { channel: { id: string; isExternal: boolean } }).channel;
      expect(dmChannel.isExternal).toBe(true);

      const sendA = await invoke(bundle, alice.token, 'official.im', 'send_message', {
        channelId: dmChannel.id,
        text: 'Hello Bob from Org A!',
      });
      expect(sendA.status).toBe(200);

      // Bob lists channels in Org B and sees the external DM with isExternal=true
      const bobChRes = await invoke(bundle, bob.token, 'official.im', 'list_channels');
      expect(bobChRes.status).toBe(200);
      const bobChannels = (
        bobChRes.body.result as {
          channels: Array<{ id: string; isExternal?: boolean; scope?: string; name: string }>;
        }
      ).channels;
      const foundDm = bobChannels.find((c) => c.id === dmChannel.id);
      expect(foundDm).toBeDefined();
      expect(foundDm?.isExternal).toBe(true);
      expect(foundDm?.scope).toBe('external');

      // Bob reads Alice's message and replies
      const bobMsgs = await invoke(bundle, bob.token, 'official.im', 'list_messages', {
        channelId: dmChannel.id,
      });
      expect(bobMsgs.status).toBe(200);
      expect(
        (bobMsgs.body.result as { messages: Array<{ text: string }> }).messages.some(
          (m) => m.text === 'Hello Bob from Org A!'
        )
      ).toBe(true);

      const sendB = await invoke(bundle, bob.token, 'official.im', 'send_message', {
        channelId: dmChannel.id,
        text: 'Hi Alice, received in Org B!',
      });
      expect(sendB.status).toBe(200);

      // Carol (Org C, not a member) cannot read or post to the external DM
      const carolRead = await invoke(bundle, carol.token, 'official.im', 'list_messages', {
        channelId: dmChannel.id,
      });
      expect(carolRead.status).not.toBe(200);

      // 5. Cross-org external collaborative group
      const grpRes = await invoke(bundle, alice.token, 'official.im', 'create_external_group', {
        name: 'Joint Partner Project',
        peerHandles: [bobCard.handle],
      });
      expect(grpRes.status).toBe(200);
      const extGroup = (grpRes.body.result as { channel: { id: string; isExternal: boolean } }).channel;
      expect(extGroup.isExternal).toBe(true);

      const grpPost = await invoke(bundle, bob.token, 'official.im', 'send_message', {
        channelId: extGroup.id,
        text: 'Partner group online!',
      });
      expect(grpPost.status).toBe(200);

      const aliceReadGrp = await invoke(bundle, alice.token, 'official.im', 'list_messages', {
        channelId: extGroup.id,
      });
      expect(
        (aliceReadGrp.body.result as { messages: Array<{ text: string }> }).messages.some(
          (m) => m.text === 'Partner group online!'
        )
      ).toBe(true);
    } finally {
      ctx.restoreEnv();
    }
  });

  it('Enforces controlled cross-org document sharing (view -> edit -> instant 1-click revoke)', async () => {
    const ctx = await bootMultiOrgServer();
    try {
      const { bundle, alice, bob } = ctx;

      // Establish accepted contact between Alice & Bob
      const bobCard = (
        await invoke(bundle, bob.token, 'official.auth-org', 'my_contact_card')
      ).body.result as { handle: string };
      await invoke(bundle, alice.token, 'official.auth-org', 'request_contact', {
        handle: bobCard.handle,
      });
      const bobPending = (
        await invoke(bundle, bob.token, 'official.auth-org', 'list_contacts')
      ).body.result as { pendingIncoming: Array<{ id: string }> };
      await invoke(bundle, bob.token, 'official.auth-org', 'respond_contact', {
        contactId: bobPending.pendingIncoming[0]!.id,
        decision: 'accept',
      });

      // 1. Alice creates a document in Org A
      const createDoc = await invoke(bundle, alice.token, 'official.docs', 'create_doc', {
        title: 'Partner Contract Draft',
        contentMd: '# Draft v1\nInitial terms.',
      });
      expect(createDoc.status).toBe(200);
      const docId = (createDoc.body.result as { doc: { id: string } }).doc.id;

      // 2. Bob (Org B) cannot read Org A's doc before external grant
      const deniedBefore = await invoke(bundle, bob.token, 'official.docs', 'get_doc', { docId });
      expect(deniedBefore.status).not.toBe(200);

      const publicResult=await invoke(bundle,alice.token,'official.docs','update_share_settings',{docId,shareScope:'public_view'});
      expect(publicResult.status).toBe(200);
      // 3. Alice grants VIEW-only external access to Bob
      const grantView = await invoke(bundle, alice.token, 'official.docs', 'grant_external_access', {
        docId,
        granteeHandle: bobCard.handle,
        accessLevel: 'view',
      });
      expect(grantView.status).toBe(200);
      const grantId = (grantView.body.result as { grant: { id: string } }).grant.id;

      // Bob sees it in list_shared_with_me_external
      const sharedList = await invoke(
        bundle,
        bob.token,
        'official.docs',
        'list_shared_with_me_external'
      );
      expect(sharedList.status).toBe(200);
      expect(
        (sharedList.body.result as { docs: Array<{ id: string; accessLevel: string }> }).docs
      ).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: docId, accessLevel: 'view' })])
      );

      // Bob can read (isExternalShare=true, canEdit=false, canManageShare=false)
      const readView = await invoke(bundle, bob.token, 'official.docs', 'get_doc', { docId });
      expect(readView.status).toBe(200);
      const viewedDoc = (
        readView.body.result as {
          doc: {
            title: string;
            isExternalShare?: boolean;
            canEdit?: boolean;
            canManageShare?: boolean;
            originWorkspaceId?: string;
          };
        }
      ).doc;
      expect(viewedDoc.title).toBe('Partner Contract Draft');
      expect((viewedDoc as any).publicShareToken).toBeNull();
      expect((readView.body.result as any).revisions).toEqual([]);
      expect(viewedDoc.isExternalShare).toBe(true);
      expect(viewedDoc.canEdit).toBe(false);
      expect(viewedDoc.canManageShare).toBe(false);
      expect(viewedDoc.originWorkspaceId).toBe(alice.workspaceId);

      // Bob CANNOT edit while only granted 'view'
      const editBlocked = await invoke(bundle, bob.token, 'official.docs', 'update_doc', {
        docId,
        contentMd: '# Unauthorized edit',
      });
      expect(editBlocked.status).toBe(403);

      // 4. Alice upgrades Bob to 'edit' -> Bob can update doc (stored in Org A!)
      const grantEdit = await invoke(bundle, alice.token, 'official.docs', 'grant_external_access', {
        docId,
        granteeHandle: bobCard.handle,
        accessLevel: 'edit',
      });
      expect(grantEdit.status).toBe(200);

      const editOk = await invoke(bundle, bob.token, 'official.docs', 'update_doc', {
        docId,
        contentMd: '# Draft v2\nUpdated by Bob from Org B.',
      });
      expect(editOk.status).toBe(200);

      // Verify Alice sees Bob's edit in Org A
      const aliceVerify = await invoke(bundle, alice.token, 'official.docs', 'get_doc', { docId });
      expect((aliceVerify.body.result as { doc: { contentMd: string } }).doc.contentMd).toContain(
        'Updated by Bob from Org B.'
      );

      const timed = await invoke(bundle,alice.token,'official.docs','grant_external_access',{
        docId,granteeHandle:bobCard.handle,accessLevel:'edit',expiresInHours:168});
      expect((timed.body.result as {grant:{expiresAt:string}}).grant.expiresAt).toBeTruthy();
      const db = await bundle.kernel.db.createPluginDatabase('official.docs');
      await db.query("UPDATE doc_external_grants SET expires_at=NOW()-interval '1 second' WHERE id=$1",[grantId]);
      expect((await invoke(bundle,bob.token,'official.docs','get_doc',{docId})).status).toBe(403);
      expect((await invoke(bundle,bob.token,'official.docs','update_doc',{docId,contentMd:'expired'})).status).toBe(403);
      const expiredList=await invoke(bundle,bob.token,'official.docs','list_shared_with_me_external');
      expect(JSON.stringify(expiredList.body)).not.toContain(docId);
      expect((await invoke(bundle,alice.token,'official.docs','grant_external_access',{
        docId,granteeHandle:bobCard.handle,accessLevel:'view',expiresInHours:24})).status).toBe(200);
      expect((await invoke(bundle,bob.token,'official.docs','get_doc',{docId})).status).toBe(200);
      // 5. Alice clicks 1-click Revoke -> Bob IMMEDIATELY loses read & write access!
      const revokeRes = await invoke(
        bundle,
        alice.token,
        'official.docs',
        'revoke_external_access',
        { docId, grantId }
      );
      expect(revokeRes.status).toBe(200);

      const readAfterRevoke = await invoke(bundle, bob.token, 'official.docs', 'get_doc', { docId });
      expect(readAfterRevoke.status).not.toBe(200);

      const editAfterRevoke = await invoke(bundle, bob.token, 'official.docs', 'update_doc', {
        docId,
        contentMd: '# Post-revoke edit',
      });
      expect(editAfterRevoke.status).not.toBe(200);

      const sharedListAfter = await invoke(
        bundle,
        bob.token,
        'official.docs',
        'list_shared_with_me_external'
      );
      expect(
        (sharedListAfter.body.result as { docs: Array<{ id: string }> }).docs.find(
          (d) => d.id === docId
        )
      ).toBeUndefined();
      const doc = async (title:string) => ((await invoke(bundle,alice.token,'official.docs','create_doc',{title})).body.result as any).doc.id;
      const second=await doc('Specifications');
      const project={docId,docIds:[docId,second],projectName:'Partner QA',granteeHandle:bobCard.handle,accessLevel:'view',expiresInHours:24};
      const grantProject=(args:Record<string,unknown>)=>invoke(bundle,alice.token,'official.docs','grant_project_access',args);
      expect((await grantProject({...project,docIds:[docId,'unknown']})).status).not.toBe(200);
      expect((await invoke(bundle,bob.token,'official.docs','get_doc',{docId})).status).toBe(403);
      const saved=await grantProject(project);expect(saved.status).toBe(200);
      const projectId=(saved.body.result as any).project.id;
      const third=await doc('Not shared');
      const read=(id:string)=>invoke(bundle,bob.token,'official.docs','get_doc',{docId:id});
      expect((await read(second)).status).toBe(200);expect((await read(third)).status).toBe(403);
      expect((await invoke(bundle,bob.token,'official.docs','update_doc',{docId:second,contentMd:'wrong'})).status).toBe(403);
      const shared=await invoke(bundle,bob.token,'official.docs','list_shared_with_me_external');
      expect((shared.body.result as any).docs).toHaveLength(2);
      expect((await invoke(bundle,bob.token,'official.docs','revoke_project_access',{projectId})).status).not.toBe(200);
      await invoke(bundle,alice.token,'official.docs','grant_external_access',{docId,granteeHandle:bobCard.handle,accessLevel:'edit'});
      expect((await invoke(bundle,alice.token,'official.docs','revoke_project_access',{projectId})).status).toBe(200);
      expect((await read(second)).status).toBe(403);expect((await read(docId)).status).toBe(200);
      expect((await invoke(bundle,bob.token,'official.docs','update_doc',{docId,contentMd:'direct access'})).status).toBe(200);
    } finally {
      ctx.restoreEnv();
    }
  });
});
