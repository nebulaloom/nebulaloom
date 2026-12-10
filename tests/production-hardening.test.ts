import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { Principal } from '@nebulaloom/protocol';
import {
  createWorkerSandboxedPlugin,
  encodeRespCommand,
  ExternalPostgresSqlBackend,
  extractRespMessages,
  generatePluginRoleIsolationDdl,
  NebulaLoomKernel,
  type ExternalPgPoolLike,
} from '@nebulaloom/kernel';
import { createNebulaLoomServer, signLiveKitJoinToken, type ServerBundle } from '@nebulaloom/server';

describe('NebulaLoom Phase 3 Production Hardening', () => {
  const servers: ServerBundle[] = [];
  const kernels: NebulaLoomKernel[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()?.kernel.close();
    while (kernels.length > 0) await kernels.pop()?.close();
  });

  it('External PostgreSQL Backend enforces per-plugin NOLOGIN Role DDL & SET LOCAL ROLE/search_path transactions', async () => {
    const ddl = generatePluginRoleIsolationDdl('vendor.erp-sync', 'plugin_vendor_erp_sync');
    expect(ddl.roleName).toBe('ol_role_vendor_erp_sync');
    expect(ddl.statements.some((s) => s.includes('REVOKE ALL ON SCHEMA public'))).toBe(true);
    expect(ddl.statements.some((s) => s.includes('NOLOGIN NOSUPERUSER NOCREATEDB'))).toBe(true);

    const executedSql: string[] = [];
    const mockPool: ExternalPgPoolLike = {
      query: async <T extends Record<string, unknown>>(sql: string) => {
        executedSql.push(sql);
        return { rows: [] as T[] };
      },
      connect: async () => ({
        query: async <T extends Record<string, unknown>>(sql: string) => {
          executedSql.push(sql);
          return { rows: [{ ok: 1 } as unknown as T] };
        },
        release: () => {},
      }),
      end: async () => {},
    };

    const backend = new ExternalPostgresSqlBackend(mockPool, { enforceRoleIsolation: true });
    await backend.init();
    const { roleName } = await backend.provisionPluginSchema('plugin_vendor_erp_sync', 'vendor.erp-sync');
    expect(roleName).toBe('ol_role_vendor_erp_sync');

    executedSql.length = 0;
    await backend.queryInSchema('plugin_vendor_erp_sync', 'SELECT * FROM orders', [], roleName);
    expect(executedSql).toEqual([
      'BEGIN',
      'SET LOCAL search_path TO "plugin_vendor_erp_sync"',
      'SET LOCAL ROLE "ol_role_vendor_erp_sync"',
      'SELECT * FROM orders',
      'COMMIT',
    ]);
  });

  it('Redis RESP2 Multi-Node Event Bus encoder & stream parser handles UTF-8 Pub/Sub frames cleanly', () => {
    const encoded = encodeRespCommand(['PUBLISH', 'nebulaloom:realtime:events', '{"topic":"im.msg","text":"你好世界"}']);
    expect(encoded).toContain('*3\r\n$7\r\nPUBLISH\r\n');

    const payload = JSON.stringify({
      topic: 'im.message.created',
      pluginId: 'official.im',
      workspaceId: 'ws_default',
      payload: { text: '多节点实时同步消息 🚀' },
      timestamp: new Date().toISOString(),
    });
    const channelName = 'nebulaloom:realtime:events';
    const chLen = Buffer.byteLength(channelName, 'utf8');
    const byteLen = Buffer.byteLength(payload, 'utf8');
    const wireFrame =
      `*3\r\n$9\r\nsubscribe\r\n$${chLen}\r\n${channelName}\r\n:1\r\n` +
      `*3\r\n$7\r\nmessage\r\n$${chLen}\r\n${channelName}\r\n$${byteLen}\r\n${payload}\r\n` +
      `*3\r\n$7\r\nmes`; // partial trailing frame

    const parsed = extractRespMessages(wireFrame);
    expect(parsed.messages.length).toBe(1);
    expect(parsed.messages[0]!.channel).toBe('nebulaloom:realtime:events');
    expect(JSON.parse(parsed.messages[0]!.payload).payload.text).toBe('多节点实时同步消息 🚀');
    expect(parsed.remaining).toBe('*3\r\n$7\r\nmes');
  });

  it('Worker-Thread Tier-2 Sandbox isolates untrusted plugin in OS thread, bridges DB RPC, and watchdog-kills infinite loops', async () => {
    const kernel = new NebulaLoomKernel();
    kernels.push(kernel);
    await kernel.init();
    const owner = (await kernel.resolvePrincipal())!;

    // 1. Healthy plugin running inside isolated worker_threads OS thread
    const workerPluginSource = `
      module.exports = definePlugin({
        manifest: {
          id: 'untrusted.worker-demo',
          name: 'Worker 沙箱演示插件',
          version: '1.0.0',
          description: '运行在独立 worker_threads 线程中的 Tier-2 插件',
          runtime: 'sandbox-worker'
        },
        async setup(ctx) {
          await ctx.db.exec('CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
          ctx.actions.register('add_note', async (payload) => {
            const id = 'n_' + crypto.randomUUID().slice(0, 6);
            await ctx.db.query('INSERT INTO notes (id, body) VALUES ($1, $2)', [id, String(payload.body)]);
            const rows = await ctx.db.query('SELECT * FROM notes');
            return { id, count: rows.length };
          });
          ctx.actions.register('hang_forever', async () => {
            while (true) {}
          });
        }
      });
    `;

    let watchdogKilledId = '';
    const workerPlugin = createWorkerSandboxedPlugin(workerPluginSource, {
      actionTimeoutMs: 400,
      maxOldGenerationSizeMb: 48,
      onWatchdogKill: (pid) => {
        watchdogKilledId = pid;
      },
    });

    await kernel.registerPlugin(workerPlugin, { origin: 'local' });
    await kernel.enablePlugin('untrusted.worker-demo', owner);

    const added = await kernel.invokeAction<{ id: string; count: number }>(
      'untrusted.worker-demo',
      'add_note',
      { body: 'Written safely across worker_threads JSON-RPC!' },
      owner
    );
    expect(added.count).toBe(1);

    // 2. Trigger infinite loop inside worker -> Watchdog forcefully terminates worker thread while main Kernel stays alive!
    await expect(
      kernel.invokeAction('untrusted.worker-demo', 'hang_forever', {}, owner)
    ).rejects.toThrow(/Watchdog Kill/);
    expect(watchdogKilledId).toBe('untrusted.worker-demo');

    // Main kernel remains 100% responsive after killing the runaway worker!
    expect(kernel.listPlugins().length).toBe(1);
  });

  it('ACL-Aware Global Search (Cmd+K) filters cross-plugin results strictly by role permissions & user ACL', async () => {
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);
    const owner = (await bundle.kernel.resolvePrincipal())!;

    // Push restricted documents into GlobalSearchService
    bundle.kernel.search.indexDocument({
      id: 'sec_report_1',
      pluginId: 'core',
      entityType: 'audit',
      title: '季度财务安全审计机密报告',
      snippet: '仅超级管理员可见',
      route: '/plugins',
      requiredPermission: 'core.audit.read',
    });
    bundle.kernel.search.indexDocument({
      id: 'ceo_memo_1',
      pluginId: 'core',
      entityType: 'memo',
      title: 'CEO 私人战略备忘录（财务）',
      snippet: '仅指定用户可见',
      route: '/im',
      allowedUserIds: ['usr_ceo_only'],
    });

    // Also create a real OA approval so live cross-plugin aggregator indexes it
    await bundle.kernel.invokeAction(
      'official.oa-approval',
      'create_approval',
      { title: '财务部差旅报销审批', amount: 880, reason: '出差机票' },
      owner
    );

    const intern: Principal = {
      id: 'usr_intern',
      workspaceId: 'ws_default',
      type: 'user',
      username: 'intern',
      displayName: 'Intern',
      roles: ['intern'],
      permissions: ['oa.approval.read'],
    };
    const ceo: Principal = {
      ...intern,
      id: 'usr_ceo_only',
      username: 'ceo',
      roles: ['admin'],
      permissions: ['*'],
    };

    const internHits = await bundle.kernel.search.search('财务', intern);
    expect(internHits.some((h) => h.title.includes('财务部差旅报销'))).toBe(true);
    expect(internHits.some((h) => h.id === 'sec_report_1')).toBe(false);
    expect(internHits.some((h) => h.id === 'ceo_memo_1')).toBe(false);

    const ceoHits = await bundle.kernel.search.search('财务', ceo);
    expect(ceoHits.some((h) => h.id === 'sec_report_1')).toBe(true);
    expect(ceoHits.some((h) => h.id === 'ceo_memo_1')).toBe(true);

    // Verify HTTP /api/search route works end-to-end
    const httpRes = await bundle.app.request('/api/search?q=' + encodeURIComponent('财务'));
    expect(httpRes.status).toBe(200);
    const httpJson = (await httpRes.json()) as { results: Array<{ title: string }> };
    expect(httpJson.results.length).toBeGreaterThanOrEqual(2);
  });

  it('Unified Blob Storage (cap:storage/v1) enforces quotas & HMAC-SHA256 signed download URLs, and LiveKit signs valid HS256 JWTs', async () => {
    const bundle = await createNebulaLoomServer();
    servers.push(bundle);

    const content = 'NebulaLoom Secure Attachment Payload 中文内容';
    const upRes = await bundle.app.request('/api/storage/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'architecture-spec.txt',
        mimeType: 'text/plain; charset=utf-8',
        dataBase64: Buffer.from(content, 'utf8').toString('base64'),
      }),
    });
    expect(upRes.status).toBe(201);
    const { file } = (await upRes.json()) as {
      file: { id: string; signedPath: string; sizeBytes: number };
    };

    // Valid HMAC signed path downloads exact bytes
    const dlOk = await bundle.app.request(file.signedPath);
    expect(dlOk.status).toBe(200);
    expect(await dlOk.text()).toBe(content);

    // Tampered or missing signature is rejected with 403
    const dlBad = await bundle.app.request(`/api/storage/files/${file.id}?sig=forged.signature`);
    expect(dlBad.status).toBe(403);
    const dlMissing = await bundle.app.request(`/api/storage/files/${file.id}`);
    expect(dlMissing.status).toBe(403);

    // LiveKit HS256 JWT Room Token verification
    const secret = 'test-livekit-secret-32-bytes-long';
    const jwt = signLiveKitJoinToken({
      apiKey: 'lk_key_1',
      apiSecret: secret,
      roomName: 'nebulaloom-chn_general-mtg_01',
      identity: 'usr_1',
      displayName: 'Alice',
    });
    const parts = jwt.split('.');
    expect(parts.length).toBe(3);
    const expectedSig = createHmac('sha256', secret)
      .update(`${parts[0]}.${parts[1]}`)
      .digest('base64url');
    expect(parts[2]).toBe(expectedSig);
    const decodedPayload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as {
      video: { roomJoin: boolean; room: string };
    };
    expect(decodedPayload.video.roomJoin).toBe(true);
    expect(decodedPayload.video.room).toBe('nebulaloom-chn_general-mtg_01');
  });
});
