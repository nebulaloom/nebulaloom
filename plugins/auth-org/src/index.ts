import { randomUUID } from 'node:crypto';
import {
  formatUserHandle,
  GLOBAL_WORKSPACE_ID,
  isServerAdminOnlyPermission,
  parseUserHandle,
  type AuthCredentials,
  type AuthSession,
  type ContactRecord,
  type ContactsCapabilityV1,
  type CreateWorkspaceInput,
  type Department,
  type DirectoryProviderContract,
  type DirectoryUser,
  type EmailVerificationPayload,
  type EmailVerificationResult,
  type FederatedJoinedOrgRecord,
  type FederatedOrgJoinInput,
  type FederatedOrgJoinResult,
  type FederationCapabilityV1,
  type IdentityProviderContract,
  type LocalPasswordResetInput,
  type LocalPasswordResetResult,
  type OAuthProfileInput,
  type OpsIdentityStats,
  type OpsUserRecord,
  type OpsWorkspaceRecord,
  type Principal,
  type PublicDemoConfig,
  type PublicRegisterInput,
  type PublicSignupSessionResult,
  type RoleDefinition,
  type WorkspaceCreationPolicy,
  type WorkspaceFederationPolicy,
  type WorkspaceSummary,
} from '@nebulaloom/protocol';
import { definePlugin } from '@nebulaloom/sdk';
import { generateSecureToken, hashPassword, sha256Hex, verifyPassword } from '@nebulaloom/security';

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SESSION_RENEW_THRESHOLD_MS = 15 * 24 * 60 * 60 * 1000;
const DEFAULT_WS = 'ws_default';
const PUBLIC_LOBBY_WS = 'ws_public_lobby';

function envFlagTrue(raw: string | undefined): boolean {
  return /^(1|true|yes|on)$/i.test((raw ?? '').trim());
}

function envFlagFalse(raw: string | undefined): boolean {
  return /^(0|false|no|off)$/i.test((raw ?? '').trim());
}

function parseNonNegativeIntEnv(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return parsed;
}

const guestCleanupTimers = new WeakMap<object, ReturnType<typeof setInterval>>();

interface WorkspaceRow extends Record<string, unknown> {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  owner_user_id: string;
  invite_code: string | null;
  status: 'active' | 'suspended' | 'archived';
  suspended_reason?: string | null;
  suspended_at?: Date | string | null;
  max_members_override?: number | null;
  created_at: Date | string;
}

interface MembershipJoinedRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  username: string;
  display_name: string;
  email: string | null;
  phone?: string | null;
  job_title?: string | null;
  employee_no?: string | null;
  password_hash: string;
  department_id: string | null;
  roles_json: string;
  direct_grants_json?: string | null;
  direct_denies_json?: string | null;
  status: 'active' | 'disabled';
  account_status?: 'active' | 'disabled';
  email_verified?: boolean;
  account_scope?: 'global' | 'org_managed' | 'federated';
  org_username?: string | null;
  org_display_name?: string | null;
  membership_type?: 'local' | 'managed' | 'federated_external';
  home_server?: string | null;
  federated_handle?: string | null;
  is_server_admin?: boolean;
  is_guest?: boolean;
  must_change_password?: boolean;
  last_login_at?: Date | string | null;
  created_at: Date | string;
}

type UserRow = MembershipJoinedRow;

function generateInviteCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const raw = randomUUID().replace(/-/g, '');
  let out = 'NL-';
  for (let i = 0; i < 8; i++) {
    if (i === 4) out += '-';
    const byte = parseInt(raw.slice(i * 2, i * 2 + 2), 16);
    out += chars[byte % chars.length]!;
  }
  return out;
}

function slugifyWorkspace(raw: string): string {
  const base = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return base || `team-${randomUUID().slice(0, 6)}`;
}

interface RoleRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  role_key: string;
  name: string;
  description: string | null;
  permissions_json: string;
  is_system: boolean;
}

interface DeptRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  name: string;
  parent_id: string | null;
  leader_user_id?: string | null;
  description?: string | null;
  created_at: Date | string;
}

function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function uniqueStrings(items: string[]): string[] {
  return Array.from(new Set(items.map((s) => s.trim()).filter(Boolean)));
}

function toIsoOrNull(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  return typeof v === 'string' ? v : v.toISOString();
}

