import type { Context, Hono } from 'hono';
import { satisfiesSemverRange, type Principal } from '@nebulaloom/protocol';
import type { NebulaLoomKernel } from '@nebulaloom/kernel';
import { verifyOfflineLicense } from '@nebulaloom/security';

export interface EnterpriseGovernanceDeps {
  kernel: NebulaLoomKernel;
  serverVersion: string;
  requirePrincipal: (
    c: Context,
    opts?: { allowMustChangePassword?: boolean }
  ) => Promise<Principal>;
  assertServerSuperAdmin: (principal: Principal, actionLabel: string) => void;
  handleError: (c: Context, err: unknown) => Response;
}

interface PolicyRow extends Record<string, unknown> {
  workspace_id: string;
  external_collaboration_mode: string;
  require_hitl_for_ai_actions: boolean;
  dlp_redact_secrets: boolean;
  audit_retention_days: number;
  allow_custom_plugins: boolean;
  updated_by: string;
  updated_at: string | Date;
}

interface LicenseRow extends Record<string, unknown> {
  id: string;
  tier: string;
  licensee: string;
  max_seats: number;
  expires_at: string | Date | null;
  license_token: string;
  verified: boolean;
  activated_by: string;
  activated_at: string | Date | null;
}

const SAFE_PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,62}$/i;

function toIso(val: string | Date | null | undefined): string | null {
  if (!val) return null;
  return typeof val === 'string' ? val : val.toISOString();
}

function isWorkspaceAdmin(principal: Principal): boolean {
  return Boolean(
    principal.isServerAdmin ||
      principal.isLocalSingleUser ||
      principal.roles.includes('owner') ||
      principal.roles.includes('admin') ||
      principal.permissions.includes('*')
  );
}

