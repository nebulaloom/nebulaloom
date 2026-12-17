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

export interface Principal {
  id: string;
  workspaceId: string;
  type: string;
  username: string;
  displayName: string;
  email?: string;
  departmentId?: string | null;
  roles: string[];
  permissions: string[];
  isLocalSingleUser?: boolean;
  isServerAdmin?: boolean;
  isGuest?: boolean;
  federatedHandle?: string;
  homeServer?: string;
  isExternal?: boolean;
  mustChangePassword?: boolean;
}

export interface NavItem {
  id: string;
  label: string;
  icon: string;
  route: string;
  order: number;
  pluginId: string;
}

export interface SlotContribution {
  targetSlot: string;
  id: string;
  label: string;
  icon?: string;
  action: string;
  description?: string;
  pluginId: string;
}

export interface PermissionDecl {
  pluginId: string;
  key: string;
  name: string;
  description?: string;
  defaultRoles: string[];
  riskLevel: 'read' | 'write' | 'critical';
}

export interface InstalledPlugin {
  manifest: {
    id: string;
    name: string;
    version: string;
    description: string;
    author: string;
    category: string;
    runtime: string;
    pricing: { model: string; licenseCheck: string; priceLabel?: string };
    provides: Array<{ capability: string; description?: string }>;
    consumes: Array<{ capability: string; required?: boolean }>;
    permissions: { declare: PermissionDecl[]; request: string[] };
    network: { allowedHosts: string[]; allowPrivateNetwork: boolean };
    ui: { navItems: NavItem[]; exposeSlots: string[]; injectSlots: SlotContribution[] };
    ai: { tools: Array<{ name: string; description: string; riskLevel: string }> };
    sidecar?: { name: string; image: string; protocol: string; ports: number[] };
  };
  status: 'installed' | 'enabled' | 'disabled' | 'quarantined' | 'error';
  grantedPermissions: string[];
  grantedHosts: string[];
  signedBy?: string;
  signatureValid: boolean;
  licenseStatus: 'not-required' | 'valid' | 'missing' | 'invalid' | 'expired';
  licenseDetails?: { orgId: string; plan: string; maxSeats: number; expiresAt: string };
  schemaName?: string;
  lastError?: string;
  origin: string;
  serverStatus?: 'installed' | 'enabled' | 'disabled' | 'quarantined' | 'error';
  workspaceEnabled?: boolean;
  workspaceConfig?: Record<string, unknown>;
  essential?: boolean;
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

export interface WorkspaceFederationPolicy {
  workspaceId: string;
  allowExternalJoin: boolean;
  mode: 'open' | 'allowlist' | 'closed';
  allowlistDomains: string[];
  denylistDomains: string[];
  defaultExternalRole: string;
  updatedAt: string;
}

export interface BootstrapData {
  coreVersion?: string;
  protocolVersion?: number;
  minClientVersion?: string;
  recommendedClientVersion?: string;
  clientUpdateBaseUrl?: string | null;
  clientUpdateCdnBaseUrl?: string | null;
  clientUpdateMirrorBaseUrl?: string | null;
  clientUpdateBaseUrls?: string[];
  turnstile?: {
    enabled: boolean;
    siteKey: string | null;
    loginMode: 'adaptive' | 'always';
  };
  oauthProviders?: {
    google: boolean;
    github: boolean;
    nativeHandoff?: boolean;
  };
  emailVerificationRequired?: boolean;
  federatedJoinedOrgs?: FederatedJoinedOrgRecord[];
  siteFederationEnabled?: boolean;
  localDomain?: string;
  authMode: 'local-single-user' | 'multi-user';
  safeMode: boolean;
  instanceFingerprint: string;
  principal: Principal | null;
  requiresSetupAdmin: boolean;
  workspaces: WorkspaceSummary[];
  activeWorkspace: WorkspaceSummary | null;
  canCreateWorkspace: boolean;
  allowMemberCreateWorkspace: boolean;
  publicSignupEnabled?: boolean;
  guestQuickTryEnabled?: boolean;
  deploymentMode?: 'self-hosted' | 'sandbox' | 'cloud-multi-tenant';
  opsConsoleUrl?: string | null;
  publicLobby?: { id: string; name: string; joined: boolean } | null;
  demoBanner?: string | null;
  navItems: NavItem[];
  slots: Record<string, SlotContribution[]>;
  intents?: Array<{
    id: string;
    label: string;
    description?: string;
    icon?: string;
    acceptsTypes: string[];
    action: string;
    requiredPermission?: string;
    pluginId: string;
  }>;
  declaredPermissions: PermissionDecl[];
  plugins: InstalledPlugin[];
  capabilities: string[];
  rtcProviders?: Array<{
    capability: string;
    pluginId: string;
    providerKey: string;
    priority: number;
  }>;
  models: Array<{
    id: string;
    name: string;
    provider: string;
    baseUrl?: string;
    model: string;
    isDefault?: boolean;
    allowSensitiveData?: boolean;
    hasApiKey: boolean;
    workspaceId?: string;
    scope?: 'global' | 'workspace';
  }>;
  pendingApprovals: AiApprovalTicket[];
  tools: Array<{
    fullName: string;
    pluginId: string;
    name: string;
    description: string;
    riskLevel: 'read' | 'write' | 'critical';
    requiredPermission?: string;
  }>;
  devLicenseHelperAvailable: boolean;
}

export interface AiApprovalTicket {
  ticketId: string;
  sessionId: string;
  workspaceId?: string;
  actorId: string;
  pluginId: string;
  toolName: string;
  riskLevel: string;
  args: Record<string, unknown>;
  argsHash?: string;
  correlationId?: string;
  projectId?: string;
  policyRevision?: number;
  impactPreview?: {
    action: string;
    riskLevel: string;
    targetPlugin: string;
    affectedKeys: string[];
    permissionIntersection: string[];
    compensable: boolean;
    compensationNote?: string;
    summary: string;
  };
  verificationStatus?: 'accepted' | 'executed' | 'verified' | 'failed' | 'unknown';
  verificationDetail?: string;
  summary: string;
  status: string;
  createdAt: string;
  expiresAt: string;
}

export interface InteractiveCard {
  schemaVersion: 'a2ui/v1';
  cardId: string;
  sourcePluginId: string;
  header: {
    title: string;
    subtitle?: string;
    badge?: string;
    tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
  };
  blocks: Array<
    | { type: 'text'; content: string; muted?: boolean }
    | { type: 'fields'; items: Array<{ label: string; value: string }> }
    | { type: 'divider' }
    | { type: 'status'; label: string; tone: 'neutral' | 'info' | 'success' | 'warning' | 'danger' }
    | {
        type: 'actions';
        actions: Array<{
          id: string;
          label: string;
          style?: 'primary' | 'secondary' | 'danger';
          pluginId: string;
          action: string;
          payload: Record<string, unknown>;
          disabled?: boolean;
        }>;
      }
  >;
}

import {
  getActiveServerToken,
  getActiveServerUrl,
  isNativeClient,
  normalizeServerUrl,
  resolveApiUrl,
  resolveMediaUrl,
  resolveWsUrl,
  saveServerProfile,
  setActiveServerId,
  setActiveServerToken,
} from './lib/server-connection';
import { getCurrentLocale, tl } from './i18n';

export {
  getActiveServerToken,
  isNativeClient,
  resolveApiUrl,
  resolveMediaUrl,
  resolveWsUrl,
  setActiveServerToken,
};

export function getApiBaseUrl(): string {
  return getActiveServerUrl();
}

export function setApiBaseUrl(url: string): void {
  const cleaned = normalizeServerUrl(url);
  if (!cleaned) {
    setActiveServerId(null);
  } else {
    const profile = saveServerProfile({ url: cleaned });
    setActiveServerId(profile.id);
  }
}

function isNativeClientRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const proto = window.location?.protocol?.toLowerCase() ?? '';
  const host = window.location?.hostname?.toLowerCase() ?? '';
  if (proto === 'tauri:' || proto === 'capacitor:' || host === 'tauri.localhost') return true;
  if ('__TAURI_INTERNALS__' in window || '__TAURI__' in window) return true;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return Boolean(cap?.isNativePlatform?.());
}

