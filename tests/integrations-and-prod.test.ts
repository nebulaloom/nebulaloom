import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';

describe('NebulaLoom Phase 5: Open Webhooks, Custom Group Bots & Production Readiness', () => {
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    vi.unstubAllGlobals();
    while (servers.length > 0) await servers.pop()?.kernel.close();
  });

  it('Inbound Group Bot delivers A2UI cards via /api/webhooks/in/:token and strictly enforces HMAC-SHA256 when enabled', async () => {
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;

    // 1. Create plain inbound bot bound to chn_general
    const plainBot = await bundle.kernel.invokeAction<{
      bot: { id: string };
      webhookToken: string;
      webhookPath: string;
    }>(
      'official.integrations',
      'create_inbound_bot',
      { name: 'GitHub CI 机器人', channelId: 'chn_general', requireHmac: false },
      owner
    );
    expect(plainBot.webhookPath).toBe(`/api/webhooks/in/${plainBot.webhookToken}`);

    // POST rich payload -> delivers interactive A2UI card to IM channel!
    const resPlain = await bundle.app.request(plainBot.webhookPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Release v1.0 构建成功',
        badge: 'GitHub Actions',
        tone: 'success',
        text: '所有 28 项集成测试通过',
        fields: [{ label: 'Branch', value: 'main' }],
      }),
    });
    expect(resPlain.status).toBe(200);
    const plainBody = (await resPlain.json()) as { ok: boolean; messageId: string };
    expect(plainBody.ok).toBe(true);

    const msgs = await bundle.kernel.invokeAction<{
      messages: Array<{ id: string; card?: { header: { title: string; badge?: string } } }>;
    }>('official.im', 'list_messages', { channelId: 'chn_general' }, owner);
    const delivered = msgs.messages.find((m) => m.id === plainBody.messageId);
    expect(delivered?.card?.header.title).toContain('Release v1.0 构建成功');
    expect(delivered?.card?.header.badge).toBe('GitHub Actions');

    // 2. Create HMAC-SHA256 protected bot
    const hmacBot = await bundle.kernel.invokeAction<{
      bot: { id: string };
      webhookPath: string;
      hmacSecret: string;
    }>(
      'official.integrations',
      'create_inbound_bot',
      { name: '核心告警机器人', channelId: 'chn_general', requireHmac: true },
      owner
    );
    expect(hmacBot.hmacSecret).toMatch(/^olsec_/);

    const rawPayload = JSON.stringify({ text: 'PostgreSQL 慢查询告警' });
    // Missing signature -> 401
    const resNoSig = await bundle.app.request(hmacBot.webhookPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawPayload,
    });
    expect(resNoSig.status).toBe(401);

    // Invalid signature -> 401
    const resBadSig = await bundle.app.request(hmacBot.webhookPath, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-NebulaLoom-Timestamp': '1700000000',
        'X-NebulaLoom-Signature-256': 'sha256=deadbeef',
      },
      body: rawPayload,
    });
    expect(resBadSig.status).toBe(401);

    // Valid HMAC-SHA256 signature -> 200!
    const ts = '1700000123';
    const validSig = `sha256=${createHmac('sha256', hmacBot.hmacSecret)
      .update(`${ts}.${rawPayload}`, 'utf8')
      .digest('hex')}`;
    const resGoodSig = await bundle.app.request(hmacBot.webhookPath, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-NebulaLoom-Timestamp': ts,
        'X-NebulaLoom-Signature-256': validSig,
      },
      body: rawPayload,
    });
    expect(resGoodSig.status).toBe(200);

    // Disable bot -> subsequent webhook calls rejected with 404
    await bundle.kernel.invokeAction(
      'official.integrations',
      'toggle_inbound_bot',
      { botId: hmacBot.bot.id, enabled: false },
      owner
    );
    const resDisabled = await bundle.app.request(hmacBot.webhookPath, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-NebulaLoom-Timestamp': ts,
        'X-NebulaLoom-Signature-256': validSig,
      },
      body: rawPayload,
    });
    expect(resDisabled.status).toBe(404);
  });

  it('Outbound Event Webhook enforces SSRF Guard, signs deliveries with HMAC-SHA256, and logs audit history', async () => {
    const captured: Array<{ url: string; headers: Record<string, string>; rawBody: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        captured.push({
          url: typeof input === 'string' ? input : input.toString(),
          headers: (init?.headers ?? {}) as Record<string, string>,
          rawBody: String(init?.body ?? ''),
        });
        return new Response(JSON.stringify({ received: true }), { status: 200 });
      })
    );

    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;

    // SSRF Guard unconditionally blocks cloud metadata even if allowPrivate=true
    await expect(
      bundle.kernel.invokeAction(
        'official.integrations',
        'create_outbound_webhook',
        {
          name: 'Metadata Attack',
          targetUrl: 'http://169.254.169.254/latest/meta-data',
          allowPrivate: true,
        },
        owner
      )
    ).rejects.toThrow(/SSRF Guard|metadata/i);

    // SSRF Guard blocks loopback when allowPrivate=false
    await expect(
      bundle.kernel.invokeAction(
        'official.integrations',
        'create_outbound_webhook',
        {
          name: 'Private Attack',
          targetUrl: 'http://127.0.0.1:9999/hook',
          allowPrivate: false,
        },
        owner
      )
    ).rejects.toThrow(/private|blocked|loopback/i);

    // Valid external HTTPS endpoint succeeds & signs payload with HMAC-SHA256
    const created = await bundle.kernel.invokeAction<{
      webhook: { id: string };
      signingSecret: string;
    }>(
      'official.integrations',
      'create_outbound_webhook',
      {
        name: 'ERP 审批同步',
        targetUrl: 'https://hooks.example.org/nebulaloom',
        topics: ['oa.approval', 'tasks.updated'],
      },
      owner
    );

    const pingRes = await bundle.kernel.invokeAction<{ ok: boolean; statusCode: number }>(
      'official.integrations',
      'test_outbound_webhook',
      { webhookId: created.webhook.id },
      owner
    );
    expect(pingRes.ok).toBe(true);
    expect(pingRes.statusCode).toBe(200);
    expect(captured.length).toBe(1);

    const req = captured[0]!;
    expect(req.headers['X-NebulaLoom-Event']).toBe('webhook.ping');
    const ts = req.headers['X-NebulaLoom-Timestamp']!;
    const expectedSig = `sha256=${createHmac('sha256', created.signingSecret)
      .update(`${ts}.${req.rawBody}`, 'utf8')
      .digest('hex')}`;
    expect(req.headers['X-NebulaLoom-Signature-256']).toBe(expectedSig);

    // Delivery log recorded
    const overview = await bundle.kernel.invokeAction<{
      logs: Array<{ direction: string; eventTopic: string; ok: boolean }>;
    }>('official.integrations', 'list_overview', {}, owner);
    expect(overview.logs.some((l) => l.direction === 'outbound' && l.eventTopic === 'webhook.ping' && l.ok)).toBe(
      true
    );
  });

  it('/api/health exposes full production readiness telemetry including all official capabilities', async () => {
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);

    const res = await bundle.app.request('/api/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      version: string;
      uptimeSec: number;
      dbDriver: string;
      eventBusDriver: string;
      enabledPlugins: string[];
      capabilities: string[];
    };
    expect(body.ok).toBe(true);
    expect(body.version).toBeTruthy();
    expect(typeof body.uptimeSec).toBe('number');
    expect(body.enabledPlugins).toEqual(
      expect.arrayContaining([
        'official.im',
        'official.oa-approval',
        'official.tasks',
        'official.docs',
        'official.rtc-tytalk',
        'official.integrations',
      ])
    );
    expect(body.capabilities).toEqual(
      expect.arrayContaining([
        'cap:messaging/v1',
        'cap:tasks/v1',
        'cap:docs/v1',
        'cap:rtc/v1',
        'cap:integrations/v1',
        'cap:storage/v1',
      ])
    );
  });
});
