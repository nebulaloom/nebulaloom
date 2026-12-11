import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createNebulaLoomServer } from '@nebulaloom/server';
import {
  nebulaloomChannelPlugin,
  setNebulaLoomRuntime,
  uploadNebulaLoomFile,
} from '../extensions/openclaw-channel-nebulaloom/src/channel.mjs';

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function invokeAs(
  baseUrl: string,
  token: string,
  pluginId: string,
  action: string,
  payload: Record<string, unknown> = {}
) {
  const res = await fetch(`${baseUrl}/api/plugins/${pluginId}/actions/${action}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  const json = (await res.json()) as {
    ok?: boolean;
    result?: Record<string, unknown>;
    error?: string;
  };
  return { status: res.status, json };
}

// Minimal valid 1x1 PNG bytes
const SAMPLE_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=',
  'base64'
);
const SAMPLE_PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n', 'utf8');

describe('OpenClaw Bidirectional Image & File Attachment Pipeline', () => {
  it('delivers inbound images & attachments from App to OpenClaw (including image-only messages & workspace isolation) and delivers outbound media back to App', async () => {
    const mediaDir = mkdtempSync(join(tmpdir(), 'nebulaloom-openclaw-media-test-'));
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im', 'official.openclaw'],
    });
    const port = await getFreePort();
    const running = await bundle.listen({ host: '127.0.0.1', port });

    try {
      // 1. Setup workspace A (default) + admin + OpenClaw bot
      const setupRes = await fetch(`${running.url}/api/auth/setup-admin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', displayName: '管理员', password: 'Password123!' }),
      });
      const adminToken = ((await setupRes.json()) as { session: { token: string } }).session.token;

      const createdBot = await invokeAs(running.url, adminToken, 'official.openclaw', 'create_bot', {
        name: '多模态龙虾',
        handle: 'vision-claw',
        visibility: 'private',
      });
      expect(createdBot.status).toBe(200);
      const { bot, botToken } = createdBot.json.result as {
        bot: { id: string };
        botToken: string;
      };

      // Also create a second workspace B + bot B to verify strict cross-workspace isolation on /api/storage/files/:id
      const createWsB = await fetch(`${running.url}/api/workspaces`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ name: '隔离团队 B' }),
      });
      expect(createWsB.status).toBe(201);
      const wsBId = ((await createWsB.json()) as { workspace: { id: string } }).workspace.id;
      await fetch(`${running.url}/api/workspaces/${encodeURIComponent(wsBId)}/switch`, {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}` },
      });
      const createdBotB = await invokeAs(running.url, adminToken, 'official.openclaw', 'create_bot', {
        name: '团队B龙虾',
        handle: 'wsb-claw',
      });
      const botBToken = (createdBotB.json.result as { botToken: string }).botToken;

      // Switch admin back to default workspace
      await fetch(`${running.url}/api/workspaces/ws_default/switch`, {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}` },
      });

      // 2. User uploads PNG (JSON base64) and PDF (multipart/form-data)
      const uploadPng = await fetch(`${running.url}/api/storage/upload`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          filename: 'screenshot-bug.png',
          mimeType: 'image/png',
          dataBase64: SAMPLE_PNG_BYTES.toString('base64'),
        }),
      });
      expect(uploadPng.status).toBe(201);
      const pngMeta = ((await uploadPng.json()) as { file: { id: string; filename: string; mimeType: string; sizeBytes: number } }).file;

      const pdfForm = new FormData();
      pdfForm.append('file', new Blob([SAMPLE_PDF_BYTES], { type: 'application/pdf' }), 'spec.pdf');
      const uploadPdf = await fetch(`${running.url}/api/storage/upload`, {
        method: 'POST',
        headers: { authorization: `Bearer ${adminToken}` },
        body: pdfForm,
      });
      expect(uploadPdf.status).toBe(201);
      const pdfMeta = ((await uploadPdf.json()) as { file: { id: string; filename: string; mimeType: string; sizeBytes: number } }).file;

      // 3. Verify Bot Token storage auth: same workspace succeeds, cross-workspace gets 403
      const sameWsDownload = await fetch(`${running.url}/api/storage/files/${pngMeta.id}`, {
        headers: { authorization: `Bearer ${botToken}` },
      });
      expect(sameWsDownload.status).toBe(200);
      expect(Buffer.from(await sameWsDownload.arrayBuffer()).equals(SAMPLE_PNG_BYTES)).toBe(true);

      const crossWsDownload = await fetch(`${running.url}/api/storage/files/${pngMeta.id}`, {
        headers: { authorization: `Bearer ${botBToken}` },
      });
      expect(crossWsDownload.status).toBe(403);

      // 4. Open DM with bot and wire mock OpenClaw runtime capturing inbound MediaPath/MediaPaths + replying with outbound media
      const dmRes = await invokeAs(running.url, adminToken, 'official.openclaw', 'open_dm', {
        botId: bot.id,
      });
      expect(dmRes.status).toBe(200);
      const dmChannelId = (dmRes.json.result?.channel as { id: string }).id;

      const replyImagePath = join(mediaDir, 'generated-chart.png');
      writeFileSync(replyImagePath, SAMPLE_PNG_BYTES);
      const replyPdfPath = join(mediaDir, 'analysis-report.pdf');
      writeFileSync(replyPdfPath, SAMPLE_PDF_BYTES);

      const dispatchedContexts: Array<Record<string, unknown>> = [];
      setNebulaLoomRuntime({
        channel: {
          reply: {
            finalizeInboundContext: (c: Record<string, unknown>) => c,
            dispatchReplyWithBufferedBlockDispatcher: async ({
              ctx: inboundCtx,
              dispatcherOptions,
            }: {
              ctx: Record<string, unknown>;
              dispatcherOptions: {
                deliver: (payload: Record<string, unknown>) => Promise<void>;
              };
            }) => {
              dispatchedContexts.push(inboundCtx);
              await dispatcherOptions.deliver({
                text: '收到截图，已分析完毕并附上结果图！',
                mediaUrl: replyImagePath,
              });
            },
          },
        },
      });

      const ac = new AbortController();
      const startPromise = nebulaloomChannelPlugin.gateway.startAccount({
        accountId: 'media-test',
        cfg: {
          channels: {
            nebulaloom: {
              enabled: true,
              serverUrl: running.url,
              botToken,
            },
          },
        },
        mediaInboundDir: mediaDir,
        abortSignal: ac.signal,
        log: { info: () => {}, warn: () => {}, error: () => {} },
      });

      // Wait briefly for channel WS to connect
      await new Promise((r) => setTimeout(r, 250));

      // 5. User sends IMAGE-ONLY message (empty text!) to OpenClaw DM
      const sendImgOnly = await invokeAs(running.url, adminToken, 'official.im', 'send_message', {
        channelId: dmChannelId,
        text: '',
        attachments: [
          {
            id: pngMeta.id,
            filename: pngMeta.filename,
            mimeType: pngMeta.mimeType,
            sizeBytes: pngMeta.sizeBytes,
            url: `/api/storage/files/${pngMeta.id}`,
            kind: 'image',
          },
        ],
      });
      expect(sendImgOnly.status).toBe(200);

      // Wait for OpenClaw runtime to receive & reply
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        if (dispatchedContexts.length >= 1) break;
        await new Promise((r) => setTimeout(r, 40));
      }
      expect(dispatchedContexts.length).toBe(1);
      const firstCtx = dispatchedContexts[0]!;
      expect(typeof firstCtx.MediaPath).toBe('string');
      expect(Array.isArray(firstCtx.MediaPaths)).toBe(true);
      expect((firstCtx.MediaPaths as string[]).length).toBe(1);
      expect(firstCtx.MediaType).toBe('image/png');
      expect(String(firstCtx.BodyForAgent)).toContain('screenshot-bug.png');
      // Exact PNG bytes were downloaded to disk!
      expect(readFileSync(String(firstCtx.MediaPath)).equals(SAMPLE_PNG_BYTES)).toBe(true);

      // 6. Also test user sending text + PDF attachment
      const sendPdfMsg = await invokeAs(running.url, adminToken, 'official.im', 'send_message', {
        channelId: dmChannelId,
        text: '请总结这份 PDF 文档',
        attachments: [
          {
            id: pdfMeta.id,
            filename: pdfMeta.filename,
            mimeType: pdfMeta.mimeType,
            sizeBytes: pdfMeta.sizeBytes,
            url: `/api/storage/files/${pdfMeta.id}`,
            kind: 'pdf',
          },
        ],
      });
      expect(sendPdfMsg.status).toBe(200);
      const deadline2 = Date.now() + 4000;
      while (Date.now() < deadline2) {
        if (dispatchedContexts.length >= 2) break;
        await new Promise((r) => setTimeout(r, 40));
      }
      expect(dispatchedContexts.length).toBe(2);
      const secondCtx = dispatchedContexts[1]!;
      expect(secondCtx.MediaType).toBe('application/pdf');
      expect(readFileSync(String(secondCtx.MediaPath)).equals(SAMPLE_PDF_BYTES)).toBe(true);

      // 7. Test explicit outbound.sendMedia (OpenClaw proactively sends a PDF attachment back to App)
      const sendMediaRes = await nebulaloomChannelPlugin.outbound.sendMedia({
        to: `nebulaloom:${dmChannelId}`,
        filePath: replyPdfPath,
        caption: '这是为你生成的 PDF 报告',
        cfg: { channels: { nebulaloom: { serverUrl: running.url, botToken } } },
      });
      expect(sendMediaRes.ok).toBe(true);
      expect(sendMediaRes.attachments?.length).toBe(1);

      // Also verify direct uploadNebulaLoomFile helper
      const directUpload = await uploadNebulaLoomFile({
        serverUrl: running.url,
        botToken,
        buffer: SAMPLE_PNG_BYTES,
        filename: 'buffer-test.png',
        mimeType: 'image/png',
      });
      expect(directUpload.kind).toBe('image');
      expect(directUpload.url).toMatch(/^\/api\/storage\/files\/blob_/);

      // Wait briefly for reply delivery and verify App user sees BOTH bot attachments in list_messages
      await new Promise((r) => setTimeout(r, 200));
      const msgListRes = await invokeAs(running.url, adminToken, 'official.im', 'list_messages', {
        channelId: dmChannelId,
      });
      const msgs = msgListRes.json.result?.messages as Array<{
        senderId: string;
        text?: string;
        attachments?: Array<{ id: string; filename: string; kind: string; url: string }>;
      }>;

      const botImgReply = msgs.find(
        (m) =>
          m.senderId === bot.id &&
          m.text?.includes('收到截图') &&
          m.attachments?.some((a) => a.kind === 'image' && a.filename.includes('generated-chart.png'))
      );
      expect(botImgReply).toBeDefined();

      const botPdfReply = msgs.find(
        (m) =>
          m.senderId === bot.id &&
          m.text?.includes('PDF 报告') &&
          m.attachments?.some((a) => a.kind === 'pdf' && a.filename.includes('analysis-report.pdf'))
      );
      expect(botPdfReply).toBeDefined();

      // App user can download the bot-uploaded image with their own session token
      const botImgUrl = botImgReply!.attachments![0]!.url;
      const appDownload = await fetch(`${running.url}${botImgUrl}`, {
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(appDownload.status).toBe(200);
      expect(Buffer.from(await appDownload.arrayBuffer()).equals(SAMPLE_PNG_BYTES)).toBe(true);

      ac.abort();
      await startPromise;
    } finally {
      setNebulaLoomRuntime(null);
      await running.close();
      rmSync(mediaDir, { recursive: true, force: true });
    }
  });
});