export function buildAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = {
    'Accept-Language': getCurrentLocale(),
    ...(extra ?? {}),
  };
  if (isNativeClientRuntime()) {
    headers['X-NebulaLoom-Client'] = 'native';
  }
  const token = getActiveServerToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

type SessionExpiredListener = (reason: string) => void;
const sessionExpiredListeners = new Set<SessionExpiredListener>();
let loggingOutUntilMs = 0;
let authSessionEpoch = 1;

export function bumpAuthSessionEpoch(): number {
  authSessionEpoch += 1;
  return authSessionEpoch;
}

export function getAuthSessionEpoch(): number {
  return authSessionEpoch;
}

export function markLoggingOut(durationMs = 4000): void {
  authSessionEpoch += 1;
  loggingOutUntilMs = Date.now() + Math.max(500, durationMs);
}

export function clearLoggingOut(): void {
  authSessionEpoch += 1;
  loggingOutUntilMs = 0;
}

export function isLoggingOutNow(): boolean {
  return Date.now() < loggingOutUntilMs;
}

export function subscribeSessionExpired(listener: SessionExpiredListener): () => void {
  sessionExpiredListeners.add(listener);
  return () => {
    sessionExpiredListeners.delete(listener);
  };
}

export function notifySessionExpired(reason: string): void {
  for (const listener of sessionExpiredListeners) {
    try {
      listener(reason);
    } catch {
      // ignore listener errors
    }
  }
}

