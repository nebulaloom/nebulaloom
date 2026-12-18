import {approvedUpgrade,readSiteMetadata,stableVersion} from './maintenance.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  GLOBAL_WORKSPACE_ID,
  PluginManifestSchema,
  compareSemver, satisfiesSemverRange,
  type AiGatewayCapabilityV1,
  type AutomationCapabilityV1,
  type PluginLockfile,
  type Principal,
} from '@nebulaloom/protocol';
import { AgentHarness, ModelGateway, PluginStudio } from '@nebulaloom/harness';
import {
  loadSandboxedPluginModule,
  NebulaLoomKernel,
  RedisEphemeralStore,
  RedisPubSubEventBus,
  type EphemeralStore,
  type PushGatewayConfigPatch,
  type PushPlatform,
  type PushProvider,
  type RealtimeEventBus,
  type SqlBackend,
  type StorageBackendDriver,
} from '@nebulaloom/kernel';
import { authOrgPlugin } from '@nebulaloom/plugin-auth-org';
import { automationPlugin } from '@nebulaloom/plugin-automation';
import { basePlugin } from '@nebulaloom/plugin-base';
import { calendarPlugin } from '@nebulaloom/plugin-calendar';
import { docsPlugin } from '@nebulaloom/plugin-docs';
import {
  createFederationPlugin,
  type FederationRuntimeCapabilityV1,
} from '@nebulaloom/plugin-federation';
import { imPlugin } from '@nebulaloom/plugin-im';
import {
  integrationsPlugin,
  type IntegrationsCapabilityV1,
} from '@nebulaloom/plugin-integrations';
import { mailPlugin } from '@nebulaloom/plugin-mail';
import { minutesPlugin } from '@nebulaloom/plugin-minutes';
import { oaApprovalPlugin } from '@nebulaloom/plugin-oa-approval';
import {
  openclawPlugin,
  type OpenClawChannelCapabilityV1,
} from '@nebulaloom/plugin-openclaw';
import { rtcP2pPlugin } from '@nebulaloom/plugin-rtc-p2p';
import { rtcTytalkPlugin } from '@nebulaloom/plugin-rtc-tytalk';
import { tasksPlugin } from '@nebulaloom/plugin-tasks';
import { issueOfflineLicense, scanPluginSource } from '@nebulaloom/security';
import { HubFederationClient } from './hub-client.js';
import { DEMO_HUB_CATALOG } from './marketplace-catalog.js';
import {
  applyStartupAdminPasswordReset,
  resolveLocalAdminSocketPath,
  startLocalAdminSocketServer,
  type LocalAdminSocketHandle,
} from './password-recovery.js';
import {
  registerAuthOAuthAndMailRoutes,
  type OutboundEmailMessage,
} from './auth-oauth-mail.js';
import { registerFederationConnectRoutes } from './federation-connect.js';
import { registerPlatformOpsRoutes } from './ops-routes.js';
import { registerProjectSpaceRoutes } from './project-spaces.js';
import { registerProjectAiPmRoutes } from './project-ai-pm.js';
import { registerIdentityPortabilityRoutes } from './identity-portability.js';
import { registerSiteLifecycleRoutes } from './site-lifecycle.js';
import { registerEnterpriseGovernanceRoutes } from './enterprise-governance.js';
import {
  readMirrorLatestVersion,
  registerClientUpdateMirrorRoutes,
  resolveClientUpdateDir,
} from './update-mirror.js';

export interface ServerBundle {
  app: Hono;
  kernel: NebulaLoomKernel;
  modelGateway: ModelGateway;
  agentHarness: AgentHarness;
  pluginStudio: PluginStudio;
  hubClient: HubFederationClient;
  listen: (options: {
    host: string;
    port: number;
    bootstrapToken?: string;
    allowUnsafePublicNoAuth?: boolean;
  }) => Promise<{ url: string; close: () => Promise<void> }>;
}

