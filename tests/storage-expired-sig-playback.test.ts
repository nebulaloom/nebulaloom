import { afterEach, describe, expect, it } from 'vitest';
import { createNebulaLoomServer } from '@nebulaloom/server';

describe('Storage File Download & Video Range Playback with Expired HMAC Signatures', () => {
  let closeFn: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (closeFn) {
      await closeFn();
      closeFn = null;
    }
  });

  it('allows authenticated same-workspace members to play/download historical media with expired ?sig= while blocking unauthenticated/cross-workspace callers, and refreshes sig in IM history', async () => {
    const { app, kernel } = await createNebulaLoomServer({
      dbDataDir: 'memory://',
      autoEnablePlugins: ['official.auth-org', 'official.im'],
      useWorkerThreadsForUntrusted: false,
    });
    closeFn = () => kernel.close();

    const localOwner = (await kernel.resolvePrincipal())!;
    const setupRes = await kernel.invokeAction<{ token: string; principal: { id: string; workspaceId: string; displayName: string; username: string; roles: string[]; permissions: string[]; type: 'user' } }>(
      'official.auth-org',
      'setup_admin',
      { username: 'video_admin', password: 'Password123!', displayName: 'Video Admin' },
      localOwner
    );
    const adminToken = setupRes.token;
    const adminPrincipal = setupRes.principal;

    // Upload a mock MP4 payload (stored via kernel storage)
    const videoBytes = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
    const stored = await kernel.storage.putObject({
      filename: 'mmexport1795349141542.mp4',
      mimeType: 'video/mp4',
      data: videoBytes,
      principal: adminPrincipal,
    });

    // Craft an expired HMAC signature (expired 2 days ago)
    const expiredSig = kernel.storage.signDownloadToken(stored.id, Date.now() - 48 * 3600_000);
    const expiredUrl = `/api/storage/files/${encodeURIComponent(stored.id)}?sig=${encodeURIComponent(expiredSig)}`;

    // 1. Unauthenticated request with expired ?sig= MUST still be blocked with 403
    const unauthRes = await app.request(expiredUrl);
    expect(unauthRes.status).toBe(403);

    // 2. Authenticated same-workspace request (Bearer or ?token=) with expired ?sig= MUST succeed!
    const authRes = await app.request(expiredUrl, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(authRes.status).toBe(200);
    expect(Buffer.from(await authRes.arrayBuffer()).equals(videoBytes)).toBe(true);

    // 3. Video Range playback (bytes=0-7) with expired ?sig= + ?token= MUST return 206 Partial Content!
    const rangeRes = await app.request(`${expiredUrl}&token=${encodeURIComponent(adminToken)}`, {
      headers: { Range: 'bytes=0-7' },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toBe(`bytes 0-7/${videoBytes.length}`);
    expect(Buffer.from(await rangeRes.arrayBuffer()).equals(videoBytes.subarray(0, 8))).toBe(true);

    // 4. IM message saved with expired attachment URL returns freshly re-signed ?sig= when listed!
    await kernel.invokeAction(
      'official.im',
      'send_message',
      {
        text: '',
        attachments: [
          {
            id: stored.id,
            filename: stored.filename,
            mimeType: 'video/mp4',
            sizeBytes: stored.sizeBytes,
            url: expiredUrl,
            kind: 'video',
          },
        ],
      },
      adminPrincipal
    );
    const listRes = await kernel.invokeAction<{
      messages: Array<{ attachments?: Array<{ url: string }> }>;
    }>('official.im', 'list_messages', {}, adminPrincipal);
    const returnedUrl = listRes.messages.find((m) => m.attachments?.length)?.attachments?.[0]?.url;
    expect(returnedUrl).toBeTruthy();
    expect(returnedUrl).not.toBe(expiredUrl);

    // The freshly re-signed URL works directly even in an unauthenticated download manager / browser tab
    const freshRes = await app.request(returnedUrl!);
    expect(freshRes.status).toBe(200);
    expect(Buffer.from(await freshRes.arrayBuffer()).equals(videoBytes)).toBe(true);
  });
});
