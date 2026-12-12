import type { Context, Hono } from 'hono';
import type { Principal } from '@nebulaloom/protocol';
import type { NebulaLoomKernel } from '@nebulaloom/kernel';

export interface OpsRoutesDeps {
  kernel: NebulaLoomKernel;
  serverVersion: string;
  serverRegion: string;
  bootedAt: number;
  opsDomain: string | null;
  opsStrictHost: boolean;
  requirePrincipal: (
    c: Context,
    opts?: { allowMustChangePassword?: boolean }
  ) => Promise<Principal>;
  handleError: (c: Context, err: unknown) => Response;
  loadVaultAuthProtection: (force?: boolean) => Promise<void>;
  getAdminAuthProtectionConfig: () => {
    turnstileEnabled: boolean;
    turnstileConfigured: boolean;
    turnstileLoginMode: 'adaptive' | 'always';
    loginRateLimitPerMin: number;
    loginMaxFailures: number;
    loginLockMinutes: number;
    forceDisabledByEnv: boolean;
    source: string;
  };
  getActiveWsCount: () => number;
  disconnectUserSockets: (userId: string, reason?: string) => void;
  disconnectWorkspaceSockets: (workspaceId: string, reason?: string) => void;
}

const SENSITIVE_META_KEY_RE =
  /(password|passwd|secret|token|cookie|authorization|content|body|text|message|plaintext|private_key|filename|file_name|title|subject|summary|snippet|preview|prompt)/i;

const PLATFORM_OPS_AUDIT_PREFIXES = [
  'ops.',
  'auth.',
  'workspace.',
  'plugin.',
  'security.',
  'federation.',
  'system.',
];

function isPlatformScopedAuditEntry(entry: { workspaceId: string; action: string }): boolean {
  if (entry.workspaceId === 'system') return true;
  return PLATFORM_OPS_AUDIT_PREFIXES.some((prefix) => entry.action.startsWith(prefix));
}

