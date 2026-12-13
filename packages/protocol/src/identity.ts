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
  status?: 'active' | 'suspended' | 'archived';
  createdAt: string;
}

/** Zero-content tenant metadata record for Platform Ops Console (NEVER contains messages/docs/files). */
export interface OpsWorkspaceRecord {
  id: string;
  slug: string;
  name: string;
  description?: string;
  ownerUserId: string;
  ownerUsername?: string | null;
  ownerDisplayName?: string | null;
  ownerIsGuest?: boolean;
  status: 'active' | 'suspended' | 'archived';
  suspendedReason?: string | null;
  suspendedAt?: string | null;
  memberCount: number;
  maxMembersOverride: number | null;
  effectiveMaxMembers: number;
  isDefaultWorkspace: boolean;
  isPublicLobby: boolean;
  createdAt: string;
}

/** Zero-content account metadata record for Platform Ops Console (NEVER contains password hashes or DMs). */
export interface OpsUserRecord {
  id: string;
  username: string;
  displayName: string;
  email?: string | null;
  status: 'active' | 'disabled';
  isServerAdmin: boolean;
  isGuest: boolean;
  mustChangePassword: boolean;
  workspaceCount: number;
  activeSessionCount: number;
  lastLoginAt?: string | null;
  createdAt: string;
}

/** Aggregate platform identity KPIs & 7-day growth series for Ops Overview. */
export interface OpsIdentityStats {
  workspaces: {
    total: number;
    active: number;
    suspended: number;
    archived: number;
    new24h: number;
    new7d: number;
  };
  users: {
    total: number;
    active: number;
    disabled: number;
    guests: number;
    serverAdmins: number;
    new24h: number;
    new7d: number;
    active24h: number;
    active7d: number;
    active30d: number;
    activeSessions: number;
  };
  dailyTrends: Array<{
    date: string;
    newUsers: number;
    newWorkspaces: number;
  }>;
  defaults: {
    deploymentMode: DeploymentMode;
    maxWorkspaceMembers: number;
    maxUserWorkspaces: number;
    guestTtlHours: number;
  };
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
  /** Optional handle/username; when omitted on email signup, auto-derived cleanly from email */
  username?: string;
  password: string;
  displayName?: string;
  email?: string;
  /** Independent organization name (decoupled from personal username) when creating an org */
  orgName?: string;
  /** Default true to preserve frictionless personal org; set false or supply inviteCode to skip creating a new org */
  createOrg?: boolean;
  /** Optional invite code (NL-XXXX-XXXX) to directly join an existing organization during signup */
  inviteCode?: string;
  /** When true, account starts unverified until email activation code/link is completed */
  requireEmailVerification?: boolean;
}

export interface EmailVerificationPayload {
  email: string;
  code: string;
  token: string;
  expiresAt: string;
}

export interface PublicSignupSessionResult {
  session: AuthSession | null;
  workspace: WorkspaceSummary | null;
  requiresEmailVerification?: boolean;
  verification?: EmailVerificationPayload;
  credentials?: { username: string; password: string };
}

export interface EmailVerificationResult {
  verified: boolean;
  session: AuthSession;
  workspace: WorkspaceSummary | null;
  email: string;
}

export interface OAuthProfileInput {
  provider: 'google' | 'github';
  providerUserId: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  avatarUrl?: string;
  preferredUsername?: string;
  inviteCode?: string;
  createOrg?: boolean;
  orgName?: string;
}

export interface WorkspaceFederationPolicy {
  workspaceId: string;
  allowExternalJoin: boolean;
  mode: 'open' | 'allowlist' | 'closed';
  allowlistDomains: string[];
  denylistDomains: string[];
  defaultExternalRole: string;
  updatedAt: string;
}

export interface FederatedOrgJoinInput {
  inviteCode: string;
  originDomain: string;
  remoteUsername: string;
  remoteDisplayName: string;
  remoteEmail?: string;
  /** Host site's canonical public domain (e.g. app.nebulaloom.com) for minting global hostOrgUri */
  hostDomain?: string;
}

export interface FederatedOrgJoinResult {
  workspace: {
    id: string;
    slug: string;
    name: string;
    hostDomain: string;
    hostOrgUri: string;
  };
  membership: {
    userId: string;
    orgUsername: string;
    federatedHandle: string;
    role: string;
    homeServer: string;
  };
  alreadyMember: boolean;
}