export const authOrgPlugin = definePlugin({
  manifest: {
    id: 'official.auth-org',
    name: '账号、组织与动态权限中心',
    version: '1.0.0',
    description:
      '安装并启用后，将平台从个人免登录模式无缝升级为企业级多账号登录、组织架构与按角色动态配置权限模式。',
    author: 'NebulaLoom Official',
    category: 'auth',
    runtime: 'in-process-trusted',
    pricing: { model: 'free', licenseCheck: 'none' },
    provides: [
      { capability: 'cap:identity/v1', description: '多账号登录与会话认证' },
      { capability: 'cap:directory/v1', description: '组织部门树、成员与角色权限解析' },
      { capability: 'cap:contacts/v1', description: '跨组织与跨站点全局联系人与名片关系' },
    ],
    permissions: {
      declare: [
        {
          key: 'org.users.manage',
          name: '管理组织成员与账号',
          defaultRoles: ['admin'],
          riskLevel: 'critical',
        },
        {
          key: 'org.roles.manage',
          name: '配置角色与插件权限矩阵',
          defaultRoles: ['admin'],
          riskLevel: 'critical',
        },
        {
          key: 'org.departments.manage',
          name: '管理组织架构部门树',
          defaultRoles: ['admin'],
          riskLevel: 'write',
        },
        {
          key: 'org.directory.read',
          name: '查看企业通讯录',
          defaultRoles: ['admin', 'manager', 'member', 'intern'],
          riskLevel: 'read',
        },
      ],
      request: [],
    },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        {
          id: 'org-directory',
          label: '组织与权限',
          icon: 'users',
          route: '/org',
          order: 30,
          requiredPermission: 'org.directory.read',
        },
      ],
      exposeSlots: ['org.user.profile.extra'],
      injectSlots: [],
    },
  },

  async setup(ctx) {
    await ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        owner_user_id TEXT NOT NULL DEFAULT 'system',
        invite_code TEXT UNIQUE,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS workspace_memberships (
        workspace_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        department_id TEXT,
        roles_json TEXT NOT NULL DEFAULT '["member"]',
        direct_grants_json TEXT NOT NULL DEFAULT '[]',
        direct_denies_json TEXT NOT NULL DEFAULT '[]',
        job_title TEXT,
        employee_no TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (workspace_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_ws_memberships_user ON workspace_memberships (user_id);

      CREATE TABLE IF NOT EXISTS auth_system_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS departments (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        name TEXT NOT NULL,
        parent_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS roles (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        role_key TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        permissions_json TEXT NOT NULL,
        is_system BOOLEAN NOT NULL DEFAULT FALSE,
        UNIQUE (workspace_id, role_key)
      );

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        email TEXT,
        password_hash TEXT NOT NULL,
        department_id TEXT,
        roles_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        active_workspace_id TEXT NOT NULL DEFAULT 'ws_default',
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS synced_permission_keys (
        workspace_id TEXT NOT NULL,
        perm_key TEXT NOT NULL,
        synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (workspace_id, perm_key)
      );

      ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS job_title TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS employee_no TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS direct_grants_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS direct_denies_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS is_server_admin BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS is_guest BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT TRUE;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS account_scope TEXT NOT NULL DEFAULT 'global';
      ALTER TABLE users ADD COLUMN IF NOT EXISTS managed_workspace_id TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS home_server TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS federated_handle TEXT;
      ALTER TABLE users ALTER COLUMN workspace_id DROP NOT NULL;

      ALTER TABLE workspace_memberships ADD COLUMN IF NOT EXISTS org_username TEXT;
      ALTER TABLE workspace_memberships ADD COLUMN IF NOT EXISTS org_display_name TEXT;
      ALTER TABLE workspace_memberships ADD COLUMN IF NOT EXISTS membership_type TEXT NOT NULL DEFAULT 'local';
      ALTER TABLE workspace_memberships ADD COLUMN IF NOT EXISTS home_server TEXT;
      ALTER TABLE workspace_memberships ADD COLUMN IF NOT EXISTS federated_handle TEXT;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_ws_memberships_org_username
        ON workspace_memberships (workspace_id, org_username)
        WHERE org_username IS NOT NULL;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_verified_global_email
        ON users (LOWER(email))
        WHERE email IS NOT NULL AND email <> '' AND account_scope = 'global'
          AND email NOT LIKE '%@company.local'
          AND email NOT LIKE '%@demo.nebulaloom.local'
          AND email NOT LIKE '%@guest.nebulaloom.local'
          AND email NOT LIKE '%@federated.local';

      CREATE TABLE IF NOT EXISTS email_verification_tokens (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        email TEXT NOT NULL,
        code_6digit TEXT NOT NULL,
        purpose TEXT NOT NULL DEFAULT 'signup',
        expires_at TIMESTAMPTZ NOT NULL,
        consumed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_email_verify_user
        ON email_verification_tokens (user_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS oauth_identities (
        provider TEXT NOT NULL,
        provider_user_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        email TEXT,
        display_name TEXT,
        avatar_url TEXT,
        linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (provider, provider_user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_oauth_identities_user
        ON oauth_identities (user_id);

      CREATE TABLE IF NOT EXISTS workspace_federation_policies (
        workspace_id TEXT PRIMARY KEY,
        allow_external_join BOOLEAN NOT NULL DEFAULT TRUE,
        mode TEXT NOT NULL DEFAULT 'open',
        allowlist_domains_json TEXT NOT NULL DEFAULT '[]',
        denylist_domains_json TEXT NOT NULL DEFAULT '[]',
        default_external_role TEXT NOT NULL DEFAULT 'external_collaborator',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS federated_joined_orgs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        remote_domain TEXT NOT NULL,
        remote_workspace_id TEXT NOT NULL,
        remote_workspace_slug TEXT NOT NULL,
        remote_workspace_name TEXT NOT NULL,
        host_org_uri TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'external_collaborator',
        status TEXT NOT NULL DEFAULT 'active',
        joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (user_id, remote_domain, remote_workspace_id)
      );
      CREATE INDEX IF NOT EXISTS idx_fed_joined_orgs_user
        ON federated_joined_orgs (user_id, status);

      UPDATE workspace_memberships m
      SET org_username = LOWER(SPLIT_PART(u.username, '@', 1))
      FROM users u
      WHERE u.id = m.user_id
        AND m.org_username IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM workspace_memberships m2
          WHERE m2.workspace_id = m.workspace_id
            AND m2.org_username = LOWER(SPLIT_PART(u.username, '@', 1))
        );

      ALTER TABLE departments ADD COLUMN IF NOT EXISTS leader_user_id TEXT;
      ALTER TABLE departments ADD COLUMN IF NOT EXISTS description TEXT;

      ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS suspended_reason TEXT;
      ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;
      ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS max_members_override INTEGER;

      ALTER TABLE sessions ADD COLUMN IF NOT EXISTS active_workspace_id TEXT NOT NULL DEFAULT 'ws_default';

      CREATE TABLE IF NOT EXISTS user_contacts (
        id TEXT PRIMARY KEY,
        owner_user_id TEXT NOT NULL,
        peer_user_id TEXT,
        peer_handle TEXT NOT NULL,
        peer_username TEXT NOT NULL,
        peer_domain TEXT NOT NULL DEFAULT 'local',
        peer_display_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending_outgoing',
        note TEXT NOT NULL DEFAULT '',
        is_remote BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (owner_user_id, peer_handle)
      );
      ALTER TABLE user_contacts ADD COLUMN IF NOT EXISTS remark TEXT NOT NULL DEFAULT '';
      ALTER TABLE user_contacts ADD COLUMN IF NOT EXISTS remote_request_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_user_contacts_owner
        ON user_contacts (owner_user_id, status);
    `);

    const rootDeptIdFor = (wsId: string) => (wsId === DEFAULT_WS ? 'dept_hq' : `dept_hq_${wsId}`);
    const defaultMemberDeptIdFor = (wsId: string) =>
      wsId === DEFAULT_WS ? 'dept_eng' : `dept_core_${wsId}`;
    const roleIdFor = (wsId: string, roleKey: string) =>
      wsId === DEFAULT_WS ? `role_${roleKey}` : `role_${wsId}_${roleKey}`;

    const seedWorkspaceBaseline = async (wsId: string, workspaceName?: string) => {
      const existingWsRoles = await ctx.db.query<{ c: string }>(
        'SELECT COUNT(*)::text AS c FROM roles WHERE workspace_id = $1',
        [wsId]
      );
      if (Number(existingWsRoles[0]?.c ?? 0) === 0) {
        const seedRoles = [
          {
            id: roleIdFor(wsId, 'admin'),
            key: 'admin',
            name: '超级管理员',
            description: '拥有全部核心与插件管理权限',
            permissions: ['*'],
            isSystem: true,
          },
          {
            id: roleIdFor(wsId, 'manager'),
            key: 'manager',
            name: '部门主管',
            description: '可建群、审批下属申请、查看通讯录与使用 AI 助手',
            permissions: [
              'org.directory.read',
              'im.chat.read',
              'im.message.send',
              'im.group.create',
              'oa.approval.read',
              'oa.approval.create',
              'oa.approval.approve',
              'core.ai.use',
            ],
            isSystem: true,
          },
          {
            id: roleIdFor(wsId, 'member'),
            key: 'member',
            name: '正式员工',
            description: '支持单聊/建群、发起审批、查看通讯录与使用 AI 助手',
            permissions: [
              'org.directory.read',
              'im.chat.read',
              'im.message.send',
              'im.group.create',
              'oa.approval.read',
              'oa.approval.create',
              'core.ai.use',
            ],
            isSystem: true,
          },
          {
            id: roleIdFor(wsId, 'intern'),
            key: 'intern',
            name: '实习生 / 访客（受限角色）',
            description: '允许参与群聊和发起申请，但禁止建群、审批与访问管理功能',
            permissions: [
              'org.directory.read',
              'im.chat.read',
              'im.message.send',
              'oa.approval.read',
              'oa.approval.create',
              'core.ai.use',
            ],
            isSystem: false,
          },
        ];

        for (const r of seedRoles) {
          await ctx.db.query(
            `INSERT INTO roles (id, workspace_id, role_key, name, description, permissions_json, is_system)
             VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
            [r.id, wsId, r.key, r.name, r.description, JSON.stringify(r.permissions), r.isSystem]
          );
        }

        const seededBaselineKeys = [
          'org.directory.read',
          'im.chat.read',
          'im.message.send',
          'im.group.create',
          'oa.approval.read',
          'oa.approval.create',
          'oa.approval.approve',
          'core.ai.use',
        ];
        for (const key of seededBaselineKeys) {
          await ctx.db.query(
            `INSERT INTO synced_permission_keys (workspace_id, perm_key)
             VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [wsId, key]
          );
        }
      }

      const existingDepts = await ctx.db.query<{ c: string }>(
        'SELECT COUNT(*)::text AS c FROM departments WHERE workspace_id = $1',
        [wsId]
      );
      if (Number(existingDepts[0]?.c ?? 0) === 0) {
        const rootId = rootDeptIdFor(wsId);
        const seedDepts =
          wsId === DEFAULT_WS
            ? [
                { id: 'dept_hq', name: '总经办', parentId: null },
                { id: 'dept_eng', name: '研发中心', parentId: 'dept_hq' },
                { id: 'dept_admin', name: '行政与财务部', parentId: 'dept_hq' },
              ]
            : [
                { id: rootId, name: workspaceName ? `${workspaceName}（总部）` : '团队总部', parentId: null },
                { id: defaultMemberDeptIdFor(wsId), name: '核心业务组', parentId: rootId },
              ];
        for (const d of seedDepts) {
          await ctx.db.query(
            `INSERT INTO departments (id, workspace_id, name, parent_id)
             VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
            [d.id, wsId, d.name, d.parentId]
          );
        }
      }
    };

    // Ensure default workspace exists & losslessly backfill all historical users into workspace_memberships
    const defaultWsRows = await ctx.db.query<WorkspaceRow>(
      'SELECT * FROM workspaces WHERE id = $1',
      [DEFAULT_WS]
    );
    if (defaultWsRows.length === 0) {
      const firstAdmins = await ctx.db.query<{ id: string }>(
        `SELECT id FROM users WHERE workspace_id = $1 ORDER BY created_at ASC LIMIT 1`,
        [DEFAULT_WS]
      );
      await ctx.db.query(
        `INSERT INTO workspaces (id, slug, name, description, owner_user_id, invite_code, status)
         VALUES ($1, 'default', '默认团队', '组织默认工作空间', $2, $3, 'active')
         ON CONFLICT (id) DO NOTHING`,
        [DEFAULT_WS, firstAdmins[0]?.id ?? 'system', generateInviteCode()]
      );
    }
    await ctx.db.query(`
      INSERT INTO workspace_memberships
        (workspace_id, user_id, department_id, roles_json, direct_grants_json, direct_denies_json, job_title, employee_no, status, joined_at)
      SELECT
        workspace_id,
        id,
        department_id,
        roles_json,
        COALESCE(direct_grants_json, '[]'),
        COALESCE(direct_denies_json, '[]'),
        job_title,
        employee_no,
        status,
        created_at
      FROM users
      ON CONFLICT (workspace_id, user_id) DO NOTHING
    `);
    await ctx.db.query(
      `INSERT INTO auth_system_settings (key, value_json)
       VALUES ('workspace_creation_policy', $1)
       ON CONFLICT (key) DO NOTHING`,
      [JSON.stringify({ allowMemberCreateWorkspace: false })]
    );

    // Lossless backfill: ensure existing ws_default admins become server super admins on upgrade
    const existingServerAdmins = await ctx.db.query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM users WHERE is_server_admin = TRUE`
    );
    if (Number(existingServerAdmins[0]?.c ?? 0) === 0) {
      const wsDefaultMembers = await ctx.db.query<{ user_id: string; roles_json: string }>(
        `SELECT user_id, roles_json FROM workspace_memberships WHERE workspace_id = $1 ORDER BY joined_at ASC`,
        [DEFAULT_WS]
      );
      const adminIds = wsDefaultMembers
        .filter((m) => parseStringArray(m.roles_json).includes('admin'))
        .map((m) => m.user_id);
      const promoteIds =
        adminIds.length > 0
          ? adminIds
          : wsDefaultMembers[0]?.user_id
            ? [wsDefaultMembers[0].user_id]
            : [];
      for (const uid of promoteIds) {
        await ctx.db.query(`UPDATE users SET is_server_admin = TRUE WHERE id = $1`, [uid]);
      }
    }

    await seedWorkspaceBaseline(DEFAULT_WS);

    const syncedRows = await ctx.db.query<{ workspace_id: string; perm_key: string }>(
      'SELECT workspace_id, perm_key FROM synced_permission_keys'
    );
    const syncedKeyCache = new Set<string>(
      syncedRows.map((r) => `${r.workspace_id}:${r.perm_key}`)
    );
    let syncInFlight: Promise<void> | null = null;

    /**
     * One-time idempotent sync of newly installed plugins' `defaultRoles` into
     * existing workspace roles. Once a permission key is recorded in
     * `synced_permission_keys`, subsequent manual revocations by admins via
     * `upsert_role` are permanently respected and never overwritten.
     */
    const syncNewPluginDefaultPermissions = async (workspaceId = DEFAULT_WS): Promise<void> => {
      const findUnsynced = () =>
        ctx.security
          .listDeclaredPermissions()
          .filter((d) => !syncedKeyCache.has(`${workspaceId}:${d.key}`));

      if (findUnsynced().length === 0) return;

      while (syncInFlight) {
        await syncInFlight;
        if (findUnsynced().length === 0) return;
      }

      const run = async () => {
        const unsynced = findUnsynced();
        if (unsynced.length === 0) return;

        const persistedRows = await ctx.db.query<{ perm_key: string }>(
          'SELECT perm_key FROM synced_permission_keys WHERE workspace_id = $1',
          [workspaceId]
        );
        const dbSynced = new Set(persistedRows.map((r) => r.perm_key));
        for (const key of dbSynced) {
          syncedKeyCache.add(`${workspaceId}:${key}`);
        }

        const roleRows = await ctx.db.query<RoleRow>(
          'SELECT * FROM roles WHERE workspace_id = $1',
          [workspaceId]
        );
        const nonAdminRoles = roleRows.filter((r) => r.role_key !== 'admin');
        const rolePermSets = new Map<string, Set<string>>();
        const existingAcrossNonAdmin = new Set<string>();
        for (const r of nonAdminRoles) {
          const set = new Set(JSON.parse(r.permissions_json) as string[]);
          rolePermSets.set(r.id, set);
          for (const p of set) existingAcrossNonAdmin.add(p);
        }

        const dirtyRoleIds = new Set<string>();
        for (const decl of unsynced) {
          if (!dbSynced.has(decl.key)) {
            if (!existingAcrossNonAdmin.has(decl.key)) {
              const defaultRoleSet = new Set(decl.defaultRoles ?? []);
              for (const role of nonAdminRoles) {
                if (defaultRoleSet.has(role.role_key)) {
                  const permSet = rolePermSets.get(role.id)!;
                  if (!permSet.has(decl.key)) {
                    permSet.add(decl.key);
                    dirtyRoleIds.add(role.id);
                  }
                }
              }
            }
            await ctx.db.query(
              `INSERT INTO synced_permission_keys (workspace_id, perm_key)
               VALUES ($1, $2) ON CONFLICT DO NOTHING`,
              [workspaceId, decl.key]
            );
            dbSynced.add(decl.key);
          }
          syncedKeyCache.add(`${workspaceId}:${decl.key}`);
        }

        for (const roleId of dirtyRoleIds) {
          const updatedPerms = [...rolePermSets.get(roleId)!];
          await ctx.db.query(
            'UPDATE roles SET permissions_json = $1 WHERE id = $2',
            [JSON.stringify(updatedPerms), roleId]
          );
        }
      };

      syncInFlight = run().finally(() => {
        syncInFlight = null;
      });
      await syncInFlight;
    };

    await syncNewPluginDefaultPermissions(DEFAULT_WS);
    ctx.events.subscribe('kernel.plugin.changed', () => {
      void ctx.db
        .query<{ id: string }>(`SELECT id FROM workspaces WHERE status = 'active'`)
        .then(async (wsList) => {
          for (const ws of wsList) {
            await syncNewPluginDefaultPermissions(ws.id);
          }
        })
        .catch(() => {});
    });

    const resolvePermissionsForRoles = async (
      workspaceId: string,
      roleKeys: string[]
    ): Promise<string[]> => {
      if (roleKeys.length === 0) return [];
      await syncNewPluginDefaultPermissions(workspaceId);
      const rows = await ctx.db.query<RoleRow>(
        'SELECT * FROM roles WHERE workspace_id = $1',
        [workspaceId]
      );
      const roleSet = new Set(roleKeys);
      const permSet = new Set<string>();
      for (const row of rows) {
        if (roleSet.has(row.role_key)) {
          const perms = JSON.parse(row.permissions_json) as string[];
          for (const p of perms) permSet.add(p);
        }
      }
      return [...permSet];
    };

    const resolveEffectivePermissions = async (
      workspaceId: string,
      roleKeys: string[],
      directGrants: string[] = [],
      directDenies: string[] = [],
      isServerAdmin = false
    ): Promise<string[]> => {
      const rolePerms = await resolvePermissionsForRoles(workspaceId, roleKeys);
      const denySet = new Set(directDenies);
      if (rolePerms.includes('*')) {
        if (isServerAdmin) {
          return ['*'];
        }
        // Workspace Admin (non-server-admin): full control inside their own workspace,
        // strictly excluding instance-global server-admin permissions.
        const workspaceScopedPerms = new Set<string>();
        for (const decl of ctx.security.listDeclaredPermissions()) {
          if (!isServerAdminOnlyPermission(decl.key) && !denySet.has(decl.key)) {
            workspaceScopedPerms.add(decl.key);
          }
        }
        for (const p of [
          'org.users.manage',
          'org.roles.manage',
          'org.departments.manage',
          'org.directory.read',
          'core.ai.use',
        ]) {
          if (!denySet.has(p)) workspaceScopedPerms.add(p);
        }
        return [...workspaceScopedPerms];
      }
      const effective = new Set<string>();
      for (const p of rolePerms) {
        if (!denySet.has(p) && (isServerAdmin || !isServerAdminOnlyPermission(p))) {
          effective.add(p);
        }
      }
      for (const p of directGrants) {
        if (p !== '*' && !denySet.has(p) && (isServerAdmin || !isServerAdminOnlyPermission(p))) {
          effective.add(p);
        }
      }
      return [...effective];
    };

    const MEMBER_SELECT = `
      SELECT
        u.id,
        m.workspace_id,
        u.username,
        u.display_name,
        u.email,
        u.phone,
        m.job_title,
        m.employee_no,
        u.password_hash,
        m.department_id,
        m.roles_json,
        m.direct_grants_json,
        m.direct_denies_json,
        m.status,
        u.status AS account_status,
        u.email_verified,
        u.account_scope,
        m.org_username,
        m.org_display_name,
        m.membership_type,
        COALESCE(m.home_server, u.home_server) AS home_server,
        COALESCE(m.federated_handle, u.federated_handle) AS federated_handle,
        u.is_server_admin,
        u.is_guest,
        u.must_change_password,
        u.last_login_at,
        COALESCE(m.joined_at, u.created_at) AS created_at
      FROM workspace_memberships m
      JOIN users u ON u.id = m.user_id
    `;

    const readPublicDemoConfig = (): PublicDemoConfig => {
      const modeRaw = (process.env.NEBULALOOM_DEPLOYMENT_MODE ?? '').trim().toLowerCase();
      const explicitPublicSignup = process.env.NEBULALOOM_PUBLIC_SIGNUP;
      const isCloudMultiTenant = modeRaw === 'cloud-multi-tenant' || modeRaw === 'cloud';
      const publicSignupEnabled = isCloudMultiTenant
        ? !envFlagFalse(explicitPublicSignup)
        : envFlagTrue(explicitPublicSignup);
      const guestEnv = process.env.NEBULALOOM_GUEST_QUICK_TRY;
      const guestQuickTryEnabled =
        guestEnv !== undefined && guestEnv.trim() !== ''
          ? envFlagTrue(guestEnv)
          : isCloudMultiTenant
            ? false
            : publicSignupEnabled;
      const deploymentMode: 'self-hosted' | 'sandbox' | 'cloud-multi-tenant' = isCloudMultiTenant
        ? 'cloud-multi-tenant'
        : modeRaw === 'sandbox' || publicSignupEnabled || guestQuickTryEnabled
          ? 'sandbox'
          : 'self-hosted';
      const lobbyEnv = process.env.NEBULALOOM_PUBLIC_LOBBY;
      const publicLobbyEnabled =
        lobbyEnv !== undefined && lobbyEnv.trim() !== ''
          ? !envFlagFalse(lobbyEnv) && envFlagTrue(lobbyEnv)
          : deploymentMode === 'sandbox' && publicSignupEnabled;
      const lobbyName =
        (process.env.NEBULALOOM_PUBLIC_LOBBY_NAME ?? '').trim() || 'NebulaLoom 官方体验大厅';
      const customBanner = (process.env.NEBULALOOM_DEMO_BANNER ?? '').trim();
      const maxWorkspaceMembers = parseNonNegativeIntEnv(
        process.env.NEBULALOOM_MAX_WORKSPACE_MEMBERS,
        deploymentMode === 'cloud-multi-tenant'
          ? 50
          : deploymentMode === 'sandbox'
            ? 10
            : 0
      );
      const guestTtlHours =
        deploymentMode === 'cloud-multi-tenant'
          ? parseNonNegativeIntEnv(process.env.NEBULALOOM_GUEST_TTL_HOURS, 0)
          : parseNonNegativeIntEnv(process.env.NEBULALOOM_GUEST_TTL_HOURS, 72);
      const demoBanner =
        customBanner ||
        (deploymentMode === 'sandbox' && (publicSignupEnabled || guestQuickTryEnabled)
          ? `官方多团队体验环境 · 单体验团队上限 ${maxWorkspaceMembers > 0 ? maxWorkspaceMembers : 10} 人，临时体验数据 ${guestTtlHours > 0 ? `${guestTtlHours} 小时` : '定期'}无活跃自动清理，正式使用请私有化部署（可随时一键加入「官方体验大厅」与他人联调）`
          : null);
      return {
        deploymentMode,
        publicSignupEnabled,
        guestQuickTryEnabled,
        publicLobbyWorkspaceId: publicLobbyEnabled ? PUBLIC_LOBBY_WS : null,
        publicLobbyWorkspaceName: publicLobbyEnabled ? lobbyName : null,
        demoBanner,
        maxWorkspaceMembers,
        guestTtlHours,
      };
    };

    const assertWorkspaceMemberLimit = async (
      workspaceId: string,
      actor?: Principal | null,
      additionalCount = 1
    ): Promise<void> => {
      if (actor?.isServerAdmin === true) return;
      if (workspaceId === PUBLIC_LOBBY_WS) return;
      const cfg = readPublicDemoConfig();
      const wsQuotaRows = await ctx.db.query<{ max_members_override: number | null }>(
        `SELECT max_members_override FROM workspaces WHERE id = $1`,
        [workspaceId]
      );
      const override = wsQuotaRows[0]?.max_members_override;
      const limit =
        typeof override === 'number' && Number.isFinite(override) && override > 0
          ? override
          : (cfg.maxWorkspaceMembers ?? 0);
      if (limit <= 0) return;
      const rows = await ctx.db.query<{ cnt: number | string }>(
        `SELECT COUNT(*)::int AS cnt FROM workspace_memberships WHERE workspace_id = $1 AND status = 'active'`,
        [workspaceId]
      );
      const currentCount = Number(rows[0]?.cnt ?? 0);
      if (currentCount + additionalCount > limit) {
        throw new Error(
          `当前团队成员数已达上限（最多支持 ${limit} 名成员）。如需扩大成员配额，请联系平台管理员扩容或使用私有化部署。`
        );
      }
    };

    const deleteGuestCascade = async (guestId: string): Promise<void> => {
      await ctx.db.query('DELETE FROM sessions WHERE user_id = $1', [guestId]);
      await ctx.db.query('DELETE FROM workspace_memberships WHERE user_id = $1', [guestId]);
      const ownedWorkspaces = await ctx.db.query<{ id: string }>(
        `SELECT id FROM workspaces
         WHERE owner_user_id = $1 AND id NOT IN ($2, $3)`,
        [guestId, DEFAULT_WS, PUBLIC_LOBBY_WS]
      );
      for (const ws of ownedWorkspaces) {
        const rem = await ctx.db.query<{ cnt: number | string }>(
          `SELECT COUNT(*)::int AS cnt FROM workspace_memberships WHERE workspace_id = $1 AND status = 'active'`,
          [ws.id]
        );
        if (Number(rem[0]?.cnt ?? 0) === 0) {
          await ctx.db.query('DELETE FROM workspace_memberships WHERE workspace_id = $1', [ws.id]);
          await ctx.db.query('DELETE FROM roles WHERE workspace_id = $1', [ws.id]);
          await ctx.db.query('DELETE FROM departments WHERE workspace_id = $1', [ws.id]);
          await ctx.db.query('DELETE FROM workspaces WHERE id = $1', [ws.id]);
        }
      }
      await ctx.db.query('DELETE FROM users WHERE id = $1 AND is_guest = TRUE AND is_server_admin = FALSE', [
        guestId,
      ]);
    };

    const pruneStaleGuests = async (reserveSlots = 0): Promise<{ removedCount: number }> => {
      const cfg = readPublicDemoConfig();
      if (!cfg.guestQuickTryEnabled) return { removedCount: 0 };
      const ttlHours = cfg.guestTtlHours ?? 72;
      const maxGuestAccounts = parseNonNegativeIntEnv(process.env.NEBULALOOM_MAX_GUEST_ACCOUNTS, 200);
      const toEvict = new Set<string>();

      if (ttlHours > 0) {
        const cutoffIso = new Date(Date.now() - ttlHours * 3600_000).toISOString();
        const expired = await ctx.db.query<{ id: string }>(
          `SELECT id FROM users
           WHERE is_guest = TRUE
             AND is_server_admin = FALSE
             AND COALESCE(last_login_at, created_at) < $1::timestamptz`,
          [cutoffIso]
        );
        for (const r of expired) toEvict.add(r.id);
      }

      for (const id of toEvict) {
        await deleteGuestCascade(id);
      }

      let removedCount = toEvict.size;

      if (maxGuestAccounts > 0) {
        const remaining = await ctx.db.query<{ id: string }>(
          `SELECT id FROM users
           WHERE is_guest = TRUE AND is_server_admin = FALSE
           ORDER BY COALESCE(last_login_at, created_at) ASC, id ASC`
        );
        const overflow = remaining.length + reserveSlots - maxGuestAccounts;
        if (overflow > 0) {
          for (const victim of remaining.slice(0, overflow)) {
            await deleteGuestCascade(victim.id);
            removedCount += 1;
          }
        }
      }

      if (removedCount > 0) {
        ctx.logger.info('Pruned stale guest sandbox accounts', { removedCount, reserveSlots });
      }
      return { removedCount };
    };

    const ensurePublicLobbyWorkspace = async (): Promise<WorkspaceRow> => {
      const cfg = readPublicDemoConfig();
      const lobbyName = cfg.publicLobbyWorkspaceName || 'NebulaLoom 官方体验大厅';
      const existing = await ctx.db.query<WorkspaceRow>(
        'SELECT * FROM workspaces WHERE id = $1',
        [PUBLIC_LOBBY_WS]
      );
      if (existing[0]) {
        await seedWorkspaceBaseline(PUBLIC_LOBBY_WS, lobbyName);
        await syncNewPluginDefaultPermissions(PUBLIC_LOBBY_WS);
        return existing[0];
      }
      await ctx.db.query(
        `INSERT INTO workspaces (id, slug, name, description, owner_user_id, invite_code, status)
         VALUES ($1, 'public-lobby', $2, '面向所有体验者的公开多人群聊、协同文档与会议体验大厅', 'system', $3, 'active')
         ON CONFLICT (id) DO NOTHING`,
        [PUBLIC_LOBBY_WS, lobbyName, generateInviteCode()]
      );
      await seedWorkspaceBaseline(PUBLIC_LOBBY_WS, lobbyName);
      await syncNewPluginDefaultPermissions(PUBLIC_LOBBY_WS);
      const rows = await ctx.db.query<WorkspaceRow>('SELECT * FROM workspaces WHERE id = $1', [
        PUBLIC_LOBBY_WS,
      ]);
      return rows[0]!;
    };

    const PERSONAL_WS = '__personal__';

    const generate6DigitCode = (): string => {
      const n = parseInt(randomUUID().replace(/-/g, '').slice(0, 8), 16) % 900000;
      return String(100000 + n);
    };

    const isPlaceholderEmail = (email?: string | null): boolean => {
      if (!email) return true;
      const e = email.trim().toLowerCase();
      return (
        !e ||
        e.endsWith('@company.local') ||
        e.endsWith('@demo.nebulaloom.local') ||
        e.endsWith('@guest.nebulaloom.local') ||
        e.endsWith('@federated.local')
      );
    };

    const assertNotOrgManagedForMultiOrg = async (userId: string): Promise<void> => {
      const rows = await ctx.db.query<{ account_scope: string | null }>(
        `SELECT account_scope FROM users WHERE id = $1 LIMIT 1`,
        [userId]
      );
      if (rows[0]?.account_scope === 'org_managed') {
        const err = new Error(
          '当前账号为「组织受管账号」，归属原组织管理。为保障跨组织账号安全，请先绑定个人邮箱升级为个人全局账号后再创建或加入其他组织。'
        );
        err.name = 'PermissionDeniedError';
        throw err;
      }
    };

    const allocateGlobalUsername = async (preferredRaw: string): Promise<string> => {
      const base =
        preferredRaw
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, '_')
          .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
          .slice(0, 24) || 'user';
      const reserved = new Set(['admin', 'root', 'system', 'owner', 'superadmin']);
      let candidate = reserved.has(base) ? `${base}_${randomUUID().slice(0, 4)}` : base;
      if (candidate.length < 3) candidate = `${candidate}_${randomUUID().slice(0, 4)}`;
      for (let attempt = 0; attempt < 8; attempt++) {
        const hit = await ctx.db.query<{ id: string }>(
          'SELECT id FROM users WHERE LOWER(username) = $1 LIMIT 1',
          [candidate]
        );
        if (hit.length === 0) return candidate;
        candidate = `${base.slice(0, 22)}_${randomUUID().slice(0, 5)}`;
      }
      return `usr_${randomUUID().slice(0, 10)}`;
    };

    const allocateOrgUsername = async (workspaceId: string, preferredRaw: string): Promise<string> => {
      const base =
        preferredRaw
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, '_')
          .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
          .slice(0, 24) || 'member';
      let candidate = base.length >= 2 ? base : `${base}_${randomUUID().slice(0, 4)}`;
      for (let attempt = 0; attempt < 8; attempt++) {
        const hit = await ctx.db.query<{ user_id: string }>(
          'SELECT user_id FROM workspace_memberships WHERE workspace_id = $1 AND LOWER(org_username) = $2 LIMIT 1',
          [workspaceId, candidate]
        );
        if (hit.length === 0) return candidate;
        candidate = `${base.slice(0, 22)}_${randomUUID().slice(0, 4)}`;
      }
      return `m_${randomUUID().slice(0, 8)}`;
    };

    const ensureExternalCollaboratorRole = async (wsId: string): Promise<void> => {
      const existing = await ctx.db.query<{ id: string }>(
        `SELECT id FROM roles WHERE workspace_id = $1 AND role_key = 'external_collaborator' LIMIT 1`,
        [wsId]
      );
      if (existing.length > 0) return;
      await ctx.db.query(
        `INSERT INTO roles (id, workspace_id, role_key, name, description, permissions_json, is_system)
         VALUES ($1, $2, 'external_collaborator', '外部联邦协作者', '跨站点加入的受限外部协作者：仅可参与受邀协作群、共享文档与会议，禁止查看内部通讯录与管理功能', $3, TRUE)
         ON CONFLICT (workspace_id, role_key) DO NOTHING`,
        [
          roleIdFor(wsId, 'external_collaborator'),
          wsId,
          JSON.stringify(['im.chat.read', 'im.message.send', 'docs.read', 'rtc.call.join']),
        ]
      );
    };

    const issueEmailVerificationToken = async (
      userId: string,
      email: string,
      purpose = 'signup'
    ): Promise<EmailVerificationPayload> => {
      const token = generateSecureToken(24);
      const code = generate6DigitCode();
      const expiresAt = new Date(Date.now() + 24 * 3600_000).toISOString();
      await ctx.db.query(
        `INSERT INTO email_verification_tokens (token_hash, user_id, email, code_6digit, purpose, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [sha256Hex(token), userId, email.toLowerCase(), code, purpose, expiresAt]
      );
      return { email: email.toLowerCase(), code, token, expiresAt };
    };

    const buildPersonalPrincipal = (u: {
      id: string;
      username: string;
      display_name: string;
      email: string | null;
      is_server_admin?: boolean;
      is_guest?: boolean;
      must_change_password?: boolean;
    }): Principal => ({
      id: u.id,
      workspaceId: PERSONAL_WS,
      type: 'user',
      username: u.username,
      displayName: u.display_name,
      email: u.email ?? undefined,
      departmentId: null,
      roles: ['member'],
      permissions: ['core.ai.use'],
      isLocalSingleUser: false,
      isServerAdmin: Boolean(u.is_server_admin),
      isGuest: Boolean(u.is_guest),
      mustChangePassword: Boolean(u.must_change_password),
    });

    const provisionSandboxAccount = async (opts: {
      username: string;
      displayName: string;
      email: string;
      password: string;
      isGuest: boolean;
      orgName?: string;
      createOrg?: boolean;
      inviteCode?: string;
      requireEmailVerification?: boolean;
      emailVerified?: boolean;
    }): Promise<PublicSignupSessionResult> => {
      const cfg = readPublicDemoConfig();
      const isPermanentCloudOrg = !opts.isGuest && cfg.deploymentMode === 'cloud-multi-tenant';
      const id = `usr_${randomUUID().slice(0, 10)}`;
      const hash = hashPassword(opts.password);
      const emailVerified = opts.emailVerified ?? !opts.requireEmailVerification;

      let targetInviteWs: WorkspaceRow | null = null;
      const cleanInvite = String(opts.inviteCode ?? '').trim().toUpperCase();
      if (cleanInvite) {
        const wsRows = await ctx.db.query<WorkspaceRow>(
          `SELECT * FROM workspaces WHERE UPPER(invite_code) = $1 AND status = 'active'`,
          [cleanInvite]
        );
        targetInviteWs = wsRows[0] ?? null;
        if (!targetInviteWs) {
          throw new Error('邀请码无效或目标组织不存在，请确认后再注册');
        }
        await assertWorkspaceMemberLimit(targetInviteWs.id, null, 1);
      }

      const shouldCreateOwnOrg = !targetInviteWs && opts.createOrg !== false;
      let wsId: string | null = null;
      let createdWsName = '';
      let createdWsSlug = '';
      let createdWsDesc = '';
      let createdInviteCode = '';

      if (shouldCreateOwnOrg) {
        wsId = `ws_${randomUUID().slice(0, 8)}`;
        const customOrgName = String(opts.orgName ?? '').trim();
        createdWsName = (
          customOrgName ||
          (isPermanentCloudOrg ? `${opts.displayName} 的工作空间` : `${opts.displayName} 的体验空间`)
        ).slice(0, 60);
        const slugPrefix = isPermanentCloudOrg ? 'org' : 'sandbox';
        const baseSlug = customOrgName
          ? slugifyWorkspace(customOrgName)
          : `${slugPrefix}-${opts.username.replace(/[^a-z0-9]+/g, '-').slice(0, 18)}`;
        createdWsSlug = `${baseSlug.slice(0, 24)}-${randomUUID().slice(0, 5)}`;
        createdWsDesc = isPermanentCloudOrg
          ? '独立组织工作空间 · 支持组织级独立插件、BYOK 密钥与严格数据隔离'
          : '个人独立隔离体验空间 · 可邀请好友加入联调，与其他体验者数据严格隔离';
        createdInviteCode = generateInviteCode();

        await ctx.db.query(
          `INSERT INTO workspaces (id, slug, name, description, owner_user_id, invite_code, status)
           VALUES ($1, $2, $3, $4, $5, $6, 'active')`,
          [wsId, createdWsSlug, createdWsName, createdWsDesc, id, createdInviteCode]
        );
        await seedWorkspaceBaseline(wsId, createdWsName);
        await syncNewPluginDefaultPermissions(wsId);
      } else if (targetInviteWs) {
        wsId = targetInviteWs.id;
        await seedWorkspaceBaseline(wsId, targetInviteWs.name);
        await syncNewPluginDefaultPermissions(wsId);
      }

      const assignedRole = shouldCreateOwnOrg ? ['admin'] : ['member'];
      const assignedDept = wsId
        ? shouldCreateOwnOrg
          ? rootDeptIdFor(wsId)
          : defaultMemberDeptIdFor(wsId)
        : null;

      await ctx.db.query(
        `INSERT INTO users
         (id, workspace_id, username, display_name, email, password_hash, department_id, roles_json, direct_grants_json, direct_denies_json, status, is_server_admin, is_guest, email_verified, account_scope, last_login_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '[]', '[]', 'active', FALSE, $9, $10, 'global', NOW())`,
        [
          id,
          wsId,
          opts.username,
          opts.displayName,
          opts.email,
          hash,
          assignedDept,
          JSON.stringify(assignedRole),
          opts.isGuest,
          emailVerified,
        ]
      );

      if (wsId) {
        const orgUsername = await allocateOrgUsername(wsId, opts.username);
        await ctx.db.query(
          `INSERT INTO workspace_memberships
           (workspace_id, user_id, department_id, roles_json, direct_grants_json, direct_denies_json, org_username, org_display_name, membership_type, status)
           VALUES ($1, $2, $3, $4, '[]', '[]', $5, $6, 'local', 'active')`,
          [wsId, id, assignedDept, JSON.stringify(assignedRole), orgUsername, opts.displayName]
        );
      }

      const allWs = wsId ? await listUserWorkspaces(id) : [];
      const workspace: WorkspaceSummary | null = wsId
        ? (allWs.find((w) => w.id === wsId) ?? {
            id: wsId,
            slug: targetInviteWs?.slug ?? createdWsSlug,
            name: targetInviteWs?.name ?? createdWsName,
            description: targetInviteWs?.description ?? createdWsDesc,
            ownerUserId: targetInviteWs?.owner_user_id ?? id,
            roleKeys: assignedRole,
            memberCount: 1,
            inviteCode: shouldCreateOwnOrg ? createdInviteCode : undefined,
            status: 'active',
            createdAt: new Date().toISOString(),
          })
        : null;

      if (!emailVerified) {
        const verification = await issueEmailVerificationToken(id, opts.email, 'signup');
        await ctx.security.audit({
          principal: buildPersonalPrincipal({
            id,
            username: opts.username,
            display_name: opts.displayName,
            email: opts.email,
            is_guest: opts.isGuest,
          }),
          action: 'auth.register.pending_verification',
          resource: wsId ?? id,
          decision: 'allow',
          metadata: { username: opts.username, workspaceId: wsId, joinedByInvite: Boolean(targetInviteWs) },
        });
        return {
          session: null,
          workspace,
          requiresEmailVerification: true,
          verification,
        };
      }

      let session: AuthSession;
      if (wsId) {
        const member = (await loadMemberRow(wsId, id))!;
        session = await issueSession(member, wsId);
      } else {
        const token = generateSecureToken(32);
        const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
        await ctx.db.query(
          'INSERT INTO sessions (token_hash, user_id, active_workspace_id, expires_at) VALUES ($1, $2, $3, $4)',
          [sha256Hex(token), id, PERSONAL_WS, expiresAt]
        );
        session = {
          token,
          principal: buildPersonalPrincipal({
            id,
            username: opts.username,
            display_name: opts.displayName,
            email: opts.email,
            is_guest: opts.isGuest,
          }),
          expiresAt,
        };
      }

      await ctx.security.audit({
        principal: session.principal,
        action: opts.isGuest ? 'auth.guest_quick_try' : 'auth.public_register',
        resource: wsId ?? id,
        decision: 'allow',
        metadata: {
          username: opts.username,
          isGuest: opts.isGuest,
          workspaceId: wsId,
          joinedByInvite: Boolean(targetInviteWs),
        },
      });
      return {
        session,
        workspace,
        ...(opts.isGuest ? { credentials: { username: opts.username, password: opts.password } } : {}),
      };
    };

    const loadMemberRow = async (
      workspaceId: string,
      userId: string
    ): Promise<MembershipJoinedRow | null> => {
      const rows = await ctx.db.query<MembershipJoinedRow>(
        `${MEMBER_SELECT} WHERE m.workspace_id = $1 AND m.user_id = $2`,
        [workspaceId, userId]
      );
      return rows[0] ?? null;
    };

    const getWorkspaceCreationPolicy = async (): Promise<WorkspaceCreationPolicy> => {
      const rows = await ctx.db.query<{ value_json: string }>(
        `SELECT value_json FROM auth_system_settings WHERE key = 'workspace_creation_policy'`
      );
      if (rows[0]?.value_json) {
        try {
          const parsed = JSON.parse(rows[0].value_json) as { allowMemberCreateWorkspace?: boolean };
          return { allowMemberCreateWorkspace: Boolean(parsed.allowMemberCreateWorkspace) };
        } catch {
          // fallback
        }
      }
      return { allowMemberCreateWorkspace: false };
    };

    const listUserWorkspaces = async (userId: string): Promise<WorkspaceSummary[]> => {
      const rows = await ctx.db.query<
        WorkspaceRow & { roles_json: string; member_count: string }
      >(
        `SELECT w.*, m.roles_json,
                (SELECT COUNT(*)::text FROM workspace_memberships mc WHERE mc.workspace_id = w.id AND mc.status = 'active') AS member_count
         FROM workspace_memberships m
         JOIN workspaces w ON w.id = m.workspace_id
         WHERE m.user_id = $1 AND m.status = 'active' AND w.status = 'active'
         ORDER BY CASE WHEN w.id = 'ws_default' THEN 0 ELSE 1 END, w.created_at ASC`,
        [userId]
      );
      return rows.map((r) => {
        const roleKeys = parseStringArray(r.roles_json);
        const isWsAdmin = roleKeys.includes('admin') || roleKeys.includes('owner');
        return {
          id: r.id,
          slug: r.slug,
          name: r.name,
          description: r.description ?? undefined,
          ownerUserId: r.owner_user_id,
          roleKeys,
          memberCount: Number(r.member_count ?? 0),
          inviteCode: isWsAdmin ? (r.invite_code ?? undefined) : undefined,
          status: r.status,
          createdAt: typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
        };
      });
    };

    const assertRetainsActiveAdmin = async (
      workspaceId: string,
      simulateChange: (user: UserRow) => { status: 'active' | 'disabled'; roles: string[] }
    ): Promise<void> => {
      const allUsers = await ctx.db.query<UserRow>(
        `${MEMBER_SELECT} WHERE m.workspace_id = $1`,
        [workspaceId]
      );
      let activeAdmins = 0;
      for (const u of allUsers) {
        const next = simulateChange(u);
        if (next.status === 'active' && next.roles.includes('admin')) {
          activeAdmins++;
        }
      }
      if (activeAdmins === 0) {
        throw new Error('当前团队至少必须保留 1 名处于启用状态的超级管理员（admin），操作已阻止以防锁定');
      }
    };

    const userRowToPrincipal = async (row: UserRow): Promise<Principal> => {
      const roles = parseStringArray(row.roles_json);
      const directGrants = parseStringArray(row.direct_grants_json);
      const directDenies = parseStringArray(row.direct_denies_json);
      const isServerAdmin = Boolean(row.is_server_admin);
      const permissions = await resolveEffectivePermissions(
        row.workspace_id,
        roles,
        directGrants,
        directDenies,
        isServerAdmin
      );
      return {
        id: row.id,
        workspaceId: row.workspace_id,
        type: 'user',
        username: row.org_username || row.username,
        displayName: row.org_display_name || row.display_name,
        email: row.email ?? undefined,
        departmentId: row.department_id,
        roles,
        permissions,
        isLocalSingleUser: false,
        isServerAdmin,
        isGuest: Boolean(row.is_guest),
        homeServer: row.home_server ?? undefined,
        federatedHandle: row.federated_handle ?? undefined,
        isExternal: row.membership_type === 'federated_external',
        mustChangePassword: Boolean(row.must_change_password),
      };
    };

    const serializeDirectoryUser = (r: UserRow, activeSessionCount?: number): DirectoryUser => ({
      id: r.id,
      workspaceId: r.workspace_id,
      username: r.org_username || r.username,
      displayName: r.org_display_name || r.display_name,
      orgUsername: r.org_username || r.username,
      orgDisplayName: r.org_display_name || r.display_name,
      loginHandle: r.username,
      membershipType: r.membership_type || 'local',
      homeServer: r.home_server ?? null,
      federatedHandle: r.federated_handle ?? null,
      email: r.email ?? undefined,
      phone: r.phone ?? undefined,
      jobTitle: r.job_title ?? undefined,
      employeeNo: r.employee_no ?? undefined,
      departmentId: r.department_id,
      roles: parseStringArray(r.roles_json),
      directGrants: parseStringArray(r.direct_grants_json),
      directDenies: parseStringArray(r.direct_denies_json),
      status: r.status,
      lastLoginAt: toIsoOrNull(r.last_login_at),
      activeSessionCount,
      createdAt: typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
    });

    const issueSession = async (userRow: UserRow, activeWorkspaceId?: string): Promise<AuthSession> => {
      const targetWs = activeWorkspaceId || userRow.workspace_id || DEFAULT_WS;
      const member = (await loadMemberRow(targetWs, userRow.id)) ?? userRow;
      const token = generateSecureToken(32);
      const tokenHash = sha256Hex(token);
      const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
      await ctx.db.query(
        'INSERT INTO sessions (token_hash, user_id, active_workspace_id, expires_at) VALUES ($1, $2, $3, $4)',
        [tokenHash, userRow.id, member.workspace_id, expiresAt]
      );
      const principal = await userRowToPrincipal(member);
      return { token, principal, expiresAt };
    };

    const resolveLocalInvite = async (actor: Principal, inviteCodeRaw: string) => {
      await assertNotOrgManagedForMultiOrg(actor.id);
      const code = String(inviteCodeRaw ?? '').trim().toUpperCase();
      if (!code) throw new Error('请输入有效的团队邀请码');
      const wsRows = await ctx.db.query<WorkspaceRow>(
        `SELECT * FROM workspaces WHERE UPPER(invite_code) = $1 AND status = 'active'`,
        [code]
      );
      const ws = wsRows[0];
      if (!ws) throw new Error('邀请码无效或团队不存在，请向团队管理员确认最新邀请码');

      const existing = await loadMemberRow(ws.id, actor.id);
      if (existing) {
        if (existing.status !== 'active') {
          throw new Error('您在该团队中的成员状态已被停用，请联系该团队管理员恢复');
        }
      } else {
        await assertWorkspaceMemberLimit(ws.id, actor, 1);
      }
      return { ws, existing };
    };

    const resolveFederatedInvite = async (
      input: Pick<FederatedOrgJoinInput, 'inviteCode' | 'originDomain'>
    ) => {
      const code = String(input.inviteCode ?? '').trim().toUpperCase();
      const originDomain = String(input.originDomain ?? '').trim().toLowerCase();
      if (!code || !originDomain) {
        throw new Error('缺少跨站入组必要参数（inviteCode / originDomain / remoteUsername）');
      }
      const wsRows = await ctx.db.query<WorkspaceRow>(
        `SELECT * FROM workspaces WHERE UPPER(invite_code) = $1 AND status = 'active' LIMIT 1`,
        [code]
      );
      const ws = wsRows[0];
      if (!ws) {
        throw new Error('组织邀请码无效或目标组织未启用');
      }
      const policy = await identityProvider.getWorkspaceFederationPolicy!(ws.id);
      if (!policy.allowExternalJoin || policy.mode === 'closed') {
        const err = new Error('目标组织已关闭外部站点联邦接入');
        err.name = 'PermissionDeniedError';
        throw err;
      }
      if (policy.denylistDomains.includes(originDomain)) {
        const err = new Error(`目标组织已屏蔽来源站点 ${originDomain}`);
        err.name = 'PermissionDeniedError';
        throw err;
      }
      if (policy.mode === 'allowlist' && !policy.allowlistDomains.includes(originDomain)) {
        const err = new Error(`来源站点 ${originDomain} 不在目标组织的外部接入白名单中`);
        err.name = 'PermissionDeniedError';
        throw err;
      }

      return { ws, policy, originDomain };
    };

    const identityProvider: IdentityProviderContract = {
      previewWorkspaceInvite: async (actor, code) => {
        const { ws } = await resolveLocalInvite(actor, code);
        return { name: ws.name };
      },
      previewFederatedOrgInvite: async (input) => {
        // Capacity depends on existing membership. Never send user identity until consent.
        const { ws } = await resolveFederatedInvite(input);
        return { name: ws.name };
      },
      mode: 'multi-user',
      hasUsers: async () => {
        const rows = await ctx.db.query<{ c: string }>('SELECT COUNT(*)::text AS c FROM users');
        return Number(rows[0]?.c ?? 0) > 0;
      },
      resolveSession: async (token?: string | null, preferredWorkspaceId?: string | null) => {
        if (!token) return null;
        const tokenHash = sha256Hex(token);
        const sessRows = await ctx.db.query<{
          user_id: string;
          active_workspace_id: string | null;
          expires_at: Date | string;
          account_status: string;
        }>(
          `SELECT s.user_id, s.active_workspace_id, s.expires_at, u.status AS account_status
           FROM sessions s
           JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = $1`,
          [tokenHash]
        );
        const sess = sessRows[0];
        if (!sess || sess.account_status !== 'active') return null;
        const expiresAtMs = new Date(sess.expires_at).getTime();
        if (expiresAtMs <= Date.now()) {
          await ctx.db.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
          return null;
        }
        // Sliding session renewal: automatically extend active sessions when < 15 days remain
        if (expiresAtMs - Date.now() < SESSION_RENEW_THRESHOLD_MS) {
          const renewedExpiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
          await ctx.db
            .query('UPDATE sessions SET expires_at = $1 WHERE token_hash = $2', [
              renewedExpiresAt,
              tokenHash,
            ])
            .catch(() => {});
        }

        const candidateWsIds = uniqueStrings([
          preferredWorkspaceId ?? '',
          sess.active_workspace_id ?? '',
        ]);
        for (const wsId of candidateWsIds) {
          const activeRows = await ctx.db.query<MembershipJoinedRow>(
            `${MEMBER_SELECT}
             JOIN workspaces w ON w.id = m.workspace_id
             WHERE m.workspace_id = $1 AND m.user_id = $2 AND m.status = 'active' AND w.status = 'active'`,
            [wsId, sess.user_id]
          );
          if (activeRows[0]) {
            return userRowToPrincipal(activeRows[0]);
          }
        }
        // Fallback to any active workspace membership for this user
        const fallbackRows = await ctx.db.query<MembershipJoinedRow>(
          `${MEMBER_SELECT}
           JOIN workspaces w ON w.id = m.workspace_id
           WHERE m.user_id = $1 AND m.status = 'active' AND w.status = 'active'
           ORDER BY CASE WHEN m.workspace_id = 'ws_default' THEN 0 ELSE 1 END, m.joined_at ASC
           LIMIT 1`,
          [sess.user_id]
        );
        const fallback = fallbackRows[0];
        if (!fallback) {
          const anyMembership = await ctx.db.query<{ c: string }>(
            `SELECT COUNT(*)::text AS c FROM workspace_memberships WHERE user_id = $1`,
            [sess.user_id]
          );
          if (Number(anyMembership[0]?.c ?? 0) > 0) return null;
          const personalRows = await ctx.db.query<{
            id: string;
            username: string;
            display_name: string;
            email: string | null;
            is_server_admin: boolean;
            is_guest: boolean;
            must_change_password: boolean;
          }>(
            `SELECT id, username, display_name, email, is_server_admin, is_guest, must_change_password
             FROM users WHERE id = $1 AND status = 'active'`,
            [sess.user_id]
          );
          if (!personalRows[0]) return null;
          return buildPersonalPrincipal(personalRows[0]);
        }
        await ctx.db.query(
          'UPDATE sessions SET active_workspace_id = $1 WHERE token_hash = $2',
          [fallback.workspace_id, tokenHash]
        );
        return userRowToPrincipal(fallback);
      },
      authenticate: async (creds: AuthCredentials) => {
        const identifier = creds.username.trim().toLowerCase();
        let rows = await ctx.db.query<UserRow>(
          'SELECT * FROM users WHERE LOWER(username) = $1 LIMIT 1',
          [identifier]
        );
        if (rows.length === 0 && identifier.includes('@')) {
          rows = await ctx.db.query<UserRow>(
            `SELECT * FROM users WHERE LOWER(email) = $1 AND account_scope = 'global' LIMIT 1`,
            [identifier]
          );
          if (rows.length === 0) {
            const atIdx = identifier.lastIndexOf('@');
            const orgUserPart = identifier.slice(0, atIdx);
            const orgSlugPart = identifier.slice(atIdx + 1);
            if (orgUserPart && orgSlugPart) {
              rows = await ctx.db.query<UserRow>(
                `SELECT u.* FROM users u
                 JOIN workspace_memberships m ON m.user_id = u.id
                 JOIN workspaces w ON w.id = m.workspace_id
                 WHERE LOWER(m.org_username) = $1 AND LOWER(w.slug) = $2
                 LIMIT 1`,
                [orgUserPart, orgSlugPart]
              );
            }
          }
        } else if (rows.length === 0 && identifier && !identifier.includes('@')) {
          const candidates = await ctx.db.query<UserRow>(
            `SELECT DISTINCT u.* FROM users u
             JOIN workspace_memberships m ON m.user_id = u.id
             WHERE LOWER(m.org_username) = $1 AND m.status = 'active'
             LIMIT 2`,
            [identifier]
          );
          if (candidates.length === 1) {
            rows = candidates;
          } else if (candidates.length > 1) {
            throw new Error(
              `存在多个组织使用相同成员名「${identifier}」，请使用完整账号（如 ${identifier}@组织标识）或邮箱登录`
            );
          }
        }
        const user = rows[0];
        if (!user || !verifyPassword(creds.password, user.password_hash)) {
          throw new Error('账号或密码错误');
        }
        if (user.status !== 'active') {
          throw new Error('该账号已被管理员停用，请联系组织管理员');
        }
        if (user.email_verified === false) {
          const err = new Error('该邮箱账号尚未激活，请先查收注册激活邮件并输入 6 位验证码');
          err.name = 'EmailNotVerifiedError';
          throw err;
        }
        const activeMemberships = await ctx.db.query<MembershipJoinedRow>(
          `${MEMBER_SELECT}
           JOIN workspaces w ON w.id = m.workspace_id
           WHERE m.user_id = $1 AND m.status = 'active' AND w.status = 'active'
           ORDER BY CASE WHEN m.workspace_id = $2 THEN 0 ELSE 1 END, m.joined_at ASC
           LIMIT 1`,
          [user.id, user.workspace_id ?? '']
        );
        const primaryMember = activeMemberships[0];
        if (!primaryMember) {
          const anyMembership = await ctx.db.query<{ c: string }>(
            `SELECT COUNT(*)::text AS c FROM workspace_memberships WHERE user_id = $1`,
            [user.id]
          );
          if (Number(anyMembership[0]?.c ?? 0) > 0) {
            throw new Error('该账号在所有团队中均已被停用或组织已冻结，请联系管理员');
          }
          await ctx.db.query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [user.id]);
          const token = generateSecureToken(32);
          const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
          await ctx.db.query(
            'INSERT INTO sessions (token_hash, user_id, active_workspace_id, expires_at) VALUES ($1, $2, $3, $4)',
            [sha256Hex(token), user.id, PERSONAL_WS, expiresAt]
          );
          return {
            token,
            principal: buildPersonalPrincipal(user),
            expiresAt,
          };
        }
        await ctx.db.query('UPDATE users SET last_login_at = NOW() WHERE id = $1', [user.id]);
        return issueSession(
          { ...primaryMember, last_login_at: new Date().toISOString() },
          primaryMember.workspace_id
        );
      },
      revokeSession: async (token: string) => {
        await ctx.db.query('DELETE FROM sessions WHERE token_hash = $1', [sha256Hex(token)]);
      },
      resetPasswordLocal: async (input: LocalPasswordResetInput): Promise<LocalPasswordResetResult> => {
        const newPassword = String(input.newPassword ?? '');
        if (newPassword.length < 6 || newPassword.length > 128) {
          throw new Error('新密码长度需为 6-128 位');
        }
        const forceChangePassword = input.forceChangePassword ?? true;
        const oneShotKey = input.oneShotKey?.trim() || null;

        // Check one-shot consumption ledger BEFORE mutating anything
        let consumedMap: Record<string, { appliedAt: string; userId: string; username: string }> = {};
        if (oneShotKey) {
          const rows = await ctx.db.query<{ value_json: string }>(
            `SELECT value_json FROM auth_system_settings WHERE key = 'local_password_reset_consumed'`
          );
          if (rows[0]?.value_json) {
            try {
              const parsed = JSON.parse(rows[0].value_json) as Record<
                string,
                { appliedAt: string; userId: string; username: string }
              >;
              if (parsed && typeof parsed === 'object') {
                consumedMap = parsed;
              }
            } catch {
              consumedMap = {};
            }
          }
          const existingHit = consumedMap[oneShotKey];
          if (existingHit) {
            return {
              applied: false,
              alreadyConsumed: true,
              reason: 'one_shot_already_consumed',
              userId: existingHit.userId,
              username: existingHit.username,
              revokedSessionCount: 0,
              mustChangePassword: false,
            };
          }
        }

        // Resolve target account
        const normalizedUsername = input.username?.trim().toLowerCase() || '';
        let targetUser: UserRow | undefined;
        if (normalizedUsername) {
          const rows = await ctx.db.query<UserRow>('SELECT * FROM users WHERE username = $1', [
            normalizedUsername,
          ]);
          targetUser = rows[0];
        } else if (input.resolveDefaultAdmin) {
          const byAdminName = await ctx.db.query<UserRow>(
            `SELECT * FROM users WHERE username = 'admin' LIMIT 1`
          );
          targetUser = byAdminName[0];
          if (!targetUser) {
            const byServerAdmin = await ctx.db.query<UserRow>(
              `SELECT * FROM users WHERE is_server_admin = TRUE ORDER BY created_at ASC LIMIT 1`
            );
            targetUser = byServerAdmin[0];
          }
          if (!targetUser) {
            const byAdminRole = await ctx.db.query<UserRow>(
              `SELECT * FROM users WHERE roles_json LIKE '%"admin"%' ORDER BY created_at ASC LIMIT 1`
            );
            targetUser = byAdminRole[0];
          }
        }

        if (!targetUser) {
          if (input.source === 'env') {
            return {
              applied: false,
              reason: normalizedUsername ? `user_not_found:${normalizedUsername}` : 'admin_not_found',
              revokedSessionCount: 0,
              mustChangePassword: false,
            };
          }
          throw new Error(
            normalizedUsername
              ? `用户 @${normalizedUsername} 不存在`
              : '未找到可重置的管理员账号，请通过 --username 指定用户名'
          );
        }

        // Hash new password with scrypt, mark must_change_password, and revoke ALL active sessions
        const nextHash = hashPassword(newPassword);
        await ctx.db.query(
          'UPDATE users SET password_hash = $1, must_change_password = $2 WHERE id = $3',
          [nextHash, forceChangePassword, targetUser.id]
        );
        const revokedRows = await ctx.db.query<{ token_hash: string }>(
          'DELETE FROM sessions WHERE user_id = $1 RETURNING token_hash',
          [targetUser.id]
        );
        const revokedSessionCount = revokedRows.length;

        if (oneShotKey) {
          consumedMap[oneShotKey] = {
            appliedAt: new Date().toISOString(),
            userId: targetUser.id,
            username: targetUser.username,
          };
          await ctx.db.query(
            `INSERT INTO auth_system_settings (key, value_json, updated_at)
             VALUES ('local_password_reset_consumed', $1, NOW())
             ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = NOW()`,
            [JSON.stringify(consumedMap)]
          );
        }

        const recoveryPrincipal: Principal = {
          id: input.source === 'env' ? 'system:startup-recovery' : 'system:local-cli',
          workspaceId: targetUser.workspace_id || DEFAULT_WS,
          type: 'system',
          username: 'system',
          displayName:
            input.source === 'env' ? 'Startup Recovery Switch' : 'Local CLI Password Reset',
          roles: ['admin'],
          permissions: ['*'],
          isServerAdmin: true,
        };
        await ctx.security.audit({
          principal: recoveryPrincipal,
          action: 'auth.password.recovery_reset',
          resource: targetUser.id,
          decision: 'allow',
          reason:
            input.source === 'env'
              ? 'One-shot NEBULALOOM_RESET_ADMIN_PASSWORD startup recovery'
              : 'Local container/host CLI reset-password recovery',
          metadata: {
            targetUserId: targetUser.id,
            targetUsername: targetUser.username,
            source: input.source,
            forceChangePassword,
            revokedSessionCount,
            oneShot: Boolean(oneShotKey),
          },
        });

        return {
          applied: true,
          userId: targetUser.id,
          username: targetUser.username,
          workspaceId: targetUser.workspace_id || DEFAULT_WS,
          revokedSessionCount,
          mustChangePassword: forceChangePassword,
        };
      },
      listUserWorkspaces,
      switchSessionWorkspace: async (token: string, workspaceId: string) => {
        const tokenHash = sha256Hex(token);
        const sessRows = await ctx.db.query<{ user_id: string }>(
          'SELECT user_id FROM sessions WHERE token_hash = $1 AND expires_at > NOW()',
          [tokenHash]
        );
        const userId = sessRows[0]?.user_id;
        if (!userId) throw new Error('会话已失效，请重新登录');
        const wsRows = await ctx.db.query<WorkspaceRow>(
          `SELECT * FROM workspaces WHERE id = $1 AND status = 'active'`,
          [workspaceId]
        );
        if (wsRows.length === 0) throw new Error('目标团队不存在或已归档');
        const member = await loadMemberRow(workspaceId, userId);
        if (!member || member.status !== 'active') {
          throw new Error('您不是该团队的有效成员，无法切换');
        }
        await ctx.db.query(
          'UPDATE sessions SET active_workspace_id = $1 WHERE token_hash = $2',
          [workspaceId, tokenHash]
        );
        return userRowToPrincipal(member);
      },
      createWorkspace: async (
        actor: Principal,
        input: CreateWorkspaceInput,
        sessionToken?: string | null
      ) => {
        await assertNotOrgManagedForMultiOrg(actor.id);
        const policy = await getWorkspaceCreationPolicy();
        const isAdminActor =
          actor.isServerAdmin === true ||
          actor.workspaceId === PERSONAL_WS ||
          actor.roles.includes('admin') ||
          actor.roles.includes('owner') ||
          actor.permissions.includes('*') ||
          actor.permissions.includes('core.plugins.manage');
        if (!isAdminActor && !policy.allowMemberCreateWorkspace) {
          throw new Error('当前系统仅允许管理员创建新团队，可在组织权限设置中放开给普通成员');
        }
        const demoCfg = readPublicDemoConfig();
        if (!actor.isServerAdmin && (demoCfg.publicSignupEnabled || demoCfg.guestQuickTryEnabled)) {
          const maxWs = Math.max(1, Number(process.env.NEBULALOOM_MAX_USER_WORKSPACES ?? 3) || 3);
          const owned = await ctx.db.query<{ c: string }>(
            `SELECT COUNT(*)::text AS c FROM workspaces WHERE owner_user_id = $1 AND status = 'active'`,
            [actor.id]
          );
          if (Number(owned[0]?.c ?? 0) >= maxWs) {
            throw new Error(`体验环境每个账号最多创建 ${maxWs} 个独立团队空间`);
          }
        }
        const name = String(input.name ?? '').trim();
        const description = String(input.description ?? '').trim();
        if (!name || name.length > 60) {
          throw new Error('团队名称不能为空且不超过 60 字');
        }
        let slug = slugifyWorkspace(input.slug || name);
        const slugConflict = await ctx.db.query<{ id: string }>(
          'SELECT id FROM workspaces WHERE slug = $1',
          [slug]
        );
        if (slugConflict.length > 0) {
          slug = `${slug.slice(0, 24)}-${randomUUID().slice(0, 6)}`;
        }
        const wsId = `ws_${randomUUID().slice(0, 8)}`;
        const inviteCode = generateInviteCode();
        await ctx.db.query(
          `INSERT INTO workspaces (id, slug, name, description, owner_user_id, invite_code, status)
           VALUES ($1, $2, $3, $4, $5, $6, 'active')`,
          [wsId, slug, name, description, actor.id, inviteCode]
        );
        await seedWorkspaceBaseline(wsId, name);
        await syncNewPluginDefaultPermissions(wsId);
        await ctx.db.query(
          `INSERT INTO workspace_memberships
           (workspace_id, user_id, department_id, roles_json, direct_grants_json, direct_denies_json, status)
           VALUES ($1, $2, $3, $4, '[]', '[]', 'active')`,
          [wsId, actor.id, rootDeptIdFor(wsId), JSON.stringify(['admin'])]
        );
        if (sessionToken) {
          await ctx.db.query(
            'UPDATE sessions SET active_workspace_id = $1 WHERE token_hash = $2',
            [wsId, sha256Hex(sessionToken)]
          );
        }
        const member = (await loadMemberRow(wsId, actor.id))!;
        const principal = await userRowToPrincipal(member);
        const allWs = await listUserWorkspaces(actor.id);
        const workspace = allWs.find((w) => w.id === wsId) ?? {
          id: wsId,
          slug,
          name,
          description: description || undefined,
          ownerUserId: actor.id,
          roleKeys: ['admin'],
          memberCount: 1,
          inviteCode,
          status: 'active' as const,
          createdAt: new Date().toISOString(),
        };
        await ctx.security.audit({
          principal,
          action: 'workspace.create',
          resource: wsId,
          decision: 'allow',
          metadata: { name, slug },
        });
        return { workspace, principal };
      },
      joinWorkspaceByInviteCode: async (
        actor: Principal,
        inviteCodeRaw: string,
        sessionToken?: string | null
      ) => {
        const { ws, existing } = await resolveLocalInvite(actor, inviteCodeRaw);
        if (!existing) {
          await seedWorkspaceBaseline(ws.id, ws.name);
          await syncNewPluginDefaultPermissions(ws.id);
          await ctx.db.query(
            `INSERT INTO workspace_memberships
             (workspace_id, user_id, department_id, roles_json, direct_grants_json, direct_denies_json, status)
             VALUES ($1, $2, $3, $4, '[]', '[]', 'active')
             ON CONFLICT (workspace_id, user_id) DO NOTHING`,
            [ws.id, actor.id, defaultMemberDeptIdFor(ws.id), JSON.stringify(['member'])]
          );
        }
        if (sessionToken) {
          await ctx.db.query(
            'UPDATE sessions SET active_workspace_id = $1 WHERE token_hash = $2',
            [ws.id, sha256Hex(sessionToken)]
          );
        }
        const member = (await loadMemberRow(ws.id, actor.id))!;
        const principal = await userRowToPrincipal(member);
        const allWs = await listUserWorkspaces(actor.id);
        const workspace = allWs.find((w) => w.id === ws.id)!;
        await ctx.security.audit({
          principal,
          action: 'workspace.join',
          resource: ws.id,
          decision: 'allow',
          metadata: { workspaceName: ws.name, alreadyMember: Boolean(existing) },
        });
        ctx.events.publish('org.updated', { entity: 'user', action: 'join', id: actor.id }, undefined, ws.id);
        return { workspace, principal };
      },
      getWorkspaceCreationPolicy,
      setWorkspaceCreationPolicy: async (actor: Principal, policy: WorkspaceCreationPolicy) => {
        if (actor.isServerAdmin !== true && !actor.isLocalSingleUser) {
          throw new Error('仅平台实例超级管理员可修改全局「新建团队」系统策略');
        }
        const next: WorkspaceCreationPolicy = {
          allowMemberCreateWorkspace: Boolean(policy.allowMemberCreateWorkspace),
        };
        await ctx.db.query(
          `INSERT INTO auth_system_settings (key, value_json, updated_at)
           VALUES ('workspace_creation_policy', $1, NOW())
           ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = NOW()`,
          [JSON.stringify(next)]
        );
        await ctx.security.audit({
          principal: actor,
          action: 'workspace.policy.update',
          decision: 'allow',
          metadata: { ...next },
        });
        return next;
      },
      regenerateWorkspaceInviteCode: async (actor: Principal, workspaceId: string) => {
        ctx.security.assertPermission(actor, 'org.users.manage');
        if (workspaceId !== actor.workspaceId) {
          throw new Error('只能在当前激活的团队中重置邀请码');
        }
        const nextCode = generateInviteCode();
        await ctx.db.query('UPDATE workspaces SET invite_code = $1 WHERE id = $2', [
          nextCode,
          workspaceId,
        ]);
        await ctx.security.audit({
          principal: actor,
          action: 'workspace.invite_code.regenerate',
          resource: workspaceId,
          decision: 'allow',
        });
        return { workspaceId, inviteCode: nextCode };
      },
      getPublicDemoConfig: async () => readPublicDemoConfig(),
      registerPublicUser: async (input: PublicRegisterInput) => {
        const cfg = readPublicDemoConfig();
        if (!cfg.publicSignupEnabled) {
          const err = new Error('当前服务器未开放公开自助注册，请联系组织管理员创建账号');
          err.name = 'PermissionDeniedError';
          throw err;
        }
        const hasAny = await identityProvider.hasUsers!();
        if (!hasAny) {
          throw new Error('服务器尚未初始化首个超级管理员，请先完成初始化');
        }
        const rawEmail = String(input.email ?? '').trim().toLowerCase();
        const rawUsername = String(input.username ?? '').trim().toLowerCase();
        const password = String(input.password ?? '');
        if (!rawEmail && !rawUsername) {
          throw new Error('请填写邮箱或用户名');
        }
        if (rawEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
          throw new Error('请输入有效的邮箱地址');
        }
        if (password.length < 6 || password.length > 128) {
          throw new Error('密码长度需为 6-128 位');
        }
        if (rawEmail) {
          const emailConflict = await ctx.db.query<{ id: string }>(
            `SELECT id FROM users WHERE LOWER(email) = $1 AND account_scope = 'global' LIMIT 1`,
            [rawEmail]
          );
          if (emailConflict.length > 0) {
            throw new Error(`邮箱 ${rawEmail} 已注册，请直接登录或使用该邮箱找回/激活`);
          }
        }
        let username = rawUsername;
        if (username) {
          if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
            throw new Error('用户名仅支持 3-32 位小写字母、数字和 ._-');
          }
          if (['admin', 'root', 'system', 'owner', 'superadmin'].includes(username)) {
            throw new Error('该用户名为系统保留名称，请换一个用户名');
          }
          const conflict = await ctx.db.query<{ id: string }>(
            'SELECT id FROM users WHERE LOWER(username) = $1',
            [username]
          );
          if (conflict.length > 0) {
            if (rawEmail) {
              username = await allocateGlobalUsername(username);
            } else {
              throw new Error(`用户名 @${username} 已被注册，请更换或直接登录`);
            }
          }
        } else {
          username = await allocateGlobalUsername(rawEmail.split('@')[0] || 'user');
        }
        const displayName =
          String(input.displayName ?? '').trim() || (rawEmail ? rawEmail.split('@')[0]! : username);
        if (displayName.length > 40) {
          throw new Error('显示昵称不能超过 40 字');
        }
        const email = rawEmail || `${username}@demo.nebulaloom.local`;
        const requireEmailVerification = Boolean(
          input.requireEmailVerification && rawEmail && !isPlaceholderEmail(rawEmail)
        );
        return provisionSandboxAccount({
          username,
          displayName,
          email,
          password,
          isGuest: false,
          orgName: input.orgName,
          createOrg: input.createOrg,
          inviteCode: input.inviteCode,
          requireEmailVerification,
          emailVerified: !requireEmailVerification,
        });
      },
      verifyEmailActivation: async (input): Promise<EmailVerificationResult> => {
        const rawToken = String(input.token ?? '').trim();
        const rawEmail = String(input.email ?? '').trim().toLowerCase();
        const rawCode = String(input.code ?? '').trim();

        let tokenRows: Array<{
          token_hash: string;
          user_id: string;
          email: string;
          expires_at: Date | string;
          consumed_at: Date | string | null;
        }> = [];
        if (rawToken) {
          tokenRows = await ctx.db.query(
            `SELECT token_hash, user_id, email, expires_at, consumed_at
             FROM email_verification_tokens WHERE token_hash = $1 LIMIT 1`,
            [sha256Hex(rawToken)]
          );
        } else if (rawEmail && rawCode) {
          tokenRows = await ctx.db.query(
            `SELECT token_hash, user_id, email, expires_at, consumed_at
             FROM email_verification_tokens
             WHERE LOWER(email) = $1 AND code_6digit = $2 AND consumed_at IS NULL
             ORDER BY created_at DESC LIMIT 1`,
            [rawEmail, rawCode]
          );
        } else {
          throw new Error('请提供激活链接 Token 或「邮箱 + 6 位验证码」');
        }

        const row = tokenRows[0];
        if (!row) throw new Error('激活码无效或不存在，请检查后重试');
        if (row.consumed_at) throw new Error('该激活链接已使用，请直接登录');
        if (new Date(row.expires_at).getTime() <= Date.now()) {
          throw new Error('激活码已过期，请点击「重新发送激活邮件」');
        }

        await ctx.db.query(
          `UPDATE email_verification_tokens SET consumed_at = NOW() WHERE user_id = $1 AND consumed_at IS NULL`,
          [row.user_id]
        );
        await ctx.db.query(
          `UPDATE users SET email_verified = TRUE, last_login_at = NOW() WHERE id = $1`,
          [row.user_id]
        );

        const activeMemberships = await ctx.db.query<MembershipJoinedRow>(
          `${MEMBER_SELECT}
           JOIN workspaces w ON w.id = m.workspace_id
           WHERE m.user_id = $1 AND m.status = 'active' AND w.status = 'active'
           ORDER BY m.joined_at ASC LIMIT 1`,
          [row.user_id]
        );
        const member = activeMemberships[0];
        let session: AuthSession;
        let workspace: WorkspaceSummary | null = null;
        if (member) {
          session = await issueSession(member, member.workspace_id);
          const allWs = await listUserWorkspaces(row.user_id);
          workspace = allWs.find((w) => w.id === member.workspace_id) ?? null;
        } else {
          const uRows = await ctx.db.query<UserRow>('SELECT * FROM users WHERE id = $1 LIMIT 1', [
            row.user_id,
          ]);
          const u = uRows[0]!;
          const token = generateSecureToken(32);
          const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
          await ctx.db.query(
            'INSERT INTO sessions (token_hash, user_id, active_workspace_id, expires_at) VALUES ($1, $2, $3, $4)',
            [sha256Hex(token), u.id, PERSONAL_WS, expiresAt]
          );
          session = { token, principal: buildPersonalPrincipal(u), expiresAt };
        }
        await ctx.security.audit({
          principal: session.principal,
          action: 'auth.email_verified',
          resource: row.user_id,
          decision: 'allow',
          metadata: { email: row.email },
        });
        return { verified: true, session, workspace, email: row.email };
      },
      resendEmailVerification: async (emailRaw: string): Promise<EmailVerificationPayload> => {
        const email = emailRaw.trim().toLowerCase();
        if (!email) throw new Error('请输入注册邮箱');
        const rows = await ctx.db.query<{ id: string; email_verified: boolean; status: string }>(
          `SELECT id, email_verified, status FROM users
           WHERE LOWER(email) = $1 AND account_scope = 'global' LIMIT 1`,
          [email]
        );
        const u = rows[0];
        if (!u || u.status !== 'active') {
          throw new Error('未找到对应的待激活邮箱账号');
        }
        if (u.email_verified) {
          throw new Error('该邮箱已完成激活，请直接登录');
        }
        return issueEmailVerificationToken(u.id, email, 'signup');
      },
      authenticateOrRegisterOAuth: async (input: OAuthProfileInput) => {
        const email = input.email.trim().toLowerCase();
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          throw new Error(`未能从 ${input.provider} 获取有效邮箱地址`);
        }
        const linked = await ctx.db.query<{ user_id: string }>(
          `SELECT user_id FROM oauth_identities WHERE provider = $1 AND provider_user_id = $2 LIMIT 1`,
          [input.provider, input.providerUserId]
        );
        let userId = linked[0]?.user_id ?? null;

        // Safe link ONLY when OAuth IdP itself cryptographically verified the email & matches global account
        if (!userId && input.emailVerified) {
          const byEmail = await ctx.db.query<{ id: string; status: string }>(
            `SELECT id, status FROM users WHERE LOWER(email) = $1 AND account_scope = 'global' LIMIT 1`,
            [email]
          );
          if (byEmail[0]) {
            if (byEmail[0].status !== 'active') {
              throw new Error('该邮箱关联的账号已被停用，请联系管理员');
            }
            userId = byEmail[0].id;
            await ctx.db.query(
              `UPDATE users SET email_verified = TRUE, last_login_at = NOW() WHERE id = $1`,
              [userId]
            );
            await ctx.db.query(
              `INSERT INTO oauth_identities (provider, provider_user_id, user_id, email, display_name, avatar_url)
               VALUES ($1, $2, $3, $4, $5, $6)
               ON CONFLICT (provider, provider_user_id) DO UPDATE SET
                 email = EXCLUDED.email, display_name = EXCLUDED.display_name, avatar_url = EXCLUDED.avatar_url`,
              [input.provider, input.providerUserId, userId, email, input.displayName, input.avatarUrl ?? null]
            );
          }
        }

        if (userId) {
          const uRows = await ctx.db.query<UserRow>('SELECT * FROM users WHERE id = $1 LIMIT 1', [
            userId,
          ]);
          const u = uRows[0];
          if (!u || u.status !== 'active') {
            throw new Error('该账号已被停用，请联系管理员');
          }
          await ctx.db.query('UPDATE users SET last_login_at = NOW(), email_verified = TRUE WHERE id = $1', [
            userId,
          ]);
          const cleanInvite = String(input.inviteCode ?? '').trim().toUpperCase();
          let session: AuthSession;
          const activeMemberships = await ctx.db.query<MembershipJoinedRow>(
            `${MEMBER_SELECT}
             JOIN workspaces w ON w.id = m.workspace_id
             WHERE m.user_id = $1 AND m.status = 'active' AND w.status = 'active'
             ORDER BY m.joined_at ASC LIMIT 1`,
            [userId]
          );
          const primaryMember = activeMemberships[0];
          if (primaryMember) {
            session = await issueSession(primaryMember, primaryMember.workspace_id);
          } else {
            const token = generateSecureToken(32);
            const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
            await ctx.db.query(
              'INSERT INTO sessions (token_hash, user_id, active_workspace_id, expires_at) VALUES ($1, $2, $3, $4)',
              [sha256Hex(token), userId, PERSONAL_WS, expiresAt]
            );
            session = { token, principal: buildPersonalPrincipal(u), expiresAt };
          }
          let workspace: WorkspaceSummary | null = null;
          if (cleanInvite && identityProvider.joinWorkspaceByInviteCode) {
            try {
              const joined = await identityProvider.joinWorkspaceByInviteCode(
                session.principal,
                cleanInvite,
                session.token
              );
              session = { ...session, principal: joined.principal };
              workspace = joined.workspace;
            } catch {
              // ignore invite error on returning OAuth login
            }
          } else if (primaryMember) {
            const allWs = await listUserWorkspaces(userId);
            workspace = allWs.find((w) => w.id === primaryMember.workspace_id) ?? null;
          }
          await ctx.security.audit({
            principal: session.principal,
            action: `auth.oauth.${input.provider}.login`,
            resource: userId,
            decision: 'allow',
            metadata: { provider: input.provider },
          });
          return { session, workspace, isNewUser: false };
        }

        const cfg = readPublicDemoConfig();
        if (!cfg.publicSignupEnabled) {
          const err = new Error('当前服务器未开放公开自助注册，请联系组织管理员');
          err.name = 'PermissionDeniedError';
          throw err;
        }
        const username = await allocateGlobalUsername(
          input.preferredUsername || email.split('@')[0] || input.displayName || 'user'
        );
        const randomPwd = `oauth_${generateSecureToken(24)}`;
        const provisioned = await provisionSandboxAccount({
          username,
          displayName: (input.displayName || username).slice(0, 40),
          email,
          password: randomPwd,
          isGuest: false,
          orgName: input.orgName,
          createOrg: input.createOrg,
          inviteCode: input.inviteCode,
          requireEmailVerification: false,
          emailVerified: true,
        });
        const newSession = provisioned.session!;
        await ctx.db.query(
          `INSERT INTO oauth_identities (provider, provider_user_id, user_id, email, display_name, avatar_url)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (provider, provider_user_id) DO NOTHING`,
          [
            input.provider,
            input.providerUserId,
            newSession.principal.id,
            email,
            input.displayName,
            input.avatarUrl ?? null,
          ]
        );
        return {
          session: newSession,
          workspace: provisioned.workspace,
          isNewUser: true,
        };
      },
      getWorkspaceFederationPolicy: async (workspaceId: string): Promise<WorkspaceFederationPolicy> => {
        const rows = await ctx.db.query<{
          workspace_id: string;
          allow_external_join: boolean;
          mode: string;
          allowlist_domains_json: string;
          denylist_domains_json: string;
          default_external_role: string;
          updated_at: Date | string;
        }>(
          `SELECT * FROM workspace_federation_policies WHERE workspace_id = $1 LIMIT 1`,
          [workspaceId]
        );
        const r = rows[0];
        if (!r) {
          return {
            workspaceId,
            allowExternalJoin: true,
            mode: 'open',
            allowlistDomains: [],
            denylistDomains: [],
            defaultExternalRole: 'external_collaborator',
            updatedAt: new Date().toISOString(),
          };
        }
        return {
          workspaceId: r.workspace_id,
          allowExternalJoin: Boolean(r.allow_external_join),
          mode: r.mode === 'allowlist' || r.mode === 'closed' ? r.mode : 'open',
          allowlistDomains: parseStringArray(r.allowlist_domains_json),
          denylistDomains: parseStringArray(r.denylist_domains_json),
          defaultExternalRole: r.default_external_role || 'external_collaborator',
          updatedAt: typeof r.updated_at === 'string' ? r.updated_at : r.updated_at.toISOString(),
        };
      },
      setWorkspaceFederationPolicy: async (actor, workspaceId, patch) => {
        ctx.security.assertPermission(actor, 'org.users.manage');
        if (actor.workspaceId !== workspaceId && actor.isServerAdmin !== true) {
          const err = new Error('无权修改其他组织的联邦接入策略');
          err.name = 'PermissionDeniedError';
          throw err;
        }
        const cur = await identityProvider.getWorkspaceFederationPolicy!(workspaceId);
        const next: WorkspaceFederationPolicy = {
          workspaceId,
          allowExternalJoin:
            patch.allowExternalJoin !== undefined
              ? Boolean(patch.allowExternalJoin)
              : cur.allowExternalJoin,
          mode:
            patch.mode === 'open' || patch.mode === 'allowlist' || patch.mode === 'closed'
              ? patch.mode
              : cur.mode,
          allowlistDomains:
            patch.allowlistDomains !== undefined
              ? uniqueStrings(patch.allowlistDomains.map((d) => d.trim().toLowerCase()).filter(Boolean))
              : cur.allowlistDomains,
          denylistDomains:
            patch.denylistDomains !== undefined
              ? uniqueStrings(patch.denylistDomains.map((d) => d.trim().toLowerCase()).filter(Boolean))
              : cur.denylistDomains,
          defaultExternalRole:
            patch.defaultExternalRole?.trim() || cur.defaultExternalRole || 'external_collaborator',
          updatedAt: new Date().toISOString(),
        };
        await ctx.db.query(
          `INSERT INTO workspace_federation_policies
           (workspace_id, allow_external_join, mode, allowlist_domains_json, denylist_domains_json, default_external_role, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, NOW())
           ON CONFLICT (workspace_id) DO UPDATE SET
             allow_external_join = EXCLUDED.allow_external_join,
             mode = EXCLUDED.mode,
             allowlist_domains_json = EXCLUDED.allowlist_domains_json,
             denylist_domains_json = EXCLUDED.denylist_domains_json,
             default_external_role = EXCLUDED.default_external_role,
             updated_at = NOW()`,
          [
            workspaceId,
            next.allowExternalJoin,
            next.mode,
            JSON.stringify(next.allowlistDomains),
            JSON.stringify(next.denylistDomains),
            next.defaultExternalRole,
          ]
        );
        await ctx.security.audit({
          principal: actor,
          action: 'workspace.federation_policy.updated',
          resource: workspaceId,
          decision: 'allow',
          metadata: { allowExternalJoin: next.allowExternalJoin, mode: next.mode },
        });
        return next;
      },
      acceptFederatedOrgJoin: async (input: FederatedOrgJoinInput): Promise<FederatedOrgJoinResult> => {
        const { ws, policy, originDomain } = await resolveFederatedInvite(input);
        const remoteUsername = String(input.remoteUsername ?? '').trim().toLowerCase();
        if (!remoteUsername) throw new Error('缺少跨站用户身份');
        // ZERO-TRUST SECURITY: Anchor federated user strictly by (originDomain, @username@originDomain),
        // NEVER auto-merging by unverified remote-claimed email to prevent cross-site spoofing!
        const fedHandle = formatUserHandle(remoteUsername, originDomain);
        const shadowRows = await ctx.db.query<{ id: string }>(
          `SELECT id FROM users WHERE LOWER(federated_handle) = $1 AND account_scope = 'federated' LIMIT 1`,
          [fedHandle.toLowerCase()]
        );
        const shadowId = shadowRows[0]?.id;
        const remoteDisplayName = String(input.remoteDisplayName ?? remoteUsername).trim().slice(0, 60);
        await seedWorkspaceBaseline(ws.id, ws.name);
        await ensureExternalCollaboratorRole(ws.id);

        let shadowUserId = shadowId;
        if (!shadowUserId) {
          shadowUserId = `usr_fed_${randomUUID().slice(0, 10)}`;
          const shadowLogin = `fed_${remoteUsername.replace(/[^a-z0-9._-]+/g, '_').slice(0, 16)}_${randomUUID().slice(0, 6)}`;
          await ctx.db.query(
            `INSERT INTO users
             (id, workspace_id, username, display_name, email, password_hash, department_id, roles_json, direct_grants_json, direct_denies_json, status, is_server_admin, is_guest, email_verified, account_scope, home_server, federated_handle)
             VALUES ($1, $2, $3, $4, $5, $6, NULL, $7, '[]', '[]', 'active', FALSE, FALSE, TRUE, 'federated', $8, $9)`,
            [
              shadowUserId,
              ws.id,
              shadowLogin,
              remoteDisplayName,
              `${shadowLogin}@federated.local`,
              hashPassword(`fed_nologin_${generateSecureToken(24)}`),
              JSON.stringify([policy.defaultExternalRole || 'external_collaborator']),
              originDomain,
              fedHandle,
            ]
          );
        }

        const existingMember = await loadMemberRow(ws.id, shadowUserId);
        let alreadyMember = false;
        let orgUsername = existingMember?.org_username ?? '';
        const roleKey = policy.defaultExternalRole || 'external_collaborator';

        if (existingMember) {
          alreadyMember = true;
          if (existingMember.status !== 'active') {
            await ctx.db.query(
              `UPDATE workspace_memberships SET status = 'active', org_display_name = $1 WHERE workspace_id = $2 AND user_id = $3`,
              [remoteDisplayName, ws.id, shadowUserId]
            );
          }
          orgUsername = existingMember.org_username || remoteUsername;
        } else {
          await assertWorkspaceMemberLimit(ws.id, null, 1);
          orgUsername = await allocateOrgUsername(ws.id, remoteUsername);
          await ctx.db.query(
            `INSERT INTO workspace_memberships
             (workspace_id, user_id, department_id, roles_json, direct_grants_json, direct_denies_json, org_username, org_display_name, membership_type, home_server, federated_handle, status)
             VALUES ($1, $2, NULL, $3, '[]', '[]', $4, $5, 'federated_external', $6, $7, 'active')`,
            [ws.id, shadowUserId, JSON.stringify([roleKey]), orgUsername, remoteDisplayName, originDomain, fedHandle]
          );
        }

        const localDomain = (input.hostDomain || process.env.NEBULALOOM_PUBLIC_DOMAIN || '').trim().toLowerCase() || 'local';
        ctx.events.publish('org.updated', { entity: 'user', action: 'federated_join', id: shadowUserId }, undefined, ws.id);

        return {
          workspace: {
            id: ws.id,
            slug: ws.slug,
            name: ws.name,
            hostDomain: localDomain,
            hostOrgUri: `nl-org://${localDomain}/${ws.id}`,
          },
          membership: {
            userId: shadowUserId,
            orgUsername,
            federatedHandle: fedHandle,
            role: roleKey,
            homeServer: originDomain,
          },
          alreadyMember,
        };
      },
      issueFederatedExternalSession: async (input) => {
        const fedHandle = formatUserHandle(input.remoteUsername, input.originDomain);
        const rows = await ctx.db.query<MembershipJoinedRow>(
          `${MEMBER_SELECT}
           JOIN workspaces w ON w.id = m.workspace_id
           WHERE m.workspace_id = $1
             AND LOWER(m.federated_handle) = $2
             AND m.membership_type = 'federated_external'
             AND m.status = 'active'
             AND w.status = 'active'
             AND u.status = 'active'
           LIMIT 1`,
          [input.workspaceId, fedHandle.toLowerCase()]
        );
        const member = rows[0];
        if (!member) {
          const err = new Error('未找到有效的外部联邦成员身份或已被目标组织移除');
          err.name = 'PermissionDeniedError';
          throw err;
        }
        return issueSession(member, input.workspaceId);
      },
      provisionFederatedProjectMember: async (input) => {
        const originDomain = String(input.originDomain ?? '').trim().toLowerCase();
        const remoteUsername = String(input.remoteUsername ?? '').trim().toLowerCase();
        const remoteDisplayName = String(input.remoteDisplayName ?? remoteUsername).trim().slice(0, 60);
        if (!input.workspaceId || !originDomain || !remoteUsername) {
          throw new Error('缺少跨站项目成员身份信息');
        }
        const wsRows = await ctx.db.query<WorkspaceRow>(
          `SELECT * FROM workspaces WHERE id = $1 AND status = 'active' LIMIT 1`,
          [input.workspaceId]
        );
        const ws = wsRows[0];
        if (!ws) throw new Error('主办团队空间不存在或已冻结');

        await seedWorkspaceBaseline(ws.id, ws.name);
        await ensureExternalCollaboratorRole(ws.id);

        const fedHandle = formatUserHandle(remoteUsername, originDomain);
        const shadowRows = await ctx.db.query<{ id: string }>(
          `SELECT id FROM users WHERE LOWER(federated_handle) = $1 AND account_scope = 'federated' LIMIT 1`,
          [fedHandle.toLowerCase()]
        );
        let shadowUserId = shadowRows[0]?.id;
        if (!shadowUserId) {
          shadowUserId = `usr_fed_${randomUUID().slice(0, 10)}`;
          const shadowLogin = `fed_${remoteUsername.replace(/[^a-z0-9._-]+/g, '_').slice(0, 16)}_${randomUUID().slice(0, 6)}`;
          await ctx.db.query(
            `INSERT INTO users
             (id, workspace_id, username, display_name, email, password_hash, department_id, roles_json, direct_grants_json, direct_denies_json, status, is_server_admin, is_guest, email_verified, account_scope, home_server, federated_handle)
             VALUES ($1, $2, $3, $4, $5, $6, NULL, $7, '[]', '[]', 'active', FALSE, FALSE, TRUE, 'federated', $8, $9)`,
            [
              shadowUserId,
              ws.id,
              shadowLogin,
              remoteDisplayName,
              `${shadowLogin}@federated.local`,
              hashPassword(`fed_nologin_${generateSecureToken(24)}`),
              JSON.stringify(['external_collaborator']),
              originDomain,
              fedHandle,
            ]
          );
        } else {
          await ctx.db.query(
            `UPDATE users SET display_name = $1, status = 'active' WHERE id = $2`,
            [remoteDisplayName, shadowUserId]
          );
        }

        const existingMember = await loadMemberRow(ws.id, shadowUserId);
        let orgUsername = existingMember?.org_username ?? '';
        if (existingMember) {
          if (existingMember.status !== 'active') {
            await ctx.db.query(
              `UPDATE workspace_memberships SET status = 'active', org_display_name = $1 WHERE workspace_id = $2 AND user_id = $3`,
              [remoteDisplayName, ws.id, shadowUserId]
            );
          }
          orgUsername = existingMember.org_username || remoteUsername;
        } else {
          orgUsername = await allocateOrgUsername(ws.id, remoteUsername);
          await ctx.db.query(
            `INSERT INTO workspace_memberships
             (workspace_id, user_id, department_id, roles_json, direct_grants_json, direct_denies_json, org_username, org_display_name, membership_type, home_server, federated_handle, status)
             VALUES ($1, $2, NULL, $3, '[]', '[]', $4, $5, 'federated_external', $6, $7, 'active')`,
            [
              ws.id,
              shadowUserId,
              JSON.stringify(['external_collaborator']),
              orgUsername,
              remoteDisplayName,
              originDomain,
              fedHandle,
            ]
          );
        }
        return {
          userId: shadowUserId,
          orgUsername,
          displayName: remoteDisplayName,
          federatedHandle: fedHandle,
          homeServer: originDomain,
        };
      },
      revokeFederatedExternalMembership: async (input) => {
        const res = await ctx.db.query<{ token_hash: string }>(
          `DELETE FROM sessions WHERE user_id = $1 AND active_workspace_id = $2 RETURNING token_hash`,
          [input.userId, input.workspaceId]
        );
        await ctx.db.query(
          `UPDATE workspace_memberships
           SET status = 'disabled'
           WHERE workspace_id = $1 AND user_id = $2 AND membership_type = 'federated_external'`,
          [input.workspaceId, input.userId]
        );
        return { revokedSessions: res.length };
      },
      recordFederatedJoinedOrg: async (userId, input): Promise<FederatedJoinedOrgRecord> => {
        const id = `fjo_${randomUUID().slice(0, 10)}`;
        const rows = await ctx.db.query<{
          id: string;
          user_id: string;
          remote_domain: string;
          remote_workspace_id: string;
          remote_workspace_slug: string;
          remote_workspace_name: string;
          host_org_uri: string;
          role: string;
          status: 'active' | 'revoked';
          joined_at: Date | string;
        }>(
          `INSERT INTO federated_joined_orgs
           (id, user_id, remote_domain, remote_workspace_id, remote_workspace_slug, remote_workspace_name, host_org_uri, role, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active')
           ON CONFLICT (user_id, remote_domain, remote_workspace_id) DO UPDATE SET
             remote_workspace_slug = EXCLUDED.remote_workspace_slug,
             remote_workspace_name = EXCLUDED.remote_workspace_name,
             host_org_uri = EXCLUDED.host_org_uri,
             role = EXCLUDED.role,
             status = 'active'
           RETURNING *`,
          [
            id,
            userId,
            input.remoteDomain.trim().toLowerCase(),
            input.remoteWorkspaceId,
            input.remoteWorkspaceSlug,
            input.remoteWorkspaceName,
            input.hostOrgUri,
            input.role,
          ]
        );
        const r = rows[0]!;
        return {
          id: r.id,
          userId: r.user_id,
          remoteDomain: r.remote_domain,
          remoteWorkspaceId: r.remote_workspace_id,
          remoteWorkspaceSlug: r.remote_workspace_slug,
          remoteWorkspaceName: r.remote_workspace_name,
          hostOrgUri: r.host_org_uri,
          role: r.role,
          status: r.status,
          joinedAt: typeof r.joined_at === 'string' ? r.joined_at : r.joined_at.toISOString(),
        };
      },
      listFederatedJoinedOrgs: async (userId): Promise<FederatedJoinedOrgRecord[]> => {
        const rows = await ctx.db.query<{
          id: string;
          user_id: string;
          remote_domain: string;
          remote_workspace_id: string;
          remote_workspace_slug: string;
          remote_workspace_name: string;
          host_org_uri: string;
          role: string;
          status: 'active' | 'revoked';
          joined_at: Date | string;
        }>(
          `SELECT * FROM federated_joined_orgs WHERE user_id = $1 AND status = 'active' ORDER BY joined_at DESC`,
          [userId]
        );
        return rows.map((r) => ({
          id: r.id,
          userId: r.user_id,
          remoteDomain: r.remote_domain,
          remoteWorkspaceId: r.remote_workspace_id,
          remoteWorkspaceSlug: r.remote_workspace_slug,
          remoteWorkspaceName: r.remote_workspace_name,
          hostOrgUri: r.host_org_uri,
          role: r.role,
          status: r.status,
          joinedAt: typeof r.joined_at === 'string' ? r.joined_at : r.joined_at.toISOString(),
        }));
      },
      removeFederatedJoinedOrg: async (userId, id) => {
        await ctx.db.query(
          `DELETE FROM federated_joined_orgs WHERE id = $1 AND user_id = $2`,
          [id, userId]
        );
      },
      createGuestDemoSession: async (input?: { displayName?: string }) => {
        const cfg = readPublicDemoConfig();
        if (!cfg.guestQuickTryEnabled) {
          const err = new Error('当前服务器未开启一键访客体验模式');
          err.name = 'PermissionDeniedError';
          throw err;
        }
        const hasAny = await identityProvider.hasUsers!();
        if (!hasAny) {
          throw new Error('服务器尚未初始化首个超级管理员，请先完成初始化');
        }
        await pruneStaleGuests(1);
        const suffix = randomUUID().replace(/-/g, '').slice(0, 6);
        const username = `guest_${suffix}`;
        const rawName = String(input?.displayName ?? '').trim();
        const displayName = rawName && rawName.length <= 32 ? rawName : `体验官-${suffix.slice(0, 4).toUpperCase()}`;
        const password = `nl_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
        return provisionSandboxAccount({
          username,
          displayName,
          email: `${username}@guest.nebulaloom.local`,
          password,
          isGuest: true,
        });
      },
      joinPublicLobby: async (actor: Principal, sessionToken?: string | null) => {
        const cfg = readPublicDemoConfig();
        if (!cfg.publicLobbyWorkspaceId) {
          const err = new Error('当前服务器未启用公开体验大厅');
          err.name = 'PermissionDeniedError';
          throw err;
        }
        const lobby = await ensurePublicLobbyWorkspace();
        const existing = await loadMemberRow(lobby.id, actor.id);
        if (existing && existing.status !== 'active') {
          throw new Error('您已被移出公开体验大厅');
        }
        if (!existing) {
          await ctx.db.query(
            `INSERT INTO workspace_memberships
             (workspace_id, user_id, department_id, roles_json, direct_grants_json, direct_denies_json, status)
             VALUES ($1, $2, $3, $4, '[]', '[]', 'active')
             ON CONFLICT (workspace_id, user_id) DO NOTHING`,
            [lobby.id, actor.id, defaultMemberDeptIdFor(lobby.id), JSON.stringify(['member'])]
          );
        }
        if (sessionToken) {
          await ctx.db.query(
            'UPDATE sessions SET active_workspace_id = $1 WHERE token_hash = $2',
            [lobby.id, sha256Hex(sessionToken)]
          );
        }
        const member = (await loadMemberRow(lobby.id, actor.id))!;
        const principal = await userRowToPrincipal(member);
        const allWs = await listUserWorkspaces(actor.id);
        const workspace = allWs.find((w) => w.id === lobby.id)!;
        await ctx.security.audit({
          principal,
          action: 'workspace.join_public_lobby',
          resource: lobby.id,
          decision: 'allow',
          metadata: { alreadyMember: Boolean(existing) },
        });
        if (!existing) {
          ctx.events.publish('org.updated', { entity: 'user', action: 'join', id: actor.id }, undefined, lobby.id);
        }
        return { workspace, principal };
      },
      getOpsIdentityStats: async (): Promise<OpsIdentityStats> => {
        const cfg = readPublicDemoConfig();
        const maxUserWorkspaces = parseNonNegativeIntEnv(
          process.env.NEBULALOOM_MAX_USER_WORKSPACES,
          cfg.deploymentMode === 'cloud-multi-tenant' ? 5 : 3
        );
        const now = Date.now();
        const iso24h = new Date(now - 24 * 3600_000).toISOString();
        const iso7d = new Date(now - 7 * 24 * 3600_000).toISOString();
        const iso30d = new Date(now - 30 * 24 * 3600_000).toISOString();

        const [wsStatsRows, userStatsRows, sessRows, recentWsRows, recentUserRows] =
          await Promise.all([
            ctx.db.query<{
              total: string;
              active: string;
              suspended: string;
              archived: string;
              new24h: string;
              new7d: string;
            }>(
              `SELECT
                 COUNT(*)::text AS total,
                 COUNT(*) FILTER (WHERE status = 'active')::text AS active,
                 COUNT(*) FILTER (WHERE status = 'suspended')::text AS suspended,
                 COUNT(*) FILTER (WHERE status = 'archived')::text AS archived,
                 COUNT(*) FILTER (WHERE created_at >= $1::timestamptz)::text AS new24h,
                 COUNT(*) FILTER (WHERE created_at >= $2::timestamptz)::text AS new7d
               FROM workspaces`,
              [iso24h, iso7d]
            ),
            ctx.db.query<{
              total: string;
              active: string;
              disabled: string;
              guests: string;
              server_admins: string;
              new24h: string;
              new7d: string;
              active24h: string;
              active7d: string;
              active30d: string;
            }>(
              `SELECT
                 COUNT(*)::text AS total,
                 COUNT(*) FILTER (WHERE status = 'active')::text AS active,
                 COUNT(*) FILTER (WHERE status = 'disabled')::text AS disabled,
                 COUNT(*) FILTER (WHERE is_guest = TRUE)::text AS guests,
                 COUNT(*) FILTER (WHERE is_server_admin = TRUE)::text AS server_admins,
                 COUNT(*) FILTER (WHERE created_at >= $1::timestamptz)::text AS new24h,
                 COUNT(*) FILTER (WHERE created_at >= $2::timestamptz)::text AS new7d,
                 COUNT(*) FILTER (WHERE last_login_at >= $1::timestamptz)::text AS active24h,
                 COUNT(*) FILTER (WHERE last_login_at >= $2::timestamptz)::text AS active7d,
                 COUNT(*) FILTER (WHERE last_login_at >= $3::timestamptz)::text AS active30d
               FROM users`,
              [iso24h, iso7d, iso30d]
            ),
            ctx.db.query<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt FROM sessions WHERE expires_at > NOW()`
            ),
            ctx.db.query<{ created_at: Date | string }>(
              `SELECT created_at FROM workspaces WHERE created_at >= $1::timestamptz`,
              [iso7d]
            ),
            ctx.db.query<{ created_at: Date | string }>(
              `SELECT created_at FROM users WHERE created_at >= $1::timestamptz`,
              [iso7d]
            ),
          ]);

        // Build deterministic 7-day UTC daily buckets (oldest -> today)
        const bucketMap = new Map<string, { date: string; newUsers: number; newWorkspaces: number }>();
        for (let i = 6; i >= 0; i--) {
          const day = new Date(now - i * 24 * 3600_000).toISOString().slice(0, 10);
          bucketMap.set(day, { date: day, newUsers: 0, newWorkspaces: 0 });
        }
        for (const r of recentUserRows) {
          const day = new Date(r.created_at).toISOString().slice(0, 10);
          const bucket = bucketMap.get(day);
          if (bucket) bucket.newUsers += 1;
        }
        for (const r of recentWsRows) {
          const day = new Date(r.created_at).toISOString().slice(0, 10);
          const bucket = bucketMap.get(day);
          if (bucket) bucket.newWorkspaces += 1;
        }

        const wsRow = wsStatsRows[0];
        const uRow = userStatsRows[0];
        return {
          workspaces: {
            total: Number(wsRow?.total ?? 0),
            active: Number(wsRow?.active ?? 0),
            suspended: Number(wsRow?.suspended ?? 0),
            archived: Number(wsRow?.archived ?? 0),
            new24h: Number(wsRow?.new24h ?? 0),
            new7d: Number(wsRow?.new7d ?? 0),
          },
          users: {
            total: Number(uRow?.total ?? 0),
            active: Number(uRow?.active ?? 0),
            disabled: Number(uRow?.disabled ?? 0),
            guests: Number(uRow?.guests ?? 0),
            serverAdmins: Number(uRow?.server_admins ?? 0),
            new24h: Number(uRow?.new24h ?? 0),
            new7d: Number(uRow?.new7d ?? 0),
            active24h: Number(uRow?.active24h ?? 0),
            active7d: Number(uRow?.active7d ?? 0),
            active30d: Number(uRow?.active30d ?? 0),
            activeSessions: Number(sessRows[0]?.cnt ?? 0),
          },
          dailyTrends: Array.from(bucketMap.values()),
          defaults: {
            deploymentMode: cfg.deploymentMode ?? 'self-hosted',
            maxWorkspaceMembers: cfg.maxWorkspaceMembers ?? 0,
            maxUserWorkspaces,
            guestTtlHours: cfg.guestTtlHours ?? 0,
          },
        };
      },
      listOpsWorkspaces: async (input) => {
        const cfg = readPublicDemoConfig();
        const defaultMaxMembers = cfg.maxWorkspaceMembers ?? 0;
        const q = String(input?.q ?? '').trim();
        const statusFilter = input?.status ?? 'all';
        const limit = Math.min(200, Math.max(1, Math.floor(Number(input?.limit ?? 50) || 50)));
        const offset = Math.max(0, Math.floor(Number(input?.offset ?? 0) || 0));

        const conditions: string[] = [];
        const params: unknown[] = [];
        if (statusFilter !== 'all') {
          params.push(statusFilter);
          conditions.push(`w.status = $${params.length}`);
        }
        if (q) {
          params.push(`%${q}%`);
          const p = `$${params.length}`;
          conditions.push(
            `(w.name ILIKE ${p} OR w.slug ILIKE ${p} OR w.id ILIKE ${p} OR COALESCE(u.username, '') ILIKE ${p} OR COALESCE(u.display_name, '') ILIKE ${p})`
          );
        }
        const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        const countRows = await ctx.db.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM workspaces w
           LEFT JOIN users u ON u.id = w.owner_user_id
           ${whereSql}`,
          params
        );
        const total = Number(countRows[0]?.cnt ?? 0);

        const listParams = [...params, limit, offset];
        const rows = await ctx.db.query<
          WorkspaceRow & {
            owner_username: string | null;
            owner_display_name: string | null;
            owner_is_guest: boolean | null;
            member_count: string;
          }
        >(
          `SELECT
             w.id,
             w.slug,
             w.name,
             w.description,
             w.owner_user_id,
             w.status,
             w.suspended_reason,
             w.suspended_at,
             w.max_members_override,
             w.created_at,
             u.username AS owner_username,
             u.display_name AS owner_display_name,
             u.is_guest AS owner_is_guest,
             (SELECT COUNT(*)::text FROM workspace_memberships m WHERE m.workspace_id = w.id AND m.status = 'active') AS member_count
           FROM workspaces w
           LEFT JOIN users u ON u.id = w.owner_user_id
           ${whereSql}
           ORDER BY w.created_at DESC
           LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
          listParams
        );

        const items: OpsWorkspaceRecord[] = rows.map((r) => {
          const override =
            typeof r.max_members_override === 'number' && r.max_members_override > 0
              ? r.max_members_override
              : null;
          return {
            id: r.id,
            slug: r.slug,
            name: r.name,
            description: r.description || undefined,
            ownerUserId: r.owner_user_id,
            ownerUsername: r.owner_username ?? null,
            ownerDisplayName: r.owner_display_name ?? null,
            ownerIsGuest: Boolean(r.owner_is_guest),
            status: (r.status === 'suspended' || r.status === 'archived'
              ? r.status
              : 'active') as 'active' | 'suspended' | 'archived',
            suspendedReason: r.suspended_reason ?? null,
            suspendedAt: r.suspended_at
              ? typeof r.suspended_at === 'string'
                ? r.suspended_at
                : r.suspended_at.toISOString()
              : null,
            memberCount: Number(r.member_count ?? 0),
            maxMembersOverride: override,
            effectiveMaxMembers: override ?? defaultMaxMembers,
            isDefaultWorkspace: r.id === DEFAULT_WS,
            isPublicLobby: r.id === PUBLIC_LOBBY_WS,
            createdAt:
              typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
          };
        });
        return { items, total };
      },
      setOpsWorkspaceStatus: async (actor, input) => {
        if (actor.isServerAdmin !== true) {
          const err = new Error('仅平台超级管理员可变更组织空间状态');
          err.name = 'PermissionDeniedError';
          throw err;
        }
        const wsId = String(input.workspaceId ?? '').trim();
        const nextStatus = input.status;
        if (!wsId) throw new Error('workspaceId 不能为空');
        if (nextStatus !== 'active' && nextStatus !== 'suspended' && nextStatus !== 'archived') {
          throw new Error('无效的组织状态');
        }
        if (nextStatus !== 'active') {
          if (wsId === DEFAULT_WS || wsId === PUBLIC_LOBBY_WS) {
            const err = new Error('系统默认空间或公开大厅不允许冻结或归档');
            err.name = 'PermissionDeniedError';
            throw err;
          }
          if (wsId === actor.workspaceId) {
            const err = new Error('不能冻结当前管理员正在使用的工作空间');
            err.name = 'PermissionDeniedError';
            throw err;
          }
        }
        const existing = await ctx.db.query<{ id: string }>('SELECT id FROM workspaces WHERE id = $1', [
          wsId,
        ]);
        if (existing.length === 0) {
          const err = new Error('目标组织空间不存在');
          err.name = 'NotFoundError';
          throw err;
        }
        const reason = nextStatus === 'active' ? null : String(input.reason ?? '').trim().slice(0, 300) || null;
        await ctx.db.query(
          `UPDATE workspaces
           SET status = $2,
               suspended_reason = $3,
               suspended_at = CASE WHEN $2 = 'active' THEN NULL ELSE NOW() END
           WHERE id = $1`,
          [wsId, nextStatus, reason]
        );
        const refreshed = await identityProvider.listOpsWorkspaces!({ q: wsId, limit: 20, offset: 0 });
        const found = refreshed.items.find((w) => w.id === wsId);
        if (!found) throw new Error('更新后无法加载目标组织');
        return found;
      },
      setOpsWorkspaceMemberQuota: async (actor, input) => {
        if (actor.isServerAdmin !== true) {
          const err = new Error('仅平台超级管理员可调整组织成员配额');
          err.name = 'PermissionDeniedError';
          throw err;
        }
        const wsId = String(input.workspaceId ?? '').trim();
        if (!wsId) throw new Error('workspaceId 不能为空');
        const existing = await ctx.db.query<{ id: string }>('SELECT id FROM workspaces WHERE id = $1', [
          wsId,
        ]);
        if (existing.length === 0) {
          const err = new Error('目标组织空间不存在');
          err.name = 'NotFoundError';
          throw err;
        }
        const normalized =
          typeof input.maxMembersOverride === 'number' &&
          Number.isFinite(input.maxMembersOverride) &&
          input.maxMembersOverride > 0
            ? Math.min(100000, Math.floor(input.maxMembersOverride))
            : null;
        await ctx.db.query(
          `UPDATE workspaces SET max_members_override = $2 WHERE id = $1`,
          [wsId, normalized]
        );
        const refreshed = await identityProvider.listOpsWorkspaces!({ q: wsId, limit: 20, offset: 0 });
        const found = refreshed.items.find((w) => w.id === wsId);
        if (!found) throw new Error('更新后无法加载目标组织');
        return found;
      },
      listOpsUsers: async (input) => {
        const q = String(input?.q ?? '').trim();
        const statusFilter = input?.status ?? 'all';
        const typeFilter = input?.type ?? 'all';
        const limit = Math.min(200, Math.max(1, Math.floor(Number(input?.limit ?? 50) || 50)));
        const offset = Math.max(0, Math.floor(Number(input?.offset ?? 0) || 0));

        const conditions: string[] = [];
        const params: unknown[] = [];
        if (statusFilter !== 'all') {
          params.push(statusFilter);
          conditions.push(`u.status = $${params.length}`);
        }
        if (typeFilter === 'guest') {
          conditions.push(`u.is_guest = TRUE`);
        } else if (typeFilter === 'admin') {
          conditions.push(`u.is_server_admin = TRUE`);
        } else if (typeFilter === 'regular') {
          conditions.push(`u.is_guest = FALSE AND u.is_server_admin = FALSE`);
        }
        if (q) {
          params.push(`%${q}%`);
          const p = `$${params.length}`;
          conditions.push(
            `(u.username ILIKE ${p} OR u.display_name ILIKE ${p} OR COALESCE(u.email, '') ILIKE ${p} OR u.id ILIKE ${p})`
          );
        }
        const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        const countRows = await ctx.db.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM users u ${whereSql}`,
          params
        );
        const total = Number(countRows[0]?.cnt ?? 0);

        const listParams = [...params, limit, offset];
        const rows = await ctx.db.query<{
          id: string;
          username: string;
          display_name: string;
          email: string | null;
          status: 'active' | 'disabled';
          is_server_admin: boolean;
          is_guest: boolean;
          must_change_password: boolean;
          last_login_at: Date | string | null;
          created_at: Date | string;
          workspace_count: string;
          active_session_count: string;
        }>(
          `SELECT
             u.id,
             u.username,
             u.display_name,
             u.email,
             u.status,
             u.is_server_admin,
             u.is_guest,
             u.must_change_password,
             u.last_login_at,
             u.created_at,
             (SELECT COUNT(*)::text FROM workspace_memberships m
              JOIN workspaces w ON w.id = m.workspace_id
              WHERE m.user_id = u.id AND m.status = 'active' AND w.status = 'active') AS workspace_count,
             (SELECT COUNT(*)::text FROM sessions s
              WHERE s.user_id = u.id AND s.expires_at > NOW()) AS active_session_count
           FROM users u
           ${whereSql}
           ORDER BY u.created_at DESC
           LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
          listParams
        );

        const items: OpsUserRecord[] = rows.map((r) => ({
          id: r.id,
          username: r.username,
          displayName: r.display_name,
          email: r.email ?? null,
          status: r.status === 'disabled' ? 'disabled' : 'active',
          isServerAdmin: Boolean(r.is_server_admin),
          isGuest: Boolean(r.is_guest),
          mustChangePassword: Boolean(r.must_change_password),
          workspaceCount: Number(r.workspace_count ?? 0),
          activeSessionCount: Number(r.active_session_count ?? 0),
          lastLoginAt: r.last_login_at
            ? typeof r.last_login_at === 'string'
              ? r.last_login_at
              : r.last_login_at.toISOString()
            : null,
          createdAt:
            typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
        }));
        return { items, total };
      },
      setOpsUserStatus: async (actor, input) => {
        if (actor.isServerAdmin !== true) {
          const err = new Error('仅平台超级管理员可启停账号');
          err.name = 'PermissionDeniedError';
          throw err;
        }
        const userId = String(input.userId ?? '').trim();
        const nextStatus = input.status;
        if (!userId) throw new Error('userId 不能为空');
        if (nextStatus !== 'active' && nextStatus !== 'disabled') {
          throw new Error('无效的账号状态');
        }
        if (nextStatus === 'disabled' && userId === actor.id) {
          const err = new Error('不能停用当前登录的超级管理员账号自身');
          err.name = 'PermissionDeniedError';
          throw err;
        }
        const targetRows = await ctx.db.query<{
          id: string;
          username: string;
          is_server_admin: boolean;
          status: string;
        }>(`SELECT id, username, is_server_admin, status FROM users WHERE id = $1`, [userId]);
        const target = targetRows[0];
        if (!target) {
          const err = new Error('目标用户账号不存在');
          err.name = 'NotFoundError';
          throw err;
        }
        if (nextStatus === 'disabled' && target.is_server_admin) {
          const remaining = await ctx.db.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM users WHERE is_server_admin = TRUE AND status = 'active' AND id <> $1`,
            [userId]
          );
          if (Number(remaining[0]?.cnt ?? 0) === 0) {
            const err = new Error('平台至少需保留一位启用状态的超级管理员，无法停用最后一个超级管理员');
            err.name = 'PermissionDeniedError';
            throw err;
          }
        }

        await ctx.db.query(`UPDATE users SET status = $2 WHERE id = $1`, [userId, nextStatus]);
        let revokedSessionCount = 0;
        if (nextStatus === 'disabled') {
          const sessCountRows = await ctx.db.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM sessions WHERE user_id = $1`,
            [userId]
          );
          revokedSessionCount = Number(sessCountRows[0]?.cnt ?? 0);
          await ctx.db.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
        }

        const refreshed = await identityProvider.listOpsUsers!({ q: userId, limit: 20, offset: 0 });
        const found = refreshed.items.find((u) => u.id === userId);
        if (!found) throw new Error('更新后无法加载目标用户');
        return { user: found, revokedSessionCount };
      },
      revokeOpsUserSessions: async (actor, input) => {
        if (actor.isServerAdmin !== true) {
          const err = new Error('仅平台超级管理员可强制撤销用户会话');
          err.name = 'PermissionDeniedError';
          throw err;
        }
        const userId = String(input.userId ?? '').trim();
        if (!userId) throw new Error('userId 不能为空');
        if (userId === actor.id) {
          const err = new Error('如需退出当前会话，请直接使用右上角「退出登录」按钮');
          err.name = 'PermissionDeniedError';
          throw err;
        }
        const targetRows = await ctx.db.query<{ id: string; username: string }>(
          `SELECT id, username FROM users WHERE id = $1`,
          [userId]
        );
        const target = targetRows[0];
        if (!target) {
          const err = new Error('目标用户账号不存在');
          err.name = 'NotFoundError';
          throw err;
        }
        const sessCountRows = await ctx.db.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM sessions WHERE user_id = $1`,
          [userId]
        );
        const revokedSessionCount = Number(sessCountRows[0]?.cnt ?? 0);
        await ctx.db.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
        return {
          userId: target.id,
          username: target.username,
          revokedSessionCount,
        };
      },
      pruneStaleGuestsOps: async (actor) => {
        if (actor.isServerAdmin !== true) {
          const err = new Error('仅平台超级管理员可执行游客清理');
          err.name = 'PermissionDeniedError';
          throw err;
        }
        return pruneStaleGuests(0);
      },
    };

    const directoryProvider: DirectoryProviderContract = {
      listUsers: async (workspaceId: string): Promise<DirectoryUser[]> => {
        const [rows, sessRows] = await Promise.all([
          ctx.db.query<UserRow>(
            `${MEMBER_SELECT} WHERE m.workspace_id = $1 ORDER BY m.joined_at ASC, u.created_at ASC`,
            [workspaceId]
          ),
          ctx.db.query<{ user_id: string; cnt: string }>(
            'SELECT user_id, COUNT(*)::text AS cnt FROM sessions WHERE expires_at > NOW() GROUP BY user_id'
          ),
        ]);
        const sessMap = new Map(sessRows.map((s) => [s.user_id, Number(s.cnt)]));
        return rows.map((r) => serializeDirectoryUser(r, sessMap.get(r.id) ?? 0));
      },
      getUserById: async (userId: string): Promise<DirectoryUser | null> => {
        const rows = await ctx.db.query<UserRow>(
          `${MEMBER_SELECT} WHERE u.id = $1 ORDER BY CASE WHEN m.workspace_id = 'ws_default' THEN 0 ELSE 1 END, m.joined_at ASC LIMIT 1`,
          [userId]
        );
        const r = rows[0];
        if (!r) {
          const rawRows = await ctx.db.query<UserRow>('SELECT * FROM users WHERE id = $1', [userId]);
          if (!rawRows[0]) return null;
          return serializeDirectoryUser(rawRows[0], 0);
        }
        const sess = await ctx.db.query<{ cnt: string }>(
          'SELECT COUNT(*)::text AS cnt FROM sessions WHERE user_id = $1 AND expires_at > NOW()',
          [userId]
        );
        return serializeDirectoryUser(r, Number(sess[0]?.cnt ?? 0));
      },
      listDepartments: async (workspaceId: string): Promise<Department[]> => {
        const rows = await ctx.db.query<DeptRow>(
          'SELECT * FROM departments WHERE workspace_id = $1 ORDER BY created_at ASC',
          [workspaceId]
        );
        return rows.map((d) => ({
          id: d.id,
          workspaceId: d.workspace_id,
          name: d.name,
          parentId: d.parent_id,
          leaderUserId: d.leader_user_id ?? null,
          description: d.description ?? undefined,
          createdAt: typeof d.created_at === 'string' ? d.created_at : d.created_at.toISOString(),
        }));
      },
      listRoles: async (workspaceId: string): Promise<RoleDefinition[]> => {
        await syncNewPluginDefaultPermissions(workspaceId);
        const rows = await ctx.db.query<RoleRow>(
          'SELECT * FROM roles WHERE workspace_id = $1 ORDER BY is_system DESC, role_key ASC',
          [workspaceId]
        );
        return rows.map((r) => ({
          id: r.id,
          workspaceId: r.workspace_id,
          key: r.role_key,
          name: r.name,
          description: r.description ?? undefined,
          permissions: JSON.parse(r.permissions_json) as string[],
          isSystem: r.is_system,
        }));
      },
      resolvePermissionsForRoles,
    };

    ctx.capabilities.register('cap:identity/v1', identityProvider);
    ctx.capabilities.register('cap:directory/v1', directoryProvider);

    // ==================== Actions ====================

    /** First-time super admin setup when auth plugin is newly enabled */
    ctx.actions.register('setup_admin', async (payload) => {
      const hasAny = await identityProvider.hasUsers!();
      if (hasAny) {
        throw new Error('超级管理员已初始化，请直接登录');
      }
      const username = String(payload.username ?? 'admin').trim().toLowerCase();
      const displayName = String(payload.displayName ?? '超级管理员').trim();
      const workspaceName = String(payload.workspaceName ?? payload.orgName ?? '').trim().slice(0, 64);
      const password = String(payload.password ?? '');
      const email = payload.email ? String(payload.email) : `${username}@company.local`;

      const id = `usr_${randomUUID().slice(0, 10)}`;
      const hash = hashPassword(password);

      await ctx.db.query(
        `INSERT INTO users (id, workspace_id, username, display_name, email, password_hash, department_id, roles_json, status, is_server_admin, is_guest)
         VALUES ($1, $2, $3, $4, $5, $6, 'dept_hq', $7, 'active', TRUE, FALSE)`,
        [id, DEFAULT_WS, username, displayName, email, hash, JSON.stringify(['admin'])]
      );
      await ctx.db.query(
        `INSERT INTO workspace_memberships (workspace_id, user_id, department_id, roles_json, direct_grants_json, direct_denies_json, status)
         VALUES ($1, $2, 'dept_hq', $3, '[]', '[]', 'active')
         ON CONFLICT (workspace_id, user_id) DO NOTHING`,
        [DEFAULT_WS, id, JSON.stringify(['admin'])]
      );
      if (workspaceName) {
        await ctx.db.query(
          `UPDATE workspaces SET owner_user_id = $1, name = $2 WHERE id = $3 AND owner_user_id = 'system'`,
          [id, workspaceName, DEFAULT_WS]
        );
      } else {
        await ctx.db.query(
          `UPDATE workspaces SET owner_user_id = $1 WHERE id = $2 AND owner_user_id = 'system'`,
          [id, DEFAULT_WS]
        );
      }

      const member = (await loadMemberRow(DEFAULT_WS, id))!;
      const session = await issueSession(member, DEFAULT_WS);
      await ctx.security.audit({
        principal: session.principal,
        action: 'auth.setup_admin',
        decision: 'allow',
        metadata: { username },
      });
      return session;
    });

    ctx.actions.register('login', async (payload) => {
      const username = String(payload.username ?? '').trim();
      const password = String(payload.password ?? '');
      const session = await identityProvider.authenticate!({ username, password });
      await ctx.security.audit({
        principal: session.principal,
        action: 'auth.login',
        decision: 'allow',
      });
      return session;
    });

    ctx.actions.register('create_user', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'org.users.manage');
      const username = String(payload.username ?? '').trim().toLowerCase();
      const displayName = String(payload.displayName ?? username).trim();
      const password = String(payload.password ?? '');
      const email =
        payload.email !== undefined && String(payload.email).trim()
          ? String(payload.email).trim()
          : `${username}@company.local`;
      const phone = payload.phone ? String(payload.phone).trim() : null;
      const jobTitle = payload.jobTitle ? String(payload.jobTitle).trim() : null;
      const employeeNo = payload.employeeNo ? String(payload.employeeNo).trim() : null;
      const departmentId =
        payload.departmentId === null || payload.departmentId === ''
          ? null
          : payload.departmentId
            ? String(payload.departmentId)
            : defaultMemberDeptIdFor(principal.workspaceId);
      const roles =
        Array.isArray(payload.roles) && payload.roles.length > 0
          ? uniqueStrings(payload.roles.map(String))
          : ['member'];
      const directGrants = Array.isArray(payload.directGrants)
        ? uniqueStrings(payload.directGrants.map(String)).filter((p) => p !== '*')
        : [];
      const directDenies = Array.isArray(payload.directDenies)
        ? uniqueStrings(payload.directDenies.map(String)).filter((p) => p !== '*')
        : [];

      if (!/^[a-z0-9._-]{2,32}$/.test(username)) {
        throw new Error('组织内用户名仅支持 2-32 位小写字母、数字和 ._-');
      }
      if (!displayName || displayName.length > 60) {
        throw new Error('显示姓名不能为空且不超过 60 字');
      }
      if (password.length < 6) {
        throw new Error('初始密码长度至少为 6 位');
      }
      // 1. Check uniqueness strictly WITHIN THIS ORGANIZATION (zero cross-org collision or enumeration!)
      const existingInOrg = await ctx.db.query<{ user_id: string }>(
        `SELECT user_id FROM workspace_memberships
         WHERE workspace_id = $1 AND LOWER(org_username) = $2 LIMIT 1`,
        [principal.workspaceId, username]
      );
      if (existingInOrg.length > 0) {
        throw new Error(`本组织内已存在成员用户名 @${username}，请更换本组织内用户名`);
      }
      await assertWorkspaceMemberLimit(principal.workspaceId, principal, 1);

      // 2. Determine login identifier:
      //    - On multi-tenant cloud or when global username is already taken by another org,
      //      mint an org-autonomous managed login handle (`username@org_slug`) with ZERO cross-org collision!
      //    - On single-org self-hosted default workspace when global username is free, keep plain `username`.
      const cfg = readPublicDemoConfig();
      const wsMetaRows = await ctx.db.query<{ slug: string }>(
        `SELECT slug FROM workspaces WHERE id = $1 LIMIT 1`,
        [principal.workspaceId]
      );
      const wsSlug = wsMetaRows[0]?.slug || principal.workspaceId;
      const existingGlobal = await ctx.db.query<{ id: string }>(
        'SELECT id FROM users WHERE LOWER(username) = $1 LIMIT 1',
        [username]
      );
      const useOrgScopedLogin =
        cfg.deploymentMode === 'cloud-multi-tenant' ||
        principal.workspaceId !== DEFAULT_WS ||
        existingGlobal.length > 0;

      let loginUsername = username;
      let accountScope: 'global' | 'org_managed' = 'global';
      let membershipType: 'local' | 'managed' = 'local';
      if (useOrgScopedLogin) {
        accountScope = 'org_managed';
        membershipType = 'managed';
        let candidate = `${username}@${wsSlug}`;
        const scopedHit = await ctx.db.query<{ id: string }>(
          'SELECT id FROM users WHERE LOWER(username) = $1 LIMIT 1',
          [candidate]
        );
        if (scopedHit.length > 0) {
          candidate = `${username}.${randomUUID().slice(0, 4)}@${wsSlug}`;
        }
        loginUsername = candidate;
      }

      const id = `usr_${randomUUID().slice(0, 10)}`;
      const hash = hashPassword(password);
      await ctx.db.query(
        `INSERT INTO users
         (id, workspace_id, username, display_name, email, phone, job_title, employee_no, password_hash, department_id, roles_json, direct_grants_json, direct_denies_json, status, email_verified, account_scope, managed_workspace_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'active', TRUE, $14, $15)`,
        [
          id,
          principal.workspaceId,
          loginUsername,
          displayName,
          email,
          phone,
          jobTitle,
          employeeNo,
          hash,
          departmentId,
          JSON.stringify(roles),
          JSON.stringify(directGrants),
          JSON.stringify(directDenies),
          accountScope,
          accountScope === 'org_managed' ? principal.workspaceId : null,
        ]
      );
      await ctx.db.query(
        `INSERT INTO workspace_memberships
         (workspace_id, user_id, department_id, roles_json, direct_grants_json, direct_denies_json, job_title, employee_no, org_username, org_display_name, membership_type, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'active')
         ON CONFLICT (workspace_id, user_id) DO NOTHING`,
        [
          principal.workspaceId,
          id,
          departmentId,
          JSON.stringify(roles),
          JSON.stringify(directGrants),
          JSON.stringify(directDenies),
          jobTitle,
          employeeNo,
          username,
          displayName,
          membershipType,
        ]
      );

      await ctx.security.audit({
        principal,
        action: 'org.user.create',
        resource: id,
        decision: 'allow',
        metadata: { orgUsername: username, loginHandle: loginUsername, accountScope, roles, departmentId, jobTitle },
      });

      const createdRow = await loadMemberRow(principal.workspaceId, id);
      const created = createdRow ? serializeDirectoryUser(createdRow, 0) : await directoryProvider.getUserById(id);
      ctx.events.publish('org.updated', { entity: 'user', action: 'create', id });
      return { user: created, loginHandle: loginUsername };
    });

    /** Invite/add an existing account on this server into the current workspace by exact username */
    ctx.actions.register('add_existing_member', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'org.users.manage');
      const demoCfg = readPublicDemoConfig();
      if ((demoCfg.publicSignupEnabled || demoCfg.guestQuickTryEnabled) && principal.isServerAdmin !== true) {
        throw new Error('公开体验模式下请使用「团队邀请码」邀请其他用户加入，禁止直接按用户名拉取陌生账号');
      }
      const username = String(payload.username ?? '').trim().toLowerCase().replace(/^@/, '');
      if (!username) throw new Error('请输入要加入本团队的账号用户名');
      const roles =
        Array.isArray(payload.roles) && payload.roles.length > 0
          ? uniqueStrings(payload.roles.map(String))
          : ['member'];
      const departmentId =
        payload.departmentId === null || payload.departmentId === ''
          ? null
          : payload.departmentId
            ? String(payload.departmentId)
            : defaultMemberDeptIdFor(principal.workspaceId);

      const userRows = await ctx.db.query<UserRow>(
        `SELECT * FROM users WHERE username = $1 AND status = 'active'`,
        [username]
      );
      const account = userRows[0];
      if (!account) {
        throw new Error(`未找到处于启用状态的账号 @${username}`);
      }
      const existing = await loadMemberRow(principal.workspaceId, account.id);
      if (existing) {
        if (existing.status === 'active') {
          throw new Error(`@${username} 已经是当前团队成员`);
        }
        await assertWorkspaceMemberLimit(principal.workspaceId, principal, 1);
        await ctx.db.query(
          `UPDATE workspace_memberships SET status = 'active', roles_json = $1, department_id = $2 WHERE workspace_id = $3 AND user_id = $4`,
          [JSON.stringify(roles), departmentId, principal.workspaceId, account.id]
        );
      } else {
        await assertWorkspaceMemberLimit(principal.workspaceId, principal, 1);
        await ctx.db.query(
          `INSERT INTO workspace_memberships
           (workspace_id, user_id, department_id, roles_json, direct_grants_json, direct_denies_json, status)
           VALUES ($1, $2, $3, $4, '[]', '[]', 'active')`,
          [principal.workspaceId, account.id, departmentId, JSON.stringify(roles)]
        );
      }
      await ctx.security.audit({
        principal,
        action: 'org.member.add_existing',
        resource: account.id,
        decision: 'allow',
        metadata: { username, roles, departmentId },
      });
      const added = await loadMemberRow(principal.workspaceId, account.id);
      ctx.events.publish('org.updated', { entity: 'user', action: 'add_existing', id: account.id });
      return { user: added ? serializeDirectoryUser(added, 0) : null };
    });

    /** Admin comprehensive member edit (profile, department, roles, direct permission overrides, status) */
    ctx.actions.register('update_user', async (payload, { principal }) => {
      const userId = String(payload.userId ?? '').trim();
      if (!userId) throw new Error('缺少目标成员 userId');

      const touchesProfileOrAccount =
        payload.displayName !== undefined ||
        payload.email !== undefined ||
        payload.phone !== undefined ||
        payload.jobTitle !== undefined ||
        payload.employeeNo !== undefined ||
        payload.departmentId !== undefined ||
        payload.status !== undefined;
      const touchesPermissions =
        payload.roles !== undefined ||
        payload.directGrants !== undefined ||
        payload.directDenies !== undefined;

      if (touchesProfileOrAccount || !touchesPermissions) {
        ctx.security.assertPermission(principal, 'org.users.manage');
      }
      if (touchesPermissions) {
        ctx.security.assertPermission(principal, 'org.roles.manage');
      }

      const current = await loadMemberRow(principal.workspaceId, userId);
      if (!current) throw new Error('目标成员不存在');

      const nextDisplayName =
        payload.displayName !== undefined ? String(payload.displayName).trim() : (current.org_display_name || current.display_name);
      if (!nextDisplayName || nextDisplayName.length > 60) {
        throw new Error('显示姓名不能为空且不超过 60 字');
      }

      const nextEmail =
        payload.email !== undefined
          ? String(payload.email).trim() || null
          : current.email;
      if (nextEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
        throw new Error('邮箱格式不正确');
      }

      const nextPhone =
        payload.phone !== undefined ? String(payload.phone).trim() || null : (current.phone ?? null);
      const nextJobTitle =
        payload.jobTitle !== undefined
          ? String(payload.jobTitle).trim() || null
          : (current.job_title ?? null);
      const nextEmployeeNo =
        payload.employeeNo !== undefined
          ? String(payload.employeeNo).trim() || null
          : (current.employee_no ?? null);
      const nextDepartmentId =
        payload.departmentId !== undefined
          ? payload.departmentId
            ? String(payload.departmentId)
            : null
          : current.department_id;

      const currentRoles = parseStringArray(current.roles_json);
      const nextRoles =
        payload.roles !== undefined
          ? uniqueStrings((Array.isArray(payload.roles) ? payload.roles : []).map(String))
          : currentRoles;
      if (nextRoles.length === 0) {
        throw new Error('成员至少需要分配 1 个角色');
      }

      const nextDirectGrants =
        payload.directGrants !== undefined
          ? uniqueStrings((Array.isArray(payload.directGrants) ? payload.directGrants : []).map(String)).filter(
              (p) => p !== '*'
            )
          : parseStringArray(current.direct_grants_json);
      const nextDirectDenies =
        payload.directDenies !== undefined
          ? uniqueStrings((Array.isArray(payload.directDenies) ? payload.directDenies : []).map(String)).filter(
              (p) => p !== '*'
            )
          : parseStringArray(current.direct_denies_json);
      // Ensure a permission is never simultaneously granted and denied
      const denySet = new Set(nextDirectDenies);
      const cleanGrants = nextDirectGrants.filter((p) => !denySet.has(p));

      const nextStatus: 'active' | 'disabled' =
        payload.status === 'disabled'
          ? 'disabled'
          : payload.status === 'active'
            ? 'active'
            : current.status;

      if (nextStatus === 'disabled' && userId === principal.id) {
        throw new Error('不能停用当前登录的管理员自身账号');
      }
      if (current.status !== 'active' && nextStatus === 'active') {
        await assertWorkspaceMemberLimit(principal.workspaceId, principal, 1);
      }

      await assertRetainsActiveAdmin(principal.workspaceId, (u) =>
        u.id === userId
          ? { status: nextStatus, roles: nextRoles }
          : { status: u.status, roles: parseStringArray(u.roles_json) }
      );

      await ctx.db.query(
        `UPDATE users
         SET display_name = $1,
             email = $2,
             phone = $3
         WHERE id = $4`,
        [current.account_scope === 'org_managed' ? nextDisplayName : current.display_name, nextEmail, nextPhone, userId]
      );
      await ctx.db.query(
        `UPDATE workspace_memberships
         SET job_title = $1,
             employee_no = $2,
             department_id = $3,
             roles_json = $4,
             direct_grants_json = $5,
             direct_denies_json = $6,
             status = $7,
             org_display_name = COALESCE($10, org_display_name)
         WHERE workspace_id = $8 AND user_id = $9`,
        [
          nextJobTitle,
          nextEmployeeNo,
          nextDepartmentId,
          JSON.stringify(nextRoles),
          JSON.stringify(cleanGrants),
          JSON.stringify(nextDirectDenies),
          nextStatus,
          principal.workspaceId,
          userId,
          payload.displayName !== undefined ? nextDisplayName : null,
        ]
      );

      if (nextStatus === 'disabled') {
        const remainingActive = await ctx.db.query<{ c: string }>(
          `SELECT COUNT(*)::text AS c FROM workspace_memberships WHERE user_id = $1 AND status = 'active'`,
          [userId]
        );
        if (Number(remainingActive[0]?.c ?? 0) === 0) {
          await ctx.db.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [userId]);
          await ctx.db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
        } else {
          await ctx.db.query(
            'DELETE FROM sessions WHERE user_id = $1 AND active_workspace_id = $2',
            [userId, principal.workspaceId]
          );
        }
      } else {
        await ctx.db.query(`UPDATE users SET status = 'active' WHERE id = $1`, [userId]);
      }

      await ctx.security.audit({
        principal,
        action: 'org.user.update',
        resource: userId,
        decision: 'allow',
        metadata: {
          displayName: nextDisplayName,
          departmentId: nextDepartmentId,
          roles: nextRoles,
          directGrants: cleanGrants,
          directDenies: nextDirectDenies,
          status: nextStatus,
        },
      });

      const updatedRow = await loadMemberRow(principal.workspaceId, userId);
      const updatedUser = updatedRow ? serializeDirectoryUser(updatedRow) : await directoryProvider.getUserById(userId);
      const effectivePermissions = await resolveEffectivePermissions(
        principal.workspaceId,
        nextRoles,
        cleanGrants,
        nextDirectDenies
      );
      ctx.events.publish('org.updated', {
        entity: 'user',
        action: 'update',
        id: userId,
        workspaceId: principal.workspaceId,
        status: nextStatus,
      });
      return { user: updatedUser, effectivePermissions };
    });

    ctx.actions.register('update_user_roles', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'org.roles.manage');
      const userId = String(payload.userId ?? '').trim();
      const roles = Array.isArray(payload.roles) ? uniqueStrings(payload.roles.map(String)) : [];
      if (!userId || roles.length === 0) {
        throw new Error('userId 与 roles 不能为空');
      }
      await assertRetainsActiveAdmin(principal.workspaceId, (u) =>
        u.id === userId
          ? { status: u.status, roles }
          : { status: u.status, roles: parseStringArray(u.roles_json) }
      );
      await ctx.db.query(
        'UPDATE workspace_memberships SET roles_json = $1 WHERE user_id = $2 AND workspace_id = $3',
        [JSON.stringify(roles), userId, principal.workspaceId]
      );
      await ctx.security.audit({
        principal,
        action: 'org.user.roles.update',
        resource: userId,
        decision: 'allow',
        metadata: { roles },
      });
      ctx.events.publish('org.updated', { entity: 'user', action: 'roles', id: userId });
      const updated = await loadMemberRow(principal.workspaceId, userId);
      return { user: updated ? serializeDirectoryUser(updated) : null };
    });

    /** Fine-grained per-user permission overrides (direct grants & denies on top of roles) */
    ctx.actions.register('update_user_permissions', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'org.roles.manage');
      const userId = String(payload.userId ?? '').trim();
      if (!userId) throw new Error('缺少目标成员 userId');
      const current = await loadMemberRow(principal.workspaceId, userId);
      if (!current) throw new Error('目标成员不存在');

      const directDenies = uniqueStrings(
        (Array.isArray(payload.directDenies) ? payload.directDenies : []).map(String)
      ).filter((p) => p !== '*');
      const denySet = new Set(directDenies);
      const directGrants = uniqueStrings(
        (Array.isArray(payload.directGrants) ? payload.directGrants : []).map(String)
      ).filter((p) => p !== '*' && !denySet.has(p));

      await ctx.db.query(
        'UPDATE workspace_memberships SET direct_grants_json = $1, direct_denies_json = $2 WHERE user_id = $3 AND workspace_id = $4',
        [JSON.stringify(directGrants), JSON.stringify(directDenies), userId, principal.workspaceId]
      );
      await ctx.security.audit({
        principal,
        action: 'org.user.permissions.update',
        resource: userId,
        decision: 'allow',
        metadata: { directGrants, directDenies },
      });
      const roles = parseStringArray(current.roles_json);
      const effectivePermissions = await resolveEffectivePermissions(
        principal.workspaceId,
        roles,
        directGrants,
        directDenies
      );
      ctx.events.publish('org.updated', { entity: 'user', action: 'permissions', id: userId });
      const updated = await loadMemberRow(principal.workspaceId, userId);
      return { user: updated ? serializeDirectoryUser(updated) : null, effectivePermissions };
    });

    /** Freeze/disable or reactivate a member in the current workspace */
    ctx.actions.register('set_user_status', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'org.users.manage');
      const userId = String(payload.userId ?? '').trim();
      const status = payload.status === 'disabled' ? 'disabled' : 'active';
      if (!userId) throw new Error('缺少目标成员 userId');
      if (status === 'disabled' && userId === principal.id) {
        throw new Error('不能停用当前登录的管理员自身账号');
      }
      await assertRetainsActiveAdmin(principal.workspaceId, (u) =>
        u.id === userId
          ? { status, roles: parseStringArray(u.roles_json) }
          : { status: u.status, roles: parseStringArray(u.roles_json) }
      );
      await ctx.db.query(
        'UPDATE workspace_memberships SET status = $1 WHERE user_id = $2 AND workspace_id = $3',
        [status, userId, principal.workspaceId]
      );
      if (status === 'disabled') {
        const remaining = await ctx.db.query<{ c: string }>(
          `SELECT COUNT(*)::text AS c FROM workspace_memberships WHERE user_id = $1 AND status = 'active'`,
          [userId]
        );
        if (Number(remaining[0]?.c ?? 0) === 0) {
          await ctx.db.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [userId]);
          await ctx.db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
        } else {
          await ctx.db.query(
            'DELETE FROM sessions WHERE user_id = $1 AND active_workspace_id = $2',
            [userId, principal.workspaceId]
          );
        }
      } else {
        await ctx.db.query(`UPDATE users SET status = 'active' WHERE id = $1`, [userId]);
      }
      await ctx.security.audit({
        principal,
        action: status === 'disabled' ? 'org.user.disable' : 'org.user.enable',
        resource: userId,
        decision: 'allow',
        metadata: { status },
      });
      ctx.events.publish('org.updated', {
        entity: 'user',
        action: 'status',
        id: userId,
        workspaceId: principal.workspaceId,
        status,
      });
      const updated = await loadMemberRow(principal.workspaceId, userId);
      return { user: updated ? serializeDirectoryUser(updated) : null };
    });

    /** Admin reset member password (with optional forced session sign-out) */
    ctx.actions.register('admin_reset_password', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'org.users.manage');
      const userId = String(payload.userId ?? '').trim();
      const newPassword = String(payload.newPassword ?? '');
      const revokeSessions = payload.revokeSessions !== false;
      if (!userId) throw new Error('缺少目标成员 userId');
      if (newPassword.length < 6) {
        throw new Error('重置后的新密码长度至少为 6 位');
      }
      const member = await loadMemberRow(principal.workspaceId, userId);
      if (!member) throw new Error('目标成员不存在');
      if (principal.isServerAdmin !== true) {
        if (member.is_server_admin) {
          throw new Error('无权修改平台实例超级管理员的密码');
        }
        const otherWs = await ctx.db.query<{ c: string }>(
          'SELECT COUNT(*)::text AS c FROM workspace_memberships WHERE user_id = $1 AND workspace_id <> $2',
          [userId, principal.workspaceId]
        );
        if (Number(otherWs[0]?.c ?? 0) > 0) {
          throw new Error('该成员同时属于其他团队，仅平台超管或本人可修改其账号密码');
        }
      }
      const nextHash = hashPassword(newPassword);
      await ctx.db.query('UPDATE users SET password_hash = $1 WHERE id = $2', [nextHash, userId]);
      if (revokeSessions) {
        await ctx.db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
      }
      await ctx.security.audit({
        principal,
        action: 'org.user.password.reset',
        resource: userId,
        decision: 'allow',
        metadata: { revokeSessions },
      });
      ctx.events.publish('org.updated', { entity: 'user', action: 'password_reset', id: userId });
      return { ok: true, revokedSessions: revokeSessions };
    });

    /** Force sign out a member across all active devices */
    ctx.actions.register('revoke_user_sessions', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'org.users.manage');
      const userId = String(payload.userId ?? '').trim();
      if (!userId) throw new Error('缺少目标成员 userId');
      const member = await loadMemberRow(principal.workspaceId, userId);
      if (!member) throw new Error('目标成员不存在');
      if (principal.isServerAdmin !== true && member.is_server_admin) {
        throw new Error('无权强制下线平台实例超级管理员');
      }
      const deleted =
        principal.isServerAdmin === true
          ? await ctx.db.query<{ token_hash: string }>(
              'DELETE FROM sessions WHERE user_id = $1 RETURNING token_hash',
              [userId]
            )
          : await ctx.db.query<{ token_hash: string }>(
              'DELETE FROM sessions WHERE user_id = $1 AND active_workspace_id = $2 RETURNING token_hash',
              [userId, principal.workspaceId]
            );
      await ctx.security.audit({
        principal,
        action: 'org.user.sessions.revoke',
        resource: userId,
        decision: 'allow',
        metadata: { revokedCount: deleted.length },
      });
      ctx.events.publish('org.updated', { entity: 'user', action: 'sessions_revoked', id: userId });
      return { ok: true, revokedCount: deleted.length };
    });

    /** Remove member from current workspace (and delete account if no other workspace memberships remain) */
    ctx.actions.register('delete_user', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'org.users.manage');
      const userId = String(payload.userId ?? '').trim();
      if (!userId) throw new Error('缺少目标成员 userId');
      if (userId === principal.id) {
        throw new Error('不能删除当前登录的管理员自身账号');
      }
      const target = await loadMemberRow(principal.workspaceId, userId);
      if (!target) throw new Error('目标成员不存在');
      if (principal.isServerAdmin !== true && target.is_server_admin) {
        throw new Error('无权移出平台实例超级管理员');
      }

      await assertRetainsActiveAdmin(principal.workspaceId, (u) =>
        u.id === userId
          ? { status: 'disabled', roles: [] }
          : { status: u.status, roles: parseStringArray(u.roles_json) }
      );

      await ctx.db.query(
        'UPDATE departments SET leader_user_id = NULL WHERE leader_user_id = $1 AND workspace_id = $2',
        [userId, principal.workspaceId]
      );
      await ctx.db.query(
        'DELETE FROM workspace_memberships WHERE user_id = $1 AND workspace_id = $2',
        [userId, principal.workspaceId]
      );
      await ctx.db.query(
        'DELETE FROM sessions WHERE user_id = $1 AND active_workspace_id = $2',
        [userId, principal.workspaceId]
      );
      const otherMemberships = await ctx.db.query<{ c: string }>(
        'SELECT COUNT(*)::text AS c FROM workspace_memberships WHERE user_id = $1',
        [userId]
      );
      if (Number(otherMemberships[0]?.c ?? 0) === 0) {
        await ctx.db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
        await ctx.db.query('DELETE FROM users WHERE id = $1', [userId]);
      }

      await ctx.security.audit({
        principal,
        action: 'org.user.delete',
        resource: userId,
        decision: 'allow',
        metadata: { username: target.username, displayName: target.display_name },
      });
      ctx.events.publish('org.updated', {
        entity: 'user',
        action: 'delete',
        id: userId,
        workspaceId: principal.workspaceId,
        status: 'disabled',
      });
      return { ok: true, deletedUserId: userId };
    });

    /** Batch member operations (move department, replace roles, enable/disable) */
    ctx.actions.register('batch_update_users', async (payload, { principal }) => {
      const userIds = Array.isArray(payload.userIds)
        ? uniqueStrings(payload.userIds.map(String))
        : [];
      if (userIds.length === 0) throw new Error('请先勾选至少 1 名成员');

      const hasRoles = payload.roles !== undefined;
      const hasDept = payload.departmentId !== undefined;
      const hasStatus = payload.status !== undefined;
      if (hasDept || hasStatus) ctx.security.assertPermission(principal, 'org.users.manage');
      if (hasRoles) ctx.security.assertPermission(principal, 'org.roles.manage');

      const idSet = new Set(userIds);
      const nextRoles = hasRoles
        ? uniqueStrings((Array.isArray(payload.roles) ? payload.roles : []).map(String))
        : undefined;
      if (hasRoles && (!nextRoles || nextRoles.length === 0)) {
        throw new Error('批量角色配置至少需要 1 个角色');
      }
      const nextStatus: 'active' | 'disabled' | undefined = hasStatus
        ? payload.status === 'disabled'
          ? 'disabled'
          : 'active'
        : undefined;
      if (nextStatus === 'disabled' && idSet.has(principal.id)) {
        throw new Error('批量停用列表不能包含当前登录的管理员自身');
      }

      if (hasRoles || hasStatus) {
        await assertRetainsActiveAdmin(principal.workspaceId, (u) => {
          if (!idSet.has(u.id)) {
            return { status: u.status, roles: parseStringArray(u.roles_json) };
          }
          return {
            status: nextStatus ?? u.status,
            roles: nextRoles ?? parseStringArray(u.roles_json),
          };
        });
      }

      const nextDept = hasDept ? (payload.departmentId ? String(payload.departmentId) : null) : undefined;
      for (const uid of userIds) {
        if (hasDept) {
          await ctx.db.query(
            'UPDATE workspace_memberships SET department_id = $1 WHERE user_id = $2 AND workspace_id = $3',
            [nextDept ?? null, uid, principal.workspaceId]
          );
        }
        if (hasRoles && nextRoles) {
          await ctx.db.query(
            'UPDATE workspace_memberships SET roles_json = $1 WHERE user_id = $2 AND workspace_id = $3',
            [JSON.stringify(nextRoles), uid, principal.workspaceId]
          );
        }
        if (hasStatus && nextStatus) {
          await ctx.db.query(
            'UPDATE workspace_memberships SET status = $1 WHERE user_id = $2 AND workspace_id = $3',
            [nextStatus, uid, principal.workspaceId]
          );
          if (nextStatus === 'disabled') {
            const rem = await ctx.db.query<{ c: string }>(
              `SELECT COUNT(*)::text AS c FROM workspace_memberships WHERE user_id = $1 AND status = 'active'`,
              [uid]
            );
            if (Number(rem[0]?.c ?? 0) === 0) {
              await ctx.db.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [uid]);
              await ctx.db.query('DELETE FROM sessions WHERE user_id = $1', [uid]);
            } else {
              await ctx.db.query(
                'DELETE FROM sessions WHERE user_id = $1 AND active_workspace_id = $2',
                [uid, principal.workspaceId]
              );
            }
          } else {
            await ctx.db.query(`UPDATE users SET status = 'active' WHERE id = $1`, [uid]);
          }
        }
      }

      await ctx.security.audit({
        principal,
        action: 'org.users.batch_update',
        decision: 'allow',
        metadata: { userIds, departmentId: nextDept, roles: nextRoles, status: nextStatus },
      });
      ctx.events.publish('org.updated', {
        entity: 'users',
        action: 'batch_update',
        workspaceId: principal.workspaceId,
        userIds,
        status: nextStatus,
      });
      return { ok: true, updatedCount: userIds.length };
    });

    ctx.actions.register('upsert_role', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'org.roles.manage');
      await syncNewPluginDefaultPermissions(principal.workspaceId);
      const key = String(payload.key ?? '').trim().toLowerCase();
      const name = String(payload.name ?? key).trim();
      const description = payload.description ? String(payload.description).trim() : '';
      const rawPerms = Array.isArray(payload.permissions) ? uniqueStrings(payload.permissions.map(String)) : [];
      if (!/^[a-z0-9_-]{2,32}$/.test(key)) {
        throw new Error('角色标识仅支持 2-32 位小写字母、数字、下划线或连字符');
      }
      if (!name || name.length > 48) {
        throw new Error('角色名称不能为空且不超过 48 字');
      }
      const permissions = key === 'admin' ? ['*'] : rawPerms.filter((p) => p !== '*');
      const id = roleIdFor(principal.workspaceId, key);
      await ctx.db.query(
        `INSERT INTO roles (id, workspace_id, role_key, name, description, permissions_json, is_system)
         VALUES ($1, $2, $3, $4, $5, $6, FALSE)
         ON CONFLICT (workspace_id, role_key)
         DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, permissions_json = EXCLUDED.permissions_json`,
        [id, principal.workspaceId, key, name, description, JSON.stringify(permissions)]
      );
      await ctx.security.audit({
        principal,
        action: 'org.role.upsert',
        resource: key,
        decision: 'allow',
        metadata: { name, permissions },
      });
      ctx.events.publish('org.updated', { entity: 'role', action: 'upsert', id: key });
      return { roles: await directoryProvider.listRoles(principal.workspaceId) };
    });

    /** Delete a custom role and safely fall back affected users to 'member' if needed */
    ctx.actions.register('delete_role', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'org.roles.manage');
      const key = String(payload.key ?? '').trim().toLowerCase();
      if (!key) throw new Error('缺少角色标识 key');
      const rows = await ctx.db.query<RoleRow>(
        'SELECT * FROM roles WHERE workspace_id = $1 AND role_key = $2',
        [principal.workspaceId, key]
      );
      const role = rows[0];
      if (!role) throw new Error('目标角色不存在');
      if (role.is_system || ['admin', 'manager', 'member'].includes(key)) {
        throw new Error(`系统内置角色「${role.name}」不可删除`);
      }

      const users = await ctx.db.query<UserRow>(
        `${MEMBER_SELECT} WHERE m.workspace_id = $1`,
        [principal.workspaceId]
      );
      for (const u of users) {
        const curRoles = parseStringArray(u.roles_json);
        if (curRoles.includes(key)) {
          const next = curRoles.filter((rk) => rk !== key);
          if (next.length === 0) next.push('member');
          await ctx.db.query(
            'UPDATE workspace_memberships SET roles_json = $1 WHERE user_id = $2 AND workspace_id = $3',
            [JSON.stringify(next), u.id, principal.workspaceId]
          );
        }
      }
      await ctx.db.query('DELETE FROM roles WHERE id = $1 AND workspace_id = $2', [
        role.id,
        principal.workspaceId,
      ]);
      await ctx.security.audit({
        principal,
        action: 'org.role.delete',
        resource: key,
        decision: 'allow',
        metadata: { name: role.name },
      });
      ctx.events.publish('org.updated', { entity: 'role', action: 'delete', id: key });
      return { roles: await directoryProvider.listRoles(principal.workspaceId) };
    });

    /** Assign or remove a single role for a user directly from Role Management view */
    ctx.actions.register('set_role_member', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'org.roles.manage');
      const roleKey = String(payload.roleKey ?? '').trim().toLowerCase();
      const userId = String(payload.userId ?? '').trim();
      const assign = Boolean(payload.assign);
      if (!roleKey || !userId) throw new Error('缺少 roleKey 或 userId');

      const [roleRows, target] = await Promise.all([
        ctx.db.query<RoleRow>(
          'SELECT * FROM roles WHERE workspace_id = $1 AND role_key = $2',
          [principal.workspaceId, roleKey]
        ),
        loadMemberRow(principal.workspaceId, userId),
      ]);
      if (roleRows.length === 0) throw new Error('目标角色不存在');
      if (!target) throw new Error('目标成员不存在');

      const curRoles = parseStringArray(target.roles_json);
      let nextRoles = assign
        ? uniqueStrings([...curRoles, roleKey])
        : curRoles.filter((r) => r !== roleKey);
      if (nextRoles.length === 0) {
        if (roleKey === 'member') {
          throw new Error('成员至少需要保留 1 个角色，请先为其分配其他角色');
        }
        nextRoles = ['member'];
      }

      await assertRetainsActiveAdmin(principal.workspaceId, (u) =>
        u.id === userId
          ? { status: u.status, roles: nextRoles }
          : { status: u.status, roles: parseStringArray(u.roles_json) }
      );

      await ctx.db.query(
        'UPDATE workspace_memberships SET roles_json = $1 WHERE user_id = $2 AND workspace_id = $3',
        [JSON.stringify(nextRoles), userId, principal.workspaceId]
      );
      await ctx.security.audit({
        principal,
        action: assign ? 'org.role.member.add' : 'org.role.member.remove',
        resource: `${roleKey}:${userId}`,
        decision: 'allow',
        metadata: { roleKey, userId, nextRoles },
      });
      ctx.events.publish('org.updated', { entity: 'role_member', id: roleKey });
      const updated = await loadMemberRow(principal.workspaceId, userId);
      return { user: updated ? serializeDirectoryUser(updated) : null };
    });

    ctx.actions.register('create_department', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'org.departments.manage');
      const name = String(payload.name ?? '').trim();
      const parentId =
        payload.parentId === null || payload.parentId === ''
          ? null
          : payload.parentId
            ? String(payload.parentId)
            : rootDeptIdFor(principal.workspaceId);
      const leaderUserId = payload.leaderUserId ? String(payload.leaderUserId) : null;
      const description = payload.description ? String(payload.description).trim() : null;
      if (!name || name.length > 60) throw new Error('部门名称不能为空且不超过 60 字');
      const id = `dept_${randomUUID().slice(0, 8)}`;
      await ctx.db.query(
        'INSERT INTO departments (id, workspace_id, name, parent_id, leader_user_id, description) VALUES ($1, $2, $3, $4, $5, $6)',
        [id, principal.workspaceId, name, parentId, leaderUserId, description]
      );
      await ctx.security.audit({
        principal,
        action: 'org.department.create',
        resource: id,
        decision: 'allow',
        metadata: { name, parentId, leaderUserId },
      });
      ctx.events.publish('org.updated', { entity: 'department', action: 'create', id });
      return { departmentId: id, departments: await directoryProvider.listDepartments(principal.workspaceId) };
    });

    /** Rename, reparent (with cycle protection), or set leader/description on a department */
    ctx.actions.register('update_department', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'org.departments.manage');
      const departmentId = String(payload.departmentId ?? '').trim();
      if (!departmentId) throw new Error('缺少部门 departmentId');

      const allDepts = await ctx.db.query<DeptRow>(
        'SELECT * FROM departments WHERE workspace_id = $1',
        [principal.workspaceId]
      );
      const deptMap = new Map(allDepts.map((d) => [d.id, d]));
      const current = deptMap.get(departmentId);
      if (!current) throw new Error('目标部门不存在');

      const nextName = payload.name !== undefined ? String(payload.name).trim() : current.name;
      if (!nextName || nextName.length > 60) throw new Error('部门名称不能为空且不超过 60 字');

      const nextParentId =
        payload.parentId !== undefined
          ? payload.parentId
            ? String(payload.parentId)
            : null
          : current.parent_id;

      // Cycle detection when moving department in hierarchy
      if (nextParentId) {
        if (nextParentId === departmentId) {
          throw new Error('不能将部门设置为自身的子部门');
        }
        if (!deptMap.has(nextParentId)) {
          throw new Error('指定的上级部门不存在');
        }
        let cursor: string | null = nextParentId;
        const visited = new Set<string>([departmentId]);
        while (cursor) {
          if (visited.has(cursor)) {
            throw new Error('不能将部门移动到自身或其下级子部门中');
          }
          visited.add(cursor);
          cursor = deptMap.get(cursor)?.parent_id ?? null;
        }
      }

      const nextLeader =
        payload.leaderUserId !== undefined
          ? payload.leaderUserId
            ? String(payload.leaderUserId)
            : null
          : (current.leader_user_id ?? null);
      const nextDesc =
        payload.description !== undefined
          ? String(payload.description).trim() || null
          : (current.description ?? null);

      await ctx.db.query(
        `UPDATE departments
         SET name = $1, parent_id = $2, leader_user_id = $3, description = $4
         WHERE id = $5 AND workspace_id = $6`,
        [nextName, nextParentId, nextLeader, nextDesc, departmentId, principal.workspaceId]
      );
      await ctx.security.audit({
        principal,
        action: 'org.department.update',
        resource: departmentId,
        decision: 'allow',
        metadata: { name: nextName, parentId: nextParentId, leaderUserId: nextLeader },
      });
      ctx.events.publish('org.updated', { entity: 'department', action: 'update', id: departmentId });
      return { departments: await directoryProvider.listDepartments(principal.workspaceId) };
    });

    /** Delete a department and safely re-parent its members and sub-departments */
    ctx.actions.register('delete_department', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'org.departments.manage');
      const departmentId = String(payload.departmentId ?? '').trim();
      if (!departmentId) throw new Error('缺少部门 departmentId');
      const rows = await ctx.db.query<DeptRow>(
        'SELECT * FROM departments WHERE id = $1 AND workspace_id = $2',
        [departmentId, principal.workspaceId]
      );
      const target = rows[0];
      if (!target) throw new Error('目标部门不存在');
      if (target.id === rootDeptIdFor(principal.workspaceId)) {
        throw new Error('团队根部门不可删除，可修改名称或负责人');
      }

      const fallbackParent = target.parent_id ?? rootDeptIdFor(principal.workspaceId);
      await ctx.db.query(
        'UPDATE departments SET parent_id = $1 WHERE parent_id = $2 AND workspace_id = $3',
        [target.parent_id, departmentId, principal.workspaceId]
      );
      await ctx.db.query(
        'UPDATE workspace_memberships SET department_id = $1 WHERE department_id = $2 AND workspace_id = $3',
        [fallbackParent === departmentId ? null : fallbackParent, departmentId, principal.workspaceId]
      );
      await ctx.db.query('DELETE FROM departments WHERE id = $1 AND workspace_id = $2', [
        departmentId,
        principal.workspaceId,
      ]);

      await ctx.security.audit({
        principal,
        action: 'org.department.delete',
        resource: departmentId,
        decision: 'allow',
        metadata: { name: target.name, fallbackParent },
      });
      ctx.events.publish('org.updated', { entity: 'department', action: 'delete', id: departmentId });
      return { departments: await directoryProvider.listDepartments(principal.workspaceId) };
    });

    ctx.actions.register('list_users', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'org.directory.read');
      const canManageUsers = ctx.security.checkPermission(principal, 'org.users.manage').allowed;
      const includeDisabled = canManageUsers && payload?.includeDisabled === true;
      const allUsers = await directoryProvider.listUsers(principal.workspaceId);
      const users = (includeDisabled ? allUsers : allUsers.filter((u) => u.status === 'active')).map((u) =>
        canManageUsers
          ? {
              id: u.id,
              username: u.username,
              displayName: u.displayName,
              email: u.email,
              jobTitle: u.jobTitle,
              departmentId: u.departmentId,
              roles: u.roles,
              status: u.status,
            }
          : {
              id: u.id,
              username: u.username,
              displayName: u.displayName,
              jobTitle: u.jobTitle,
              departmentId: u.departmentId,
            }
      );
      return { users };
    });

    ctx.actions.register('list_org_state', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'org.directory.read');
      const [users, departments, roles] = await Promise.all([
        directoryProvider.listUsers(principal.workspaceId),
        directoryProvider.listDepartments(principal.workspaceId),
        directoryProvider.listRoles(principal.workspaceId),
      ]);
      const rolePermMap = new Map(roles.map((r) => [r.key, r.permissions]));
      const enrichedUsers = users.map((u) => {
        const roleUnion = new Set<string>();
        for (const rk of u.roles) {
          for (const p of rolePermMap.get(rk) ?? []) roleUnion.add(p);
        }
        let effectivePermissions: string[];
        if (roleUnion.has('*')) {
          effectivePermissions = ['*'];
        } else {
          const denySet = new Set(u.directDenies ?? []);
          const eff = new Set<string>();
          for (const p of roleUnion) if (!denySet.has(p)) eff.add(p);
          for (const p of u.directGrants ?? []) if (p !== '*' && !denySet.has(p)) eff.add(p);
          effectivePermissions = [...eff];
        }
        return {
          ...u,
          effectivePermissions,
        };
      });

      const canManageUsers = ctx.security.checkPermission(principal, 'org.users.manage').allowed;
      const canManageRoles = ctx.security.checkPermission(principal, 'org.roles.manage').allowed;
      const canManageDepartments = ctx.security.checkPermission(
        principal,
        'org.departments.manage'
      ).allowed;

      return {
        users: enrichedUsers,
        departments,
        roles,
        capabilities: {
          canManageUsers,
          canManageRoles,
          canManageDepartments,
        },
      };
    });

    /** Self-service profile update for the signed-in user */
    ctx.actions.register('update_profile', async (payload, { principal }) => {
      const displayName = String(payload.displayName ?? '').trim();
      const email = payload.email !== undefined ? String(payload.email).trim() : undefined;
      if (!displayName || displayName.length > 60) {
        throw new Error('显示名称不能为空且不超过 60 字');
      }
      if (email !== undefined && email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new Error('邮箱格式不正确');
      }
      await ctx.db.query(
        'UPDATE users SET display_name = $1, email = COALESCE($2, email) WHERE id = $3',
        [displayName, email ?? null, principal.id]
      );
      await ctx.db.query(
        'UPDATE workspace_memberships SET org_display_name = $1 WHERE workspace_id = $2 AND user_id = $3',
        [displayName, principal.workspaceId, principal.id]
      );
      await ctx.security.audit({
        principal,
        action: 'auth.profile.update',
        resource: principal.id,
        decision: 'allow',
        metadata: { displayName, email },
      });
      const updated = await loadMemberRow(principal.workspaceId, principal.id);
      return { user: updated ? serializeDirectoryUser(updated) : await directoryProvider.getUserById(principal.id) };
    });

    /** Self-service password change with current-password scrypt verification */
    ctx.actions.register('change_password', async (payload, { principal }) => {
      const currentPassword = String(payload.currentPassword ?? '');
      const newPassword = String(payload.newPassword ?? '');
      if (newPassword.length < 6) {
        throw new Error('新密码长度至少为 6 位');
      }
      const rows = await ctx.db.query<UserRow>('SELECT * FROM users WHERE id = $1', [principal.id]);
      const user = rows[0];
      if (!user) throw new Error('账号不存在');
      if (!verifyPassword(currentPassword, user.password_hash)) {
        await ctx.security.audit({
          principal,
          action: 'auth.password.change',
          resource: principal.id,
          decision: 'deny',
          reason: 'Current password mismatch',
        });
        throw new Error('当前密码不正确');
      }
      if (user.must_change_password && newPassword === currentPassword) {
        throw new Error('新密码不能与临时重置密码相同，请设置一个全新的强密码');
      }
      const nextHash = hashPassword(newPassword);
      await ctx.db.query(
        'UPDATE users SET password_hash = $1, must_change_password = FALSE WHERE id = $2',
        [nextHash, user.id]
      );
      await ctx.security.audit({
        principal,
        action: 'auth.password.change',
        resource: principal.id,
        decision: 'allow',
        metadata: { clearedMustChangePassword: Boolean(user.must_change_password) },
      });
      return { ok: true, mustChangePassword: false };
    });

    /** Workspace profile rename / description update (workspace admin only) */
    ctx.actions.register('update_workspace', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'org.users.manage');
      const name = String(payload.name ?? '').trim();
      const description =
        payload.description !== undefined ? String(payload.description).trim() : undefined;
      if (!name || name.length > 60) {
        throw new Error('团队名称不能为空且不超过 60 字');
      }
      await ctx.db.query(
        'UPDATE workspaces SET name = $1, description = COALESCE($2, description) WHERE id = $3',
        [name, description ?? null, principal.workspaceId]
      );
      await ctx.security.audit({
        principal,
        action: 'workspace.update',
        resource: principal.workspaceId,
        decision: 'allow',
        metadata: { name, description },
      });
      const list = await listUserWorkspaces(principal.id);
      return { workspace: list.find((w) => w.id === principal.workspaceId) ?? null };
    });

    // ==================== Global Cross-Org & Federated Contacts (cap:contacts/v1) ====================

    interface ContactRow extends Record<string, unknown> {
      id: string;
      owner_user_id: string;
      peer_user_id: string | null;
      peer_handle: string;
      peer_username: string;
      peer_domain: string;
      peer_display_name: string;
      status: ContactRecord['status'];
      note: string;
      remark: string;
      remote_request_id: string | null;
      is_remote: boolean;
      created_at: Date | string;
      updated_at: Date | string;
    }

    const getLocalDomain = (): string => {
      const fedCap = ctx.capabilities.get<FederationCapabilityV1>('cap:federation/v1');
      const fromFed = fedCap?.getLocalDomain?.();
      if (fromFed) return fromFed.trim().toLowerCase();
      return (process.env.NEBULALOOM_PUBLIC_DOMAIN ?? '').trim().toLowerCase() || 'local';
    };

    const serializeContact = (r: ContactRow): ContactRecord => ({
      id: r.id,
      ownerUserId: r.owner_user_id,
      peerUserId: r.peer_user_id ?? null,
      peerHandle: r.peer_handle,
      peerUsername: r.peer_username,
      peerDomain: r.peer_domain || 'local',
      peerDisplayName: r.peer_display_name,
      status: r.status,
      note: r.note || '',
      remark: r.remark || '',
      isRemote: Boolean(r.is_remote),
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
    });

    const resolveLocalUserByUsername = async (username: string) => {
      const clean = username.trim().toLowerCase();
      if (!clean) return null;
      const rows = await ctx.db.query<Pick<UserRow, 'id' | 'username' | 'display_name' | 'status'>>(
        `SELECT id, username, display_name, status FROM users WHERE LOWER(username) = $1 LIMIT 1`,
        [clean]
      );
      const u = rows[0];
      if (!u || u.status !== 'active') return null;
      const domain = getLocalDomain();
      return {
        id: u.id,
        username: u.username,
        displayName: u.display_name,
        domain,
        handle: formatUserHandle(u.username, domain),
      };
    };

    const resolveLocalUserById = async (userId: string) => {
      const clean = userId.trim();
      if (!clean) return null;
      const rows = await ctx.db.query<Pick<UserRow, 'id' | 'username' | 'display_name' | 'status'>>(
        `SELECT id, username, display_name, status FROM users WHERE id = $1 LIMIT 1`,
        [clean]
      );
      const u = rows[0];
      if (!u || u.status !== 'active') return null;
      const domain = getLocalDomain();
      return {
        id: u.id,
        username: u.username,
        displayName: u.display_name,
        domain,
        handle: formatUserHandle(u.username, domain),
      };
    };

    const contactDenied = () => Object.assign(new Error('当前无法进行此联系人操作'), {
      name: 'PermissionDeniedError',
    });

    const upsertContactRow = async (input: {
      requestId?: string;
      ownerUserId: string;
      peerUserId?: string | null;
      peerHandle: string;
      peerUsername: string;
      peerDomain: string;
      peerDisplayName: string;
      status: ContactRecord['status'];
      note?: string;
      isRemote: boolean;
    }): Promise<ContactRecord> => {
      const id = `cnt_${randomUUID().slice(0, 12)}`;
      const rows = await ctx.db.query<ContactRow>(
        `INSERT INTO user_contacts
         (id, owner_user_id, peer_user_id, peer_handle, peer_username, peer_domain, peer_display_name, status, note, is_remote, remote_request_id, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW(), NOW())
         ON CONFLICT (owner_user_id, peer_handle) DO UPDATE SET
           peer_user_id = COALESCE(EXCLUDED.peer_user_id, user_contacts.peer_user_id),
           peer_display_name = EXCLUDED.peer_display_name,
           status = EXCLUDED.status,
           note = CASE WHEN EXCLUDED.note <> '' THEN EXCLUDED.note ELSE user_contacts.note END,
           is_remote = EXCLUDED.is_remote,
           remote_request_id = EXCLUDED.remote_request_id,
           updated_at = NOW()
         WHERE user_contacts.status <> 'blocked'
           AND (user_contacts.status <> 'accepted' OR EXCLUDED.status = 'accepted')
         RETURNING *`,
        [
          id,
          input.ownerUserId,
          input.peerUserId ?? null,
          input.peerHandle.toLowerCase(),
          input.peerUsername.toLowerCase(),
          input.peerDomain.toLowerCase(),
          input.peerDisplayName,
          input.status,
          (input.note ?? '').slice(0, 200),
          input.isRemote,
          input.requestId ?? null,
        ]
      );
      if (!rows[0]) throw contactDenied();
      return serializeContact(rows[0]);
    };

    const contactsCapability: ContactsCapabilityV1 = {
      getLocalDomain,
      resolveLocalUserByUsername,
      resolveLocalUserById,
      async isAcceptedContact(ownerUserId: string, peerIdOrHandle: string): Promise<boolean> {
        const clean = peerIdOrHandle.trim();
        if (!clean) return false;
        const rows = await ctx.db.query<{ id: string }>(
          `SELECT id FROM user_contacts
           WHERE owner_user_id = $1 AND status = 'accepted'
             AND (peer_user_id = $2 OR LOWER(peer_handle) = LOWER($2))
           LIMIT 1`,
          [ownerUserId, clean]
        );
        return rows.length > 0;
      },
      async getContactByPeer(ownerUserId: string, peerIdOrHandle: string): Promise<ContactRecord | null> {
        const clean = peerIdOrHandle.trim();
        if (!clean) return null;
        const rows = await ctx.db.query<ContactRow>(
          `SELECT * FROM user_contacts
           WHERE owner_user_id = $1
             AND (peer_user_id = $2 OR LOWER(peer_handle) = LOWER($2))
           LIMIT 1`,
          [ownerUserId, clean]
        );
        return rows[0] ? serializeContact(rows[0]) : null;
      },
      async listAcceptedContacts(ownerUserId: string): Promise<ContactRecord[]> {
        const rows = await ctx.db.query<ContactRow>(
          `SELECT * FROM user_contacts
           WHERE owner_user_id = $1 AND status = 'accepted'
           ORDER BY updated_at DESC`,
          [ownerUserId]
        );
        return rows.map(serializeContact);
      },
      async ingestRemoteContactRequest(input) {
        const target = await resolveLocalUserByUsername(input.targetUsername);
        if (!target) return null;
        const handle = formatUserHandle(input.fromUsername, input.fromDomain);
        const existing = await contactsCapability.getContactByPeer(target.id, handle);
        if (existing?.status === 'blocked') return null;
        if (existing?.status === 'accepted') return existing;
        const rec = await upsertContactRow({
          ownerUserId: target.id,
          requestId: input.requestId,
          peerUserId: null,
          peerHandle: handle,
          peerUsername: input.fromUsername,
          peerDomain: input.fromDomain,
          peerDisplayName: input.fromDisplayName || input.fromUsername,
          status: 'pending_incoming',
          note: input.note,
          isRemote: true,
        });
        ctx.events.publish('contacts.request.received', rec, [target.id], GLOBAL_WORKSPACE_ID);
        return rec;
      },
      async ingestRemoteContactAccept(input) {
        const target = await resolveLocalUserByUsername(input.targetUsername);
        if (!target) return null;
        const handle = formatUserHandle(input.fromUsername, input.fromDomain);
        // A delayed acceptance must never recreate a removed contact or clear a block.
        const rows = await ctx.db.query<ContactRow>(
          `UPDATE user_contacts SET status = 'accepted', peer_display_name = $3, updated_at = NOW()
           WHERE owner_user_id = $1 AND peer_handle = $2 AND is_remote AND status = 'pending_outgoing'
             AND ($4::text IS NULL OR remote_request_id = $4)
           RETURNING *`,
          [target.id, handle, input.fromDisplayName || input.fromUsername, input.requestId ?? null]
        );
        if (!rows[0]) return null;
        const rec = serializeContact(rows[0]);
        ctx.events.publish('contacts.updated', rec, [target.id], GLOBAL_WORKSPACE_ID);
        return rec;
      },
    };
    ctx.capabilities.register('cap:contacts/v1', contactsCapability);

    ctx.actions.register('my_contact_card', async (_payload, { principal }) => {
      const domain = getLocalDomain();
      const handle = formatUserHandle(principal.username, domain);
      return {
        userId: principal.id,
        username: principal.username,
        displayName: principal.displayName,
        domain,
        handle,
        cardCode: `nlc:${handle}`,
      };
    });

    ctx.actions.register('lookup_handle', async (payload, { principal }) => {
      const raw = String(payload.handle ?? payload.query ?? '').trim();
      const domain = getLocalDomain();
      const parsed = parseUserHandle(raw, domain);
      if (!parsed) {
        throw new Error('请输入有效账号名片（如 @alice 或 @alice@example.com）');
      }
      if (!parsed.isRemote) {
        const localUser = await resolveLocalUserByUsername(parsed.username);
        if (!localUser) return { found: false, handle: parsed.handle, isRemote: false };
        const existing = await contactsCapability.getContactByPeer(principal.id, localUser.handle);
        return {
          found: true,
          isRemote: false,
          user: {
            userId: localUser.id,
            username: localUser.username,
            displayName: localUser.displayName,
            domain: localUser.domain,
            handle: localUser.handle,
          },
          contactStatus: existing?.status ?? null,
        };
      }
      const fedCap = ctx.capabilities.get<FederationCapabilityV1>('cap:federation/v1');
      if (!fedCap || !fedCap.isEnabled()) {
        throw new Error('当前节点未开启跨站点联邦，无法查找外部站点用户（可在安全与插件中心开启）');
      }
      const remote = await fedCap.resolveRemoteUser(parsed.handle);
      if (!remote) return { found: false, handle: parsed.handle, isRemote: true };
      const existing = await contactsCapability.getContactByPeer(principal.id, remote.handle);
      return {
        found: true,
        isRemote: true,
        user: {
          userId: null,
          username: remote.username,
          displayName: remote.displayName,
          domain: remote.domain,
          handle: remote.handle,
        },
        contactStatus: existing?.status ?? null,
      };
    });

    ctx.actions.register('request_contact', async (payload, { principal }) => {
      const raw = String(payload.handle ?? payload.cardCode ?? '').trim();
      const note = String(payload.note ?? '').trim().slice(0, 200);
      const localDomain = getLocalDomain();
      const parsed = parseUserHandle(raw, localDomain);
      if (!parsed) {
        throw new Error('请输入有效的好友账号（如 @bob 或 @bob@partner.com）');
      }
      const myHandle = formatUserHandle(principal.username, localDomain);
      if (parsed.handle.toLowerCase() === myHandle.toLowerCase()) {
        throw new Error('不能添加自己为外部好友');
      }

      if (!parsed.isRemote) {
        const peer = await resolveLocalUserByUsername(parsed.username);
        if (!peer) throw new Error(`未找到用户 ${parsed.handle}`);
        const [existing, reverse] = await Promise.all([
          contactsCapability.getContactByPeer(principal.id, peer.id),
          contactsCapability.getContactByPeer(peer.id, principal.id),
        ]);
        if (existing?.status === 'blocked' || reverse?.status === 'blocked') throw contactDenied();
        if (existing?.status === 'accepted' && reverse?.status === 'accepted') {
          return { contact: existing, alreadyConnected: true };
        }
        // A one-sided removal leaves the other person's acceptance intact.
        if (reverse?.status === 'accepted' ||
            (existing?.status === 'pending_incoming' && reverse?.status === 'pending_outgoing')) {
          const acceptedMine = await upsertContactRow({
            ownerUserId: principal.id,
            peerUserId: peer.id,
            peerHandle: peer.handle,
            peerUsername: peer.username,
            peerDomain: peer.domain,
            peerDisplayName: peer.displayName,
            status: 'accepted',
            note,
            isRemote: false,
          });
          const acceptedPeer = await upsertContactRow({
            ownerUserId: peer.id,
            peerUserId: principal.id,
            peerHandle: myHandle,
            peerUsername: principal.username,
            peerDomain: localDomain,
            peerDisplayName: principal.displayName,
            status: 'accepted',
            isRemote: false,
          });
          ctx.events.publish('contacts.updated', acceptedMine, [principal.id], GLOBAL_WORKSPACE_ID);
          ctx.events.publish('contacts.updated', acceptedPeer, [peer.id], GLOBAL_WORKSPACE_ID);
          return { contact: acceptedMine, autoAccepted: true };
        }

        const outgoing = existing?.status === 'accepted' ? existing : await upsertContactRow({
          ownerUserId: principal.id,
          peerUserId: peer.id,
          peerHandle: peer.handle,
          peerUsername: peer.username,
          peerDomain: peer.domain,
          peerDisplayName: peer.displayName,
          status: 'pending_outgoing',
          note,
          isRemote: false,
        });
        const incoming = await upsertContactRow({
          ownerUserId: peer.id,
          peerUserId: principal.id,
          peerHandle: myHandle,
          peerUsername: principal.username,
          peerDomain: localDomain,
          peerDisplayName: principal.displayName,
          status: 'pending_incoming',
          note,
          isRemote: false,
        });
        await ctx.security.audit({
          principal,
          action: 'contacts.request',
          resource: peer.handle,
          decision: 'allow',
          metadata: { isRemote: false },
        });
        ctx.events.publish('contacts.request.received', incoming, [peer.id], GLOBAL_WORKSPACE_ID);
        ctx.events.publish('contacts.updated', outgoing, [principal.id], GLOBAL_WORKSPACE_ID);
        return { contact: outgoing };
      }

      const existing = await contactsCapability.getContactByPeer(principal.id, parsed.handle);
      if (existing?.status === 'blocked') throw contactDenied();
      // Cross-site federated friend request via cap:federation/v1
      const fedCap = ctx.capabilities.get<FederationCapabilityV1>('cap:federation/v1');
      if (!fedCap || !fedCap.isEnabled()) {
        throw new Error('跨站点联邦未开启，无法向外部服务器发送好友申请');
      }
      const remote = await fedCap.resolveRemoteUser(parsed.handle).catch(() => null);
      const displayName = remote?.displayName || parsed.username;
      const requestId = randomUUID();
      const delivery = await fedCap.deliverSignedEvent(parsed.domain, 'friend.request', {
        requestId,
        targetUsername: parsed.username,
        fromHandle: myHandle,
        fromUsername: principal.username,
        fromDomain: localDomain,
        fromDisplayName: principal.displayName,
        note,
      });
      if (delivery.rejected) throw contactDenied();
      const outgoing = existing?.status === 'accepted' ? existing : await upsertContactRow({
        ownerUserId: principal.id,
        peerUserId: null,
        requestId,
        peerHandle: parsed.handle,
        peerUsername: parsed.username,
        peerDomain: parsed.domain,
        peerDisplayName: displayName,
        status: delivery.alreadyAccepted ? 'accepted' : 'pending_outgoing',
        note,
        isRemote: true,
      });
      await ctx.security.audit({
        principal,
        action: 'contacts.request.federated',
        resource: parsed.handle,
        decision: 'allow',
        metadata: { targetDomain: parsed.domain, queued: !delivery.ok },
      });
      ctx.events.publish('contacts.updated', outgoing, [principal.id], GLOBAL_WORKSPACE_ID);
      return { contact: outgoing, federated: true, delivered: delivery.ok };
    });

    ctx.actions.register('respond_contact', async (payload, { principal }) => {
      const contactId = String(payload.contactId ?? '').trim();
      const decision = String(payload.decision ?? 'accept').trim().toLowerCase();
      if (!contactId) throw new Error('缺少 contactId');
      const rows = await ctx.db.query<ContactRow>(
        'SELECT * FROM user_contacts WHERE id = $1 AND owner_user_id = $2 LIMIT 1',
        [contactId, principal.id]
      );
      const row = rows[0];
      if (!row || row.status !== 'pending_incoming') throw contactDenied();
      if (!['accept', 'decline', 'reject'].includes(decision)) throw new Error('无效的申请操作');
      if (!row.is_remote && row.peer_user_id) {
        const reverse = await contactsCapability.getContactByPeer(row.peer_user_id, principal.id);
        if (!reverse || !['pending_outgoing', 'accepted'].includes(reverse.status)) throw contactDenied();
      }
      const localDomain = getLocalDomain();
      const myHandle = formatUserHandle(principal.username, localDomain);

      if (decision === 'decline' || decision === 'reject') {
        await ctx.db.query(`DELETE FROM user_contacts WHERE id = $1 AND status = 'pending_incoming'`, [row.id]);
        if (!row.is_remote && row.peer_user_id) {
          await ctx.db.query(
            `DELETE FROM user_contacts WHERE owner_user_id = $1 AND LOWER(peer_handle) = LOWER($2) AND status = 'pending_outgoing'`,
            [row.peer_user_id, myHandle]
          );
        }
        ctx.events.publish('contacts.updated', { id: row.id, status: 'declined' }, [principal.id], GLOBAL_WORKSPACE_ID);
        return { ok: true, decision: 'declined' };
      }

      const updatedRows = await ctx.db.query<ContactRow>(
        `UPDATE user_contacts SET status = 'accepted', updated_at = NOW() WHERE id = $1 AND status = 'pending_incoming' RETURNING *`,
        [row.id]
      );
      if (!updatedRows[0]) throw contactDenied();
      const acceptedMine = serializeContact(updatedRows[0]);

      if (!row.is_remote && row.peer_user_id) {
        const acceptedPeer = await upsertContactRow({
          ownerUserId: row.peer_user_id,
          peerUserId: principal.id,
          peerHandle: myHandle,
          peerUsername: principal.username,
          peerDomain: localDomain,
          peerDisplayName: principal.displayName,
          status: 'accepted',
          isRemote: false,
        });
        ctx.events.publish('contacts.updated', acceptedPeer, [row.peer_user_id], GLOBAL_WORKSPACE_ID);
      } else if (row.is_remote) {
        const fedCap = ctx.capabilities.get<FederationCapabilityV1>('cap:federation/v1');
        if (fedCap && fedCap.isEnabled()) {
          await fedCap
            .deliverSignedEvent(row.peer_domain, 'friend.accept', {
              requestId: row.remote_request_id ?? undefined,
              targetUsername: row.peer_username,
              fromHandle: myHandle,
              fromUsername: principal.username,
              fromDomain: localDomain,
              fromDisplayName: principal.displayName,
            })
            .catch(() => {});
        }
      }
      ctx.events.publish('contacts.updated', acceptedMine, [principal.id], GLOBAL_WORKSPACE_ID);
      return { ok: true, decision: 'accepted', contact: acceptedMine };
    });

    for (const action of ['set_contact_remark', 'block_contact', 'unblock_contact', 'remove_contact']) {
      ctx.actions.register(action, async (payload, { principal }) => {
        const contactId = String(payload.contactId ?? '').trim();
        if (!contactId) throw new Error('缺少 contactId');
        const params = [contactId, principal.id];
        let sql: string;
        if (action === 'set_contact_remark') {
          if (typeof payload.remark !== 'string' || payload.remark.trim().length > 200) {
            throw new Error('好友备注必须为不超过 200 个字符的文本');
          }
          params.push(payload.remark.trim());
          sql = `UPDATE user_contacts SET remark = $3, updated_at = NOW()
                 WHERE id = $1 AND owner_user_id = $2 RETURNING *`;
        } else if (action === 'block_contact') {
          sql = `UPDATE user_contacts SET status = 'blocked', updated_at = NOW()
                 WHERE id = $1 AND owner_user_id = $2 RETURNING *`;
        } else {
          // Unblocking permits new requests, but does not grant friendship.
          sql = `DELETE FROM user_contacts WHERE id = $1 AND owner_user_id = $2
                 AND status ${action === 'unblock_contact' ? '=' : '<>'} 'blocked' RETURNING *`;
        }
        const [row] = await ctx.db.query<ContactRow>(sql, params);
        if (!row) throw contactDenied();
        const removed = action === 'remove_contact' || action === 'unblock_contact';
        const contact = serializeContact(row);
        ctx.events.publish('contacts.updated', removed ? { id: contactId, removed } : contact,
          [principal.id], GLOBAL_WORKSPACE_ID);
        return removed ? { ok: true } : { ok: true, contact };
      });
    }

    ctx.actions.register('list_contacts', async (_payload, { principal }) => {
      const rows = await ctx.db.query<ContactRow>(
        'SELECT * FROM user_contacts WHERE owner_user_id = $1 ORDER BY updated_at DESC',
        [principal.id]
      );
      const all = rows.map(serializeContact);
      const domain = getLocalDomain();
      const handle = formatUserHandle(principal.username, domain);
      return {
        myCard: {
          userId: principal.id,
          username: principal.username,
          displayName: principal.displayName,
          domain,
          handle,
          cardCode: `nlc:${handle}`,
        },
        accepted: all.filter((c) => c.status === 'accepted'),
        pendingIncoming: all.filter((c) => c.status === 'pending_incoming'),
        pendingOutgoing: all.filter((c) => c.status === 'pending_outgoing'),
        outgoing: all.filter((c) => c.status === 'pending_outgoing'),
        blocked: all.filter((c) => c.status === 'blocked'),
      };
    });

    // Run startup & periodic stale guest cleanup when guest quick-try is active
    void pruneStaleGuests(0).catch((err) => {
      ctx.logger.warn('Initial guest sandbox prune failed', { error: String(err) });
    });
    const cleanupTimer = setInterval(() => {
      void pruneStaleGuests(0).catch((err) => {
        ctx.logger.warn('Periodic guest sandbox prune failed', { error: String(err) });
      });
    }, 30 * 60_000);
    cleanupTimer.unref?.();
    guestCleanupTimers.set(ctx, cleanupTimer);
  },

  async teardown(ctx) {
    const timer = guestCleanupTimers.get(ctx);
    if (timer) {
      clearInterval(timer);
      guestCleanupTimers.delete(ctx);
    }
  },

  async exportData(ctx) {
    const [workspaces, workspaceMemberships, departments, roles, users] = await Promise.all([
      ctx.db.query('SELECT * FROM workspaces'),
      ctx.db.query('SELECT * FROM workspace_memberships'),
      ctx.db.query('SELECT * FROM departments'),
      ctx.db.query('SELECT * FROM roles'),
      ctx.db.query(
        'SELECT id, workspace_id, username, display_name, email, phone, job_title, employee_no, department_id, roles_json, direct_grants_json, direct_denies_json, status, last_login_at, created_at FROM users'
      ),
    ]);
    return { workspaces, workspaceMemberships, departments, roles, users };
  },
});
