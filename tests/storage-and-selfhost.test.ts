import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  InMemoryEphemeralStore,
  LocalFsStorageDriver,
  S3CompatibleStorageDriver,
} from '@nebulaloom/kernel';
import { createNebulaLoomServer } from '@nebulaloom/server';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Self-Hosting Infrastructure: Pluggable Storage (local-fs / S3), EphemeralStore & Local Plugin Bundle Import', () => {
  it('stores raw binaries on disk with LocalFsStorageDriver (zero DB Base64 bloat), serves Range 206, and reads legacy DB rows', async () => {
    const blobDir = mkdtempSync(join(tmpdir(), 'nebulaloom-blobs-'));
    tempDirs.push(blobDir);

    const bundle = await createNebulaLoomServer({
      blobDir,
      autoEnablePlugins: ['official.docs'],
    });

    try {
      const healthRes = await bundle.app.request('/api/health');
      const health = (await healthRes.json()) as {
        storageDriver: string;
        ephemeralDriver: string;
      };
      expect(health.storageDriver).toBe('local-fs');
      expect(health.ephemeralDriver).toBe('memory');

      const payloadBytes = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-nebulaloom-stream', 'utf8');
      const upRes = await bundle.app.request('/api/storage/upload', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          filename: 'demo-stream.bin',
          mimeType: 'application/octet-stream',
          dataBase64: payloadBytes.toString('base64'),
        }),
      });
      expect(upRes.status).toBe(201);
      const { file } = (await upRes.json()) as {
        file: { id: string; signedPath: string; storageBackend: string; sizeBytes: number };
      };
      expect(file.storageBackend).toBe('local-fs');
      expect(file.sizeBytes).toBe(payloadBytes.byteLength);

      // Verify PostgreSQL row stores NO Base64 payload, while the raw file exists on disk
      const rows = await bundle.kernel.db.coreQuery<{
        data_base64: string;
        storage_backend: string;
        storage_key: string;
      }>(
        'SELECT data_base64, storage_backend, storage_key FROM core_storage_blobs WHERE id = $1',
        [file.id]
      );
      expect(rows[0]?.data_base64).toBe('');
      expect(rows[0]?.storage_backend).toBe('local-fs');
      expect(rows[0]?.storage_key).toBeTruthy();
      expect(existsSync(join(blobDir, rows[0]!.storage_key))).toBe(true);

      // Full signed download
      const fullRes = await bundle.app.request(file.signedPath);
      expect(fullRes.status).toBe(200);
      expect(Buffer.from(await fullRes.arrayBuffer()).toString('utf8')).toBe(
        payloadBytes.toString('utf8')
      );

      // Partial Range 206 streaming directly from disk file handle
      const rangeRes = await bundle.app.request(file.signedPath, {
        headers: { Range: 'bytes=10-19' },
      });
      expect(rangeRes.status).toBe(206);
      expect(rangeRes.headers.get('content-range')).toBe(
        `bytes 10-19/${payloadBytes.byteLength}`
      );
      expect(Buffer.from(await rangeRes.arrayBuffer()).toString('utf8')).toBe('ABCDEFGHIJ');

      // Legacy DB Base64 row remains 100% readable after upgrading to local-fs
      const legacyText = 'legacy-inline-db-blob-content';
      await bundle.kernel.db.coreQuery(
        `INSERT INTO core_storage_blobs
         (id, workspace_id, filename, mime_type, size_bytes, sha256, data_base64, storage_backend, storage_key, uploaded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'db',NULL,$8)`,
        [
          'blob_legacy_db_1',
          'ws_default',
          'legacy.txt',
          'text/plain',
          Buffer.byteLength(legacyText),
          'deadbeef',
          Buffer.from(legacyText).toString('base64'),
          'local_owner',
        ]
      );
      const legacyObj = await bundle.kernel.storage.getObject('blob_legacy_db_1');
      expect(legacyObj?.data.toString('utf8')).toBe(legacyText);
      expect(legacyObj?.storageBackend).toBe('db');
    } finally {
      await bundle.kernel.close();
    }
  });

  it('signs SigV4 requests and round-trips PUT / GET / Range 206 via S3CompatibleStorageDriver', async () => {
    const mockBucket = new Map<string, { data: Buffer; contentType: string }>();
    const seenAuthHeaders: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      const headers = new Headers(init?.headers);
      const auth = headers.get('authorization') ?? '';
      seenAuthHeaders.push(`${method}:${auth}`);

      expect(auth).toContain('AWS4-HMAC-SHA256 Credential=test-ak/');
      expect(auth).toContain('/ap-guangzhou/s3/aws4_request');
      expect(headers.get('x-amz-date')).toMatch(/^\d{8}T\d{6}Z$/);
      expect(headers.get('x-amz-content-sha256')).toMatch(/^[a-f0-9]{64}$/);

      const key = new URL(url).pathname;
      if (method === 'PUT') {
        const body = init?.body
          ? Buffer.from(init.body as Uint8Array)
          : Buffer.alloc(0);
        mockBucket.set(key, {
          data: body,
          contentType: headers.get('content-type') ?? 'application/octet-stream',
        });
        return new Response(null, { status: 200 });
      }
      if (method === 'GET') {
        const entry = mockBucket.get(key);
        if (!entry) return new Response('NotFound', { status: 404 });
        const range = headers.get('range');
        if (range && range.startsWith('bytes=')) {
          const [s, e] = range.replace(/^bytes=/, '').split('-').map(Number);
          const slice = entry.data.subarray(s, (e ?? entry.data.length - 1) + 1);
          return new Response(new Uint8Array(slice), { status: 206 });
        }
        return new Response(new Uint8Array(entry.data), { status: 200 });
      }
      if (method === 'DELETE') {
        mockBucket.delete(key);
        return new Response(null, { status: 204 });
      }
      return new Response('MethodNotAllowed', { status: 405 });
    };

    const s3Driver = new S3CompatibleStorageDriver({
      endpoint: 'https://s3.example.test',
      bucket: 'nebulaloom-prod',
      region: 'ap-guangzhou',
      accessKeyId: 'test-ak',
      secretAccessKey: 'test-sk-super-secret',
      keyPrefix: 'tenant1',
      fetchFn: mockFetch,
    });

    const bundle = await createNebulaLoomServer({
      storageDriver: s3Driver,
      autoEnablePlugins: ['official.docs'],
    });

    try {
      const health = (await (await bundle.app.request('/api/health')).json()) as {
        storageDriver: string;
      };
      expect(health.storageDriver).toBe('s3');

      const raw = Buffer.from('Hello-S3-Compatible-Object-Storage-NebulaLoom!', 'utf8');
      const upRes = await bundle.app.request('/api/storage/upload', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          filename: 'report.txt',
          mimeType: 'text/plain',
          dataBase64: raw.toString('base64'),
        }),
      });
      expect(upRes.status).toBe(201);
      const { file } = (await upRes.json()) as {
        file: { id: string; signedPath: string; storageBackend: string };
      };
      expect(file.storageBackend).toBe('s3');
      expect(mockBucket.size).toBe(1);

      const rangeRes = await bundle.app.request(file.signedPath, {
        headers: { Range: 'bytes=6-17' },
      });
      expect(rangeRes.status).toBe(206);
      expect(Buffer.from(await rangeRes.arrayBuffer()).toString('utf8')).toBe('S3-Compatibl');
      expect(seenAuthHeaders.some((h) => h.startsWith('PUT:'))).toBe(true);
      expect(seenAuthHeaders.some((h) => h.startsWith('GET:'))).toBe(true);
    } finally {
      await bundle.kernel.close();
    }
  });

  it('expires EphemeralStore entries by TTL and backs official.docs presence via ctx.ephemeral', async () => {
    const store = new InMemoryEphemeralStore();
    await store.init();
    await store.hset('bucket1', 'u1', { role: 'editor' }, 40);
    await store.hset('bucket1', 'u2', { role: 'viewer' }, 5000);
    expect(Object.keys(await store.hgetall('bucket1'))).toEqual(['u1', 'u2']);

    await new Promise((r) => setTimeout(r, 60));
    const after = await store.hgetall<{ role: string }>('bucket1');
    expect(Object.keys(after)).toEqual(['u2']);
    expect(after.u2?.role).toBe('viewer');
    await store.hdel('bucket1', 'u2');
    expect(await store.hgetall('bucket1')).toEqual({});
    await store.close();

    // Verify official.docs writes live collaborator presence into kernel.ephemeral
    const bundle = await createNebulaLoomServer({ autoEnablePlugins: ['official.docs'] });
    try {
      const hbRes = await bundle.app.request('/api/plugins/official.docs/actions/presence_heartbeat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ docId: 'doc_guide', mode: 'editing' }),
      });
      expect(hbRes.status).toBe(200);
      const hbJson = (await hbRes.json()) as {
        result: { collaborators: Array<{ userId: string; mode: string }> };
      };
      expect(hbJson.result.collaborators.length).toBe(1);
      expect(hbJson.result.collaborators[0]?.mode).toBe('editing');

      const rawEph = await bundle.kernel.ephemeral.hgetall('official.docs:presence:doc_guide');
      expect(Object.keys(rawEph).length).toBe(1);
    } finally {
      await bundle.kernel.close();
    }
  });

  it('imports a valid single-file local plugin via /api/plugins/import-bundle and blocks malicious code', async () => {
    const bundle = await createNebulaLoomServer({ autoEnablePlugins: [] });

    try {
      // 1. Malicious code using child_process must be rejected by static scanner
      const badSource = `
        const cp = require('child_process');
        module.exports = definePlugin({ manifest: { id: 'evil.shell', name: 'Evil', version: '1.0.0', description: 'bad', author: 'x', category: 'custom', runtime: 'sandbox-worker', pricing: { model: 'free', licenseCheck: 'none' }, permissions: { declare: [], request: [] }, network: { allowedHosts: [], allowPrivateNetwork: false }, database: { isolatedSchema: true }, ui: { navItems: [], exposeSlots: [], injectSlots: [] }, hooks: { expose: [], subscribe: [] }, ai: { tools: [] } }, setup() { cp.execSync('id'); } });
      `;
      const badRes = await bundle.app.request('/api/plugins/import-bundle', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ filename: 'evil.js', sourceCode: badSource }),
      });
      expect(badRes.status).toBe(400);
      const badJson = (await badRes.json()) as {
        scanReport?: { passed: boolean; findings: unknown[] };
      };
      expect(badJson.scanReport?.passed).toBe(false);
      expect((badJson.scanReport?.findings ?? []).length).toBeGreaterThan(0);

      // 2. Clean single-file plugin bundle passes scan, installs in isolated schema, and responds to A2UI page action
      const goodSource = `
        module.exports = definePlugin({
          manifest: {
            id: 'acme.local-import-demo',
            name: '本地导入演示插件',
            version: '1.0.0',
            description: '验证 WebUI 一键导入本地插件文件能力',
            author: 'Self-Hoster',
            category: 'custom',
            runtime: 'sandbox-worker',
            pricing: { model: 'free', licenseCheck: 'none' },
            permissions: {
              declare: [
                { key: 'acme_demo.read', name: '读取演示', defaultRoles: ['owner', 'admin', 'member'], riskLevel: 'read' }
              ],
              request: []
            },
            network: { allowedHosts: [], allowPrivateNetwork: false },
            database: { isolatedSchema: true },
            ui: {
              navItems: [{ id: 'acme_demo_nav', label: '本地演示', icon: 'sparkles', route: '/custom/acme.local-import-demo', order: 70 }],
              exposeSlots: [],
              injectSlots: []
            },
            hooks: { expose: [], subscribe: [] },
            ai: { tools: [] }
          },
          async setup(ctx) {
            await ctx.db.exec('CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
            await ctx.db.query("INSERT INTO notes (id, body) VALUES ('n1', 'imported-ok') ON CONFLICT DO NOTHING");
            ctx.actions.register('get_page_schema', async (_p, { principal }) => {
              ctx.security.assertPermission(principal, 'acme_demo.read');
              const rows = await ctx.db.query('SELECT * FROM notes');
              return { page: { version: 'a2ui/page-v1', title: '本地演示', blocks: [{ type: 'table', id: 't1', title: 'Notes', columns: [{ key: 'body', label: 'Body' }], rows }] } };
            });
          }
        });
      `;
      const okRes = await bundle.app.request('/api/plugins/import-bundle', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ filename: 'acme-demo.js', sourceCode: goodSource, autoEnable: true }),
      });
      expect(okRes.status).toBe(201);
      const okJson = (await okRes.json()) as {
        plugin: { manifest: { id: string }; status: string; origin: string };
        scanReport: { passed: boolean; score: number };
      };
      expect(okJson.plugin.manifest.id).toBe('acme.local-import-demo');
      expect(okJson.plugin.status).toBe('enabled');
      expect(okJson.plugin.origin).toBe('local');
      expect(okJson.scanReport.passed).toBe(true);

      // Verify action runs inside isolated schema
      const pageRes = await bundle.app.request(
        '/api/plugins/acme.local-import-demo/actions/get_page_schema',
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }
      );
      expect(pageRes.status).toBe(200);
      const pageJson = (await pageRes.json()) as {
        result: { page: { blocks: Array<{ rows: Array<{ body: string }> }> } };
      };
      expect(pageJson.result.page.blocks[0]?.rows[0]?.body).toBe('imported-ok');

      // Verify bundle was persisted in core_plugin_bundles for restart durability
      const persisted = await bundle.kernel.db.loadPluginBundles();
      expect(persisted.some((b) => b.pluginId === 'acme.local-import-demo')).toBe(true);
    } finally {
      await bundle.kernel.close();
    }
  });
});
