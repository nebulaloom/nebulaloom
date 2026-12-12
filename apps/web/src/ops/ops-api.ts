export interface OpsPrincipal {
  id: string;
  workspaceId: string;
  username: string;
  displayName: string;
  email?: string;
  roles: string[];
  permissions: string[];
  isServerAdmin?: boolean;
  isLocalSingleUser?: boolean;
}

export interface OpsAuthConfig {
  ok: boolean;
  authMode: 'local-single-user' | 'multi-user';
  turnstile: {
    enabled: boolean;
    siteKey: string | null;
    loginMode: 'adaptive' | 'always';
  };
}

export interface OpsOverviewData {
  ok: boolean;
  privacyCharter: string;
  server: {
    version: string;
    region: string;
    instanceId: string;
    instanceFingerprint: string;
    publicDomain: string;
    opsDomain: string | null;
    opsStrictHost: boolean;
    deploymentMode: 'self-hosted' | 'sandbox' | 'cloud-multi-tenant';
    uptimeSec: number;
    startedAt: string;
    nodeVersion: string;
    memory: {
      rssMb: number;
      heapUsedMb: number;
      heapTotalMb: number;
    };
    drivers: {
      db: string;
      eventBus: string;
      ephemeral: string;
      storage: string;
    };
    wsConnections: number;
    realtimeLatestSeq: number;
    realtimeEvents24h: number;
    safeMode: boolean;
  };
  zeroTrust: {
    detected: boolean;
    operatorEmail: string | null;
    provider: 'cloudflare-access' | 'none';
  };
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
    deploymentMode: string;
    maxWorkspaceMembers: number;
    maxUserWorkspaces: number;
    guestTtlHours: number;
  };
  storage: {
    totalBytes: number;
    totalFiles: number;
    defaultWorkspaceLimitMb: number;
    maxBlobMb: number;
    driver: string;
  };
  plugins: {
    totalRegistered: number;
    enabledCount: number;
    disabledCount: number;
    erroredCount: number;
    list: Array<{
      id: string;
      name: string;
      version: string;
      status: string;
      category: string;
      origin: string;
      lastError: string | null;
    }>;
  };
  scheduledJobs: {
    activeCount: number;
    pausedCount: number;
    failedCount: number;
  };
  security: {
    turnstileEnabled: boolean;
    turnstileConfigured: boolean;
    turnstileLoginMode: 'adaptive' | 'always';
    loginRateLimitPerMin: number;
    loginMaxFailures: number;
    loginLockMinutes: number;
    forceDisabledByEnv: boolean;
    source: string;
    recentBlockedLogins24h: number;
    auditChainValid: boolean;
    auditCheckedCount: number;
    auditBrokenAtIndex: number | null;
    auditTotalCount: number;
  };
}

export interface OpsWorkspaceItem {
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
  storageUsedBytes: number;
  storageFileCount: number;
  maxStorageMbOverride: number | null;
  effectiveMaxStorageMb: number;
  enabledPluginCount: number;
  isDefaultWorkspace: boolean;
  isPublicLobby: boolean;
  createdAt: string;
}

export interface OpsUserItem {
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

export interface OpsAuditEntry {
  id: string;
  timestamp: string;
  workspaceId: string;
  actorId: string;
  actorType: string;
  pluginId: string | null;
  action: string;
  resource: string | null;
  decision: string;
  reason: string | null;
  metadata?: Record<string, unknown>;
  hash: string;
}

export interface AdminAuthProtectionConfig {
  turnstileEnabled: boolean;
  turnstileConfigured: boolean;
  turnstileSiteKey: string;
  hasTurnstileSecret: boolean;
  turnstileSecretMasked: string;
  turnstileLoginMode: 'adaptive' | 'always';
  turnstileAdaptiveThreshold: number;
  turnstileAllowNativeFallback: boolean;
  loginRateLimitPerMin: number;
  loginMaxFailures: number;
  loginLockMinutes: number;
  forceDisabledByEnv: boolean;
  source: string;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface AdminAuthProvidersConfig {
  googleEnabled: boolean;
  googleClientId: string;
  hasGoogleSecret: boolean;
  googleSecretMasked: string;
  githubEnabled: boolean;
  githubClientId: string;
  hasGithubSecret: boolean;
  githubSecretMasked: string;
  mailProvider: 'none' | 'smtp' | 'resend';
  mailFrom: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  hasSmtpPass: boolean;
  smtpPassMasked: string;
  hasResendKey: boolean;
  resendKeyMasked: string;
  requireEmailVerification: boolean;
  mailConfigured: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface OpsFederationConfig {
  publicDomain: string;
  instanceFingerprint: string;
  federationEnabled: boolean;
  allowlistDomains: string[];
  denylistDomains: string[];
  updatedAt: string | null;
}

export class OpsApiError extends Error {
  status: number;
  code?: string;
  requiresTurnstile?: boolean;
  constructor(message: string, status: number, extra?: { code?: string; requiresTurnstile?: boolean }) {
    super(message);
    this.status = status;
    this.code = extra?.code;
    this.requiresTurnstile = extra?.requiresTurnstile;
  }
}

export async function opsFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    redirect: 'manual',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  // Cloudflare Zero Trust Access intercepts expired/missing edge sessions with 302 -> opaqueredirect
  if (res.type === 'opaqueredirect' || res.status === 0) {
    throw new OpsApiError(
      'Cloudflare Zero Trust 边缘会话未建立或已过期，请点击刷新页面完成邮箱验证码校验',
      401,
      { code: 'ZeroTrustRedirect' }
    );
  }
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = {};
  }
  if (!res.ok) {
    throw new OpsApiError(
      String(data.error || `HTTP ${res.status}`),
      res.status,
      {
        code: typeof data.code === 'string' ? data.code : undefined,
        requiresTurnstile: Boolean(data.requireTurnstile || data.requiresTurnstile),
      }
    );
  }
  return data as T;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val < 10 && idx > 0 ? val.toFixed(2) : val < 100 && idx > 0 ? val.toFixed(1) : Math.round(val)} ${units[idx]}`;
}

export function formatUptime(sec: number, lang: 'zh' | 'en'): string {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (lang === 'zh') {
    if (d > 0) return `${d}天 ${h}小时 ${m}分`;
    if (h > 0) return `${h}小时 ${m}分`;
    return `${m}分钟`;
  }
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function formatTime(iso: string | null | undefined, lang: 'zh' | 'en'): string {
  if (!iso) return lang === 'zh' ? '从未' : 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}