export interface FederatedJoinedOrgRecord {
  id: string;
  userId: string;
  remoteDomain: string;
  remoteWorkspaceId: string;
  remoteWorkspaceSlug: string;
  remoteWorkspaceName: string;
  hostOrgUri: string;
  role: string;
  status: 'active' | 'revoked';
  joinedAt: string;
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
  /** Org-scoped autonomous short username (unique only inside this workspace) */
  orgUsername?: string;
  /** Org-scoped display name */
  orgDisplayName?: string;
  /** Login identifier for org-managed accounts (e.g. "daxing@acme") */
  loginHandle?: string;
  membershipType?: 'local' | 'managed' | 'federated_external';
  homeServer?: string | null;
  federatedHandle?: string | null;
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
  /** Read-only join preflight; do not create membership or change sessions. */
  previewWorkspaceInvite?(actor: Principal, inviteCode: string): Promise<{ name: string }>;
  previewFederatedOrgInvite?(
    input: Pick<FederatedOrgJoinInput, 'inviteCode' | 'originDomain'>
  ): Promise<{ name: string }>;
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
  // ---- Public Multi-Tenant Demo / Self-Signup, Email Verification & OAuth capabilities ----
  getPublicDemoConfig?(): Promise<PublicDemoConfig>;
  registerPublicUser?(input: PublicRegisterInput): Promise<PublicSignupSessionResult>;
  verifyEmailActivation?(input: {
    token?: string;
    email?: string;
    code?: string;
  }): Promise<EmailVerificationResult>;
  resendEmailVerification?(email: string): Promise<EmailVerificationPayload>;
  authenticateOrRegisterOAuth?(input: OAuthProfileInput): Promise<{
    session: AuthSession;
    workspace: WorkspaceSummary | null;
    isNewUser: boolean;
  }>;
  createGuestDemoSession?(input?: { displayName?: string }): Promise<PublicSignupSessionResult>;
  joinPublicLobby?(
    actor: Principal,
    sessionToken?: string | null
  ): Promise<{ workspace: WorkspaceSummary; principal: Principal }>;
  // ---- Per-Workspace Open Federation Policy & Cross-Site Org Join ----
  getWorkspaceFederationPolicy?(workspaceId: string): Promise<WorkspaceFederationPolicy>;
  setWorkspaceFederationPolicy?(
    actor: Principal,
    workspaceId: string,
    patch: Partial<Omit<WorkspaceFederationPolicy, 'workspaceId' | 'updatedAt'>>
  ): Promise<WorkspaceFederationPolicy>;
  acceptFederatedOrgJoin?(input: FederatedOrgJoinInput): Promise<FederatedOrgJoinResult>;
  issueFederatedExternalSession?(input: {
    originDomain: string;
    remoteUsername: string;
    workspaceId: string;
  }): Promise<AuthSession>;
  /** v2.0.0: Provision/reuse an Ed25519-anchored external shadow collaborator strictly for a Cross-Site Project Space */
  provisionFederatedProjectMember?(input: {
    workspaceId: string;
    originDomain: string;
    remoteUsername: string;
    remoteDisplayName: string;
  }): Promise<{
    userId: string;
    orgUsername: string;
    displayName: string;
    federatedHandle: string;
    homeServer: string;
  }>;
  /** v2.0.0: Revoke an external shadow collaborator's workspace sessions & membership upon project exit/removal */
  revokeFederatedExternalMembership?(input: {
    workspaceId: string;
    userId: string;
  }): Promise<{ revokedSessions: number }>;
  recordFederatedJoinedOrg?(
    userId: string,
    input: {
      remoteDomain: string;
      remoteWorkspaceId: string;
      remoteWorkspaceSlug: string;
      remoteWorkspaceName: string;
      hostOrgUri: string;
      role: string;
    }
  ): Promise<FederatedJoinedOrgRecord>;
  listFederatedJoinedOrgs?(userId: string): Promise<FederatedJoinedOrgRecord[]>;
  removeFederatedJoinedOrg?(userId: string, id: string): Promise<void>;
  // ---- Server-local / Container-local Password Recovery (NEVER exposed via HTTP) ----
  resetPasswordLocal?(input: LocalPasswordResetInput): Promise<LocalPasswordResetResult>;
  // ---- Zero-Content Platform Ops Metadata & Lifecycle Controls (Server Super-Admin ONLY) ----
  getOpsIdentityStats?(): Promise<OpsIdentityStats>;
  listOpsWorkspaces?(input?: {
    q?: string;
    status?: 'all' | 'active' | 'suspended' | 'archived';
    limit?: number;
    offset?: number;
  }): Promise<{ items: OpsWorkspaceRecord[]; total: number }>;
  setOpsWorkspaceStatus?(
    actor: Principal,
    input: { workspaceId: string; status: 'active' | 'suspended' | 'archived'; reason?: string }
  ): Promise<OpsWorkspaceRecord>;
  setOpsWorkspaceMemberQuota?(
    actor: Principal,
    input: { workspaceId: string; maxMembersOverride: number | null }
  ): Promise<OpsWorkspaceRecord>;
  listOpsUsers?(input?: {
    q?: string;
    status?: 'all' | 'active' | 'disabled';
    type?: 'all' | 'regular' | 'guest' | 'admin';
    limit?: number;
    offset?: number;
  }): Promise<{ items: OpsUserRecord[]; total: number }>;
  setOpsUserStatus?(
    actor: Principal,
    input: { userId: string; status: 'active' | 'disabled'; reason?: string }
  ): Promise<{ user: OpsUserRecord; revokedSessionCount: number }>;
  revokeOpsUserSessions?(
    actor: Principal,
    input: { userId: string }
  ): Promise<{ userId: string; username: string; revokedSessionCount: number }>;
  pruneStaleGuestsOps?(actor: Principal): Promise<{ removedCount: number }>;
}

/** cap:directory/v1 — Implemented by built-in local mode or org directory plugins */
export interface DirectoryProviderContract {
  listUsers(workspaceId: string): Promise<DirectoryUser[]>;
  getUserById(userId: string): Promise<DirectoryUser | null>;
  listDepartments(workspaceId: string): Promise<Department[]>;
  listRoles(workspaceId: string): Promise<RoleDefinition[]>;
  resolvePermissionsForRoles(workspaceId: string, roleKeys: string[]): Promise<string[]>;
}