function csvEscape(v: unknown): string {
  const s = String(v ?? '');
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/**
 * Registers NebulaLoom v2.4.0 Enterprise Governance, Commercial Licensing,
 * Plugin Ecosystem Compatibility Matrix, Privacy-Safe Adoption Telemetry &
 * Developer SDK Package Export routes.
 */
export async function registerEnterpriseGovernanceRoutes(
  app: Hono,
  deps: EnterpriseGovernanceDeps
): Promise<void> {
  const { kernel, serverVersion, requirePrincipal, assertServerSuperAdmin, handleError } = deps;
  const db = kernel.db.backend;

  await db.coreExec(`
    CREATE TABLE IF NOT EXISTS core_enterprise_policies (
      workspace_id TEXT PRIMARY KEY,
      external_collaboration_mode TEXT NOT NULL DEFAULT 'open',
      require_hitl_for_ai_actions BOOLEAN NOT NULL DEFAULT TRUE,
      dlp_redact_secrets BOOLEAN NOT NULL DEFAULT TRUE,
      audit_retention_days INT NOT NULL DEFAULT 180,
      allow_custom_plugins BOOLEAN NOT NULL DEFAULT TRUE,
      updated_by TEXT NOT NULL DEFAULT 'system',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS core_enterprise_licenses (
      id TEXT PRIMARY KEY,
      tier TEXT NOT NULL DEFAULT 'community-noncommercial',
      licensee TEXT NOT NULL DEFAULT '',
      max_seats INT NOT NULL DEFAULT 0,
      expires_at TIMESTAMPTZ,
      license_token TEXT NOT NULL DEFAULT '',
      verified BOOLEAN NOT NULL DEFAULT FALSE,
      activated_by TEXT NOT NULL DEFAULT '',
      activated_at TIMESTAMPTZ
    );
  `);

  const formatPolicy = (workspaceId: string, row?: PolicyRow) => ({
    workspaceId,
    externalCollaborationMode:
      row?.external_collaboration_mode === 'allowlist' || row?.external_collaboration_mode === 'disabled'
        ? row.external_collaboration_mode
        : ('open' as const),
    requireHitlForAiActions: row ? Boolean(row.require_hitl_for_ai_actions) : true,
    dlpRedactSecrets: row ? Boolean(row.dlp_redact_secrets) : true,
    auditRetentionDays: Number(row?.audit_retention_days) || 180,
    allowCustomPlugins: row ? Boolean(row.allow_custom_plugins) : true,
    updatedBy: row?.updated_by || 'default',
    updatedAt: toIso(row?.updated_at),
  });

  const safeCount = async (sql: string, params: unknown[] = []): Promise<number> => {
    try {
      const [row] = await db.coreQuery<{ cnt: string }>(sql, params);
      return Number(row?.cnt) || 0;
    } catch {
      return 0;
    }
  };

  // ==================== 1. Enterprise Governance, License, Adoption & Ecosystem Overview ====================

  app.get('/api/enterprise/governance/overview', async (c) => {
    try {
      c.header('Cache-Control', 'private, no-store');
      const principal = await requirePrincipal(c);
      if (!isWorkspaceAdmin(principal)) {
        const err = new Error('仅组织管理员或站点管理员可查看企业治理与生态面板');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const [policyRow] = await db.coreQuery<PolicyRow>(
        `SELECT * FROM core_enterprise_policies WHERE workspace_id = $1 LIMIT 1`,
        [principal.workspaceId]
      );
      const [licenseRow] = await db.coreQuery<LicenseRow>(
        `SELECT * FROM core_enterprise_licenses WHERE id = 'platform_license' LIMIT 1`
      );

      // Real SHA-256 tamper-evident audit hash chain verification
      const auditEntries = kernel.audit.list(500);
      const chainResult = kernel.audit.verifyChain();

      // Plugin ecosystem compatibility & sandbox governance matrix
      const plugins = kernel.listPlugins();
      const pluginEcosystemMatrix = plugins.map((p) => {
        const minCore = p.manifest.minCoreVersion || '*';
        return {
          id: p.manifest.id,
          name: p.manifest.name,
          version: p.manifest.version,
          status: p.status,
          isOfficial: p.manifest.id.startsWith('official.'),
          runtime: p.manifest.runtime,
          minCoreVersion: minCore,
          compatibleWithCore: satisfiesSemverRange(serverVersion, minCore),
          pricingModel: p.manifest.pricing?.model || 'free',
          licenseCheck: p.manifest.pricing?.licenseCheck || 'none',
          licenseStatus: p.licenseStatus || 'not_required',
          declaredPermissionsCount: p.manifest.permissions?.declare?.length ?? 0,
          capabilitiesProvided: p.manifest.provides?.map((cap) => cap.capability) ?? [],
        };
      });

      // Strictly aggregated, privacy-safe collaboration & adoption metrics (ZERO PII, ZERO message text!)
      const [activeProjects, externalProjectMembers, aiProposalsTotal, verifiedIdentityLinks] = await Promise.all([
        safeCount(`SELECT COUNT(*)::text AS cnt FROM core_projects WHERE workspace_id = $1 AND status = 'active'`, [
          principal.workspaceId,
        ]),
        safeCount(
          `SELECT COUNT(*)::text AS cnt FROM core_project_members m
           JOIN core_projects p ON p.id = m.project_id
           WHERE p.workspace_id = $1 AND m.status = 'active' AND m.member_kind = 'external_federated'`,
          [principal.workspaceId]
        ),
        safeCount(`SELECT COUNT(*)::text AS cnt FROM core_project_ai_proposals WHERE workspace_id = $1`, [
          principal.workspaceId,
        ]),
        safeCount(`SELECT COUNT(*)::text AS cnt FROM core_identity_links WHERE status = 'verified'`),
      ]);

      return c.json({
        ok: true,
        isServerAdmin: Boolean(principal.isServerAdmin || principal.isLocalSingleUser),
        serverVersion,
        instanceFingerprint: kernel.instanceFingerprint,
        policy: formatPolicy(principal.workspaceId, policyRow),
        license: {
          tier: licenseRow?.verified ? licenseRow.tier : 'community-noncommercial',
          verified: Boolean(licenseRow?.verified),
          licensee: licenseRow?.licensee || 'Community / Personal Non-Commercial Self-Hosted',
          maxSeats: Number(licenseRow?.max_seats) || 0,
          expiresAt: toIso(licenseRow?.expires_at),
          activatedBy: licenseRow?.activated_by || null,
          activatedAt: toIso(licenseRow?.activated_at),
          openSourceBaseline: {
            coreLicense: 'PolyForm Noncommercial 1.0.0 (Free for personal, education & non-commercial self-hosting)',
            sdkLicense: 'MIT License (@nebulaloom/sdk & @nebulaloom/protocol)',
            commercialContact: 'stephen@orangelab.cn',
          },
        },
        auditChain: {
          valid: chainResult.valid,
          reason: chainResult.reason || null,
          checkedEntries: auditEntries.length,
        },
        adoptionMetrics: {
          activeProjects,
          externalProjectMembers,
          aiProposalsTotal,
          verifiedIdentityLinks,
          enabledPluginsCount: plugins.filter((p) => p.status === 'enabled').length,
          customPluginsCount: plugins.filter((p) => !p.manifest.id.startsWith('official.')).length,
          privacyGuarantee: 'aggregated_counts_only_zero_pii_zero_plaintext',
        },
        pluginEcosystemMatrix,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 2. Update Workspace Enterprise Governance Policy ====================

  app.put('/api/enterprise/governance/policy', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      if (!isWorkspaceAdmin(principal)) {
        const err = new Error('仅组织管理员或站点管理员可修改治理策略');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        externalCollaborationMode?: 'open' | 'allowlist' | 'disabled';
        requireHitlForAiActions?: boolean;
        dlpRedactSecrets?: boolean;
        auditRetentionDays?: number;
        allowCustomPlugins?: boolean;
      };

      const [cur] = await db.coreQuery<PolicyRow>(
        `SELECT * FROM core_enterprise_policies WHERE workspace_id = $1 LIMIT 1`,
        [principal.workspaceId]
      );
      const current = formatPolicy(principal.workspaceId, cur);

      const mode =
        body.externalCollaborationMode === 'allowlist' ||
        body.externalCollaborationMode === 'disabled' ||
        body.externalCollaborationMode === 'open'
          ? body.externalCollaborationMode
          : current.externalCollaborationMode;
      const requireHitl =
        body.requireHitlForAiActions !== undefined
          ? Boolean(body.requireHitlForAiActions)
          : current.requireHitlForAiActions;
      const dlpRedact =
        body.dlpRedactSecrets !== undefined ? Boolean(body.dlpRedactSecrets) : current.dlpRedactSecrets;
      const retention =
        typeof body.auditRetentionDays === 'number' && Number.isFinite(body.auditRetentionDays)
          ? Math.max(7, Math.min(3650, Math.round(body.auditRetentionDays)))
          : current.auditRetentionDays;
      const allowCustom =
        body.allowCustomPlugins !== undefined ? Boolean(body.allowCustomPlugins) : current.allowCustomPlugins;

      const [saved] = await db.coreQuery<PolicyRow>(
        `INSERT INTO core_enterprise_policies
         (workspace_id, external_collaboration_mode, require_hitl_for_ai_actions, dlp_redact_secrets, audit_retention_days, allow_custom_plugins, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
         ON CONFLICT (workspace_id) DO UPDATE
         SET external_collaboration_mode = EXCLUDED.external_collaboration_mode,
             require_hitl_for_ai_actions = EXCLUDED.require_hitl_for_ai_actions,
             dlp_redact_secrets = EXCLUDED.dlp_redact_secrets,
             audit_retention_days = EXCLUDED.audit_retention_days,
             allow_custom_plugins = EXCLUDED.allow_custom_plugins,
             updated_by = EXCLUDED.updated_by,
             updated_at = NOW()
         RETURNING *`,
        [principal.workspaceId, mode, requireHitl, dlpRedact, retention, allowCustom, principal.username]
      );

      await kernel.audit
        .record({
          workspaceId: principal.workspaceId,
          actorId: principal.id,
          actorType: 'user',
          action: 'enterprise.policy.updated',
          resource: principal.workspaceId,
          decision: 'allow',
          metadata: { mode, requireHitl, dlpRedact, retention, allowCustom },
        })
        .catch(() => {});

      return c.json({ ok: true, policy: formatPolicy(principal.workspaceId, saved) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 3. Ed25519 Offline Commercial Platform License Activation ====================

  app.post('/api/enterprise/license/activate', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      if (!principal.isServerAdmin && !principal.isLocalSingleUser) {
        const err = new Error('仅站点超级管理员可激活平台商业授权');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      assertServerSuperAdmin(principal, '激活企业离线商业授权');

      const body = (await c.req.json().catch(() => ({}))) as { licenseToken?: string };
      const token = String(body.licenseToken ?? '').trim();
      if (!token) return c.json({ error: '请粘贴 OL1.xxx 离线商业授权令牌' }, 400);

      // Verify against configured official commercial public key OR instance trusted hub public key
      const envPubKey = (process.env.NEBULALOOM_COMMERCIAL_LICENSE_PUBLIC_KEY || '').replace(/\\n/g, '\n').trim();
      const instanceIdentity = await kernel.getInstanceIdentity();
      const candidateKeys = [envPubKey, instanceIdentity.publicKeyPem].filter(Boolean);

      let verifiedResult: ReturnType<typeof verifyOfflineLicense> | null = null;
      for (const pubKey of candidateKeys) {
        const res = verifyOfflineLicense(token, pubKey, {
          pluginId: 'platform.enterprise',
          instanceFingerprint: kernel.instanceFingerprint,
        });
        if (res.valid && res.payload) {
          verifiedResult = res;
          break;
        }
      }

      if (!verifiedResult?.valid || !verifiedResult.payload) {
        return c.json({ error: '商业授权令牌 Ed25519 签名校验失败、已过期或实例指纹不匹配' }, 400);
      }

      const p = verifiedResult.payload;
      const tier = p.plan === 'trial' ? 'commercial-trial' : 'enterprise-licensed';
      await db.coreQuery(
        `INSERT INTO core_enterprise_licenses
         (id, tier, licensee, max_seats, expires_at, license_token, verified, activated_by, activated_at)
         VALUES ('platform_license', $1, $2, $3, $4, $5, TRUE, $6, NOW())
         ON CONFLICT (id) DO UPDATE
         SET tier = EXCLUDED.tier,
             licensee = EXCLUDED.licensee,
             max_seats = EXCLUDED.max_seats,
             expires_at = EXCLUDED.expires_at,
             license_token = EXCLUDED.license_token,
             verified = TRUE,
             activated_by = EXCLUDED.activated_by,
             activated_at = NOW()`,
        [tier, p.orgId || 'Licensed Enterprise', p.maxSeats || 0, p.expiresAt, token, principal.username]
      );

      await kernel.audit
        .record({
          workspaceId: principal.workspaceId,
          actorId: principal.id,
          actorType: 'user',
          action: 'enterprise.license.activated',
          resource: p.licenseId,
          decision: 'allow',
          metadata: { tier, maxSeats: p.maxSeats, expiresAt: p.expiresAt },
        })
        .catch(() => {});

      return c.json({
        ok: true,
        license: {
          tier,
          verified: true,
          licenseId: p.licenseId,
          licensee: p.orgId,
          maxSeats: p.maxSeats,
          features: p.features,
          expiresAt: p.expiresAt,
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 4. Metadata-Only Compliance Audit Export (JSON / CSV) ====================

  app.get('/api/enterprise/audit/export', async (c) => {
    try {
      c.header('Cache-Control', 'private, no-store');
      const principal = await requirePrincipal(c);
      if (!isWorkspaceAdmin(principal)) {
        const err = new Error('仅管理员可导出合规审计报告');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const format = (c.req.query('format') || 'json').trim().toLowerCase();
      const limit = Math.max(1, Math.min(500, Number(c.req.query('limit')) || 200));
      const rawLogs = kernel.audit.list(limit);
      const logs = principal.isServerAdmin
        ? rawLogs
        : rawLogs.filter((l) => l.workspaceId === principal.workspaceId);
      const chain = kernel.audit.verifyChain();

      if (format === 'csv') {
        const header = 'id,timestamp,workspaceId,actorId,action,resource,decision,hash';
        const rows = logs.map((l) =>
          [l.id, l.timestamp, l.workspaceId, l.actorId, l.action, l.resource, l.decision, l.hash]
            .map(csvEscape)
            .join(',')
        );
        c.header('Content-Type', 'text/csv; charset=utf-8');
        c.header('Content-Disposition', 'attachment; filename="nebulaloom-audit-export.csv"');
        return c.body(`${header}\n${rows.join('\n')}\n`);
      }

      return c.json({
        ok: true,
        exportedAt: new Date().toISOString(),
        chainVerified: chain.valid,
        count: logs.length,
        entries: logs.map((l) => ({
          id: l.id,
          timestamp: l.timestamp,
          workspaceId: l.workspaceId,
          actorId: l.actorId,
          action: l.action,
          resource: l.resource,
          decision: l.decision,
          hash: l.hash,
        })),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 5. Developer Experience: Export Standard @nebulaloom/sdk (MIT) Package ====================

  app.post('/api/studio/export-sdk-package', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      if (principal.isExternal) {
        return c.json({ error: '外部访客不可导出插件开发包' }, 403);
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        pluginId?: string;
        name?: string;
        description?: string;
        sourceCode?: string;
      };
      const pluginId = String(body.pluginId ?? '').trim();
      if (!pluginId || !SAFE_PLUGIN_ID_RE.test(pluginId) || pluginId.includes('..')) {
        return c.json({ error: '请输入合法的插件 ID（仅限字母、数字、点、横线或下划线）' }, 400);
      }
      const installed = kernel.listPlugins().find((p) => p.manifest.id === pluginId);
      const displayName = String(body.name ?? installed?.manifest.name ?? pluginId).trim().slice(0, 80);
      const description = String(
        body.description ?? installed?.manifest.description ?? `NebulaLoom modular plugin (${pluginId})`
      )
        .trim()
        .slice(0, 240);
      const slug = pluginId.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
      const packageName = `nebulaloom-plugin-${slug}`;

      const manifestObj = installed?.manifest ?? {
        id: pluginId,
        name: displayName,
        version: '0.1.0',
        description,
        minCoreVersion: `>=${serverVersion}`,
        runtime: 'sandbox-worker',
        pricing: { model: 'free', licenseCheck: 'none' },
        permissions: { declare: [{ key: `${pluginId}.read`, name: 'Read data', defaultRoles: ['owner', 'admin', 'member'], riskLevel: 'read' }] },
      };

      const sourceTs =
        typeof body.sourceCode === 'string' && body.sourceCode.trim()
          ? body.sourceCode
          : `import { definePlugin } from '@nebulaloom/sdk';\nimport manifest from '../manifest.json' with { type: 'json' };\n\nexport default definePlugin({\n  manifest,\n  async setup(ctx) {\n    ctx.actions.register('ping', async (_payload, { principal }) => ({\n      ok: true,\n      pluginId: ctx.pluginId,\n      user: principal.username,\n      timestamp: new Date().toISOString(),\n    }));\n  },\n});\n`;

      const files: Record<string, string> = {
        'package.json': `${JSON.stringify(
          {
            name: packageName,
            version: manifestObj.version || '0.1.0',
            description,
            license: 'MIT',
            type: 'module',
            main: './dist/index.js',
            scripts: {
              build: 'tsc -p tsconfig.json',
              validate: 'nebulaloom-cli plugin validate .',
            },
            peerDependencies: {
              '@nebulaloom/sdk': `>=0.1.0`,
            },
          },
          null,
          2
        )}\n`,
        'manifest.json': `${JSON.stringify(manifestObj, null, 2)}\n`,
        'tsconfig.json': `${JSON.stringify(
          {
            compilerOptions: {
              target: 'ES2022',
              module: 'NodeNext',
              moduleResolution: 'NodeNext',
              outDir: 'dist',
              strict: true,
              resolveJsonModule: true,
            },
            include: ['src/**/*'],
          },
          null,
          2
        )}\n`,
        'src/index.ts': sourceTs,
        'README.md': `# ${displayName} (\`${pluginId}\`)\n\n${description}\n\n## Build & Publish\n\n\`\`\`bash\npnpm install\npnpm build\npnpm run validate\n\`\`\`\n\nBuilt on the **MIT-licensed** \`@nebulaloom/sdk\` — freely publish as open-source or commercial Hub plugin.\n`,
      };

      return c.json({
        ok: true,
        pluginId,
        packageName,
        sdkLicense: 'MIT',
        files,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