export function isSessionExpiredError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'SessionExpiredError');
}

export async function apiRequest<T = unknown>(
  path: string,
  options: { method?: string; body?: unknown } = {}
): Promise<T> {
  const reqAuthEpoch = authSessionEpoch;
  const targetUrl = resolveApiUrl(path);
  const headers = buildAuthHeaders(
    options.body !== undefined ? { 'Content-Type': 'application/json' } : undefined
  );
  const res = await fetch(targetUrl, {
    method: options.method ?? 'GET',
    credentials: 'include',
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    diagnosis?: string;
    code?: string;
    conflict?: Record<string, unknown>;
    requireTurnstile?: boolean;
    retryAfterSec?: number;
  };
  if (!res.ok) {
    const errMsg =
      data.error || data.diagnosis || tl(`请求失败 (${res.status})`, `Request failed (${res.status})`);
    if (res.status === 401 && !path.startsWith('/api/auth/')) {
      const reason = tl(
        '登录已过期或凭证已被撤销 (HTTP 401)，请重新登录或切换账号',
        'Session expired or revoked (HTTP 401) — please sign in again'
      );
      if (reqAuthEpoch === authSessionEpoch && !isLoggingOutNow()) {
        notifySessionExpired(reason);
      }
      const authErr = new Error(reason);
      authErr.name = 'SessionExpiredError';
      throw authErr;
    }
    const reqErr = new Error(errMsg) as Error & {
      status?: number;
      code?: string;
      conflict?: Record<string, unknown>;
      requireTurnstile?: boolean;
      retryAfterSec?: number;
    };
    reqErr.status = res.status;
    if (data.code) reqErr.code = data.code;
    if (data.conflict) reqErr.conflict = data.conflict;
    if (data.requireTurnstile) reqErr.requireTurnstile = true;
    if (typeof data.retryAfterSec === 'number') reqErr.retryAfterSec = data.retryAfterSec;
    throw reqErr;
  }
  return data;
}

export function invokePluginAction<T = unknown>(
  pluginId: string,
  action: string,
  payload: Record<string, unknown> = {}
): Promise<{ ok: boolean; result: T }> {
  return apiRequest<{ ok: boolean; result: T }>(
    `/api/plugins/${encodeURIComponent(pluginId)}/actions/${encodeURIComponent(action)}`,
    { method: 'POST', body: payload }
  );
}

export function switchWorkspaceApi(workspaceId: string): Promise<{
  ok: boolean;
  principal: Principal;
  workspaces: WorkspaceSummary[];
}> {
  return apiRequest(`/api/workspaces/${encodeURIComponent(workspaceId)}/switch`, {
    method: 'POST',
  });
}

export function createWorkspaceApi(input: {
  name: string;
  slug?: string;
  description?: string;
}): Promise<{
  ok: boolean;
  workspace: WorkspaceSummary;
  principal: Principal;
  workspaces: WorkspaceSummary[];
}> {
  return apiRequest('/api/workspaces', {
    method: 'POST',
    body: input,
  });
}

export function joinWorkspaceByInviteCodeApi(inviteCode: string): Promise<{
  ok: boolean;
  workspace: WorkspaceSummary;
  principal: Principal;
  workspaces: WorkspaceSummary[];
}> {
  return apiRequest('/api/workspaces/join', {
    method: 'POST',
    body: { inviteCode },
  });
}

export function joinPublicLobbyApi(): Promise<{
  ok: boolean;
  workspace: WorkspaceSummary;
  principal: Principal;
  workspaces: WorkspaceSummary[];
}> {
  return apiRequest('/api/workspaces/join-lobby', {
    method: 'POST',
  });
}

export function registerPublicAccountApi(input: {
  username?: string;
  email?: string;
  displayName?: string;
  password: string;
  orgName?: string;
  createOrg?: boolean;
  inviteCode?: string;
  turnstileToken?: string;
}): Promise<{
  session?: { token: string; principal: Principal; expiresAt: string } | null;
  workspace?: WorkspaceSummary | null;
  requiresEmailVerification?: boolean;
  email?: string;
  emailSent?: boolean;
  emailError?: string;
}> {
  return apiRequest('/api/auth/register', {
    method: 'POST',
    body: input,
  });
}

export function verifyEmailActivationApi(input: {
  token?: string;
  email?: string;
  code?: string;
}): Promise<{
  ok: boolean;
  session: { token: string; principal: Principal; expiresAt: string };
  workspace: WorkspaceSummary | null;
  email: string;
}> {
  return apiRequest('/api/auth/verify-email', {
    method: 'POST',
    body: input,
  });
}

export function resendEmailVerificationApi(email: string): Promise<{
  ok: boolean;
  email: string;
  expiresAt: string;
}> {
  return apiRequest('/api/auth/resend-verification', {
    method: 'POST',
    body: { email },
  });
}

export function teamInviteFromSearch(search: string): string {
  const params = new URLSearchParams(search);
  return (params.get('autoFedJoin') || params.get('inviteCode') || params.get('fedInvite') || '').trim();
}

export function projectInviteFromSearch(search: string): string {
  const params = new URLSearchParams(search);
  return (params.get('projectInvite') || params.get('projectCode') || '').trim();
}

export interface TeamPreview {
  ok: true;
  kind: 'local' | 'federated';
  name: string;
  domain: string;
}

export async function previewTeamInvite(invite: string): Promise<TeamPreview> {
  const team = await apiRequest<TeamPreview>('/api/federation/org-invites/preview', {
    method: 'POST', body: { invite: invite.trim() },
  });
  if (team?.ok !== true || !team.name?.trim() || !['local', 'federated'].includes(team.kind) ||
      (team.kind === 'federated' && !team.domain?.trim())) {
    throw new Error(tl('无法核实团队，请联系邀请人。', 'Cannot verify this team. Contact the inviter.'));
  }
  return team;
}

export function acceptUniversalOrgInviteApi(invite: string): Promise<{
  ok: boolean;
  kind: 'local' | 'federated';
  workspace?: WorkspaceSummary;
  joinedOrg?: FederatedJoinedOrgRecord | null;
  remoteWorkspace?: { id: string; slug: string; name: string; hostDomain: string; hostOrgUri: string };
  alreadyMember?: boolean;
}> {
  return apiRequest('/api/federation/org-invites/accept', {
    method: 'POST',
    body: { invite },
  });
}

export function launchFederatedOrgSsoApi(joinedOrgId: string): Promise<{
  ok: boolean;
  ticket?: string;
  launchUrl: string;
  remoteDomain?: string;
  remoteBaseUrl?: string;
  remoteWorkspaceName?: string;
  expiresInSec: number;
}> {
  return apiRequest(`/api/federation/joined-orgs/${encodeURIComponent(joinedOrgId)}/sso-launch`, {
    method: 'POST',
  });
}

/**
 * Seamlessly opens a joined federated organization:
 * - In Tauri Desktop / Capacitor Mobile App: exchanges the 60s Ed25519 ticket over HTTPS,
 *   persists the remote site in the multi-server profile list, and switches right inside the App!
 * - In Web browsers: uses the current tab to avoid popup blocking (setting the remote HttpOnly cookie).
 */
export async function openFederatedOrgSeamless(joinedOrgId: string): Promise<{
  mode: 'in_app' | 'browser_tab';
  remoteDomain?: string;
  remoteWorkspaceName?: string;
}> {
  const res = await launchFederatedOrgSsoApi(joinedOrgId);
  if (isNativeClientRuntime() && res.ticket && res.remoteBaseUrl) {
    const exRes = await fetch(`${res.remoteBaseUrl.replace(/\/+$/, '')}/api/auth/federated-sso/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket: res.ticket }),
    });
    const exData = (await exRes.json().catch(() => ({}))) as { ok?: boolean; token?: string; error?: string };
    if (!exRes.ok || !exData.token) {
      throw new Error(exData.error || `跨站免密登录失败 (HTTP ${exRes.status})`);
    }
    const profile = saveServerProfile({
      url: res.remoteBaseUrl,
      name: res.remoteWorkspaceName || res.remoteDomain || res.remoteBaseUrl,
      token: exData.token,
    });
    setActiveServerId(profile.id);
    return {
      mode: 'in_app',
      remoteDomain: res.remoteDomain,
      remoteWorkspaceName: res.remoteWorkspaceName,
    };
  }
  const destination = new URL(res.launchUrl, res.remoteBaseUrl);
  if (destination.host !== res.remoteDomain || destination.pathname !== '/api/auth/federated-sso' ||
      destination.username || destination.password || !destination.searchParams.get('ticket') ||
      (destination.protocol !== 'https:' && !(destination.protocol === 'http:' &&
        ['localhost', '127.0.0.1'].includes(destination.hostname)))) {
    throw new Error(tl('无法确认团队地址', 'Could not verify the team address'));
  }
  window.location.assign(destination.href);
  return {
    mode: 'browser_tab',
    remoteDomain: res.remoteDomain,
    remoteWorkspaceName: res.remoteWorkspaceName,
  };
}

export function removeFederatedJoinedOrgApi(joinedOrgId: string): Promise<{ ok: boolean }> {
  return apiRequest(`/api/federation/joined-orgs/${encodeURIComponent(joinedOrgId)}`, {
    method: 'DELETE',
  });
}

export function quickConnectFederationApi(input: {
  targetDomain?: string;
  localPublicDomain?: string;
}): Promise<{
  ok: boolean;
  outboundReachable: boolean;
  mutualVerified: boolean;
  targetDomain: string;
  localDomain: string;
  latencyMs: number;
  diagnosis: string;
}> {
  return apiRequest('/api/federation/quick-connect', {
    method: 'POST',
    body: input,
  });
}

export function getWorkspaceFederationPolicyApi(workspaceId: string): Promise<{
  ok: boolean;
  policy: WorkspaceFederationPolicy | null;
  siteFederationEnabled: boolean;
  localDomain: string;
  inviteCode: string | null;
  portableInvite: string | null;
}> {
  return apiRequest(`/api/workspaces/${encodeURIComponent(workspaceId)}/federation-policy`);
}

export function updateWorkspaceFederationPolicyApi(
  workspaceId: string,
  patch: Partial<Omit<WorkspaceFederationPolicy, 'workspaceId' | 'updatedAt'>>
): Promise<{ ok: boolean; policy: WorkspaceFederationPolicy }> {
  return apiRequest(`/api/workspaces/${encodeURIComponent(workspaceId)}/federation-policy`, {
    method: 'PUT',
    body: patch,
  });
}

export function createGuestDemoSessionApi(
  displayName?: string,
  turnstileToken?: string
): Promise<{
  session: { token: string; principal: Principal; expiresAt: string };
  workspace: WorkspaceSummary;
  credentials?: { username: string; password: string };
}> {
  const body: Record<string, string> = {};
  if (displayName) body.displayName = displayName;
  if (turnstileToken) body.turnstileToken = turnstileToken;
  return apiRequest('/api/auth/guest', {
    method: 'POST',
    body,
  });
}

export function regenerateWorkspaceInviteCodeApi(workspaceId: string): Promise<{
  ok: boolean;
  workspaceId: string;
  inviteCode: string;
}> {
  return apiRequest(`/api/workspaces/${encodeURIComponent(workspaceId)}/invite-code`, {
    method: 'POST',
  });
}

export function updateWorkspaceCreationPolicyApi(allowMemberCreateWorkspace: boolean): Promise<{
  ok: boolean;
  policy: { allowMemberCreateWorkspace: boolean };
}> {
  return apiRequest('/api/workspaces/policy', {
    method: 'PUT',
    body: { allowMemberCreateWorkspace },
  });
}

// ==================== v2.0.0 Cross-Site Project Spaces API ====================

export type ProjectRole = 'owner' | 'manager' | 'collaborator' | 'viewer';
export type ProjectExternalPolicy = 'open' | 'allowlist' | 'closed';
export type ProjectResourceType = 'doc' | 'task' | 'meeting';
export type ProjectAiResourceScope = 'chat' | 'docs' | 'tasks' | 'meetings';

export interface ProjectAiPolicy {
  enabled: boolean;
  allowExternalMembers: boolean;
  allowedResourceTypes: ProjectAiResourceScope[];
}

export interface ProjectSummary {
  id: string;
  projectId?: string;
  workspaceId: string;
  ownerWorkspaceId?: string;
  hostDomain: string;
  originSiteId?: string;
  hostProjectUri: string;
  name: string;
  description: string;
  status: 'active' | 'archived';
  expired?: boolean;
  expiresAt?: string | null;
  policyRevision?: number;
  retentionPolicy?: 'standard' | 'retain_audit' | 'purge_external_cache';
  myRole: ProjectRole;
  canManage: boolean;
  canEditResources: boolean;
  channelId: string | null;
  externalJoinPolicy: ProjectExternalPolicy;
  allowlistDomains: string[];
  aiPolicy: ProjectAiPolicy;
  inviteCode: string | null;
  inviteLink: string | null;
  portableInvite: string | null;
  counts: {
    memberCount: number;
    externalCount: number;
    docCount: number;
    taskCount: number;
    meetingCount: number;
  };
  createdBy: string;
  createdByName: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectMember {
  userId: string;
  role: ProjectRole;
  memberKind: 'local' | 'external_federated';
  displayName: string;
  handle: string;
  homeServer: string;
  status: string;
  joinedAt: string;
}

export interface ProjectResource {
  id: string;
  projectId: string;
  originSiteId?: string;
  ownerWorkspaceId?: string;
  policyRevision?: number;
  expiresAt?: string | null;
  resourceType: ProjectResourceType;
  resourceId: string;
  title: string;
  accessLevel: 'read' | 'edit';
  meta: Record<string, unknown>;
  linkedBy: string;
  linkedByName: string;
  linkedAt: string;
}

export interface ProjectDetailData {
  ok: boolean;
  project: ProjectSummary;
  members: ProjectMember[];
  resources: ProjectResource[];
  recentMessages: Array<{
    id: string;
    senderId?: string;
    senderName: string;
    text: string;
    type?: string;
    cardTitle?: string;
    cardBadge?: string;
    createdAt: string;
  }>;
}

export interface JoinedRemoteProject {
  id: string;
  remoteDomain: string;
  remoteProjectId: string;
  remoteWorkspaceId: string;
  remoteProjectName: string;
  hostProjectUri: string;
  role: ProjectRole;
  status?: string;
  joinedAt: string;
}

export interface ProjectInvitePreview {
  ok: true;
  kind: 'local' | 'federated';
  projectId?: string;
  name: string;
  description: string;
  domain: string;
  role: ProjectRole;
  resourceSummary: { docs: number; tasks: number; meetings: number };
}

export function listProjectsApi(status: 'all' | 'active' | 'archived' = 'all'): Promise<{
  ok: boolean;
  localDomain: string;
  projects: ProjectSummary[];
  remoteProjects: JoinedRemoteProject[];
}> {
  return apiRequest(`/api/projects?status=${encodeURIComponent(status)}`);
}

export function createProjectApi(input: {
  name: string;
  description?: string;
  externalJoinPolicy?: ProjectExternalPolicy;
  allowlistDomains?: string[];
  aiPolicy?: Partial<ProjectAiPolicy>;
}): Promise<{ ok: boolean; project: ProjectSummary }> {
  return apiRequest('/api/projects', { method: 'POST', body: input });
}

export function getProjectDetailApi(projectId: string): Promise<ProjectDetailData> {
  return apiRequest(`/api/projects/${encodeURIComponent(projectId)}`);
}

export function updateProjectApi(
  projectId: string,
  patch: {
    name?: string;
    description?: string;
    externalJoinPolicy?: ProjectExternalPolicy;
    allowlistDomains?: string[];
    aiPolicy?: Partial<ProjectAiPolicy>;
    rotateInviteCode?: boolean;
  }
): Promise<{ ok: boolean; project: ProjectSummary }> {
  return apiRequest(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: 'PATCH',
    body: patch,
  });
}

export function archiveProjectApi(
  projectId: string,
  revokeExternal = true
): Promise<{ ok: boolean; revokedExternalMembers: number; project: ProjectSummary }> {
  return apiRequest(`/api/projects/${encodeURIComponent(projectId)}/archive`, {
    method: 'POST',
    body: { revokeExternal },
  });
}

export function restoreProjectApi(
  projectId: string
): Promise<{ ok: boolean; project: ProjectSummary }> {
  return apiRequest(`/api/projects/${encodeURIComponent(projectId)}/restore`, {
    method: 'POST',
  });
}

export function addProjectMemberApi(
  projectId: string,
  userId: string,
  role: ProjectRole = 'collaborator'
): Promise<{ ok: boolean; member: ProjectMember }> {
  return apiRequest(`/api/projects/${encodeURIComponent(projectId)}/members`, {
    method: 'POST',
    body: { userId, role },
  });
}

export function updateProjectMemberRoleApi(
  projectId: string,
  userId: string,
  role: ProjectRole
): Promise<{ ok: boolean; member: ProjectMember }> {
  return apiRequest(
    `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
    { method: 'PATCH', body: { role } }
  );
}

export function removeProjectMemberApi(
  projectId: string,
  userId: string
): Promise<{ ok: boolean; revokedDocs: number; revokedSessions: number }> {
  return apiRequest(
    `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
    { method: 'DELETE' }
  );
}

export function leaveProjectApi(
  projectId: string
): Promise<{ ok: boolean; revokedDocs: number; revokedSessions: number }> {
  return apiRequest(`/api/projects/${encodeURIComponent(projectId)}/leave`, {
    method: 'POST',
  });
}

export function linkProjectResourceApi(
  projectId: string,
  input: {
    resourceType: ProjectResourceType;
    resourceId: string;
    title?: string;
    accessLevel?: 'read' | 'edit';
  }
): Promise<{ ok: boolean; resource: ProjectResource }> {
  return apiRequest(`/api/projects/${encodeURIComponent(projectId)}/resources`, {
    method: 'POST',
    body: input,
  });
}

export function revokeProjectResourceApi(
  projectId: string,
  resourceRecordId: string
): Promise<{ ok: boolean }> {
  return apiRequest(
    `/api/projects/${encodeURIComponent(projectId)}/resources/${encodeURIComponent(resourceRecordId)}`,
    { method: 'DELETE' }
  );
}

export function createProjectTaskApi(
  projectId: string,
  input: {
    title: string;
    description?: string;
    priority?: 'low' | 'medium' | 'high' | 'urgent';
    assigneeId?: string;
    dueDate?: string;
  }
): Promise<{ ok: boolean; resource: ProjectResource }> {
  return apiRequest(`/api/projects/${encodeURIComponent(projectId)}/tasks`, {
    method: 'POST',
    body: input,
  });
}

export function updateProjectTaskStatusApi(
  projectId: string,
  taskId: string,
  status: 'todo' | 'in_progress' | 'done'
): Promise<{ ok: boolean; taskId: string; status: string }> {
  return apiRequest(
    `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}`,
    { method: 'PATCH', body: { status } }
  );
}

export function startProjectMeetingApi(
  projectId: string,
  input?: { provider?: 'tytalk' | 'p2p'; title?: string }
): Promise<{ ok: boolean; resource: ProjectResource; meeting: unknown }> {
  return apiRequest(`/api/projects/${encodeURIComponent(projectId)}/meetings`, {
    method: 'POST',
    body: input ?? {},
  });
}

export function sendProjectChatApi(
  projectId: string,
  text: string
): Promise<{ ok: boolean }> {
  return apiRequest(`/api/projects/${encodeURIComponent(projectId)}/chat`, {
    method: 'POST',
    body: { text },
  });
}

export function askProjectAiApi(
  projectId: string,
  prompt: string,
  modelId?: string
): Promise<{
  ok: boolean;
  reply: string;
  modelUsed: string;
  boundary: {
    projectId: string;
    projectName: string;
    allowedResourceTypes: ProjectAiResourceScope[];
    allowExternalMembers: boolean;
    citedSources: Array<{ type: ProjectAiResourceScope; count: number }>;
  };
}> {
  return apiRequest(`/api/projects/${encodeURIComponent(projectId)}/ai-chat`, {
    method: 'POST',
    body: { prompt, modelId },
  });
}

export async function previewProjectInviteApi(invite: string): Promise<ProjectInvitePreview> {
  const res = await apiRequest<ProjectInvitePreview>('/api/projects/invites/preview', {
    method: 'POST',
    body: { invite: invite.trim() },
  });
  if (res?.ok !== true || !res.name?.trim()) {
    throw new Error(tl('无法核实该项目邀请，请联系邀请人。', 'Cannot verify project invite.'));
  }
  return res;
}

export function acceptProjectInviteApi(invite: string): Promise<{
  ok: boolean;
  kind: 'local' | 'federated';
  projectId?: string;
  name?: string;
  alreadyMember?: boolean;
  remoteProject?: JoinedRemoteProject;
}> {
  return apiRequest('/api/projects/invites/accept', {
    method: 'POST',
    body: { invite: invite.trim() },
  });
}

export function launchRemoteProjectSsoApi(remoteProjectRecordId: string): Promise<{
  ok: boolean;
  ticket?: string;
  launchUrl: string;
  redirectPath?: string;
  remoteDomain?: string;
  remoteBaseUrl?: string;
  remoteProjectName?: string;
  expiresInSec: number;
}> {
  return apiRequest(`/api/projects/remote/${encodeURIComponent(remoteProjectRecordId)}/sso-launch`, {
    method: 'POST',
  });
}

export async function openRemoteProjectSeamless(remoteProjectRecordId: string): Promise<{
  mode: 'in_app' | 'browser_tab';
  remoteDomain?: string;
  remoteProjectName?: string;
  redirectPath?: string;
}> {
  const res = await launchRemoteProjectSsoApi(remoteProjectRecordId);
  if (isNativeClientRuntime() && res.ticket && res.remoteBaseUrl) {
    const exRes = await fetch(`${res.remoteBaseUrl.replace(/\/+$/, '')}/api/auth/federated-sso/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket: res.ticket }),
    });
    const exData = (await exRes.json().catch(() => ({}))) as {
      ok?: boolean;
      token?: string;
      redirectPath?: string;
      error?: string;
    };
    if (!exRes.ok || !exData.token) {
      throw new Error(exData.error || `跨站项目免密进入失败 (HTTP ${exRes.status})`);
    }
    const profile = saveServerProfile({
      url: res.remoteBaseUrl,
      name: res.remoteProjectName || res.remoteDomain || res.remoteBaseUrl,
      token: exData.token,
    });
    setActiveServerId(profile.id);
    const targetPath = exData.redirectPath || res.redirectPath || '/projects';
    if (typeof window !== 'undefined' && targetPath.startsWith('/')) {
      window.history.replaceState(null, '', targetPath);
    }
    return {
      mode: 'in_app',
      remoteDomain: res.remoteDomain,
      remoteProjectName: res.remoteProjectName,
      redirectPath: targetPath,
    };
  }
  const destination = new URL(res.launchUrl, res.remoteBaseUrl);
  if (
    destination.host !== res.remoteDomain ||
    destination.pathname !== '/api/auth/federated-sso' ||
    destination.username ||
    destination.password ||
    !destination.searchParams.get('ticket') ||
    (destination.protocol !== 'https:' &&
      !(destination.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(destination.hostname)))
  ) {
    throw new Error(tl('无法确认项目站点地址', 'Could not verify the remote project address'));
  }
  window.location.assign(destination.href);
  return {
    mode: 'browser_tab',
    remoteDomain: res.remoteDomain,
    remoteProjectName: res.remoteProjectName,
    redirectPath: res.redirectPath,
  };
}

