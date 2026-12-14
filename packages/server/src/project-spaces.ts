import { randomBytes, randomUUID } from 'node:crypto';
import type { Context, Hono } from 'hono';
import type { Principal } from '@nebulaloom/protocol';
import type { NebulaLoomKernel } from '@nebulaloom/kernel';
import type { ModelGateway } from '@nebulaloom/harness';
import type { FederationS2sHandle } from './federation-connect.js';

export type ProjectRole = 'owner' | 'manager' | 'collaborator' | 'viewer';
export type ProjectExternalPolicy = 'open' | 'allowlist' | 'closed';
export type ProjectResourceType = 'doc' | 'task' | 'meeting';
export type ProjectAiResourceScope = 'chat' | 'docs' | 'tasks' | 'meetings';
export type ProjectRetentionPolicy = 'standard' | 'retain_audit' | 'purge_external_cache';

export interface ProjectAiPolicy {
  enabled: boolean;
  allowExternalMembers: boolean;
  allowedResourceTypes: ProjectAiResourceScope[];
}

export interface ProjectSpaceDeps {
  kernel: NebulaLoomKernel;
  modelGateway: ModelGateway;
  federationS2s: FederationS2sHandle;
  requirePrincipal: (
    c: Context,
    opts?: { allowMustChangePassword?: boolean }
  ) => Promise<Principal>;
  handleError: (c: Context, err: unknown) => Response;
}

interface ProjectRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  host_domain: string;
  origin_site_id?: string | null;
  name: string;
  description: string;
  status: string;
  invite_code: string;
  external_join_policy: string;
  allowlist_domains_json: string;
  channel_id: string | null;
  ai_policy_json: string;
  policy_revision?: number | string | null;
  expires_at?: string | Date | null;
  retention_policy?: string | null;
  created_by: string;
  created_by_name: string;
  archived_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

interface ProjectMemberRow extends Record<string, unknown> {
  project_id: string;
  user_id: string;
  role: string;
  member_kind: string;
  display_name: string;
  handle: string;
  home_server: string;
  status: string;
  joined_at: string | Date;
  removed_at: string | Date | null;
  removed_by: string | null;
}

interface ProjectResourceRow extends Record<string, unknown> {
  id: string;
  project_id: string;
  resource_type: string;
  resource_id: string;
  title: string;
  access_level: string;
  meta_json: string;
  linked_by: string;
  linked_by_name: string;
  linked_at: string | Date;
  revoked: boolean;
  revoked_at: string | Date | null;
}

interface JoinedRemoteProjectRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  remote_domain: string;
  remote_project_id: string;
  remote_workspace_id: string;
  remote_project_name: string;
  host_project_uri: string;
  role: string;
  status: string;
  joined_at: string | Date;
  updated_at: string | Date;
}

interface ProjectDocGrantRow extends Record<string, unknown> {
  project_id: string;
  doc_id: string;
  user_id: string;
  access_level: string;
  had_prior_grant: boolean;
  active: boolean;
}

const DEFAULT_AI_POLICY: ProjectAiPolicy = {
  enabled: true,
  allowExternalMembers: true,
  allowedResourceTypes: ['chat', 'docs', 'tasks', 'meetings'],
};

function toIso(val: string | Date | null | undefined): string | null {
  if (!val) return null;
  return typeof val === 'string' ? val : val.toISOString();
}

function generateProjectInviteCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += chars[bytes[i]! % chars.length];
    if (i === 3) out += '-';
  }
  return `PRJ-${out}`;
}

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function normalizeAiPolicy(raw: unknown): ProjectAiPolicy {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Partial<ProjectAiPolicy>;
  const allowed: ProjectAiResourceScope[] = Array.isArray(obj.allowedResourceTypes)
    ? Array.from(
        new Set(
          obj.allowedResourceTypes.filter(
            (x): x is ProjectAiResourceScope =>
              x === 'chat' || x === 'docs' || x === 'tasks' || x === 'meetings'
          )
        )
      )
    : [...DEFAULT_AI_POLICY.allowedResourceTypes];
  return {
    enabled: obj.enabled !== undefined ? Boolean(obj.enabled) : DEFAULT_AI_POLICY.enabled,
    allowExternalMembers:
      obj.allowExternalMembers !== undefined
        ? Boolean(obj.allowExternalMembers)
        : DEFAULT_AI_POLICY.allowExternalMembers,
    allowedResourceTypes: allowed,
  };
}

function normalizePolicyMode(raw: unknown): ProjectExternalPolicy {
  const s = String(raw ?? 'open').trim().toLowerCase();
  if (s === 'allowlist' || s === 'closed') return s;
  return 'open';
}

function normalizeRole(raw: unknown): ProjectRole {
  const s = String(raw ?? 'collaborator').trim().toLowerCase();
  if (s === 'owner' || s === 'manager' || s === 'viewer') return s;
  return 'collaborator';
}

function normalizeRetentionPolicy(raw: unknown): ProjectRetentionPolicy {
  if (raw === 'retain_audit' || raw === 'purge_external_cache') return raw;
  return 'standard';
}

function canManageProject(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'manager';
}

function canEditProjectResources(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'manager' || role === 'collaborator';
}

/**
 * Parses universal local or cross-site project invitations:
 * - `PRJ-ABCD-1234`
 * - `PRJ-ABCD-1234@app.nebulaloom.com`
 * - `nl-proj://app.nebulaloom.com/PRJ-ABCD-1234`
 * - `https://app.nebulaloom.com/?projectInvite=PRJ-ABCD-1234`
 */
export function parseUniversalProjectInvite(
  raw: string,
  normalizeDomain: (d: string) => string
): { remoteDomain: string | null; inviteCode: string } | null {
  const cleaned = String(raw ?? '').trim();
  if (!cleaned || cleaned.length > 512) return null;

  if (/^nl-proj:\/\//i.test(cleaned)) {
    const rest = cleaned.replace(/^nl-proj:\/\//i, '');
    const slash = rest.indexOf('/');
    if (slash > 0) {
      const domain = normalizeDomain(rest.slice(0, slash));
      const code = rest.slice(slash + 1).trim().toUpperCase();
      if (domain && /^PRJ-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) {
        return { remoteDomain: domain, inviteCode: code };
      }
    }
    return null;
  }

  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const u = new URL(cleaned);
      const code = (u.searchParams.get('projectInvite') || u.searchParams.get('projectCode') || '')
        .trim()
        .toUpperCase();
      if (/^PRJ-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) {
        return { remoteDomain: normalizeDomain(u.host), inviteCode: code };
      }
    } catch {
      // ignore
    }
    return null;
  }

  const atIdx = cleaned.indexOf('@');
  if (atIdx > 0 && !cleaned.includes(' ')) {
    const code = cleaned.slice(0, atIdx).trim().toUpperCase();
    const domain = normalizeDomain(cleaned.slice(atIdx + 1));
    if (domain && /^PRJ-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) {
      return { remoteDomain: domain, inviteCode: code };
    }
    return null;
  }

  const upper = cleaned.toUpperCase();
  if (/^PRJ-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(upper)) {
    return { remoteDomain: null, inviteCode: upper };
  }
  return null;
}

/**
 * NebulaLoom v2.0.0 — Cross-Site Project Spaces
 *
 * Allows independent teams on separate NebulaLoom servers (or separate workspaces on the
 * same cloud) to collaborate inside a unified Project Space (chat, docs, tasks, meetings,
 * and strictly project-scoped AI assistant) with atomic revocation and zero internal org leakage.
 */
