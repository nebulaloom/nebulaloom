import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createNebulaLoomServer } from '@nebulaloom/server';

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

describe('OpenClaw Channel & Conversational Bot Plugin (DM + Group + WS Stream + Gateway Mode)', () => {
  it('connects OpenClaw via /ws/openclaw stream, supports 1-on-1 DM, group join, @mention filtering, and channel extension outbound send', async () => {
    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.auth-org', 'official.im', 'official.openclaw'],
    });
    const port = await getFreePort();
    const running = await bundle.listen({ host: '127.0.0.1', port });

    let ws: WebSocket | null = null;
    try {
      // 1. Setup admin & member alice
      const setupRes = await fetch(`${running.url}/api/auth/setup-admin`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'admin', displayName: '管理员', password: 'Password123!' }),
      });
      const adminToken = (
        (await setupRes.json()) as { session: { token: string } }
      ).session.token;

      await invokeAs(running.url, adminToken, 'official.auth-org', 'create_user', {
        username: 'alice',
        displayName: '林晓月',
        password: 'Password123!',
        roles: ['member'],
      });
      const loginAlice = await fetch(`${running.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: 'alice', password: 'Password123!' }),
      });
      const aliceToken = (
        (await loginAlice.json()) as { session: { token: string } }
      ).session.token;

      // 2. Admin creates an OpenClaw bot shared workspace-wide with open DM for this E2E flow
      const created = await invokeAs(running.url, adminToken, 'official.openclaw', 'create_bot', {
        name: 'OpenClaw 研发助手',
        handle: 'openclaw-dev',
        description: '接入本机 OpenClaw Agent 的协同机器人',
        groupTriggerMode: 'mention',
        visibility: 'workspace',
        dmPolicy: 'all',
      });
      expect(created.status).toBe(200);
      const { bot, botToken } = created.json.result as {
        bot: { id: string; handle: string; name: string };
        botToken: string;
      };
      expect(bot.id).toMatch(/^bot_ocl_/);
      expect(botToken).toMatch(/^ocl_/);

      // 3. Verify Bot Token authentication on /api/openclaw/v1/bot/me
      const badMe = await fetch(`${running.url}/api/openclaw/v1/bot/me`, {
        headers: { authorization: 'Bearer invalid_token' },
      });
      expect(badMe.status).toBe(401);

      const goodMe = await fetch(`${running.url}/api/openclaw/v1/bot/me`, {
        headers: { authorization: `Bearer ${botToken}` },
      });
      expect(goodMe.status).toBe(200);
      const meJson = (await goodMe.json()) as { ok: boolean; bot: { id: string; handle: string } };
      expect(meJson.ok).toBe(true);
      expect(meJson.bot.id).toBe(bot.id);

      // 4. Connect OpenClaw Channel WebSocket stream to /ws/openclaw
      const receivedFrames: Array<Record<string, unknown>> = [];
      const wsUrl = running.url.replace('http://', 'ws://') + `/ws/openclaw?token=${encodeURIComponent(botToken)}`;
      ws = new WebSocket(wsUrl);
      await new Promise<void>((resolve, reject) => {
        ws!.addEventListener('error', (ev) => reject(new Error(`WS error: ${String(ev)}`)), { once: true });
        ws!.addEventListener('message', (ev) => {
          const frame = JSON.parse(String(ev.data)) as Record<string, unknown>;
          receivedFrames.push(frame);
          if (frame.type === 'hello') resolve();
        });
      });

      // Bot should now report online & channel-stream mode, and appear in IM candidates
      const candidatesRes = await invokeAs(running.url, aliceToken, 'official.im', 'list_candidates');
      const botCandidate = (
        candidatesRes.json.result as {
          users: Array<{ id: string; isBot?: boolean; botProvider?: string; online?: boolean }>;
        }
      ).users.find((u) => u.id === bot.id);
      expect(botCandidate?.isBot).toBe(true);
      expect(botCandidate?.botProvider).toBe('openclaw');
      expect(botCandidate?.online).toBe(true);

      // 5. Alice opens 1-on-1 DM with OpenClaw bot & sends a message
      const dmRes = await invokeAs(running.url, aliceToken, 'official.im', 'create_direct', {
        targetUserId: bot.id,
      });
      const dmChannel = (
        dmRes.json.result as {
          channel: { id: string; name: string; peerUser?: { isBot?: boolean; botProvider?: string } };
        }
      ).channel;
      expect(dmChannel.name).toBe('OpenClaw 研发助手');
      expect(dmChannel.peerUser?.isBot).toBe(true);

      // Subscribe Alice to /ws realtime events to verify live bot thinking -> processing -> done transitions!
      const aliceEvents: Array<{ topic: string; payload: Record<string, unknown> }> = [];
      const aliceWs = new WebSocket(
        running.url.replace('http://', 'ws://') + `/ws?token=${encodeURIComponent(aliceToken)}`
      );
      await new Promise<void>((resolve, reject) => {
        aliceWs.addEventListener('error', (ev) => reject(new Error(`Alice WS error: ${String(ev)}`)), {
          once: true,
        });
        aliceWs.addEventListener('message', (ev) => {
          const msg = JSON.parse(String(ev.data)) as { topic: string; payload: Record<string, unknown> };
          aliceEvents.push(msg);
          if (msg.topic === 'ws.connected') resolve();
        });
      });

      await invokeAs(running.url, aliceToken, 'official.im', 'send_message', {
        channelId: dmChannel.id,
        text: '帮我检查一下今天的构建状态',
      });

      // Wait briefly for WS message push & thinking indicator
      await new Promise((r) => setTimeout(r, 120));
      const dmFrame = receivedFrames.find(
        (f) => f.type === 'message' && f.channelId === dmChannel.id
      );
      expect(dmFrame).toBeTruthy();
      expect(dmFrame?.chatType).toBe('direct');
      expect(dmFrame?.text).toBe('帮我检查一下今天的构建状态');
      expect(dmFrame?.senderUsername).toBe('alice');

      // Bot should have immediately broadcast `thinking` status to Alice
      expect(
        aliceEvents.some(
          (e) =>
            e.topic === 'im.bot.status' &&
            e.payload.channelId === dmChannel.id &&
            e.payload.botId === bot.id &&
            e.payload.status === 'thinking'
        )
      ).toBe(true);

      // Bot can push finer-grained `processing` status over the bidirectional WS
      ws.send(
        JSON.stringify({
          type: 'status',
          channelId: dmChannel.id,
          status: 'processing',
          detail: '正在读取构建流水线...',
        })
      );
      await new Promise((r) => setTimeout(r, 80));
      expect(
        aliceEvents.some(
          (e) =>
            e.topic === 'im.bot.status' &&
            e.payload.status === 'processing' &&
            e.payload.detail === '正在读取构建流水线...'
        )
      ).toBe(true);

      // 6. OpenClaw replies via the real shipped Channel Extension outbound adapter!
      const extMod = (await import(
        '../extensions/openclaw-channel-nebulaloom/src/channel.mjs'
      )) as {
        nebulaloomChannelPlugin: {
          outbound: {
            sendText: (p: {
              to: string;
              text: string;
              cfg: Record<string, unknown>;
            }) => Promise<{ ok: boolean; messageId?: string }>;
          };
        };
      };
      const outRes = await extMod.nebulaloomChannelPlugin.outbound.sendText({
        to: `nebulaloom:${dmChannel.id}`,
        text: '今天的 14 个测试套件全部通过！',
        cfg: { channels: { nebulaloom: { serverUrl: running.url, botToken } } },
      });
      expect(outRes.ok).toBe(true);
      expect(outRes.messageId).toBeTruthy();

      // After bot replies, Alice should receive `im.bot.status` -> `done`
      await new Promise((r) => setTimeout(r, 80));
      expect(
        aliceEvents.some(
          (e) =>
            e.topic === 'im.bot.status' &&
            e.payload.channelId === dmChannel.id &&
            e.payload.botId === bot.id &&
            e.payload.status === 'done'
        )
      ).toBe(true);
      aliceWs.close();

      const dmMsgs = await invokeAs(running.url, aliceToken, 'official.im', 'list_messages', {
        channelId: dmChannel.id,
      });
      const dmMessageList = (
        dmMsgs.json.result as {
          messages: Array<{
            senderId: string;
            senderName: string;
            senderIsBot?: boolean;
            text?: string;
            readReceipt?: { readCount: number; unreadCount: number; totalRecipients: number };
          }>;
        }
      ).messages;
      const aliceDmMsg = dmMessageList.find((m) => m.text === '帮我检查一下今天的构建状态');
      expect(aliceDmMsg?.readReceipt?.readCount).toBe(1);
      expect(aliceDmMsg?.readReceipt?.unreadCount).toBe(0);
      expect(aliceDmMsg?.readReceipt?.totalRecipients).toBe(1);
      const botReply = dmMessageList.find((m) => m.senderId === bot.id);
      expect(botReply?.senderName).toBe('OpenClaw 研发助手');
      expect(botReply?.senderIsBot).toBe(true);
      expect(botReply?.text).toBe('今天的 14 个测试套件全部通过！');

      // 6b. Verify OpenClaw 2026+ plugin register(api.runtime) + startAccount(ctx) end-to-end auto-dispatch
      const pluginEntry = (await import(
        '../extensions/openclaw-channel-nebulaloom/src/index.mjs'
      )) as {
        default: {
          register: (api: {
            runtime: Record<string, unknown>;
            registerChannel: (x: { plugin: unknown }) => void;
          }) => void;
        };
      };
      let registeredPlugin: {
        gateway: { startAccount: (ctx: Record<string, unknown>) => Promise<void> };
      } | null = null;
      const dispatchedContexts: Array<Record<string, unknown>> = [];
      pluginEntry.default.register({
        runtime: {
          channel: {
            routing: {
              resolveAgentRoute: () => ({
                agentId: 'main',
                sessionKey: 'agent:main:main',
              }),
            },
            reply: {
              finalizeInboundContext: (c: Record<string, unknown>) => c,
              dispatchReplyWithBufferedBlockDispatcher: async ({
                ctx: inboundCtx,
                dispatcherOptions,
              }: {
                ctx: Record<string, unknown>;
                dispatcherOptions: { deliver: (p: { text: string }) => Promise<void> };
              }) => {
                dispatchedContexts.push(inboundCtx);
                await dispatcherOptions.deliver({ text: '已通过 register(api.runtime) 自动回复！' });
              },
            },
          },
        },
        registerChannel: ({ plugin }) => {
          registeredPlugin = plugin as typeof registeredPlugin;
        },
      });
      expect(registeredPlugin).toBeTruthy();

      const ac = new AbortController();
      const startPromise = registeredPlugin!.gateway.startAccount({
        cfg: { channels: { nebulaloom: { serverUrl: running.url, botToken: `${botToken}\n` } } },
        accountId: 'default',
        runtime: { log: () => {}, error: () => {} }, // mirrors OpenClaw where ctx.runtime lacks .channel
        abortSignal: ac.signal,
      });
      await new Promise((r) => setTimeout(r, 150));

      await invokeAs(running.url, aliceToken, 'official.im', 'send_message', {
        channelId: dmChannel.id,
        text: '测试插件运行时自动分发',
      });
      await new Promise((r) => setTimeout(r, 200));
      ac.abort();
      await startPromise;

      expect(dispatchedContexts.length).toBeGreaterThanOrEqual(1);
      expect(String(dispatchedContexts[0]?.SessionKey)).toMatch(/^agent:main:nebulaloom:direct:/);

      const dmMsgsAfter = await invokeAs(running.url, aliceToken, 'official.im', 'list_messages', {
        channelId: dmChannel.id,
      });
      expect(
        (dmMsgsAfter.json.result as { messages: Array<{ text?: string }> }).messages.some(
          (m) => m.text === '已通过 register(api.runtime) 自动回复！'
        )
      ).toBe(true);

      // 7. Alice creates a group and adds the OpenClaw bot into the group
      const grpRes = await invokeAs(running.url, aliceToken, 'official.im', 'create_group', {
        name: 'OpenClaw 协作群',
        memberIds: [],
      });
      const grpId = (grpRes.json.result as { channel: { id: string } }).channel.id;

      const addRes = await invokeAs(running.url, aliceToken, 'official.im', 'add_members', {
        channelId: grpId,
        memberIds: [bot.id],
      });
      expect(addRes.status).toBe(200);

      // Verify bot sees the group via /api/openclaw/v1/channels
      const botChs = await fetch(`${running.url}/api/openclaw/v1/channels`, {
        headers: { authorization: `Bearer ${botToken}` },
      });
      const botChsJson = (await botChs.json()) as { channels: Array<{ id: string }> };
      expect(botChsJson.channels.some((c) => c.id === grpId)).toBe(true);

      // Casual message without @mention does NOT trigger the bot in 'mention' mode
      const countBefore = receivedFrames.length;
      await invokeAs(running.url, aliceToken, 'official.im', 'send_message', {
        channelId: grpId,
        text: '大家中午吃什么？',
      });
      await new Promise((r) => setTimeout(r, 100));
      expect(receivedFrames.length).toBe(countBefore);

      // Mentioning @openclaw-dev triggers the bot and strips the mention cleanly
      const mentionSend = await invokeAs(running.url, aliceToken, 'official.im', 'send_message', {
        channelId: grpId,
        text: '@openclaw-dev 总结一下群里的发布清单',
        mentions: ['openclaw-dev'],
      });
      const mentionMsgId = String((mentionSend.json.result as { messageId: string }).messageId);
      await new Promise((r) => setTimeout(r, 120));

      const grpFrame = receivedFrames.find(
        (f) => f.type === 'message' && f.channelId === grpId
      );
      expect(grpFrame).toBeTruthy();
      expect(grpFrame?.chatType).toBe('group');
      expect(grpFrame?.text).toBe('总结一下群里的发布清单');

      // Reply directly over the bidirectional WebSocket stream quoting Alice's message
      ws.send(
        JSON.stringify({
          type: 'send',
          requestId: 'req_1',
          channelId: grpId,
          text: '已收到，发布清单包含桌面端、手机端与 OpenClaw 频道。',
          replyToId: mentionMsgId,
        })
      );
      await new Promise((r) => setTimeout(r, 150));

      const grpMsgs = await invokeAs(running.url, aliceToken, 'official.im', 'list_messages', {
        channelId: grpId,
      });
      const grpBotReply = (
        grpMsgs.json.result as {
          messages: Array<{ senderId: string; text?: string; replyToId?: string }>;
        }
      ).messages.find((m) => m.senderId === bot.id);
      expect(grpBotReply?.text).toContain('发布清单');
      expect(grpBotReply?.replyToId).toBe(mentionMsgId);
    } finally {
      ws?.close();
      await running.close();
    }
  });

  it('supports direct OpenClaw Gateway /v1/chat/completions replies and blocks SSRF cloud metadata URLs', async () => {
    const origFetch = globalThis.fetch;
    const capturedHeaders: Record<string, string>[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === 'https://mock-openclaw.local/v1/chat/completions') {
        const hdrs: Record<string, string> = {};
        new Headers(init?.headers).forEach((v, k) => {
          hdrs[k.toLowerCase()] = v;
        });
        capturedHeaders.push(hdrs);
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '来自 OpenClaw Gateway 的直接回复：一切正常！',
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return origFetch(input, init);
    }) as typeof fetch;

    const bundle = await createNebulaLoomServer({
      autoEnablePlugins: ['official.im', 'official.openclaw'],
    });

    try {
      // 1. SSRF metadata IP must be blocked unconditionally
      const ssrfRes = await bundle.app.request('/api/plugins/official.openclaw/actions/create_bot', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Bad SSRF Bot',
          gatewayUrl: 'http://169.254.169.254/latest/meta-data',
        }),
      });
      expect(ssrfRes.status).toBe(400);

      // 2. Valid Gateway URL bot automatically replies to DM synchronously
      const createRes = await bundle.app.request('/api/plugins/official.openclaw/actions/create_bot', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'OpenClaw 运维助理',
          handle: 'claw-ops',
          gatewayUrl: 'https://mock-openclaw.local',
          gatewayToken: 'gw-secret-token-123',
          gatewayAgentId: 'ops',
        }),
      });
      expect(createRes.status).toBe(200);
      const { bot } = ((await createRes.json()) as { result: { bot: { id: string } } }).result;

      const dmRes = await bundle.app.request('/api/plugins/official.openclaw/actions/open_dm', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ botId: bot.id }),
      });
      const dmId = ((await dmRes.json()) as { result: { channel: { id: string } } }).result.channel.id;

      await bundle.app.request('/api/plugins/official.im/actions/send_message', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channelId: dmId, text: '检查服务器状态' }),
      });

      await new Promise((r) => setTimeout(r, 150));
      expect(capturedHeaders.length).toBe(1);
      expect(capturedHeaders[0]?.authorization).toBe('Bearer gw-secret-token-123');
      expect(capturedHeaders[0]?.['x-openclaw-agent-id']).toBe('ops');

      const msgsRes = await bundle.app.request('/api/plugins/official.im/actions/list_messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channelId: dmId }),
      });
      const msgs = (
        (await msgsRes.json()) as {
          result: { messages: Array<{ senderId: string; text?: string }> };
        }
      ).result.messages;
      expect(msgs.some((m) => m.senderId === bot.id && m.text?.includes('OpenClaw Gateway'))).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
      await bundle.kernel.close();
    }
  });
});