export function leaveRemoteProjectApi(
  remoteProjectRecordId: string
): Promise<{ ok: boolean; remoteNotified: boolean }> {
  return apiRequest(`/api/projects/remote/${encodeURIComponent(remoteProjectRecordId)}/leave`, {
    method: 'POST',
  });
}

export interface FederationPeerTrustSummary {
  domain: string;
  instanceFingerprint: string;
  trustStatus: 'trusted' | 'fingerprint_conflict' | string;
  conflictFingerprint: string | null;
  keyRotationCount: number;
  updatedAt: string;
}

export function listFederationPeersApi(): Promise<{
  ok: boolean;
  peers: FederationPeerTrustSummary[];
}> {
  return apiRequest('/api/federation/peers');
}

export function rotateFederationInstanceKeyApi(): Promise<{
  ok: boolean;
  identity: {
    instanceFingerprint: string;
    publicKeyPem: string;
    keyRotationCount?: number;
  };
}> {
  return apiRequest('/api/federation/rotate-key', { method: 'POST' });
}

export function retrustFederationPeerApi(domain: string): Promise<{ ok: boolean; peer: unknown }> {
  return apiRequest(`/api/federation/peers/${encodeURIComponent(domain)}/retrust`, {
    method: 'POST',
  });
}

import {
  forceReconnectRealtime,
  getRealtimeStatus,
  startRealtimeSyncEngine,
  stopRealtimeSyncEngine,
  subscribeRealtimeEvent,
  subscribeRealtimeStatus,
  type RealtimeClientEvent,
  type RealtimeConnectionState,
  type RealtimeErrorCode,
  type RealtimeEventListener,
  type RealtimeReconnectResult,
  type RealtimeStatusListener,
  type RealtimeStatusSnapshot,
} from './lib/realtime-sync';

export {
  forceReconnectRealtime,
  getRealtimeStatus,
  stopRealtimeSyncEngine,
  subscribeRealtimeEvent,
  subscribeRealtimeStatus,
  type RealtimeClientEvent,
  type RealtimeConnectionState,
  type RealtimeErrorCode,
  type RealtimeEventListener,
  type RealtimeReconnectResult,
  type RealtimeStatusListener,
  type RealtimeStatusSnapshot,
};

export function connectRealtime(
  onEvent: (event: RealtimeClientEvent) => void,
  options?: {
    userId?: string;
    isMeetingActiveAuthoritative?: (meetingId: string) => boolean;
    onDuplicateRtcOutcome?: (meetingId: string, ended: boolean) => void;
  }
): () => void {
  return startRealtimeSyncEngine(onEvent, options);
}
