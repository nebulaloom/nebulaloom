import { z } from 'zod';

export const ActorTypeSchema = z.enum(['user', 'bot', 'system', 'anonymous-owner']);
export type ActorType = z.infer<typeof ActorTypeSchema>;

export interface WorkspaceSummary {
  id: string;
  slug: string;
  name: string;
  description?: string;
  ownerUserId: string;
  roleKeys: string[];
  memberCount?: number;
  inviteCode?: string;
  status?: 'active' | 'archived';
  createdAt: string;
}

export interface WorkspaceCreationPolicy {
  allowMemberCreateWorkspace: boolean;
}

export interface CreateWorkspaceInput {
  name: string;
  slug?: string;
  description?: string;
}

export const SERVER_ADMIN_ONLY_PERMISSIONS = [
  'core.plugins.manage',
  'core.audit.read',
  'core.models.manage',
  'rtc.tytalk.configure',
  'rtc.p2p.configure',
] as const;

const SERVER_ADMIN_ONLY_SET = new Set<string>(SERVER_ADMIN_ONLY_PERMISSIONS);

export function isServerAdminOnlyPermission(permission: string): boolean {
  return SERVER_ADMIN_ONLY_SET.has(permission);
}

export type DeploymentMode = 'self-hosted' | 'sandbox' | 'cloud-multi-tenant';

export interface PublicDemoConfig {
  deploymentMode?: DeploymentMode;
  publicSignupEnabled: boolean;
  guestQuickTryEnabled: boolean;
  publicLobbyWorkspaceId?: string | null;
  publicLobbyWorkspaceName?: string | null;
  demoBanner?: string | null;
  maxWorkspaceMembers?: number;
  guestTtlHours?: number;
}

export interface PublicRegisterInput {
  username: string;
  password: string;
  displayName?: string;
  email?: string;
}

export interface PublicSignupSessionResult {
  session: AuthSession;
  workspace: WorkspaceSummary;
  credentials?: { username: string; password: string };
}

export interface Principal {
  id: string;
  workspaceId: string;
  type: ActorType;
  username: string;
  displayName: string;
  email?: string;
  departmentId?: string | null;
  roles: string[];
  /** Effective resolved permissions granted to this principal in the active workspace */
  permissions: string[];
  isLocalSingleUser?: boolean;
  /** True ONLY for instance-wide super admins allowed to manage global plugins, AI models, policies & audit logs */
  isServerAdmin?: boolean;
  /** True for ephemeral 1-click guest sandbox accounts */
  isGuest?: boolean;
  /** Optional canonical federated handle, e.g. "@alice@test.nebulaloom.com" */
  federatedHandle?: string;
  /** Home server domain (empty or local domain for local users, remote domain for external peers) */
  homeServer?: string;
  /** True for federated external collaborators (strictly barred from internal workspace data) */
  isExternal?: boolean;
  /** True after a server-local recovery password reset; user must set a new password on next login */
  mustChangePassword?: boolean;
}

export interface Department {
  id: string;
  workspaceId: string;
  name: string;
  parentId: string | null;
  leaderUserId?: string | null;
  description?: string;
  createdAt: string;
}

export interface RoleDefinition {
  id: string;
  workspaceId: string;
  key: string;
  name: string;
  description?: string;
  permissions: string[];
  isSystem?: boolean;
}

export interface DirectoryUser {
  id: string;
  workspaceId: string;
  username: string;
  displayName: string;
  email?: string;
  phone?: string;
  jobTitle?: string;
  employeeNo?: string;
  departmentId: string | null;
  roles: string[];
  directGrants?: string[];
  directDenies?: string[];
  status: 'active' | 'disabled';
  lastLoginAt?: string | null;
  activeSessionCount?: number;
  createdAt: string;
}

export interface AuthCredentials {
  username: string;
  password: string;
}

export interface AuthSession {
  token: string;
  principal: Principal;
  expiresAt: string;
}

