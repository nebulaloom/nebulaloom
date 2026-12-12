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
  actorId: string;
  pluginId: string;
  toolName: string;
  riskLevel: string;
  args: Record<string, unknown>;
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
    requireTurnstile?: boolean;
    retryAfterSec?: number;
  };
  if (!res.ok) {
    const errMsg = data.error || tl(`请求失败 (${res.status})`, `Request failed (${res.status})`);
    if (res.status === 401 && !path.startsWith('/api/auth/')) {
      const reason = tl(
        '登录已过期或凭证已被撤销 (HTTP 401)，请重新登录或切换账号',
        'Session expired or revoked (HTTP 401) — please sign in again'
      );
      notifySessionExpired(reason);
      const authErr = new Error(reason);
      authErr.name = 'SessionExpiredError';
      throw authErr;
    }
    const reqErr = new Error(errMsg) as Error & {
      status?: number;
      requireTurnstile?: boolean;
      retryAfterSec?: number;
    };
    reqErr.status = res.status;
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
  options?: { userId?: string }
): () => void {
  return startRealtimeSyncEngine(onEvent, options);
}