function sanitizeOpsAuditMetadata(
  meta: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (SENSITIVE_META_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = sanitizeOpsAuditMetadata(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function extractRequestHost(c: Context): string {
  const raw = (c.req.header('x-forwarded-host') || c.req.header('host') || '')
    .split(',')[0]
    ?.trim()
    .toLowerCase();
  if (!raw) return '';
  return raw.replace(/:\d+$/, '');
}

/**
 * Registers strictly metadata-only, zero-content Platform Ops APIs (`/api/ops/*`).
 *
 * Security & Privacy Red Lines:
 * 1. Every route requires an authenticated Platform Super-Admin (`isServerAdmin === true` in multi-user mode).
 *    Ordinary workspace admins/owners ALWAYS receive 403 PermissionDeniedError.
 * 2. When `NEBULALOOM_OPS_STRICT_HOST=true` + `NEBULALOOM_OPS_DOMAIN` are configured, `/api/ops/*`
 *    rejects requests arriving on tenant domains (e.g., `app.nebulaloom.com`) with 403.
 * 3. NEVER queries IM messages, docs, OA approvals, mail bodies, task descriptions, or blob binaries.
 */
export function registerPlatformOpsRoutes(app: Hono, deps: OpsRoutesDeps): void {
  const {
    kernel,
    serverVersion,
    serverRegion,
    bootedAt,
    opsDomain,
    opsStrictHost,
    requirePrincipal,
    handleError,
    loadVaultAuthProtection,
    getAdminAuthProtectionConfig,
    getActiveWsCount,
    disconnectUserSockets,
    disconnectWorkspaceSockets,
  } = deps;

  const assertOpsHostAllowed = (c: Context): void => {
    if (!opsStrictHost || !opsDomain) return;
    const host = extractRequestHost(c);
    if (!host || host === 'localhost' || host === '127.0.0.1') return;
    if (host !== opsDomain.toLowerCase()) {
      const err = new Error('平台运维接口仅允许通过独立 Ops 控制台域名访问');
      err.name = 'PermissionDeniedError';
      throw err;
    }
  };

  const assertPlatformOpsAdmin = async (
    c: Context,
    actionLabel: string
  ): Promise<Principal> => {
    assertOpsHostAllowed(c);
    const principal = await requirePrincipal(c);
    const idp = kernel.getIdentityProvider();
    if (principal.isServerAdmin === false) {
      const err = new Error(`仅平台超级管理员可${actionLabel}`);
      err.name = 'PermissionDeniedError';
      throw err;
    }
    if (idp.mode === 'multi-user' && principal.isServerAdmin !== true) {
      const err = new Error(`仅平台超级管理员可${actionLabel}`);
      err.name = 'PermissionDeniedError';
      throw err;
    }
    kernel.policy.assertAllowed({ principal, requiredPermission: 'core.plugins.manage' });
    return principal;
  };

  // ==================== 1. Platform Overview & Health (Zero-Content KPIs) ====================

  app.get('/api/ops/overview', async (c) => {
    try {
      await assertPlatformOpsAdmin(c, '查看平台运营与运维总览');
      await loadVaultAuthProtection();
      const idp = kernel.getIdentityProvider();

      const iso24h = new Date(Date.now() - 24 * 3600_000).toISOString();
      const [
        identityStats,
        storageSummary,
        identityMeta,
        rtCountRows,
        jobStatsRows,
      ] = await Promise.all([
        idp.getOpsIdentityStats
          ? idp.getOpsIdentityStats()
          : Promise.resolve({
              workspaces: { total: 1, active: 1, suspended: 0, archived: 0, new24h: 0, new7d: 0 },
              users: {
                total: 1,
                active: 1,
                disabled: 0,
                guests: 0,
                serverAdmins: 1,
                new24h: 0,
                new7d: 0,
                active24h: 1,
                active7d: 1,
                active30d: 1,
                activeSessions: 1,
              },
              dailyTrends: [],
              defaults: {
                deploymentMode: 'self-hosted' as const,
                maxWorkspaceMembers: 0,
                maxUserWorkspaces: 0,
                guestTtlHours: 0,
              },
            }),
        kernel.storage.getAllWorkspacesStorageSummary(),
        kernel.getInstanceIdentity(),
        kernel.db
          .coreQuery<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM core_realtime_events WHERE created_at >= $1::timestamptz`,
            [iso24h]
          )
          .catch(() => [{ cnt: '0' }]),
        kernel.db
          .coreQuery<{ active: string; paused: string; failed: string }>(
            `SELECT
               COUNT(*) FILTER (WHERE status = 'active')::text AS active,
               COUNT(*) FILTER (WHERE status = 'paused')::text AS paused,
               COUNT(*) FILTER (WHERE last_error IS NOT NULL AND last_error <> '')::text AS failed
             FROM core_scheduled_jobs`
          )
          .catch(() => [{ active: '0', paused: '0', failed: '0' }]),
      ]);

      const plugins = kernel.listPlugins();
      const enabledPlugins = plugins.filter((p) => p.status === 'enabled');
      const erroredPlugins = plugins.filter((p) => p.status === 'error');
      const authCfg = getAdminAuthProtectionConfig();
      const allAudit = kernel.audit.allChronological();
      const cutoff24hMs = Date.now() - 24 * 3600_000;
      let recentBlockedLogins24h = 0;
      for (let i = allAudit.length - 1; i >= 0; i--) {
        const entry = allAudit[i]!;
        if (new Date(entry.timestamp).getTime() < cutoff24hMs) break;
        if (
          entry.decision === 'deny' &&
          (entry.action.startsWith('auth.login.') || entry.action.startsWith('auth.register.'))
        ) {
          recentBlockedLogins24h += 1;
        }
      }
      const chainVerification = kernel.audit.verifyChain();
      const mem = process.memoryUsage();
      const cfEmail = c.req.header('cf-access-authenticated-user-email')?.trim() || null;

      return c.json({
        ok: true,
        privacyCharter: 'zero-content-metadata-only',
        server: {
          version: serverVersion,
          region: serverRegion,
          instanceId:
            (process.env.NEBULALOOM_INSTANCE_ID ?? '').trim() || kernel.instanceFingerprint,
          instanceFingerprint: kernel.instanceFingerprint,
          publicDomain: identityMeta.publicDomain || process.env.NEBULALOOM_PUBLIC_DOMAIN || '',
          opsDomain,
          opsStrictHost,
          deploymentMode: identityStats.defaults.deploymentMode,
          uptimeSec: Math.floor((Date.now() - bootedAt) / 1000),
          startedAt: new Date(bootedAt).toISOString(),
          nodeVersion: process.version,
          memory: {
            rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
            heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
            heapTotalMb: Math.round((mem.heapTotal / (1024 * 1024)) * 10) / 10,
          },
          drivers: {
            db: kernel.db.backend.driverName,
            eventBus: kernel.eventBus.driverName,
            ephemeral: kernel.ephemeral.driverName,
            storage: kernel.storage.driverName,
          },
          wsConnections: getActiveWsCount(),
          realtimeLatestSeq: kernel.getRealtimeCursor().latestSeq,
          realtimeEvents24h: Number(rtCountRows[0]?.cnt ?? 0),
          safeMode: kernel.safeMode,
        },
        zeroTrust: {
          detected: Boolean(cfEmail),
          operatorEmail: cfEmail,
          provider: cfEmail ? 'cloudflare-access' : 'none',
        },
        workspaces: identityStats.workspaces,
        users: identityStats.users,
        dailyTrends: identityStats.dailyTrends,
        defaults: identityStats.defaults,
        storage: {
          totalBytes: storageSummary.totalBytes,
          totalFiles: storageSummary.totalFiles,
          defaultWorkspaceLimitMb: Math.round(kernel.storage.workspaceQuotaBytes / (1024 * 1024)),
          maxBlobMb: Math.round(kernel.storage.maxFileSizeBytes / (1024 * 1024)),
          driver: kernel.storage.driverName,
        },
        plugins: {
          totalRegistered: plugins.length,
          enabledCount: enabledPlugins.length,
          disabledCount: plugins.filter((p) => p.status === 'disabled').length,
          erroredCount: erroredPlugins.length,
          list: plugins.map((p) => ({
            id: p.manifest.id,
            name: p.manifest.name,
            version: p.manifest.version,
            status: p.status,
            category: p.manifest.category,
            origin: p.origin,
            lastError: p.lastError ?? null,
          })),
        },
        scheduledJobs: {
          activeCount: Number(jobStatsRows[0]?.active ?? 0),
          pausedCount: Number(jobStatsRows[0]?.paused ?? 0),
          failedCount: Number(jobStatsRows[0]?.failed ?? 0),
        },
        security: {
          turnstileEnabled: authCfg.turnstileEnabled,
          turnstileConfigured: authCfg.turnstileConfigured,
          turnstileLoginMode: authCfg.turnstileLoginMode,
          loginRateLimitPerMin: authCfg.loginRateLimitPerMin,
          loginMaxFailures: authCfg.loginMaxFailures,
          loginLockMinutes: authCfg.loginLockMinutes,
          forceDisabledByEnv: authCfg.forceDisabledByEnv,
          source: authCfg.source,
          recentBlockedLogins24h,
          auditChainValid: chainVerification.valid,
          auditCheckedCount: allAudit.length,
          auditBrokenAtIndex: chainVerification.brokenAtIndex ?? null,
          auditTotalCount: allAudit.length,
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 2. Workspaces (Tenants) Metadata & Controls ====================

  app.get('/api/ops/workspaces', async (c) => {
    try {
      await assertPlatformOpsAdmin(c, '查看组织租户列表');
      const idp = kernel.getIdentityProvider();
      if (!idp.listOpsWorkspaces) {
        return c.json({ ok: true, items: [], total: 0 });
      }
      const q = c.req.query('q')?.trim() || undefined;
      const statusRaw = c.req.query('status')?.trim() || 'all';
      const status =
        statusRaw === 'active' || statusRaw === 'suspended' || statusRaw === 'archived'
          ? statusRaw
          : 'all';
      const sort = c.req.query('sort')?.trim() || 'created_desc';
      const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 50) || 50));
      const offset = Math.max(0, Number(c.req.query('offset') ?? 0) || 0);

      // When sorting by members or storage, fetch full filtered page slice (up to 500) then sort & slice
      const fetchAllForSort = sort === 'members_desc' || sort === 'storage_desc';
      const [wsRes, storageSummary, wsPluginRows] = await Promise.all([
        idp.listOpsWorkspaces({
          q,
          status,
          limit: fetchAllForSort ? 500 : limit,
          offset: fetchAllForSort ? 0 : offset,
        }),
        kernel.storage.getAllWorkspacesStorageSummary(),
        kernel.db
          .coreQuery<{ workspace_id: string; enabled_cnt: string }>(
            `SELECT workspace_id, COUNT(*) FILTER (WHERE enabled = TRUE)::text AS enabled_cnt
             FROM core_workspace_plugin_states
             GROUP BY workspace_id`
          )
          .catch(() => []),
      ]);

      const globalEnabledPlugins = kernel
        .listPlugins()
        .filter((p) => p.status === 'enabled').length;
      const wsPluginMap = new Map<string, number>();
      for (const r of wsPluginRows) {
        wsPluginMap.set(r.workspace_id, Number(r.enabled_cnt ?? 0));
      }
      const defaultStorageLimitMb = Math.round(
        kernel.storage.workspaceQuotaBytes / (1024 * 1024)
      );

      let enriched = wsRes.items.map((w) => {
        const usage = storageSummary.byWorkspace.get(w.id);
        const storageOverrideMb = storageSummary.overridesMb.get(w.id) ?? null;
        return {
          ...w,
          storageUsedBytes: usage?.usedBytes ?? 0,
          storageFileCount: usage?.fileCount ?? 0,
          maxStorageMbOverride: storageOverrideMb,
          effectiveMaxStorageMb: storageOverrideMb ?? defaultStorageLimitMb,
          enabledPluginCount: wsPluginMap.get(w.id) ?? globalEnabledPlugins,
        };
      });

      if (sort === 'members_desc') {
        enriched.sort((a, b) => b.memberCount - a.memberCount);
        enriched = enriched.slice(offset, offset + limit);
      } else if (sort === 'storage_desc') {
        enriched.sort((a, b) => b.storageUsedBytes - a.storageUsedBytes);
        enriched = enriched.slice(offset, offset + limit);
      }

      return c.json({
        ok: true,
        items: enriched,
        total: wsRes.total,
        defaults: {
          maxStorageMb: defaultStorageLimitMb,
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.patch('/api/ops/workspaces/:id/status', async (c) => {
    try {
      const principal = await assertPlatformOpsAdmin(c, '变更组织租户状态');
      const idp = kernel.getIdentityProvider();
      if (!idp.setOpsWorkspaceStatus) {
        return c.json({ error: '当前认证模式不支持多租户状态管理' }, 400);
      }
      const workspaceId = c.req.param('id');
      const body = (await c.req.json().catch(() => ({}))) as {
        status?: 'active' | 'suspended' | 'archived';
        reason?: string;
      };
      if (
        body.status !== 'active' &&
        body.status !== 'suspended' &&
        body.status !== 'archived'
      ) {
        return c.json({ error: 'status 必须为 active / suspended / archived' }, 400);
      }
      const updated = await idp.setOpsWorkspaceStatus(principal, {
        workspaceId,
        status: body.status,
        reason: body.reason,
      });

      if (body.status !== 'active') {
        disconnectWorkspaceSockets(
          workspaceId,
          body.status === 'suspended' ? 'Workspace suspended by platform ops' : 'Workspace archived'
        );
      }

      await kernel.audit
        .record({
          workspaceId: 'system',
          actorId: principal.id,
          actorType: 'user',
          action: 'ops.workspace.status_updated',
          resource: workspaceId,
          decision: 'allow',
          metadata: {
            targetWorkspaceId: workspaceId,
            targetSlug: updated.slug,
            status: updated.status,
            reason: updated.suspendedReason ?? null,
          },
        })
        .catch(() => {});

      return c.json({ ok: true, workspace: updated });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.patch('/api/ops/workspaces/:id/quota', async (c) => {
    try {
      const principal = await assertPlatformOpsAdmin(c, '调整组织租户配额');
      const idp = kernel.getIdentityProvider();
      if (!idp.setOpsWorkspaceMemberQuota) {
        return c.json({ error: '当前认证模式不支持多租户配额管理' }, 400);
      }
      const workspaceId = c.req.param('id');
      const body = (await c.req.json().catch(() => ({}))) as {
        maxMembers?: number | null;
        maxStorageMb?: number | null;
      };

      let updatedWorkspace = null;
      if (body.maxMembers !== undefined) {
        updatedWorkspace = await idp.setOpsWorkspaceMemberQuota(principal, {
          workspaceId,
          maxMembersOverride: body.maxMembers,
        });
      }
      let storageQuota = null;
      if (body.maxStorageMb !== undefined) {
        storageQuota = await kernel.storage.setWorkspaceStorageQuotaMb(
          workspaceId,
          body.maxStorageMb,
          principal.username || principal.id
        );
      }

      const [usage, wsList] = await Promise.all([
        kernel.storage.getWorkspaceStorageUsage(workspaceId),
        updatedWorkspace
          ? Promise.resolve({ items: [updatedWorkspace] })
          : idp.listOpsWorkspaces
            ? idp.listOpsWorkspaces({ q: workspaceId, limit: 10, offset: 0 })
            : Promise.resolve({ items: [] }),
      ]);
      const ws = updatedWorkspace ?? wsList.items.find((w) => w.id === workspaceId) ?? null;

      await kernel.audit
        .record({
          workspaceId: 'system',
          actorId: principal.id,
          actorType: 'user',
          action: 'ops.workspace.quota_updated',
          resource: workspaceId,
          decision: 'allow',
          metadata: {
            targetWorkspaceId: workspaceId,
            maxMembersOverride: ws?.maxMembersOverride ?? null,
            maxStorageMbOverride: storageQuota?.maxStorageMbOverride ?? undefined,
          },
        })
        .catch(() => {});

      return c.json({
        ok: true,
        workspace: ws,
        storage: {
          usedBytes: usage.usedBytes,
          fileCount: usage.fileCount,
          limitBytes: usage.limitBytes,
          effectiveMaxStorageMb: Math.round(usage.limitBytes / (1024 * 1024)),
          maxStorageMbOverride: storageQuota?.maxStorageMbOverride ?? null,
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 3. Users & Session Lifecycle Controls ====================

  app.get('/api/ops/users', async (c) => {
    try {
      await assertPlatformOpsAdmin(c, '查看平台用户列表');
      const idp = kernel.getIdentityProvider();
      if (!idp.listOpsUsers) {
        return c.json({ ok: true, items: [], total: 0 });
      }
      const q = c.req.query('q')?.trim() || undefined;
      const statusRaw = c.req.query('status')?.trim() || 'all';
      const status = statusRaw === 'active' || statusRaw === 'disabled' ? statusRaw : 'all';
      const typeRaw = c.req.query('type')?.trim() || 'all';
      const type =
        typeRaw === 'regular' || typeRaw === 'guest' || typeRaw === 'admin' ? typeRaw : 'all';
      const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 50) || 50));
      const offset = Math.max(0, Number(c.req.query('offset') ?? 0) || 0);

      const res = await idp.listOpsUsers({ q, status, type, limit, offset });
      return c.json({ ok: true, items: res.items, total: res.total });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.patch('/api/ops/users/:id/status', async (c) => {
    try {
      const principal = await assertPlatformOpsAdmin(c, '启停用户账号');
      const idp = kernel.getIdentityProvider();
      if (!idp.setOpsUserStatus) {
        return c.json({ error: '当前认证模式不支持账号启停' }, 400);
      }
      const userId = c.req.param('id');
      const body = (await c.req.json().catch(() => ({}))) as {
        status?: 'active' | 'disabled';
        reason?: string;
      };
      if (body.status !== 'active' && body.status !== 'disabled') {
        return c.json({ error: 'status 必须为 active 或 disabled' }, 400);
      }
      const res = await idp.setOpsUserStatus(principal, {
        userId,
        status: body.status,
        reason: body.reason,
      });

      if (body.status === 'disabled') {
        disconnectUserSockets(userId, 'Account disabled by platform ops');
      }

      await kernel.audit
        .record({
          workspaceId: 'system',
          actorId: principal.id,
          actorType: 'user',
          action: 'ops.user.status_updated',
          resource: userId,
          decision: 'allow',
          metadata: {
            targetUserId: userId,
            targetUsername: res.user.username,
            status: res.user.status,
            revokedSessionCount: res.revokedSessionCount,
            reason: body.reason ? String(body.reason).slice(0, 200) : null,
          },
        })
        .catch(() => {});

      return c.json({ ok: true, ...res });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/ops/users/:id/revoke-sessions', async (c) => {
    try {
      const principal = await assertPlatformOpsAdmin(c, '撤销用户在线会话');
      const idp = kernel.getIdentityProvider();
      if (!idp.revokeOpsUserSessions) {
        return c.json({ error: '当前认证模式不支持会话撤销' }, 400);
      }
      const userId = c.req.param('id');
      const res = await idp.revokeOpsUserSessions(principal, { userId });
      disconnectUserSockets(userId, 'Session revoked by platform ops');

      await kernel.audit
        .record({
          workspaceId: 'system',
          actorId: principal.id,
          actorType: 'user',
          action: 'ops.user.sessions_revoked',
          resource: userId,
          decision: 'allow',
          metadata: {
            targetUserId: userId,
            targetUsername: res.username,
            revokedSessionCount: res.revokedSessionCount,
          },
        })
        .catch(() => {});

      return c.json({ ok: true, ...res });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 4. Maintenance & Audit Chain ====================

  app.post('/api/ops/guests/prune', async (c) => {
    try {
      const principal = await assertPlatformOpsAdmin(c, '清理过期游客账号');
      const idp = kernel.getIdentityProvider();
      if (!idp.pruneStaleGuestsOps) {
        return c.json({ ok: true, removedCount: 0 });
      }
      const res = await idp.pruneStaleGuestsOps(principal);
      await kernel.audit
        .record({
          workspaceId: 'system',
          actorId: principal.id,
          actorType: 'user',
          action: 'ops.guests.pruned',
          resource: 'guests',
          decision: 'allow',
          metadata: { removedCount: res.removedCount },
        })
        .catch(() => {});
      return c.json({ ok: true, removedCount: res.removedCount });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 5. Platform Federation Governance ====================

  app.get('/api/ops/federation', async (c) => {
    try {
      await assertPlatformOpsAdmin(c, '查看平台星云联邦互联策略');
      const identity = await kernel.getInstanceIdentity();
      return c.json({
        ok: true,
        federation: {
          publicDomain: identity.publicDomain,
          instanceFingerprint: identity.instanceFingerprint,
          federationEnabled: identity.federationEnabled,
          allowlistDomains: identity.allowlistDomains,
          denylistDomains: identity.denylistDomains,
          updatedAt: identity.updatedAt,
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.put('/api/ops/federation', async (c) => {
    try {
      const principal = await assertPlatformOpsAdmin(c, '修改平台星云联邦互联策略');
      const body = (await c.req.json().catch(() => ({}))) as {
        publicDomain?: string;
        federationEnabled?: boolean;
        allowlistDomains?: string[];
        denylistDomains?: string[];
      };
      const updated = await kernel.updateInstanceIdentity(body, principal);
      return c.json({
        ok: true,
        federation: {
          publicDomain: updated.publicDomain,
          instanceFingerprint: updated.instanceFingerprint,
          federationEnabled: updated.federationEnabled,
          allowlistDomains: updated.allowlistDomains,
          denylistDomains: updated.denylistDomains,
          updatedAt: updated.updatedAt,
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/ops/audit', async (c) => {
    try {
      await assertPlatformOpsAdmin(c, '查看平台审计链');
      const limit = Math.min(300, Math.max(1, Number(c.req.query('limit') ?? 100) || 100));
      const actionPrefix = c.req.query('action')?.trim() || '';
      const decision = c.req.query('decision')?.trim() || 'all';
      const workspaceId = c.req.query('workspaceId')?.trim() || '';

      const all = kernel.audit.allChronological();
      const filtered = all.filter((entry) => {
        if (!isPlatformScopedAuditEntry(entry)) return false;
        if (actionPrefix && !entry.action.startsWith(actionPrefix)) return false;
        if ((decision === 'allow' || decision === 'deny') && entry.decision !== decision) {
          return false;
        }
        if (workspaceId && entry.workspaceId !== workspaceId) return false;
        return true;
      });
      const entries = filtered
        .slice(-limit)
        .reverse()
        .map((e) => ({
          id: e.id,
          timestamp: e.timestamp,
          workspaceId: e.workspaceId,
          actorId: e.actorId,
          actorType: e.actorType,
          pluginId: e.pluginId ?? null,
          action: e.action,
          resource: e.resource ?? null,
          decision: e.decision,
          reason: e.reason ?? null,
          metadata: sanitizeOpsAuditMetadata(e.metadata),
          hash: e.hash,
        }));

      return c.json({
        ok: true,
        total: filtered.length,
        entries,
        chainVerification: kernel.audit.verifyChain(),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