export interface CreateServerOptions {
  dataDir?: string;
  blobDir?: string;
  dbBackend?: SqlBackend;
  eventBus?: RealtimeEventBus;
  ephemeralStore?: EphemeralStore;
  storageDriver?: StorageBackendDriver;
  maxBlobBytes?: number;
  maxWorkspaceStorageBytes?: number;
  redisUrl?: string;
  safeMode?: boolean;
  useWorkerThreadsForUntrusted?: boolean;
  vaultMasterKey?: string;
  webDistDir?: string;
  autoEnablePlugins?: string[];
  hubUrl?: string;
  hubFetchFn?: typeof fetch;
  federationFetchFn?: typeof fetch;
  pushFetchFn?: typeof fetch;
  corsOrigins?: string[];
  coreVersion?: string;
  minClientVersion?: string;
  recommendedClientVersion?: string;
  clientUpdateBaseUrl?: string;
  updateCdnBaseUrl?: string;
  clientUpdateDir?: string;
  upgradeQueueDir?: string;
  /** One-shot startup admin password reset (env NEBULALOOM_RESET_ADMIN_PASSWORD) */
  resetAdminPassword?: string;
  /** Optional target username for startup password reset (env NEBULALOOM_RESET_ADMIN_USERNAME, default admin) */
  resetAdminUsername?: string;
  /** Enable local-only 0600 Unix socket so container CLI can reset passwords live without PGlite lock conflicts */
  enableLocalAdminSocket?: boolean;
  localAdminSocketPath?: string;
  /** Optional Cloudflare Turnstile human verification (zero external calls when omitted) */
  turnstileSiteKey?: string;
  turnstileSecretKey?: string;
  turnstileLoginMode?: 'adaptive' | 'always';
  turnstileAllowNativeFallback?: boolean;
  turnstileVerifyFn?: typeof fetch;
  /** Brute-force login protection overrides */
  loginRateLimitPerMin?: number;
  loginMaxFailures?: number;
  loginLockMinutes?: number;
  turnstileAdaptiveThreshold?: number;
  /** Optional dedicated Platform Ops Console domain (e.g. ops.nebulaloom.com) */
  opsDomain?: string;
  /** When true + opsDomain is set, /api/ops/* rejects requests arriving on non-ops hosts */
  opsStrictHost?: boolean;
  /** Optional custom fetch/mail hooks for OAuth & transactional email tests */
  oauthFetchFn?: typeof fetch;
  mailFetchFn?: typeof fetch;
  customMailSender?: (msg: OutboundEmailMessage) => Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const SESSION_COOKIE = 'nebulaloom_session';
const LEGACY_SESSION_COOKIE = 'openloom_session';
const SESSION_COOKIE_MAX_AGE_SEC = 30 * 24 * 3600;

export async function createNebulaLoomServer(
  options: CreateServerOptions = {}
): Promise<ServerBundle> {
  const eventBus =
    options.eventBus ??
    (options.redisUrl ? new RedisPubSubEventBus(options.redisUrl) : undefined);
  const ephemeralStore =
    options.ephemeralStore ??
    (options.redisUrl ? new RedisEphemeralStore(options.redisUrl) : undefined);

  const serverVersion = (() => {
    if (options.coreVersion?.trim()) return options.coreVersion.trim().replace(/^v/i, '');
    const envVer = (process.env.NEBULALOOM_VERSION || '').trim().replace(/^v/i, '');
    if (envVer) return envVer;
    try {
      const rootPkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')) as {
        version?: string;
      };
      if (rootPkg.version) return rootPkg.version;
    } catch {
      // ignore
    }
    return '2.4.0';
  })();
  const protocolVersion = 2;
  const minClientVersion = (
    options.minClientVersion ??
    process.env.NEBULALOOM_MIN_CLIENT_VERSION ??
    '0.1.0'
  )
    .trim()
    .replace(/^v/i, '');
  const explicitRecommendedClientVersion = (
    options.recommendedClientVersion ??
    process.env.NEBULALOOM_RECOMMENDED_CLIENT_VERSION ??
    ''
  )
    .trim()
    .replace(/^v/i, '');
  const clientUpdateCdnBaseUrl =
    (options.updateCdnBaseUrl ?? process.env.NEBULALOOM_UPDATE_CDN_BASE ?? '')
      .trim()
      .replace(/\/+$/, '') || null;
  const clientUpdateMirrorBaseUrl =
    (options.clientUpdateBaseUrl ?? process.env.NEBULALOOM_CLIENT_UPDATE_BASE_URL ?? '')
      .trim()
      .replace(/\/+$/, '') || null;
  // Primary update base URL: prefer switchable CDN when configured, otherwise self-hosted /updates mirror
  const clientUpdateBaseUrl = clientUpdateCdnBaseUrl ?? clientUpdateMirrorBaseUrl;
  const clientUpdateBaseUrls = Array.from(
    new Set(
      [clientUpdateCdnBaseUrl, clientUpdateMirrorBaseUrl].filter((u): u is string => Boolean(u))
    )
  );
  const clientUpdateDir = resolveClientUpdateDir(options.clientUpdateDir);
  // Keep recommendedClientVersion consistent with what the local /updates mirror actually serves
  // unless explicitly pinned via options/env, preventing false "update to X" -> "already up to date" loops.
  const getRecommendedClientVersion = (): string => {
    if (explicitRecommendedClientVersion) return explicitRecommendedClientVersion;
    const mirrorVer = readMirrorLatestVersion(clientUpdateDir);
    if (mirrorVer && compareSemver(mirrorVer, serverVersion) < 0) {
      return mirrorVer;
    }
    return serverVersion;
  };
  const opsDomain =
    (options.opsDomain ?? process.env.NEBULALOOM_OPS_DOMAIN ?? '')
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '') || null;
  const opsStrictHost =
    options.opsStrictHost ?? /^(1|true|yes|on)$/i.test((process.env.NEBULALOOM_OPS_STRICT_HOST ?? '').trim());

  const kernel = new NebulaLoomKernel({
    coreVersion: serverVersion,
    dataDir: options.dataDir,
    blobDir: options.blobDir,
    dbBackend: options.dbBackend,
    eventBus,
    ephemeralStore,
    storageDriver: options.storageDriver,
    maxBlobBytes: options.maxBlobBytes,
    maxWorkspaceStorageBytes: options.maxWorkspaceStorageBytes,
    safeMode: options.safeMode,
    useWorkerThreadsForUntrusted: options.useWorkerThreadsForUntrusted,
    vaultMasterKey: options.vaultMasterKey,
    pushFetchFn: options.pushFetchFn,
  });
  await kernel.init();

  const modelGateway = new ModelGateway(kernel);
  await modelGateway.init();
  const aiGatewayCap: AiGatewayCapabilityV1 = {
    listModels: () =>
      modelGateway.listModels(kernel.getActiveWorkspaceId()).map((m) => ({
        id: m.id,
        name: m.name,
        provider: m.provider,
        model: m.model,
        isDefault: m.isDefault,
        allowSensitiveData: m.allowSensitiveData,
      })),
    completeText: async (input) => {
      const wsId = kernel.getActiveWorkspaceId();
      const picked = modelGateway.getModel(input.modelId, wsId);
      const messages = [
        ...(input.systemPrompt ? [{ role: 'system' as const, content: input.systemPrompt }] : []),
        { role: 'user' as const, content: input.userPrompt },
      ];
      const res = await modelGateway.complete({
        modelId: picked.id,
        workspaceId: wsId,
        messages,
        tools: [],
        containsSensitiveData: input.containsSensitiveData,
        maxTokens: input.maxTokens,
      });
      return {
        text: res.content,
        reasoning: res.reasoningContent,
        modelId: picked.id,
        provider: picked.provider,
        model: picked.model,
      };
    },
  };
  kernel.registerHostCapability('cap:ai-gateway/v1', aiGatewayCap, {
    priority: 0,
    providerKey: 'core-model-gateway',
  });
  const agentHarness = new AgentHarness(kernel, modelGateway);
  const pluginStudio = new PluginStudio(kernel, modelGateway);
  await pluginStudio.init();
  const hubClient = new HubFederationClient(kernel, {
    defaultHubUrl: options.hubUrl,
    fetchFn: options.hubFetchFn,
  });
  await hubClient.init();

  // Register official baseline plugins
  await kernel.registerPlugin(authOrgPlugin, { origin: 'official' });
  await kernel.registerPlugin(imPlugin, { origin: 'official' });
  await kernel.registerPlugin(oaApprovalPlugin, { origin: 'official' });
  await kernel.registerPlugin(tasksPlugin, { origin: 'official' });
  await kernel.registerPlugin(docsPlugin, { origin: 'official' });
  await kernel.registerPlugin(basePlugin, { origin: 'official' });
  await kernel.registerPlugin(calendarPlugin, { origin: 'official' });
  await kernel.registerPlugin(minutesPlugin, { origin: 'official' });
  await kernel.registerPlugin(mailPlugin, { origin: 'official' });
  await kernel.registerPlugin(rtcP2pPlugin, { origin: 'official' });
  await kernel.registerPlugin(rtcTytalkPlugin, { origin: 'official' });
  await kernel.registerPlugin(integrationsPlugin, { origin: 'official' });
  await kernel.registerPlugin(openclawPlugin, { origin: 'official' });
  await kernel.registerPlugin(automationPlugin, { origin: 'official' });
  const federationPluginInstance = createFederationPlugin({
    getInstanceIdentity: () => kernel.getInstanceIdentity(),
    getInstanceIdentitySync: () => kernel.getInstanceIdentitySync(),
    getInstancePrivateKeyPem: () => kernel.getInstancePrivateKeyPem(),
    fetchFn: options.federationFetchFn,
  });
  await kernel.registerPlugin(federationPluginInstance, { origin: 'official' });

  // Rehydrate persisted dynamic bundles & previous plugin states across restarts;
  // falls back to personal-mode defaults on first-ever boot.
  const defaultAutoEnable = options.autoEnablePlugins ?? [
    'official.im',
    'official.oa-approval',
    'official.tasks',
    'official.docs',
    'official.base',
    'official.calendar',
    'official.minutes',
    'official.mail',
    'official.rtc-p2p',
    'official.rtc-tytalk',
    'official.integrations',
    'official.openclaw',
    'official.automation',
    'official.federation',
  ];
  await kernel.rehydratePersistedPlugins(defaultAutoEnable);

  // One-shot startup password recovery switch (NEBULALOOM_RESET_ADMIN_PASSWORD)
  await applyStartupAdminPasswordReset(kernel, {
    resetAdminPassword: options.resetAdminPassword,
    resetAdminUsername: options.resetAdminUsername,
  });

  const bootPrincipal = (await kernel.resolvePrincipal()) ?? {
    id: 'system_boot',
    workspaceId: 'ws_default',
    type: 'system' as const,
    username: 'system',
    displayName: 'System',
    roles: ['owner'],
    permissions: ['*'],
  };

  const app = new Hono();

  // CORS allowlist for native Desktop (Tauri v2) & Mobile (Capacitor) shells + configured self-hosted origins
  const nativeCorsOrigins = new Set([
    'tauri://localhost',
    'http://tauri.localhost',
    'https://tauri.localhost',
    'capacitor://localhost',
    'http://localhost',
    'https://localhost',
  ]);
  const extraCorsOrigins = [
    ...(options.corsOrigins ?? []),
    ...(opsDomain ? [`https://${opsDomain}`, `http://${opsDomain}`] : []),
    ...(process.env.NEBULALOOM_CORS_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  ];
  const isAllowedCorsOrigin = (origin: string): boolean => {
    if (!origin) return false;
    if (nativeCorsOrigins.has(origin)) return true;
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
    if (extraCorsOrigins.includes('*')) return true;
    return extraCorsOrigins.includes(origin);
  };

  const BASE_CORS_ALLOW_HEADERS = [
    'Content-Type',
    'Authorization',
    'Accept',
    'Accept-Language',
    'Cache-Control',
    'Pragma',
    'X-Requested-With',
    'X-NebulaLoom-Workspace',
    'X-NebulaLoom-Locale',
    'X-NebulaLoom-Org-Token',
    'X-NebulaLoom-Client',
  ];
  const BASE_CORS_ALLOW_HEADERS_STR = BASE_CORS_ALLOW_HEADERS.join(', ');

  const resolveAllowedCorsHeaders = (reqHeadersRaw?: string | null): string => {
    if (!reqHeadersRaw) return BASE_CORS_ALLOW_HEADERS_STR;
    const seen = new Set(BASE_CORS_ALLOW_HEADERS.map((h) => h.toLowerCase()));
    const merged = [...BASE_CORS_ALLOW_HEADERS];
    for (const part of reqHeadersRaw.split(',')) {
      const cleaned = part.trim();
      if (!cleaned || !/^[a-z0-9-]+$/i.test(cleaned)) continue;
      if (!seen.has(cleaned.toLowerCase())) {
        seen.add(cleaned.toLowerCase());
        merged.push(cleaned);
      }
    }
    return merged.join(', ');
  };

  // CORS + Security headers baseline on every response
  app.use('*', async (c, next) => {
    const origin = c.req.header('origin');
    const allowedOrigin = origin && isAllowedCorsOrigin(origin) ? origin : null;

    if (c.req.method === 'OPTIONS') {
      const headers: Record<string, string> = {
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      };
      if (allowedOrigin) {
        headers['Access-Control-Allow-Origin'] = allowedOrigin;
        headers['Access-Control-Allow-Credentials'] = 'true';
        headers['Access-Control-Allow-Headers'] = resolveAllowedCorsHeaders(
          c.req.header('access-control-request-headers')
        );
        headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, PATCH, DELETE, OPTIONS';
        headers['Access-Control-Max-Age'] = '86400';
        headers['Vary'] = 'Origin, Access-Control-Request-Headers';
      }
      return new Response(null, { status: 204, headers });
    }

    await next();

    if (allowedOrigin) {
      c.header('Access-Control-Allow-Origin', allowedOrigin);
      c.header('Access-Control-Allow-Credentials', 'true');
      c.header('Access-Control-Allow-Headers', BASE_CORS_ALLOW_HEADERS_STR);
      c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      c.header('Access-Control-Expose-Headers', 'Content-Disposition, Content-Range, Accept-Ranges, Retry-After');
      c.header('Vary', 'Origin');
    }
    c.header('X-Content-Type-Options', 'nosniff');
    if (!c.res.headers.has('X-Frame-Options')) {
      c.header('X-Frame-Options', 'DENY');
    }
    c.header('Referrer-Policy', 'no-referrer');
    if (!c.res.headers.has('Content-Security-Policy')) {
      c.header(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self' 'unsafe-inline' https://challenges.cloudflare.com https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; font-src 'self' data:; worker-src 'self' blob:; img-src 'self' data: blob: https: http:; media-src 'self' blob: mediastream: https: http:; frame-src 'self' blob: https: http:; object-src 'self' blob:; connect-src 'self' ws: wss: http: https:;"
      );
    }
  });

  const extractToken = (c: { req: { header: (k: string) => string | undefined } }): string | null => {
    const authHeader = c.req.header('authorization');
    if (authHeader?.toLowerCase().startsWith('bearer ')) {
      return authHeader.slice(7).trim();
    }
    return (
      getCookie(c as Parameters<typeof getCookie>[0], SESSION_COOKIE) ??
      getCookie(c as Parameters<typeof getCookie>[0], LEGACY_SESSION_COOKIE) ??
      null
    );
  };

  const applySessionCookie = (c: Parameters<typeof setCookie>[0], token: string): void => {
    const origin = c.req.header('origin') ?? '';
    const forwardedProto = c.req.header('x-forwarded-proto') ?? '';
    const isHttps =
      forwardedProto.toLowerCase().includes('https') || c.req.url.toLowerCase().startsWith('https://');
    const isCrossOriginNative = Boolean(origin && nativeCorsOrigins.has(origin));
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: isCrossOriginNative && isHttps ? 'None' : 'Strict',
      secure: isHttps,
      path: '/',
      maxAge: SESSION_COOKIE_MAX_AGE_SEC,
    });
  };

  const extractPreferredWorkspaceId = (c: {
    req: { header: (k: string) => string | undefined };
  }): string | null => {
    const h = c.req.header('x-nebulaloom-workspace')?.trim();
    return h || null;
  };

  const requirePrincipal = async (
    c: Parameters<typeof getCookie>[0],
    opts?: { allowMustChangePassword?: boolean }
  ): Promise<Principal> => {
    const token = extractToken(c);
    const preferredWs = extractPreferredWorkspaceId(c);
    const principal = await kernel.resolvePrincipal(token, preferredWs);
    if (!principal) {
      const err = new Error('Unauthorized: please sign in');
      err.name = 'UnauthorizedError';
      throw err;
    }
    if (principal.mustChangePassword && !opts?.allowMustChangePassword) {
      const err = new Error('密码已通过管理员本地恢复通道重置，请先设置新密码后再继续使用');
      err.name = 'PasswordChangeRequiredError';
      throw err;
    }
    return principal;
  };

  const handleError = (c: { json: (body: unknown, status?: number) => Response }, err: unknown) => {
    const e = err instanceof Error ? err : new Error(String(err));
    const status =
      e.name === 'UnauthorizedError'
        ? 401
        : e.name === 'NotFoundError'
          ? 404
          : e.name === 'QuotaExceededError'
          ? 413
          : e.name === 'RateLimitError'
            ? 429
          : e.name === 'PermissionDeniedError' ||
            e.name === 'PasswordChangeRequiredError' ||
            e.name === 'EmailNotVerifiedError' ||
            e.name === 'EgressBlockedError' ||
            e.name === 'DatabaseIsolationError' ||
            e.name === 'AiDlpBlockedError'
          ? 403
          : e.name === 'MissingCapabilitiesError' ||
            e.name === 'PluginCompatibilityError' ||
            e.name === 'ConflictError'
          ? 409
          : 400;
    const extra: Record<string, unknown> = {};
    const missingCaps = (e as unknown as { missingCapabilities?: string[] }).missingCapabilities;
    if (Array.isArray(missingCaps)) extra.missingCapabilities = missingCaps;
    const rolledBack = (e as unknown as { rolledBack?: boolean }).rolledBack;
    if (rolledBack !== undefined) extra.rolledBack = rolledBack;
    const requireTurnstile = (e as unknown as { requireTurnstile?: boolean }).requireTurnstile;
    if (requireTurnstile) extra.requireTurnstile = true;
    const retryAfterSec = (e as unknown as { retryAfterSec?: number }).retryAfterSec;
    if (typeof retryAfterSec === 'number') extra.retryAfterSec = retryAfterSec;
    const conflict = (e as unknown as { conflict?: unknown }).conflict;
    if (conflict !== undefined) extra.conflict = conflict;
    return c.json({ error: e.message, code: e.name, ...extra }, status);
  };

  // ==================== Auth Security & Optional Cloudflare Turnstile ====================
  const VAULT_AUTH_PROTECTION_KEY = 'core.auth_protection.config.v1';

  interface AuthProtectionStoredConfig {
    turnstileEnabled?: boolean;
    turnstileSiteKey?: string;
    turnstileSecretKey?: string;
    turnstileLoginMode?: 'adaptive' | 'always';
    turnstileAdaptiveThreshold?: number;
    turnstileAllowNativeFallback?: boolean;
    loginRateLimitPerMin?: number;
    loginMaxFailures?: number;
    loginLockMinutes?: number;
    updatedAt?: string;
    updatedBy?: string;
  }

  const envTurnstileSiteKey = (options.turnstileSiteKey ?? process.env.NEBULALOOM_TURNSTILE_SITE_KEY ?? '').trim();
  const envTurnstileSecretKey = (options.turnstileSecretKey ?? process.env.NEBULALOOM_TURNSTILE_SECRET_KEY ?? '').trim();
  const rawEnvTurnstileMode = (options.turnstileLoginMode ?? process.env.NEBULALOOM_TURNSTILE_LOGIN_MODE ?? 'adaptive')
    .trim()
    .toLowerCase();
  const envTurnstileLoginMode: 'adaptive' | 'always' =
    rawEnvTurnstileMode === 'always' ? 'always' : 'adaptive';
  const envTurnstileAllowNativeFallback =
    options.turnstileAllowNativeFallback ??
    process.env.NEBULALOOM_TURNSTILE_ALLOW_NATIVE_FALLBACK !== 'false';
  const turnstileVerifyFetch = options.turnstileVerifyFn ?? fetch;

  const envLoginRateLimitPerMin =
    options.loginRateLimitPerMin ?? Number(process.env.NEBULALOOM_LOGIN_RATE_LIMIT ?? 15);
  const envLoginMaxFailures =
    options.loginMaxFailures ?? Number(process.env.NEBULALOOM_LOGIN_MAX_FAILURES ?? 5);
  const envLoginLockMinutes =
    options.loginLockMinutes ?? Number(process.env.NEBULALOOM_LOGIN_LOCK_MINUTES ?? 10);
  const envTurnstileAdaptiveThreshold =
    options.turnstileAdaptiveThreshold ?? Number(process.env.NEBULALOOM_TURNSTILE_ADAPTIVE_THRESHOLD ?? 3);

  let cachedVaultAuthProtection: AuthProtectionStoredConfig | null = null;
  let authProtectionLoadedAt = 0;
  const AUTH_PROTECTION_CACHE_TTL_MS = 15_000;

  const loadVaultAuthProtection = async (force = false): Promise<void> => {
    const now = Date.now();
    if (!force && authProtectionLoadedAt > 0 && now - authProtectionLoadedAt < AUTH_PROTECTION_CACHE_TTL_MS) {
      return;
    }
    try {
      const raw = await kernel.vault.getSecret('core', VAULT_AUTH_PROTECTION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as AuthProtectionStoredConfig;
        cachedVaultAuthProtection = parsed && typeof parsed === 'object' ? parsed : null;
      } else {
        cachedVaultAuthProtection = null;
      }
    } catch {
      // Keep previous cached config on transient read failure
    }
    authProtectionLoadedAt = now;
  };
  await loadVaultAuthProtection(true);

  const maskSecretValue = (secret: string): string | null => {
    const clean = secret.trim();
    if (!clean) return null;
    if (clean.length > 14) {
      return `${clean.slice(0, 8)}...${clean.slice(-4)}`;
    }
    return '••••••••';
  };

  const clampInt = (val: unknown, fallback: number, min: number, max: number): number => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  };

  const getEffectiveAuthProtection = () => {
    const v = cachedVaultAuthProtection;
    const forceDisabledByEnv = process.env.NEBULALOOM_TURNSTILE_FORCE_DISABLE === 'true';
    const siteKey = (
      v?.turnstileSiteKey !== undefined ? v.turnstileSiteKey : envTurnstileSiteKey
    ).trim();
    const secretKey = (
      v?.turnstileSecretKey !== undefined ? v.turnstileSecretKey : envTurnstileSecretKey
    ).trim();
    const configured = Boolean(siteKey && secretKey);
    const desiredEnabled =
      v?.turnstileEnabled !== undefined ? Boolean(v.turnstileEnabled) : configured;
    const turnstileEnabled = !forceDisabledByEnv && desiredEnabled && configured;
    const turnstileLoginMode: 'adaptive' | 'always' =
      v?.turnstileLoginMode === 'always' || v?.turnstileLoginMode === 'adaptive'
        ? v.turnstileLoginMode
        : envTurnstileLoginMode;
    const turnstileAdaptiveThreshold = clampInt(
      v?.turnstileAdaptiveThreshold,
      clampInt(envTurnstileAdaptiveThreshold, 3, 1, 20),
      1,
      20
    );
    const turnstileAllowNativeFallback =
      v?.turnstileAllowNativeFallback !== undefined
        ? Boolean(v.turnstileAllowNativeFallback)
        : envTurnstileAllowNativeFallback;
    const loginRateLimitPerMin = clampInt(
      v?.loginRateLimitPerMin,
      clampInt(envLoginRateLimitPerMin, 15, 0, 600),
      0,
      600
    );
    const loginMaxFailures = clampInt(
      v?.loginMaxFailures,
      clampInt(envLoginMaxFailures, 5, 0, 50),
      0,
      50
    );
    const loginLockMinutes = clampInt(
      v?.loginLockMinutes,
      clampInt(envLoginLockMinutes, 10, 1, 1440),
      1,
      1440
    );
    const source: 'vault' | 'env' | 'default' = v
      ? 'vault'
      : envTurnstileSiteKey && envTurnstileSecretKey
        ? 'env'
        : 'default';
    return {
      turnstileEnabled,
      turnstileConfigured: configured,
      turnstileSiteKey: siteKey,
      turnstileSecretKey: secretKey,
      turnstileLoginMode,
      turnstileAdaptiveThreshold,
      turnstileAllowNativeFallback,
      loginRateLimitPerMin,
      loginMaxFailures,
      loginLockMinutes,
      forceDisabledByEnv,
      source,
      updatedAt: v?.updatedAt ?? null,
      updatedBy: v?.updatedBy ?? null,
    };
  };

  const getTurnstilePublicConfig = () => {
    const eff = getEffectiveAuthProtection();
    return {
      enabled: eff.turnstileEnabled,
      siteKey: eff.turnstileEnabled ? eff.turnstileSiteKey : null,
      loginMode: eff.turnstileLoginMode,
    };
  };

  const getAdminAuthProtectionConfig = () => {
    const eff = getEffectiveAuthProtection();
    return {
      turnstileEnabled: eff.turnstileEnabled,
      turnstileConfigured: eff.turnstileConfigured,
      turnstileSiteKey: eff.turnstileSiteKey,
      hasTurnstileSecret: Boolean(eff.turnstileSecretKey),
      turnstileSecretMasked: maskSecretValue(eff.turnstileSecretKey),
      turnstileLoginMode: eff.turnstileLoginMode,
      turnstileAdaptiveThreshold: eff.turnstileAdaptiveThreshold,
      turnstileAllowNativeFallback: eff.turnstileAllowNativeFallback,
      loginRateLimitPerMin: eff.loginRateLimitPerMin,
      loginMaxFailures: eff.loginMaxFailures,
      loginLockMinutes: eff.loginLockMinutes,
      forceDisabledByEnv: eff.forceDisabledByEnv,
      source: eff.source,
      updatedAt: eff.updatedAt,
      updatedBy: eff.updatedBy,
    };
  };

  const assertServerSuperAdmin = (principal: Principal, actionLabel: string) => {
    if (principal.isServerAdmin === false) {
      const err = new Error(`仅服务器超级管理员可${actionLabel}`);
      err.name = 'PermissionDeniedError';
      throw err;
    }
    kernel.policy.assertAllowed({ principal, requiredPermission: 'core.plugins.manage' });
  };

  const bootedAt = Date.now();
  let wsActiveCountProvider: () => number = () => 0;
  let wsDisconnectUserHook: (userId: string, reason?: string) => void = () => {};
  let wsDisconnectWorkspaceHook: (workspaceId: string, reason?: string) => void = () => {};

  const authProvidersRuntime = registerAuthOAuthAndMailRoutes(app, {
    kernel,
    requirePrincipal,
    assertServerSuperAdmin,
    applySessionCookie,
    handleError,
    oauthFetchFn: options.oauthFetchFn,
    mailFetchFn: options.mailFetchFn,
    customMailSender: options.customMailSender,
  });
  await authProvidersRuntime.loadConfig(true);

  const federationS2s = await registerFederationConnectRoutes(app, {
    extractToken,
    kernel,
    requirePrincipal,
    assertServerSuperAdmin,
    applySessionCookie,
    handleError,
    federationFetchFn: options.federationFetchFn,
  });

  await registerProjectSpaceRoutes(app, {
    kernel,
    modelGateway,
    federationS2s,
    requirePrincipal,
    handleError,
  });

  await registerProjectAiPmRoutes(app, {
    kernel,
    modelGateway,
    requirePrincipal,
    handleError,
  });

  await registerIdentityPortabilityRoutes(app, {
    kernel,
    federationS2s,
    requirePrincipal,
    handleError,
  });

  await registerSiteLifecycleRoutes(app, {
    kernel,
    serverVersion,
    protocolVersion,
    minClientVersion,
    clientUpdateDir,
    upgradeQueueDir: options.upgradeQueueDir,
    bootedAt,
    requirePrincipal,
    assertServerSuperAdmin,
    handleError,
  });

  await registerEnterpriseGovernanceRoutes(app, {
    kernel,
    serverVersion,
    requirePrincipal,
    assertServerSuperAdmin,
    handleError,
  });

  // ==================== Health & Bootstrap ====================

  const serverRegion = (process.env.NEBULALOOM_REGION ?? '').trim() || 'default';

  app.on(['GET','POST'], '/api/admin/server-update/:operation', async (c) => {
    try {
      c.header('Cache-Control','private, no-store');
      const principal=await requirePrincipal(c);
      if (!principal.isServerAdmin && !principal.isLocalSingleUser) return c.json({error:'仅站点管理员可查看'},403);
      assertServerSuperAdmin(principal,'检查站点升级');
      const apply=c.req.method==='POST';
      if(c.req.param('operation')!==(apply?'apply':'check'))return c.json({error:'Not found'},404);
      const metadata=readSiteMetadata(clientUpdateDir);
      if(apply && (!principal.isServerAdmin || principal.isLocalSingleUser ||
          !c.req.header('content-type')?.startsWith('application/json'))) return c.json({error:'需要登录站点管理员账号'},403);
      const body=apply?await c.req.json<{target?:string;confirm?:string}>():{};
      const target=apply?body.target:(c.req.query('target') ?? metadata.mirrorVersion ?? serverVersion);
      if (typeof target!=='string'|| !stableVersion.test(target)) return c.json({error:'请输入稳定版本号'},400);
      const incompatible=kernel.listPlugins().filter(p=>p.status==='enabled' &&
        !satisfiesSemverRange(target,p.manifest.minCoreVersion || '*')).map(p=>p.manifest.id);
      const upgradeAvailable=compareSemver(target,serverVersion)>0;
      const majorChange=target.split('.')[0]!==serverVersion.split('.')[0];
      const approval=approvedUpgrade(options.upgradeQueueDir,serverVersion,target);
      const canApply=Boolean(approval && !approval.queued && principal.isServerAdmin && !principal.isLocalSingleUser &&
        upgradeAvailable && !majorChange && !incompatible.length && metadata.backup?.fresh && metadata.backup.kind==='pg_dump');
      if(apply){
        if(!canApply || !approval || body.confirm!==target)return c.json({error:'升级条件已变化，请重新检查'},409);
        await kernel.audit.record({workspaceId:principal.workspaceId,actorId:principal.id,actorType:'user',
          action:'site.upgrade.request',resource:target,decision:'allow',metadata:{from:serverVersion}});
        try { writeFileSync(approval.path,'ready\n',{flag:'wx',mode:0o600}); }
        catch {return c.json({error:'升级已提交或队列不可写，请重新检查'},409);}
        return c.json({queued:true,target},202);
      }
      return c.json({version:serverVersion,target,...metadata,protocolVersion,minClientVersion,
        upgradeAvailable,majorChange,incompatible,canApply,queued:!!approval?.queued,db:kernel.db.backend.driverName,storage:kernel.storage.driverName});
    } catch (err) { return handleError(c, err); }
  });

  app.get('/api/live', (c) =>
    c.json({
      ok: true,
      live: true,
      version: serverVersion,
      uptimeSec: Math.floor((Date.now() - bootedAt) / 1000),
    })
  );

  app.get('/api/ready', async (c) => {
    const checks: {
      db: { ok: boolean; error?: string };
      storage: { ok: boolean; driver: string; detail?: string; error?: string };
      corePlugins: {
        ok: boolean;
        enabledCount: number;
        requiredPlugins: string[];
        missingPlugins: string[];
      };
      authProvider: {
        ok: boolean;
        expectedMode: 'multi-user' | 'any';
        actualMode: string;
      };
    } = {
      db: { ok: false },
      storage: { ok: false, driver: kernel.storage.driverName },
      corePlugins: { ok: false, enabledCount: 0, requiredPlugins: [], missingPlugins: [] },
      authProvider: { ok: true, expectedMode: 'any', actualMode: kernel.getIdentityProvider().mode },
    };

    try {
      await kernel.db.backend.coreQuery('SELECT 1 AS alive');
      checks.db = { ok: true };
    } catch (err) {
      checks.db = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    try {
      const storageHealth = await kernel.storage.checkHealth();
      checks.storage = storageHealth.ok
        ? { ok: true, driver: storageHealth.driver, detail: storageHealth.detail }
        : {
            ok: false,
            driver: storageHealth.driver,
            error: storageHealth.detail || 'storage_health_check_failed',
          };
    } catch (err) {
      checks.storage = {
        ok: false,
        driver: kernel.storage.driverName,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    const plugins = kernel.listPlugins();
    const enabledSet = new Set(plugins.filter((p) => p.status === 'enabled').map((p) => p.manifest.id));
    const configuredAuthMode = (process.env.NEBULALOOM_AUTH_MODE ?? '').trim().toLowerCase();
    const baselineRequired = ['official.im', 'official.docs', 'official.tasks'].filter((id) =>
      defaultAutoEnable.includes(id)
    );
    const requiredPlugins = [...baselineRequired];
    if (
      (configuredAuthMode === 'team' || defaultAutoEnable.includes('official.auth-org')) &&
      !requiredPlugins.includes('official.auth-org')
    ) {
      requiredPlugins.push('official.auth-org');
    }
    const missingPlugins = requiredPlugins.filter((id) => !enabledSet.has(id));
    checks.corePlugins = {
      ok: missingPlugins.length === 0 && (requiredPlugins.length > 0 ? enabledSet.size > 0 : true),
      enabledCount: enabledSet.size,
      requiredPlugins,
      missingPlugins,
    };

    const requiresMultiUserAuth =
      configuredAuthMode === 'team' || requiredPlugins.includes('official.auth-org');
    const actualAuthMode = kernel.getIdentityProvider().mode;
    checks.authProvider = {
      ok: requiresMultiUserAuth ? actualAuthMode === 'multi-user' : true,
      expectedMode: requiresMultiUserAuth ? 'multi-user' : 'any',
      actualMode: actualAuthMode,
    };

    const ready =
      checks.db.ok && checks.storage.ok && checks.corePlugins.ok && checks.authProvider.ok;
    return c.json(
      {
        ok: ready,
        ready,
        version: serverVersion,
        instanceFingerprint: kernel.instanceFingerprint,
        workerSandboxEnabled: kernel.useWorkerThreadsForUntrusted,
        telemetryEnabled: false,
        checks,
      },
      ready ? 200 : 503
    );
  });

  app.get('/api/health', (c) =>
    c.json({
      ok: true,
      version: serverVersion,
      coreVersion: serverVersion,
      region: serverRegion,
      protocolVersion,
      minClientVersion,
      recommendedClientVersion: getRecommendedClientVersion(),
      clientUpdateBaseUrl,
      clientUpdateCdnBaseUrl,
      clientUpdateMirrorBaseUrl,
      clientUpdateBaseUrls,
      uptimeSec: Math.floor((Date.now() - bootedAt) / 1000),
      authMode: kernel.getIdentityProvider().mode,
      safeMode: kernel.safeMode,
      turnstile: getTurnstilePublicConfig(),
      dbDriver: kernel.db.backend.driverName,
      eventBusDriver: kernel.eventBus.driverName,
      ephemeralDriver: kernel.ephemeral.driverName,
      storageDriver: kernel.storage.driverName,
      workerSandboxEnabled: kernel.useWorkerThreadsForUntrusted,
      telemetryEnabled: false,
      mandatoryCloudDependencies: [],
      offlineCapable: true,
      instanceFingerprint: kernel.instanceFingerprint,
      realtimeLatestSeq: kernel.getRealtimeCursor().latestSeq,
      enabledPlugins: kernel
        .listPlugins()
        .filter((p) => p.status === 'enabled')
        .map((p) => p.manifest.id),
      capabilities: [...kernel.listCapabilities(), 'cap:projects/v1', 'cap:identity-portability/v1', 'cap:project-ai-pm/v1', 'cap:site-lifecycle/v1', 'cap:enterprise-governance/v1'],
    })
  );

  // Global / Multi-Region Cell Discovery directory (for multi-region client routing & latency probing)
  app.get('/api/regions', async (c) => {
    const identity = await kernel.getInstanceIdentity();
    const rawJson = (process.env.NEBULALOOM_REGIONS_JSON ?? '').trim();
    if (rawJson) {
      try {
        const parsed = JSON.parse(rawJson) as Array<Record<string, unknown>>;
        if (Array.isArray(parsed) && parsed.length > 0) {
          return c.json({ ok: true, currentRegion: serverRegion, regions: parsed });
        }
      } catch {
        // fallback to current node
      }
    }
    const domain = identity.publicDomain || 'localhost';
    const baseUrl = domain.startsWith('http') ? domain : `https://${domain}`;
    return c.json({
      ok: true,
      currentRegion: serverRegion,
      regions: [
        {
          id: serverRegion,
          label:
            serverRegion === 'ap-hongkong'
              ? 'Asia Pacific (Hong Kong)'
              : serverRegion === 'default'
                ? 'Primary Region'
                : serverRegion,
          endpoint: baseUrl,
          probeUrl: `${baseUrl}/api/health`,
          federationEnabled: identity.federationEnabled,
          primary: true,
        },
      ],
    });
  });

  // ==================== Federation Discovery (.well-known), S2S Inbox & Instance Identity ====================

  for (const wellKnownPath of [
    '/.well-known/nebulaloom-federation.json',
    '/.well-known/nebulaloom-server',
  ]) {
    app.get(wellKnownPath, async (c) => {
      const doc = await kernel.getWellKnownFederationDocument();
      if (!doc) {
        return c.json({ error: 'Federation is disabled on this instance' }, 404);
      }
      return c.json(doc);
    });
  }

  app.get('/api/federation/v1/users/:username', async (c) => {
    const fedCap = kernel.getCapability<FederationRuntimeCapabilityV1>('cap:federation/v1');
    if (!fedCap || !fedCap.isEnabled()) {
      return c.json({ error: 'Federation is disabled on this instance' }, 404);
    }
    const username = c.req.param('username');
    const user = await fedCap.resolveLocalPublicUser(username);
    if (!user) {
      return c.json({ error: 'User not found' }, 404);
    }
    return c.json({ ok: true, user });
  });

  app.post('/api/federation/v1/inbox', async (c) => {
    const fedCap = kernel.getCapability<FederationRuntimeCapabilityV1>('cap:federation/v1');
    if (!fedCap) {
      return c.json({ error: 'Federation plugin is not enabled' }, 404);
    }
    const rawBody = await c.req.text();
    const headers: Record<string, string | undefined> = {};
    c.req.raw.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    const res = await fedCap.handleInboundInbox({
      rawBody,
      headers,
      path: '/api/federation/v1/inbox',
    });
    return c.json(res.body, res.status as 200 | 400 | 401 | 403 | 404 | 409 | 503);
  });

  app.get('/api/federation/config', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      kernel.policy.assertAllowed({ principal, requiredPermission: 'core.plugins.manage' });
      const identity = await kernel.getInstanceIdentity();
      const fedCap = kernel.getCapability<FederationRuntimeCapabilityV1>('cap:federation/v1');
      const outboxSummary = fedCap
        ? await fedCap.getOutboxSummary()
        : { pending: 0, delivered: 0, dead: 0 };
      return c.json({ ok: true, identity, outboxSummary, pluginActive: Boolean(fedCap) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.put('/api/federation/config', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as {
        publicDomain?: string;
        federationEnabled?: boolean;
        allowlistDomains?: string[];
        denylistDomains?: string[];
      };
      const identity = await kernel.updateInstanceIdentity(body, principal);
      const fedCap = kernel.getCapability<FederationRuntimeCapabilityV1>('cap:federation/v1');
      const outboxSummary = fedCap
        ? await fedCap.getOutboxSummary()
        : { pending: 0, delivered: 0, dead: 0 };
      return c.json({ ok: true, identity, outboxSummary, pluginActive: Boolean(fedCap) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/federation/rotate-key', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const identity = await kernel.rotateInstanceKey(principal);
      return c.json({ ok: true, identity });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/federation/peers', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      kernel.policy.assertAllowed({ principal, requiredPermission: 'core.plugins.manage' });
      const fedCap = kernel.getCapability<FederationRuntimeCapabilityV1>('cap:federation/v1');
      const [capPeers, s2sPeers] = await Promise.all([
        fedCap?.listPeers ? fedCap.listPeers().catch(() => []) : Promise.resolve([]),
        federationS2s.listPinnedPeers ? federationS2s.listPinnedPeers().catch(() => []) : Promise.resolve([]),
      ]);
      const merged = new Map<
        string,
        {
          domain: string;
          instanceFingerprint: string;
          trustStatus: string;
          conflictFingerprint: string | null;
          keyRotationCount: number;
          updatedAt: string;
        }
      >();
      for (const p of capPeers) {
        merged.set(p.domain, {
          domain: p.domain,
          instanceFingerprint: p.instanceFingerprint,
          trustStatus: p.trustStatus,
          conflictFingerprint: p.conflictFingerprint ?? null,
          keyRotationCount: p.keyRotationCount,
          updatedAt: p.fetchedAt,
        });
      }
      for (const p of s2sPeers) {
        const cur = merged.get(p.domain);
        if (!cur || p.trustStatus === 'fingerprint_conflict') {
          merged.set(p.domain, p);
        }
      }
      return c.json({ ok: true, peers: Array.from(merged.values()) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/federation/peers/:domain/retrust', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      kernel.policy.assertAllowed({ principal, requiredPermission: 'core.plugins.manage' });
      const domain = c.req.param('domain');
      const fedCap = kernel.getCapability<FederationRuntimeCapabilityV1>('cap:federation/v1');
      let peer = null;
      if (fedCap?.retrustPeer) {
        peer = await fedCap.retrustPeer(domain, {
          id: principal.id,
          workspaceId: principal.workspaceId,
          displayName: principal.displayName,
        });
      }
      if (federationS2s.retrustPinnedPeer) {
        await federationS2s.retrustPinnedPeer(domain);
      }
      return c.json({ ok: true, peer });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/federation/outbox', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      kernel.policy.assertAllowed({ principal, requiredPermission: 'core.plugins.manage' });
      const fedCap = kernel.getCapability<FederationRuntimeCapabilityV1>('cap:federation/v1');
      if (!fedCap) {
        return c.json({ ok: true, items: [], summary: { pending: 0, delivered: 0, dead: 0 } });
      }
      const limit = Number(c.req.query('limit') ?? 50) || 50;
      const [items, summary] = await Promise.all([
        fedCap.listOutbox(limit),
        fedCap.getOutboxSummary(),
      ]);
      return c.json({ ok: true, items, summary });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/federation/outbox/flush', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      kernel.policy.assertAllowed({ principal, requiredPermission: 'core.plugins.manage' });
      const fedCap = kernel.getCapability<FederationRuntimeCapabilityV1>('cap:federation/v1');
      if (!fedCap) {
        return c.json({ error: 'Federation plugin is not active' }, 404);
      }
      const result = await fedCap.flushOutbox({ ignoreBackoff: true });
      const summary = await fedCap.getOutboxSummary();
      return c.json({ ok: true, result, summary });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/instance/identity', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      kernel.policy.assertAllowed({ principal, requiredPermission: 'core.plugins.manage' });
      const identity = await kernel.getInstanceIdentity();
      return c.json({ ok: true, identity });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.put('/api/instance/identity', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as {
        publicDomain?: string;
        federationEnabled?: boolean;
        allowlistDomains?: string[];
        denylistDomains?: string[];
      };
      const identity = await kernel.updateInstanceIdentity(body, principal);
      return c.json({ ok: true, identity });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== Realtime Sync Engine v2 HTTP Catch-up & Long-Poll ====================

  app.get('/api/events/since', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const afterEventSeq = Math.max(
        0,
        Number.parseInt(c.req.query('afterEventSeq') ?? '0', 10) || 0
      );
      const limit = Math.min(
        500,
        Math.max(1, Number.parseInt(c.req.query('limit') ?? '200', 10) || 200)
      );
      const waitMs = Math.min(
        30_000,
        Math.max(0, Number.parseInt(c.req.query('waitMs') ?? '0', 10) || 0)
      );
      const clientInstanceId = c.req.query('instanceId')?.trim() || undefined;

      // seq=1 is a real event, but ordinary cursor 0 intentionally means "bookmark only".
      // Only opt into authenticated replay for that first wake on the same server instance.
      let result = await kernel.getRealtimeEventsSince({
        replayFirstWake: afterEventSeq === 0 && c.req.query('wakeSeq') === '1' &&
          clientInstanceId === kernel.instanceFingerprint,
        workspaceId: principal.workspaceId,
        userId: principal.id,
        afterEventSeq,
        limit,
      });
      const instanceMismatch = Boolean(
        clientInstanceId && clientInstanceId !== result.instanceId
      );

      // Low-battery instant long-poll for native mobile background service (resolves in <15ms on new event)
      if (
        waitMs > 0 &&
        afterEventSeq > 0 &&
        !instanceMismatch &&
        !result.gap &&
        result.events.length === 0
      ) {
        const abortSignal = c.req.raw.signal;
        if (!abortSignal?.aborted) {
          await new Promise<void>((resolveWait) => {
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              unsub();
              abortSignal?.removeEventListener('abort', finish);
              resolveWait();
            };
            const timer = setTimeout(finish, waitMs);
            const unsub = kernel.onRealtimeEvent((ev) => {
              if (ev.ephemeral) return;
              const isGlobal = ev.workspaceId === GLOBAL_WORKSPACE_ID;
              if (!isGlobal && ev.workspaceId !== principal.workspaceId) return;
              if (isGlobal && (!ev.targetUserIds || !ev.targetUserIds.includes(principal.id))) return;
              if (ev.targetUserIds && !ev.targetUserIds.includes(principal.id)) return;
              finish();
            });
            abortSignal?.addEventListener('abort', finish, { once: true });
            // Double-check race window between initial query and listener registration
            if (kernel.getRealtimeCursor().latestSeq > result.latestSeq) {
              finish();
            }
          });
          if (!abortSignal?.aborted) {
            result = await kernel.getRealtimeEventsSince({
              workspaceId: principal.workspaceId,
              userId: principal.id,
              afterEventSeq,
              limit,
            });
          }
        }
      }

      return c.json({
        ok: true,
        events: instanceMismatch ? [] : result.events,
        latestEventSeq: result.latestSeq,
        earliestEventSeq: result.earliestSeq,
        nextEventSeq: instanceMismatch ? result.latestSeq : result.nextEventSeq,
        gap: instanceMismatch || result.gap,
        reason: instanceMismatch ? 'instance_changed' : result.gap ? 'cursor_gap' : undefined,
        hasMore: instanceMismatch ? false : result.hasMore,
        instanceId: result.instanceId,
        serverTime: Date.now(),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== Mobile Push Gateway & Device Registry (Stage 2) ====================

  const VALID_PUSH_PLATFORMS = new Set<PushPlatform>(['android', 'ios', 'web', 'desktop']);
  const VALID_PUSH_PROVIDERS = new Set<PushProvider>([
    'fcm',
    'apns',
    'apns_voip',
    'unifiedpush',
    'webhook',
    'native_fgs',
    'fcm_play',
  ]);

  const assertPushAdmin = (principal: Principal) => {
    const allowed =
      principal.permissions.includes('*') ||
      principal.permissions.includes('core.plugins.manage') ||
      principal.permissions.includes('org.roles.manage');
    if (!allowed) {
      const err = new Error('需要管理员权限以配置推送网关');
      err.name = 'PermissionDeniedError';
      throw err;
    }
  };

  app.get('/api/push/devices', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const devices = await kernel.pushGateway.listUserDevices(principal.workspaceId, principal.id);
      return c.json({ ok: true, devices });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/push/devices/register', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as {
        platform?: string;
        provider?: string;
        pushToken?: string;
        deviceName?: string;
        appVersion?: string;
      };
      const platform = String(body.platform ?? 'android').toLowerCase() as PushPlatform;
      const provider = String(body.provider ?? 'native_fgs').toLowerCase() as PushProvider;
      if (!VALID_PUSH_PLATFORMS.has(platform)) {
        return c.json({ error: `Unsupported push platform: ${platform}` }, 400);
      }
      if (!VALID_PUSH_PROVIDERS.has(provider) || (provider === 'fcm_play' && platform !== 'android')) {
        return c.json({ error: `Unsupported push provider: ${provider}` }, 400);
      }
      const device = await kernel.pushGateway.registerDevice({
        workspaceId: principal.workspaceId,
        userId: principal.id,
        platform,
        provider,
        pushToken: String(body.pushToken ?? ''),
        deviceName: body.deviceName,
        appVersion: body.appVersion,
      });
      return c.json({ ok: true, device }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/push/devices/unregister', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json().catch(() => ({}))) as {
        deviceId?: string;
        pushToken?: string;
      };
      const removed = await kernel.pushGateway.unregisterDevice({
        workspaceId: principal.workspaceId,
        userId: principal.id,
        deviceId: body.deviceId,
        pushToken: body.pushToken,
      });
      return c.json({ ok: true, removed });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/push/config', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      assertPushAdmin(principal);
      return c.json({ ok: true, config: kernel.pushGateway.getPublicConfig() });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.put('/api/push/config', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      assertPushAdmin(principal);
      const body = (await c.req.json()) as PushGatewayConfigPatch;
      const config = await kernel.pushGateway.updateConfig(body);
      return c.json({ ok: true, config });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/push/test', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json().catch(() => ({}))) as {
        userId?: string;
        title?: string;
        body?: string;
      };
      let targetUserId = principal.id;
      if (body.userId && body.userId !== principal.id) {
        assertPushAdmin(principal);
        targetUserId = body.userId;
      }
      const res = await kernel.pushGateway.sendTestPush({
        workspaceId: principal.workspaceId,
        userId: targetUserId,
        title: body.title,
        body: body.body,
      });
      return c.json({ ok: true, ...res });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== OpenClaw Channel Bot API (cap:openclaw/v1) ====================

  const extractOpenClawToken = (c: {
    req: { header: (k: string) => string | undefined; query: (k: string) => string | undefined };
  }): string | null => {
    const authHeader = c.req.header('authorization');
    if (authHeader?.toLowerCase().startsWith('bearer ')) {
      return authHeader.slice(7).trim();
    }
    return c.req.header('x-openclaw-token')?.trim() || c.req.query('token')?.trim() || null;
  };

  const verifyOpenClawHttpToken = async (
    cap: OpenClawChannelCapabilityV1,
    c: {
      req: { header: (k: string) => string | undefined; query: (k: string) => string | undefined };
    },
    recordFailure = false
  ) => {
    const token = extractOpenClawToken(c) ?? '';
    const botIdHint =
      c.req.header('x-openclaw-bot-id')?.trim() || c.req.query('botId')?.trim() || null;
    if (cap.verifyBotToken) {
      return cap.verifyBotToken(token, { botIdHint, recordFailure });
    }
    const bot = token ? await cap.authenticateBotToken(token) : null;
    if (bot) return { ok: true as const, bot };
    return {
      ok: false as const,
      status: 401 as const,
      code: (token ? 'invalid_token' : 'missing_token') as 'invalid_token' | 'missing_token',
      message: token ? 'Invalid or disabled OpenClaw bot token' : 'Missing OpenClaw bot token',
    };
  };

  /** Preflight probe so OpenClaw channel clients can inspect auth status & exact failure code before WS upgrade */
  app.get('/api/openclaw/v1/preflight', async (c) => {
    const cap = kernel.getCapability<OpenClawChannelCapabilityV1>('cap:openclaw/v1');
    if (!cap) {
      return c.json(
        { ok: false, code: 'plugin_disabled', error: 'official.openclaw 插件未启用' },
        503
      );
    }
    const verified = await verifyOpenClawHttpToken(cap, c, true);
    if (!verified.ok) {
      return c.json(
        {
          ok: false,
          code: verified.code,
          error: verified.message,
          ...(verified.botId ? { botId: verified.botId, botName: verified.botName } : {}),
        },
        verified.status
      );
    }
    return c.json({
      ok: true,
      code: 'ok',
      bot: verified.bot,
      serverVersion,
      wsPath: '/ws/openclaw',
    });
  });

  app.get('/api/openclaw/v1/bot/me', async (c) => {
    const cap = kernel.getCapability<OpenClawChannelCapabilityV1>('cap:openclaw/v1');
    if (!cap) {
      return c.json({ ok: false, code: 'plugin_disabled', error: 'official.openclaw 插件未启用' }, 503);
    }
    const verified = await verifyOpenClawHttpToken(cap, c, true);
    if (!verified.ok) {
      return c.json({ ok: false, code: verified.code, error: verified.message }, verified.status);
    }
    const channels = await cap.listBotChannels(verified.bot.id);
    return c.json({ ok: true, bot: verified.bot, channels });
  });

  app.get('/api/openclaw/v1/channels', async (c) => {
    const cap = kernel.getCapability<OpenClawChannelCapabilityV1>('cap:openclaw/v1');
    if (!cap) {
      return c.json({ ok: false, code: 'plugin_disabled', error: 'official.openclaw 插件未启用' }, 503);
    }
    const verified = await verifyOpenClawHttpToken(cap, c, false);
    if (!verified.ok) {
      return c.json({ ok: false, code: verified.code, error: verified.message }, verified.status);
    }
    const channels = await cap.listBotChannels(verified.bot.id);
    return c.json({ ok: true, channels });
  });

  app.post('/api/openclaw/v1/channels/direct', async (c) => {
    try {
      const cap = kernel.getCapability<OpenClawChannelCapabilityV1>('cap:openclaw/v1');
      if (!cap) {
        return c.json({ ok: false, code: 'plugin_disabled', error: 'official.openclaw 插件未启用' }, 503);
      }
      const verified = await verifyOpenClawHttpToken(cap, c, false);
      if (!verified.ok) {
        return c.json({ ok: false, code: verified.code, error: verified.message }, verified.status);
      }
      const body = (await c.req.json()) as { targetUserId?: string; username?: string };
      const target = String(body.targetUserId ?? body.username ?? '').trim();
      if (!target) return c.json({ error: 'targetUserId or username is required' }, 400);
      const channel = await cap.openDirectWithUser(verified.bot.id, target);
      return c.json({ ok: true, channel });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post('/api/openclaw/v1/status', async (c) => {
    try {
      const cap = kernel.getCapability<OpenClawChannelCapabilityV1>('cap:openclaw/v1');
      if (!cap) {
        return c.json({ ok: false, code: 'plugin_disabled', error: 'official.openclaw 插件未启用' }, 503);
      }
      const verified = await verifyOpenClawHttpToken(cap, c, false);
      if (!verified.ok) {
        return c.json({ ok: false, code: verified.code, error: verified.message }, verified.status);
      }
      const body = (await c.req.json()) as {
        channelId: string;
        status: 'thinking' | 'processing' | 'done' | 'idle' | 'error';
        detail?: string;
      };
      await cap.reportBotStatus?.(verified.bot.id, body);
      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/openclaw/v1/files', async (c) => {
    try {
      const cap = kernel.getCapability<OpenClawChannelCapabilityV1>('cap:openclaw/v1');
      if (!cap) {
        return c.json({ ok: false, code: 'plugin_disabled', error: 'official.openclaw 插件未启用' }, 503);
      }
      const verified = await verifyOpenClawHttpToken(cap, c, false);
      if (!verified.ok) {
        return c.json({ ok: false, code: verified.code, error: verified.message }, verified.status);
      }

      const contentType = (c.req.header('content-type') ?? '').toLowerCase();
      let filename = '';
      let mimeType = 'application/octet-stream';
      let data: Buffer;

      if (contentType.includes('multipart/form-data')) {
        const form = await c.req.formData();
        const filePart = form.get('file');
        if (!filePart || typeof filePart === 'string') {
          return c.json({ ok: false, error: 'multipart 表单缺少 file 文件字段' }, 400);
        }
        const explicitName = form.get('filename');
        const explicitMime = form.get('mimeType');
        filename =
          (typeof explicitName === 'string' && explicitName.trim()) ||
          filePart.name ||
          'attachment';
        mimeType =
          (typeof explicitMime === 'string' && explicitMime.trim()) ||
          filePart.type ||
          'application/octet-stream';
        data = Buffer.from(await filePart.arrayBuffer());
      } else {
        const body = (await c.req.json()) as {
          filename?: string;
          mimeType?: string;
          dataBase64?: string;
        };
        filename = String(body.filename ?? '').trim();
        let rawBase64 = String(body.dataBase64 ?? '').trim();
        const dataUriMatch = rawBase64.match(/^data:([^;]+);base64,(.+)$/s);
        if (dataUriMatch) {
          if (!body.mimeType) mimeType = dataUriMatch[1]!;
          rawBase64 = dataUriMatch[2]!;
        }
        if (body.mimeType?.trim()) mimeType = body.mimeType.trim();
        if (!filename || !rawBase64) {
          return c.json({ ok: false, error: 'filename 与 dataBase64 不能为空' }, 400);
        }
        data = Buffer.from(rawBase64, 'base64');
      }

      const botPrincipal = {
        id: verified.bot.id,
        type: 'bot' as const,
        workspaceId: verified.bot.workspaceId,
        username: verified.bot.handle,
        displayName: verified.bot.name,
        roles: ['bot'],
        permissions: [],
      };
      const meta = await kernel.storage.putObject({
        filename,
        mimeType,
        data,
        principal: botPrincipal,
      });
      await kernel.audit.record({
        workspaceId: verified.bot.workspaceId,
        actorId: verified.bot.id,
        actorType: 'bot',
        action: 'openclaw.file.upload',
        resource: meta.id,
        decision: 'allow',
        metadata: { filename: meta.filename, mimeType: meta.mimeType, sizeBytes: meta.sizeBytes },
      });

      const lowerMime = meta.mimeType.toLowerCase();
      const lowerExt = meta.filename.toLowerCase().split('.').pop() ?? '';
      const kind =
        lowerMime.startsWith('image/') ||
        ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'heic'].includes(lowerExt)
          ? 'image'
          : lowerMime.startsWith('video/') || ['mp4', 'webm', 'mov', 'mkv', 'm4v'].includes(lowerExt)
            ? 'video'
            : lowerMime.startsWith('audio/') ||
                ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus'].includes(lowerExt)
              ? 'audio'
              : lowerMime === 'application/pdf' || lowerExt === 'pdf'
                ? 'pdf'
                : 'file';

      return c.json(
        {
          ok: true,
          file: {
            id: meta.id,
            filename: meta.filename,
            mimeType: meta.mimeType,
            sizeBytes: meta.sizeBytes,
            url: `/api/storage/files/${meta.id}`,
            signedPath: meta.signedPath,
            kind,
          },
        },
        201
      );
    } catch (err) {
      const e = err as Error & { statusCode?: number };
      const code =
        typeof e.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 600
          ? e.statusCode
          : 400;
      return c.json({ ok: false, error: e.message || String(err) }, code as 400);
    }
  });

  app.post('/api/openclaw/v1/messages', async (c) => {
    try {
      const cap = kernel.getCapability<OpenClawChannelCapabilityV1>('cap:openclaw/v1');
      if (!cap) {
        return c.json({ ok: false, code: 'plugin_disabled', error: 'official.openclaw 插件未启用' }, 503);
      }
      const verified = await verifyOpenClawHttpToken(cap, c, false);
      if (!verified.ok) {
        return c.json({ ok: false, code: verified.code, error: verified.message }, verified.status);
      }
      const body = (await c.req.json()) as {
        channelId: string;
        text?: string;
        card?: Parameters<OpenClawChannelCapabilityV1['sendBotMessage']>[1]['card'];
        attachments?: Parameters<OpenClawChannelCapabilityV1['sendBotMessage']>[1]['attachments'];
        replyToId?: string;
      };
      const sent = await cap.sendBotMessage(verified.bot.id, {
        channelId: body.channelId,
        text: body.text,
        card: body.card,
        attachments: body.attachments,
        replyToId: body.replyToId,
      });
      return c.json(sent, 201);
    } catch (err) {
      const e = err as Error & { statusCode?: number };
      const code =
        typeof e.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 600
          ? e.statusCode
          : 400;
      return c.json({ error: e.message || String(err) }, code as 400);
    }
  });

  // ==================== Public Shared Document Read-Only Endpoint ====================

  app.get('/api/docs/public/:token', async (c) => {
    c.header('Cache-Control', 'private, no-store');
    try {
      const cap = kernel.getCapability<{
        getPublicSharedDoc?: (token: string) => Promise<Record<string, unknown> | null>;
      }>('cap:docs/v1');
      if (!cap?.getPublicSharedDoc) {
        return c.json({ error: '知识库插件未启用' }, 503);
      }
      const token = c.req.param('token');
      const doc = await cap.getPublicSharedDoc(token);
      if (!doc) {
        return c.json({ error: '公开分享链接无效、已重置或已关闭' }, 404);
      }
      return c.json({ doc });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== Public Web Meeting Guest Join Endpoints (/meet/:token) ====================

  type PublicMeetingCapability = {
    providerId?: string;
    getPublicMeetingInfo?: (token: string) => Promise<Record<string, unknown> | null>;
    joinPublicMeeting?: (
      token: string,
      input: Record<string, unknown>
    ) => Promise<Record<string, unknown>>;
    heartbeatPublicMeeting?: (
      token: string,
      input: Record<string, unknown>
    ) => Promise<Record<string, unknown>>;
    updatePublicMediaState?: (
      token: string,
      input: Record<string, unknown>
    ) => Promise<Record<string, unknown>>;
    leavePublicMeeting?: (
      token: string,
      input: Record<string, unknown>
    ) => Promise<Record<string, unknown>>;
    sendPublicSignal?: (
      token: string,
      input: Record<string, unknown>
    ) => Promise<Record<string, unknown>>;
    drainPublicSignals?: (
      token: string,
      input: Record<string, unknown>
    ) => Promise<Record<string, unknown>>;
    reportPublicNetworkQuality?: (
      token: string,
      input: Record<string, unknown>
    ) => Promise<Record<string, unknown>>;
  };

  const getPublicMeetingCapabilitiesForToken = (token: string): PublicMeetingCapability[] => {
    const clean = String(token ?? '').trim();
    const order: Array<'official.rtc-p2p' | 'official.rtc-tytalk'> = clean.startsWith('p2p_')
      ? ['official.rtc-p2p', 'official.rtc-tytalk']
      : ['official.rtc-tytalk', 'official.rtc-p2p'];
    const caps: PublicMeetingCapability[] = [];
    for (const providerId of order) {
      const cap = kernel.getCapabilityByProvider<PublicMeetingCapability>('cap:rtc/v1', providerId);
      if (cap) caps.push(cap);
    }
    return caps;
  };

  const resolvePublicMeetingCapabilityForToken = async (
    token: string
  ): Promise<PublicMeetingCapability | null> => {
    const caps = getPublicMeetingCapabilitiesForToken(token);
    if (caps.length <= 1) return caps[0] ?? null;
    // Fast path: p2p_ prefix belongs exclusively to official.rtc-p2p
    if (String(token ?? '').trim().startsWith('p2p_')) {
      return caps[0] ?? null;
    }
    for (const cap of caps) {
      if (cap.getPublicMeetingInfo) {
        const hit = await cap.getPublicMeetingInfo(token);
        if (hit) return cap;
      }
    }
    return caps[0] ?? null;
  };

  app.get('/api/meet/public/:token', async (c) => {
    try {
      const token = c.req.param('token');
      const caps = getPublicMeetingCapabilitiesForToken(token);
      if (caps.length === 0) {
        return c.json({ error: '音视频会议插件未启用' }, 503);
      }
      for (const cap of caps) {
        if (!cap.getPublicMeetingInfo) continue;
        const meeting = await cap.getPublicMeetingInfo(token);
        if (meeting) {
          return c.json({
            meeting: {
              providerPluginId: cap.providerId || 'official.rtc-tytalk',
              ...meeting,
            },
          });
        }
      }
      return c.json({ error: '会议分享链接无效或已重置' }, 404);
    } catch (err) {
      const e = err as Error & { statusCode?: number };
      if (typeof e.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 600) {
        return c.json({ error: e.message }, e.statusCode as 400);
      }
      return handleError(c, err);
    }
  });

  app.post('/api/meet/public/:token/join', async (c) => {
    try {
      const token = c.req.param('token');
      const cap = await resolvePublicMeetingCapabilityForToken(token);
      if (!cap?.joinPublicMeeting) {
        return c.json({ error: '音视频会议插件未启用' }, 503);
      }
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const result = await cap.joinPublicMeeting(token, body);
      return c.json({
        providerPluginId: cap.providerId || 'official.rtc-tytalk',
        ...result,
      });
    } catch (err) {
      const e = err as Error & { statusCode?: number };
      if (typeof e.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 600) {
        return c.json({ error: e.message }, e.statusCode as 400);
      }
      return handleError(c, err);
    }
  });

  app.post('/api/meet/public/:token/heartbeat', async (c) => {
    try {
      const token = c.req.param('token');
      const cap = await resolvePublicMeetingCapabilityForToken(token);
      if (!cap?.heartbeatPublicMeeting) {
        return c.json({ error: '音视频会议插件未启用' }, 503);
      }
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const result = await cap.heartbeatPublicMeeting(token, body);
      return c.json(result);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/meet/public/:token/media-state', async (c) => {
    try {
      const token = c.req.param('token');
      const cap = await resolvePublicMeetingCapabilityForToken(token);
      if (!cap?.updatePublicMediaState) {
        return c.json({ error: '音视频会议插件未启用' }, 503);
      }
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const result = await cap.updatePublicMediaState(token, body);
      return c.json(result);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/meet/public/:token/leave', async (c) => {
    try {
      const token = c.req.param('token');
      const cap = await resolvePublicMeetingCapabilityForToken(token);
      if (!cap?.leavePublicMeeting) {
        return c.json({ error: '音视频会议插件未启用' }, 503);
      }
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const result = await cap.leavePublicMeeting(token, body);
      return c.json(result);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/meet/public/:token/signal', async (c) => {
    try {
      const token = c.req.param('token');
      const cap = await resolvePublicMeetingCapabilityForToken(token);
      if (!cap?.sendPublicSignal) {
        return c.json({ error: '当前会议不支持公开 WebRTC 信令' }, 503);
      }
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const result = await cap.sendPublicSignal(token, body);
      return c.json(result);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/meet/public/:token/drain-signals', async (c) => {
    try {
      const token = c.req.param('token');
      const cap = await resolvePublicMeetingCapabilityForToken(token);
      if (!cap?.drainPublicSignals) {
        return c.json({ error: '当前会议不支持公开 WebRTC 信令' }, 503);
      }
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const result = await cap.drainPublicSignals(token, body);
      return c.json(result);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/meet/public/:token/network-quality', async (c) => {
    try {
      const token = c.req.param('token');
      const cap = await resolvePublicMeetingCapabilityForToken(token);
      if (!cap?.reportPublicNetworkQuality) {
        return c.json({ ok: true });
      }
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const result = await cap.reportPublicNetworkQuality(token, body);
      return c.json(result);
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== Inbound Group Bot Webhook Gateway ====================

  app.post('/api/webhooks/in/:token', async (c) => {
    try {
      const cap = kernel.getCapability<IntegrationsCapabilityV1>('cap:integrations/v1');
      if (!cap) {
        return c.json({ error: 'official.integrations 插件未启用' }, 503);
      }
      const rawBody = await c.req.text();
      if (Buffer.byteLength(rawBody, 'utf8') > 512 * 1024) {
        return c.json({ error: 'Webhook payload exceeds 512KB limit' }, 413);
      }
      let parsedBody: Record<string, unknown> = {};
      if (rawBody.trim()) {
        try {
          parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
        } catch {
          return c.json({ error: 'Webhook body must be valid JSON' }, 400);
        }
      }
      const result = await cap.handleInboundWebhook({
        token: c.req.param('token'),
        rawBody,
        body: parsedBody,
        signatureHeader: c.req.header('x-nebulaloom-signature-256'),
        timestampHeader: c.req.header('x-nebulaloom-timestamp'),
      });
      return c.json(result);
    } catch (err) {
      const e = err as Error & { statusCode?: number };
      const code =
        typeof e.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 600
          ? e.statusCode
          : 400;
      return c.json({ error: e.message || String(err) }, code as 400);
    }
  });

  // ==================== Automation Inbound Webhook Trigger ====================

  app.post('/api/automation/hooks/:token', async (c) => {
    try {
      const cap = kernel.getCapability<AutomationCapabilityV1>('cap:automation/v1');
      if (!cap) {
        return c.json({ error: 'official.automation 插件未启用' }, 503);
      }
      const rawBody = await c.req.text();
      if (Buffer.byteLength(rawBody, 'utf8') > 512 * 1024) {
        return c.json({ error: 'Webhook payload exceeds 512KB limit' }, 413);
      }
      let parsedBody: Record<string, unknown> = {};
      if (rawBody.trim()) {
        try {
          parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
        } catch {
          return c.json({ error: 'Webhook body must be valid JSON' }, 400);
        }
      }
      const result = await cap.handleWebhookTrigger({
        token: c.req.param('token'),
        rawBody,
        body: parsedBody,
        signatureHeader: c.req.header('x-nebulaloom-signature-256'),
        timestampHeader: c.req.header('x-nebulaloom-timestamp'),
      });
      return c.json(result);
    } catch (err) {
      const e = err as Error & { statusCode?: number };
      const code =
        typeof e.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 600
          ? e.statusCode
          : 400;
      return c.json({ error: e.message || String(err) }, code as 400);
    }
  });

  // ==================== Global ACL Search (Cmd+K) ====================

  app.get('/api/search', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const q = c.req.query('q') ?? '';
      const limit = Number(c.req.query('limit') ?? 20);
      const results = await kernel.search.search(q, principal, limit);
      return c.json({ query: q, results });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== Global AI Workspace Copilot (Cross-Plugin RAG) ====================

  app.post('/api/copilot/ask', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as {
        question?: string;
        modelId?: string;
        scope?: string;
      };
      const question = String(body.question ?? '').trim();
      if (!question) {
        return c.json({ error: '请输入你想询问的问题' }, 400);
      }

      // Extract clean retrieval terms for both Chinese & English natural-language queries
      const candidateTerms = new Set<string>();
      candidateTerms.add(question);
      const tokens = question
        .replace(/[？?！!。，,、；;：:()（）【】[\]「」"'`]/g, ' ')
        .split(/\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2);
      for (const tok of tokens.slice(0, 4)) candidateTerms.add(tok);
      const domainKeywords = question.match(
        /多维表|表格|会议|纪要|待办|任务|日程|邮件|文档|审批|项目|预算|客户|OKR|风险|决议|插件|上线|进度/g
      );
      for (const kw of (domainKeywords ?? []).slice(0, 4)) candidateTerms.add(kw);

      const merged = new Map<
        string,
        { id: string; pluginId: string; entityType: string; title: string; snippet: string; route: string }
      >();
      for (const term of Array.from(candidateTerms).slice(0, 5)) {
        const hits = await kernel.search.search(term, principal, 10);
        for (const h of hits) {
          const key = `${h.pluginId}:${h.id}`;
          if (!merged.has(key)) {
            merged.set(key, {
              id: h.id,
              pluginId: h.pluginId,
              entityType: h.entityType,
              title: h.title,
              snippet: h.snippet ?? '',
              route: h.route,
            });
          }
          if (merged.size >= 10) break;
        }
        if (merged.size >= 10) break;
      }

      if (merged.size === 0) {
        const recent = await kernel.search.search('', principal, 8);
        for (const h of recent) {
          const key = `${h.pluginId}:${h.id}`;
          if (!merged.has(key)) {
            merged.set(key, {
              id: h.id,
              pluginId: h.pluginId,
              entityType: h.entityType,
              title: h.title,
              snippet: h.snippet ?? '',
              route: h.route,
            });
          }
        }
      }

      const citations = Array.from(merged.values()).map((item, idx) => ({
        index: idx + 1,
        ...item,
      }));

      const contextBlock =
        citations.length > 0
          ? citations
              .map(
                (item) =>
                  `[${item.index}] (${item.pluginId} / ${item.entityType}) ${item.title}\n摘要: ${item.snippet || '（无摘要）'}`
              )
              .join('\n\n')
          : '（当前工作区暂未检索到直接匹配的公开记录）';

      const pickedModel = modelGateway.getModel(body.modelId);
      let answer = '';
      if (pickedModel.provider !== 'mock-demo') {
        try {
          const completion = await aiGatewayCap.completeText({
            modelId: pickedModel.id,
            systemPrompt:
              '你是 NebulaLoom 全局企业知识助手 Copilot。仅根据下方带有权限校验的组织检索资料回答用户问题，并在结论中用 [1]、[2] 标注引用来源；如果资料不足请明确说明。回答简洁、结构化、可直接落地。',
            userPrompt: `用户问题：${question}\n\n检索到的组织上下文（已严格过滤当前用户权限）：\n${contextBlock}`,
            maxTokens: 900,
          });
          answer = (completion.text ?? '').trim();
        } catch {
          // Fall back to structured local RAG summary below
        }
      }

      if (!answer) {
        if (citations.length === 0) {
          answer = `我已在当前团队的文档、多维表格、会议纪要、待办、日程、邮件与消息中执行了权限内检索，暂未找到与「${question}」直接匹配的内容。你可以尝试换一个关键词，或点击下方快捷按钮直接新建任务或文档。`;
        } else {
          answer = [
            `根据你当前权限范围内检索到的 **${citations.length} 条**组织资料，关于「${question}」的要点整理如下：`,
            '',
            ...citations.slice(0, 6).map(
              (c) => `- **[${c.index}] ${c.title}**：${c.snippet ? c.snippet.slice(0, 120) : '点击下方引用卡片查看详情'}`
            ),
            '',
            pickedModel.provider === 'mock-demo'
              ? '> 提示：当前使用内置本地检索引擎。在「AI 模型网关」配置 DeepSeek / OpenAI 兼容模型后，可自动生成更深度的跨源综合推理回答。'
              : '',
          ]
            .filter(Boolean)
            .join('\n');
        }
      }

      await kernel.audit.record({
        workspaceId: principal.workspaceId,
        actorId: principal.id,
        actorType: principal.type,
        action: 'copilot.ask',
        resource: 'global_copilot',
        decision: 'allow',
        metadata: { questionLength: question.length, citationCount: citations.length, modelId: pickedModel.id },
      });

      return c.json({
        question,
        answer,
        citations,
        modelUsed: { id: pickedModel.id, name: pickedModel.name, provider: pickedModel.provider },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== Unified Signed Object Storage (cap:storage/v1) ====================

  app.get('/api/storage/quota', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const quota = await kernel.storage.getWorkspaceStorageUsage(principal.workspaceId);
      return c.json({ quota });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/storage/files', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const files = await kernel.storage.listObjects(principal.workspaceId, 50, principal.id);
      return c.json({ files });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/storage/upload', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const contentType = (c.req.header('content-type') ?? '').toLowerCase();
      let filename = '';
      let mimeType: string | undefined;
      let data: Buffer;
      let accessScope: 'workspace' | 'private' = 'workspace';

      if (contentType.includes('multipart/form-data')) {
        const form = await c.req.formData();
        const filePart = form.get('file');
        if (!filePart || typeof filePart === 'string') {
          return c.json({ error: 'multipart 表单缺少 file 文件字段' }, 400);
        }
        const explicitName = form.get('filename');
        const explicitMime = form.get('mimeType');
        const explicitScope = form.get('accessScope');
        filename =
          (typeof explicitName === 'string' && explicitName.trim()) ||
          filePart.name ||
          'attachment';
        mimeType =
          (typeof explicitMime === 'string' && explicitMime.trim()) ||
          filePart.type ||
          'application/octet-stream';
        data = Buffer.from(await filePart.arrayBuffer());
        if (explicitScope === 'private') {
          accessScope = 'private';
        }
      } else {
        const body = (await c.req.json()) as {
          filename: string;
          mimeType?: string;
          dataBase64: string;
          accessScope?: 'workspace' | 'private';
        };
        if (!body.filename || !body.dataBase64) {
          return c.json({ error: 'filename 与 dataBase64 不能为空' }, 400);
        }
        filename = body.filename;
        mimeType = body.mimeType;
        data = Buffer.from(body.dataBase64, 'base64');
        if (body.accessScope === 'private') {
          accessScope = 'private';
        }
      }

      const meta = await kernel.storage.putObject({
        filename,
        mimeType,
        data,
        principal,
        accessScope,
      });
      await kernel.audit.record({
        workspaceId: principal.workspaceId,
        actorId: principal.id,
        actorType: principal.type,
        action: 'storage.upload',
        resource: meta.id,
        decision: 'allow',
        metadata: { filename: meta.filename, sizeBytes: meta.sizeBytes },
      });
      return c.json({ file: meta }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  const canReadStorageBlob = (
    p: { id: string; workspaceId: string; permissions: string[] },
    m: { workspaceId: string; uploadedBy?: string | null; accessScope?: 'workspace' | 'private' }
  ): boolean => {
    if (p.workspaceId !== m.workspaceId) return false;
    if (m.accessScope === 'private') {
      return (Boolean(m.uploadedBy) && p.id === m.uploadedBy) || p.permissions.includes('*');
    }
    return true;
  };

  app.post('/api/storage/files/:id/refresh-url', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const id = c.req.param('id');
      const meta = await kernel.storage.getObjectMeta(id);
      if (!meta) return c.json({ error: 'File not found' }, 404);
      let authorized = canReadStorageBlob(principal, meta);
      if (!authorized) {
        const token = extractToken(c);
        if (token) {
          const targetPrincipal = await kernel.resolvePrincipal(token, meta.workspaceId);
          if (targetPrincipal && canReadStorageBlob(targetPrincipal, meta)) {
            authorized = true;
          }
        }
      }
      if (!authorized) {
        return c.json({ error: 'Forbidden' }, 403);
      }
      const sig = kernel.storage.signDownloadToken(meta.id);
      return c.json({
        ok: true,
        fileId: meta.id,
        url: `/api/storage/files/${encodeURIComponent(meta.id)}?sig=${encodeURIComponent(sig)}`,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/storage/files/:id', async (c) => {
    const id = c.req.param('id');
    const sig = c.req.query('sig') ?? '';
    const meta = await kernel.storage.getObjectMeta(id);

    // Authorize via valid non-expired HMAC signature OR authenticated member session of the same workspace
    // OR an active OpenClaw Bot Token belonging to the same workspace (strict workspace isolation).
    let authorized = Boolean(sig && kernel.storage.verifyDownloadToken(id, sig));
    if (!authorized && meta) {
      const token = extractToken(c) ?? c.req.query('token')?.trim() ?? null;
      const preferredWs = extractPreferredWorkspaceId(c);
      const principal = token
        ? await kernel.resolvePrincipal(token, preferredWs ?? meta.workspaceId)
        : null;
      if (principal && canReadStorageBlob(principal, meta)) {
        authorized = true;
      } else if (token && preferredWs && preferredWs !== meta.workspaceId) {
        // User may have switched active workspace while viewing a link from another workspace they belong to
        const targetPrincipal = await kernel.resolvePrincipal(token, meta.workspaceId);
        if (targetPrincipal && canReadStorageBlob(targetPrincipal, meta)) {
          authorized = true;
        }
      }
      if (!authorized && meta.accessScope !== 'private') {
        const cap = kernel.getCapability<OpenClawChannelCapabilityV1>('cap:openclaw/v1');
        const botToken =
          extractOpenClawToken(c) ??
          c.req.query('botToken')?.trim() ??
          (token && token.startsWith('ocl_') ? token : null);
        if (cap && botToken) {
          const verifiedBot = cap.verifyBotToken
            ? await cap.verifyBotToken(botToken, { recordFailure: false })
            : await cap.authenticateBotToken(botToken).then((b) =>
                b ? ({ ok: true as const, bot: b }) : ({ ok: false as const })
              );
          if (verifiedBot.ok && verifiedBot.bot.workspaceId === meta.workspaceId) {
            authorized = true;
          }
        }
      }
    }

    if (!authorized) {
      return c.json({ error: 'Invalid or expired HMAC download signature' }, 403);
    }

    if (!meta) return c.json({ error: 'File not found' }, 404);

    // Optional direct S3/COS/R2 presigned redirect to offload large file egress off app servers
    if (c.req.query('proxy') !== '1') {
      const directUrl = await kernel.storage.getDirectDownloadUrl(meta.id, 300);
      if (directUrl) {
        return c.redirect(directUrl, 302);
      }
    }

    const asciiFallback = meta.filename.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '') || 'file';
    const total = meta.sizeBytes;
    const baseHeaders: Record<string, string> = {
      'Content-Type': meta.mimeType,
      'Content-Disposition': `inline; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(meta.filename)}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
    };

    const rangeHeader = c.req.header('range');
    if (rangeHeader && rangeHeader.startsWith('bytes=') && total > 0) {
      const [startStr, endStr] = rangeHeader.replace(/^bytes=/, '').split('-');
      let start = 0;
      let end = total - 1;
      if (!startStr && endStr) {
        const suffixLen = Number(endStr);
        if (Number.isFinite(suffixLen) && suffixLen > 0) {
          start = Math.max(0, total - suffixLen);
          end = total - 1;
        }
      } else {
        start = startStr ? Math.max(0, Number(startStr)) : 0;
        end = endStr ? Math.min(total - 1, Number(endStr)) : total - 1;
      }
      if (Number.isFinite(start) && Number.isFinite(end) && start <= end && start < total) {
        const rangeObj = await kernel.storage.getObjectRange(id, start, end);
        if (!rangeObj) return c.json({ error: 'File not found' }, 404);
        return new Response(new Uint8Array(rangeObj.chunk), {
          status: 206,
          headers: {
            ...baseHeaders,
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Content-Length': String(rangeObj.chunk.byteLength),
          },
        });
      }
    }

    const obj = await kernel.storage.getObject(id);
    if (!obj) return c.json({ error: 'File not found' }, 404);
    return new Response(new Uint8Array(obj.data), {
      headers: {
        ...baseHeaders,
        'Content-Length': String(obj.data.byteLength),
      },
    });
  });

  app.get('/api/bootstrap', async (c) => {
    try {
      await loadVaultAuthProtection();
      await authProvidersRuntime.loadConfig();
      const token = extractToken(c);
      const preferredWs = extractPreferredWorkspaceId(c);
      const principal = await kernel.resolvePrincipal(token, preferredWs);
      // Sliding cookie refresh on valid session (also migrates legacy openloom_session -> nebulaloom_session)
      if (principal && token) {
        applySessionCookie(c, token);
      }
      const bootstrap = await kernel.getUiBootstrap(principal);
      const installedIds = new Set(bootstrap.plugins.map((p) => p.manifest.id));
      const idpForBoot = kernel.getIdentityProvider();
      const [federatedJoinedOrgs, instIdentity] = await Promise.all([
        principal && idpForBoot.listFederatedJoinedOrgs
          ? idpForBoot.listFederatedJoinedOrgs(principal.id).catch(() => [])
          : Promise.resolve([]),
        kernel.getInstanceIdentity().catch(() => null),
      ]);
      const authCaps = authProvidersRuntime.getPublicCapabilities();
      return c.json({
        ...bootstrap,
        coreVersion: serverVersion,
        protocolVersion,
        minClientVersion,
        recommendedClientVersion: getRecommendedClientVersion(),
        clientUpdateBaseUrl,
        clientUpdateCdnBaseUrl,
        clientUpdateMirrorBaseUrl,
        clientUpdateBaseUrls,
        turnstile: getTurnstilePublicConfig(),
        oauthProviders: authCaps.providers,
        emailVerificationRequired: authCaps.emailVerificationRequired,
        federatedJoinedOrgs,
        siteFederationEnabled: Boolean(instIdentity?.federationEnabled),
        localDomain: instIdentity?.publicDomain || '',
        capabilities: [...kernel.listCapabilities(), 'cap:projects/v1', 'cap:identity-portability/v1', 'cap:project-ai-pm/v1', 'cap:site-lifecycle/v1', 'cap:enterprise-governance/v1'],
        rtcProviders: kernel.listCapabilityProviders('cap:rtc/v1'),
        models: modelGateway.listModels(principal?.workspaceId),
        pendingApprovals: principal ? await agentHarness.listPendingApprovalsAsync(principal) : [],
        tools: principal
          ? agentHarness.discoverAllowedTools(principal).map((t) => ({
              fullName: t.fullName,
              pluginId: t.pluginId,
              ...t.declaration,
            }))
          : [],
        hubCatalog: DEMO_HUB_CATALOG.map((item) => ({
          ...item,
          installedLocally: installedIds.has(item.id),
        })),
        opsConsoleUrl:
          principal?.isServerAdmin === true && opsDomain ? `https://${opsDomain}` : null,
        devLicenseHelperAvailable: Boolean(kernel.devHubPrivateKeyPem),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== Multi-Workspace Management APIs ====================

  app.get('/api/inbox/unread', async (c) => {
    try {
      c.header('Cache-Control', 'private, no-store');
      const actor = await requirePrincipal(c);
      const token = extractToken(c);
      const idp = kernel.getIdentityProvider();
      const wait = Number(c.req.query('waitMs') ?? 0);
      if (!Number.isInteger(wait) || wait < 0 || wait > 20000) return c.json({error:'Invalid waitMs'},400);
      let teams = idp.listUserWorkspaces ? await idp.listUserWorkspaces(actor.id) : [];
      if (wait && teams.length) {
        const allowed=new Set(teams.map(t=>t.id));
        const signal=c.req.raw.signal;
        await new Promise<void>(resolve=>{
          const finish=()=>{clearTimeout(timer);off();signal.removeEventListener('abort',finish);resolve()};
          const timer=setTimeout(finish,wait);
          const off=kernel.onRealtimeEvent(ev=>{
            if(!ev.workspaceId || !allowed.has(ev.workspaceId) || ev.ephemeral ||
              (ev.targetUserIds && !ev.targetUserIds.includes(actor.id))) return;
            if(['im.message.created','im.messages.read','im.message.updated','org.updated'].includes(ev.topic))finish();
          });
          signal.addEventListener('abort',finish,{once:true});
          if(signal.aborted)finish();
        });
        if(signal.aborted)return c.body(null,204);
        const current=await requirePrincipal(c);
        if(current.id!==actor.id)return c.json({error:'Session changed'},401);
        teams=idp.listUserWorkspaces ? await idp.listUserWorkspaces(actor.id) : [];
      }
      type Channel = { channelId: string; name: string; type: string; unreadCount: number; latest: string };
      const items: (Channel & { workspaceId: string; workspaceName: string })[] = [];
      let partial = false;
      for (const team of teams) {
        try {
          const member = await kernel.resolvePrincipal(token, team.id);
          // resolveSession can fall back to another workspace after membership revocation.
          if (!member || member.id !== actor.id || member.workspaceId !== team.id || member.mustChangePassword ||
              !kernel.isPluginEnabledForWorkspace(team.id, 'official.im')) continue;
          const channels = await kernel.invokeAction<Channel[]>('official.im', 'unread_channels', {}, member);
          for (const channel of channels) items.push({...channel, workspaceId: team.id, workspaceName: team.name});
        } catch { partial = true; }
      }
      items.sort((a,b) => b.latest.localeCompare(a.latest));
      return c.json({ok: true, userId: actor.id, items, partial, watch:teams.length>0});
    } catch (err) { return handleError(c, err); }
  });

  app.get('/api/workspaces', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const idp = kernel.getIdentityProvider();
      const workspaces = idp.listUserWorkspaces ? await idp.listUserWorkspaces(principal.id) : [];
      const policy = idp.getWorkspaceCreationPolicy
        ? await idp.getWorkspaceCreationPolicy()
        : { allowMemberCreateWorkspace: false };
      const isAdminActor =
        principal.roles.includes('admin') ||
        principal.roles.includes('owner') ||
        principal.permissions.includes('*') ||
        principal.permissions.includes('core.plugins.manage');
      return c.json({
        ok: true,
        workspaces,
        activeWorkspaceId: principal.workspaceId,
        canCreateWorkspace:
          idp.mode === 'multi-user' && (isAdminActor || policy.allowMemberCreateWorkspace),
        allowMemberCreateWorkspace: policy.allowMemberCreateWorkspace,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/workspaces', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const token = extractToken(c);
      const idp = kernel.getIdentityProvider();
      if (!idp.createWorkspace) {
        return c.json({ error: '当前认证模式暂不支持多团队创建，请先启用组织账号插件' }, 400);
      }
      const body = (await c.req.json()) as { name?: string; slug?: string; description?: string };
      const res = await idp.createWorkspace(
        principal,
        {
          name: String(body.name ?? ''),
          slug: body.slug ? String(body.slug) : undefined,
          description: body.description ? String(body.description) : undefined,
        },
        token
      );
      const workspaces = idp.listUserWorkspaces ? await idp.listUserWorkspaces(principal.id) : [res.workspace];
      return c.json({ ok: true, workspace: res.workspace, principal: res.principal, workspaces }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/workspaces/:workspaceId/switch', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const token = extractToken(c);
      const workspaceId = c.req.param('workspaceId');
      const idp = kernel.getIdentityProvider();
      if (!idp.switchSessionWorkspace || !token) {
        return c.json({ error: '当前会话不支持切换团队空间' }, 400);
      }
      const nextPrincipal = await idp.switchSessionWorkspace(token, workspaceId);
      const workspaces = idp.listUserWorkspaces ? await idp.listUserWorkspaces(principal.id) : [];
      return c.json({ ok: true, principal: nextPrincipal, workspaces });
    } catch (err) {
      return handleError(c, err);
    }
  });

    const extractClientIp = (c: { req: { header: (k: string) => string | undefined } }): string => {
      const cf = c.req.header('cf-connecting-ip')?.trim();
      if (cf) return cf;
      const xff = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
      if (xff) return xff;
      return c.req.header('x-real-ip')?.trim() || 'local';
    };

    const signupRateBuckets = new Map<string, number[]>();
    const assertPublicSignupRateLimit = (c: { req: { header: (k: string) => string | undefined } }, action: string) => {
      const maxPerWindow = Number(process.env.NEBULALOOM_SIGNUP_RATE_LIMIT ?? 20);
      if (!Number.isFinite(maxPerWindow) || maxPerWindow <= 0) return;
      const windowMs = 10 * 60 * 1000;
      const now = Date.now();
      const key = `${action}:${extractClientIp(c)}`;
      const hits = (signupRateBuckets.get(key) ?? []).filter((ts) => now - ts < windowMs);
      if (hits.length >= maxPerWindow) {
        const err = new Error('操作过于频繁，请 10 分钟后再试（防刷限流保护）');
        err.name = 'RateLimitError';
        throw err;
      }
      hits.push(now);
      signupRateBuckets.set(key, hits);
      if (signupRateBuckets.size > 4000) {
        for (const [k, v] of signupRateBuckets.entries()) {
          if (v.every((ts) => now - ts >= windowMs)) signupRateBuckets.delete(k);
        }
      }
    };

    // Dual-dimension login brute-force sliding window (IP/min + Username failure lockout)
    const loginIpWindowBuckets = new Map<string, number[]>();
    const loginIpFailureBuckets = new Map<string, number[]>();
    const loginAccountStates = new Map<string, { failures: number; lockedUntil: number; lastAttemptAt: number }>();

    const isNativeClientRequest = (c: { req: { header: (k: string) => string | undefined } }): boolean => {
      const origin = (c.req.header('origin') ?? '').trim().toLowerCase();
      if (
        origin === 'tauri://localhost' ||
        origin === 'http://tauri.localhost' ||
        origin === 'https://tauri.localhost' ||
        origin === 'capacitor://localhost' ||
        origin === 'https://localhost'
      ) {
        return true;
      }
      const clientHint = (c.req.header('x-nebulaloom-client') ?? '').trim().toLowerCase();
      return clientHint === 'native' || clientHint === 'desktop' || clientHint === 'mobile';
    };

    const verifyTurnstileToken = async (
      c: { req: { header: (k: string) => string | undefined } },
      token: unknown,
      action: string
    ): Promise<void> => {
      await loadVaultAuthProtection();
      const cfg = getEffectiveAuthProtection();
      if (!cfg.turnstileEnabled) return;
      const cleanToken = typeof token === 'string' ? token.trim() : '';
      // Native Desktop (Tauri) / Mobile (Capacitor) WebViews run on custom/localhost origins
      // that cannot pass domain-bound Turnstile widgets; keep strict IP + account rate limiting active.
      if (!cleanToken && cfg.turnstileAllowNativeFallback && isNativeClientRequest(c)) {
        return;
      }
      if (!cleanToken) {
        const err = new Error('请先完成人机安全验证后再继续');
        err.name = 'PermissionDeniedError';
        (err as unknown as { requireTurnstile?: boolean }).requireTurnstile = true;
        throw err;
      }
      const ip = extractClientIp(c);
      const form = new URLSearchParams();
      form.set('secret', cfg.turnstileSecretKey);
      form.set('response', cleanToken);
      if (ip && ip !== 'local') {
        form.set('remoteip', ip);
      }
      let verifyData: { success?: boolean; 'error-codes'?: string[] } = {};
      try {
        const res = await turnstileVerifyFetch(
          'https://challenges.cloudflare.com/turnstile/v0/siteverify',
          {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: form.toString(),
            signal: AbortSignal.timeout(8000),
          }
        );
        verifyData = (await res.json().catch(() => ({}))) as {
          success?: boolean;
          'error-codes'?: string[];
        };
      } catch (fetchErr) {
        await kernel.audit.record({
          workspaceId: 'system',
          actorId: `ip:${ip}`,
          actorType: 'system',
          action: 'auth.turnstile.failed',
          resource: action,
          decision: 'deny',
          metadata: { ip, reason: fetchErr instanceof Error ? fetchErr.message : String(fetchErr) },
        }).catch(() => {});
        const err = new Error('人机验证服务暂时不可达，请稍后重试');
        err.name = 'PermissionDeniedError';
        (err as unknown as { requireTurnstile?: boolean }).requireTurnstile = true;
        throw err;
      }
      if (verifyData.success !== true) {
        await kernel.audit.record({
          workspaceId: 'system',
          actorId: `ip:${ip}`,
          actorType: 'system',
          action: 'auth.turnstile.failed',
          resource: action,
          decision: 'deny',
          metadata: { ip, errorCodes: verifyData['error-codes'] ?? [] },
        }).catch(() => {});
        const err = new Error('人机验证未通过或已过期，请重新验证');
        err.name = 'PermissionDeniedError';
        (err as unknown as { requireTurnstile?: boolean }).requireTurnstile = true;
        throw err;
      }
    };

    const getAdaptiveFailureCount = (ip: string, usernameKey: string): number => {
      const now = Date.now();
      const windowMs = 15 * 60 * 1000;
      const ipFails = (loginIpFailureBuckets.get(ip) ?? []).filter((ts) => now - ts < windowMs);
      if (ipFails.length > 0) loginIpFailureBuckets.set(ip, ipFails);
      else loginIpFailureBuckets.delete(ip);
      const acctFails = usernameKey ? (loginAccountStates.get(usernameKey)?.failures ?? 0) : 0;
      return Math.max(ipFails.length, acctFails);
    };

    const assertLoginPreChecks = async (
      c: { req: { header: (k: string) => string | undefined } },
      usernameKey: string
    ): Promise<string> => {
      await loadVaultAuthProtection();
      const cfg = getEffectiveAuthProtection();
      const now = Date.now();
      const ip = extractClientIp(c);

      // 1. Account lockout check (even before wasting scrypt CPU)
      if (usernameKey && Number.isFinite(cfg.loginMaxFailures) && cfg.loginMaxFailures > 0) {
        const acct = loginAccountStates.get(usernameKey);
        if (acct && acct.lockedUntil > now) {
          const remainSec = Math.max(1, Math.ceil((acct.lockedUntil - now) / 1000));
          const remainMin = Math.ceil(remainSec / 60);
          await kernel.audit.record({
            workspaceId: 'system',
            actorId: `user:${usernameKey}`,
            actorType: 'user',
            action: 'auth.login.locked',
            resource: usernameKey,
            decision: 'deny',
            metadata: { ip, failures: acct.failures, retryAfterSec: remainSec },
          }).catch(() => {});
          const err = new Error(
            `该账号连续密码错误次数过多，已临时锁定，请 ${remainMin} 分钟（约 ${remainSec} 秒）后再试`
          );
          err.name = 'RateLimitError';
          (err as unknown as { retryAfterSec?: number }).retryAfterSec = remainSec;
          throw err;
        }
      }

      // 2. IP per-minute sliding window rate limit
      if (Number.isFinite(cfg.loginRateLimitPerMin) && cfg.loginRateLimitPerMin > 0) {
        const windowMs = 60 * 1000;
        const hits = (loginIpWindowBuckets.get(ip) ?? []).filter((ts) => now - ts < windowMs);
        if (hits.length >= cfg.loginRateLimitPerMin) {
          const oldest = hits[0] ?? now;
          const remainSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
          await kernel.audit.record({
            workspaceId: 'system',
            actorId: `ip:${ip}`,
            actorType: 'system',
            action: 'auth.login.rate_limited',
            resource: usernameKey || ip,
            decision: 'deny',
            metadata: { ip, attemptsInWindow: hits.length, retryAfterSec: remainSec },
          }).catch(() => {});
          const err = new Error(`登录尝试过于频繁，请 ${remainSec} 秒后再试（IP 防爆破保护）`);
          err.name = 'RateLimitError';
          (err as unknown as { retryAfterSec?: number }).retryAfterSec = remainSec;
          throw err;
        }
        hits.push(now);
        loginIpWindowBuckets.set(ip, hits);
        if (loginIpWindowBuckets.size > 4000) {
          for (const [k, v] of loginIpWindowBuckets.entries()) {
            if (v.every((ts) => now - ts >= windowMs)) loginIpWindowBuckets.delete(k);
          }
        }
      }
      return ip;
    };

    const recordLoginFailure = async (ip: string, usernameKey: string): Promise<{ locked: boolean; retryAfterSec?: number; failures: number }> => {
      const cfg = getEffectiveAuthProtection();
      const now = Date.now();
      const windowMs = 15 * 60 * 1000;
      const ipFails = (loginIpFailureBuckets.get(ip) ?? []).filter((ts) => now - ts < windowMs);
      ipFails.push(now);
      loginIpFailureBuckets.set(ip, ipFails);

      let failures = ipFails.length;
      if (usernameKey && Number.isFinite(cfg.loginMaxFailures) && cfg.loginMaxFailures > 0) {
        const prev = loginAccountStates.get(usernameKey);
        const resetStale = prev && prev.lockedUntil > 0 && prev.lockedUntil <= now;
        const nextFailures = resetStale ? 1 : (prev?.failures ?? 0) + 1;
        failures = Math.max(failures, nextFailures);
        const lockMs = Math.max(1, Number.isFinite(cfg.loginLockMinutes) ? cfg.loginLockMinutes : 10) * 60 * 1000;
        const lockedUntil = nextFailures >= cfg.loginMaxFailures ? now + lockMs : 0;
        loginAccountStates.set(usernameKey, { failures: nextFailures, lockedUntil, lastAttemptAt: now });
        if (loginAccountStates.size > 5000) {
          for (const [k, st] of loginAccountStates.entries()) {
            if (now - st.lastAttemptAt > 60 * 60 * 1000 && st.lockedUntil <= now) {
              loginAccountStates.delete(k);
            }
          }
        }
        if (lockedUntil > now) {
          const retryAfterSec = Math.ceil(lockMs / 1000);
          await kernel.audit.record({
            workspaceId: 'system',
            actorId: `user:${usernameKey}`,
            actorType: 'user',
            action: 'auth.login.locked',
            resource: usernameKey,
            decision: 'deny',
            metadata: { ip, failures: nextFailures, retryAfterSec },
          }).catch(() => {});
          return { locked: true, retryAfterSec, failures: nextFailures };
        }
      }
      return { locked: false, failures };
    };

    const clearLoginFailures = (ip: string, usernameKey: string): void => {
      if (usernameKey) loginAccountStates.delete(usernameKey);
      loginIpFailureBuckets.delete(ip);
    };

  app.post('/api/workspaces/join', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const token = extractToken(c);
      const idp = kernel.getIdentityProvider();
      if (!idp.joinWorkspaceByInviteCode) {
        return c.json({ error: '当前认证模式暂不支持邀请码加入团队' }, 400);
      }
      const body = (await c.req.json()) as { inviteCode?: string };
      const res = await idp.joinWorkspaceByInviteCode(principal, String(body.inviteCode ?? ''), token);
      const workspaces = idp.listUserWorkspaces ? await idp.listUserWorkspaces(principal.id) : [res.workspace];
      return c.json({ ok: true, workspace: res.workspace, principal: res.principal, workspaces });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/workspaces/join-lobby', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const token = extractToken(c);
      const idp = kernel.getIdentityProvider();
      if (!idp.joinPublicLobby) {
        return c.json({ error: '当前服务器未开启公开体验大厅' }, 403);
      }
      const res = await idp.joinPublicLobby(principal, token);
      const workspaces = idp.listUserWorkspaces ? await idp.listUserWorkspaces(principal.id) : [res.workspace];
      return c.json({ ok: true, workspace: res.workspace, principal: res.principal, workspaces });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/workspaces/:workspaceId/invite-code', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const workspaceId = c.req.param('workspaceId');
      const idp = kernel.getIdentityProvider();
      if (!idp.regenerateWorkspaceInviteCode) {
        return c.json({ error: '当前认证模式暂不支持重置邀请码' }, 400);
      }
      const res = await idp.regenerateWorkspaceInviteCode(principal, workspaceId);
      return c.json({ ok: true, ...res });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/workspaces/policy', async (c) => {
    try {
      await requirePrincipal(c);
      const idp = kernel.getIdentityProvider();
      const policy = idp.getWorkspaceCreationPolicy
        ? await idp.getWorkspaceCreationPolicy()
        : { allowMemberCreateWorkspace: false };
      return c.json({ ok: true, policy });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.put('/api/workspaces/policy', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const idp = kernel.getIdentityProvider();
      if (!idp.setWorkspaceCreationPolicy) {
        return c.json({ error: '当前认证模式暂不支持修改团队策略' }, 400);
      }
      const body = (await c.req.json()) as { allowMemberCreateWorkspace?: boolean };
      const policy = await idp.setWorkspaceCreationPolicy(principal, {
        allowMemberCreateWorkspace: Boolean(body.allowMemberCreateWorkspace),
      });
      return c.json({ ok: true, policy });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== Auth Routes (delegated to official.auth-org) ====================

  app.post('/api/auth/setup-admin', async (c) => {
    try {
      const body = (await c.req.json()) as Record<string, unknown>;
      const session = await kernel.invokeAction<{ token: string; principal: Principal; expiresAt: string }>(
        'official.auth-org',
        'setup_admin',
        body,
        bootPrincipal
      );
      applySessionCookie(c, session.token);
      return c.json({ session });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/auth/config', async (c) => {
    await loadVaultAuthProtection();
    await authProvidersRuntime.loadConfig();
    const authCaps = authProvidersRuntime.getPublicCapabilities();
    return c.json({
      ok: true,
      authMode: kernel.getIdentityProvider().mode,
      turnstile: getTurnstilePublicConfig(),
      providers: authCaps.providers,
      emailVerificationRequired: authCaps.emailVerificationRequired,
      mailConfigured: authCaps.mailConfigured,
    });
  });

  app.get('/api/auth/me', async (c) => {
    const token = extractToken(c);
    const preferredWs = extractPreferredWorkspaceId(c);
    const principal = await kernel.resolvePrincipal(token, preferredWs);
    return c.json({ ok: true, principal: principal ?? null });
  });

  app.post('/api/auth/login', async (c) => {
    try {
      const body = (await c.req.json()) as Record<string, unknown>;
      const usernameKey = String(body.username ?? '').trim().toLowerCase();
      const ip = await assertLoginPreChecks(c, usernameKey);
      const authCfg = getEffectiveAuthProtection();

      if (authCfg.turnstileEnabled) {
        const needTurnstile =
          authCfg.turnstileLoginMode === 'always' ||
          getAdaptiveFailureCount(ip, usernameKey) >= authCfg.turnstileAdaptiveThreshold;
        if (needTurnstile) {
          await verifyTurnstileToken(c, body.turnstileToken, 'login');
        }
      }

      try {
        const session = await kernel.invokeAction<{ token: string; principal: Principal; expiresAt: string }>(
          'official.auth-org',
          'login',
          body,
          bootPrincipal
        );
        clearLoginFailures(ip, usernameKey);
        applySessionCookie(c, session.token);
        return c.json({ session });
      } catch (authErr) {
        const failState = await recordLoginFailure(ip, usernameKey);
        if (failState.locked) {
          const remainMin = Math.ceil((failState.retryAfterSec ?? 600) / 60);
          const lockErr = new Error(
            `密码错误次数过多，账号已临时锁定 ${remainMin} 分钟，请稍后再试`
          );
          lockErr.name = 'RateLimitError';
          (lockErr as unknown as { retryAfterSec?: number }).retryAfterSec = failState.retryAfterSec;
          throw lockErr;
        }
        const postCfg = getEffectiveAuthProtection();
        if (
          postCfg.turnstileEnabled &&
          postCfg.turnstileLoginMode === 'adaptive' &&
          failState.failures >= postCfg.turnstileAdaptiveThreshold &&
          !(postCfg.turnstileAllowNativeFallback && isNativeClientRequest(c))
        ) {
          const wrapped = authErr instanceof Error ? authErr : new Error(String(authErr));
          (wrapped as unknown as { requireTurnstile?: boolean }).requireTurnstile = true;
          throw wrapped;
        }
        throw authErr;
      }
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/auth/register', async (c) => {
    try {
      assertPublicSignupRateLimit(c, 'register');
      const idp = kernel.getIdentityProvider();
      if (!idp.registerPublicUser) {
        return c.json({ error: '当前服务器未开放公开自助注册' }, 403);
      }
      const body = (await c.req.json()) as {
        username?: string;
        displayName?: string;
        email?: string;
        password?: string;
        orgName?: string;
        createOrg?: boolean;
        inviteCode?: string;
        turnstileToken?: string;
      };
      await verifyTurnstileToken(c, body.turnstileToken, 'register');
      await authProvidersRuntime.loadConfig();
      const authCaps = authProvidersRuntime.getPublicCapabilities();
      const res = await idp.registerPublicUser({
        username: body.username ? String(body.username) : undefined,
        displayName: body.displayName ? String(body.displayName) : undefined,
        email: body.email ? String(body.email) : undefined,
        password: String(body.password ?? ''),
        orgName: body.orgName ? String(body.orgName) : undefined,
        createOrg: body.createOrg !== undefined ? Boolean(body.createOrg) : true,
        inviteCode: body.inviteCode ? String(body.inviteCode) : undefined,
        requireEmailVerification: authCaps.emailVerificationRequired,
      });

      if (res.requiresEmailVerification && res.verification) {
        const mailRes = await authProvidersRuntime.sendActivationEmail({
          to: res.verification.email,
          code: res.verification.code,
          token: res.verification.token,
          baseUrl: authProvidersRuntime.resolvePublicOrigin(c),
          displayName: body.displayName,
        });
        return c.json(
          {
            ok: true,
            requiresEmailVerification: true,
            email: res.verification.email,
            expiresAt: res.verification.expiresAt,
            emailSent: mailRes.sent,
            emailError: mailRes.sent ? undefined : mailRes.error,
            workspace: res.workspace,
          },
          202
        );
      }

      if (res.session) {
        applySessionCookie(c, res.session.token);
      }
      return c.json({ session: res.session, workspace: res.workspace }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/auth/guest', async (c) => {
    try {
      assertPublicSignupRateLimit(c, 'guest');
      const idp = kernel.getIdentityProvider();
      if (!idp.createGuestDemoSession) {
        return c.json({ error: '当前服务器未开启一键访客体验模式' }, 403);
      }
      let body: { displayName?: string; turnstileToken?: string } = {};
      try {
        body = (await c.req.json()) as { displayName?: string; turnstileToken?: string };
      } catch {
        body = {};
      }
      await verifyTurnstileToken(c, body.turnstileToken, 'guest');
      const res = await idp.createGuestDemoSession({
        displayName: body.displayName ? String(body.displayName) : undefined,
      });
      if (res.session) {
        applySessionCookie(c, res.session.token);
      }
      return c.json(
        { session: res.session, workspace: res.workspace, credentials: res.credentials },
        201
      );
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/auth/logout', async (c) => {
    const token = extractToken(c);
    const idp = kernel.getIdentityProvider();
    if (token && idp.revokeSession) {
      await idp.revokeSession(token);
    }
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    deleteCookie(c, LEGACY_SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  /** Self-service password change (explicitly permitted while principal.mustChangePassword is true) */
  app.post('/api/auth/change-password', async (c) => {
    try {
      const principal = await requirePrincipal(c, { allowMustChangePassword: true });
      const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const result = await kernel.invokeAction(
        'official.auth-org',
        'change_password',
        body,
        principal
      );
      return c.json({ ok: true, result });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== Plugin Collaboration Protocol v2 (/api/interop) ====================

  app.get('/api/interop/capabilities', async (c) => {
    try {
      await requirePrincipal(c);
      const capability = c.req.query('capability')?.trim() || undefined;
      return c.json({
        ok: true,
        capabilities: [...kernel.listCapabilities(), 'cap:projects/v1', 'cap:identity-portability/v1', 'cap:project-ai-pm/v1', 'cap:site-lifecycle/v1', 'cap:enterprise-governance/v1'],
        providers: kernel.listCapabilityProviders(capability),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/interop/intents', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const acceptsType = c.req.query('acceptsType')?.trim() || undefined;
      return c.json({
        ok: true,
        intents: kernel.listIntents(principal, acceptsType),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/interop/preview', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const uri = c.req.query('uri')?.trim() ?? '';
      if (!uri) return c.json({ error: 'uri query param is required' }, 400);
      const preview = await kernel.resolveEntityPreview(uri, principal);
      if (!preview) return c.json({ error: 'Resource not found or inaccessible' }, 404);
      return c.json({ ok: true, preview });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/interop/links', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const uri = c.req.query('uri')?.trim() ?? '';
      if (!uri) return c.json({ error: 'uri query param is required' }, 400);
      const directionRaw = c.req.query('direction');
      const direction =
        directionRaw === 'out' || directionRaw === 'in' || directionRaw === 'both'
          ? directionRaw
          : 'both';
      const relation = c.req.query('relation')?.trim() || undefined;
      const includePreviews = c.req.query('includePreviews') !== 'false';
      const links = await kernel.listEntityLinks(uri, principal, {
        direction,
        relation,
        includePreviews,
      });
      return c.json({ ok: true, links });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/interop/links', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as {
        fromUri?: string;
        toUri?: string;
        relation?: string;
        label?: string;
        metadata?: Record<string, unknown>;
      };
      const link = await kernel.createEntityLink({
        fromUri: String(body.fromUri ?? ''),
        toUri: String(body.toUri ?? ''),
        relation: body.relation ? String(body.relation) : undefined,
        label: body.label ? String(body.label) : undefined,
        metadata: body.metadata,
        principal,
      });
      return c.json({ ok: true, link }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.delete('/api/interop/links/:id', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const res = await kernel.removeEntityLink({
        id: c.req.param('id'),
        principal,
      });
      return c.json({ ok: true, ...res });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/interop/events', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const typePrefix = c.req.query('typePrefix')?.trim() || undefined;
      const resourceUri = c.req.query('resourceUri')?.trim() || undefined;
      const limit = Number(c.req.query('limit') ?? 50);
      const events = await kernel.listDomainEvents({
        workspaceId: principal.workspaceId,
        typePrefix,
        resourceUri,
        limit: Number.isFinite(limit) ? limit : 50,
      });
      return c.json({ ok: true, events });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/interop/jobs', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const pluginId = c.req.query('pluginId')?.trim() || undefined;
      const jobs = await kernel.scheduler.listJobs(principal.workspaceId, pluginId);
      return c.json({ ok: true, jobs });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== Plugin Lifecycle & Licensing ====================

  app.get('/api/plugins', async (c) => {
    try {
      await requirePrincipal(c);
      return c.json({ plugins: kernel.listPlugins() });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/plugins/import-bundle', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      kernel.policy.assertAllowed({ principal, requiredPermission: 'core.plugins.manage' });
      const body = (await c.req.json()) as {
        sourceCode?: string;
        filename?: string;
        autoEnable?: boolean;
        licenseToken?: string;
      };
      const sourceCode = typeof body.sourceCode === 'string' ? body.sourceCode : '';
      if (!sourceCode.trim()) {
        return c.json({ error: '插件源码内容不能为空' }, 400);
      }
      if (Buffer.byteLength(sourceCode, 'utf8') > 512 * 1024) {
        return c.json({ error: '本地插件单文件大小不得超过 512 KB' }, 413);
      }
      // Stage 1: Static source pattern scan BEFORE touching VM sandbox
      const preManifest = PluginManifestSchema.parse({
        id: 'precheck.bundle',
        name: 'Precheck',
        version: '0.0.0',
        description: 'Pre-execution static scan',
        author: 'local',
        category: 'custom',
        runtime: 'sandbox-worker',
      });
      const preScan = scanPluginSource(preManifest, sourceCode);
      if (!preScan.passed) {
        return c.json(
          {
            error: `静态安全扫描未通过（评分 ${preScan.score}/100），已阻断本地安装`,
            scanReport: preScan,
          },
          400
        );
      }

      // Stage 2: Load manifest in sandbox and perform full manifest + source scan
      const previewPlugin = loadSandboxedPluginModule(
        sourceCode,
        body.filename || 'local-plugin.js'
      );
      const parsedManifest = PluginManifestSchema.parse(previewPlugin.manifest);
      const scanReport = scanPluginSource(parsedManifest, sourceCode);
      if (!scanReport.passed) {
        return c.json(
          {
            error: `静态安全扫描未通过（评分 ${scanReport.score}/100），已阻断本地安装`,
            scanReport,
          },
          400
        );
      }
      const installed = await kernel.installSandboxedPluginSource(sourceCode, principal, {
        origin: 'local',
        autoEnable: body.autoEnable ?? true,
        licenseToken: body.licenseToken,
      });
      return c.json(
        {
          plugin: installed.record,
          permissionDiff: installed.permissionDiff,
          scanReport,
          filename: body.filename,
        },
        201
      );
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/workspaces/plugins', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      return c.json({
        workspaceId: principal.workspaceId,
        plugins: kernel.listPlugins(principal),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/workspaces/plugins/:id/enable', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json().catch(() => ({}))) as {
        config?: Record<string, unknown>;
      };
      const record = await kernel.setWorkspacePluginState(
        principal.workspaceId,
        c.req.param('id'),
        { enabled: true, config: body.config },
        principal
      );
      return c.json({ plugin: record });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/workspaces/plugins/:id/disable', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const record = await kernel.setWorkspacePluginState(
        principal.workspaceId,
        c.req.param('id'),
        { enabled: false },
        principal
      );
      return c.json({ plugin: record });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.put('/api/workspaces/plugins/:id/config', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as { config?: Record<string, unknown> };
      const record = await kernel.setWorkspacePluginState(
        principal.workspaceId,
        c.req.param('id'),
        { config: body.config ?? {} },
        principal
      );
      return c.json({ plugin: record });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/plugins/:id/enable', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json().catch(() => ({}))) as {
        grantedPermissions?: string[];
        grantedHosts?: string[];
        licenseToken?: string;
      };
      const record = await kernel.enablePlugin(c.req.param('id'), principal, body);
      return c.json({ plugin: record });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/plugins/:id/disable', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json().catch(() => ({}))) as { reason?: string };
      const record = await kernel.disablePlugin(c.req.param('id'), principal, body.reason);
      return c.json({ plugin: record });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/plugins/:id/quarantine', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json().catch(() => ({}))) as { reason?: string };
      const record = await kernel.quarantinePlugin(
        c.req.param('id'),
        principal,
        body.reason || '管理员触发安全熔断'
      );
      return c.json({ plugin: record });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/plugins/:id/unquarantine', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const record = await kernel.unquarantinePlugin(c.req.param('id'), principal);
      return c.json({ plugin: record });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.delete('/api/plugins/:id', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const purgeData = /^(1|true|yes)$/i.test(c.req.query('purgeData') || '');
      const result = await kernel.uninstallPlugin(c.req.param('id'), principal, { purgeData });
      return c.json(result);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/plugins/:id/license', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as { licenseToken: string };
      const record = await kernel.updatePluginLicense(c.req.param('id'), body.licenseToken, principal);
      return c.json({ plugin: record });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/plugins/:id/dev-issue-license', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      kernel.policy.assertAllowed({ principal, requiredPermission: 'core.plugins.manage' });
      if (!kernel.devHubPrivateKeyPem) {
        return c.json({ error: 'Dev Hub license issuer is disabled in production mode' }, 403);
      }
      const pluginId = c.req.param('id');
      const body = (await c.req.json().catch(() => ({}))) as { orgId?: string; maxSeats?: number; days?: number };
      const now = new Date();
      const expiresAt = new Date(now.getTime() + (body.days ?? 365) * 24 * 3600 * 1000).toISOString();
      const token = issueOfflineLicense(
        {
          licenseId: `lic_${Date.now().toString(36)}`,
          pluginId,
          orgId: body.orgId ?? 'org_self_hosted_demo',
          instanceFingerprint: kernel.instanceFingerprint,
          plan: 'enterprise-offline',
          maxSeats: body.maxSeats ?? 200,
          features: ['hd-video', 'screen-share', 'sidecar-sfu'],
          issuedAt: now.toISOString(),
          expiresAt,
        },
        kernel.devHubPrivateKeyPem
      );
      const record = await kernel.updatePluginLicense(pluginId, token, principal);
      return c.json({ licenseToken: token, plugin: record });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/plugins/:id/export', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const rawMaxRows = c.req.query('maxRows');
      const maxRowsPerTable =
        rawMaxRows !== undefined && Number.isFinite(Number(rawMaxRows))
          ? Math.max(0, Math.floor(Number(rawMaxRows)))
          : undefined;
      const exported = await kernel.exportPluginData(c.req.param('id'), principal, {
        maxRowsPerTable,
      });
      return c.json(exported);
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== RFC-005 Plugin Atomic Upgrade, Rollback & Lockfile ====================

  app.get('/api/plugins/lockfile', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      kernel.policy.assertAllowed({ principal, requiredPermission: 'core.plugins.manage' });
      const lockfile = await hubClient.exportLockfile();
      return c.json({ lockfile });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/plugins/sync-lockfile', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as {
        lockfile?: PluginLockfile;
        approvePermissionDiff?: boolean;
      } & Partial<PluginLockfile>;
      const lf = (body.lockfile ?? body) as PluginLockfile;
      const result = await hubClient.syncLockfile(lf, principal, {
        approvePermissionDiff: Boolean(body.approvePermissionDiff),
      });
      return c.json(result);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/plugins/:id/snapshots', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      kernel.policy.assertAllowed({ principal, requiredPermission: 'core.plugins.manage' });
      const snapshots = await kernel.listPluginSnapshots(c.req.param('id'));
      return c.json({ pluginId: c.req.param('id'), snapshots });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/plugins/:id/upgrade', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const pluginId = c.req.param('id');
      const body = (await c.req.json()) as {
        sourceCode?: string;
        version?: string;
        registryId?: string;
        approvePermissionDiff?: boolean;
        licenseToken?: string;
        autoEnable?: boolean;
      };
      if (body.sourceCode) {
        const res = await kernel.upgradePlugin(body.sourceCode, principal, {
          approvePermissionDiff: Boolean(body.approvePermissionDiff),
          licenseToken: body.licenseToken,
          autoEnable: body.autoEnable ?? true,
        });
        return c.json(res, res.status === 'pending_approval' ? 202 : 200);
      }
      const res = await hubClient.installPluginFromHub(pluginId, principal, {
        version: body.version,
        registryId: body.registryId,
        licenseToken: body.licenseToken,
        autoEnable: body.autoEnable ?? true,
        approvePermissionDiff: Boolean(body.approvePermissionDiff),
      });
      return c.json(res, res.status === 'pending_approval' ? 202 : 200);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/plugins/:id/rollback', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json().catch(() => ({}))) as { snapshotId?: string };
      const res = await kernel.rollbackPlugin(c.req.param('id'), principal, body.snapshotId);
      return c.json(res);
    } catch (err) {
      return handleError(c, err);
    }
  });

  /** Unified Plugin RPC & A2UI Interactive Card Callback endpoint */
  app.post('/api/plugins/:id/actions/:action', async (c) => {
    try {
      const pluginId = c.req.param('id');
      const actionName = c.req.param('action');
      const allowForcePwd = pluginId === 'official.auth-org' && actionName === 'change_password';
      const principal = await requirePrincipal(c, { allowMustChangePassword: allowForcePwd });
      const payload = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const result = await kernel.invokeAction(
        pluginId,
        actionName,
        payload,
        principal
      );
      return c.json({ ok: true, result });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== Security & Audit ====================

  app.get('/api/security/auth-protection', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      assertServerSuperAdmin(principal, '查看登录防爆破与人机验证配置');
      await loadVaultAuthProtection(true);
      return c.json({ ok: true, config: getAdminAuthProtectionConfig() });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.put('/api/security/auth-protection', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      assertServerSuperAdmin(principal, '修改登录防爆破与人机验证配置');
      await loadVaultAuthProtection(true);
      const current = getEffectiveAuthProtection();
      const body = (await c.req.json()) as {
        turnstileEnabled?: boolean;
        turnstileSiteKey?: string;
        turnstileSecretKey?: string;
        clearTurnstileSecret?: boolean;
        turnstileLoginMode?: 'adaptive' | 'always';
        turnstileAdaptiveThreshold?: number;
        turnstileAllowNativeFallback?: boolean;
        loginRateLimitPerMin?: number;
        loginMaxFailures?: number;
        loginLockMinutes?: number;
      };

      const nextSiteKey =
        body.turnstileSiteKey !== undefined
          ? String(body.turnstileSiteKey).trim()
          : current.turnstileSiteKey;
      const incomingSecret =
        body.turnstileSecretKey !== undefined ? String(body.turnstileSecretKey).trim() : '';
      const nextSecretKey = body.clearTurnstileSecret
        ? ''
        : incomingSecret || current.turnstileSecretKey;
      const nextEnabled =
        body.turnstileEnabled !== undefined
          ? Boolean(body.turnstileEnabled)
          : current.turnstileEnabled;

      if (nextEnabled && (!nextSiteKey || !nextSecretKey)) {
        return c.json(
          { error: '请先填写 Cloudflare Turnstile Site Key 与 Secret Key 后再开启人机验证' },
          400
        );
      }

      const nextMode: 'adaptive' | 'always' =
        body.turnstileLoginMode === 'always' || body.turnstileLoginMode === 'adaptive'
          ? body.turnstileLoginMode
          : current.turnstileLoginMode;

      const nextStored: AuthProtectionStoredConfig = {
        turnstileEnabled: nextEnabled && Boolean(nextSiteKey && nextSecretKey),
        turnstileSiteKey: nextSiteKey,
        turnstileSecretKey: nextSecretKey,
        turnstileLoginMode: nextMode,
        turnstileAdaptiveThreshold: clampInt(
          body.turnstileAdaptiveThreshold,
          current.turnstileAdaptiveThreshold,
          1,
          20
        ),
        turnstileAllowNativeFallback:
          body.turnstileAllowNativeFallback !== undefined
            ? Boolean(body.turnstileAllowNativeFallback)
            : current.turnstileAllowNativeFallback,
        loginRateLimitPerMin: clampInt(
          body.loginRateLimitPerMin,
          current.loginRateLimitPerMin,
          0,
          600
        ),
        loginMaxFailures: clampInt(body.loginMaxFailures, current.loginMaxFailures, 0, 50),
        loginLockMinutes: clampInt(body.loginLockMinutes, current.loginLockMinutes, 1, 1440),
        updatedAt: new Date().toISOString(),
        updatedBy: principal.displayName || principal.username || principal.id,
      };

      await kernel.vault.setSecret('core', VAULT_AUTH_PROTECTION_KEY, JSON.stringify(nextStored));
      cachedVaultAuthProtection = nextStored;
      authProtectionLoadedAt = Date.now();

      await kernel.audit.record({
        workspaceId: 'system',
        actorId: principal.id,
        actorType: 'user',
        action: 'auth.protection.updated',
        resource: 'auth-protection',
        decision: 'allow',
        metadata: {
          turnstileEnabled: nextStored.turnstileEnabled,
          turnstileLoginMode: nextStored.turnstileLoginMode,
          turnstileAdaptiveThreshold: nextStored.turnstileAdaptiveThreshold,
          turnstileAllowNativeFallback: nextStored.turnstileAllowNativeFallback,
          hasTurnstileSecret: Boolean(nextStored.turnstileSecretKey),
          loginRateLimitPerMin: nextStored.loginRateLimitPerMin,
          loginMaxFailures: nextStored.loginMaxFailures,
          loginLockMinutes: nextStored.loginLockMinutes,
        },
      }).catch(() => {});

      return c.json({ ok: true, config: getAdminAuthProtectionConfig() });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/security/auth-protection/test', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      assertServerSuperAdmin(principal, '测试 Cloudflare Turnstile 连通性与密钥');
      await loadVaultAuthProtection(true);
      const current = getEffectiveAuthProtection();
      const body = (await c.req.json().catch(() => ({}))) as {
        turnstileSiteKey?: string;
        turnstileSecretKey?: string;
        turnstileToken?: string;
      };

      const candidateSecret =
        String(body.turnstileSecretKey ?? '').trim() || current.turnstileSecretKey;
      const candidateToken = String(body.turnstileToken ?? '').trim();

      if (!candidateSecret) {
        return c.json(
          {
            ok: false,
            reachable: false,
            secretValid: false,
            error: '请先填写或保存 Cloudflare Turnstile Secret Key 后再测试',
          },
          400
        );
      }

      const form = new URLSearchParams();
      form.set('secret', candidateSecret);
      form.set('response', candidateToken || 'nebulaloom-connectivity-probe');
      const ip = extractClientIp(c);
      if (ip && ip !== 'local') {
        form.set('remoteip', ip);
      }

      let verifyData: { success?: boolean; hostname?: string; 'error-codes'?: string[] } = {};
      try {
        const res = await turnstileVerifyFetch(
          'https://challenges.cloudflare.com/turnstile/v0/siteverify',
          {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: form.toString(),
            signal: AbortSignal.timeout(8000),
          }
        );
        verifyData = (await res.json().catch(() => ({}))) as {
          success?: boolean;
          hostname?: string;
          'error-codes'?: string[];
        };
      } catch (fetchErr) {
        return c.json({
          ok: false,
          mode: candidateToken ? 'live-token' : 'probe',
          reachable: false,
          secretValid: false,
          message: `无法连接 Cloudflare siteverify 服务（${fetchErr instanceof Error ? fetchErr.message : String(fetchErr)}），开启后可能导致全站无法登录`,
        });
      }

      const errorCodes = Array.isArray(verifyData['error-codes']) ? verifyData['error-codes'] : [];
      const secretInvalid =
        errorCodes.includes('invalid-input-secret') || errorCodes.includes('missing-input-secret');

      if (candidateToken) {
        if (verifyData.success === true) {
          return c.json({
            ok: true,
            mode: 'live-token',
            reachable: true,
            secretValid: true,
            hostname: verifyData.hostname ?? null,
            message: `实测人机验证通过${verifyData.hostname ? `（域名：${verifyData.hostname}）` : ''}，Site Key、Secret Key 与当前域名完全匹配，可安全开启`,
          });
        }
        return c.json({
          ok: false,
          mode: 'live-token',
          reachable: true,
          secretValid: !secretInvalid,
          errorCodes,
          message: secretInvalid
            ? 'Cloudflare 拒绝了当前 Secret Key（invalid-input-secret），请核对并重新粘贴完整密钥'
            : `实测校验未通过（${errorCodes.join(', ') || 'unknown'}），请检查 Cloudflare 域名绑定或重新验证`,
        });
      }

      if (secretInvalid) {
        return c.json({
          ok: false,
          mode: 'probe',
          reachable: true,
          secretValid: false,
          errorCodes,
          message: 'Cloudflare 拒绝了当前 Secret Key（invalid-input-secret），请核对并重新粘贴完整密钥',
        });
      }

      return c.json({
        ok: true,
        mode: 'probe',
        reachable: true,
        secretValid: true,
        errorCodes,
        message: 'Cloudflare 连通性与 Secret Key 格式校验通过；建议点击「现场试跑人机验证」确认域名绑定无误后再开启',
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/security/audit', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 80) || 80));
      if (principal.isServerAdmin !== false) {
        kernel.policy.assertAllowed({ principal, requiredPermission: 'core.audit.read' });
        return c.json({
          scope: 'global',
          entries: kernel.audit.list(limit),
          chainVerification: kernel.audit.verifyChain(),
        });
      }

      // Workspace admin / sandbox visitor: allow viewing strictly personal / private-sandbox audit entries only
      const isWorkspaceAdmin =
        principal.permissions.includes('*') ||
        principal.permissions.includes('core.audit.read') ||
        principal.roles.includes('owner') ||
        principal.roles.includes('admin');
      if (!isWorkspaceAdmin) {
        const err = new Error('需要工作区管理员权限才能查看本沙箱审计日志');
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const isSharedWs =
        principal.workspaceId === 'ws_default' || principal.workspaceId === 'ws_public_lobby';
      const filtered = kernel.audit
        .allChronological()
        .filter(
          (entry) =>
            entry.actorId === principal.id ||
            (!isSharedWs && entry.workspaceId === principal.workspaceId)
        )
        .slice(-limit)
        .reverse();

      return c.json({
        scope: 'sandbox',
        entries: filtered,
        chainVerification: kernel.audit.verifyChain(),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/security/egress-test', async (c) => {
    try {
      // Pure local rule simulation (zero network requests or side effects) — open to any authenticated user
      await requirePrincipal(c);
      const body = (await c.req.json()) as {
        url: string;
        allowedHosts?: string[];
        allowPrivateNetwork?: boolean;
      };
      const result = kernel.egress.checkUrl(body.url, {
        allowedHosts: body.allowedHosts ?? ['api.deepseek.com'],
        allowPrivateNetwork: Boolean(body.allowPrivateNetwork),
      });
      return c.json(result);
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== AI Harness & Model Gateway ====================

  app.get('/api/harness/models', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      return c.json({ models: modelGateway.listModels(principal.workspaceId) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/harness/models', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as Parameters<ModelGateway['upsertModel']>[0];
      const saved = await modelGateway.upsertModel(body, principal);
      return c.json({ model: saved, models: modelGateway.listModels(principal.workspaceId) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/harness/models/discover', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as Parameters<ModelGateway['discoverRemoteModels']>[0];
      const result = await modelGateway.discoverRemoteModels(body, principal.workspaceId);
      return c.json(result);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/harness/models/:id/test', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const result = await modelGateway.testModel(c.req.param('id'), principal);
      return c.json(result);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.delete('/api/harness/models/:id', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      await modelGateway.deleteModel(c.req.param('id'), principal);
      return c.json({ ok: true, models: modelGateway.listModels(principal.workspaceId) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/harness/sessions', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      return c.json({ sessions: agentHarness.listSessions(principal) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/harness/chat', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as {
        message: string;
        sessionId?: string;
        modelId?: string;
        containsSensitiveData?: boolean;
      };
      const turn = await agentHarness.runTurn({
        principal,
        message: body.message,
        sessionId: body.sessionId,
        modelId: body.modelId,
        containsSensitiveData: body.containsSensitiveData,
      });
      return c.json(turn);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/harness/chat/stream', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as {
        message: string;
        sessionId?: string;
        modelId?: string;
        containsSensitiveData?: boolean;
      };
      if (!body.message || !String(body.message).trim()) {
        return c.json({ error: 'message 不能为空' }, 400);
      }

      const encoder = new TextEncoder();
      const abortSignal = c.req.raw.signal;

      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          let closed = false;
          const sendRaw = (chunk: string) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(chunk));
            } catch {
              closed = true;
            }
          };
          const sendEvent = (ev: unknown) => {
            sendRaw(`data: ${JSON.stringify(ev)}\n\n`);
          };

          // Flush SSE headers immediately through reverse proxies (nginx / Caddy)
          sendRaw(': nebulaloom-sse-ready\n\n');

          try {
            await agentHarness.runTurnStream({
              principal,
              message: String(body.message),
              sessionId: body.sessionId,
              modelId: body.modelId,
              containsSensitiveData: body.containsSensitiveData,
              signal: abortSignal,
              onEvent: (ev) => sendEvent(ev),
            });
          } catch (err) {
            if (!abortSignal.aborted) {
              const msg = err instanceof Error ? err.message : String(err);
              sendEvent({ type: 'error', error: msg });
            }
          } finally {
            if (!closed) {
              closed = true;
              try {
                controller.close();
              } catch {
                // ignore already closed stream
              }
            }
          }
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/harness/approvals', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      return c.json({ approvals: await agentHarness.listPendingApprovalsAsync(principal) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/harness/approvals/:ticketId/resolve', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as { decision: 'approve' | 'reject'; expectedArgsHash?: string };
      const outcome = await agentHarness.resolveApprovalTicket(
        c.req.param('ticketId'),
        body.decision,
        principal,
        { expectedArgsHash: body.expectedArgsHash }
      );
      return c.json(outcome);
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== Plugin Studio ====================

  app.get('/api/studio/catalog', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      pluginStudio.assertStudioAuthoringAllowed(principal);
      const canInstallWorkspace = kernel.policy.evaluate({
        principal,
        requiredPermission: 'core.plugins.manage',
      }).allowed;
      const enabledWorkspacePlugins = kernel
        .listPlugins(principal)
        .filter((p) => p.status === 'enabled')
        .map((p) => ({
          id: p.manifest.id,
          name: p.manifest.name,
          origin: p.origin,
          installScope: p.installScope ?? 'workspace',
          editable: p.origin !== 'official',
        }));
      return c.json({
        blueprints: pluginStudio.listBlueprints(),
        quickEnhancements: pluginStudio.listQuickEnhancements(),
        enabledWorkspacePlugins,
        canInstallWorkspace,
        canInstallPersonal: true,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/studio/drafts', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      pluginStudio.assertStudioAuthoringAllowed(principal);
      return c.json({ drafts: pluginStudio.listDrafts(principal) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/studio/drafts/blueprint', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json().catch(() => ({}))) as {
        blueprintId?: string;
        name?: string;
        description?: string;
        pluginId?: string;
      };
      const draft = await pluginStudio.createDraftFromBlueprint({
        blueprintId: body.blueprintId || 'custom-blank',
        name: body.name,
        description: body.description,
        pluginId: body.pluginId,
        principal,
      });
      return c.json({ draft }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/studio/drafts/import', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as {
        sourceCode: string;
        name?: string;
        prompt?: string;
      };
      const draft = await pluginStudio.createDraftFromSource({
        sourceCode: body.sourceCode,
        name: body.name,
        prompt: body.prompt,
        principal,
      });
      return c.json({ draft }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/studio/drafts/fork', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as {
        pluginId: string;
        mode?: 'edit' | 'fork';
        newName?: string;
      };
      const draft = await pluginStudio.forkInstalledPlugin({
        pluginId: body.pluginId,
        mode: body.mode ?? 'edit',
        newName: body.newName,
        principal,
      });
      return c.json({ draft }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.delete('/api/studio/drafts/:draftId', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      pluginStudio.assertStudioAuthoringAllowed(principal);
      const res = await pluginStudio.deleteDraft(c.req.param('draftId'), principal);
      return c.json(res);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.patch('/api/studio/drafts/:draftId/meta', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as {
        name?: string;
        description?: string;
        icon?: string;
        navLabel?: string;
        customTests?: Array<{
          id: string;
          name: string;
          kind: 'action' | 'tool';
          target: string;
          role?: 'owner' | 'manager' | 'member' | 'intern';
          payload: Record<string, unknown>;
          expectOk?: boolean;
          expectContains?: string;
        }>;
      };
      const draft = await pluginStudio.updateDraftVisualMeta({
        draftId: c.req.param('draftId'),
        ...body,
        principal,
      });
      return c.json({ draft });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/studio/drafts/:draftId/sandbox/boot', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json().catch(() => ({}))) as {
        mode?: 'sandbox' | 'live';
        allowLiveWrites?: boolean;
        allowLiveNetwork?: boolean;
        reset?: boolean;
        tab?: string;
        search?: string;
        role?: 'owner' | 'manager' | 'member' | 'intern';
      };
      const draftId = c.req.param('draftId');
      const state = await pluginStudio.getSandboxState(draftId, principal, {
        mode: body.mode,
        allowLiveWrites: body.allowLiveWrites,
        allowLiveNetwork: body.allowLiveNetwork,
        reset: body.reset,
      });
      let page: unknown = null;
      let pageError: string | undefined;
      if (state.setupOk && state.registeredActions.includes('render_page')) {
        try {
          const rendered = await pluginStudio.invokeSandboxAction(draftId, principal, {
            action: 'render_page',
            payload: { tab: body.tab ?? 'all', search: body.search ?? '' },
            role: body.role,
            mode: body.mode,
            allowLiveWrites: body.allowLiveWrites,
            allowLiveNetwork: body.allowLiveNetwork,
          });
          page = rendered.result;
          return c.json({ state: rendered.state, page });
        } catch (err) {
          pageError = err instanceof Error ? err.message : String(err);
        }
      }
      return c.json({ state, page, pageError });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/studio/drafts/:draftId/sandbox/state', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const state = await pluginStudio.getSandboxState(c.req.param('draftId'), principal);
      return c.json({ state });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/studio/drafts/:draftId/sandbox/action', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as {
        action: string;
        payload?: Record<string, unknown>;
        role?: 'owner' | 'manager' | 'member' | 'intern';
        mode?: 'sandbox' | 'live';
        allowLiveWrites?: boolean;
        allowLiveNetwork?: boolean;
        refreshPage?: boolean;
        tab?: string;
        search?: string;
      };
      const draftId = c.req.param('draftId');
      const outcome = await pluginStudio.invokeSandboxAction(draftId, principal, {
        action: body.action,
        payload: body.payload,
        role: body.role,
        mode: body.mode,
        allowLiveWrites: body.allowLiveWrites,
        allowLiveNetwork: body.allowLiveNetwork,
      });
      let page: unknown = undefined;
      let latestState = outcome.state;
      if (body.refreshPage && outcome.state.registeredActions.includes('render_page')) {
        const rendered = await pluginStudio.invokeSandboxAction(draftId, principal, {
          action: 'render_page',
          payload: { tab: body.tab ?? 'all', search: body.search ?? '' },
          role: body.role,
          mode: body.mode,
          allowLiveWrites: body.allowLiveWrites,
          allowLiveNetwork: body.allowLiveNetwork,
        });
        page = rendered.result;
        latestState = rendered.state;
      }
      return c.json({ result: outcome.result, durationMs: outcome.durationMs, state: latestState, page });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/studio/drafts/:draftId/sandbox/tool', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as {
        tool: string;
        args?: Record<string, unknown>;
        role?: 'owner' | 'manager' | 'member' | 'intern';
        mode?: 'sandbox' | 'live';
        allowLiveWrites?: boolean;
        allowLiveNetwork?: boolean;
      };
      const outcome = await pluginStudio.invokeSandboxTool(c.req.param('draftId'), principal, body);
      return c.json(outcome);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/studio/drafts/:draftId/test', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json().catch(() => ({}))) as {
        mode?: 'sandbox' | 'live';
        customCases?: Array<{
          id: string;
          name: string;
          kind: 'action' | 'tool';
          target: string;
          role?: 'owner' | 'manager' | 'member' | 'intern';
          payload: Record<string, unknown>;
          expectOk?: boolean;
          expectContains?: string;
        }>;
      };
      const outcome = await pluginStudio.runDraftTestSuite(c.req.param('draftId'), principal, body);
      return c.json(outcome);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/studio/generate', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as {
        prompt: string;
        name?: string;
        pluginId?: string;
        attachToImSlot?: boolean;
        modelId?: string;
      };
      const draft = await pluginStudio.generateDraft({ ...body, principal });
      return c.json({ draft });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/studio/generate/stream', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      pluginStudio.assertStudioAuthoringAllowed(principal);
      const body = (await c.req.json()) as {
        prompt: string;
        name?: string;
        pluginId?: string;
        attachToImSlot?: boolean;
        modelId?: string;
      };
      if (!body.prompt || !String(body.prompt).trim()) {
        return c.json({ error: 'prompt is required' }, 400);
      }

      const encoder = new TextEncoder();
      const abortSignal = c.req.raw.signal;
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          let closed = false;
          const sendRaw = (chunk: string) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(chunk));
            } catch {
              closed = true;
            }
          };
          const sendEvent = (ev: unknown) => {
            sendRaw(`data: ${JSON.stringify(ev)}\n\n`);
          };
          sendRaw(': nebulaloom-studio-sse-ready\n\n');

          try {
            await pluginStudio.generateDraftStream({
              ...body,
              prompt: String(body.prompt).trim(),
              principal,
              signal: abortSignal,
              onEvent: (ev) => sendEvent(ev),
            });
          } catch (err) {
            if (!abortSignal.aborted) {
              sendEvent({ type: 'error', error: err instanceof Error ? err.message : String(err) });
            }
          } finally {
            if (!closed) {
              closed = true;
              try {
                controller.close();
              } catch {
                // already closed
              }
            }
          }
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/studio/drafts/:draftId/refine/stream', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      pluginStudio.assertStudioAuthoringAllowed(principal);
      const draftId = c.req.param('draftId');
      pluginStudio.assertDraftAccess(draftId, principal);
      const body = (await c.req.json()) as {
        instruction: string;
        sourceCode?: string;
        modelId?: string;
      };
      if (!body.instruction || !String(body.instruction).trim()) {
        return c.json({ error: 'instruction is required' }, 400);
      }

      const encoder = new TextEncoder();
      const abortSignal = c.req.raw.signal;
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          let closed = false;
          const sendRaw = (chunk: string) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(chunk));
            } catch {
              closed = true;
            }
          };
          const sendEvent = (ev: unknown) => {
            sendRaw(`data: ${JSON.stringify(ev)}\n\n`);
          };
          sendRaw(': nebulaloom-studio-sse-ready\n\n');

          try {
            await pluginStudio.refineDraftStream({
              draftId,
              instruction: String(body.instruction).trim(),
              currentSourceCode: body.sourceCode,
              modelId: body.modelId,
              principal,
              signal: abortSignal,
              onEvent: (ev) => sendEvent(ev),
            });
          } catch (err) {
            if (!abortSignal.aborted) {
              sendEvent({ type: 'error', error: err instanceof Error ? err.message : String(err) });
            }
          } finally {
            if (!closed) {
              closed = true;
              try {
                controller.close();
              } catch {
                // already closed
              }
            }
          }
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/studio/drafts/:draftId/validate', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      pluginStudio.assertStudioAuthoringAllowed(principal);
      const body = (await c.req.json().catch(() => ({}))) as { sourceCode?: string };
      const draft = await pluginStudio.validateDraftAsync(
        c.req.param('draftId'),
        body.sourceCode,
        principal
      );
      return c.json({ draft });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/studio/drafts/:draftId/revert', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      pluginStudio.assertStudioAuthoringAllowed(principal);
      const body = (await c.req.json()) as { version: number };
      const draft = await pluginStudio.revertDraftRevision(
        c.req.param('draftId'),
        Number(body.version),
        principal
      );
      return c.json({ draft });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/studio/drafts/:draftId/publish', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json().catch(() => ({}))) as {
        installScope?: 'workspace' | 'personal';
        autoEnable?: boolean;
      };
      const outcome = await pluginStudio.publishDraft(c.req.param('draftId'), principal, {
        autoEnable: body.autoEnable ?? true,
        installScope: body.installScope,
      });
      return c.json(outcome);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/studio/drafts/:draftId/publish-hub', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      kernel.policy.assertAllowed({ principal, requiredPermission: 'core.plugins.manage' });
      const draft = await pluginStudio.validateDraftAsync(
        c.req.param('draftId'),
        undefined,
        principal
      );
      if (!draft.sandboxCompileOk || !draft.scanReport?.passed) {
        return c.json({ error: '插件未通过沙箱编译、Dry-Run 或静态安全扫描，禁止推送到 Hub' }, 400);
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        visibility?: 'public-free' | 'commercial' | 'private';
        priceCents?: number;
        orgId?: string;
        releaseNotes?: string;
      };
      const result = await hubClient.publishSourceToHub(
        {
          sourceCode: draft.sourceCode,
          visibility: body.visibility ?? 'public-free',
          priceCents: body.priceCents,
          orgId: body.orgId,
          releaseNotes: body.releaseNotes ?? `Published from NebulaLoom Plugin Studio`,
        },
        principal
      );
      return c.json(result, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== Central Hub Federation Routes ====================

  app.get('/api/hub/config', async (c) => {
    try {
      await requirePrincipal(c);
      return c.json({ config: hubClient.getConfig() });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/hub/config', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as {
        hubUrl?: string;
        apiToken?: string;
        orgAccessToken?: string;
        registries?: Array<{
          id: string;
          name?: string;
          url: string;
          enabled?: boolean;
          priority?: number;
          apiToken?: string;
          orgAccessToken?: string;
        }>;
      };
      const config = await hubClient.configureAndSync(body, principal);
      return c.json({ config });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/hub/registries', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as {
        id: string;
        name?: string;
        url: string;
        enabled?: boolean;
        priority?: number;
        apiToken?: string;
        orgAccessToken?: string;
      };
      const config = await hubClient.upsertRegistry(body, principal);
      return c.json({ config }, 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.delete('/api/hub/registries/:id', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const config = await hubClient.removeRegistry(c.req.param('id'), principal);
      return c.json({ config });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/hub/updates', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      kernel.policy.assertAllowed({ principal, requiredPermission: 'core.plugins.manage' });
      const report = await hubClient.checkPluginUpdates();
      return c.json(report);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/hub/catalog', async (c) => {
    try {
      await requirePrincipal(c);
      const q = c.req.query('q');
      const registryId = c.req.query('registry');
      const catalog = await hubClient.fetchCatalog(q, registryId);
      return c.json(catalog);
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/hub/install', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json()) as {
        pluginId: string;
        version?: string;
        registryId?: string;
        licenseToken?: string;
        autoEnable?: boolean;
        approvePermissionDiff?: boolean;
      };
      const installed = await hubClient.installPluginFromHub(body.pluginId, principal, {
        version: body.version,
        registryId: body.registryId,
        licenseToken: body.licenseToken,
        autoEnable: body.autoEnable ?? true,
        approvePermissionDiff: Boolean(body.approvePermissionDiff),
      });
      return c.json(installed, installed.status === 'pending_approval' ? 202 : 201);
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== Platform Ops APIs (Zero-Content, Super-Admin Only) ====================

  registerPlatformOpsRoutes(app, {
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
    getActiveWsCount: () => wsActiveCountProvider(),
    disconnectUserSockets: (userId, reason) => wsDisconnectUserHook(userId, reason),
    disconnectWorkspaceSockets: (workspaceId, reason) =>
      wsDisconnectWorkspaceHook(workspaceId, reason),
  });

  // ==================== Self-Hosted Client Update Mirror (/updates/*) ====================

  registerClientUpdateMirrorRoutes(app, {
    clientUpdateDir,
    clientUpdateBaseUrl: clientUpdateMirrorBaseUrl,
    updateCdnBaseUrl: clientUpdateCdnBaseUrl,
  });

  // ==================== Static Web Client Shell ====================

  const webDistDir = options.webDistDir ? resolve(options.webDistDir) : null;
  if (webDistDir && existsSync(join(webDistDir, 'index.html'))) {
    const hasOpsHtml = existsSync(join(webDistDir, 'ops.html'));
    const isOpsHostRequest = (c: { req: { header: (k: string) => string | undefined; path: string } }) => {
      if (!hasOpsHtml) return false;
      const reqHost = (c.req.header('x-forwarded-host') || c.req.header('host') || '')
        .split(',')[0]
        ?.trim()
        .toLowerCase()
        .replace(/:\d+$/, '');
      if (opsDomain && reqHost === opsDomain) return true;
      if (reqHost && reqHost.startsWith('ops.')) return true;
      return c.req.path === '/ops' || c.req.path.startsWith('/ops/');
    };

    app.get('*', (c) => {
      const opsTarget = isOpsHostRequest(c);
      const reqPath = c.req.path === '/' ? (opsTarget ? '/ops.html' : '/index.html') : c.req.path;
      const safePath = resolve(webDistDir, `.${reqPath}`);
      if (
        safePath.startsWith(webDistDir) &&
        existsSync(safePath) &&
        !(opsTarget && reqPath === '/index.html')
      ) {
        const ext = extname(safePath);
        const content = readFileSync(safePath);
        const isHtml = ext === '.html';
        const isHashedAsset = reqPath.startsWith('/assets/');
        return new Response(content, {
          headers: {
            'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
            'Cache-Control': isHtml
              ? 'no-cache, no-store, must-revalidate'
              : isHashedAsset
                ? 'public, max-age=31536000, immutable'
                : 'public, max-age=300',
            ...(isHtml ? { Pragma: 'no-cache' } : {}),
            ...(opsTarget && isHtml ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}),
          },
        });
      }
      // Missing hashed JS/CSS chunks after a deploy must return 404 (not index.html) so clients cleanly auto-reload
      if (reqPath.startsWith('/assets/')) {
        return new Response('Asset not found (stale build hash)', {
          status: 404,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        });
      }
      const fallbackHtml = readFileSync(
        join(webDistDir, opsTarget && hasOpsHtml ? 'ops.html' : 'index.html')
      );
      return new Response(fallbackHtml, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          Pragma: 'no-cache',
          ...(opsTarget ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}),
        },
      });
    });
  }

  // ==================== Listen + WebSocket Multiplexer ====================

  const listen: ServerBundle['listen'] = async ({
    host,
    port,
    bootstrapToken,
    allowUnsafePublicNoAuth,
  }) => {
    // Layer 1 Secure-by-Default Guard!
    kernel.assertSafeToBind(host, { bootstrapToken, allowUnsafePublicNoAuth });

    const server = serve({
      fetch: app.fetch,
      hostname: host,
      port,
    });

    const wss = new WebSocketServer({ noServer: true });
    interface WsClientMeta {
      userId: string;
      workspaceId: string;
      isAlive: boolean;
      lastActivityAt: number;
    }
    const clients = new Map<WebSocket, WsClientMeta>();
    const MAX_WS_BUFFERED_BYTES = 4 * 1024 * 1024;

    const safeWsSend = (ws: WebSocket, payload: string): boolean => {
      if (ws.readyState !== 1) return false;
      if (ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) {
        clients.delete(ws);
        try {
          ws.terminate();
        } catch {
          // ignore
        }
        return false;
      }
      try {
        ws.send(payload);
        return true;
      } catch {
        clients.delete(ws);
        try {
          ws.terminate();
        } catch {
          // ignore
        }
        return false;
      }
    };

    const sendResumeReply = async (
      ws: WebSocket,
      meta: WsClientMeta,
      afterEventSeq: number,
      clientInstanceId?: string,
      limit = 200
    ): Promise<void> => {
      try {
        const res = await kernel.getRealtimeEventsSince({
          workspaceId: meta.workspaceId,
          userId: meta.userId,
          afterEventSeq,
          limit,
        });
        if (ws.readyState !== 1) return;
        if (clientInstanceId && clientInstanceId !== res.instanceId) {
          safeWsSend(
            ws,
            JSON.stringify({
              topic: 'ws.resync_required',
              reason: 'instance_changed',
              latestEventSeq: res.latestSeq,
              earliestEventSeq: res.earliestSeq,
              instanceId: res.instanceId,
              serverTime: Date.now(),
            })
          );
          return;
        }
        if (res.gap) {
          safeWsSend(
            ws,
            JSON.stringify({
              topic: 'ws.resync_required',
              reason: 'cursor_gap',
              latestEventSeq: res.latestSeq,
              earliestEventSeq: res.earliestSeq,
              instanceId: res.instanceId,
              serverTime: Date.now(),
            })
          );
          return;
        }
        safeWsSend(
          ws,
          JSON.stringify({
            topic: 'ws.replay',
            events: res.events,
            latestEventSeq: res.latestSeq,
            earliestEventSeq: res.earliestSeq,
            nextEventSeq: res.nextEventSeq,
            hasMore: res.hasMore,
            instanceId: res.instanceId,
            serverTime: Date.now(),
          })
        );
      } catch {
        safeWsSend(
          ws,
          JSON.stringify({
            topic: 'ws.resync_required',
            reason: 'replay_error',
            latestEventSeq: kernel.getRealtimeCursor().latestSeq,
            instanceId: kernel.instanceFingerprint,
            serverTime: Date.now(),
          })
        );
      }
    };

    // Server-side RFC 6455 liveness sweep: detects and terminates zombie mobile/NAT sockets
    const wsHeartbeatTimer = setInterval(() => {
      const now = Date.now();
      for (const [ws, meta] of clients.entries()) {
        if (ws.readyState !== 1) {
          clients.delete(ws);
          continue;
        }
        if (!meta.isAlive && now - meta.lastActivityAt > 25_000) {
          clients.delete(ws);
          try {
            ws.terminate();
          } catch {
            // ignore
          }
          continue;
        }
        meta.isAlive = false;
        try {
          ws.ping();
        } catch {
          clients.delete(ws);
          try {
            ws.terminate();
          } catch {
            // ignore
          }
        }
      }
    }, 20_000);
    wsHeartbeatTimer.unref?.();

    server.on('upgrade', async (req, socket, head) => {
      try {
        const urlObj = new URL(req.url ?? '/', `http://${host}:${port}`);

        const writeUpgradeJsonError = (
          statusCode: number,
          statusText: string,
          payload: { ok: false; code: string; error: string; botId?: string; botName?: string }
        ) => {
          const body = JSON.stringify(payload);
          socket.end(
            `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
              `Content-Type: application/json; charset=utf-8\r\n` +
              `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n` +
              `X-OpenClaw-Error-Code: ${payload.code}\r\n` +
              `Connection: close\r\n\r\n` +
              body
          );
        };

        // OpenClaw Channel Bidirectional WebSocket Stream (/ws/openclaw or /api/openclaw/v1/stream)
        if (urlObj.pathname === '/ws/openclaw' || urlObj.pathname === '/api/openclaw/v1/stream') {
          const cap = kernel.getCapability<OpenClawChannelCapabilityV1>('cap:openclaw/v1');
          if (!cap) {
            writeUpgradeJsonError(503, 'Service Unavailable', {
              ok: false,
              code: 'plugin_disabled',
              error: 'official.openclaw 插件未启用',
            });
            return;
          }
          const authHeader =
            typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
          const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
            ? authHeader.slice(7).trim()
            : null;
          const queryToken = urlObj.searchParams.get('token')?.trim() || null;
          const botIdHint =
            urlObj.searchParams.get('botId')?.trim() ||
            (typeof req.headers['x-openclaw-bot-id'] === 'string'
              ? req.headers['x-openclaw-bot-id'].trim()
              : null);
          const botToken = queryToken ?? bearerToken ?? '';
          const verified = cap.verifyBotToken
            ? await cap.verifyBotToken(botToken, { botIdHint, recordFailure: true })
            : botToken
              ? await cap.authenticateBotToken(botToken).then((b) =>
                  b
                    ? ({ ok: true as const, bot: b })
                    : ({
                        ok: false as const,
                        status: 401 as const,
                        code: 'invalid_token' as const,
                        message: 'Invalid or disabled OpenClaw bot token',
                      })
                )
              : {
                  ok: false as const,
                  status: 401 as const,
                  code: 'missing_token' as const,
                  message: 'Missing OpenClaw bot token',
                };
          if (!verified.ok) {
            writeUpgradeJsonError(401, 'Unauthorized', {
              ok: false,
              code: verified.code,
              error: verified.message,
              ...('botId' in verified && verified.botId
                ? { botId: verified.botId, botName: verified.botName }
                : {}),
            });
            return;
          }
          const bot = verified.bot;
          wss.handleUpgrade(req, socket, head, (ws) => {
            const detach = cap.attachChannelStream(
              bot.id,
              (frame) => {
                if (ws.readyState === 1) {
                  ws.send(JSON.stringify(frame));
                }
              },
              (closeCode = 4401, closeReason = 'disconnected') => {
                try {
                  ws.close(closeCode, closeReason);
                } catch {
                  ws.terminate();
                }
              }
            );
            ws.send(
              JSON.stringify({
                type: 'hello',
                bot,
                serverVersion,
                ts: Date.now(),
              })
            );
            ws.on('message', async (raw) => {
              try {
                const msg = JSON.parse(String(raw)) as {
                  type?: string;
                  requestId?: string;
                  channelId?: string;
                  status?: 'thinking' | 'processing' | 'done' | 'idle' | 'error';
                  detail?: string;
                  text?: string;
                  replyToId?: string;
                  card?: Parameters<OpenClawChannelCapabilityV1['sendBotMessage']>[1]['card'];
                  attachments?: Parameters<OpenClawChannelCapabilityV1['sendBotMessage']>[1]['attachments'];
                };
                if (msg.type === 'ping' && ws.readyState === 1) {
                  ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
                } else if (msg.type === 'status' && msg.channelId && msg.status) {
                  await cap.reportBotStatus?.(bot.id, {
                    channelId: msg.channelId,
                    status: msg.status,
                    detail: msg.detail,
                  });
                } else if (msg.type === 'send' && msg.channelId) {
                  try {
                    const sent = await cap.sendBotMessage(bot.id, {
                      channelId: msg.channelId,
                      text: msg.text,
                      card: msg.card,
                      attachments: msg.attachments,
                      replyToId: msg.replyToId,
                    });
                    if (ws.readyState === 1) {
                      ws.send(JSON.stringify({ type: 'send_result', requestId: msg.requestId, ...sent }));
                    }
                  } catch (sendErr) {
                    if (ws.readyState === 1) {
                      ws.send(
                        JSON.stringify({
                          type: 'send_result',
                          requestId: msg.requestId,
                          ok: false,
                          error: sendErr instanceof Error ? sendErr.message : String(sendErr),
                        })
                      );
                    }
                  }
                }
              } catch {
                // ignore malformed JSON frames
              }
            });
            ws.on('close', () => detach());
            ws.on('error', () => detach());
          });
          return;
        }

        if (urlObj.pathname !== '/ws') {
          socket.destroy();
          return;
        }
        const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
        const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
          ? authHeader.slice(7).trim()
          : null;
        const cookieHeader = req.headers.cookie ?? '';
        const cookieMatch =
          cookieHeader.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`)) ??
          cookieHeader.match(new RegExp(`(?:^|;\\s*)${LEGACY_SESSION_COOKIE}=([^;]+)`));
        const queryToken = urlObj.searchParams.get('token')?.trim() || null;
        const queryWs = urlObj.searchParams.get('workspaceId')?.trim() || null;
        const token = queryToken ?? bearerToken ?? cookieMatch?.[1] ?? null;
        const principal = await kernel.resolvePrincipal(token, queryWs);
        if (!principal) {
          socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          const meta: WsClientMeta = {
            userId: principal.id,
            workspaceId: principal.workspaceId,
            isAlive: true,
            lastActivityAt: Date.now(),
          };
          clients.set(ws, meta);
          const cursor = kernel.getRealtimeCursor();
          safeWsSend(
            ws,
            JSON.stringify({
              topic: 'ws.connected',
              userId: principal.id,
              workspaceId: principal.workspaceId,
              latestEventSeq: cursor.latestSeq,
              earliestEventSeq: cursor.earliestSeq,
              instanceId: cursor.instanceId,
              protocolVersion: 2,
              serverTime: Date.now(),
            })
          );

          // Optional immediate catch-up if client passes ?afterEventSeq= in WS query string
          const queryAfterSeq = Number.parseInt(
            urlObj.searchParams.get('afterEventSeq') ?? '0',
            10
          );
          const queryInstanceId = urlObj.searchParams.get('instanceId')?.trim() || undefined;
          if (Number.isFinite(queryAfterSeq) && queryAfterSeq > 0) {
            void sendResumeReply(ws, meta, queryAfterSeq, queryInstanceId);
          }

          ws.on('pong', () => {
            meta.isAlive = true;
            meta.lastActivityAt = Date.now();
          });

          ws.on('message', (raw) => {
            meta.isAlive = true;
            meta.lastActivityAt = Date.now();
            try {
              const msg = JSON.parse(String(raw)) as {
                type?: string;
                id?: string | number;
                afterEventSeq?: number;
                instanceId?: string;
                limit?: number;
              };
              if (msg.type === 'ping') {
                safeWsSend(
                  ws,
                  JSON.stringify({
                    topic: 'ws.pong',
                    id: msg.id,
                    ts: Date.now(),
                    latestEventSeq: kernel.getRealtimeCursor().latestSeq,
                  })
                );
              } else if (msg.type === 'resume') {
                const afterSeq = Math.max(0, Math.floor(Number(msg.afterEventSeq) || 0));
                const limit =
                  typeof msg.limit === 'number' && Number.isFinite(msg.limit)
                    ? Math.min(500, Math.max(1, Math.floor(msg.limit)))
                    : 200;
                const inst = typeof msg.instanceId === 'string' ? msg.instanceId.trim() : undefined;
                void sendResumeReply(ws, meta, afterSeq, inst, limit);
              }
            } catch {
              // ignore non-JSON client frames
            }
          });
          ws.on('close', () => clients.delete(ws));
          ws.on('error', () => clients.delete(ws));
        });
      } catch {
        socket.destroy();
      }
    });

    const unsubRealtime = kernel.onRealtimeEvent((event) => {
      const payload = JSON.stringify(event);
      const isGlobal = event.workspaceId === GLOBAL_WORKSPACE_ID;
      for (const [ws, meta] of clients.entries()) {
        if (ws.readyState !== 1) continue;
        if (isGlobal) {
          if (!event.targetUserIds || !event.targetUserIds.includes(meta.userId)) continue;
        } else {
          if (event.workspaceId && event.workspaceId !== meta.workspaceId) continue;
          if (event.targetUserIds && !event.targetUserIds.includes(meta.userId)) continue;
        }
        safeWsSend(ws, payload);
      }
    });

    const disconnectUserSockets = (
      userId: string,
      reason = 'Password reset — please sign in again'
    ) => {
      for (const [ws, meta] of clients.entries()) {
        if (meta.userId === userId) {
          try {
            ws.close(4401, reason);
          } catch {
            ws.terminate();
          }
          clients.delete(ws);
        }
      }
    };

    const disconnectWorkspaceSockets = (
      workspaceId: string,
      reason = 'Workspace status changed'
    ) => {
      for (const [ws, meta] of clients.entries()) {
        if (meta.workspaceId === workspaceId) {
          try {
            ws.close(4403, reason);
          } catch {
            ws.terminate();
          }
          clients.delete(ws);
        }
      }
    };

    wsActiveCountProvider = () => clients.size;
    wsDisconnectUserHook = disconnectUserSockets;
    wsDisconnectWorkspaceHook = disconnectWorkspaceSockets;

    let localAdminSock: LocalAdminSocketHandle | null = null;
    if (options.enableLocalAdminSocket) {
      const sockPath = resolveLocalAdminSocketPath(options.dataDir, options.localAdminSocketPath);
      try {
        localAdminSock = await startLocalAdminSocketServer({
          socketPath: sockPath,
          onResetPassword: async (input) => {
            const idp = kernel.getIdentityProvider();
            if (!idp.resetPasswordLocal) {
              throw new Error('Multi-user auth plugin (official.auth-org) is not enabled');
            }
            const res = await idp.resetPasswordLocal(input);
            if (res.applied && res.userId) {
              disconnectUserSockets(res.userId);
            }
            return res;
          },
        });
      } catch (err) {
        console.warn(
          `[NebulaLoom Recovery] Could not bind local admin socket (${sockPath}):`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    const url = `http://${host}:${port}`;
    return {
      url,
      close: async () => {
        clearInterval(wsHeartbeatTimer);
        unsubRealtime();
        if (localAdminSock) {
          await localAdminSock.close();
          localAdminSock = null;
        }
        for (const ws of clients.keys()) {
          try {
            ws.terminate();
          } catch {
            // ignore
          }
        }
        clients.clear();
        for (const ws of wss.clients) {
          try {
            ws.terminate();
          } catch {
            // ignore
          }
        }
        wss.close();
        await new Promise<void>((res) => server.close(() => res()));
        await kernel.close();
      },
    };
  };

  return { app, kernel, modelGateway, agentHarness, pluginStudio, hubClient, listen };
}
