import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { PluginManifest, SecurityScanReport } from '@nebulaloom/protocol';
import { loadSandboxedPluginModule } from '@nebulaloom/kernel';
import { scanPluginSource, sha256Hex } from '@nebulaloom/security';

export interface InitPluginOptions {
  dir: string;
  pluginId: string;
  name: string;
  commercial?: boolean;
}

export function initPluginProject(options: InitPluginOptions): {
  dir: string;
  entryFile: string;
} {
  const targetDir = resolve(options.dir);
  mkdirSync(targetDir, { recursive: true });

  const safePerm = options.pluginId.replace(/[^a-z0-9]/gi, '_');
  const pricing = options.commercial
    ? `{ model: 'commercial', licenseCheck: 'ed25519-offline', priceLabel: '商业离线授权' }`
    : `{ model: 'free', licenseCheck: 'none', priceLabel: '免费开源' }`;

  const entrySource = `// NebulaLoom Plugin Entry — created with @nebulaloom/cli
module.exports = definePlugin({
  manifest: {
    id: ${JSON.stringify(options.pluginId)},
    name: ${JSON.stringify(options.name)},
    version: '1.0.0',
    description: ${JSON.stringify(`${options.name} — NebulaLoom 扩展业务插件`)},
    author: 'Community Developer',
    category: 'business',
    runtime: 'sandbox-worker',
    pricing: ${pricing},
    consumes: [{ capability: 'cap:messaging/v1', required: false }],
    permissions: {
      declare: [
        { key: '${safePerm}.read', name: '查看${options.name}', defaultRoles: ['owner', 'admin', 'member'], riskLevel: 'read' },
        { key: '${safePerm}.write', name: '编辑${options.name}', defaultRoles: ['owner', 'admin', 'member'], riskLevel: 'write' }
      ],
      request: []
    },
    network: { allowedHosts: [], allowPrivateNetwork: false },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        { id: '${safePerm}_nav', label: ${JSON.stringify(options.name)}, icon: 'sparkles', route: '/custom/${options.pluginId}', order: 65 }
      ],
      exposeSlots: [],
      injectSlots: []
    },
    ai: {
      tools: [
        {
          name: 'list_records',
          description: '列出${options.name}中的数据记录',
          riskLevel: 'read',
          requiredPermission: '${safePerm}.read',
          inputSchema: { type: 'object', properties: {} }
        }
      ]
    }
  },

  async setup(ctx) {
    await ctx.db.exec(\`
      CREATE TABLE IF NOT EXISTS records (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        details TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open',
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    \`);

    ctx.actions.register('get_schema', async () => ({
      pluginId: ctx.pluginId,
      name: ctx.manifest.name,
      description: ctx.manifest.description,
    }));

    ctx.actions.register('list_records', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, '${safePerm}.read');
      const records = await ctx.db.query(
        'SELECT * FROM records WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 100',
        [principal.workspaceId]
      );
      return { records };
    });

    ctx.actions.register('create_record', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${safePerm}.write');
      const id = 'rec_' + crypto.randomUUID().slice(0, 8);
      const title = String(payload.title || '新建记录').trim();
      const details = String(payload.details || '');
      await ctx.db.query(
        'INSERT INTO records (id, workspace_id, title, details, created_by) VALUES ($1,$2,$3,$4,$5)',
        [id, principal.workspaceId, title, details, principal.id]
      );
      return { id, title, details };
    });

    ctx.tools.register('list_records', async (_args, { principal }) =>
      ctx.actions.invoke(ctx.pluginId, 'list_records', {}, principal)
    );
  },

  async exportData(ctx) {
    return { records: await ctx.db.query('SELECT * FROM records ORDER BY created_at ASC') };
  }
});
`;

  const entryFile = join(targetDir, 'plugin.js');
  writeFileSync(entryFile, entrySource, 'utf8');
  writeFileSync(
    join(targetDir, 'README.md'),
    `# ${options.name} (\`${options.pluginId}\`)\n\n## 本地安全校验\n\n\`\`\`bash\nnebulaloom-cli plugin validate ./plugin.js\n\`\`\`\n\n## 发布到中心平台 Hub\n\n\`\`\`bash\nnebulaloom-cli plugin publish ./plugin.js --hub http://127.0.0.1:3200 --token <YOUR_DEV_TOKEN> --visibility ${options.commercial ? 'commercial --price 19900' : 'public-free'}\n\`\`\`\n`,
    'utf8'
  );
  return { dir: targetDir, entryFile };
}

export interface ValidatePluginResult {
  ok: boolean;
  manifest?: PluginManifest;
  scanReport?: SecurityScanReport;
  bundleSha256: string;
  error?: string;
}

export function validatePluginFile(filePath: string): ValidatePluginResult {
  const sourceCode = readFileSync(resolve(filePath), 'utf8');
  const bundleSha256 = sha256Hex(sourceCode);
  try {
    const plugin = loadSandboxedPluginModule(sourceCode, filePath);
    const scanReport = scanPluginSource(plugin.manifest, sourceCode);
    return {
      ok: scanReport.passed,
      manifest: plugin.manifest,
      scanReport,
      bundleSha256,
    };
  } catch (err) {
    return {
      ok: false,
      bundleSha256,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function publishPluginFile(options: {
  filePath: string;
  hubUrl: string;
  token: string;
  visibility: 'public-free' | 'commercial' | 'private';
  priceCents?: number;
  orgId?: string;
  releaseNotes?: string;
  fetchFn?: typeof fetch;
}): Promise<unknown> {
  const check = validatePluginFile(options.filePath);
  if (!check.ok || !check.manifest) {
    throw new Error(`Local validation failed before publish: ${check.error ?? 'security scan failed'}`);
  }
  const sourceCode = readFileSync(resolve(options.filePath), 'utf8');
  const fetchFn = options.fetchFn ?? fetch;
  const endpoint = `${options.hubUrl.replace(/\/+$/, '')}/hub/api/plugins/publish`;

  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${options.token}`,
    },
    body: JSON.stringify({
      sourceCode,
      visibility: options.visibility,
      priceCents: options.priceCents,
      orgId: options.orgId,
      releaseNotes: options.releaseNotes ?? '',
    }),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Hub publish failed (${res.status})`);
  }
  return data;
}
