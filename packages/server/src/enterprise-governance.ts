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
  local_analytics_enabled?: boolean | null;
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
      local_analytics_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      updated_by TEXT NOT NULL DEFAULT 'system',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE core_enterprise_policies ADD COLUMN IF NOT EXISTS local_analytics_enabled BOOLEAN NOT NULL DEFAULT TRUE;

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
    localAnalyticsEnabled: row && row.local_analytics_enabled !== undefined && row.local_analytics_enabled !== null
      ? Boolean(row.local_analytics_enabled)
      : true,
    updatedBy: row?.updated_by || 'default',
    updatedAt: toIso(row?.updated_at),
  });

  const queryCountNullable = async (sql: string, params: unknown[] = []): Promise<number | null> => {
    try {
      const [row] = await db.coreQuery<{ cnt: string }>(sql, params);
      const parsed = Number(row?.cnt);
      return Number.isFinite(parsed) ? parsed : 0;
    } catch {
      return null;
    }
  };

  const queryRowsNullable = async <T extends Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T[] | null> => {
    try {
      return await db.coreQuery<T>(sql, params);
    } catch {
      return null;
    }
  };

  const probeTableStatus = async (qualifiedName: string): Promise<'exists' | 'missing' | 'error'> => {
    try {
      const [row] = await db.coreQuery<{ reg: string | null }>(
        `SELECT to_regclass($1)::text AS reg`,
        [qualifiedName]
      );
      return row?.reg ? 'exists' : 'missing';
    } catch {
      return 'error';
    }
  };

  /**
   * Workspace-level feature adoption snapshot (explicitly NOT a per-user onboarding funnel).
   * Distinguishes 0 (real zero usage) from null (query unavailable).
   */
  const computeWorkspaceFeatureAdoption = async (workspaceId: string) => {
    const [projectsCount, aiProposalsCount, approvedProposalsCount, verifiedProposalsCount] = await Promise.all([
      queryCountNullable(
        `SELECT COUNT(*)::text AS cnt FROM core_projects
         WHERE workspace_id = $1 AND status = 'active'
           AND LOWER(name) NOT LIKE '[demo]%' AND LOWER(name) NOT LIKE '[sample]%'`,
        [workspaceId]
      ),
      queryCountNullable(
        `SELECT COUNT(*)::text AS cnt FROM core_project_ai_proposals WHERE workspace_id = $1`,
        [workspaceId]
      ),
      queryCountNullable(
        `SELECT COUNT(*)::text AS cnt FROM core_project_ai_proposals
         WHERE workspace_id = $1 AND status IN ('approved', 'compensated')`,
        [workspaceId]
      ),
      queryCountNullable(
        `SELECT COUNT(*)::text AS cnt FROM core_project_ai_proposals
         WHERE workspace_id = $1 AND verification_status = 'verified'`,
        [workspaceId]
      ),
    ]);
    const available =
      projectsCount !== null &&
      aiProposalsCount !== null &&
      approvedProposalsCount !== null &&
      verifiedProposalsCount !== null;
    return {
      status: available ? ('ok' as const) : ('unavailable' as const),
      projectsCount,
      aiProposalsCount,
      approvedProposalsCount,
      verifiedProposalsCount,
    };
  };

  /**
   * Per-user causal 4-step First-Value Loop (recomputable from local business tables, zero telemetry):
   *   Same user creates a non-demo active project
   *   -> creates an AI proposal on THAT project (created_at >= project.created_at)
   *   -> approves THAT proposal (reviewed_by = userId)
   *   -> THAT proposal reaches independent verification_status = 'verified'.
   */
  const computeUserFirstValueLoop = async (workspaceId: string, userId: string) => {
    const projects = await queryRowsNullable<{ id: string; name: string; created_at: string | Date }>(
      `SELECT id, name, created_at
       FROM core_projects
       WHERE workspace_id = $1
         AND created_by = $2
         AND status = 'active'
         AND LOWER(name) NOT LIKE '[demo]%'
         AND LOWER(name) NOT LIKE '[sample]%'
       ORDER BY created_at DESC`,
      [workspaceId, userId]
    );
    if (projects === null) {
      return {
        status: 'unavailable' as const,
        projectCreated: false,
        aiProposalCreated: false,
        aiProposalApproved: false,
        aiExecutionVerified: false,
        completedSteps: 0,
        totalSteps: 4,
        completed: false,
        targetProjectId: null,
        startedAt: null,
        completedAt: null,
        elapsedSeconds: null,
        withinTenMinutes: null,
        nextStep: 'create_project' as const,
        nextActionRoute: '/projects?create=1',
      };
    }

    if (projects.length === 0) {
      return {
        status: 'ok' as const,
        projectCreated: false,
        aiProposalCreated: false,
        aiProposalApproved: false,
        aiExecutionVerified: false,
        completedSteps: 0,
        totalSteps: 4,
        completed: false,
        targetProjectId: null,
        startedAt: null,
        completedAt: null,
        elapsedSeconds: null,
        withinTenMinutes: null,
        nextStep: 'create_project' as const,
        nextActionRoute: '/projects?create=1',
      };
    }

    const projectIds = projects.map((p) => p.id);
    const proposals = await queryRowsNullable<{
      id: string;
      project_id: string;
      status: string;
      verification_status: string | null;
      created_by: string;
      reviewed_by: string | null;
      created_at: string | Date;
      reviewed_at: string | Date | null;
      verified_at: string | Date | null;
    }>(
      `SELECT id, project_id, status, verification_status, created_by, reviewed_by, created_at, reviewed_at, verified_at
       FROM core_project_ai_proposals
       WHERE workspace_id = $1
         AND project_id = ANY($2::text[])
         AND created_by = $3
       ORDER BY created_at DESC`,
      [workspaceId, projectIds, userId]
    );

    if (proposals === null) {
      return {
        status: 'unavailable' as const,
        projectCreated: true,
        aiProposalCreated: false,
        aiProposalApproved: false,
        aiExecutionVerified: false,
        completedSteps: 1,
        totalSteps: 4,
        completed: false,
        targetProjectId: projects[0]!.id,
        startedAt: toIso(projects[0]!.created_at),
        completedAt: null,
        elapsedSeconds: null,
        withinTenMinutes: null,
        nextStep: 'generate_ai_proposal' as const,
        nextActionRoute: `/projects?project=${encodeURIComponent(projects[0]!.id)}&tab=ai`,
      };
    }

    const toMs = (v: string | Date | null | undefined): number => {
      if (!v) return 0;
      const ms = typeof v === 'string' ? Date.parse(v) : v.getTime();
      return Number.isFinite(ms) ? ms : 0;
    };

    let bestScore = 1;
    let bestProject = projects[0]!;
    let bestCompletedAtMs: number | null = null;

    for (const proj of projects) {
      const projCreatedMs = toMs(proj.created_at);
      const projProps = proposals.filter(
        (prop) => prop.project_id === proj.id && toMs(prop.created_at) >= projCreatedMs - 1000
      );
      if (projProps.length === 0) continue;

      for (const prop of projProps) {
        const isApprovedByUser =
          (prop.status === 'approved' || prop.status === 'compensated') &&
          prop.reviewed_by === userId &&
          (!prop.reviewed_at || toMs(prop.reviewed_at) >= toMs(prop.created_at) - 1000);
        const isVerified = isApprovedByUser && prop.verification_status === 'verified';
        const score = isVerified ? 4 : isApprovedByUser ? 3 : 2;
        if (score > bestScore) {
          bestScore = score;
          bestProject = proj;
          bestCompletedAtMs = isVerified ? toMs(prop.verified_at || prop.reviewed_at || prop.created_at) : null;
        } else if (score === 4 && bestScore === 4) {
          const candDoneMs = toMs(prop.verified_at || prop.reviewed_at || prop.created_at);
          if (bestCompletedAtMs === null || candDoneMs < bestCompletedAtMs) {
            bestProject = proj;
            bestCompletedAtMs = candDoneMs;
          }
        }
      }
    }

    const startedAt = toIso(bestProject.created_at);
    const completedAt = bestCompletedAtMs !== null ? new Date(bestCompletedAtMs).toISOString() : null;
    const elapsedSeconds =
      startedAt && completedAt
        ? Math.max(0, Math.round((Date.parse(completedAt) - Date.parse(startedAt)) / 1000))
        : null;
    const withinTenMinutes = elapsedSeconds !== null ? elapsedSeconds <= 600 : null;
    const nextStep =
      bestScore === 1
        ? ('generate_ai_proposal' as const)
        : bestScore === 2
          ? ('approve_proposal' as const)
          : bestScore === 3
            ? ('verify_execution' as const)
            : ('completed' as const);
    const nextActionRoute = `/projects?project=${encodeURIComponent(bestProject.id)}&tab=ai`;

    return {
      status: 'ok' as const,
      projectCreated: bestScore >= 1,
      aiProposalCreated: bestScore >= 2,
      aiProposalApproved: bestScore >= 3,
      aiExecutionVerified: bestScore >= 4,
      completedSteps: bestScore,
      totalSteps: 4,
      completed: bestScore === 4,
      targetProjectId: bestProject.id,
      startedAt,
      completedAt,
      elapsedSeconds,
      withinTenMinutes,
      nextStep,
      nextActionRoute,
    };
  };

  /**
   * Gate 8 Cross-Org North-Star Metric (7-day rolling window, 100% locally recomputable):
   * Requires BOTH at least one active local human member AND at least one active
   * distinct-org external federated human member to perform real business participation
   * (non-revoked resource link excluding auto-created project channel, AI proposal create/review,
   * or non-recalled project IM message) in the SAME non-demo active project within 7 days.
   * Excludes system/bot/auto-sync actors, demo/sample/test projects, invited-but-idle members,
   * and activity older than 7 days. Separates workspace scope from instance-wide admin scope.
   */
  const computeCrossOrgMetrics7d = async (workspaceId: string, includeInstanceMetric: boolean) => {
    const imTableState = await probeTableStatus('plugin_official_im.messages');
    if (imTableState === 'error') {
      return {
        status: 'unavailable' as const,
        windowDays: 7,
        workspaceCrossOrgActiveProjects7d: null,
        workspaceCrossOrgPartnerOrgs7d: null,
        workspaceIsCrossOrgActive7d: null,
        weeklyActiveCrossOrgTeams: null,
        definition:
          'Active non-demo projects with >=1 local human and >=1 distinct-org external human performing real collaboration (resource link, AI proposal/review, or IM message) within 7 days; teams deduplicated by workspace_id.',
      };
    }
    const hasImMessages = imTableState === 'exists';
    const imEventsUnion = hasImMessages
      ? `
        UNION ALL
        SELECT p.id AS project_id, m.sender_id AS actor_id, m.created_at AS occurred_at
        FROM plugin_official_im.messages m
        JOIN core_projects p ON p.channel_id = m.channel_id
        WHERE COALESCE(m.recalled, FALSE) = FALSE
          AND m.created_at >= NOW() - INTERVAL '7 days'
      `
      : '';

    const sql = `
      WITH human_events AS (
        SELECT r.project_id, r.linked_by AS actor_id, r.linked_at AS occurred_at
        FROM core_project_resources r
        JOIN core_projects p ON p.id = r.project_id
        WHERE r.revoked = FALSE
          AND r.linked_at >= NOW() - INTERVAL '7 days'
          AND NOT (r.resource_type = 'channel' AND p.channel_id IS NOT NULL AND r.resource_id = p.channel_id)
        UNION ALL
        SELECT prop.project_id, prop.created_by AS actor_id, prop.created_at AS occurred_at
        FROM core_project_ai_proposals prop
        WHERE prop.created_at >= NOW() - INTERVAL '7 days'
        UNION ALL
        SELECT prop.project_id, prop.reviewed_by AS actor_id, prop.reviewed_at AS occurred_at
        FROM core_project_ai_proposals prop
        WHERE prop.reviewed_by IS NOT NULL
          AND prop.reviewed_at IS NOT NULL
          AND prop.reviewed_at >= NOW() - INTERVAL '7 days'
        ${imEventsUnion}
      ),
      filtered_events AS (
        SELECT e.project_id, e.actor_id, pm.member_kind, pm.home_server, p.workspace_id, p.host_domain
        FROM human_events e
        JOIN core_projects p ON p.id = e.project_id
        JOIN core_project_members pm
          ON pm.project_id = e.project_id
         AND pm.user_id = e.actor_id
         AND pm.status = 'active'
        WHERE p.status = 'active'
          AND LOWER(p.name) NOT LIKE '[demo]%'
          AND LOWER(p.name) NOT LIKE '[sample]%'
          AND LOWER(p.name) NOT LIKE '[test]%'
          AND e.actor_id IS NOT NULL
          AND e.actor_id <> ''
          AND LOWER(e.actor_id) NOT IN (
            'system', 'system_project_ai_pm', 'system_sync', 'federation_sync', 'auto_sync', 'anonymous'
          )
          AND LOWER(e.actor_id) NOT LIKE 'bot_%'
          AND LOWER(e.actor_id) NOT LIKE 'system_%'
          AND LOWER(e.actor_id) NOT LIKE 'openclaw_%'
          AND LOWER(e.actor_id) NOT LIKE 'sync_%'
          AND (
            pm.member_kind = 'local'
            OR (
              pm.member_kind = 'external_federated'
              AND p.host_domain <> ''
              AND pm.home_server <> ''
              AND LOWER(pm.home_server) <> LOWER(p.host_domain)
            )
          )
      ),
      qualified_projects AS (
        SELECT
          project_id,
          workspace_id,
          COUNT(DISTINCT CASE WHEN member_kind = 'local' THEN actor_id END) AS local_actors,
          COUNT(DISTINCT CASE WHEN member_kind = 'external_federated' THEN actor_id END) AS ext_actors
        FROM filtered_events
        GROUP BY project_id, workspace_id
        HAVING COUNT(DISTINCT CASE WHEN member_kind = 'local' THEN actor_id END) >= 1
           AND COUNT(DISTINCT CASE WHEN member_kind = 'external_federated' THEN actor_id END) >= 1
      )
      SELECT
        COUNT(DISTINCT CASE WHEN qp.workspace_id = $1 THEN qp.project_id END)::text AS ws_projects,
        COUNT(DISTINCT qp.workspace_id)::text AS inst_teams,
        COUNT(DISTINCT CASE
          WHEN qp.workspace_id = $1 AND fe.member_kind = 'external_federated'
          THEN COALESCE(NULLIF(LOWER(fe.home_server), ''), fe.actor_id)
        END)::text AS ws_partner_orgs
      FROM qualified_projects qp
      LEFT JOIN filtered_events fe ON fe.project_id = qp.project_id
    `;

    const rows = await queryRowsNullable<{
      ws_projects: string;
      inst_teams: string;
      ws_partner_orgs: string;
    }>(sql, [workspaceId]);

    if (rows === null) {
      return {
        status: 'unavailable' as const,
        windowDays: 7,
        workspaceCrossOrgActiveProjects7d: null,
        workspaceCrossOrgPartnerOrgs7d: null,
        workspaceIsCrossOrgActive7d: null,
        weeklyActiveCrossOrgTeams: null,
        definition:
          'Active non-demo projects with >=1 local human and >=1 distinct-org external human performing real collaboration (resource link, AI proposal/review, or IM message) within 7 days; teams deduplicated by workspace_id.',
      };
    }

    const row = rows[0];
    const wsProjects = Number(row?.ws_projects) || 0;
    const wsPartnerOrgs = Number(row?.ws_partner_orgs) || 0;
    const instTeams = Number(row?.inst_teams) || 0;
    const headlineCount = includeInstanceMetric ? instTeams : wsProjects;

    return {
      status: headlineCount > 0 ? ('ok' as const) : ('insufficient_data' as const),
      windowDays: 7,
      workspaceCrossOrgActiveProjects7d: wsProjects,
      workspaceCrossOrgPartnerOrgs7d: wsPartnerOrgs,
      workspaceIsCrossOrgActive7d: wsProjects > 0,
      weeklyActiveCrossOrgTeams: includeInstanceMetric ? instTeams : null,
      definition:
        'Active non-demo projects with >=1 local human and >=1 distinct-org external human performing real collaboration (resource link, AI proposal/review, or IM message) within 7 days; teams deduplicated by workspace_id.',
    };
  };

  // User-facing local-only causal onboarding funnel (strictly per-user; respects workspace localAnalyticsEnabled switch; zero external telemetry)
  app.get('/api/onboarding/first-value-loop', async (c) => {
    try {
      c.header('Cache-Control', 'private, no-store');
      const principal = await requirePrincipal(c);
      const [policyRow] = await db.coreQuery<PolicyRow>(
        `SELECT * FROM core_enterprise_policies WHERE workspace_id = $1 LIMIT 1`,
        [principal.workspaceId]
      );
      const policy = formatPolicy(principal.workspaceId, policyRow);
      if (!policy.localAnalyticsEnabled) {
        return c.json({ ok: true, enabled: false, telemetryEnabled: false, loop: null });
      }
      const loop = await computeUserFirstValueLoop(principal.workspaceId, principal.id);
      return c.json({ ok: true, enabled: true, telemetryEnabled: false, recomputable: true, scope: 'user', loop });
    } catch (err) {
      return handleError(c, err);
    }
  });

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

      // Strictly aggregated, privacy-safe collaboration & adoption metrics (ZERO PII, ZERO message text, ZERO telemetry!)
      const isServerAdmin = Boolean(principal.isServerAdmin || principal.isLocalSingleUser);
      const formattedPolicy = formatPolicy(principal.workspaceId, policyRow);
      const [
        activeProjects,
        externalProjectMembers,
        aiProposalsTotal,
        verifiedIdentityLinks,
        crossOrgMetrics7d,
        workspaceFeatureAdoption,
        userFirstValueLoop,
      ] = formattedPolicy.localAnalyticsEnabled
        ? await Promise.all([
            queryCountNullable(
              `SELECT COUNT(*)::text AS cnt FROM core_projects WHERE workspace_id = $1 AND status = 'active'`,
              [principal.workspaceId]
            ),
            queryCountNullable(
              `SELECT COUNT(*)::text AS cnt FROM core_project_members m
               JOIN core_projects p ON p.id = m.project_id
               WHERE p.workspace_id = $1 AND m.status = 'active' AND m.member_kind = 'external_federated'`,
              [principal.workspaceId]
            ),
            queryCountNullable(
              `SELECT COUNT(*)::text AS cnt FROM core_project_ai_proposals WHERE workspace_id = $1`,
              [principal.workspaceId]
            ),
            isServerAdmin
              ? queryCountNullable(`SELECT COUNT(*)::text AS cnt FROM core_identity_links WHERE status = 'verified'`)
              : Promise.resolve(null),
            computeCrossOrgMetrics7d(principal.workspaceId, isServerAdmin),
            computeWorkspaceFeatureAdoption(principal.workspaceId),
            computeUserFirstValueLoop(principal.workspaceId, principal.id),
          ])
        : [null, null, null, null, null, null, null];

      const licenseExpired = Boolean(
        licenseRow?.expires_at && new Date(licenseRow.expires_at).getTime() <= Date.now()
      );

      return c.json({
        ok: true,
        isServerAdmin,
        serverVersion,
        instanceFingerprint: kernel.instanceFingerprint,
        policy: formattedPolicy,
        sovereigntyGuarantees: {
          telemetryEnabled: false,
          mandatoryCloudDependencies: [],
          licenseExpiryNeverLocksCoreDataExport: true,
          licenseOutageNeverParalyzesCoreOffice: true,
          localAnalyticsEnabled: formattedPolicy.localAnalyticsEnabled,
          metricsRecomputableFromLocalDb: true,
          coreDataExportCoverage: [
            'projects',
            'project_members',
            'project_resources',
            'project_ai_proposals',
            'project_ai_proposal_items',
            'audit_logs',
            'docs',
            'doc_revisions',
            'tasks',
            'im_group_channels_and_messages',
          ],
          coreDataExportExclusions: [
            'private_direct_messages',
            'binary_attachment_blobs',
            'encrypted_vault_secrets_and_sessions',
            'external_federated_remote_site_data',
          ],
        },
        license: {
          tier: licenseRow?.verified && !licenseExpired ? licenseRow.tier : 'community-noncommercial',
          verified: Boolean(licenseRow?.verified && !licenseExpired),
          expired: licenseExpired,
          dataExportUnlocked: true,
          coreOfficeUnlocked: true,
          licensee: licenseRow?.licensee || 'Community / Personal Non-Commercial Self-Hosted',
          maxSeats: Number(licenseRow?.max_seats) || 0,
          expiresAt: toIso(licenseRow?.expires_at),
          activatedBy: licenseRow?.activated_by || null,
          activatedAt: toIso(licenseRow?.activated_at),
          openSourceBaseline: {
            coreLicense: 'PolyForm Noncommercial 1.0.0 (Free for personal, education & non-commercial self-hosting)',
            sdkLicense: 'MIT License (@nebulaloom/sdk & @nebulaloom/protocol)',
            commercialContact: 'contact@nebulascale.ai',
          },
        },
        auditChain: {
          valid: chainResult.valid,
          reason: chainResult.reason || null,
          checkedEntries: auditEntries.length,
        },
        adoptionMetrics: {
          enabled: formattedPolicy.localAnalyticsEnabled,
          activeProjects,
          externalProjectMembers,
          aiProposalsTotal,
          verifiedIdentityLinks,
          workspaceCrossOrgActiveProjects7d: crossOrgMetrics7d?.workspaceCrossOrgActiveProjects7d ?? null,
          weeklyActiveCrossOrgTeams: crossOrgMetrics7d?.weeklyActiveCrossOrgTeams ?? null,
          crossOrgMetrics7d,
          workspaceFeatureAdoption,
          firstValueLoop: userFirstValueLoop,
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
        localAnalyticsEnabled?: boolean;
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
      const localAnalytics =
        body.localAnalyticsEnabled !== undefined
          ? Boolean(body.localAnalyticsEnabled)
          : current.localAnalyticsEnabled;

      const [saved] = await db.coreQuery<PolicyRow>(
        `INSERT INTO core_enterprise_policies
         (workspace_id, external_collaboration_mode, require_hitl_for_ai_actions, dlp_redact_secrets, audit_retention_days, allow_custom_plugins, local_analytics_enabled, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
         ON CONFLICT (workspace_id) DO UPDATE
         SET external_collaboration_mode = EXCLUDED.external_collaboration_mode,
             require_hitl_for_ai_actions = EXCLUDED.require_hitl_for_ai_actions,
             dlp_redact_secrets = EXCLUDED.dlp_redact_secrets,
             audit_retention_days = EXCLUDED.audit_retention_days,
             allow_custom_plugins = EXCLUDED.allow_custom_plugins,
             local_analytics_enabled = EXCLUDED.local_analytics_enabled,
             updated_by = EXCLUDED.updated_by,
             updated_at = NOW()
         RETURNING *`,
        [principal.workspaceId, mode, requireHitl, dlpRedact, retention, allowCustom, localAnalytics, principal.username]
      );

      await kernel.audit
        .record({
          workspaceId: principal.workspaceId,
          actorId: principal.id,
          actorType: 'user',
          action: 'enterprise.policy.updated',
          resource: principal.workspaceId,
          decision: 'allow',
          metadata: { mode, requireHitl, dlpRedact, retention, allowCustom, localAnalytics },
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

  // ==================== 4b. Core Workspace Business Data Export (Never Locked by License Expiry) ====================

  app.get('/api/enterprise/data/export', async (c) => {
    try {
      c.header('Cache-Control', 'private, no-store');
      const principal = await requirePrincipal(c);
      if (!isWorkspaceAdmin(principal)) {
        const err = new Error('仅组织管理员或站点管理员可导出核心业务数据');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const wsId = principal.workspaceId;
      const [licenseRow] = await db.coreQuery<LicenseRow>(
        `SELECT * FROM core_enterprise_licenses WHERE id = 'platform_license' LIMIT 1`
      );
      const licenseExpired = Boolean(
        licenseRow?.expires_at && new Date(licenseRow.expires_at).getTime() <= Date.now()
      );

      // Core project, governance & AI execution records (strictly scoped to principal.workspaceId)
      const [projects, projectMembers, projectResources, aiProposals, aiProposalItems] = await Promise.all([
        queryRowsNullable(`SELECT * FROM core_projects WHERE workspace_id = $1 ORDER BY created_at ASC`, [wsId]),
        queryRowsNullable(
          `SELECT m.* FROM core_project_members m
           JOIN core_projects p ON p.id = m.project_id
           WHERE p.workspace_id = $1
           ORDER BY m.joined_at ASC`,
          [wsId]
        ),
        queryRowsNullable(
          `SELECT r.* FROM core_project_resources r
           JOIN core_projects p ON p.id = r.project_id
           WHERE p.workspace_id = $1
           ORDER BY r.linked_at ASC`,
          [wsId]
        ),
        queryRowsNullable(
          `SELECT * FROM core_project_ai_proposals WHERE workspace_id = $1 ORDER BY created_at ASC`,
          [wsId]
        ),
        queryRowsNullable(
          `SELECT * FROM core_project_ai_proposal_items WHERE workspace_id = $1 ORDER BY created_at ASC`,
          [wsId]
        ),
      ]);

      // Direct workspace-scoped audit query (never truncates via global 500-row slice!)
      const AUDIT_EXPORT_CAP = 5000;
      const [auditTotalCnt, auditRows] = await Promise.all([
        queryCountNullable(`SELECT COUNT(*)::text AS cnt FROM core_audit_logs WHERE workspace_id = $1`, [wsId]),
        queryRowsNullable<{
          id: string;
          timestamp: string | Date;
          workspace_id: string;
          actor_id: string;
          action: string;
          resource: string | null;
          decision: string;
          hash: string;
        }>(
          `SELECT id, timestamp, workspace_id, actor_id, action, resource, decision, hash
           FROM core_audit_logs
           WHERE workspace_id = $1
           ORDER BY timestamp DESC
           LIMIT $2`,
          [wsId, AUDIT_EXPORT_CAP]
        ),
      ]);

      // Core office plugin tables (strictly workspace-scoped; NEVER exports private 1-on-1 DMs!)
      // Distinguish 'missing' (plugin not installed) from 'error' (DB probe failed -> counted in coverage.failed!)
      const [docsSt, docRevSt, tasksSt, imChSt, imMsgSt, calSt] = await Promise.all([
        probeTableStatus('plugin_official_docs.documents'),
        probeTableStatus('plugin_official_docs.doc_revisions'),
        probeTableStatus('plugin_official_tasks.tasks'),
        probeTableStatus('plugin_official_im.channels'),
        probeTableStatus('plugin_official_im.messages'),
        probeTableStatus('plugin_official_calendar.calendar_events'),
      ]);

      const [docs, docRevisions, tasks, imGroupChannels, imGroupMessages, calendarEvents] = await Promise.all([
        docsSt === 'exists'
          ? queryRowsNullable(`SELECT * FROM plugin_official_docs.documents WHERE workspace_id = $1 ORDER BY created_at ASC`, [wsId])
          : Promise.resolve(docsSt === 'error' ? null : undefined),
        docsSt === 'exists' && docRevSt === 'exists'
          ? queryRowsNullable(
              `SELECT rev.* FROM plugin_official_docs.doc_revisions rev
               JOIN plugin_official_docs.documents d ON d.id = rev.doc_id
               WHERE d.workspace_id = $1
               ORDER BY rev.doc_id ASC, rev.version ASC`,
              [wsId]
            )
          : Promise.resolve(docsSt === 'error' || docRevSt === 'error' ? null : undefined),
        tasksSt === 'exists'
          ? queryRowsNullable(`SELECT * FROM plugin_official_tasks.tasks WHERE workspace_id = $1 ORDER BY created_at ASC`, [wsId])
          : Promise.resolve(tasksSt === 'error' ? null : undefined),
        imChSt === 'exists'
          ? queryRowsNullable(
              `SELECT * FROM plugin_official_im.channels
               WHERE workspace_id = $1 AND type <> 'direct'
               ORDER BY created_at ASC`,
              [wsId]
            )
          : Promise.resolve(imChSt === 'error' ? null : undefined),
        imChSt === 'exists' && imMsgSt === 'exists'
          ? queryRowsNullable(
              `SELECT msg.* FROM plugin_official_im.messages msg
               JOIN plugin_official_im.channels ch ON ch.id = msg.channel_id
               WHERE ch.workspace_id = $1 AND ch.type <> 'direct'
               ORDER BY msg.created_at ASC`,
              [wsId]
            )
          : Promise.resolve(imChSt === 'error' || imMsgSt === 'error' ? null : undefined),
        calSt === 'exists'
          ? queryRowsNullable(
              `SELECT * FROM plugin_official_calendar.calendar_events WHERE workspace_id = $1 ORDER BY start_at ASC`,
              [wsId]
            )
          : Promise.resolve(calSt === 'error' ? null : undefined),
      ]);

      const included: string[] = [];
      const failed: string[] = [];
      const truncated: string[] = [];

      const recordDataset = (name: string, val: unknown[] | null | undefined) => {
        if (val === undefined) return; // Plugin table genuinely not installed
        if (val === null) failed.push(name);
        else included.push(name);
      };

      recordDataset('projects', projects);
      recordDataset('project_members', projectMembers);
      recordDataset('project_resources', projectResources);
      recordDataset('project_ai_proposals', aiProposals);
      recordDataset('project_ai_proposal_items', aiProposalItems);
      if (auditTotalCnt === null) {
        failed.push('audit_logs_count');
      }
      recordDataset('audit_logs', auditRows);
      recordDataset('docs', docs);
      recordDataset('doc_revisions', docRevisions);
      recordDataset('tasks', tasks);
      recordDataset('im_group_channels', imGroupChannels);
      recordDataset('im_group_messages', imGroupMessages);
      recordDataset('calendar_events', calendarEvents);

      const auditLogs = (auditRows ?? []).map((l) => ({
        id: l.id,
        timestamp: toIso(l.timestamp),
        workspaceId: l.workspace_id,
        actorId: l.actor_id,
        action: l.action,
        resource: l.resource,
        decision: l.decision,
        hash: l.hash,
      }));
      const auditTruncated = auditTotalCnt !== null && auditRows !== null && auditRows.length < auditTotalCnt;
      if (auditTruncated) truncated.push('audit_logs');

      const chain = kernel.audit.verifyChain();
      const complete = failed.length === 0;

      if (!complete) {
        return c.json(
          {
            ok: false,
            complete: false,
            error: `Core workspace export failed for dataset(s): ${failed.join(', ')}`,
            coverage: {
              included,
              failed,
              truncated,
              excluded: [
                'private_direct_messages (excluded by member 1-on-1 DM privacy boundary)',
                'binary_attachment_blobs (Lite single-node data/blobs backed up via scripts/upgrade-selfhost.sh; HA S3 requires separate operator backup)',
                'encrypted_vault_secrets_and_sessions',
                'external_federated_remote_site_data',
              ],
            },
          },
          500
        );
      }

      await kernel.audit
        .record({
          workspaceId: wsId,
          actorId: principal.id,
          actorType: 'user',
          action: 'enterprise.data.exported',
          resource: wsId,
          decision: 'allow',
          metadata: { includedCount: included.length, truncatedCount: truncated.length, licenseExpired },
        })
        .catch(() => {});

      c.header('Content-Disposition', `attachment; filename="nebulaloom-core-export-${wsId}.json"`);
      c.header('X-Content-Type-Options', 'nosniff');
      return c.json({
        ok: true,
        complete: true,
        schemaVersion: 'nebulaloom-core-export/v1',
        exportedAt: new Date().toISOString(),
        serverVersion,
        instanceFingerprint: kernel.instanceFingerprint,
        workspaceId: wsId,
        licenseState: {
          tier: licenseRow?.verified && !licenseExpired ? licenseRow.tier : 'community-noncommercial',
          verified: Boolean(licenseRow?.verified && !licenseExpired),
          expired: licenseExpired,
          dataExportUnlocked: true,
        },
        coverage: {
          included,
          failed,
          truncated,
          excluded: [
            'private_direct_messages (excluded by member 1-on-1 DM privacy boundary)',
            'binary_attachment_blobs (Lite single-node data/blobs backed up via scripts/upgrade-selfhost.sh; HA S3 requires separate operator backup)',
            'encrypted_vault_secrets_and_sessions',
            'external_federated_remote_site_data',
          ],
          auditLogsMeta: {
            totalWorkspaceAuditLogs: auditTotalCnt,
            exportedCount: auditLogs.length,
            cap: AUDIT_EXPORT_CAP,
            truncated: auditTruncated,
          },
          restoreNotes:
            'This workspace-scoped JSON export covers structured core tables, office collaboration content, and workspace metadata-only audit logs. Binary blobs in Lite data/blobs are backed up via scripts/upgrade-selfhost.sh; HA S3/PostgreSQL require separate operator backup. For uninstalled third-party plugin tables, server admins use GET /api/plugins/:id/export.',
        },
        core: {
          projects,
          projectMembers,
          projectResources,
          aiProposals,
          aiProposalItems,
          auditChainVerified: chain.valid,
          auditLogs,
        },
        office: {
          docs: docs ?? [],
          docRevisions: docRevisions ?? [],
          tasks: tasks ?? [],
          imGroupChannels: imGroupChannels ?? [],
          imGroupMessages: imGroupMessages ?? [],
          calendarEvents: calendarEvents ?? [],
        },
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
