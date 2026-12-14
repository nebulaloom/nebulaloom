import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer } from '../packages/server/src/index.js';
import { sanitizeMailHtml, type SafeHtmlNode } from '../apps/web/src/lib/mail-html-sanitizer.js';

function collectNodes(nodes: SafeHtmlNode[]): SafeHtmlNode[] {
  const out: SafeHtmlNode[] = [];
  for (const n of nodes) {
    out.push(n);
    if (n.type === 'element') {
      out.push(...collectNodes(n.children));
    }
  }
  return out;
}

describe('v2.10.0 Core Plugins Polish — P0 Security, Concurrency, XSS & Feature Regressions', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      const fn = closers.pop();
      await fn?.().catch(() => {});
    }
  });

  async function bootTestWorkspace() {
    const server = await createNebulaLoomServer({
      dbDataDir: 'memory://',
      autoEnablePlugins: [
        'official.auth-org',
        'official.im',
        'official.docs',
        'official.tasks',
        'official.calendar',
        'official.oa-approval',
        'official.base',
        'official.mail',
        'official.minutes',
      ],
      useWorkerThreadsForUntrusted: false,
    });
    closers.push(() => server.kernel.close());

    const setupRes = await server.app.request('/api/auth/setup-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'alice',
        displayName: '林知夏',
        workspaceName: '星辰研发',
        password: 'AliceFounder#2026',
      }),
    });
    expect(setupRes.status).toBe(200);
    const setupBody = (await setupRes.json()) as {
      session: { token: string; principal: { id: string } };
    };
    const aliceToken = setupBody.session.token;
    const aliceId = setupBody.session.principal.id;
    const headersOf = (token: string) => ({
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    });

    const createMember = async (
      username: string,
      displayName: string,
      password: string,
      roles: string[] = ['member']
    ) => {
      const res = await server.app.request('/api/plugins/official.auth-org/actions/create_user', {
        method: 'POST',
        headers: headersOf(aliceToken),
        body: JSON.stringify({ username, displayName, password, roles }),
      });
      expect(res.status).toBe(200);
      const userId = ((await res.json()) as { result: { user: { id: string } } }).result.user.id;
      const loginRes = await server.app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      expect(loginRes.status).toBe(200);
      const token = ((await loginRes.json()) as { session: { token: string } }).session.token;
      return { id: userId, token, headers: headersOf(token) };
    };

    const bob = await createMember('bob', '陈博', 'BobMember#2026');
    const carol = await createMember('carol', '周晚晴', 'CarolMember#2026');
    const dana = await createMember('dana', '审批主管', 'DanaManager#2026', ['manager']);

    const invoke = async (pluginId: string, action: string, headers: Record<string, string>, payload: unknown = {}) => {
      const res = await server.app.request(`/api/plugins/${pluginId}/actions/${action}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return { status: res.status, body };
    };

    return {
      server,
      alice: { id: aliceId, token: aliceToken, headers: headersOf(aliceToken) },
      bob,
      carol,
      dana,
      invoke,
    };
  }

  it('IM P0 Privacy & Features: blocks admin DM bypass, revokes kicked member access, excludes recalled msgs from search, supports pins & rename RBAC', async () => {
    const { alice, bob, carol, invoke } = await bootTestWorkspace();

    // 1. Bob & Carol open a 1:1 DM and exchange a private message
    const dmRes = await invoke('official.im', 'create_direct', bob.headers, { targetUserId: carol.id });
    expect(dmRes.status).toBe(200);
    const dmId = ((dmRes.body.result as { channel: { id: string } }).channel).id;

    const dmMsg = await invoke('official.im', 'send_message', bob.headers, {
      channelId: dmId,
      text: '秘密薪酬方案 100%_confidential',
    });
    expect(dmMsg.status).toBe(200);

    // P0: Workspace admin Alice (with '*' wildcard permission) MUST NOT read, search, or pin in Bob<->Carol DM!
    const adminListDm = await invoke('official.im', 'list_messages', alice.headers, { channelId: dmId });
    expect(adminListDm.status).toBeGreaterThanOrEqual(400);

    const adminSearchDm = await invoke('official.im', 'search_messages', alice.headers, {
      channelId: dmId,
      query: '秘密',
    });
    expect(adminSearchDm.status).toBeGreaterThanOrEqual(400);

    const dmMsgId = ((dmMsg.body.result as { message: { id: string } }).message).id;
    const adminPinDm = await invoke('official.im', 'pin_message', alice.headers, {
      channelId: dmId,
      messageId: dmMsgId,
    });
    expect(adminPinDm.status).toBeGreaterThanOrEqual(400);

    // 2. Group chat: search escapes % and _ wildcards, excludes recalled messages, and supports pin/rename
    const grpRes = await invoke('official.im', 'create_group', alice.headers, {
      name: '核心攻关群',
      memberIds: [bob.id, carol.id],
    });
    expect(grpRes.status).toBe(200);
    const grpId = ((grpRes.body.result as { channel: { id: string } }).channel).id;

    const m1 = await invoke('official.im', 'send_message', alice.headers, {
      channelId: grpId,
      text: '交付达成率 100%_target 已验收',
    });
    const m2 = await invoke('official.im', 'send_message', bob.headers, {
      channelId: grpId,
      text: '这是稍后撤回的敏感草稿 secret_recall_token',
    });
    const m3 = await invoke('official.im', 'send_message', carol.headers, {
      channelId: grpId,
      text: '普通消息 abc_def 不含百分号',
    });
    expect(m1.status).toBe(200);
    expect(m2.status).toBe(200);
    expect(m3.status).toBe(200);

    const m1Obj = (m1.body.result as { message: { id: string; seq: number } }).message;
    const m2Obj = (m2.body.result as { message: { id: string } }).message;

    // Recall m2
    const recallRes = await invoke('official.im', 'recall_message', bob.headers, { messageId: m2Obj.id });
    expect(recallRes.status).toBe(200);

    // Search for recalled text returns 0 hits
    const searchRecalled = await invoke('official.im', 'search_messages', alice.headers, {
      channelId: grpId,
      query: 'secret_recall_token',
    });
    expect(searchRecalled.status).toBe(200);
    expect(((searchRecalled.body.result as { messages: unknown[] }).messages)).toHaveLength(0);

    // Search with literal '%' matches ONLY m1 (not m3!)
    const searchPct = await invoke('official.im', 'search_messages', alice.headers, {
      channelId: grpId,
      query: '100%_',
    });
    expect(searchPct.status).toBe(200);
    const pctHits = (searchPct.body.result as { messages: Array<{ id: string }> }).messages;
    expect(pctHits.map((x) => x.id)).toEqual([m1Obj.id]);

    // Pin message + verify list_messages aroundSeq + pinnedMessage
    const pinMsgRes = await invoke('official.im', 'pin_message', alice.headers, {
      channelId: grpId,
      messageId: m1Obj.id,
    });
    expect(pinMsgRes.status).toBe(200);

    const aroundRes = await invoke('official.im', 'list_messages', bob.headers, {
      channelId: grpId,
      aroundSeq: m1Obj.seq,
    });
    expect(aroundRes.status).toBe(200);
    const aroundData = aroundRes.body.result as {
      pinnedMessage: { id: string } | null;
      messages: Array<{ id: string }>;
    };
    expect(aroundData.pinnedMessage?.id).toBe(m1Obj.id);
    expect(aroundData.messages.some((x) => x.id === m1Obj.id)).toBe(true);

    // Pin conversation puts grpId first in list_channels for Bob
    const pinChRes = await invoke('official.im', 'set_channel_pin', bob.headers, {
      channelId: grpId,
      pinned: true,
    });
    expect(pinChRes.status).toBe(200);
    const bobChs = await invoke('official.im', 'list_channels', bob.headers);
    const bobChList = (bobChs.body.result as { channels: Array<{ id: string; pinned?: boolean }> }).channels;
    expect(bobChList[0]?.id).toBe(grpId);
    expect(bobChList[0]?.pinned).toBe(true);

    // Rename channel RBAC: non-owner Bob denied, owner Alice succeeds
    const bobRename = await invoke('official.im', 'rename_channel', bob.headers, {
      channelId: grpId,
      name: '擅自改名',
    });
    expect(bobRename.status).toBeGreaterThanOrEqual(400);

    const aliceRename = await invoke('official.im', 'rename_channel', alice.headers, {
      channelId: grpId,
      name: 'v2.10 发布协同群',
    });
    expect(aliceRename.status).toBe(200);

    // P0: Remove Bob from group -> Bob is immediately blocked from searching or reading aroundSeq!
    const kickBob = await invoke('official.im', 'remove_member', alice.headers, {
      channelId: grpId,
      memberId: bob.id,
    });
    expect(kickBob.status).toBe(200);

    const bobSearchAfterKick = await invoke('official.im', 'search_messages', bob.headers, {
      channelId: grpId,
      query: '交付',
    });
    expect(bobSearchAfterKick.status).toBeGreaterThanOrEqual(400);

    const bobListAfterKick = await invoke('official.im', 'list_messages', bob.headers, {
      channelId: grpId,
      aroundSeq: m1Obj.seq,
    });
    expect(bobListAfterKick.status).toBeGreaterThanOrEqual(400);
  });

  it('OA Approval P0-01 & Concurrency: strict canonical attachment validation, private read isolation, fail-closed uploadedBy, and atomic withdraw vs decide race', async () => {
    const { server, alice, bob, carol, dana, invoke } = await bootTestWorkspace();

    // 1. Reject encoded path traversal, external URL, javascript:, extra path segments, non-existent blobId
    for (const badUrl of [
      'https://evil.example/track.png',
      'javascript:alert(1)',
      '/api/storage/files/../secrets.env',
      '/api/storage/files/%2e%2e/secrets.env',
      '/api/storage/files/blob_abc123456/extra',
      '/api/storage/files/blob_nonexistent99',
    ]) {
      const badRes = await invoke('official.oa-approval', 'create_approval', bob.headers, {
        title: '非法附件报销',
        type: 'expense',
        amount: 500,
        attachments: [{ name: 'bad.png', url: badUrl }],
      });
      expect(badRes.status).toBeGreaterThanOrEqual(400);
    }

    // 2. Upload real files via /api/storage/upload (Alice & Bob in ws_default, plus a second isolated workspace!)
    const uploadAs = async (token: string, filename: string, content: string, workspaceId?: string) => {
      const fd = new FormData();
      fd.append('file', new Blob([content], { type: 'text/plain' }), filename);
      const res = await server.app.request('/api/storage/upload', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          ...(workspaceId ? { 'x-nebulaloom-workspace': workspaceId } : {}),
        },
        body: fd,
      });
      expect(res.status).toBe(201);
      const json = (await res.json()) as { file: { id: string; url: string; filename: string } };
      return json.file;
    };

    const aliceBlob = await uploadAs(alice.token, 'alice-private.txt', 'alice receipt');
    const bobBlob = await uploadAs(bob.token, 'bob-receipt.txt', 'bob receipt');

    // Create a second isolated workspace (Org B) and upload a blob inside Org B
    const wsBRes = await server.app.request('/api/workspaces', {
      method: 'POST',
      headers: alice.headers,
      body: JSON.stringify({ name: '隔离测试组织B' }),
    });
    expect(wsBRes.status).toBe(201);
    const wsBId = ((await wsBRes.json()) as { workspace: { id: string } }).workspace.id;
    const wsBBlob = await uploadAs(alice.token, 'wsb-secret.txt', 'org b secret', wsBId);

    // P0-01: Cross-workspace attachment reference MUST be denied (403) — both for Alice in ws_default AND Bob in ws_default!
    const crossWsAttachAlice = await invoke(
      'official.oa-approval',
      'create_approval',
      { ...alice.headers, 'x-nebulaloom-workspace': 'ws_default' },
      {
        title: '跨空间附件越权',
        type: 'expense',
        amount: 100,
        attachments: [{ name: 'wsb.txt', url: `/api/storage/files/${wsBBlob.id}` }],
      }
    );
    expect(crossWsAttachAlice.status).toBe(403);

    const crossWsAttachBob = await invoke('official.oa-approval', 'create_approval', bob.headers, {
      title: '跨空间附件越权-成员',
      type: 'expense',
      amount: 100,
      attachments: [{ name: 'wsb.txt', url: `/api/storage/files/${wsBBlob.id}` }],
    });
    expect(crossWsAttachBob.status).toBe(403);

    // P0-01: Non-uploader coworker (Bob referencing Alice's uploaded blob) MUST be denied (403)
    const coworkerAttach = await invoke('official.oa-approval', 'create_approval', bob.headers, {
      title: '越权引用他人文件',
      type: 'expense',
      amount: 100,
      attachments: [{ name: 'alice.txt', url: `/api/storage/files/${aliceBlob.id}` }],
    });
    expect(coworkerAttach.status).toBe(403);

    // P0-01 Fail-closed uploadedBy test: blob with empty uploaded_by MUST be denied for non-admin Bob (403)
    const orphanBlob = await uploadAs(bob.token, 'orphan.txt', 'orphan content');
    await server.kernel.db.coreQuery(`UPDATE core_storage_blobs SET uploaded_by = '' WHERE id = $1`, [orphanBlob.id]);
    const orphanAttach = await invoke('official.oa-approval', 'create_approval', bob.headers, {
      title: '缺失上传者附件',
      type: 'expense',
      amount: 100,
      attachments: [{ name: 'orphan.txt', url: `/api/storage/files/${orphanBlob.id}` }],
    });
    expect(orphanAttach.status).toBe(403);

    // P0-01: Valid self-uploaded attachment accepted, upgraded to access_scope='private', & returned with short-lived HMAC sig!
    const created = await invoke('official.oa-approval', 'create_approval', bob.headers, {
      title: '年假申请 2 天',
      type: 'leave',
      amount: 0,
      reason: '家庭休假',
      attachments: [{ name: 'proof.txt', blobId: bobBlob.id, url: `/api/storage/files/${bobBlob.id}?sig=ignored.fake` }],
      metadata: { leaveType: 'annual', startDate: '2026-12-20', endDate: '2026-12-21', days: 2 },
    });
    expect(created.status).toBe(200);
    const createdApr = (created.body.result as { approval: { id: string; attachments: Array<{ blobId?: string; url: string }>; metadata: { days?: number } } }).approval;
    expect(createdApr.attachments).toHaveLength(1);
    expect(createdApr.attachments[0]?.blobId).toBe(bobBlob.id);
    expect(createdApr.attachments[0]?.url).toMatch(new RegExp(`^/api/storage/files/${bobBlob.id}\\?sig=`));
    expect(createdApr.metadata.days).toBe(2);
    const appId = createdApr.id;

    // P0-01 Private Read Isolation Matrix:
    // 1. Unauthenticated -> 403
    const unauthDl = await server.app.request(`/api/storage/files/${bobBlob.id}`);
    expect(unauthDl.status).toBe(403);
    // 2. Uploader Bob -> 200
    const bobDl = await server.app.request(`/api/storage/files/${bobBlob.id}`, {
      headers: { Authorization: `Bearer ${bob.token}` },
    });
    expect(bobDl.status).toBe(200);
    // 3. Same-workspace unauthorized coworker Carol (NOT applicant, NOT approver) -> unsigned GET 403, refresh-url 403, list_approvals excludes Bob's item!
    const carolUnsignedDl = await server.app.request(`/api/storage/files/${bobBlob.id}`, {
      headers: { Authorization: `Bearer ${carol.token}` },
    });
    expect(carolUnsignedDl.status).toBe(403);
    const carolRefresh = await server.app.request(`/api/storage/files/${bobBlob.id}/refresh-url`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${carol.token}` },
    });
    expect(carolRefresh.status).toBe(403);
    const carolList = await invoke('official.oa-approval', 'list_approvals', carol.headers);
    expect(
      ((carolList.body.result as { approvals: Array<{ id: string }> }).approvals).some((a) => a.id === appId)
    ).toBe(false);
    // 4. Non-admin Approver Dana (manager with oa.approval.approve, NOT '*'):
    //    - Direct unsigned GET is 403 (cannot bypass approval object auth)
    //    - Authorized list_approvals returns a fresh signed attachment URL -> GET signed URL returns 200!
    const danaUnsignedDl = await server.app.request(`/api/storage/files/${bobBlob.id}`, {
      headers: { Authorization: `Bearer ${dana.token}` },
    });
    expect(danaUnsignedDl.status).toBe(403);
    const danaList = await invoke('official.oa-approval', 'list_approvals', dana.headers);
    const danaTarget = ((danaList.body.result as { approvals: Array<{ id: string; attachments: Array<{ url: string }> }> }).approvals).find(
      (a) => a.id === appId
    );
    expect(danaTarget?.attachments[0]?.url).toContain('?sig=');
    const danaSignedDl = await server.app.request(danaTarget!.attachments[0]!.url, {
      headers: { Authorization: `Bearer ${dana.token}` },
    });
    expect(danaSignedDl.status).toBe(200);
    // 5. Cross-workspace download by Bob -> 403
    const crossWsDl = await server.app.request(`/api/storage/files/${wsBBlob.id}`, {
      headers: { Authorization: `Bearer ${bob.token}` },
    });
    expect(crossWsDl.status).toBe(403);

    // Non-applicant (Carol and even admin Alice) CANNOT withdraw Bob's approval
    const carolWithdraw = await invoke('official.oa-approval', 'withdraw_approval', carol.headers, {
      approvalId: appId,
    });
    expect(carolWithdraw.status).toBeGreaterThanOrEqual(400);

    const aliceWithdraw = await invoke('official.oa-approval', 'withdraw_approval', alice.headers, {
      approvalId: appId,
    });
    expect(aliceWithdraw.status).toBeGreaterThanOrEqual(400);

    // P0 Atomic Race: Alice approves concurrently with Bob withdrawing -> exactly ONE succeeds!
    const [decideRes, withdrawRes] = await Promise.all([
      invoke('official.oa-approval', 'decide_approval', alice.headers, {
        approvalId: appId,
        decision: 'approved',
        comment: '同意',
      }),
      invoke('official.oa-approval', 'withdraw_approval', bob.headers, {
        approvalId: appId,
      }),
    ]);
    const okCount = [decideRes.status, withdrawRes.status].filter((s) => s === 200).length;
    const failCount = [decideRes.status, withdrawRes.status].filter((s) => s >= 400).length;
    expect(okCount).toBe(1);
    expect(failCount).toBe(1);

    // Subsequent re-decision on already finalized approval MUST fail
    const secondDecide = await invoke('official.oa-approval', 'decide_approval', alice.headers, {
      approvalId: appId,
      decision: 'rejected',
      comment: '重复审批',
    });
    expect(secondDecide.status).toBeGreaterThanOrEqual(400);
  });

  it('Tasks, Calendar, Base & Docs new actions: subtasks/comments, calendar allDay/validation, Base CSV security & schema ops, Docs star object auth', async () => {
    const { alice, bob, invoke } = await bootTestWorkspace();

    // --- Tasks: delete_subtask & comments ---
    const taskRes = await invoke('official.tasks', 'create_task', alice.headers, {
      title: 'v2.10 打磨验收',
      priority: 'high',
    });
    expect(taskRes.status).toBe(200);
    const taskId = ((taskRes.body.result as { task: { id: string } }).task).id;

    const addSub = await invoke('official.tasks', 'add_subtask', alice.headers, {
      taskId,
      title: '待删子任务',
    });
    expect(addSub.status).toBe(200);
    const subId = ((addSub.body.result as { task: { subtasks: Array<{ id: string }> } }).task).subtasks[0]!.id;

    const delSub = await invoke('official.tasks', 'delete_subtask', alice.headers, {
      taskId,
      subtaskId: subId,
    });
    expect(delSub.status).toBe(200);
    expect(((delSub.body.result as { task: { subtasks: unknown[] } }).task).subtasks).toHaveLength(0);

    const addComment = await invoke('official.tasks', 'add_comment', bob.headers, {
      taskId,
      content: '已自测看板拖拽和编辑抽屉',
    });
    expect(addComment.status).toBe(200);

    const listComments = await invoke('official.tasks', 'list_comments', alice.headers, { taskId });
    expect(listComments.status).toBe(200);
    expect(((listComments.body.result as { comments: Array<{ content: string }> }).comments)[0]?.content).toBe(
      '已自测看板拖拽和编辑抽屉'
    );

    // --- Calendar: update_event with allDay & reminderMinutes, rejects endAt <= startAt ---
    const evRes = await invoke('official.calendar', 'create_event', alice.headers, {
      title: '产品评审',
      startAt: '2026-12-22T02:00:00.000Z',
      endAt: '2026-12-22T03:00:00.000Z',
    });
    expect(evRes.status).toBe(200);
    const evId = ((evRes.body.result as { event: { id: string } }).event).id;

    const badTime = await invoke('official.calendar', 'update_event', alice.headers, {
      eventId: evId,
      startAt: '2026-12-22T05:00:00.000Z',
      endAt: '2026-12-22T04:00:00.000Z',
    });
    expect(badTime.status).toBeGreaterThanOrEqual(400);

    const updEv = await invoke('official.calendar', 'update_event', alice.headers, {
      eventId: evId,
      allDay: true,
      reminderMinutes: 30,
    });
    expect(updEv.status).toBe(200);
    const updatedEvent = (updEv.body.result as { event: { allDay: boolean; reminderMinutes: number } }).event;
    expect(updatedEvent.allDay).toBe(true);
    expect(updatedEvent.reminderMinutes).toBe(30);

    // --- Base: update_field, delete_field (blocks last field), import_csv URL guard, export_csv P0-03 formula guard ---
    const tblRes = await invoke('official.base', 'create_table', alice.headers, {
      name: '客户线索表',
      fields: [
        { id: 'f_name', name: '=HYPERLINK("http://evil","名称")', type: 'text' },
        { id: 'f_url', name: '-官网', type: 'url' },
        { id: 'f_stage', name: '阶段', type: 'select', options: [{ value: 's1', label: '跟进中', color: 'indigo' }] },
      ],
    });
    expect(tblRes.status).toBe(200);
    const tbl = (tblRes.body.result as { table: { id: string; fields: Array<{ id: string; name: string }> } }).table;

    const stageField = tbl.fields.find((f) => f.id === 'f_stage')!;
    const updField = await invoke('official.base', 'update_field', alice.headers, {
      tableId: tbl.id,
      fieldId: stageField.id,
      name: '商机阶段',
      options: [
        { value: 's1', label: '初筛', color: 'indigo' },
        { value: 's2', label: '已签约', color: 'emerald' },
      ],
    });
    expect(updField.status).toBe(200);

    // CSV import with quoted commas, malicious javascript: URL, ASCII '-', Unicode '−', leading whitespace, '\t', '\n'
    const csvInput = [
      '"=HYPERLINK(""http://evil"",""名称"")",-官网,商机阶段',
      '"=CMD|\' /C calc\'!A0",javascript:alert(1),初筛',
      '"-2+3*cmd",https://acme.example,已签约',
      '"  +1+1",https://safe.example,初筛',
      '"\t@SUM(A1)",https://tab.example,初筛',
      '"\nmultiline, ""quoted""",https://nl.example,已签约',
      '"\u22129+1",https://minus.example,初筛',
    ].join('\n');
    const impRes = await invoke('official.base', 'import_csv', alice.headers, {
      tableId: tbl.id,
      csv: csvInput,
    });
    expect(impRes.status).toBe(200);
    expect((impRes.body.result as { importedCount: number }).importedCount).toBe(6);

    // Also insert raw records containing untrimmed leading whitespace, \t, \r, \n + formula triggers to verify export_csv directly
    expect(
      (await invoke('official.base', 'create_record', alice.headers, {
        tableId: tbl.id,
        values: { f_name: '  +1+1', f_url: 'https://ws.example', f_stage: 's1' },
      })).status
    ).toBe(200);
    expect(
      (await invoke('official.base', 'create_record', alice.headers, {
        tableId: tbl.id,
        values: { f_name: '\t@SUM(A1)', f_url: 'https://tab2.example', f_stage: 's1' },
      })).status
    ).toBe(200);
    expect(
      (await invoke('official.base', 'create_record', alice.headers, {
        tableId: tbl.id,
        values: { f_name: '\nmultiline, "quoted"', f_url: 'https://nl2.example', f_stage: 's2' },
      })).status
    ).toBe(200);

    // P0-03: Verify headers AND data cells escape ASCII '-', Unicode '−', '=', '+', '@', leading whitespace, '\t', '\n', and RFC-4180 quotes!
    const expRes = await invoke('official.base', 'export_csv', alice.headers, { tableId: tbl.id });
    expect(expRes.status).toBe(200);
    const exportedCsv = String((expRes.body.result as { csv: string }).csv);
    expect(exportedCsv).not.toContain('javascript:alert(1)');
    expect(exportedCsv).toContain('https://acme.example');
    expect(exportedCsv).toContain('"\'=HYPERLINK(""http://evil"",""名称"")",\'-官网');
    expect(exportedCsv).toContain("'=CMD|");
    expect(exportedCsv).toContain("'-2+3*cmd");
    expect(exportedCsv).toContain("'  +1+1");
    expect(exportedCsv).toContain("'\t@SUM(A1)");
    expect(exportedCsv).toContain('"\'\nmultiline, ""quoted"""');
    expect(exportedCsv).toContain("'\u22129+1");

    // Delete fields until 1 remains -> deleting the last field MUST be rejected
    const urlField = tbl.fields.find((f) => f.id === 'f_url')!;
    expect((await invoke('official.base', 'delete_field', alice.headers, { tableId: tbl.id, fieldId: urlField.id })).status).toBe(200);
    expect((await invoke('official.base', 'delete_field', alice.headers, { tableId: tbl.id, fieldId: stageField.id })).status).toBe(200);
    const nameField = tbl.fields.find((f) => f.id === 'f_name')!;
    const delLastField = await invoke('official.base', 'delete_field', alice.headers, {
      tableId: tbl.id,
      fieldId: nameField.id,
    });
    expect(delLastField.status).toBeGreaterThanOrEqual(400);

    // --- Docs: toggle_star enforces object visibility (private doc denied for non-owner) ---
    const privDocRes = await invoke('official.docs', 'create_doc', alice.headers, {
      title: '仅自己可见草稿',
      contentMd: '# Private',
      shareScope: 'private',
    });
    expect(privDocRes.status).toBe(200);
    const privDocId = ((privDocRes.body.result as { doc: { id: string } }).doc).id;

    // Bob has NO access to Alice's private doc -> toggle_star MUST fail!
    const bobStarPriv = await invoke('official.docs', 'toggle_star', bob.headers, { docId: privDocId });
    expect(bobStarPriv.status).toBeGreaterThanOrEqual(400);

    // Alice stars her own doc -> appears under starredOnly=true
    const aliceStar = await invoke('official.docs', 'toggle_star', alice.headers, { docId: privDocId });
    expect(aliceStar.status).toBe(200);
    expect((aliceStar.body.result as { starred: boolean }).starred).toBe(true);

    const starredList = await invoke('official.docs', 'list_docs', alice.headers, { starredOnly: true });
    expect(starredList.status).toBe(200);
    const starredIds = ((starredList.body.result as { docs: Array<{ id: string }> }).docs).map((d) => d.id);
    expect(starredIds).toContain(privDocId);
  });

  it('Mail P0 HTML Sanitizer: strips scripts/iframes/svg/event-handlers/javascript: URLs and blocks remote tracking images by default', () => {
    const hostileHtml = [
      '<p onclick="alert(1)">Hello <b>World</b></p>',
      '<script>fetch("https://evil.test/steal")</script>',
      '<iframe srcdoc="<script>alert(2)</script>"></iframe>',
      '<svg onload="alert(3)"><circle r="10"/></svg>',
      '<style>body{background:url(https://track.evil/css)}</style>',
      '<a href="javascript:alert(4)" onmouseover="evil()">Bad Link</a>',
      '<a href="https://nebulaloom.com/docs">Good Link</a>',
      '<img src="https://track.evil/1x1.gif" alt="pixel" onerror="alert(5)" />',
      '<img src="data:image/svg+xml,<svg onload=alert(6)>" alt="data-xss" />',
    ].join('');

    // Default: remote images blocked!
    const defaultRes = sanitizeMailHtml(hostileHtml, { allowRemoteImages: false });
    expect(defaultRes.blockedImagesCount).toBe(1);
    const flatDefault = collectNodes(defaultRes.nodes);

    // No script, iframe, svg, style, or img tags exist in the sanitized AST
    const elementTags = flatDefault
      .filter((n): n is Extract<SafeHtmlNode, { type: 'element' }> => n.type === 'element')
      .map((n) => n.tag);
    expect(elementTags).not.toContain('script');
    expect(elementTags).not.toContain('iframe');
    expect(elementTags).not.toContain('svg');
    expect(elementTags).not.toContain('style');
    expect(elementTags).not.toContain('img');

    // Tracking pixel turned into blocked_image placeholder; data: image completely dropped
    expect(flatDefault.some((n) => n.type === 'blocked_image' && n.alt === 'pixel')).toBe(true);

    // No event handlers or javascript: href survived
    for (const n of flatDefault) {
      if (n.type === 'element') {
        for (const [k, v] of Object.entries(n.attrs)) {
          expect(k.toLowerCase().startsWith('on')).toBe(false);
          expect(String(v).toLowerCase()).not.toContain('javascript:');
        }
      }
    }

    // Good HTTPS link kept with safe target & rel
    const goodLink = flatDefault.find(
      (n): n is Extract<SafeHtmlNode, { type: 'element' }> =>
        n.type === 'element' && n.tag === 'a' && n.attrs.href === 'https://nebulaloom.com/docs'
    );
    expect(goodLink).toBeTruthy();
    expect(goodLink?.attrs.rel).toBe('noopener noreferrer nofollow');
    expect(goodLink?.attrs.target).toBe('_blank');

    // Explicit opt-in: allowRemoteImages = true renders ONLY the https:// image (still drops data: image!)
    const allowedRes = sanitizeMailHtml(hostileHtml, { allowRemoteImages: true });
    expect(allowedRes.blockedImagesCount).toBe(0);
    const imgs = collectNodes(allowedRes.nodes).filter(
      (n): n is Extract<SafeHtmlNode, { type: 'element' }> => n.type === 'element' && n.tag === 'img'
    );
    expect(imgs).toHaveLength(1);
    expect(imgs[0]?.attrs.src).toBe('https://track.evil/1x1.gif');
    expect(imgs[0]?.attrs.referrerPolicy).toBe('no-referrer');
  });
});
