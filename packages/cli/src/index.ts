import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { PluginLockfile, PluginManifest, SecurityScanReport } from '@nebulaloom/protocol';
import { loadSandboxedPluginModule } from '@nebulaloom/kernel';
import {
  scanPluginSource,
  sha256Hex,
  verifyPluginBundle,
  type SignedPluginEnvelope,
} from '@nebulaloom/security';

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
    minCoreVersion: '>=0.1.0',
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
    migrations: [
      {
        version: 1,
        name: 'init_records',
        upSql: \`CREATE TABLE IF NOT EXISTS records (
          id TEXT PRIMARY KEY,
          workspace_id TEXT NOT NULL,
          title TEXT NOT NULL,
          details TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'open',
          created_by TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );\`
      }
    ],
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
    `# ${options.name} (\`${options.pluginId}\`)\n\n## 本地安全校验\n\n\`\`\`bash\nnebulaloom-cli plugin validate ./plugin.js\n\`\`\`\n\n## 发布到中心平台 Hub\n\n\`\`\`bash\nnebulaloom-cli plugin publish ./plugin.js --hub https://hub.nebulaloom.com --token <YOUR_DEV_TOKEN> --visibility ${options.commercial ? 'commercial --price 19900' : 'public-free'}\n\`\`\`\n`,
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

export function parsePluginSpec(spec: string): { pluginId: string; version?: string } {
  const trimmed = spec.trim();
  const atIdx = trimmed.lastIndexOf('@');
  if (atIdx > 0) {
    return {
      pluginId: trimmed.slice(0, atIdx),
      version: trimmed.slice(atIdx + 1).replace(/^v/i, '') || undefined,
    };
  }
  return { pluginId: trimmed };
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

/** RFC-005: Search plugins on a NebulaLoom Hub registry */
export async function searchHubPlugins(options: {
  query?: string;
  hubUrl: string;
  token?: string;
  orgToken?: string;
  fetchFn?: typeof fetch;
}): Promise<{
  hubId: string;
  plugins: Array<{
    id: string;
    name: string;
    description: string;
    latestVersion: string;
    visibility: string;
    minCoreVersion?: string;
    securityScore: number;
  }>;
}> {
  const fetchFn = options.fetchFn ?? fetch;
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.orgToken) headers['X-NebulaLoom-Org-Token'] = options.orgToken;
  const qs = options.query ? `?q=${encodeURIComponent(options.query)}` : '';
  const res = await fetchFn(`${options.hubUrl.replace(/\/+$/, '')}/hub/api/catalog${qs}`, { headers });
  const data = (await res.json().catch(() => ({}))) as { error?: string; hubId?: string; plugins?: unknown[] };
  if (!res.ok) {
    throw new Error(data.error || `Hub search failed (${res.status})`);
  }
  return {
    hubId: data.hubId ?? 'nebulaloom-hub',
    plugins: (data.plugins ?? []) as Array<{
      id: string;
      name: string;
      description: string;
      latestVersion: string;
      visibility: string;
      minCoreVersion?: string;
      securityScore: number;
    }>,
  };
}

/** RFC-005: Pulls a signed plugin bundle from Hub, verifies Ed25519 signature & SHA-256, and writes locally */
export async function pullPluginFromHub(options: {
  spec: string;
  hubUrl: string;
  outDir: string;
  token?: string;
  orgToken?: string;
  fetchFn?: typeof fetch;
}): Promise<{
  pluginId: string;
  version: string;
  filePath: string;
  envelopePath: string;
  sha256: string;
  verified: boolean;
}> {
  const fetchFn = options.fetchFn ?? fetch;
  const baseUrl = options.hubUrl.replace(/\/+$/, '');
  const { pluginId, version } = parsePluginSpec(options.spec);

  const keyRes = await fetchFn(`${baseUrl}/hub/api/public-key`);
  if (!keyRes.ok) {
    throw new Error(`Failed to fetch Hub public key (${keyRes.status})`);
  }
  const { publicKeyPem } = (await keyRes.json()) as { publicKeyPem: string };

  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.orgToken) headers['X-NebulaLoom-Org-Token'] = options.orgToken;
  const qs = version ? `?version=${encodeURIComponent(version)}` : '';
  const dlRes = await fetchFn(
    `${baseUrl}/hub/api/plugins/${encodeURIComponent(pluginId)}/download${qs}`,
    { headers }
  );
  const dlData = (await dlRes.json().catch(() => ({}))) as {
    error?: string;
    release?: {
      version: string;
      sourceCode: string;
      bundleSha256: string;
      signedEnvelope: SignedPluginEnvelope;
    };
  };
  if (!dlRes.ok || !dlData.release) {
    throw new Error(dlData.error || `Failed to pull "${options.spec}" from Hub (${dlRes.status})`);
  }

  const actualSha = sha256Hex(dlData.release.sourceCode);
  if (actualSha !== dlData.release.bundleSha256) {
    throw new Error(`SHA-256 digest mismatch for ${pluginId}@${dlData.release.version}`);
  }
  const verify = verifyPluginBundle(dlData.release.signedEnvelope, publicKeyPem, actualSha);
  if (!verify.valid) {
    throw new Error(`Ed25519 signature verification failed: ${verify.reason ?? 'invalid signature'}`);
  }

  const outDir = resolve(options.outDir);
  mkdirSync(outDir, { recursive: true });
  const safeFileBase = `${pluginId}-${dlData.release.version}`.replace(/[^a-z0-9._-]/gi, '_');
  const filePath = join(outDir, `${safeFileBase}.mjs`);
  const envelopePath = join(outDir, `${safeFileBase}.envelope.json`);
  writeFileSync(filePath, dlData.release.sourceCode, 'utf8');
  writeFileSync(envelopePath, JSON.stringify(dlData.release.signedEnvelope, null, 2), 'utf8');

  return {
    pluginId,
    version: dlData.release.version,
    filePath,
    envelopePath,
    sha256: actualSha,
    verified: true,
  };
}

/** RFC-005: Installs or atomically upgrades a Hub plugin on a remote NebulaLoom Server */
export async function installPluginOnServer(options: {
  spec: string;
  serverUrl: string;
  token: string;
  registryId?: string;
  approvePermissionDiff?: boolean;
  autoEnable?: boolean;
  fetchFn?: typeof fetch;
}): Promise<unknown> {
  const fetchFn = options.fetchFn ?? fetch;
  const { pluginId, version } = parsePluginSpec(options.spec);
  const res = await fetchFn(`${options.serverUrl.replace(/\/+$/, '')}/api/hub/install`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${options.token}`,
    },
    body: JSON.stringify({
      pluginId,
      version,
      registryId: options.registryId,
      autoEnable: options.autoEnable ?? true,
      approvePermissionDiff: Boolean(options.approvePermissionDiff),
    }),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Server plugin install failed (${res.status})`);
  }
  return data;
}