export interface LocalPasswordResetInput {
  /** Target username (case-insensitive). If omitted and resolveDefaultAdmin is true, resolves admin / primary server admin. */
  username?: string;
  /** New plaintext password (minimum 6 chars). Hashed via scrypt; never persisted or logged in plaintext. */
  newPassword: string;
  /** Require user to set a new password on next login (default: true). */
  forceChangePassword?: boolean;
  /** Recovery trigger source for audit logging ('cli' | 'env'). */
  source: 'cli' | 'env';
  /** Optional one-shot idempotency fingerprint (e.g. sha256 of env var); once applied, subsequent runs are no-ops. */
  oneShotKey?: string;
  /** When username is omitted, automatically resolve 'admin' or first server admin account. */
  resolveDefaultAdmin?: boolean;
}

export interface LocalPasswordResetResult {
  applied: boolean;
  alreadyConsumed?: boolean;
  reason?: string;
  userId?: string;
  username?: string;
  workspaceId?: string;
  revokedSessionCount: number;
  mustChangePassword: boolean;
}

/** cap:identity/v1 — Implemented by built-in local mode or auth plugins */
export interface IdentityProviderContract {
  readonly mode: 'local-single-user' | 'multi-user';
  resolveSession(token?: string | null, preferredWorkspaceId?: string | null): Promise<Principal | null>;
  authenticate?(credentials: AuthCredentials): Promise<AuthSession>;
  revokeSession?(token: string): Promise<void>;
  hasUsers?(): Promise<boolean>;
  // ---- Multi-Workspace capabilities (Phase 1) ----
  listUserWorkspaces?(userId: string): Promise<WorkspaceSummary[]>;
  switchSessionWorkspace?(token: string, workspaceId: string): Promise<Principal>;
  createWorkspace?(
    actor: Principal,
    input: CreateWorkspaceInput,
    sessionToken?: string | null
  ): Promise<{ workspace: WorkspaceSummary; principal: Principal }>;
  joinWorkspaceByInviteCode?(
    actor: Principal,
    inviteCode: string,
    sessionToken?: string | null
  ): Promise<{ workspace: WorkspaceSummary; principal: Principal }>;
  getWorkspaceCreationPolicy?(): Promise<WorkspaceCreationPolicy>;
  setWorkspaceCreationPolicy?(
    actor: Principal,
    policy: WorkspaceCreationPolicy
  ): Promise<WorkspaceCreationPolicy>;
  regenerateWorkspaceInviteCode?(
    actor: Principal,
    workspaceId: string
  ): Promise<{ workspaceId: string; inviteCode: string }>;
  // ---- Public Multi-Tenant Demo / Self-Signup capabilities ----
  getPublicDemoConfig?(): Promise<PublicDemoConfig>;
  registerPublicUser?(input: PublicRegisterInput): Promise<PublicSignupSessionResult>;
  createGuestDemoSession?(input?: { displayName?: string }): Promise<PublicSignupSessionResult>;
  joinPublicLobby?(
    actor: Principal,
    sessionToken?: string | null
  ): Promise<{ workspace: WorkspaceSummary; principal: Principal }>;
  // ---- Server-local / Container-local Password Recovery (NEVER exposed via HTTP) ----
  resetPasswordLocal?(input: LocalPasswordResetInput): Promise<LocalPasswordResetResult>;
}

/** cap:directory/v1 — Implemented by built-in local mode or org directory plugins */
export interface DirectoryProviderContract {
  listUsers(workspaceId: string): Promise<DirectoryUser[]>;
  getUserById(userId: string): Promise<DirectoryUser | null>;
  listDepartments(workspaceId: string): Promise<Department[]>;
  listRoles(workspaceId: string): Promise<RoleDefinition[]>;
  resolvePermissionsForRoles(workspaceId: string, roleKeys: string[]): Promise<string[]>;
}
