import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('NebulaLoom Rich IM: 1-on-1 DMs, Feishu/DingTalk Media, Reactions, Replies, Recall & Meeting Sync', () => {
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()?.kernel.close();
  });

  it('Supports private 1-on-1 DMs with peer resolution & strict member isolation, structured media, Range playback, replies, reactions & recall', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im'],
    });
    servers.push(bundle);

    const bootPrincipal = {
      id: 'sys',
      workspaceId: 'ws_default',
      type: 'system' as const,
      username: 'system',
      displayName: 'System',
      roles: ['owner'],
      permissions: ['*'],
    };

    const adminSetup = await bundle.kernel.invokeAction<{
      token: string;
      principal: { id: string; workspaceId: string; type: 'user'; username: string; displayName: string; roles: string[]; permissions: string[] };
    }>(
      'official.auth-org',
      'setup_admin',
      { username: 'admin', displayName: '管理员', password: 'AdminPassword123!' },
      bootPrincipal
    );
    const admin = adminSetup.principal;

    await bundle.kernel.invokeAction(
      'official.auth-org',
      'create_user',
      { username: 'alice', displayName: '爱丽丝', password: 'AlicePassword123!', roles: ['member'] },
      admin
    );
    await bundle.kernel.invokeAction(
      'official.auth-org',
      'create_user',
      { username: 'bob', displayName: '鲍勃', password: 'BobPassword123!', roles: ['member'] },
      admin
    );

    const aliceLogin = await bundle.kernel.invokeAction<{ token: string; principal: typeof admin }>(
      'official.auth-org',
      'login',
      { username: 'alice', password: 'AlicePassword123!' },
      bootPrincipal
    );
    const bobLogin = await bundle.kernel.invokeAction<{ token: string; principal: typeof admin }>(
      'official.auth-org',
      'login',
      { username: 'bob', password: 'BobPassword123!' },
      bootPrincipal
    );
    const alice = aliceLogin.principal;
    const bob = bobLogin.principal;

    // 1. Create 1-on-1 DM between admin & alice
    const dm = await bundle.kernel.invokeAction<{
      channel: { id: string; type: string; name: string; peerUser?: { username: string; displayName: string } };
    }>('official.im', 'create_direct', { targetUserId: alice.id }, admin);
    expect(dm.channel.type).toBe('direct');
    expect(dm.channel.name).toBe('爱丽丝');
    expect(dm.channel.peerUser?.username).toBe('alice');

    // Alice sees admin's display name in her DM list
    const aliceChannels = await bundle.kernel.invokeAction<{
      channels: Array<{ id: string; type: string; name: string }>;
    }>('official.im', 'list_channels', {}, alice);
    const aliceDm = aliceChannels.channels.find((c) => c.id === dm.channel.id);
    expect(aliceDm?.name).toBe('管理员');

    // Bob is strictly blocked from reading or posting into admin <-> alice private DM
    await expect(
      bundle.kernel.invokeAction('official.im', 'list_messages', { channelId: dm.channel.id }, bob)
    ).rejects.toThrow(/无权访问/);

    // 2. Upload media via /api/storage/upload and verify Range 206 playback with authenticated session cookie
    const fakeMediaBytes = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    const upRes = await bundle.app.request('/api/storage/upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminSetup.token}`,
      },
      body: JSON.stringify({
        filename: 'demo-clip.mp4',
        mimeType: 'video/mp4',
        dataBase64: fakeMediaBytes.toString('base64'),
      }),
    });
    expect(upRes.status).toBe(201);
    const upJson = (await upRes.json()) as {
      file: { id: string; filename: string; mimeType: string; sizeBytes: number };
    };

    const rangeRes = await bundle.app.request(`/api/storage/files/${upJson.file.id}`, {
      headers: {
        Authorization: `Bearer ${aliceLogin.token}`,
        Range: 'bytes=0-9',
      },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('accept-ranges')).toBe('bytes');
    expect(rangeRes.headers.get('content-range')).toBe(`bytes 0-9/${fakeMediaBytes.length}`);
    expect(await rangeRes.text()).toBe('0123456789');

    // 3. Send structured media message into 1-on-1 DM
    const sentMedia = await bundle.kernel.invokeAction<{
      messageId: string;
      message: { id: string; attachments?: Array<{ kind: string; filename: string }> };
    }>(
      'official.im',
      'send_message',
      {
        channelId: dm.channel.id,
        text: '',
        attachments: [
          {
            id: upJson.file.id,
            filename: upJson.file.filename,
            mimeType: upJson.file.mimeType,
            sizeBytes: upJson.file.sizeBytes,
            url: `/api/storage/files/${upJson.file.id}`,
          },
        ],
      },
      admin
    );
    expect(sentMedia.message.attachments?.[0]?.kind).toBe('video');

    // Channel list shows smart media preview ("[视频] demo-clip.mp4")
    const channelsAfter = await bundle.kernel.invokeAction<{
      channels: Array<{ id: string; lastMessage?: { preview: string } }>;
    }>('official.im', 'list_channels', {}, alice);
    expect(channelsAfter.channels.find((c) => c.id === dm.channel.id)?.lastMessage?.preview).toContain('[视频]');

    // 4. Alice replies with quote & toggles emoji reaction
    const reply = await bundle.kernel.invokeAction<{
      message: { id: string; replyTo?: { id: string; senderName: string; preview: string } };
    }>(
      'official.im',
      'send_message',
      {
        channelId: dm.channel.id,
        text: '收到视频，我马上看！',
        replyToId: sentMedia.messageId,
      },
      alice
    );
    expect(reply.message.replyTo?.id).toBe(sentMedia.messageId);
    expect(reply.message.replyTo?.preview).toContain('[视频]');

    const reacted = await bundle.kernel.invokeAction<{
      message: { reactions?: Record<string, Array<{ userId: string }>> };
    }>('official.im', 'toggle_reaction', { messageId: reply.message.id, emoji: '👍' }, admin);
    expect(reacted.message.reactions?.['👍']?.length).toBe(1);

    // Toggling same emoji removes it
    const unReacted = await bundle.kernel.invokeAction<{
      message: { reactions?: Record<string, Array<{ userId: string }>> };
    }>('official.im', 'toggle_reaction', { messageId: reply.message.id, emoji: '👍' }, admin);
    expect(unReacted.message.reactions?.['👍']).toBeUndefined();

    // 5. Recall permission enforcement: Alice cannot recall Admin's message, but CAN recall her own
    await expect(
      bundle.kernel.invokeAction('official.im', 'recall_message', { messageId: sentMedia.messageId }, alice)
    ).rejects.toThrow(/仅发送者本人或管理员可撤回/);

    const recalled = await bundle.kernel.invokeAction<{
      message: { recalled: boolean; text?: string };
    }>('official.im', 'recall_message', { messageId: reply.message.id }, alice);
    expect(recalled.message.recalled).toBe(true);
    expect(recalled.message.text).toBeUndefined();

    // 6. Idempotent send_message deduplication:
    //    (a) Concurrent/duplicate requests with the same clientMsgId produce exactly 1 message
    const [dupA, dupB] = await Promise.all([
      bundle.kernel.invokeAction<{ messageId: string }>(
        'official.im',
        'send_message',
        { channelId: dm.channel.id, text: '@知翰 hi', clientMsgId: 'cmsg_test_dedup_1' },
        alice
      ),
      bundle.kernel.invokeAction<{ messageId: string }>(
        'official.im',
        'send_message',
        { channelId: dm.channel.id, text: '@知翰 hi', clientMsgId: 'cmsg_test_dedup_1' },
        alice
      ),
    ]);
    expect(dupA.messageId).toBe(dupB.messageId);

    //    (b) Rapid duplicate requests without clientMsgId (older clients) also deduplicate within 1200ms
    const [rapid1, rapid2] = await Promise.all([
      bundle.kernel.invokeAction<{ messageId: string }>(
        'official.im',
        'send_message',
        { channelId: dm.channel.id, text: '防重复连击测试' },
        alice
      ),
      bundle.kernel.invokeAction<{ messageId: string }>(
        'official.im',
        'send_message',
        { channelId: dm.channel.id, text: '防重复连击测试' },
        alice
      ),
    ]);
    expect(rapid1.messageId).toBe(rapid2.messageId);

    // 7. Incremental delta sync (afterSeq + readReceiptUpdates), history pagination (beforeSeq + hasMore),
    //    and immediate initial readReceipt returned directly on send_message
    const m1 = await bundle.kernel.invokeAction<{
      message: {
        id: string;
        seq: number;
        readReceipt?: { readCount: number; unreadCount: number; totalRecipients: number };
      };
    }>('official.im', 'send_message', { channelId: dm.channel.id, text: '分页消息 1' }, admin);
    expect(m1.message.readReceipt?.readCount).toBe(0);
    expect(m1.message.readReceipt?.unreadCount).toBe(1);
    expect(m1.message.readReceipt?.totalRecipients).toBe(1);

    const m2 = await bundle.kernel.invokeAction<{ message: { id: string; seq: number } }>(
      'official.im',
      'send_message',
      { channelId: dm.channel.id, text: '分页消息 2' },
      admin
    );
    const m3 = await bundle.kernel.invokeAction<{ message: { id: string; seq: number } }>(
      'official.im',
      'send_message',
      { channelId: dm.channel.id, text: '分页消息 3' },
      admin
    );

    // Fetch latest 2 messages -> hasMore should be true
    const pageLatest = await bundle.kernel.invokeAction<{
      messages: Array<{ id: string; seq: number; text?: string }>;
      hasMore: boolean;
      latestSeq: number;
    }>('official.im', 'list_messages', { channelId: dm.channel.id, limit: 2 }, admin);
    expect(pageLatest.messages.map((m) => m.id)).toEqual([m2.message.id, m3.message.id]);
    expect(pageLatest.hasMore).toBe(true);
    expect(pageLatest.latestSeq).toBe(m3.message.seq);

    // Fetch older page via beforeSeq -> contains m1 and earlier messages
    const pageOlder = await bundle.kernel.invokeAction<{
      messages: Array<{ id: string; seq: number }>;
      hasMore: boolean;
    }>(
      'official.im',
      'list_messages',
      { channelId: dm.channel.id, beforeSeq: m2.message.seq, limit: 2 },
      admin
    );
    expect(pageOlder.messages.some((m) => m.id === m1.message.id)).toBe(true);
    expect(pageOlder.messages.every((m) => m.seq < m2.message.seq)).toBe(true);

    // Alice marks channel read via atomic bulk SQL -> admin's afterSeq delta sync receives readReceiptUpdates
    const marked = await bundle.kernel.invokeAction<{ markedCount: number }>(
      'official.im',
      'mark_channel_read',
      { channelId: dm.channel.id, upToSeq: m3.message.seq },
      alice
    );
    expect(marked.markedCount).toBeGreaterThanOrEqual(3);

    const m4 = await bundle.kernel.invokeAction<{ message: { id: string; seq: number } }>(
      'official.im',
      'send_message',
      { channelId: dm.channel.id, text: '增量新消息 4' },
      alice
    );

    const delta = await bundle.kernel.invokeAction<{
      messages: Array<{ id: string; seq: number }>;
      readReceiptUpdates?: Record<string, { readCount: number; unreadCount: number }>;
    }>(
      'official.im',
      'list_messages',
      { channelId: dm.channel.id, afterSeq: m3.message.seq },
      admin
    );
    expect(delta.messages.map((m) => m.id)).toEqual([m4.message.id]);
    expect(delta.readReceiptUpdates?.[m1.message.id]?.readCount).toBe(1);
    expect(delta.readReceiptUpdates?.[m1.message.id]?.unreadCount).toBe(0);
    expect(delta.readReceiptUpdates?.[m3.message.id]?.readCount).toBe(1);
  });
});