export async function registerProjectSpaceRoutes(
  app: Hono,
  deps: ProjectSpaceDeps
): Promise<void> {
  const { kernel, modelGateway, federationS2s, requirePrincipal, handleError } = deps;
  const { normalizeDomain, buildRemoteBaseUrl, verifyInboundSignedRequest, sendSignedS2sPost } =
    federationS2s;
  const db = kernel.db.backend;

  // Idempotent schema initialization (compatible with both PostgreSQL 16 and PGlite)
  await db.coreExec(`
    CREATE TABLE IF NOT EXISTS core_projects (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      host_domain TEXT NOT NULL DEFAULT '',
      origin_site_id TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      invite_code TEXT NOT NULL UNIQUE,
      external_join_policy TEXT NOT NULL DEFAULT 'open',
      allowlist_domains_json TEXT NOT NULL DEFAULT '[]',
      channel_id TEXT,
      ai_policy_json TEXT NOT NULL DEFAULT '{"enabled":true,"allowExternalMembers":true,"allowedResourceTypes":["chat","docs","tasks","meetings"]}',
      policy_revision INTEGER NOT NULL DEFAULT 1,
      expires_at TIMESTAMPTZ,
      retention_policy TEXT NOT NULL DEFAULT 'standard',
      created_by TEXT NOT NULL,
      created_by_name TEXT NOT NULL DEFAULT '',
      archived_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE core_projects ADD COLUMN IF NOT EXISTS origin_site_id TEXT NOT NULL DEFAULT '';
    ALTER TABLE core_projects ADD COLUMN IF NOT EXISTS policy_revision INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE core_projects ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
    ALTER TABLE core_projects ADD COLUMN IF NOT EXISTS retention_policy TEXT NOT NULL DEFAULT 'standard';
    CREATE INDEX IF NOT EXISTS idx_core_projects_ws ON core_projects (workspace_id, status);

    CREATE TABLE IF NOT EXISTS core_project_members (
      project_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'collaborator',
      member_kind TEXT NOT NULL DEFAULT 'local',
      display_name TEXT NOT NULL DEFAULT '',
      handle TEXT NOT NULL DEFAULT '',
      home_server TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      removed_at TIMESTAMPTZ,
      removed_by TEXT,
      PRIMARY KEY (project_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_core_project_members_user ON core_project_members (user_id, status);

    CREATE TABLE IF NOT EXISTS core_project_resources (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      access_level TEXT NOT NULL DEFAULT 'edit',
      meta_json TEXT NOT NULL DEFAULT '{}',
      linked_by TEXT NOT NULL,
      linked_by_name TEXT NOT NULL DEFAULT '',
      linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      revoked BOOLEAN NOT NULL DEFAULT FALSE,
      revoked_at TIMESTAMPTZ,
      UNIQUE (project_id, resource_type, resource_id)
    );
    CREATE INDEX IF NOT EXISTS idx_core_project_resources_proj ON core_project_resources (project_id, revoked);

    CREATE TABLE IF NOT EXISTS core_project_joined_remotes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      remote_domain TEXT NOT NULL,
      remote_project_id TEXT NOT NULL,
      remote_workspace_id TEXT NOT NULL,
      remote_project_name TEXT NOT NULL,
      host_project_uri TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'collaborator',
      status TEXT NOT NULL DEFAULT 'active',
      joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, remote_domain, remote_project_id)
    );
    CREATE INDEX IF NOT EXISTS idx_core_project_joined_remotes_user ON core_project_joined_remotes (user_id, status);

    CREATE TABLE IF NOT EXISTS core_project_doc_grants (
      project_id TEXT NOT NULL,
      doc_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      access_level TEXT NOT NULL DEFAULT 'view',
      had_prior_grant BOOLEAN NOT NULL DEFAULT FALSE,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (project_id, doc_id, user_id)
    );
  `);

  const makeSystemAdminPrincipal = (workspaceId: string, actor?: Principal): Principal => ({
    id: actor?.id || 'system_project_engine',
    workspaceId,
    type: 'user',
    username: actor?.username || 'system',
    displayName: actor?.displayName || 'Project Space',
    roles: ['owner'],
    permissions: ['*'],
    isServerAdmin: true,
  });

  const getLocalDomain = async (): Promise<string> => {
    const id = await kernel.getInstanceIdentity();
    return normalizeDomain(id.publicDomain || '');
  };

  const getLocalOriginSiteId = async (): Promise<string> => {
    const id = await kernel.getInstanceIdentity();
    return String(id.instanceFingerprint || '');
  };

  const isProjectExpired = (p: ProjectRow): boolean => {
    if (!p.expires_at) return false;
    const ms = p.expires_at instanceof Date ? p.expires_at.getTime() : Date.parse(String(p.expires_at));
    return Number.isFinite(ms) && ms <= Date.now();
  };

  const bumpProjectPolicyRevision = async (projectId: string, reason: string): Promise<number> => {
    const [row] = await db.coreQuery<{ policy_revision: number | string; workspace_id: string }>(
      `UPDATE core_projects
       SET policy_revision = COALESCE(policy_revision, 1) + 1, updated_at = NOW()
       WHERE id = $1
       RETURNING policy_revision, workspace_id`,
      [projectId]
    );
    const rev = Number(row?.policy_revision ?? 1);
    if (row) {
      await Promise.resolve(
        kernel.eventBus.publish({
          topic: 'project.policy_updated',
          pluginId: 'core.projects',
          workspaceId: row.workspace_id,
          payload: {
            projectId,
            policyRevision: rev,
            reason,
          },
          timestamp: new Date().toISOString(),
        })
      ).catch(() => {});
    }
    return rev;
  };

  const formatProjectSummary = (
    p: ProjectRow,
    myRole: ProjectRole,
    counts: { memberCount: number; externalCount: number; docCount: number; taskCount: number; meetingCount: number },
    localDomain: string,
    fallbackOriginSiteId = ''
  ) => {
    const hostDomain = normalizeDomain(p.host_domain || localDomain);
    const originSiteId = String(p.origin_site_id || fallbackOriginSiteId || '');
    const expired = isProjectExpired(p);
    const policyRevision = Number(p.policy_revision ?? 1) || 1;
    const retentionPolicy = normalizeRetentionPolicy(p.retention_policy);
    const allowlist = parseJsonSafe<string[]>(p.allowlist_domains_json, []);
    const aiPolicy = normalizeAiPolicy(parseJsonSafe(p.ai_policy_json, DEFAULT_AI_POLICY));
    const showInvite = canManageProject(myRole) && p.status === 'active' && !expired;
    const inviteLink =
      showInvite && hostDomain
        ? `${buildRemoteBaseUrl(hostDomain)}/?projectInvite=${encodeURIComponent(p.invite_code)}`
        : showInvite
          ? p.invite_code
          : null;
    const portableInvite =
      showInvite && hostDomain ? `nl-proj://${hostDomain}/${p.invite_code}` : showInvite ? p.invite_code : null;
    return {
      id: p.id,
      projectId: p.id,
      workspaceId: p.workspace_id,
      ownerWorkspaceId: p.workspace_id,
      hostDomain,
      originSiteId,
      hostProjectUri: `nl-project://${hostDomain || 'local'}/${p.id}`,
      name: p.name,
      description: p.description,
      status: p.status === 'archived' ? ('archived' as const) : ('active' as const),
      expired,
      expiresAt: toIso(p.expires_at),
      policyRevision,
      retentionPolicy,
      myRole,
      canManage: canManageProject(myRole),
      canEditResources: canEditProjectResources(myRole) && p.status === 'active' && !expired,
      channelId: p.channel_id,
      externalJoinPolicy: normalizePolicyMode(p.external_join_policy),
      allowlistDomains: allowlist,
      aiPolicy,
      inviteCode: showInvite ? p.invite_code : null,
      inviteLink,
      portableInvite,
      counts,
      createdBy: p.created_by,
      createdByName: p.created_by_name,
      archivedAt: toIso(p.archived_at),
      createdAt: toIso(p.created_at)!,
      updatedAt: toIso(p.updated_at)!,
    };
  };

  const formatMember = (m: ProjectMemberRow) => ({
    userId: m.user_id,
    role: normalizeRole(m.role),
    memberKind: m.member_kind === 'external_federated' ? ('external_federated' as const) : ('local' as const),
    displayName: m.display_name || m.user_id,
    handle: m.handle || '',
    homeServer: m.home_server || '',
    status: m.status,
    joinedAt: toIso(m.joined_at)!,
  });

  const formatResource = (r: ProjectResourceRow, project?: ProjectRow, fallbackOriginSiteId = '') => ({
    id: r.id,
    projectId: r.project_id,
    originSiteId: project ? String(project.origin_site_id || fallbackOriginSiteId || '') : fallbackOriginSiteId,
    ownerWorkspaceId: project?.workspace_id ?? '',
    policyRevision: project ? Number(project.policy_revision ?? 1) || 1 : 1,
    expiresAt: project ? toIso(project.expires_at) : null,
    resourceType: r.resource_type as ProjectResourceType,
    resourceId: r.resource_id,
    title: r.title,
    accessLevel: r.access_level === 'edit' ? ('edit' as const) : ('read' as const),
    meta: parseJsonSafe<Record<string, unknown>>(r.meta_json, {}),
    linkedBy: r.linked_by,
    linkedByName: r.linked_by_name,
    linkedAt: toIso(r.linked_at)!,
  });

  const loadProjectAndMembership = async (
    projectId: string,
    principal: Principal
  ): Promise<{ project: ProjectRow; member: ProjectMemberRow }> => {
    const [project] = await db.coreQuery<ProjectRow>(
      `SELECT * FROM core_projects WHERE id = $1 LIMIT 1`,
      [projectId]
    );
    if (!project) {
      const err = new Error('项目空间不存在');
      err.name = 'NotFoundError';
      throw err;
    }
    if (project.workspace_id !== principal.workspaceId) {
      const err = new Error('该项目空间属于其他团队工作空间');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    const [member] = await db.coreQuery<ProjectMemberRow>(
      `SELECT * FROM core_project_members WHERE project_id = $1 AND user_id = $2 AND status = 'active' LIMIT 1`,
      [projectId, principal.id]
    );
    if (!member) {
      const err = new Error('你不是该项目的活跃成员，或访问权限已被收回');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    return { project, member };
  };

  /** Syncs a single doc grant to a single project member, recording prior non-project grants so revocation never deletes independent grants */
  const grantDocToProjectMember = async (
    project: ProjectRow,
    docId: string,
    accessLevel: 'read' | 'edit',
    member: Pick<ProjectMemberRow, 'user_id' | 'display_name' | 'handle' | 'role'>,
    actor?: Principal
  ): Promise<void> => {
    const effectiveLevel: 'view' | 'edit' =
      accessLevel === 'edit' && member.role !== 'viewer' ? 'edit' : 'view';
    const sys = makeSystemAdminPrincipal(project.workspace_id, actor);
    try {
      // Check if an independent doc_permission already existed BEFORE this project granted it
      const existingLedger = await db.coreQuery<ProjectDocGrantRow>(
        `SELECT * FROM core_project_doc_grants WHERE project_id = $1 AND doc_id = $2 AND user_id = $3 LIMIT 1`,
        [project.id, docId, member.user_id]
      );
      let hadPriorGrant = existingLedger[0]?.had_prior_grant ?? false;
      if (existingLedger.length === 0) {
        const shareSettings = await kernel
          .invokeAction<{ members?: Array<{ principalId: string }> }>(
            'official.docs',
            'get_share_settings',
            { docId },
            sys
          )
          .catch(() => ({ members: [] }));
        const alreadyInDocPerms = Boolean(
          shareSettings.members?.some((m) => m.principalId === member.user_id)
        );
        // If already in doc_permissions, check if it came from ANOTHER active project
        if (alreadyInDocPerms) {
          const otherProj = await db.coreQuery<{ project_id: string }>(
            `SELECT project_id FROM core_project_doc_grants
             WHERE doc_id = $1 AND user_id = $2 AND project_id <> $3 AND active = TRUE LIMIT 1`,
            [docId, member.user_id, project.id]
          );
          hadPriorGrant = otherProj.length === 0;
        }
      }

      await kernel.invokeAction(
        'official.docs',
        'upsert_doc_collaborator',
        {
          docId,
          principalId: member.user_id,
          displayName: member.display_name || member.user_id,
          username: member.handle || member.user_id,
          accessLevel: effectiveLevel,
        },
        sys
      );

      await db.coreQuery(
        `INSERT INTO core_project_doc_grants (project_id, doc_id, user_id, access_level, had_prior_grant, active, updated_at)
         VALUES ($1, $2, $3, $4, $5, TRUE, NOW())
         ON CONFLICT (project_id, doc_id, user_id) DO UPDATE
         SET access_level = EXCLUDED.access_level, active = TRUE, updated_at = NOW()`,
        [project.id, docId, member.user_id, effectiveLevel, hadPriorGrant]
      );
    } catch {
      // Ignore if docs plugin disabled or doc deleted
    }
  };

  /** Atomically revokes a project-scoped doc grant for a user WITHOUT removing independent doc permissions or other active projects' grants */
  const revokeDocFromProjectMember = async (
    project: ProjectRow,
    docId: string,
    userId: string,
    actor?: Principal
  ): Promise<void> => {
    const [ledger] = await db.coreQuery<ProjectDocGrantRow>(
      `UPDATE core_project_doc_grants SET active = FALSE, updated_at = NOW()
       WHERE project_id = $1 AND doc_id = $2 AND user_id = $3 AND active = TRUE
       RETURNING *`,
      [project.id, docId, userId]
    );
    if (!ledger || ledger.had_prior_grant) return;

    // Preserve access if user still belongs to another active project linking this exact doc
    const otherActive = await db.coreQuery<{ project_id: string }>(
      `SELECT g.project_id FROM core_project_doc_grants g
       JOIN core_projects p ON p.id = g.project_id
       WHERE g.doc_id = $1 AND g.user_id = $2 AND g.project_id <> $3
         AND g.active = TRUE AND p.status = 'active'
       LIMIT 1`,
      [docId, userId, project.id]
    );
    if (otherActive.length > 0) return;

    const sys = makeSystemAdminPrincipal(project.workspace_id, actor);
    await kernel
      .invokeAction(
        'official.docs',
        'remove_doc_collaborator',
        { docId, principalId: userId },
        sys
      )
      .catch(() => {});
  };

  /** Syncs all active project docs to a member (called when member joins or changes role) */
  const syncAllProjectDocsToMember = async (
    project: ProjectRow,
    member: Pick<ProjectMemberRow, 'user_id' | 'display_name' | 'handle' | 'role'>,
    actor?: Principal
  ): Promise<void> => {
    const docs = await db.coreQuery<ProjectResourceRow>(
      `SELECT * FROM core_project_resources
       WHERE project_id = $1 AND resource_type = 'doc' AND revoked = FALSE`,
      [project.id]
    );
    for (const d of docs) {
      await grantDocToProjectMember(
        project,
        d.resource_id,
        d.access_level === 'edit' ? 'edit' : 'read',
        member,
        actor
      );
    }
  };

  /** Atomic member exit/removal cleanup: revokes project channel, project doc grants, and orphan external sessions */
  const revokeMemberFromProjectAtomically = async (
    project: ProjectRow,
    member: ProjectMemberRow,
    nextStatus: 'removed' | 'left',
    actor?: Principal
  ): Promise<{ revokedDocs: number; revokedSessions: number }> => {
    await db.coreQuery(
      `UPDATE core_project_members
       SET status = $1, removed_at = NOW(), removed_by = $2
       WHERE project_id = $3 AND user_id = $4`,
      [nextStatus, actor?.id ?? member.user_id, project.id, member.user_id]
    );

    const sys = makeSystemAdminPrincipal(project.workspace_id, actor);

    // 1. Remove from dedicated project chat channel
    if (project.channel_id) {
      await kernel
        .invokeAction(
          'official.im',
          'remove_member',
          { channelId: project.channel_id, memberId: member.user_id },
          sys
        )
        .catch(() => {});
    }

    // 2. Atomically revoke all project-scoped doc permissions (never touching independent grants)
    const activeGrants = await db.coreQuery<ProjectDocGrantRow>(
      `SELECT * FROM core_project_doc_grants
       WHERE project_id = $1 AND user_id = $2 AND active = TRUE`,
      [project.id, member.user_id]
    );
    for (const g of activeGrants) {
      await revokeDocFromProjectMember(project, g.doc_id, member.user_id, actor);
    }

    // 3. If external federated member has NO other active project on this workspace, revoke their host sessions!
    let revokedSessions = 0;
    if (member.member_kind === 'external_federated') {
      const otherProjects = await db.coreQuery<{ project_id: string }>(
        `SELECT m.project_id FROM core_project_members m
         JOIN core_projects p ON p.id = m.project_id
         WHERE m.user_id = $1 AND m.status = 'active' AND p.status = 'active' AND p.workspace_id = $2
         LIMIT 1`,
        [member.user_id, project.workspace_id]
      );
      if (otherProjects.length === 0) {
        const idp = kernel.getIdentityProvider();
        if (idp.revokeFederatedExternalMembership) {
          const rev = await idp.revokeFederatedExternalMembership({
            workspaceId: project.workspace_id,
            userId: member.user_id,
          });
          revokedSessions = rev.revokedSessions;
        }
      }
    }

    return { revokedDocs: activeGrants.length, revokedSessions };
  };

  // v2.7.0 Full-lifecycle offboarding cascade: when an org user is disabled or deleted,
  // automatically revoke active project memberships, doc grants, IM channels, and federated sessions.
  const cascadeOffboardUsers = async (
    targetUserIds: string[],
    workspaceId?: string,
    reason = 'org.offboarding'
  ): Promise<void> => {
    if (targetUserIds.length === 0) return;
    const rows = workspaceId
      ? await db.coreQuery<ProjectMemberRow>(
          `SELECT m.* FROM core_project_members m
           JOIN core_projects p ON p.id = m.project_id
           WHERE m.user_id = ANY($1::text[]) AND m.status = 'active' AND p.workspace_id = $2`,
          [targetUserIds, workspaceId]
        )
      : await db.coreQuery<ProjectMemberRow>(
          `SELECT * FROM core_project_members
           WHERE user_id = ANY($1::text[]) AND status = 'active'`,
          [targetUserIds]
        );
    for (const member of rows) {
      const [project] = await db.coreQuery<ProjectRow>(
        `SELECT * FROM core_projects WHERE id = $1 LIMIT 1`,
        [member.project_id]
      );
      if (!project) continue;
      const sysActor = makeSystemAdminPrincipal(project.workspace_id);
      const cleanup = await revokeMemberFromProjectAtomically(project, member, 'removed', sysActor);
      const policyRevision = await bumpProjectPolicyRevision(project.id, reason);
      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: 'system_offboarding_cascade',
          actorType: 'system',
          action: 'project.member.offboarded_cascade',
          resource: project.id,
          decision: 'allow',
          metadata: {
            targetUserId: member.user_id,
            reason,
            policyRevision,
            revokedDocs: cleanup.revokedDocs,
            revokedSessions: cleanup.revokedSessions,
          },
        })
        .catch(() => {});
    }
  };

  kernel.eventBus.subscribe((event) => {
    if (event.topic !== 'org.updated') return;
    const payload = (event.payload ?? {}) as {
      entity?: string;
      action?: string;
      status?: string;
      id?: string;
      userId?: string;
      userIds?: string[];
      workspaceId?: string;
    };
    if (payload.entity && payload.entity !== 'user') return;
    const isOffboarding =
      payload.action === 'delete' ||
      payload.action === 'delete_user' ||
      payload.status === 'disabled';
    if (!isOffboarding) return;
    const targetIds = Array.from(
      new Set(
        [
          ...(payload.id ? [String(payload.id)] : []),
          ...(payload.userId ? [String(payload.userId)] : []),
          ...(Array.isArray(payload.userIds) ? payload.userIds.map(String) : []),
        ].filter(Boolean)
      )
    );
    if (targetIds.length === 0) return;
    void cascadeOffboardUsers(
      targetIds,
      payload.workspaceId || event.workspaceId,
      payload.action || 'user.offboarded'
    ).catch((err) => console.error('[project-spaces] offboarding cascade error:', err));
  });

  const loadCountsForProjects = async (projectIds: string[]) => {
    const map = new Map<
      string,
      { memberCount: number; externalCount: number; docCount: number; taskCount: number; meetingCount: number }
    >();
    for (const id of projectIds) {
      map.set(id, { memberCount: 0, externalCount: 0, docCount: 0, taskCount: 0, meetingCount: 0 });
    }
    if (projectIds.length === 0) return map;

    const members = await db.coreQuery<{ project_id: string; member_kind: string; cnt: string }>(
      `SELECT project_id, member_kind, COUNT(*)::text AS cnt
       FROM core_project_members
       WHERE status = 'active' AND project_id = ANY($1::text[])
       GROUP BY project_id, member_kind`,
      [projectIds]
    );
    for (const r of members) {
      const entry = map.get(r.project_id);
      if (!entry) continue;
      const n = Number(r.cnt) || 0;
      entry.memberCount += n;
      if (r.member_kind === 'external_federated') entry.externalCount += n;
    }

    const resources = await db.coreQuery<{ project_id: string; resource_type: string; cnt: string }>(
      `SELECT project_id, resource_type, COUNT(*)::text AS cnt
       FROM core_project_resources
       WHERE revoked = FALSE AND project_id = ANY($1::text[])
       GROUP BY project_id, resource_type`,
      [projectIds]
    );
    for (const r of resources) {
      const entry = map.get(r.project_id);
      if (!entry) continue;
      const n = Number(r.cnt) || 0;
      if (r.resource_type === 'doc') entry.docCount += n;
      else if (r.resource_type === 'task') entry.taskCount += n;
      else if (r.resource_type === 'meeting') entry.meetingCount += n;
    }
    return map;
  };

  // ==================== 1. List & Create Projects ====================

  app.get('/api/projects', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const [localDomain, originSiteId] = await Promise.all([getLocalDomain(), getLocalOriginSiteId()]);
      const statusFilter = (c.req.query('status') || 'all').trim().toLowerCase();

      const memberRows = await db.coreQuery<ProjectMemberRow & { ws_id: string }>(
        `SELECT m.*, p.workspace_id AS ws_id
         FROM core_project_members m
         JOIN core_projects p ON p.id = m.project_id
         WHERE m.user_id = $1 AND m.status = 'active' AND p.workspace_id = $2
           ${statusFilter === 'active' ? "AND p.status = 'active'" : statusFilter === 'archived' ? "AND p.status = 'archived'" : ''}
         ORDER BY p.updated_at DESC`,
        [principal.id, principal.workspaceId]
      );
      const projIds = memberRows.map((m) => m.project_id);
      const projMap = new Map<string, ProjectRow>();
      if (projIds.length > 0) {
        const projs = await db.coreQuery<ProjectRow>(
          `SELECT * FROM core_projects WHERE id = ANY($1::text[])`,
          [projIds]
        );
        for (const p of projs) projMap.set(p.id, p);
      }
      const countsMap = await loadCountsForProjects(projIds);
      const projects = memberRows
        .map((m) => {
          const p = projMap.get(m.project_id);
          if (!p) return null;
          return formatProjectSummary(
            p,
            normalizeRole(m.role),
            countsMap.get(p.id) ?? { memberCount: 1, externalCount: 0, docCount: 0, taskCount: 0, meetingCount: 0 },
            localDomain,
            originSiteId
          );
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));

      const remoteRows = await db.coreQuery<JoinedRemoteProjectRow>(
        `SELECT * FROM core_project_joined_remotes
         WHERE user_id = $1 AND status = 'active'
         ORDER BY updated_at DESC`,
        [principal.id]
      );
      const remoteProjects = remoteRows.map((r) => ({
        id: r.id,
        remoteDomain: r.remote_domain,
        remoteProjectId: r.remote_project_id,
        remoteWorkspaceId: r.remote_workspace_id,
        remoteProjectName: r.remote_project_name,
        hostProjectUri: r.host_project_uri,
        role: normalizeRole(r.role),
        status: r.status,
        joinedAt: toIso(r.joined_at)!,
      }));

      return c.json({
        ok: true,
        localDomain,
        projects,
        remoteProjects,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/projects', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      if (principal.isExternal) {
        const err = new Error('外部协作者不能在他人团队空间创建新项目，请回到自己的团队或站点创建');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      if (!principal.workspaceId || principal.workspaceId === '__personal__') {
        return c.json({ error: '请先创建或加入一个团队空间后再创建项目空间' }, 400);
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        name?: string;
        description?: string;
        externalJoinPolicy?: ProjectExternalPolicy;
        allowlistDomains?: string[];
        aiPolicy?: Partial<ProjectAiPolicy>;
        initialMemberIds?: string[];
        expiresAt?: string | null;
        retentionPolicy?: ProjectRetentionPolicy;
      };
      const name = String(body.name ?? '').trim();
      if (!name || name.length > 80) {
        return c.json({ error: '项目名称需为 1-80 个字符' }, 400);
      }
      const description = String(body.description ?? '').trim().slice(0, 300);
      const externalJoinPolicy = normalizePolicyMode(body.externalJoinPolicy);
      const allowlistDomains = Array.isArray(body.allowlistDomains)
        ? Array.from(new Set(body.allowlistDomains.map((d) => normalizeDomain(String(d))).filter(Boolean)))
        : [];
      const aiPolicy = normalizeAiPolicy(body.aiPolicy);
      const expiresAt = body.expiresAt ? new Date(body.expiresAt) : null;
      if (expiresAt && Number.isNaN(expiresAt.getTime())) {
        return c.json({ error: '项目到期时间格式无效' }, 400);
      }
      const retentionPolicy = normalizeRetentionPolicy(body.retentionPolicy);
      const [localDomain, originSiteId] = await Promise.all([getLocalDomain(), getLocalOriginSiteId()]);

      const projectId = `prj_${randomUUID().slice(0, 10)}`;
      const inviteCode = generateProjectInviteCode();

      // Provision a dedicated isolated IM group channel for this project
      const initialIds = Array.isArray(body.initialMemberIds)
        ? Array.from(new Set(body.initialMemberIds.map(String).filter((id) => id && id !== principal.id)))
        : [];
      let channelId: string | null = null;
      try {
        const grp = await kernel.invokeAction<{ channel?: { id: string } }>(
          'official.im',
          'create_group',
          { name: `项目 · ${name}`, memberIds: initialIds },
          makeSystemAdminPrincipal(principal.workspaceId, principal)
        );
        channelId = grp.channel?.id ?? null;
      } catch {
        channelId = null;
      }

      const [saved] = await db.coreQuery<ProjectRow>(
        `INSERT INTO core_projects
         (id, workspace_id, host_domain, origin_site_id, name, description, status, invite_code, external_join_policy, allowlist_domains_json, channel_id, ai_policy_json, policy_revision, expires_at, retention_policy, created_by, created_by_name)
         VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $8, $9, $10, $11, 1, $12, $13, $14, $15)
         RETURNING *`,
        [
          projectId,
          principal.workspaceId,
          localDomain,
          originSiteId,
          name,
          description,
          inviteCode,
          externalJoinPolicy,
          JSON.stringify(allowlistDomains),
          channelId,
          JSON.stringify(aiPolicy),
          expiresAt ? expiresAt.toISOString() : null,
          retentionPolicy,
          principal.id,
          principal.displayName || principal.username,
        ]
      );

      const ownerHandle = localDomain
        ? `@${principal.username}@${localDomain}`
        : `@${principal.username}`;
      await db.coreQuery(
        `INSERT INTO core_project_members
         (project_id, user_id, role, member_kind, display_name, handle, home_server, status)
         VALUES ($1, $2, 'owner', 'local', $3, $4, $5, 'active')`,
        [projectId, principal.id, principal.displayName || principal.username, ownerHandle, localDomain]
      );

      // Add optional initial local colleagues
      if (initialIds.length > 0) {
        const dir = kernel.getDirectoryProvider();
        for (const uid of initialIds) {
          const u = await dir.getUserById(uid).catch(() => null);
          if (!u) continue;
          const h = localDomain ? `@${u.username}@${localDomain}` : `@${u.username}`;
          await db.coreQuery(
            `INSERT INTO core_project_members
             (project_id, user_id, role, member_kind, display_name, handle, home_server, status)
             VALUES ($1, $2, 'collaborator', 'local', $3, $4, $5, 'active')
             ON CONFLICT (project_id, user_id) DO NOTHING`,
            [projectId, u.id, u.displayName || u.username, h, localDomain]
          );
        }
      }

      await kernel.audit
        .record({
          workspaceId: principal.workspaceId,
          actorId: principal.id,
          actorType: 'user',
          action: 'project.created',
          resource: projectId,
          decision: 'allow',
          metadata: { name, externalJoinPolicy, channelId },
        })
        .catch(() => {});

      const countsMap = await loadCountsForProjects([projectId]);
      return c.json(
        {
          ok: true,
          project: formatProjectSummary(
            saved!,
            'owner',
            countsMap.get(projectId) ?? { memberCount: 1, externalCount: 0, docCount: 0, taskCount: 0, meetingCount: 0 },
            localDomain
          ),
        },
        201
      );
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 2. Project Detail, Settings, Archive & Restore ====================

  app.get('/api/projects/:id', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadProjectAndMembership(c.req.param('id'), principal);
      if (isProjectExpired(project) && !canManageProject(normalizeRole(member.role))) {
        const err = new Error('该项目空间已过协作有效期，访问授权已自动失效，请联系项目负责人续期');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const [localDomain, originSiteId] = await Promise.all([getLocalDomain(), getLocalOriginSiteId()]);

      const [memberRows, resourceRows, countsMap] = await Promise.all([
        db.coreQuery<ProjectMemberRow>(
          `SELECT * FROM core_project_members
           WHERE project_id = $1 AND status = 'active'
           ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 WHEN 'collaborator' THEN 2 ELSE 3 END, joined_at ASC`,
          [project.id]
        ),
        db.coreQuery<ProjectResourceRow>(
          `SELECT * FROM core_project_resources
           WHERE project_id = $1 AND revoked = FALSE
           ORDER BY linked_at DESC`,
          [project.id]
        ),
        loadCountsForProjects([project.id]),
      ]);

      // Fetch recent project chat messages (strictly scoped to project.channel_id)
      let recentMessages: Array<{
        id: string;
        senderName: string;
        text: string;
        type?: string;
        cardTitle?: string;
        cardBadge?: string;
        createdAt: string;
      }> = [];
      if (project.channel_id) {
        const msgRes = await kernel
          .invokeAction<{
            messages?: Array<{
              id: string;
              senderName?: string;
              type?: string;
              text?: string;
              textContent?: string;
              recalled?: boolean;
              card?: {
                header?: { title?: string; subtitle?: string; badge?: string };
                blocks?: Array<{
                  type?: string;
                  content?: string;
                  items?: Array<{ label?: string; value?: string }>;
                }>;
              };
              attachments?: Array<{ name?: string }>;
              createdAt: string;
            }>;
          }>(
            'official.im',
            'list_messages',
            { channelId: project.channel_id, limit: 25 },
            principal
          )
          .catch(() => ({ messages: [] }));
        recentMessages = (msgRes.messages ?? []).slice(-20).map((m) => {
          if (m.recalled) {
            return {
              id: m.id,
              senderName: m.senderName || '成员',
              text: '[消息已撤回]',
              type: 'recalled',
              createdAt: m.createdAt,
            };
          }
          const rawText = (m.text ?? m.textContent ?? '').trim();
          const cardTitle = m.card?.header?.title?.trim() || undefined;
          const cardBadge = m.card?.header?.badge?.trim() || undefined;
          let text = rawText;
          if (!text) {
            if (m.card) {
              const firstText = m.card.blocks?.find((b) => b.type === 'text' && b.content)?.content?.trim();
              const firstField = m.card.blocks?.find((b) => b.type === 'fields' && b.items?.length)?.items
                ?.slice(0, 2)
                .map((it) => `${it.label ?? ''}: ${it.value ?? ''}`.trim())
                .filter(Boolean)
                .join(' · ');
              const parts = [
                cardTitle ? `[卡片] ${cardTitle}` : '[互动卡片]',
                cardBadge,
                firstText || firstField || m.card.header?.subtitle?.trim(),
              ].filter(Boolean);
              text = parts.join(' · ');
            } else if (m.attachments && m.attachments.length > 0) {
              const names = m.attachments.map((a) => a.name).filter(Boolean).join(', ');
              text = names ? `[附件] ${names}` : `[附件 ×${m.attachments.length}]`;
            }
          }
          return {
            id: m.id,
            senderName: m.senderName || '成员',
            text,
            type: m.type,
            cardTitle,
            cardBadge,
            createdAt: m.createdAt,
          };
        });
      }

      // Enrich linked tasks with live status from official.tasks
      const taskResIds = new Set(
        resourceRows.filter((r) => r.resource_type === 'task').map((r) => r.resource_id)
      );
      const taskStatusMap = new Map<
        string,
        { status: string; priority: string; assigneeName?: string | null; dueDate?: string | null }
      >();
      if (taskResIds.size > 0) {
        const listRes = await kernel
          .invokeAction<{
            tasks?: Array<{
              id: string;
              status: string;
              priority: string;
              assigneeName?: string | null;
              dueDate?: string | null;
            }>;
          }>('official.tasks', 'list_tasks', {}, makeSystemAdminPrincipal(project.workspace_id, principal))
          .catch(() => ({ tasks: [] }));
        for (const t of listRes.tasks ?? []) {
          if (taskResIds.has(t.id)) {
            taskStatusMap.set(t.id, {
              status: t.status,
              priority: t.priority,
              assigneeName: t.assigneeName ?? null,
              dueDate: t.dueDate ?? null,
            });
          }
        }
      }

      const resources = resourceRows.map((r) => {
        const base = formatResource(r, project, originSiteId);
        if (r.resource_type === 'task') {
          const live = taskStatusMap.get(r.resource_id);
          if (live) {
            return { ...base, meta: { ...base.meta, ...live } };
          }
        }
        return base;
      });

      return c.json({
        ok: true,
        project: formatProjectSummary(
          project,
          normalizeRole(member.role),
          countsMap.get(project.id) ?? { memberCount: memberRows.length, externalCount: 0, docCount: 0, taskCount: 0, meetingCount: 0 },
          localDomain,
          originSiteId
        ),
        members: memberRows.map(formatMember),
        resources,
        recentMessages,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.patch('/api/projects/:id', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadProjectAndMembership(c.req.param('id'), principal);
      if (!canManageProject(member.role)) {
        const err = new Error('仅项目负责人或项目管理员可修改项目设置');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        name?: string;
        description?: string;
        externalJoinPolicy?: ProjectExternalPolicy;
        allowlistDomains?: string[];
        aiPolicy?: Partial<ProjectAiPolicy>;
        rotateInviteCode?: boolean;
        expiresAt?: string | null;
        retentionPolicy?: ProjectRetentionPolicy;
      };
      const nextName = body.name !== undefined ? String(body.name).trim().slice(0, 80) : project.name;
      if (!nextName) return c.json({ error: '项目名称不能为空' }, 400);
      const nextDesc =
        body.description !== undefined ? String(body.description).trim().slice(0, 300) : project.description;
      const nextPolicy =
        body.externalJoinPolicy !== undefined
          ? normalizePolicyMode(body.externalJoinPolicy)
          : normalizePolicyMode(project.external_join_policy);
      const nextAllowlist =
        body.allowlistDomains !== undefined
          ? Array.from(new Set(body.allowlistDomains.map((d) => normalizeDomain(String(d))).filter(Boolean)))
          : parseJsonSafe<string[]>(project.allowlist_domains_json, []);
      const curAi = normalizeAiPolicy(parseJsonSafe(project.ai_policy_json, DEFAULT_AI_POLICY));
      const nextAi = body.aiPolicy ? normalizeAiPolicy({ ...curAi, ...body.aiPolicy }) : curAi;
      const nextCode = body.rotateInviteCode ? generateProjectInviteCode() : project.invite_code;
      let nextExpiresAt: string | null = project.expires_at ? toIso(project.expires_at) : null;
      if (body.expiresAt !== undefined) {
        if (body.expiresAt === null || body.expiresAt === '') {
          nextExpiresAt = null;
        } else {
          const parsedExp = new Date(body.expiresAt);
          if (Number.isNaN(parsedExp.getTime())) {
            return c.json({ error: '项目到期时间格式无效' }, 400);
          }
          nextExpiresAt = parsedExp.toISOString();
        }
      }
      const nextRetention =
        body.retentionPolicy !== undefined
          ? normalizeRetentionPolicy(body.retentionPolicy)
          : normalizeRetentionPolicy(project.retention_policy);

      const [updated] = await db.coreQuery<ProjectRow>(
        `UPDATE core_projects
         SET name = $1, description = $2, external_join_policy = $3, allowlist_domains_json = $4,
             ai_policy_json = $5, invite_code = $6, expires_at = $7, retention_policy = $8,
             policy_revision = COALESCE(policy_revision, 1) + 1, updated_at = NOW()
         WHERE id = $9
         RETURNING *`,
        [
          nextName,
          nextDesc,
          nextPolicy,
          JSON.stringify(nextAllowlist),
          JSON.stringify(nextAi),
          nextCode,
          nextExpiresAt,
          nextRetention,
          project.id,
        ]
      );
      await Promise.resolve(
        kernel.eventBus.publish({
          topic: 'project.policy_updated',
          pluginId: 'core.projects',
          workspaceId: project.workspace_id,
          payload: {
            projectId: project.id,
            policyRevision: Number(updated?.policy_revision ?? 1),
            reason: 'project.settings.updated',
          },
          timestamp: new Date().toISOString(),
        })
      ).catch(() => {});

      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: principal.id,
          actorType: 'user',
          action: 'project.updated',
          resource: project.id,
          decision: 'allow',
          metadata: { rotatedCode: Boolean(body.rotateInviteCode), externalJoinPolicy: nextPolicy, aiPolicy: nextAi },
        })
        .catch(() => {});

      const localDomain = await getLocalDomain();
      const countsMap = await loadCountsForProjects([project.id]);
      return c.json({
        ok: true,
        project: formatProjectSummary(
          updated!,
          normalizeRole(member.role),
          countsMap.get(project.id) ?? { memberCount: 1, externalCount: 0, docCount: 0, taskCount: 0, meetingCount: 0 },
          localDomain
        ),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/projects/:id/archive', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadProjectAndMembership(c.req.param('id'), principal);
      if (member.role !== 'owner' && !principal.isServerAdmin) {
        const err = new Error('仅项目负责人可归档项目空间');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const body = (await c.req.json().catch(() => ({}))) as { revokeExternalAccess?: boolean };
      const revokeExternal = body.revokeExternalAccess !== false;

      // Rotate invite code & mark archived
      const [archived] = await db.coreQuery<ProjectRow>(
        `UPDATE core_projects
         SET status = 'archived', invite_code = $1, archived_at = NOW(), policy_revision = COALESCE(policy_revision, 1) + 1, updated_at = NOW()
         WHERE id = $2
         RETURNING *`,
        [generateProjectInviteCode(), project.id]
      );

      let revokedExternalMembers = 0;
      if (revokeExternal) {
        const extMembers = await db.coreQuery<ProjectMemberRow>(
          `SELECT * FROM core_project_members
           WHERE project_id = $1 AND member_kind = 'external_federated' AND status = 'active'`,
          [project.id]
        );
        for (const ext of extMembers) {
          await revokeMemberFromProjectAtomically(archived!, ext, 'removed', principal);
          revokedExternalMembers += 1;
        }
      }

      // v2.8.0: Batch-invalidate all pending AI proposals & approval tickets when archiving project
      await db
        .coreQuery(
          `UPDATE core_project_ai_proposals
           SET status = 'invalidated', review_note = '项目已归档，待审批 AI 提案自动作废', reviewed_at = NOW()
           WHERE project_id = $1 AND status = 'pending'`,
          [project.id]
        )
        .catch(() => {});
      await db
        .coreQuery(
          `UPDATE core_ai_approval_tickets
           SET status = 'invalidated', resolved_at = NOW()
           WHERE project_id = $1 AND status = 'pending'`,
          [project.id]
        )
        .catch(() => {});

      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: principal.id,
          actorType: 'user',
          action: 'project.archived',
          resource: project.id,
          decision: 'allow',
          metadata: { revokeExternal, revokedExternalMembers },
        })
        .catch(() => {});

      const localDomain = await getLocalDomain();
      const countsMap = await loadCountsForProjects([project.id]);
      return c.json({
        ok: true,
        revokedExternalMembers,
        project: formatProjectSummary(
          archived!,
          normalizeRole(member.role),
          countsMap.get(project.id) ?? { memberCount: 1, externalCount: 0, docCount: 0, taskCount: 0, meetingCount: 0 },
          localDomain
        ),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/projects/:id/restore', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadProjectAndMembership(c.req.param('id'), principal);
      if (member.role !== 'owner' && !principal.isServerAdmin) {
        const err = new Error('仅项目负责人可恢复已归档项目');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const [restored] = await db.coreQuery<ProjectRow>(
        `UPDATE core_projects SET status = 'active', archived_at = NULL, policy_revision = COALESCE(policy_revision, 1) + 1, updated_at = NOW() WHERE id = $1 RETURNING *`,
        [project.id]
      );
      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: principal.id,
          actorType: 'user',
          action: 'project.restored',
          resource: project.id,
          decision: 'allow',
        })
        .catch(() => {});
      const localDomain = await getLocalDomain();
      const countsMap = await loadCountsForProjects([project.id]);
      return c.json({
        ok: true,
        project: formatProjectSummary(
          restored!,
          normalizeRole(member.role),
          countsMap.get(project.id) ?? { memberCount: 1, externalCount: 0, docCount: 0, taskCount: 0, meetingCount: 0 },
          localDomain
        ),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 3. Project Members, Roles, Removal & Voluntary Exit ====================

  app.post('/api/projects/:id/members', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadProjectAndMembership(c.req.param('id'), principal);
      if (project.status !== 'active') return c.json({ error: '已归档项目不支持新增成员' }, 400);
      if (!canManageProject(member.role)) {
        const err = new Error('仅项目负责人或管理员可添加成员');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        userId?: string;
        role?: ProjectRole;
      };
      const targetUserId = String(body.userId ?? '').trim();
      if (!targetUserId) return c.json({ error: '请选择要加入项目的成员' }, 400);
      const role = normalizeRole(body.role);
      if (role === 'owner') return c.json({ error: '不能直接授予项目负责人角色' }, 400);

      const dir = kernel.getDirectoryProvider();
      const user = await dir.getUserById(targetUserId).catch(() => null);
      if (!user) return c.json({ error: '目标成员不在当前团队空间' }, 404);
      const localDomain = await getLocalDomain();
      const handle = user.federatedHandle || (localDomain ? `@${user.username}@${localDomain}` : `@${user.username}`);
      const kind = user.membershipType === 'federated_external' ? 'external_federated' : 'local';

      const [saved] = await db.coreQuery<ProjectMemberRow>(
        `INSERT INTO core_project_members
         (project_id, user_id, role, member_kind, display_name, handle, home_server, status, removed_at, removed_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', NULL, NULL)
         ON CONFLICT (project_id, user_id) DO UPDATE
         SET role = EXCLUDED.role, display_name = EXCLUDED.display_name, status = 'active', removed_at = NULL, removed_by = NULL
         RETURNING *`,
        [project.id, user.id, role, kind, user.displayName || user.username, handle, user.homeServer || localDomain]
      );

      if (project.channel_id) {
        await kernel
          .invokeAction(
            'official.im',
            'add_members',
            { channelId: project.channel_id, memberIds: [user.id] },
            makeSystemAdminPrincipal(project.workspace_id, principal)
          )
          .catch(() => {});
      }
      await syncAllProjectDocsToMember(project, saved!, principal);
      await bumpProjectPolicyRevision(project.id, 'project.member.added');

      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: principal.id,
          actorType: 'user',
          action: 'project.member.added',
          resource: project.id,
          decision: 'allow',
          metadata: { targetUserId: user.id, role, kind },
        })
        .catch(() => {});

      return c.json({ ok: true, member: formatMember(saved!) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.patch('/api/projects/:id/members/:userId', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadProjectAndMembership(c.req.param('id'), principal);
      if (!canManageProject(member.role)) {
        const err = new Error('仅项目负责人或管理员可调整成员角色');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const targetUserId = c.req.param('userId');
      const body = (await c.req.json().catch(() => ({}))) as { role?: ProjectRole };
      const nextRole = normalizeRole(body.role);
      if (nextRole === 'owner' && member.role !== 'owner') {
        const err = new Error('仅项目负责人可转移负责人权限');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      if (nextRole === 'manager' && member.role !== 'owner') {
        const err = new Error('仅项目负责人可任命项目管理员');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const [target] = await db.coreQuery<ProjectMemberRow>(
        `SELECT * FROM core_project_members WHERE project_id = $1 AND user_id = $2 AND status = 'active' LIMIT 1`,
        [project.id, targetUserId]
      );
      if (!target) return c.json({ error: '项目成员不存在' }, 404);
      if (target.role === 'owner' && member.role !== 'owner') {
        const err = new Error('不能修改项目负责人的角色');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const [updated] = await db.coreQuery<ProjectMemberRow>(
        `UPDATE core_project_members SET role = $1 WHERE project_id = $2 AND user_id = $3 RETURNING *`,
        [nextRole, project.id, targetUserId]
      );
      await syncAllProjectDocsToMember(project, updated!, principal);
      await bumpProjectPolicyRevision(project.id, 'project.member.role_updated');
      if (nextRole === 'owner') {
        // Ownership handover invalidates pending AI proposals so new owner explicitly re-reviews
        await db
          .coreQuery(
            `UPDATE core_project_ai_proposals
             SET status = 'invalidated', review_note = '项目负责人发生移交，历史待审批提案已自动作废', reviewed_at = NOW()
             WHERE project_id = $1 AND status = 'pending'`,
            [project.id]
          )
          .catch(() => {});
      }

      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: principal.id,
          actorType: 'user',
          action: 'project.member.role_updated',
          resource: project.id,
          decision: 'allow',
          metadata: { targetUserId, nextRole },
        })
        .catch(() => {});

      return c.json({ ok: true, member: formatMember(updated!) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.delete('/api/projects/:id/members/:userId', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadProjectAndMembership(c.req.param('id'), principal);
      if (!canManageProject(member.role)) {
        const err = new Error('仅项目负责人或管理员可移除成员');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const targetUserId = c.req.param('userId');
      if (targetUserId === principal.id) {
        return c.json({ error: '如需自行退出项目，请使用「退出项目」按钮' }, 400);
      }
      const [target] = await db.coreQuery<ProjectMemberRow>(
        `SELECT * FROM core_project_members WHERE project_id = $1 AND user_id = $2 AND status = 'active' LIMIT 1`,
        [project.id, targetUserId]
      );
      if (!target) return c.json({ error: '项目成员不存在或已被移除' }, 404);
      if (target.role === 'owner') {
        const err = new Error('不能移除项目负责人');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const cleanup = await revokeMemberFromProjectAtomically(project, target, 'removed', principal);
      await bumpProjectPolicyRevision(project.id, 'project.member.removed');

      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: principal.id,
          actorType: 'user',
          action: 'project.member.removed',
          resource: project.id,
          decision: 'allow',
          metadata: {
            targetUserId,
            targetHandle: target.handle,
            revokedDocs: cleanup.revokedDocs,
            revokedSessions: cleanup.revokedSessions,
          },
        })
        .catch(() => {});

      return c.json({ ok: true, ...cleanup });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/projects/:id/leave', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadProjectAndMembership(c.req.param('id'), principal);
      if (member.role === 'owner') {
        const owners = await db.coreQuery<{ user_id: string }>(
          `SELECT user_id FROM core_project_members WHERE project_id = $1 AND role = 'owner' AND status = 'active'`,
          [project.id]
        );
        if (owners.length <= 1) {
          return c.json({ error: '你是唯一的项目负责人，请先移交负责人或归档项目后再退出' }, 400);
        }
      }

      const cleanup = await revokeMemberFromProjectAtomically(project, member, 'left', principal);
      await bumpProjectPolicyRevision(project.id, 'project.member.left');

      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: principal.id,
          actorType: 'user',
          action: 'project.member.left',
          resource: project.id,
          decision: 'allow',
          metadata: { revokedDocs: cleanup.revokedDocs, revokedSessions: cleanup.revokedSessions },
        })
        .catch(() => {});

      return c.json({ ok: true, ...cleanup });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 4. Project Resources: Docs, Tasks, Meetings, Chat ====================

  app.post('/api/projects/:id/resources', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadProjectAndMembership(c.req.param('id'), principal);
      if (project.status !== 'active') return c.json({ error: '已归档项目不可新增资料' }, 400);
      if (isProjectExpired(project)) return c.json({ error: '该项目空间已过协作有效期，不能再关联新资料' }, 400);
      if (!canManageProject(member.role) && member.role !== 'collaborator') {
        const err = new Error('当前角色为只读访客，不能向项目关联新资源');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        resourceType?: ProjectResourceType;
        resourceId?: string;
        title?: string;
        accessLevel?: 'read' | 'edit';
        meta?: Record<string, unknown>;
      };
      const resourceType = body.resourceType;
      if (resourceType !== 'doc' && resourceType !== 'task' && resourceType !== 'meeting') {
        return c.json({ error: '仅支持关联 doc / task / meeting 资源' }, 400);
      }
      const resourceId = String(body.resourceId ?? '').trim();
      if (!resourceId) return c.json({ error: '缺少 resourceId' }, 400);
      const accessLevel = body.accessLevel === 'read' ? 'read' : 'edit';
      let title = String(body.title ?? '').trim().slice(0, 120);

      // Verify doc ownership/access when linking a workspace doc (prevent external members from linking private host docs!)
      if (resourceType === 'doc') {
        if (principal.isExternal) {
          const err = new Error('仅主办方项目成员可将团队知识库文档授权给项目');
          err.name = 'PermissionDeniedError';
          throw err;
        }
        const docRes = await kernel.invokeAction<{ doc?: { id: string; title: string } }>(
          'official.docs',
          'get_doc',
          { docId: resourceId },
          principal
        );
        if (!docRes.doc?.id) return c.json({ error: '文档不存在或你无权访问' }, 404);
        title = title || docRes.doc.title;
      }

      const rowId = `pres_${randomUUID().slice(0, 10)}`;
      const [saved] = await db.coreQuery<ProjectResourceRow>(
        `INSERT INTO core_project_resources
         (id, project_id, resource_type, resource_id, title, access_level, meta_json, linked_by, linked_by_name, revoked, revoked_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, FALSE, NULL)
         ON CONFLICT (project_id, resource_type, resource_id) DO UPDATE
         SET title = EXCLUDED.title, access_level = EXCLUDED.access_level, meta_json = EXCLUDED.meta_json,
             revoked = FALSE, revoked_at = NULL, linked_at = NOW()
         RETURNING *`,
        [
          rowId,
          project.id,
          resourceType,
          resourceId,
          title || resourceId,
          accessLevel,
          JSON.stringify(body.meta ?? {}),
          principal.id,
          principal.displayName || principal.username,
        ]
      );

      // Auto-sync doc access to all active project members
      if (resourceType === 'doc') {
        const activeMembers = await db.coreQuery<ProjectMemberRow>(
          `SELECT * FROM core_project_members WHERE project_id = $1 AND status = 'active'`,
          [project.id]
        );
        for (const m of activeMembers) {
          if (m.user_id === principal.id) continue;
          await grantDocToProjectMember(project, resourceId, accessLevel, m, principal);
        }
      }
      await bumpProjectPolicyRevision(project.id, 'project.resource.linked');

      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: principal.id,
          actorType: 'user',
          action: 'project.resource.linked',
          resource: project.id,
          decision: 'allow',
          metadata: { resourceType, resourceId, accessLevel },
        })
        .catch(() => {});

      return c.json({ ok: true, resource: formatResource(saved!, project) }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.delete('/api/projects/:id/resources/:resourceRecordId', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadProjectAndMembership(c.req.param('id'), principal);
      if (!canManageProject(member.role)) {
        const err = new Error('仅项目负责人或管理员可撤回项目资源授权');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const recId = c.req.param('resourceRecordId');
      const [revoked] = await db.coreQuery<ProjectResourceRow>(
        `UPDATE core_project_resources SET revoked = TRUE, revoked_at = NOW()
         WHERE (id = $1 OR resource_id = $1) AND project_id = $2 AND revoked = FALSE
         RETURNING *`,
        [recId, project.id]
      );
      if (!revoked) return c.json({ error: '项目资源不存在或已撤回' }, 404);

      if (revoked.resource_type === 'doc') {
        const grants = await db.coreQuery<ProjectDocGrantRow>(
          `SELECT * FROM core_project_doc_grants
           WHERE project_id = $1 AND doc_id = $2 AND active = TRUE`,
          [project.id, revoked.resource_id]
        );
        for (const g of grants) {
          await revokeDocFromProjectMember(project, revoked.resource_id, g.user_id, principal);
        }
      }
      await bumpProjectPolicyRevision(project.id, 'project.resource.revoked');

      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: principal.id,
          actorType: 'user',
          action: 'project.resource.revoked',
          resource: project.id,
          decision: 'allow',
          metadata: { resourceType: revoked.resource_type, resourceId: revoked.resource_id },
        })
        .catch(() => {});

      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });

  /** Quick-create a project task and bind it to the project */
  app.post('/api/projects/:id/tasks', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadProjectAndMembership(c.req.param('id'), principal);
      if (project.status !== 'active') return c.json({ error: '已归档项目不可创建新任务' }, 400);
      if (!canEditProjectResources(member.role)) {
        const err = new Error('只读访客不能创建项目待办');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        title?: string;
        description?: string;
        priority?: 'low' | 'medium' | 'high' | 'urgent';
        assigneeId?: string;
        dueDate?: string;
      };
      const title = String(body.title ?? '').trim();
      if (!title) return c.json({ error: '任务标题不能为空' }, 400);

      // Verify assignee is an active member of this project if specified
      let assigneeId: string | undefined;
      let assigneeName: string | undefined;
      if (body.assigneeId) {
        const [assigneeRow] = await db.coreQuery<ProjectMemberRow>(
          `SELECT * FROM core_project_members WHERE project_id = $1 AND user_id = $2 AND status = 'active' LIMIT 1`,
          [project.id, String(body.assigneeId)]
        );
        if (!assigneeRow) return c.json({ error: '任务负责人必须是当前项目成员' }, 400);
        assigneeId = assigneeRow.user_id;
        assigneeName = assigneeRow.display_name;
      }

      const taskRes = await kernel.invokeAction<{ task?: { id: string; title: string; status: string; priority: string } }>(
        'official.tasks',
        'create_task',
        {
          title,
          description: body.description ? `[项目: ${project.name}] ${body.description}` : `[项目: ${project.name}]`,
          priority: body.priority || 'medium',
          assigneeId,
          dueDate: body.dueDate || undefined,
          channelId: project.channel_id || undefined,
        },
        makeSystemAdminPrincipal(project.workspace_id, principal)
      );
      const created = taskRes.task;
      if (!created?.id) return c.json({ error: '创建任务失败' }, 500);

      const recId = `pres_${randomUUID().slice(0, 10)}`;
      const [linked] = await db.coreQuery<ProjectResourceRow>(
        `INSERT INTO core_project_resources
         (id, project_id, resource_type, resource_id, title, access_level, meta_json, linked_by, linked_by_name)
         VALUES ($1, $2, 'task', $3, $4, 'edit', $5, $6, $7)
         RETURNING *`,
        [
          recId,
          project.id,
          created.id,
          created.title,
          JSON.stringify({ status: created.status, priority: created.priority, assigneeName: assigneeName ?? null }),
          principal.id,
          principal.displayName || principal.username,
        ]
      );
      return c.json({ ok: true, task: created, resource: formatResource(linked!) }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.patch('/api/projects/:id/tasks/:taskId', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadProjectAndMembership(c.req.param('id'), principal);
      if (project.status !== 'active') return c.json({ error: '已归档项目不可修改任务状态' }, 400);
      if (!canEditProjectResources(member.role)) {
        const err = new Error('只读访客不能更新项目待办状态');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const taskId = c.req.param('taskId');
      const [resRow] = await db.coreQuery<ProjectResourceRow>(
        `SELECT * FROM core_project_resources
         WHERE project_id = $1 AND resource_type = 'task' AND resource_id = $2 AND revoked = FALSE LIMIT 1`,
        [project.id, taskId]
      );
      if (!resRow) return c.json({ error: '该任务不属于当前项目空间' }, 404);

      const body = (await c.req.json().catch(() => ({}))) as { status?: string };
      const status = String(body.status ?? '').trim();
      if (!['todo', 'in_progress', 'done'].includes(status)) {
        return c.json({ error: '无效的任务状态' }, 400);
      }
      await kernel.invokeAction(
        'official.tasks',
        'update_status',
        { taskId, status },
        makeSystemAdminPrincipal(project.workspace_id, principal)
      );
      const nextMeta = { ...parseJsonSafe<Record<string, unknown>>(resRow.meta_json, {}), status };
      await db.coreQuery(`UPDATE core_project_resources SET meta_json = $1 WHERE id = $2`, [
        JSON.stringify(nextMeta),
        resRow.id,
      ]);
      return c.json({ ok: true, taskId, status });
    } catch (err) {
      return handleError(c, err);
    }
  });

  /** Start a project meeting (TyTalk or Free P2P) bound to this project's channel & linked in resources */
  app.post('/api/projects/:id/meetings', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadProjectAndMembership(c.req.param('id'), principal);
      if (project.status !== 'active') return c.json({ error: '已归档项目不可发起新会议' }, 400);
      if (!canEditProjectResources(member.role)) {
        const err = new Error('只读访客不能发起项目会议');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        provider?: 'tytalk' | 'p2p';
        title?: string;
      };
      const provider = body.provider === 'p2p' ? 'p2p' : 'tytalk';
      const title = String(body.title ?? '').trim() || `${project.name} · 项目同步会`;

      const pluginId = provider === 'p2p' ? 'official.rtc-p2p' : 'official.rtc-tytalk';
      const action = provider === 'p2p' ? 'create_room' : 'start_meeting';
      const payload =
        provider === 'p2p'
          ? { title, channelId: project.channel_id || undefined }
          : { channelId: project.channel_id || null, title };

      const mtgRes = await kernel.invokeAction<{
        session?: { roomId?: string; meetingId?: string; joinUrl?: string; shareToken?: string };
        room?: { id?: string; title?: string; shareToken?: string };
      }>(pluginId, action, payload, makeSystemAdminPrincipal(project.workspace_id, principal));

      const meetingId =
        mtgRes.session?.meetingId ||
        mtgRes.session?.roomId ||
        mtgRes.room?.id ||
        `mtg_${randomUUID().slice(0, 8)}`;
      const recId = `pres_${randomUUID().slice(0, 10)}`;
      const [linked] = await db.coreQuery<ProjectResourceRow>(
        `INSERT INTO core_project_resources
         (id, project_id, resource_type, resource_id, title, access_level, meta_json, linked_by, linked_by_name)
         VALUES ($1, $2, 'meeting', $3, $4, 'read', $5, $6, $7)
         ON CONFLICT (project_id, resource_type, resource_id) DO UPDATE
         SET title = EXCLUDED.title, meta_json = EXCLUDED.meta_json, revoked = FALSE, revoked_at = NULL
         RETURNING *`,
        [
          recId,
          project.id,
          meetingId,
          title,
          JSON.stringify({
            provider,
            shareToken: mtgRes.session?.shareToken || mtgRes.room?.shareToken || null,
            startedAt: new Date().toISOString(),
          }),
          principal.id,
          principal.displayName || principal.username,
        ]
      );
      return c.json({ ok: true, meeting: mtgRes, resource: formatResource(linked!) }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  /** Quick message into project's dedicated channel */
  app.post('/api/projects/:id/chat', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadProjectAndMembership(c.req.param('id'), principal);
      if (project.status !== 'active') return c.json({ error: '项目已归档，聊天已设为只读' }, 400);
      if (!canEditProjectResources(member.role)) {
        const err = new Error('只读访客不可在项目群发言');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      if (!project.channel_id) return c.json({ error: '该项目未绑定项目群聊' }, 400);
      const body = (await c.req.json().catch(() => ({}))) as { text?: string };
      const text = String(body.text ?? '').trim();
      if (!text) return c.json({ error: '消息内容不能为空' }, 400);
      const res = await kernel.invokeAction(
        'official.im',
        'send_message',
        { channelId: project.channel_id, text },
        principal
      );
      return c.json({ ok: true, result: res });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 5. Project-Scoped AI Assistant (Strict Permission Boundary) ====================

  app.post('/api/projects/:id/ai-chat', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const { project, member } = await loadProjectAndMembership(c.req.param('id'), principal);
      const aiPolicy = normalizeAiPolicy(parseJsonSafe(project.ai_policy_json, DEFAULT_AI_POLICY));

      if (!aiPolicy.enabled) {
        const err = new Error('项目管理员已关闭本项目的 AI 助手功能');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      if ((member.member_kind === 'external_federated' || principal.isExternal) && !aiPolicy.allowExternalMembers) {
        const err = new Error('项目安全策略已限制：仅主办组织内部成员可调用本项目 AI 助手');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const body = (await c.req.json().catch(() => ({}))) as { prompt?: string; modelId?: string };
      const prompt = String(body.prompt ?? '').trim();
      if (!prompt || prompt.length > 4000) {
        return c.json({ error: '请输入 1-4000 字的问题或指令' }, 400);
      }

      // STRICT BOUNDARY: Gather context ONLY from resources explicitly authorized inside THIS project
      const allowedSet = new Set(aiPolicy.allowedResourceTypes);
      const activeMembers = await db.coreQuery<ProjectMemberRow>(
        `SELECT display_name, role, member_kind, home_server FROM core_project_members
         WHERE project_id = $1 AND status = 'active'`,
        [project.id]
      );
      const resources = await db.coreQuery<ProjectResourceRow>(
        `SELECT * FROM core_project_resources WHERE project_id = $1 AND revoked = FALSE ORDER BY linked_at DESC`,
        [project.id]
      );

      const sys = makeSystemAdminPrincipal(project.workspace_id, principal);
      const contextSections: string[] = [
        `项目名称：${project.name}`,
        project.description ? `项目简介：${project.description}` : '',
        `项目状态：${project.status === 'active' ? '进行中' : '已归档'}`,
        `活跃成员 (${activeMembers.length})：${activeMembers
          .map((m) => `${m.display_name}(${m.role}${m.member_kind === 'external_federated' ? `·外部:${m.home_server}` : ''})`)
          .join('、')}`,
      ].filter(Boolean);

      const citedSources: Array<{ type: ProjectAiResourceScope; count: number }> = [];

      if (allowedSet.has('chat') && project.channel_id) {
        const msgRes = await kernel
          .invokeAction<{ messages?: Array<{ senderName?: string; text?: string; textContent?: string }> }>(
            'official.im',
            'list_messages',
            { channelId: project.channel_id, limit: 15 },
            principal
          )
          .catch(() => ({ messages: [] }));
        const msgs = (msgRes.messages ?? []).slice(-12);
        citedSources.push({ type: 'chat', count: msgs.length });
        if (msgs.length > 0) {
          contextSections.push(
            `[项目群近期讨论 (${msgs.length} 条)]\n` +
              msgs.map((m) => `- ${m.senderName || '成员'}: ${(m.text ?? m.textContent ?? '').slice(0, 200)}`).join('\n')
          );
        }
      }

      if (allowedSet.has('docs')) {
        const docLinks = resources.filter((r) => r.resource_type === 'doc').slice(0, 10);
        citedSources.push({ type: 'docs', count: docLinks.length });
        const docSnippets: string[] = [];
        for (const dl of docLinks) {
          const docRes = await kernel
            .invokeAction<{ doc?: { title: string; contentMd?: string } }>(
              'official.docs',
              'get_doc',
              { docId: dl.resource_id },
              sys
            )
            .catch(() => ({ doc: undefined }));
          if (docRes.doc) {
            docSnippets.push(
              `- 《${docRes.doc.title}》(${dl.access_level}): ${(docRes.doc.contentMd ?? '').replace(/\s+/g, ' ').slice(0, 320)}`
            );
          }
        }
        if (docSnippets.length > 0) {
          contextSections.push(`[已授权项目文档 (${docSnippets.length} 份)]\n${docSnippets.join('\n')}`);
        }
      }

      if (allowedSet.has('tasks')) {
        const taskLinks = resources.filter((r) => r.resource_type === 'task');
        citedSources.push({ type: 'tasks', count: taskLinks.length });
        if (taskLinks.length > 0) {
          contextSections.push(
            `[项目待办 (${taskLinks.length} 项)]\n` +
              taskLinks
                .map((t) => {
                  const meta = parseJsonSafe<Record<string, unknown>>(t.meta_json, {});
                  return `- [${String(meta.status || 'todo')}] ${t.title}${meta.assigneeName ? ` (@${meta.assigneeName})` : ''}`;
                })
                .join('\n')
          );
        }
      }

      if (allowedSet.has('meetings')) {
        const mtgLinks = resources.filter((r) => r.resource_type === 'meeting');
        citedSources.push({ type: 'meetings', count: mtgLinks.length });
        if (mtgLinks.length > 0) {
          contextSections.push(
            `[项目会议 (${mtgLinks.length} 场)]\n` + mtgLinks.map((m) => `- ${m.title}`).join('\n')
          );
        }
      }

      const projectContextText = contextSections.join('\n\n');
      let reply = '';
      let modelUsed = 'project-local-summary';

      // Prefer real configured workspace LLM model if available & non-mock
      const availableModels = modelGateway.listModels(project.workspace_id);
      const preferred =
        (body.modelId ? availableModels.find((m) => m.id === body.modelId) : null) ??
        availableModels.find((m) => m.isDefault && m.provider !== 'mock-demo' && m.hasApiKey) ??
        availableModels.find((m) => m.provider !== 'mock-demo' && m.hasApiKey) ??
        null;

      if (preferred) {
        try {
          const completion = await modelGateway.complete({
            modelId: preferred.id,
            workspaceId: project.workspace_id,
            messages: [
              {
                role: 'system',
                content:
                  `你是 NebulaLoom 项目空间「${project.name}」的专属项目 AI 助手。` +
                  `严格权限边界：你只能基于下方明确授权给本项目的上下文作答，绝不猜测或泄露主办组织其他内部频道、文档或通讯录信息。\n\n` +
                  `=== 本项目授权上下文 ===\n${projectContextText}`,
              },
              { role: 'user', content: prompt },
            ],
            tools: [],
            maxTokens: 900,
          });
          reply = completion.content?.trim() || '';
          modelUsed = preferred.name || preferred.id;
        } catch {
          reply = '';
        }
      }

      // Deterministic project-scoped structured fallback when no external LLM key is configured
      if (!reply) {
        const taskLinks = resources.filter((r) => r.resource_type === 'task');
        const doneCount = taskLinks.filter(
          (t) => parseJsonSafe<Record<string, unknown>>(t.meta_json, {}).status === 'done'
        ).length;
        reply =
          `【项目「${project.name}」受限上下文速览】\n` +
          `• 权限边界：仅访问本项目已授权的 ${aiPolicy.allowedResourceTypes.join(' / ')} 数据，不接触主办方其他内部组织数据。\n` +
          `• 成员概况：共 ${activeMembers.length} 名活跃成员（含 ${activeMembers.filter((m) => m.member_kind === 'external_federated').length} 名跨站外部伙伴）。\n` +
          `• 资源进展：已授权文档 ${resources.filter((r) => r.resource_type === 'doc').length} 份、项目待办 ${taskLinks.length} 项（已完成 ${doneCount} 项）、项目会议 ${resources.filter((r) => r.resource_type === 'meeting').length} 场。\n` +
          `• 针对你的提问「${prompt.slice(0, 60)}」：当前团队尚未配置外部大模型 API Key，以上为基于项目受限上下文生成的实时结构化摘要；配置模型后可自动启用深度推理与行动项拆解。`;
      }

      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: principal.id,
          actorType: 'user',
          action: 'project.ai.query',
          resource: project.id,
          decision: 'allow',
          metadata: {
            modelUsed,
            allowedResourceTypes: aiPolicy.allowedResourceTypes,
            isExternalCaller: member.member_kind === 'external_federated',
          },
        })
        .catch(() => {});

      return c.json({
        ok: true,
        reply,
        modelUsed,
        boundary: {
          projectId: project.id,
          projectName: project.name,
          allowedResourceTypes: aiPolicy.allowedResourceTypes,
          allowExternalMembers: aiPolicy.allowExternalMembers,
          citedSources,
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 6. Cross-Site S2S Project Preview, Join & Leave ====================

  const inboundProjectRate = new Map<string, number[]>();

  const checkInboundProjectRate = (originDomain: string): boolean => {
    const now = Date.now();
    const hist = (inboundProjectRate.get(originDomain) ?? []).filter((ts) => now - ts < 60_000);
    if (hist.length >= 30) return false;
    hist.push(now);
    inboundProjectRate.set(originDomain, hist);
    return true;
  };

  const assertProjectAllowsExternalOrigin = (project: ProjectRow, originDomain: string) => {
    if (project.status !== 'active') {
      const err = new Error('该项目已归档，不再接受新成员加入');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    const mode = normalizePolicyMode(project.external_join_policy);
    if (mode === 'closed') {
      const err = new Error('该项目空间已关闭外部站点加入');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    if (mode === 'allowlist') {
      const list = parseJsonSafe<string[]>(project.allowlist_domains_json, []);
      if (!list.some((d) => normalizeDomain(d) === originDomain)) {
        const err = new Error(`来源站点 ${originDomain} 不在该项目的允许协作白名单中`);
        err.name = 'PermissionDeniedError';
        throw err;
      }
    }
  };

  app.post('/api/federation/v1/project-invite-preview', async (c) => {
    try {
      const { originDomain, parsedBody } = await verifyInboundSignedRequest(
        c,
        '/api/federation/v1/project-invite-preview'
      );
      if (!checkInboundProjectRate(originDomain)) {
        return c.json({ error: '请求过于频繁，请稍后再试' }, 429);
      }
      const code = String(parsedBody.inviteCode ?? '').trim().toUpperCase();
      const [project] = await db.coreQuery<ProjectRow>(
        `SELECT * FROM core_projects WHERE UPPER(invite_code) = $1 LIMIT 1`,
        [code]
      );
      if (!project) return c.json({ error: '项目邀请码无效或已重置' }, 404);
      if (project.status !== 'active') return c.json({ error: '该项目空间已归档，不再接受新成员加入' }, 400);
      if (isProjectExpired(project)) return c.json({ error: '该项目空间已过协作有效期，邀请已失效' }, 403);
      assertProjectAllowsExternalOrigin(project, originDomain);
      const localDomain = await getLocalDomain();
      const countsMap = await loadCountsForProjects([project.id]);
      const counts = countsMap.get(project.id) ?? {
        memberCount: 1,
        externalCount: 0,
        docCount: 0,
        taskCount: 0,
        meetingCount: 0,
      };
      // Privacy-safe preview: NO private member directory, NO internal org secrets
      return c.json({
        ok: true,
        projectId: project.id,
        name: project.name,
        description: project.description,
        domain: normalizeDomain(project.host_domain || localDomain),
        role: 'collaborator',
        resourceSummary: {
          docs: counts.docCount,
          tasks: counts.taskCount,
          meetings: counts.meetingCount,
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/federation/v1/project-join', async (c) => {
    try {
      const { originDomain, parsedBody } = await verifyInboundSignedRequest(
        c,
        '/api/federation/v1/project-join'
      );
      if (!checkInboundProjectRate(originDomain)) {
        return c.json({ error: '请求过于频繁，请稍后再试' }, 429);
      }
      const code = String(parsedBody.inviteCode ?? '').trim().toUpperCase();
      const memberInput = (parsedBody.member ?? {}) as { username?: string; displayName?: string };
      const remoteUsername = String(memberInput.username ?? '').trim().toLowerCase();
      const remoteDisplayName = String(memberInput.displayName ?? remoteUsername).trim().slice(0, 60);
      if (!code || !remoteUsername) return c.json({ error: '缺少项目邀请码或成员信息' }, 400);

      const [project] = await db.coreQuery<ProjectRow>(
        `SELECT * FROM core_projects WHERE UPPER(invite_code) = $1 LIMIT 1`,
        [code]
      );
      if (!project) return c.json({ error: '项目邀请码无效或已重置' }, 404);
      if (project.status !== 'active') return c.json({ error: '该项目空间已归档，不再接受新成员加入' }, 400);
      if (isProjectExpired(project)) return c.json({ error: '该项目空间已过协作有效期，无法加入该项目' }, 403);
      assertProjectAllowsExternalOrigin(project, originDomain);

      const idp = kernel.getIdentityProvider();
      if (!idp.provisionFederatedProjectMember) {
        return c.json({ error: '主办站点认证插件暂不支持跨站项目空间' }, 400);
      }

      const shadow = await idp.provisionFederatedProjectMember({
        workspaceId: project.workspace_id,
        originDomain,
        remoteUsername,
        remoteDisplayName,
      });

      const existing = await db.coreQuery<ProjectMemberRow>(
        `SELECT * FROM core_project_members WHERE project_id = $1 AND user_id = $2 LIMIT 1`,
        [project.id, shadow.userId]
      );
      const alreadyMember = Boolean(existing[0]?.status === 'active');
      const role: ProjectRole =
        existing[0]?.status === 'active' ? normalizeRole(existing[0].role) : 'collaborator';

      const [savedMember] = await db.coreQuery<ProjectMemberRow>(
        `INSERT INTO core_project_members
         (project_id, user_id, role, member_kind, display_name, handle, home_server, status, removed_at, removed_by)
         VALUES ($1, $2, $3, 'external_federated', $4, $5, $6, 'active', NULL, NULL)
         ON CONFLICT (project_id, user_id) DO UPDATE
         SET display_name = EXCLUDED.display_name, status = 'active', removed_at = NULL, removed_by = NULL
         RETURNING *`,
        [project.id, shadow.userId, role, shadow.displayName, shadow.federatedHandle, originDomain]
      );

      // Add ONLY to this project's channel and ONLY this project's active docs!
      if (project.channel_id) {
        await kernel
          .invokeAction(
            'official.im',
            'add_members',
            { channelId: project.channel_id, memberIds: [shadow.userId] },
            makeSystemAdminPrincipal(project.workspace_id)
          )
          .catch(() => {});
      }
      await syncAllProjectDocsToMember(project, savedMember!);

      const hostDomain = normalizeDomain(project.host_domain || (await getLocalDomain()));
      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: shadow.userId,
          actorType: 'user',
          action: 'federation.project_join.accepted',
          resource: project.id,
          decision: 'allow',
          metadata: { originDomain, federatedHandle: shadow.federatedHandle, role },
        })
        .catch(() => {});

      return c.json({
        ok: true,
        alreadyMember,
        project: {
          id: project.id,
          workspaceId: project.workspace_id,
          name: project.name,
          hostDomain,
          hostProjectUri: `nl-project://${hostDomain || 'local'}/${project.id}`,
        },
        membership: {
          userId: shadow.userId,
          role,
          federatedHandle: shadow.federatedHandle,
          homeServer: originDomain,
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/federation/v1/project-leave', async (c) => {
    try {
      const { originDomain, parsedBody } = await verifyInboundSignedRequest(
        c,
        '/api/federation/v1/project-leave'
      );
      const projectId = String(parsedBody.projectId ?? '').trim();
      const remoteUsername = String(parsedBody.username ?? '').trim().toLowerCase();
      if (!projectId || !remoteUsername) {
        return c.json({ error: 'Missing projectId or username' }, 400);
      }
      const [project] = await db.coreQuery<ProjectRow>(
        `SELECT * FROM core_projects WHERE id = $1 LIMIT 1`,
        [projectId]
      );
      if (!project) return c.json({ ok: true, alreadyGone: true });

      const expectedHandle = `@${remoteUsername}@${originDomain}`.toLowerCase();
      const [member] = await db.coreQuery<ProjectMemberRow>(
        `SELECT * FROM core_project_members
         WHERE project_id = $1 AND LOWER(handle) = $2 AND member_kind = 'external_federated' AND status = 'active'
         LIMIT 1`,
        [project.id, expectedHandle]
      );
      if (!member) return c.json({ ok: true, alreadyGone: true });

      const cleanup = await revokeMemberFromProjectAtomically(project, member, 'left');
      await kernel.audit
        .record({
          workspaceId: project.workspace_id,
          actorId: member.user_id,
          actorType: 'user',
          action: 'federation.project_member.left',
          resource: project.id,
          decision: 'allow',
          metadata: { originDomain, handle: member.handle, ...cleanup },
        })
        .catch(() => {});
      return c.json({ ok: true, ...cleanup });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 7. User-Facing Universal Project Invite Preview, Accept, SSO & Remote Leave ====================

  const handleUserProjectInvite = (action: 'preview' | 'accept') =>
    app.post(`/api/projects/invites/${action}`, async (c) => {
      try {
        const principal = await requirePrincipal(c);
        const body = (await c.req.json().catch(() => ({}))) as { invite?: string; inviteCode?: string };
        const parsed = parseUniversalProjectInvite(body.invite || body.inviteCode || '', normalizeDomain);
        if (!parsed) {
          return c.json(
            { error: '请输入有效的项目邀请链接或项目邀请码（如 PRJ-XXXX-XXXX 或 https://域名/?projectInvite=PRJ-XXXX-XXXX）' },
            400
          );
        }

        const localDomain = await getLocalDomain();
        const isLocal = !parsed.remoteDomain || (localDomain && parsed.remoteDomain === localDomain);

        if (isLocal) {
          const [project] = await db.coreQuery<ProjectRow>(
            `SELECT * FROM core_projects WHERE UPPER(invite_code) = $1 LIMIT 1`,
            [parsed.inviteCode]
          );
          if (!project) return c.json({ error: '项目邀请码无效或已重置' }, 404);
          if (project.status !== 'active') return c.json({ error: '该项目空间已归档，不再接受新成员加入' }, 400);
          if (isProjectExpired(project)) return c.json({ error: '该项目空间已过协作有效期，无法加入该项目' }, 403);
          if (project.workspace_id !== principal.workspaceId) {
            return c.json({ error: '请先切换到对应团队空间或使用跨站链接加入该项目' }, 400);
          }

          if (action === 'preview') {
            const countsMap = await loadCountsForProjects([project.id]);
            const counts = countsMap.get(project.id) ?? {
              memberCount: 1,
              externalCount: 0,
              docCount: 0,
              taskCount: 0,
              meetingCount: 0,
            };
            return c.json({
              ok: true,
              kind: 'local',
              projectId: project.id,
              name: project.name,
              description: project.description,
              domain: localDomain || 'local',
              role: 'collaborator',
              resourceSummary: { docs: counts.docCount, tasks: counts.taskCount, meetings: counts.meetingCount },
            });
          }

          const handle = localDomain ? `@${principal.username}@${localDomain}` : `@${principal.username}`;
          const [savedMember] = await db.coreQuery<ProjectMemberRow>(
            `INSERT INTO core_project_members
             (project_id, user_id, role, member_kind, display_name, handle, home_server, status, removed_at, removed_by)
             VALUES ($1, $2, 'collaborator', 'local', $3, $4, $5, 'active', NULL, NULL)
             ON CONFLICT (project_id, user_id) DO UPDATE
             SET display_name = EXCLUDED.display_name, status = 'active', removed_at = NULL, removed_by = NULL
             RETURNING *`,
            [project.id, principal.id, principal.displayName || principal.username, handle, localDomain]
          );
          if (project.channel_id) {
            await kernel
              .invokeAction(
                'official.im',
                'add_members',
                { channelId: project.channel_id, memberIds: [principal.id] },
                makeSystemAdminPrincipal(project.workspace_id, principal)
              )
              .catch(() => {});
          }
          await syncAllProjectDocsToMember(project, savedMember!, principal);
          return c.json({
            ok: true,
            kind: 'local',
            projectId: project.id,
            name: project.name,
          });
        }

        // Cross-site federated project preview or join
        const remoteDomain = parsed.remoteDomain!;
        if (action === 'preview') {
          const remote = await sendSignedS2sPost<{
            ok?: boolean;
            projectId?: string;
            name?: string;
            description?: string;
            domain?: string;
            role?: ProjectRole;
            resourceSummary?: { docs: number; tasks: number; meetings: number };
          }>(remoteDomain, '/api/federation/v1/project-invite-preview', {
            inviteCode: parsed.inviteCode,
          });
          if (!remote?.ok || !remote.name) {
            return c.json({ error: '对方站点返回的项目预览无效' }, 502);
          }
          return c.json({
            ok: true,
            kind: 'federated',
            projectId: remote.projectId,
            name: remote.name,
            description: remote.description || '',
            domain: remoteDomain,
            role: remote.role || 'collaborator',
            resourceSummary: remote.resourceSummary ?? { docs: 0, tasks: 0, meetings: 0 },
          });
        }

        const remoteJoin = await sendSignedS2sPost<{
          ok: boolean;
          alreadyMember: boolean;
          project: {
            id: string;
            workspaceId: string;
            name: string;
            hostDomain: string;
            hostProjectUri: string;
          };
          membership: {
            userId: string;
            role: ProjectRole;
            federatedHandle: string;
            homeServer: string;
          };
        }>(remoteDomain, '/api/federation/v1/project-join', {
          inviteCode: parsed.inviteCode,
          member: {
            username: principal.username,
            displayName: principal.displayName || principal.username,
          },
        });

        const recId = `rprj_${randomUUID().slice(0, 10)}`;
        const [joinedRemote] = await db.coreQuery<JoinedRemoteProjectRow>(
          `INSERT INTO core_project_joined_remotes
           (id, user_id, remote_domain, remote_project_id, remote_workspace_id, remote_project_name, host_project_uri, role, status, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active', NOW())
           ON CONFLICT (user_id, remote_domain, remote_project_id) DO UPDATE
           SET remote_project_name = EXCLUDED.remote_project_name,
               role = EXCLUDED.role,
               status = 'active',
               updated_at = NOW()
           RETURNING *`,
          [
            recId,
            principal.id,
            remoteDomain,
            remoteJoin.project.id,
            remoteJoin.project.workspaceId,
            remoteJoin.project.name,
            remoteJoin.project.hostProjectUri,
            remoteJoin.membership.role,
          ]
        );

        return c.json({
          ok: true,
          kind: 'federated',
          alreadyMember: remoteJoin.alreadyMember,
          remoteProject: {
            id: joinedRemote!.id,
            remoteDomain: joinedRemote!.remote_domain,
            remoteProjectId: joinedRemote!.remote_project_id,
            remoteWorkspaceId: joinedRemote!.remote_workspace_id,
            remoteProjectName: joinedRemote!.remote_project_name,
            hostProjectUri: joinedRemote!.host_project_uri,
            role: normalizeRole(joinedRemote!.role),
            joinedAt: toIso(joinedRemote!.joined_at)!,
          },
          membership: remoteJoin.membership,
        });
      } catch (err) {
        return handleError(c, err);
      }
    });

  handleUserProjectInvite('preview');
  handleUserProjectInvite('accept');

  app.post('/api/projects/remote/:id/sso-launch', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const [target] = await db.coreQuery<JoinedRemoteProjectRow>(
        `SELECT * FROM core_project_joined_remotes WHERE id = $1 AND user_id = $2 AND status = 'active' LIMIT 1`,
        [c.req.param('id'), principal.id]
      );
      if (!target) return c.json({ error: '未找到对应的外部项目记录' }, 404);

      const redirectPath = `/projects?projectId=${encodeURIComponent(target.remote_project_id)}`;
      const res = await sendSignedS2sPost<{
        ok: boolean;
        ticket: string;
        launchUrl: string;
        expiresInSec: number;
      }>(target.remote_domain, '/api/federation/v1/sso-exchange', {
        workspaceId: target.remote_workspace_id,
        username: principal.username,
        redirectPath,
      });

      return c.json({
        ok: true,
        ticket: res.ticket,
        launchUrl: res.launchUrl,
        redirectPath,
        remoteDomain: target.remote_domain,
        remoteBaseUrl: buildRemoteBaseUrl(target.remote_domain),
        remoteProjectName: target.remote_project_name,
        expiresInSec: res.expiresInSec,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/projects/remote/:id/leave', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const [target] = await db.coreQuery<JoinedRemoteProjectRow>(
        `SELECT * FROM core_project_joined_remotes WHERE id = $1 AND user_id = $2 AND status = 'active' LIMIT 1`,
        [c.req.param('id'), principal.id]
      );
      if (!target) return c.json({ error: '未找到对应的外部项目记录' }, 404);

      // Notify host site via signed Ed25519 S2S leave (best-effort so local exit always succeeds even if host is offline)
      let remoteNotified = false;
      try {
        await sendSignedS2sPost(target.remote_domain, '/api/federation/v1/project-leave', {
          projectId: target.remote_project_id,
          username: principal.username,
        });
        remoteNotified = true;
      } catch {
        remoteNotified = false;
      }

      await db.coreQuery(
        `UPDATE core_project_joined_remotes SET status = 'left', updated_at = NOW() WHERE id = $1`,
        [target.id]
      );

      return c.json({ ok: true, remoteNotified });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