/** RFC-005: Exports a server's exact plugin lockfile (`nebulaloom-plugins.lock.json`) */
export async function exportServerLockfile(options: {
  serverUrl: string;
  token: string;
  outFile?: string;
  fetchFn?: typeof fetch;
}): Promise<{ lockfile: PluginLockfile; outFile?: string }> {
  const fetchFn = options.fetchFn ?? fetch;
  const res = await fetchFn(`${options.serverUrl.replace(/\/+$/, '')}/api/plugins/lockfile`, {
    headers: { Authorization: `Bearer ${options.token}` },
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; lockfile?: PluginLockfile };
  if (!res.ok || !data.lockfile) {
    throw new Error(data.error || `Failed to export lockfile (${res.status})`);
  }
  let writtenPath: string | undefined;
  if (options.outFile) {
    writtenPath = resolve(options.outFile);
    writeFileSync(writtenPath, `${JSON.stringify(data.lockfile, null, 2)}\n`, 'utf8');
  }
  return { lockfile: data.lockfile, outFile: writtenPath };
}

/** RFC-005: Syncs a target server's installed plugins to match a local lockfile JSON */
export async function syncServerLockfile(options: {
  lockFilePath: string;
  serverUrl: string;
  token: string;
  approvePermissionDiff?: boolean;
  fetchFn?: typeof fetch;
}): Promise<{
  applied: Array<{ id: string; version: string; action: string }>;
  skipped: Array<{ id: string; version: string; reason: string }>;
  pendingApproval: Array<{ id: string; fromVersion: string | null; toVersion: string }>;
  errors: Array<{ id: string; error: string }>;
}> {
  const fetchFn = options.fetchFn ?? fetch;
  const lockfile = JSON.parse(readFileSync(resolve(options.lockFilePath), 'utf8')) as PluginLockfile;
  const res = await fetchFn(`${options.serverUrl.replace(/\/+$/, '')}/api/plugins/sync-lockfile`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${options.token}`,
    },
    body: JSON.stringify({
      lockfile,
      approvePermissionDiff: Boolean(options.approvePermissionDiff),
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    applied?: Array<{ id: string; version: string; action: string }>;
    skipped?: Array<{ id: string; version: string; reason: string }>;
    pendingApproval?: Array<{ id: string; fromVersion: string | null; toVersion: string }>;
    errors?: Array<{ id: string; error: string }>;
  };
  if (!res.ok) {
    throw new Error(data.error || `Failed to sync lockfile (${res.status})`);
  }
  return {
    applied: data.applied ?? [],
    skipped: data.skipped ?? [],
    pendingApproval: data.pendingApproval ?? [],
    errors: data.errors ?? [],
  };
}
