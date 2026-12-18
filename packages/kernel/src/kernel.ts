import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { basename, resolve } from 'node:path';
import type {
  AiToolDeclaration,
  CapabilityProviderDescriptor,
  DirectoryProviderContract,
  DomainEventEnvelope,
  EntityExtensionDeclaration,
  EntityLink,
  EntityPreview,
  IdentityProviderContract,
  InstalledPluginRecord,
  InstanceIdentityPublic,
  IntentContribution,
  NavItem,
  PermissionDeclaration,
  PermissionDiff,
  PluginManifest,
  Principal,
  RealtimeEvent,
  ScheduledJobRecord,
  SlotContribution,
  WorkspaceSummary,
} from '@nebulaloom/protocol';
import {
  domainEventMatches,
  parseResourceUri,
  PluginManifestSchema,
  satisfiesSemverRange,
} from '@nebulaloom/protocol';
import type {
  DomainEventHandler,
  EntityPreviewResolver,
  NebulaLoomPlugin,
  PluginActionHandler,
  PluginContext,
  PluginDatabase,
  PluginHookHandler,
  PluginToolHandler,
  ScheduleJobOptions,
  ScheduledJobHandler,
} from '@nebulaloom/sdk';
import {
  assertSafeNetworkBinding,
  AuditLogger,
  computePermissionDiff,
  EgressGuard,
  generateSigningKeyPair,
  PolicyEngine,
  scanPluginSource,
  SecretVault,
  sha256Hex,
  verifyOfflineLicense,
  verifyPluginBundle,
  type SignedPluginEnvelope,
  type SigningKeyPair,
} from '@nebulaloom/security';
import { KernelDatabase, sanitizeSchemaName } from './db.js';
import type { SqlBackend } from './db-backend.js';
import { PluginScheduler } from './scheduler.js';
import {
  DEFAULT_WORKSPACE_ID,
  LOCAL_OWNER_PRINCIPAL,
  LocalSingleUserDirectoryProvider,
  LocalSingleUserIdentityProvider,
} from './default-identity.js';
import { InMemoryEventBus, type RealtimeEventBus } from './event-bus.js';
import { RealtimeEventJournal, type RealtimeReplayResult } from './realtime-journal.js';
import { PushGatewayService } from './push-gateway.js';
import { InMemoryEphemeralStore, type EphemeralStore } from './ephemeral.js';
import { loadSandboxedPluginModule } from './sandbox-worker.js';
import { GlobalSearchService, type SearchResultItem } from './search.js';
import {
  BlobStorageService,
  LocalFsStorageDriver,
  type StorageBackendDriver,
} from './storage.js';
import { createWorkerSandboxedPlugin } from './worker-sandbox.js';

export interface KernelOptions {
  /** Current Core SemVer version used for RFC-005 plugin minCoreVersion enforcement */
  coreVersion?: string;
  dataDir?: string;
  blobDir?: string;
  dbBackend?: SqlBackend;
  eventBus?: RealtimeEventBus;
  ephemeralStore?: EphemeralStore;
  storageDriver?: StorageBackendDriver;
  vaultMasterKey?: string;
  safeMode?: boolean;
  instanceFingerprint?: string;
  hubPublicKeyPem?: string;
  /** Optional demo Hub keypair for issuing verifiable dev/test licenses */
  devHubKeyPair?: SigningKeyPair;
  /** When true, dynamic Tier-2 plugins execute inside isolated worker_threads with watchdog kills */
  useWorkerThreadsForUntrusted?: boolean;
  maxBlobBytes?: number;
  maxWorkspaceStorageBytes?: number;
  pushFetchFn?: typeof fetch;
}

export interface RegisterPluginOptions {
  origin?: InstalledPluginRecord['origin'];
  signedEnvelope?: SignedPluginEnvelope;
  bundleSha256?: string;
  licenseToken?: string;
  grantedPermissions?: string[];
  grantedHosts?: string[];
  ownerUserId?: string;
}

interface InternalPluginEntry {
  plugin: NebulaLoomPlugin;
  record: InstalledPluginRecord;
  runtimeKind: 'native' | 'worker-threads' | 'vm';
  licenseToken?: string;
  db?: PluginDatabase;
  ctx?: PluginContext;
  disposers: Array<() => void>;
}

export interface RegisteredAiTool {
  pluginId: string;
  fullName: string;
  declaration: AiToolDeclaration;
  handler: PluginToolHandler;
}

export interface UiBootstrapPayload {
  authMode: 'local-single-user' | 'multi-user';
  safeMode: boolean;
  instanceFingerprint: string;
  principal: Principal | null;
  requiresSetupAdmin: boolean;
  workspaces: WorkspaceSummary[];
  activeWorkspace: WorkspaceSummary | null;
  canCreateWorkspace: boolean;
  allowMemberCreateWorkspace: boolean;
  publicSignupEnabled: boolean;
  guestQuickTryEnabled: boolean;
  deploymentMode?: 'self-hosted' | 'sandbox' | 'cloud-multi-tenant';
  publicLobby: { id: string; name: string; joined: boolean } | null;
  demoBanner: string | null;
  maxWorkspaceMembers?: number;
  guestTtlHours?: number;
  navItems: Array<NavItem & { pluginId: string }>;
  slots: Record<string, Array<SlotContribution & { pluginId: string }>>;
  intents: Array<IntentContribution & { pluginId: string }>;
  declaredPermissions: Array<PermissionDeclaration & { pluginId: string }>;
  plugins: InstalledPluginRecord[];
}

export class NebulaLoomKernel {
  readonly db: KernelDatabase;
  readonly eventBus: RealtimeEventBus;
  readonly realtimeJournal: RealtimeEventJournal;
  readonly pushGateway: PushGatewayService;
  readonly ephemeral: EphemeralStore;
  readonly vault: SecretVault;
  readonly policy: PolicyEngine;
  readonly egress: EgressGuard;
  readonly audit: AuditLogger;
  readonly search: GlobalSearchService;
  readonly storage: BlobStorageService;
  readonly scheduler: PluginScheduler;
  readonly safeMode: boolean;
  readonly coreVersion: string;
  readonly useWorkerThreadsForUntrusted: boolean;
  private _instanceFingerprint: string;
  private readonly hasExplicitInstanceFingerprint: boolean;
  get instanceFingerprint(): string {
    return this._instanceFingerprint;
  }
  readonly hubPublicKeyPem: string;
  /** Additional trusted Hub / Enterprise Private Registry Ed25519 public keys */
  private readonly trustedPublicKeys = new Map<string, string>();
  /** Available only in local dev/demo mode so users can test commercial offline licensing */
  readonly devHubPrivateKeyPem?: string;

  private readonly defaultIdentity = new LocalSingleUserIdentityProvider();
  private readonly defaultDirectory = new LocalSingleUserDirectoryProvider();

  private readonly plugins = new Map<string, InternalPluginEntry>();
  /** Workspace-scoped plugin enablement & config overrides: workspaceId -> pluginId -> state */
  private readonly workspacePluginStates = new Map<
    string,
    Map<string, { enabled: boolean; config: Record<string, unknown>; updatedAt: string }>
  >();
  private static readonly ESSENTIAL_WORKSPACE_PLUGINS = new Set<string>(['official.auth-org']);
  private readonly capabilities = new Map<
    string,
    Array<{ pluginId: string; providerKey: string; priority: number; seq: number; implementation: unknown }>
  >();
  private capabilityRegSeq = 0;
  private readonly entityPreviewResolvers = new Map<string, EntityPreviewResolver>();
  private readonly domainEventSubscribers = new Set<{
    pluginId: string;
    pattern: string;
    handler: DomainEventHandler;
  }>();
  private readonly hooks = new Map<string, Array<{ pluginId: string; handler: PluginHookHandler }>>();
  private readonly actions = new Map<string, { pluginId: string; handler: PluginActionHandler }>();
  private readonly tools = new Map<string, RegisteredAiTool>();
  private readonly declaredPermissions = new Map<
    string,
    PermissionDeclaration & { pluginId: string }
  >();
  private readonly slots = new Map<string, Array<SlotContribution & { pluginId: string }>>();
  private readonly entityExtensions = new Map<
    string,
    Array<EntityExtensionDeclaration & { pluginId: string }>
  >();
  private readonly realtimeListeners = new Set<(event: RealtimeEvent) => void>();
  private readonly topicSubscribers = new Map<string, Set<(payload: unknown) => void>>();
  private readonly activeWorkspaceAls = new AsyncLocalStorage<string>();
  private instanceIdentityCache: InstanceIdentityPublic | null = null;
  private instancePrivateKeyRef = 'ed25519_private_key';
  private unsubBus?: () => void;

  constructor(options: KernelOptions = {}) {
    this.db = new KernelDatabase(options.dbBackend ?? options.dataDir);
    this.eventBus = options.eventBus ?? new InMemoryEventBus();
    this.realtimeJournal = new RealtimeEventJournal(this.db);
    this.ephemeral = options.ephemeralStore ?? new InMemoryEphemeralStore();
    const masterKey =
      options.vaultMasterKey ??
      process.env.NEBULALOOM_VAULT_MASTER_KEY ??
      'nebulaloom-dev-vault-master-key-change-in-production';
    this.vault = new SecretVault(masterKey, this.db.createVaultStore());
    this.pushGateway = new PushGatewayService(this.db, this.vault, {
      fetchFn: options.pushFetchFn,
    });
    this.policy = new PolicyEngine();
    this.egress = new EgressGuard();
    this.audit = new AuditLogger();
    this.search = new GlobalSearchService(this.policy);
    // Cross-replica cache/index invalidation: evict any push-indexed doc immediately on ACL revocation
    this.eventBus.subscribe((event) => {
      if (event.topic === 'docs.acl.revoked' || event.topic === 'docs.external_share.revoked') {
        const p = (event.payload ?? {}) as { docId?: string; docIds?: string[] };
        if (p.docId) this.search.removeDocument('official.docs', `doc:${p.docId}`);
        if (Array.isArray(p.docIds)) {
          for (const did of p.docIds) this.search.removeDocument('official.docs', `doc:${did}`);
        }
      }
    });
    const resolvedBlobDir =
      options.blobDir ??
      (options.dataDir && options.dataDir !== ':memory:'
        ? basename(resolve(options.dataDir)) === 'pgdata'
          ? resolve(options.dataDir, '../blobs')
          : resolve(options.dataDir, 'blobs')
        : undefined);
    const resolvedStorageDriver: StorageBackendDriver | undefined =
      options.storageDriver ??
      (resolvedBlobDir ? new LocalFsStorageDriver(resolvedBlobDir) : undefined);
    this.storage = new BlobStorageService(this.db, sha256Hex(`storage:${masterKey}`), {
      maxFileBytes: options.maxBlobBytes,
      maxWorkspaceStorageBytes: options.maxWorkspaceStorageBytes,
      driver: resolvedStorageDriver,
    });
    this.scheduler = new PluginScheduler(
      this.db,
      <T>(wsId: string, fn: () => Promise<T>) => this.activeWorkspaceAls.run(wsId, fn)
    );
    this.safeMode = options.safeMode ?? false;
    this.coreVersion = (options.coreVersion ?? process.env.NEBULALOOM_CORE_VERSION ?? '0.1.12')
      .trim()
      .replace(/^v/i, '');
    this.useWorkerThreadsForUntrusted = options.useWorkerThreadsForUntrusted ?? false;
    const explicitInstanceId = (process.env.NEBULALOOM_INSTANCE_ID ?? '').trim();
    const deployMode = (process.env.NEBULALOOM_DEPLOYMENT_MODE ?? '').trim().toLowerCase();
    const publicDomainSeed = (process.env.NEBULALOOM_PUBLIC_DOMAIN ?? '').trim().toLowerCase();
    const fingerprintSeed = explicitInstanceId
      ? `nebulaloom-instance-id:${explicitInstanceId}`
      : (deployMode === 'cloud-multi-tenant' || deployMode === 'cloud') && publicDomainSeed
        ? `nebulaloom-cloud:${publicDomainSeed}:${options.dataDir ?? 'postgres'}`
        : `nebulaloom-instance:${options.dataDir ?? 'memory'}`;
    this.hasExplicitInstanceFingerprint = Boolean(options.instanceFingerprint || explicitInstanceId);
    this._instanceFingerprint =
      options.instanceFingerprint ?? sha256Hex(fingerprintSeed).slice(0, 24);

    if (options.hubPublicKeyPem) {
      this.hubPublicKeyPem = options.hubPublicKeyPem;
    } else {
      const pair = options.devHubKeyPair ?? generateSigningKeyPair();
      this.hubPublicKeyPem = pair.publicKeyPem;
      this.devHubPrivateKeyPem = pair.privateKeyPem;
    }
    this.trustedPublicKeys.set('default', this.hubPublicKeyPem);
  }

  /** Registers an additional trusted Ed25519 Hub or Private Enterprise Registry public key */
  trustPublicKey(keyId: string, publicKeyPem: string): void {
    this.trustedPublicKeys.set(keyId, publicKeyPem);
  }

  listTrustedPublicKeys(): string[] {
    return [...this.trustedPublicKeys.values()];
  }

  async init(): Promise<void> {
    await this.db.init();
    await this.ensureInstanceIdentity();
    const wsStates = await this.db.loadAllWorkspacePluginStates();
    for (const st of wsStates) {
      let wsMap = this.workspacePluginStates.get(st.workspaceId);
      if (!wsMap) {
        wsMap = new Map();
        this.workspacePluginStates.set(st.workspaceId, wsMap);
      }
      wsMap.set(st.pluginId, {
        enabled: st.enabled,
        config: st.config,
        updatedAt: st.updatedAt,
      });
    }
    await this.realtimeJournal.init();
    await this.pushGateway.init();
    await this.eventBus.init();
    await this.ephemeral.init();
    this.unsubBus = this.eventBus.subscribe((event) => this.dispatchLocalRealtime(event));

    const existingLogs = await this.db.loadAuditLogs();
    this.audit.hydrate(existingLogs);
    this.audit.setPersister((entry) => this.db.appendAuditLog(entry));

    // Register built-in zero-config core capabilities (priority -100 so plugins cleanly override defaults)
    this.registerCapabilityEntry('cap:identity/v1', 'core', this.defaultIdentity, {
      priority: -100,
      providerKey: 'core-local-identity',
    });
    this.registerCapabilityEntry('cap:directory/v1', 'core', this.defaultDirectory, {
      priority: -100,
      providerKey: 'core-local-directory',
    });
    this.registerCapabilityEntry('cap:storage/v1', 'core', this.storage, {
      priority: -100,
      providerKey: 'core-storage',
    });

    // Built-in live cross-plugin search aggregator (strictly ACL-filtered by GlobalSearchService!)
    this.search.registerProvider('core-aggregator', async (q, principal) => {
      const items: SearchResultItem[] = [];
      // 1. Enabled plugin navigation items (respects workspace-level plugin switches)
      for (const entry of this.plugins.values()) {
        if (!this.isPluginEnabledForWorkspace(principal.workspaceId, entry.record.manifest.id)) {
          continue;
        }
        for (const nav of entry.record.manifest.ui.navItems) {
          items.push({
            id: `nav:${nav.id}`,
            pluginId: entry.record.manifest.id,
            entityType: 'plugin',
            title: nav.label,
            snippet: entry.record.manifest.description,
            route: nav.route,
            requiredPermission: nav.requiredPermission,
          });
        }
      }
      // 2. Directory users
      if (this.policy.evaluate({ principal, requiredPermission: 'org.directory.read' }).allowed) {
        const users = await this.getDirectoryProvider().listUsers(principal.workspaceId);
        for (const u of users) {
          items.push({
            id: `user:${u.id}`,
            pluginId: 'official.auth-org',
            entityType: 'user',
            title: `${u.displayName} (@${u.username})`,
            snippet: `角色：${u.roles.join(', ')}`,
            route: '/org',
            requiredPermission: 'org.directory.read',
          });
        }
      }
      // 3. IM channels & messages
      if (this.isPluginEnabledForWorkspace(principal.workspaceId, 'official.im')) {
        try {
          const chRes = await this.invokeAction<{
            channels: Array<{ id: string; name: string; type: string; memberIds: string[] }>;
          }>('official.im', 'list_channels', {}, principal);
          for (const ch of chRes.channels) {
            items.push({
              id: `ch:${ch.id}`,
              pluginId: 'official.im',
              entityType: ch.type === 'direct' ? 'direct_chat' : 'group_chat',
              title: ch.name,
              snippet: `会话 ID: ${ch.id}`,
              route: '/im',
              requiredPermission: 'im.chat.read',
              allowedUserIds: ch.memberIds,
            });
            if (q) {
              const mRes = await this.invokeAction<{
                messages: Array<{ id: string; senderName: string; text?: string }>;
              }>('official.im', 'list_messages', { channelId: ch.id }, principal);
              for (const m of mRes.messages) {
                if (m.text && m.text.toLowerCase().includes(q)) {
                  items.push({
                    id: `msg:${m.id}`,
                    pluginId: 'official.im',
                    entityType: 'message',
                    title: `${ch.name} · ${m.senderName}`,
                    snippet: m.text,
                    route: '/im',
                    requiredPermission: 'im.chat.read',
                    allowedUserIds: ch.memberIds,
                  });
                }
              }
            }
          }
        } catch {
          // User lacks im.chat.read
        }
      }
      // 4. OA Approvals
      if (this.plugins.get('official.oa-approval')?.record.status === 'enabled') {
        try {
          const apRes = await this.invokeAction<{
            approvals: Array<{ id: string; title: string; reason: string; status: string; amount: number }>;
          }>('official.oa-approval', 'list_approvals', {}, principal);
          for (const ap of apRes.approvals) {
            items.push({
              id: `apr:${ap.id}`,
              pluginId: 'official.oa-approval',
              entityType: 'approval',
              title: `审批：${ap.title}`,
              snippet: `状态 ${ap.status} · ¥${ap.amount} · ${ap.reason}`,
              route: '/oa',
              requiredPermission: 'oa.approval.read',
            });
          }
        } catch {
          // User lacks oa.approval.read
        }
      }
      return items;
    });

    await this.audit.record({
      workspaceId: DEFAULT_WORKSPACE_ID,
      actorId: 'system',
      actorType: 'system',
      action: 'kernel.boot',
      decision: 'allow',
      metadata: {
        safeMode: this.safeMode,
        instanceFingerprint: this.instanceFingerprint,
      },
    });
    this.scheduler.start();
  }

  async close(): Promise<void> {
    this.scheduler.stop();
    // Gracefully tear down live plugins WITHOUT overwriting persisted enabled states
    for (const entry of this.plugins.values()) {
      if (entry.record.status === 'enabled') {
        if (entry.ctx && entry.plugin.teardown) {
          await Promise.resolve(entry.plugin.teardown(entry.ctx)).catch(() => {});
        }
        this.runDisposers(entry);
      }
    }
    this.unsubBus?.();
    await this.realtimeJournal.close();
    await this.eventBus.close();
    await this.ephemeral.close();
    await this.db.close();
  }

  /**
   * Restores persisted dynamic bundles (Studio / Hub plugins) and previous enabled/quarantined
   * plugin states across server restarts. Falls back to `defaultAutoEnable` on first-ever boot.
   */
  async rehydratePersistedPlugins(defaultAutoEnable: string[] = []): Promise<{
    restoredBundles: number;
    restoredEnabled: string[];
  }> {
    // 1. Re-load trusted hub keys persisted in core_hub_config
    const hubRows = await this.db.coreQuery<{ id: string; hub_public_key_pem: string | null }>(
      'SELECT id, hub_public_key_pem FROM core_hub_config'
    );
    for (const row of hubRows) {
      if (row.hub_public_key_pem) {
        this.trustPublicKey(`hub:${row.id}`, row.hub_public_key_pem);
      }
    }

    // 2. Re-load persisted dynamic Studio/Marketplace bundles using the SAME sandbox runtime factory as install/upgrade
    const bundles = await this.db.loadPluginBundles();
    let restoredBundles = 0;
    for (const b of bundles) {
      try {
        const { plugin, runtimeKind } = this.createUntrustedPluginRuntime(b.sourceCode, `${b.pluginId}.js`);
        const signedEnvelope = b.signedEnvelopeJson
          ? (JSON.parse(b.signedEnvelopeJson) as SignedPluginEnvelope)
          : undefined;
        await this.registerPlugin(plugin, {
          origin: b.origin as InstalledPluginRecord['origin'],
          signedEnvelope,
          bundleSha256: sha256Hex(b.sourceCode),
          ownerUserId: b.ownerUserId,
          runtimeKind,
          allowExistingLegacySchema: true,
        });
        restoredBundles++;
      } catch (err) {
        console.warn(
          `[rehydrate] Skipped persisted bundle "${b.pluginId}":`,
          err instanceof Error ? err.message : err
        );
      }
    }

    // 3. Restore persisted plugin statuses (or enable defaults on first boot)
    const savedStates = await this.db.loadPluginStates();
    const restoredEnabled: string[] = [];

    if (savedStates.length === 0) {
      for (const pid of defaultAutoEnable) {
        if (this.plugins.has(pid) && !this.safeMode) {
          await this.enablePlugin(pid, LOCAL_OWNER_PRINCIPAL).catch((err) => {
            console.warn(`[boot] Skipped auto-enabling ${pid}:`, err instanceof Error ? err.message : err);
          });
          if (this.plugins.get(pid)?.record.status === 'enabled') {
            restoredEnabled.push(pid);
          }
        }
      }
      return { restoredBundles, restoredEnabled };
    }

    // Enable providers (e.g. auth-org, im) before consumers
    const ordered = [...savedStates].sort((a, b) => {
      const pa = this.plugins.get(a.pluginId)?.record.manifest.provides.length ?? 0;
      const pb = this.plugins.get(b.pluginId)?.record.manifest.provides.length ?? 0;
      return pb - pa;
    });

    for (const st of ordered) {
      const entry = this.plugins.get(st.pluginId);
      if (!entry) continue;

      entry.record.grantedPermissions = st.grantedPermissions;
      entry.record.grantedHosts = st.grantedHosts;
      entry.licenseToken = st.licenseToken;

      if (st.licenseToken) {
        const lic = await this.evaluateLicense(entry.record.manifest, st.licenseToken);
        entry.record.licenseStatus = lic.status;
        entry.record.licenseDetails = lic.details;
      }

      if (st.status === 'quarantined') {
        entry.record.status = 'quarantined';
        entry.record.lastError = st.lastError;
        continue;
      }

      if (st.status === 'enabled') {
        if (this.safeMode && entry.record.origin !== 'official') {
          entry.record.status = 'disabled';
          continue;
        }
        try {
          await this.enablePlugin(st.pluginId, LOCAL_OWNER_PRINCIPAL, {
            grantedPermissions: st.grantedPermissions,
            grantedHosts: st.grantedHosts,
            licenseToken: st.licenseToken,
          });
          restoredEnabled.push(st.pluginId);
        } catch (err) {
          console.warn(
            `[rehydrate] Could not re-enable "${st.pluginId}":`,
            err instanceof Error ? err.message : err
          );
        }
      } else {
        entry.record.status = 'disabled';
      }
    }

    // Auto-enable newly shipped default official plugins that have no persisted state row yet
    // (explicitly disabled/quarantined plugins keep their saved status in `savedStates`).
    const persistedIds = new Set(savedStates.map((s) => s.pluginId));
    for (const pid of defaultAutoEnable) {
      if (persistedIds.has(pid)) continue;
      const entry = this.plugins.get(pid);
      if (!entry || entry.record.status === 'enabled') continue;
      if (this.safeMode && entry.record.origin !== 'official') continue;
      try {
        await this.enablePlugin(pid, LOCAL_OWNER_PRINCIPAL);
        if (this.plugins.get(pid)?.record.status === 'enabled') {
          restoredEnabled.push(pid);
        }
      } catch (err) {
        console.warn(
          `[rehydrate] Skipped new default plugin "${pid}":`,
          err instanceof Error ? err.message : err
        );
      }
    }

    return { restoredBundles, restoredEnabled };
  }

  // ==================== Identity & Network Security ====================

  getIdentityProvider(): IdentityProviderContract {
    return this.getCapability<IdentityProviderContract>('cap:identity/v1') ?? this.defaultIdentity;
  }

  getDirectoryProvider(): DirectoryProviderContract {
    return this.getCapability<DirectoryProviderContract>('cap:directory/v1') ?? this.defaultDirectory;
  }

  async resolvePrincipal(
    token?: string | null,
    preferredWorkspaceId?: string | null
  ): Promise<Principal | null> {
    return this.getIdentityProvider().resolveSession(token, preferredWorkspaceId);
  }

  assertSafeToBind(
    host: string,
    options?: { bootstrapToken?: string; allowUnsafePublicNoAuth?: boolean }
  ): void {
    assertSafeNetworkBinding({
      host,
      authMode: this.getIdentityProvider().mode,
      bootstrapToken: options?.bootstrapToken,
      allowUnsafePublicNoAuth: options?.allowUnsafePublicNoAuth,
    });
  }

  // ==================== Plugin Registration & Lifecycle ====================

  /** RFC-005: Enforces manifest.minCoreVersion SemVer range against current Core version */
  assertCoreVersionCompatible(manifest: Pick<PluginManifest, 'id' | 'minCoreVersion'>): void {
    const reqRange = (manifest.minCoreVersion ?? '>=0.1.0').trim();
    if (!satisfiesSemverRange(this.coreVersion, reqRange)) {
      const err = new Error(
        `插件 "${manifest.id}" 要求核心版本 ${reqRange}，当前 NebulaLoom 核心版本为 ${this.coreVersion}，请先升级服务端核心`
      );
      err.name = 'PluginCompatibilityError';
      throw err;
    }
  }

  /** RFC-005: Lists missing required capabilities declared in manifest.consumes */
  getMissingRequiredCapabilities(manifest: Pick<PluginManifest, 'consumes'>): string[] {
    const missing: string[] = [];
    for (const req of manifest.consumes) {
      if (req.required && !this.capabilities.has(req.capability)) {
        missing.push(req.capability);
      }
    }
    return missing;
  }

  /** Unified untrusted plugin runtime factory used by install, rehydrate, upgrade & rollback */
  private createUntrustedPluginRuntime(
    sourceCode: string,
    filename: string
  ): { plugin: NebulaLoomPlugin; runtimeKind: 'worker-threads' | 'vm' } {
    if (this.useWorkerThreadsForUntrusted) {
      return {
        plugin: createWorkerSandboxedPlugin(sourceCode, {
          onWatchdogKill: (pid, reason) => {
            void this.quarantinePlugin(pid, LOCAL_OWNER_PRINCIPAL, reason).catch(() => {});
          },
        }),
        runtimeKind: 'worker-threads',
      };
    }
    return {
      plugin: loadSandboxedPluginModule(sourceCode, filename),
      runtimeKind: 'vm',
    };
  }

  getPluginRuntimeKind(pluginId: string): 'native' | 'worker-threads' | 'vm' | null {
    return this.plugins.get(pluginId)?.runtimeKind ?? null;
  }

  async registerPlugin(
    plugin: NebulaLoomPlugin,
    options: RegisterPluginOptions & {
      runtimeKind?: 'native' | 'worker-threads' | 'vm';
      allowExistingLegacySchema?: boolean;
    } = {}
  ): Promise<{ record: InstalledPluginRecord; permissionDiff: PermissionDiff }> {
    const manifest = PluginManifestSchema.parse(plugin.manifest);
    this.assertCoreVersionCompatible(manifest);
    const existing = this.plugins.get(manifest.id);

    // P0-01: Claim/verify exclusive 1-to-1 plugin schema ownership BEFORE mutating runtime state
    const effectiveOrigin = options.origin ?? 'local';
    await this.db.claimPluginSchemaOwnership(manifest.id, effectiveOrigin, {
      allowExistingLegacy: Boolean(options.allowExistingLegacySchema || existing),
    });

    // Check permission diff on upgrade to prevent silent privilege escalation
    const permissionDiff = computePermissionDiff(
      existing ? existing.record.manifest : null,
      manifest
    );

    // Supply-chain Ed25519 signature verification
    let signatureValid = options.origin === 'official' || options.origin === 'studio' || !options.signedEnvelope;
    let signedBy: string | undefined = options.origin === 'official' ? 'nebulaloom-official' : undefined;

    if (options.signedEnvelope) {
      let valid = false;
      let lastReason = 'No matching trusted Ed25519 Hub public key';
      for (const pubKey of this.trustedPublicKeys.values()) {
        const check = verifyPluginBundle(options.signedEnvelope, pubKey, options.bundleSha256);
        if (check.valid) {
          valid = true;
          break;
        }
        if (check.reason) lastReason = check.reason;
      }
      signatureValid = valid;
      signedBy = options.signedEnvelope.signerId;
      if (!valid) {
        await this.audit.record({
          workspaceId: DEFAULT_WORKSPACE_ID,
          actorId: 'system',
          actorType: 'system',
          pluginId: manifest.id,
          action: 'plugin.signature.verify',
          decision: 'deny',
          reason: lastReason,
        });
      }
    }

    // Commercial offline license evaluation
    const licenseEval = await this.evaluateLicense(manifest, options.licenseToken);

    const now = new Date().toISOString();
    const record: InstalledPluginRecord = {
      manifest,
      status: existing?.record.status === 'enabled' ? 'installed' : 'installed',
      grantedPermissions: options.grantedPermissions ?? [...manifest.permissions.request],
      grantedHosts: options.grantedHosts ?? [...manifest.network.allowedHosts],
      signedBy,
      signatureValid,
      licenseStatus: licenseEval.status,
      licenseDetails: licenseEval.details,
      installedAt: existing?.record.installedAt ?? now,
      updatedAt: now,
      origin: options.origin ?? 'local',
      ownerUserId: options.ownerUserId,
      installScope: options.ownerUserId ? 'personal' : 'workspace',
    };

    if (existing && existing.record.status === 'enabled') {
      await this.disablePlugin(manifest.id, LOCAL_OWNER_PRINCIPAL, 'upgrading plugin version');
    }

    this.plugins.set(manifest.id, {
      plugin,
      record,
      runtimeKind: options.runtimeKind ?? (effectiveOrigin === 'official' ? 'native' : 'vm'),
      licenseToken: options.licenseToken,
      disposers: [],
    });

    await this.audit.record({
      workspaceId: DEFAULT_WORKSPACE_ID,
      actorId: 'system',
      actorType: 'system',
      pluginId: manifest.id,
      action: 'plugin.register',
      decision: 'allow',
      metadata: {
        version: manifest.version,
        origin: record.origin,
        signatureValid,
        licenseStatus: record.licenseStatus,
        requiresReconsent: permissionDiff.requiresReconsent,
      },
    });

    return { record: { ...record }, permissionDiff };
  }

  /** Evaluates dynamic JS plugin source inside the restricted VM sandbox, persists it, and registers it */
  async installSandboxedPluginSource(
    sourceCode: string,
    actor: Principal,
    options?: {
      origin?: InstalledPluginRecord['origin'];
      signedEnvelope?: SignedPluginEnvelope;
      autoEnable?: boolean;
      grantedPermissions?: string[];
      grantedHosts?: string[];
      licenseToken?: string;
      installScope?: 'workspace' | 'personal';
    }
  ): Promise<{ record: InstalledPluginRecord; permissionDiff: PermissionDiff }> {
    const isPersonal = options?.installScope === 'personal';
    const isAdmin = this.policy.evaluate({
      principal: actor,
      requiredPermission: 'core.plugins.manage',
    }).allowed;

    if (!isPersonal) {
      this.policy.assertAllowed({
        principal: actor,
        requiredPermission: 'core.plugins.manage',
      });
    } else if (!isAdmin) {
      // Any authenticated workspace member can self-install a safe personal Studio plugin for themselves
      this.policy.assertAllowed({
        principal: actor,
        requiredPermission: 'core.ai.use',
      });
    }

    const { plugin, runtimeKind } = this.createUntrustedPluginRuntime(sourceCode, 'studio-plugin.js');

    if (isPersonal) {
      const existing = this.plugins.get(plugin.manifest.id);
      if (existing && (existing.record.origin === 'official' || existing.record.ownerUserId !== actor.id)) {
        const err = new Error(
          `插件 ID "${plugin.manifest.id}" 已被系统或其他成员占用，请更换插件 ID 后安装到个人空间`
        );
        err.name = 'PermissionDeniedError';
        throw err;
      }
      if (!isAdmin) {
        const requested = options?.grantedPermissions ?? plugin.manifest.permissions.request;
        const forbiddenPerm = requested.find(
          (p) => p === '*' || /^(core|org|auth)\./i.test(p)
        );
        if (forbiddenPerm) {
          const err = new Error(
            `个人安装不允许申请特权权限 "${forbiddenPerm}"，请联系管理员审核安装到全工作空间`
          );
          err.name = 'PermissionDeniedError';
          throw err;
        }
        if (plugin.manifest.network.allowPrivateNetwork) {
          const err = new Error('个人安装不允许开启内网直连权限（allowPrivateNetwork），请联系管理员审核');
          err.name = 'PermissionDeniedError';
          throw err;
        }
      }
    }

    const ownerUserId = isPersonal ? actor.id : undefined;
    const bundleSha256 = sha256Hex(sourceCode);
    const result = await this.registerPlugin(plugin, {
      origin: options?.origin ?? 'studio',
      signedEnvelope: options?.signedEnvelope,
      bundleSha256,
      licenseToken: options?.licenseToken,
      grantedPermissions: options?.grantedPermissions,
      grantedHosts: options?.grantedHosts,
      ownerUserId,
      runtimeKind,
    });

    if (options?.signedEnvelope && !result.record.signatureValid) {
      throw new Error(
        `Plugin "${plugin.manifest.id}" failed Ed25519 supply-chain signature verification`
      );
    }

    // Persist bundle so it survives restarts
    await this.db.savePluginBundle({
      pluginId: plugin.manifest.id,
      origin: options?.origin ?? 'studio',
      sourceCode,
      signedEnvelopeJson: options?.signedEnvelope
        ? JSON.stringify(options.signedEnvelope)
        : undefined,
      ownerUserId,
    });

    await this.persistEntryState(this.plugins.get(plugin.manifest.id)!);

    if (options?.autoEnable) {
      const enableActor = isPersonal && !isAdmin ? LOCAL_OWNER_PRINCIPAL : actor;
      const enabled = await this.enablePlugin(plugin.manifest.id, enableActor, {
        grantedPermissions: options.grantedPermissions,
        grantedHosts: options.grantedHosts,
        licenseToken: options.licenseToken,
      });
      return { record: enabled, permissionDiff: result.permissionDiff };
    }
    return result;
  }

  /** Returns persisted JS source code for an installed sandboxed/studio plugin (for Fork / Edit in Studio) */
  async getInstalledPluginSource(pluginId: string): Promise<string | null> {
    const bundle = await this.db.loadPluginBundle(pluginId);
    return bundle?.sourceCode ?? null;
  }

  /**
   * RFC-005 Atomic Plugin Upgrade:
   * 1. Validates source, security scan, signature & minCoreVersion.
   * 2. Computes Permission & Egress Diff via computePermissionDiff(); blocks silent privilege escalation
   *    until admin passes `approvePermissionDiff: true`.
   * 3. Snapshots the currently installed version (retaining >=2 revisions).
   * 4. Registers, runs declarative migrations[] & setup(); automatically rolls back on any failure.
   */
  async upgradePlugin(
    sourceCode: string,
    actor: Principal,
    options?: {
      origin?: InstalledPluginRecord['origin'];
      signedEnvelope?: SignedPluginEnvelope;
      approvePermissionDiff?: boolean;
      licenseToken?: string;
      autoEnable?: boolean;
    }
  ): Promise<
    | {
        status: 'pending_approval';
        requiresPermissionApproval: true;
        pluginId: string;
        fromVersion: string | null;
        toVersion: string;
        permissionDiff: PermissionDiff;
        manifest: PluginManifest;
      }
    | {
        status: 'upgraded';
        requiresPermissionApproval: false;
        pluginId: string;
        fromVersion: string | null;
        toVersion: string;
        record: InstalledPluginRecord;
        permissionDiff: PermissionDiff;
        snapshotId?: string;
      }
  > {
    this.policy.assertAllowed({
      principal: actor,
      requiredPermission: 'core.plugins.manage',
    });

    const { plugin: nextPlugin, runtimeKind: nextRuntimeKind } = this.createUntrustedPluginRuntime(
      sourceCode,
      'upgrade-plugin.js'
    );

    const nextManifest = PluginManifestSchema.parse(nextPlugin.manifest);
    this.assertCoreVersionCompatible(nextManifest);

    const scan = scanPluginSource(nextManifest, sourceCode);
    if (!scan.passed) {
      throw new Error(
        `Security scan blocked upgrade of "${nextManifest.id}": ${scan.findings
          .filter((f) => f.severity === 'critical')
          .map((f) => `${f.ruleId} ${f.message}`)
          .join('; ')}`
      );
    }

    const bundleSha256 = sha256Hex(sourceCode);
    if (options?.signedEnvelope) {
      let sigOk = false;
      for (const pubKey of this.trustedPublicKeys.values()) {
        if (verifyPluginBundle(options.signedEnvelope, pubKey, bundleSha256).valid) {
          sigOk = true;
          break;
        }
      }
      if (!sigOk) {
        throw new Error(
          `Plugin "${nextManifest.id}@${nextManifest.version}" failed Ed25519 signature verification`
        );
      }
    }

    const existing = this.plugins.get(nextManifest.id);
    const fromVersion = existing?.record.manifest.version ?? null;
    const permissionDiff = computePermissionDiff(
      existing ? existing.record.manifest : null,
      nextManifest
    );

    // Block silent privilege escalation on upgrade until explicitly confirmed by admin
    if (existing && permissionDiff.requiresReconsent && !options?.approvePermissionDiff) {
      return {
        status: 'pending_approval',
        requiresPermissionApproval: true,
        pluginId: nextManifest.id,
        fromVersion,
        toVersion: nextManifest.version,
        permissionDiff,
        manifest: nextManifest,
      };
    }

    const wasEnabled = existing ? existing.record.status === 'enabled' : Boolean(options?.autoEnable ?? true);
    const prevBundle = existing ? await this.db.loadPluginBundle(nextManifest.id) : null;
    const prevPluginObj = existing?.plugin ?? null;
    const prevRecordSnapshot = existing ? { ...existing.record } : null;
    const prevLicenseToken = existing?.licenseToken;
    let snapshotId: string | undefined;

    if (existing && prevBundle) {
      const saved = await this.db.savePluginSnapshot({
        pluginId: nextManifest.id,
        version: existing.record.manifest.version,
        origin: prevBundle.origin,
        sourceCode: prevBundle.sourceCode,
        signedEnvelopeJson: prevBundle.signedEnvelopeJson,
        manifestJson: JSON.stringify(existing.record.manifest),
        grantedPermissions: existing.record.grantedPermissions,
        grantedHosts: existing.record.grantedHosts,
      });
      snapshotId = saved.id;
    }

    try {
      const reg = await this.registerPlugin(nextPlugin, {
        origin: options?.origin ?? existing?.record.origin ?? 'marketplace',
        signedEnvelope: options?.signedEnvelope,
        bundleSha256,
        licenseToken: options?.licenseToken ?? prevLicenseToken,
        grantedPermissions: [...nextManifest.permissions.request],
        grantedHosts: [...nextManifest.network.allowedHosts],
        runtimeKind: nextRuntimeKind,
      });

      await this.db.savePluginBundle({
        pluginId: nextManifest.id,
        origin: options?.origin ?? existing?.record.origin ?? 'marketplace',
        sourceCode,
        signedEnvelopeJson: options?.signedEnvelope
          ? JSON.stringify(options.signedEnvelope)
          : undefined,
      });

      const entry = this.plugins.get(nextManifest.id)!;
      await this.persistEntryState(entry);

      let finalRecord = reg.record;
      if (wasEnabled && options?.autoEnable !== false) {
        finalRecord = await this.enablePlugin(nextManifest.id, actor, {
          grantedPermissions: [...nextManifest.permissions.request],
          grantedHosts: [...nextManifest.network.allowedHosts],
          licenseToken: options?.licenseToken ?? prevLicenseToken,
        });
      }

      await this.audit.record({
        workspaceId: actor.workspaceId,
        actorId: actor.id,
        actorType: actor.type,
        pluginId: nextManifest.id,
        action: 'plugin.upgrade',
        decision: 'allow',
        metadata: {
          fromVersion,
          toVersion: nextManifest.version,
          snapshotId,
          approvedPermissionDiff: Boolean(options?.approvePermissionDiff),
        },
      });

      return {
        status: 'upgraded',
        requiresPermissionApproval: false,
        pluginId: nextManifest.id,
        fromVersion,
        toVersion: nextManifest.version,
        record: finalRecord,
        permissionDiff,
        snapshotId,
      };
    } catch (upgradeErr) {
      // Automatic atomic rollback to previous snapshot on any setup / migration / dependency failure
      if (prevRecordSnapshot) {
        try {
          if (prevBundle) {
            const { plugin: restoredPlugin, runtimeKind: restoredRuntimeKind } =
              this.createUntrustedPluginRuntime(prevBundle.sourceCode, 'rollback-plugin.js');
            const parsedPrevEnv = prevBundle.signedEnvelopeJson
              ? (JSON.parse(prevBundle.signedEnvelopeJson) as SignedPluginEnvelope)
              : undefined;
            await this.registerPlugin(restoredPlugin, {
              origin: prevBundle.origin as InstalledPluginRecord['origin'],
              signedEnvelope: parsedPrevEnv,
              bundleSha256: sha256Hex(prevBundle.sourceCode),
              licenseToken: prevLicenseToken,
              grantedPermissions: prevRecordSnapshot.grantedPermissions,
              grantedHosts: prevRecordSnapshot.grantedHosts,
              runtimeKind: restoredRuntimeKind,
            });
            await this.db.savePluginBundle(prevBundle);
          } else if (prevPluginObj) {
            await this.registerPlugin(prevPluginObj, {
              origin: prevRecordSnapshot.origin,
              licenseToken: prevLicenseToken,
              grantedPermissions: prevRecordSnapshot.grantedPermissions,
              grantedHosts: prevRecordSnapshot.grantedHosts,
              runtimeKind: existing?.runtimeKind,
            });
          }
          if (wasEnabled) {
            await this.enablePlugin(nextManifest.id, actor, {
              grantedPermissions: prevRecordSnapshot.grantedPermissions,
              grantedHosts: prevRecordSnapshot.grantedHosts,
              licenseToken: prevLicenseToken,
            });
          }
          await this.audit.record({
            workspaceId: actor.workspaceId,
            actorId: actor.id,
            actorType: actor.type,
            pluginId: nextManifest.id,
            action: 'plugin.upgrade.rollback',
            decision: 'error',
            reason: upgradeErr instanceof Error ? upgradeErr.message : String(upgradeErr),
            metadata: { restoredVersion: fromVersion, failedVersion: nextManifest.version },
          });
        } catch {
          // Best-effort recovery already attempted
        }
      }
      const wrapped = new Error(
        `插件 "${nextManifest.id}" 升级至 v${nextManifest.version} 失败并已自动回滚${fromVersion ? `至 v${fromVersion}` : ''}：${upgradeErr instanceof Error ? upgradeErr.message : String(upgradeErr)}`
      );
      (wrapped as unknown as { rolledBack?: boolean }).rolledBack = Boolean(prevRecordSnapshot);
      throw wrapped;
    }
  }

  /** RFC-005: Lists available rollback snapshots for an installed plugin */
  async listPluginSnapshots(pluginId: string): Promise<
    Array<{ id: string; pluginId: string; version: string; origin: string; createdAt: string }>
  > {
    const snaps = await this.db.listPluginSnapshots(pluginId);
    return snaps.map((s) => ({
      id: s.id,
      pluginId: s.pluginId,
      version: s.version,
      origin: s.origin,
      createdAt: s.createdAt,
    }));
  }

  /** RFC-005: Manual 1-click rollback to a retained previous snapshot */
  async rollbackPlugin(
    pluginId: string,
    actor: Principal,
    snapshotId?: string
  ): Promise<{ record: InstalledPluginRecord; restoredVersion: string; snapshotId: string }> {
    this.policy.assertAllowed({ principal: actor, requiredPermission: 'core.plugins.manage' });
    const snaps = await this.db.listPluginSnapshots(pluginId);
    const target = snapshotId ? snaps.find((s) => s.id === snapshotId) : snaps[0];
    if (!target) {
      throw new Error(`插件 "${pluginId}" 没有可回滚的历史版本快照`);
    }

    const existing = this.plugins.get(pluginId);
    const wasEnabled = existing ? existing.record.status === 'enabled' : true;

    const { plugin: restoredPlugin, runtimeKind: restoredRuntimeKind } = this.createUntrustedPluginRuntime(
      target.sourceCode,
      'manual-rollback.js'
    );
    const parsedEnv = target.signedEnvelopeJson
      ? (JSON.parse(target.signedEnvelopeJson) as SignedPluginEnvelope)
      : undefined;

    await this.registerPlugin(restoredPlugin, {
      origin: target.origin as InstalledPluginRecord['origin'],
      signedEnvelope: parsedEnv,
      bundleSha256: sha256Hex(target.sourceCode),
      licenseToken: existing?.licenseToken,
      grantedPermissions: target.grantedPermissions,
      runtimeKind: restoredRuntimeKind,
      grantedHosts: target.grantedHosts,
    });

    await this.db.savePluginBundle({
      pluginId,
      origin: target.origin,
      sourceCode: target.sourceCode,
      signedEnvelopeJson: target.signedEnvelopeJson,
    });

    const entry = this.plugins.get(pluginId)!;
    await this.persistEntryState(entry);

    const record = wasEnabled
      ? await this.enablePlugin(pluginId, actor, {
          grantedPermissions: target.grantedPermissions,
          grantedHosts: target.grantedHosts,
          licenseToken: existing?.licenseToken,
        })
      : { ...entry.record };

    await this.audit.record({
      workspaceId: actor.workspaceId,
      actorId: actor.id,
      actorType: actor.type,
      pluginId,
      action: 'plugin.rollback',
      decision: 'allow',
      metadata: { snapshotId: target.id, restoredVersion: target.version },
    });

    return { record, restoredVersion: target.version, snapshotId: target.id };
  }

  async updatePluginLicense(
    pluginId: string,
    licenseToken: string,
    actor: Principal
  ): Promise<InstalledPluginRecord> {
    this.policy.assertAllowed({ principal: actor, requiredPermission: 'core.plugins.manage' });
    const entry = this.plugins.get(pluginId);
    if (!entry) throw new Error(`Plugin "${pluginId}" not found`);

    const evalRes = await this.evaluateLicense(entry.record.manifest, licenseToken);
    entry.licenseToken = licenseToken;
    entry.record.licenseStatus = evalRes.status;
    entry.record.licenseDetails = evalRes.details;
    entry.record.updatedAt = new Date().toISOString();
    await this.persistEntryState(entry);

    await this.audit.record({
      workspaceId: actor.workspaceId,
      actorId: actor.id,
      actorType: actor.type,
      pluginId,
      action: 'plugin.license.update',
      decision: evalRes.status === 'valid' ? 'allow' : 'deny',
      reason: evalRes.reason,
    });

    return { ...entry.record };
  }

  async enablePlugin(
    pluginId: string,
    actor: Principal,
    approval?: {
      grantedPermissions?: string[];
      grantedHosts?: string[];
      licenseToken?: string;
    }
  ): Promise<InstalledPluginRecord> {
    this.policy.assertAllowed({ principal: actor, requiredPermission: 'core.plugins.manage' });

    const entry = this.plugins.get(pluginId);
    if (!entry) {
      throw new Error(`Plugin "${pluginId}" is not registered`);
    }
    if (entry.record.status === 'enabled') {
      return { ...entry.record };
    }
    if (entry.record.status === 'quarantined') {
      throw new Error(
        `Plugin "${pluginId}" is currently quarantined (${entry.record.lastError ?? 'security hold'})`
      );
    }

    // Layer 7: Safe Mode blocks non-core / third-party plugins
    if (this.safeMode && entry.record.origin !== 'official') {
      await this.audit.record({
        workspaceId: actor.workspaceId,
        actorId: actor.id,
        actorType: actor.type,
        pluginId,
        action: 'plugin.enable',
        decision: 'deny',
        reason: 'Blocked by kernel Safe Mode',
      });
      throw new Error(`Cannot enable non-official plugin "${pluginId}" while kernel is in Safe Mode`);
    }

    // Layer 6: Supply-chain signature check
    if (!entry.record.signatureValid) {
      throw new Error(`Plugin "${pluginId}" failed cryptographic signature verification`);
    }

    // Commercial offline license check
    const tokenToUse = approval?.licenseToken ?? entry.licenseToken;
    const licenseEval = await this.evaluateLicense(entry.record.manifest, tokenToUse);
    entry.licenseToken = tokenToUse;
    entry.record.licenseStatus = licenseEval.status;
    entry.record.licenseDetails = licenseEval.details;

    if (
      entry.record.manifest.pricing.licenseCheck === 'ed25519-offline' &&
      licenseEval.status !== 'valid'
    ) {
      await this.audit.record({
        workspaceId: actor.workspaceId,
        actorId: actor.id,
        actorType: actor.type,
        pluginId,
        action: 'plugin.enable',
        decision: 'deny',
        reason: `Commercial license check failed: ${licenseEval.reason ?? licenseEval.status}`,
      });
      throw new Error(
        `Commercial plugin "${pluginId}" requires a valid offline Ed25519 license (${licenseEval.reason ?? licenseEval.status})`
      );
    }

    // RFC-005: Enforce minCoreVersion & required consumes capability preflight
    this.assertCoreVersionCompatible(entry.record.manifest);
    const missingCaps = this.getMissingRequiredCapabilities(entry.record.manifest);
    if (missingCaps.length > 0) {
      const err = new Error(
        `插件 "${pluginId}" 缺少必需能力依赖：${missingCaps.join(', ')}。请先启用或从市场安装提供这些能力的插件`
      );
      err.name = 'MissingCapabilitiesError';
      (err as unknown as { missingCapabilities: string[] }).missingCapabilities = missingCaps;
      throw err;
    }

    if (approval?.grantedPermissions) {
      entry.record.grantedPermissions = [...approval.grantedPermissions];
    }
    if (approval?.grantedHosts) {
      entry.record.grantedHosts = [...approval.grantedHosts];
    }

    // Re-verify exclusive schema ownership (exact pluginId AND exact schemaName!) right before provisioning DB context
    const expectedSchemaName = sanitizeSchemaName(pluginId);
    const ownership = await this.db.getPluginSchemaOwnership(pluginId);
    if (!ownership || ownership.pluginId !== pluginId || ownership.schemaName !== expectedSchemaName) {
      const err = new Error(
        `Refusing to enable plugin "${pluginId}": verified schema ownership record missing or mismatched`
      );
      err.name = 'PermissionDeniedError';
      throw err;
    }

    // Provision isolated PostgreSQL schema for this plugin
    const pluginDb = await this.db.createPluginDatabase(pluginId);
    entry.db = pluginDb;
    entry.record.schemaName = pluginDb.schemaName;

    // Build capability-scoped PluginContext
    const ctx = this.createPluginContext(entry, pluginDb);
    entry.ctx = ctx;

    try {
      // RFC-005: Execute declarative plugin schema migrations idempotently before setup()
      if (entry.record.manifest.migrations && entry.record.manifest.migrations.length > 0) {
        await this.db.runPluginMigrations(pluginDb, entry.record.manifest.migrations);
      }

      await entry.plugin.setup(ctx);

      // Register manifest-declared permissions, UI slots, and entity extensions
      for (const perm of entry.record.manifest.permissions.declare) {
        this.declaredPermissions.set(perm.key, { ...perm, pluginId });
        entry.disposers.push(() => {
          const cur = this.declaredPermissions.get(perm.key);
          if (cur?.pluginId === pluginId) this.declaredPermissions.delete(perm.key);
        });
      }

      for (const slot of entry.record.manifest.ui.injectSlots) {
        const list = this.slots.get(slot.targetSlot) ?? [];
        const item = { ...slot, pluginId };
        list.push(item);
        this.slots.set(slot.targetSlot, list);
        entry.disposers.push(() => {
          const current = this.slots.get(slot.targetSlot);
          if (current) {
            this.slots.set(
              slot.targetSlot,
              current.filter((s) => !(s.pluginId === pluginId && s.id === slot.id))
            );
          }
        });
      }

      for (const ext of entry.record.manifest.entityExtensions) {
        const list = this.entityExtensions.get(ext.targetEntity) ?? [];
        list.push({ ...ext, pluginId });
        this.entityExtensions.set(ext.targetEntity, list);
        entry.disposers.push(() => {
          const current = this.entityExtensions.get(ext.targetEntity);
          if (current) {
            this.entityExtensions.set(
              ext.targetEntity,
              current.filter((e) => e.pluginId !== pluginId)
            );
          }
        });
      }

      entry.record.status = 'enabled';
      entry.record.lastError = undefined;
      entry.record.updatedAt = new Date().toISOString();
      await this.persistEntryState(entry);

      await this.audit.record({
        workspaceId: actor.workspaceId,
        actorId: actor.id,
        actorType: actor.type,
        pluginId,
        action: 'plugin.enable',
        decision: 'allow',
        metadata: {
          schemaName: pluginDb.schemaName,
          grantedPermissions: entry.record.grantedPermissions,
          grantedHosts: entry.record.grantedHosts,
        },
      });

      this.broadcastRealtime({
        topic: 'kernel.plugin.changed',
        pluginId: 'core',
        workspaceId: actor.workspaceId,
        payload: { pluginId, status: 'enabled' },
        timestamp: new Date().toISOString(),
      });

      return { ...entry.record };
    } catch (err) {
      // Roll back partial registrations cleanly
      this.runDisposers(entry);
      entry.record.status = 'error';
      entry.record.lastError = err instanceof Error ? err.message : String(err);
      entry.record.updatedAt = new Date().toISOString();
      await this.audit.record({
        workspaceId: actor.workspaceId,
        actorId: actor.id,
        actorType: actor.type,
        pluginId,
        action: 'plugin.enable',
        decision: 'error',
        reason: entry.record.lastError,
      });
      throw err;
    }
  }

  async disablePlugin(
    pluginId: string,
    actor: Principal,
    reason?: string
  ): Promise<InstalledPluginRecord> {
    this.policy.assertAllowed({ principal: actor, requiredPermission: 'core.plugins.manage' });
    const entry = this.plugins.get(pluginId);
    if (!entry) throw new Error(`Plugin "${pluginId}" not found`);

    if (entry.record.status === 'enabled' && entry.ctx && entry.plugin.teardown) {
      await entry.plugin.teardown(entry.ctx);
    }

    this.runDisposers(entry);
    entry.record.status = 'disabled';
    entry.record.updatedAt = new Date().toISOString();
    await this.persistEntryState(entry);

    await this.audit.record({
      workspaceId: actor.workspaceId,
      actorId: actor.id,
      actorType: actor.type,
      pluginId,
      action: 'plugin.disable',
      decision: 'allow',
      reason,
    });

    this.broadcastRealtime({
      topic: 'kernel.plugin.changed',
      pluginId: 'core',
      workspaceId: actor.workspaceId,
      payload: { pluginId, status: 'disabled' },
      timestamp: new Date().toISOString(),
    });

    return { ...entry.record };
  }

  /** Layer 7 Kill-Switch: Immediately isolates a misbehaving or compromised plugin */
  async quarantinePlugin(
    pluginId: string,
    actor: Principal,
    reason: string
  ): Promise<InstalledPluginRecord> {
    this.policy.assertAllowed({ principal: actor, requiredPermission: 'core.plugins.manage' });
    const entry = this.plugins.get(pluginId);
    if (!entry) throw new Error(`Plugin "${pluginId}" not found`);

    if (entry.record.status === 'enabled') {
      if (entry.ctx && entry.plugin.teardown) {
        await Promise.resolve(entry.plugin.teardown(entry.ctx)).catch(() => {});
      }
      this.runDisposers(entry);
    }

    entry.record.status = 'quarantined';
    entry.record.lastError = reason;
    entry.record.updatedAt = new Date().toISOString();
    await this.persistEntryState(entry);

    await this.audit.record({
      workspaceId: actor.workspaceId,
      actorId: actor.id,
      actorType: actor.type,
      pluginId,
      action: 'plugin.quarantine',
      decision: 'allow',
      reason,
    });

    this.broadcastRealtime({
      topic: 'kernel.plugin.changed',
      pluginId: 'core',
      workspaceId: actor.workspaceId,
      payload: { pluginId, status: 'quarantined', reason },
      timestamp: new Date().toISOString(),
    });

    return { ...entry.record };
  }

  async unquarantinePlugin(pluginId: string, actor: Principal): Promise<InstalledPluginRecord> {
    this.policy.assertAllowed({ principal: actor, requiredPermission: 'core.plugins.manage' });
    const entry = this.plugins.get(pluginId);
    if (!entry) throw new Error(`Plugin "${pluginId}" not found`);
    if (entry.record.status === 'quarantined') {
      entry.record.status = 'disabled';
      entry.record.lastError = undefined;
      entry.record.updatedAt = new Date().toISOString();
      await this.persistEntryState(entry);
    }
    return { ...entry.record };
  }

  /**
   * Safe Plugin Uninstall Lifecycle (v2.9.0):
   * 1. Rejects official built-in plugins (must use disable instead).
   * 2. Stops & safely tears down runtime, unregistering capabilities, actions, hooks, and search entries.
   * 3. Deletes persisted bundle, state, snapshots, and workspace overrides so restart NEVER resurrects it.
   * 4. PRESERVES plugin business data schema by default (`purgeData: false`) so data remains exportable!
   *    Destructive schema purge requires explicit `purgeData: true` + `core.plugins.manage`.
   */
  async uninstallPlugin(
    pluginId: string,
    actor: Principal,
    options?: { purgeData?: boolean; reason?: string }
  ): Promise<{
    ok: true;
    pluginId: string;
    version: string;
    dataPreserved: boolean;
    schemaPurged: boolean;
  }> {
    if (pluginId.startsWith('official.')) {
      const err = new Error('官方内置插件不支持卸载，请使用停用功能');
      err.name = 'PermissionDeniedError';
      throw err;
    }

    const purgeData = Boolean(options?.purgeData);
    const entry = this.plugins.get(pluginId);
    if (!entry) {
      // Allow explicit two-step data cleanup ONLY when verified non-protected ownership exists in core_plugin_schemas
      if (purgeData) {
        this.policy.assertAllowed({ principal: actor, requiredPermission: 'core.plugins.manage' });
        const ownership = await this.db.getPluginSchemaOwnership(pluginId);
        if (!ownership || ownership.protected || ownership.origin === 'official') {
          const err = new Error(
            `Refusing data purge for "${pluginId}": no verified non-protected schema ownership record`
          );
          err.name = 'PermissionDeniedError';
          throw err;
        }
        await this.db.dropPluginSchema(pluginId);
        await this.audit.record({
          workspaceId: actor.workspaceId,
          actorId: actor.id,
          actorType: actor.type,
          pluginId,
          action: 'plugin.data.purged',
          decision: 'allow',
          reason: options?.reason,
          metadata: { purgeData: true, schemaPurged: true, schemaName: ownership.schemaName },
        });
        return {
          ok: true,
          pluginId,
          version: 'uninstalled',
          dataPreserved: false,
          schemaPurged: true,
        };
      }
      throw new Error(`Plugin "${pluginId}" not found`);
    }
    if (entry.record.origin === 'official') {
      const err = new Error('官方内置插件不支持卸载，请使用停用功能');
      err.name = 'PermissionDeniedError';
      throw err;
    }

    const isPersonalOwner = Boolean(entry.record.ownerUserId && entry.record.ownerUserId === actor.id);
    if (!isPersonalOwner || purgeData) {
      this.policy.assertAllowed({ principal: actor, requiredPermission: 'core.plugins.manage' });
    }

    const version = entry.record.manifest.version;
    if (entry.record.status === 'enabled') {
      if (entry.ctx && entry.plugin.teardown) {
        await Promise.resolve(entry.plugin.teardown(entry.ctx)).catch(() => {});
      }
    }
    this.runDisposers(entry);
    this.search.removePluginDocuments(pluginId);
    this.plugins.delete(pluginId);
    for (const wsMap of this.workspacePluginStates.values()) {
      wsMap.delete(pluginId);
    }

    await this.db.deletePluginInstallation(pluginId);
    let schemaPurged = false;
    if (purgeData) {
      await this.db.dropPluginSchema(pluginId);
      schemaPurged = true;
    } else {
      await this.db.markPluginSchemaUninstalled(pluginId);
    }

    await this.audit.record({
      workspaceId: actor.workspaceId,
      actorId: actor.id,
      actorType: actor.type,
      pluginId,
      action: 'plugin.uninstall',
      decision: 'allow',
      reason: options?.reason,
      metadata: { version, purgeData: schemaPurged, dataPreserved: !schemaPurged },
    });

    this.broadcastRealtime({
      topic: 'kernel.plugin.changed',
      pluginId: 'core',
      workspaceId: actor.workspaceId,
      payload: { pluginId, status: 'uninstalled', dataPreserved: !schemaPurged },
      timestamp: new Date().toISOString(),
    });

    return {
      ok: true,
      pluginId,
      version,
      dataPreserved: !schemaPurged,
      schemaPurged,
    };
  }

  private async ensureInstanceIdentity(): Promise<InstanceIdentityPublic> {
    const existing = await this.db.loadInstanceIdentity();
    if (existing) {
      this.instancePrivateKeyRef = existing.privateKeySecretRef;
      if (!this.hasExplicitInstanceFingerprint && existing.instanceFingerprint) {
        this._instanceFingerprint = existing.instanceFingerprint;
      } else if (!existing.instanceFingerprint) {
        // Backfill legacy DB row so existing installations retain their pre-v2.7 fingerprint
        await this.db.saveInstanceIdentity({
          publicDomain: existing.publicDomain,
          instanceFingerprint: this._instanceFingerprint,
          publicKeyPem: existing.publicKeyPem,
          privateKeySecretRef: existing.privateKeySecretRef,
          federationEnabled: existing.federationEnabled,
          allowlistDomains: existing.allowlistDomains,
          denylistDomains: existing.denylistDomains,
        });
      }
      const resolvedDomain =
        existing.publicDomain || (process.env.NEBULALOOM_PUBLIC_DOMAIN ?? '').trim().toLowerCase();
      this.instanceIdentityCache = {
        publicDomain: resolvedDomain,
        instanceFingerprint: this.instanceFingerprint,
        publicKeyPem: existing.publicKeyPem,
        federationEnabled: existing.federationEnabled,
        allowlistDomains: existing.allowlistDomains,
        denylistDomains: existing.denylistDomains,
        updatedAt: existing.updatedAt,
      };
      return this.instanceIdentityCache;
    }

    const pair = generateSigningKeyPair();
    // Derive cryptographically unique genesis instanceFingerprint bound to the initial Ed25519 keypair
    // so a fresh server taking over the same domain/dataDir cannot impersonate this instance.
    if (!this.hasExplicitInstanceFingerprint) {
      this._instanceFingerprint = sha256Hex(`nebulaloom-genesis-key:${pair.publicKeyPem}`).slice(0, 24);
    }
    const secretRef = 'ed25519_private_key';
    await this.vault.setSecret('core.instance', secretRef, pair.privateKeyPem);
    const publicDomain = (process.env.NEBULALOOM_PUBLIC_DOMAIN ?? '').trim().toLowerCase();
    const defaultOpenEnv = (process.env.NEBULALOOM_FEDERATION_DEFAULT_OPEN ?? '').trim().toLowerCase();
    const isRealPublicDomain =
      Boolean(publicDomain) && !/^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?$/i.test(publicDomain);
    const defaultFederationEnabled =
      isRealPublicDomain && defaultOpenEnv !== 'false' && defaultOpenEnv !== '0';
    await this.db.saveInstanceIdentity({
      publicDomain,
      instanceFingerprint: this._instanceFingerprint,
      publicKeyPem: pair.publicKeyPem,
      privateKeySecretRef: secretRef,
      federationEnabled: defaultFederationEnabled,
      allowlistDomains: [],
      denylistDomains: [],
    });
    this.instancePrivateKeyRef = secretRef;
    this.instanceIdentityCache = {
      publicDomain,
      instanceFingerprint: this.instanceFingerprint,
      publicKeyPem: pair.publicKeyPem,
      federationEnabled: defaultFederationEnabled,
      allowlistDomains: [],
      denylistDomains: [],
      updatedAt: new Date().toISOString(),
    };
    return this.instanceIdentityCache;
  }

  async getInstanceIdentity(): Promise<InstanceIdentityPublic> {
    if (this.instanceIdentityCache) {
      return { ...this.instanceIdentityCache };
    }
    return this.ensureInstanceIdentity();
  }

  getInstanceIdentitySync(): InstanceIdentityPublic | null {
    return this.instanceIdentityCache ? { ...this.instanceIdentityCache } : null;
  }

  async getInstancePrivateKeyPem(): Promise<string> {
    await this.getInstanceIdentity();
    const pem = await this.vault.getSecret('core.instance', this.instancePrivateKeyRef);
    if (!pem) {
      throw new Error('Instance Ed25519 private key missing from vault');
    }
    return pem;
  }

  async updateInstanceIdentity(
    patch: {
      publicDomain?: string;
      federationEnabled?: boolean;
      allowlistDomains?: string[];
      denylistDomains?: string[];
    },
    actor: Principal
  ): Promise<InstanceIdentityPublic> {
    this.policy.assertAllowed({ principal: actor, requiredPermission: 'core.plugins.manage' });
    const cur = await this.getInstanceIdentity();
    const nextDomain =
      patch.publicDomain !== undefined ? patch.publicDomain.trim().toLowerCase() : cur.publicDomain;
    const nextEnabled =
      patch.federationEnabled !== undefined ? Boolean(patch.federationEnabled) : cur.federationEnabled;
    const nextAllow =
      patch.allowlistDomains !== undefined
        ? patch.allowlistDomains.map((d) => d.trim().toLowerCase()).filter(Boolean)
        : cur.allowlistDomains;
    const nextDeny =
      patch.denylistDomains !== undefined
        ? patch.denylistDomains.map((d) => d.trim().toLowerCase()).filter(Boolean)
        : cur.denylistDomains;

    await this.db.saveInstanceIdentity({
      publicDomain: nextDomain,
      publicKeyPem: cur.publicKeyPem,
      privateKeySecretRef: this.instancePrivateKeyRef,
      federationEnabled: nextEnabled,
      allowlistDomains: nextAllow,
      denylistDomains: nextDeny,
    });
    this.instanceIdentityCache = {
      ...cur,
      publicDomain: nextDomain,
      federationEnabled: nextEnabled,
      allowlistDomains: nextAllow,
      denylistDomains: nextDeny,
      updatedAt: new Date().toISOString(),
    };
    await this.audit.record({
      workspaceId: actor.workspaceId,
      actorId: actor.id,
      actorType: actor.type,
      action: 'instance.identity.update',
      decision: 'allow',
      metadata: { publicDomain: nextDomain, federationEnabled: nextEnabled },
    });
    return { ...this.instanceIdentityCache };
  }

  /**
   * Rotates the instance's Ed25519 federation signing keypair while preserving its
   * cryptographic instanceFingerprint so peers distinguish key rotation from domain transfer.
   */
  async rotateInstanceKey(actor: Principal): Promise<InstanceIdentityPublic> {
    this.policy.assertAllowed({ principal: actor, requiredPermission: 'core.plugins.manage' });
    const cur = await this.getInstanceIdentity();
    const pair = generateSigningKeyPair();
    const secretRef = this.instancePrivateKeyRef || 'ed25519_private_key';
    await this.vault.setSecret('core.instance', secretRef, pair.privateKeyPem);
    await this.db.saveInstanceIdentity({
      publicDomain: cur.publicDomain,
      instanceFingerprint: cur.instanceFingerprint,
      publicKeyPem: pair.publicKeyPem,
      privateKeySecretRef: secretRef,
      federationEnabled: cur.federationEnabled,
      allowlistDomains: cur.allowlistDomains,
      denylistDomains: cur.denylistDomains,
    });
    this.instanceIdentityCache = {
      ...cur,
      publicKeyPem: pair.publicKeyPem,
      updatedAt: new Date().toISOString(),
    };
    await this.audit.record({
      workspaceId: actor.workspaceId,
      actorId: actor.id,
      actorType: actor.type,
      action: 'instance.identity.key_rotated',
      decision: 'allow',
      metadata: {
        publicDomain: cur.publicDomain,
        instanceFingerprint: cur.instanceFingerprint,
      },
    });
    return { ...this.instanceIdentityCache };
  }

  async getWellKnownFederationDocument(): Promise<{
    protocol: 'nebulaloom-fed/v1';
    domain: string;
    instanceFingerprint: string;
    publicKeyPem: string;
    endpoints: {
      inbox: string;
      directory: string;
      handshake: string;
      orgJoin: string;
      projectPreview: string;
      projectJoin: string;
      projectLeave: string;
      identityLinkConfirm: string;
      identityMigrationNotice: string;
    };
  } | null> {
    const id = await this.getInstanceIdentity();
    if (!id.federationEnabled) return null;
    return {
      protocol: 'nebulaloom-fed/v1',
      domain: id.publicDomain,
      instanceFingerprint: id.instanceFingerprint,
      publicKeyPem: id.publicKeyPem,
      endpoints: {
        inbox: '/api/federation/v1/inbox',
        directory: '/api/federation/v1/users/:username',
        handshake: '/api/federation/v1/handshake',
        orgJoin: '/api/federation/v1/org-join',
        projectPreview: '/api/federation/v1/project-invite-preview',
        projectJoin: '/api/federation/v1/project-join',
        projectLeave: '/api/federation/v1/project-leave',
        identityLinkConfirm: '/api/federation/v1/identity-link-confirm',
        identityMigrationNotice: '/api/federation/v1/identity-migration-notice',
      },
    };
  }

  runInWorkspace<T>(workspaceId: string, fn: () => Promise<T> | T): Promise<T> | T {
    return this.activeWorkspaceAls.run(workspaceId, fn);
  }

  getActiveWorkspaceId(): string | undefined {
    return this.activeWorkspaceAls.getStore();
  }

  // ==================== Actions, Hooks, Capabilities, Tools, Export ====================

  /**
   * Returns true if the actor is an admin/owner of their active workspace
   * (or an instance-wide super admin / local single user).
   */
  isWorkspaceAdmin(principal: Principal | null | undefined): boolean {
    if (!principal) return false;
    if (principal.isLocalSingleUser || principal.isServerAdmin || principal.type === 'system') {
      return true;
    }
    return (
      principal.roles.includes('owner') ||
      principal.roles.includes('admin') ||
      principal.permissions.includes('*') ||
      principal.permissions.includes('core.plugins.manage')
    );
  }

  /**
   * Checks whether a plugin is effectively enabled for a given workspace.
   * Node-level status must be `enabled`; if no explicit workspace override row exists,
   * the workspace inherits node-level enablement (100% compatible with single-tenant deploys).
   */
  isPluginEnabledForWorkspace(workspaceId: string | undefined | null, pluginId: string): boolean {
    const entry = this.plugins.get(pluginId);
    if (!entry || entry.record.status !== 'enabled') return false;
    if (NebulaLoomKernel.ESSENTIAL_WORKSPACE_PLUGINS.has(pluginId)) return true;
    const wsId = workspaceId || DEFAULT_WORKSPACE_ID;
    const override = this.workspacePluginStates.get(wsId)?.get(pluginId);
    return override ? override.enabled : true;
  }

  getWorkspacePluginConfig(workspaceId: string | undefined | null, pluginId: string): Record<string, unknown> {
    const wsId = workspaceId || DEFAULT_WORKSPACE_ID;
    const override = this.workspacePluginStates.get(wsId)?.get(pluginId);
    return override ? { ...override.config } : {};
  }

  async setWorkspacePluginState(
    workspaceId: string,
    pluginId: string,
    patch: { enabled?: boolean; config?: Record<string, unknown> },
    actor: Principal
  ): Promise<InstalledPluginRecord> {
    if (!this.isWorkspaceAdmin(actor)) {
      const err = new Error('需要组织管理员或拥有者权限才能管理本组织应用开关');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    if (!actor.isServerAdmin && actor.type !== 'system' && actor.workspaceId !== workspaceId) {
      const err = new Error('禁止跨组织修改其他团队的插件开关或配置');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    const entry = this.plugins.get(pluginId);
    if (!entry) {
      throw new Error(`Plugin "${pluginId}" is not installed on this server`);
    }
    if (entry.record.status !== 'enabled') {
      throw new Error(
        `Plugin "${pluginId}" is currently "${entry.record.status}" on this server and cannot be toggled per workspace`
      );
    }
    if (
      patch.enabled === false &&
      NebulaLoomKernel.ESSENTIAL_WORKSPACE_PLUGINS.has(pluginId)
    ) {
      throw new Error(`核心身份与组织插件 "${pluginId}" 不可在组织内关闭`);
    }

    let wsMap = this.workspacePluginStates.get(workspaceId);
    if (!wsMap) {
      wsMap = new Map();
      this.workspacePluginStates.set(workspaceId, wsMap);
    }
    const prev = wsMap.get(pluginId);
    const nextEnabled = patch.enabled !== undefined ? Boolean(patch.enabled) : (prev?.enabled ?? true);
    const nextConfig = patch.config !== undefined ? { ...patch.config } : (prev?.config ?? {});
    const updatedAt = new Date().toISOString();

    await this.db.saveWorkspacePluginState({
      workspaceId,
      pluginId,
      enabled: nextEnabled,
      config: nextConfig,
    });
    wsMap.set(pluginId, { enabled: nextEnabled, config: nextConfig, updatedAt });

    await this.audit.record({
      workspaceId,
      actorId: actor.id,
      actorType: actor.type,
      pluginId,
      action:
        patch.enabled === false
          ? 'workspace.plugin.disable'
          : patch.enabled === true
            ? 'workspace.plugin.enable'
            : 'workspace.plugin.config',
      resource: `${workspaceId}:${pluginId}`,
      decision: 'allow',
      metadata: {
        enabled: nextEnabled,
        updatedConfigKeys: patch.config ? Object.keys(patch.config) : undefined,
      },
    });

    this.broadcastRealtime({
      workspaceId,
      pluginId: 'core',
      topic: 'workspace.plugin.updated',
      payload: { workspaceId, pluginId, enabled: nextEnabled },
      timestamp: updatedAt,
    });

    return this.serializePluginRecordForPrincipal(entry, { ...actor, workspaceId });
  }

  private serializePluginRecordForPrincipal(
    entry: InternalPluginEntry,
    principal?: Principal | null
  ): InstalledPluginRecord {
    const pid = entry.record.manifest.id;
    const essential = NebulaLoomKernel.ESSENTIAL_WORKSPACE_PLUGINS.has(pid);
    const wsId = principal?.workspaceId;
    const override = wsId ? this.workspacePluginStates.get(wsId)?.get(pid) : undefined;
    const workspaceEnabled =
      entry.record.status !== 'enabled'
        ? false
        : essential
          ? true
          : override
            ? override.enabled
            : true;
    const effectiveStatus =
      entry.record.status === 'enabled' && wsId && !workspaceEnabled
        ? 'disabled'
        : entry.record.status;
    return {
      ...entry.record,
      status: effectiveStatus,
      serverStatus: entry.record.status,
      workspaceEnabled,
      workspaceConfig: override?.config ? { ...override.config } : undefined,
      essential,
    };
  }

  async invokeAction<TOutput = unknown>(
    targetPluginId: string,
    actionName: string,
    payload: Record<string, unknown>,
    principal: Principal,
    sourcePluginId?: string
  ): Promise<TOutput> {
    const entry = this.plugins.get(targetPluginId);
    if (
      entry?.record.ownerUserId &&
      principal?.type !== 'system' &&
      principal?.id !== entry.record.ownerUserId
    ) {
      const err = new Error(`Plugin "${targetPluginId}" is a private personal plugin`);
      err.name = 'PermissionDeniedError';
      throw err;
    }
    const targetWsId = principal?.workspaceId || DEFAULT_WORKSPACE_ID;
    if (
      entry &&
      principal?.type !== 'system' &&
      !this.isPluginEnabledForWorkspace(targetWsId, targetPluginId)
    ) {
      const err = new Error(`插件 "${targetPluginId}" 在当前组织中已停用`);
      err.name = 'PermissionDeniedError';
      throw err;
    }
    const key = `${targetPluginId}:${actionName}`;
    const registered = this.actions.get(key);
    if (!registered) {
      throw new Error(`Action "${key}" is not registered or its plugin is disabled`);
    }
    return this.activeWorkspaceAls.run(principal?.workspaceId || DEFAULT_WORKSPACE_ID, async () => {
      return (await registered.handler(payload, { principal, sourcePluginId })) as TOutput;
    });
  }

  async emitHook<T = Record<string, unknown>>(
    hookName: string,
    payload: T,
    principal: Principal,
    sourcePluginId: string
  ): Promise<T> {
    const listeners = this.hooks.get(hookName) ?? [];
    return this.activeWorkspaceAls.run(principal?.workspaceId || DEFAULT_WORKSPACE_ID, async () => {
      let current = payload;
      for (const listener of listeners) {
        const next = await listener.handler(current as Record<string, unknown>, {
          principal,
          sourcePluginId,
        });
        if (next !== undefined) {
          current = next as T;
        }
      }
      return current;
    });
  }

  /** Register a host-provided core capability (e.g. cap:ai-gateway/v1) before plugins boot */
  registerHostCapability<T>(
    capability: string,
    implementation: T,
    options?: { priority?: number; providerKey?: string }
  ): () => void {
    return this.registerCapabilityEntry(capability, 'core', implementation, {
      priority: options?.priority ?? -50,
      providerKey: options?.providerKey ?? 'core',
    });
  }

  private registerCapabilityEntry<T>(
    capability: string,
    pluginId: string,
    implementation: T,
    options?: { priority?: number; providerKey?: string }
  ): () => void {
    const list = this.capabilities.get(capability) ?? [];
    const providerKey = options?.providerKey?.trim() || pluginId;
    const priority = Number.isFinite(options?.priority) ? Number(options?.priority) : 0;
    const seq = ++this.capabilityRegSeq;
    const filtered = list.filter((e) => !(e.pluginId === pluginId && e.providerKey === providerKey));
    const entry = { pluginId, providerKey, priority, seq, implementation };
    filtered.push(entry);
    // Highest priority first; LIFO (highest seq) breaks ties so newer registrations override defaults
    filtered.sort((a, b) => (b.priority !== a.priority ? b.priority - a.priority : b.seq - a.seq));
    this.capabilities.set(capability, filtered);
    return () => {
      const cur = this.capabilities.get(capability);
      if (!cur) return;
      const remaining = cur.filter((item) => item !== entry);
      if (remaining.length === 0) this.capabilities.delete(capability);
      else this.capabilities.set(capability, remaining);
    };
  }

  getCapability<T>(capability: string): T | null {
    const list = this.capabilities.get(capability);
    return (list?.[0]?.implementation as T | undefined) ?? null;
  }

  getCapabilities<T>(capability: string): Array<{
    pluginId: string;
    providerKey: string;
    priority: number;
    implementation: T;
  }> {
    const list = this.capabilities.get(capability) ?? [];
    return list.map((e) => ({
      pluginId: e.pluginId,
      providerKey: e.providerKey,
      priority: e.priority,
      implementation: e.implementation as T,
    }));
  }

  getCapabilityByProvider<T>(capability: string, pluginIdOrKey: string): T | null {
    const list = this.capabilities.get(capability) ?? [];
    const found = list.find(
      (e) => e.pluginId === pluginIdOrKey || e.providerKey === pluginIdOrKey
    );
    return (found?.implementation as T | undefined) ?? null;
  }

  listCapabilities(): string[] {
    return [...this.capabilities.keys()];
  }

  listCapabilityProviders(capability?: string): CapabilityProviderDescriptor[] {
    const out: CapabilityProviderDescriptor[] = [];
    for (const [cap, list] of this.capabilities.entries()) {
      if (capability && cap !== capability) continue;
      for (const e of list) {
        out.push({
          capability: cap,
          pluginId: e.pluginId,
          providerKey: e.providerKey,
          priority: e.priority,
        });
      }
    }
    return out;
  }

  /**
   * Cross-plugin & Worker-sandbox RPC bridge for invoking a capability method safely
   * with User ∩ Plugin permission intersection checks.
   */
  async invokeCapabilityRpc<TResult = unknown>(params: {
    capability: string;
    method: string;
    args: unknown[];
    principal: Principal;
    callerPluginId?: string;
    providerId?: string;
  }): Promise<TResult> {
    const { capability, method, args, principal, callerPluginId, providerId } = params;
    if (!method || method.startsWith('_') || ['constructor', 'prototype', '__proto__'].includes(method)) {
      throw new Error(`Forbidden capability RPC method "${method}"`);
    }
    const impl = providerId
      ? this.getCapabilityByProvider<Record<string, unknown>>(capability, providerId)
      : this.getCapability<Record<string, unknown>>(capability);
    if (!impl || typeof impl[method] !== 'function') {
      throw new Error(`Capability "${capability}.${method}" is not available`);
    }

    // Enforce permission intersection for untrusted/sandboxed callers
    const callerEntry = callerPluginId ? this.plugins.get(callerPluginId) : undefined;
    if (callerEntry && callerEntry.record.manifest.runtime !== 'in-process-trusted') {
      const isReadMethod = /^(list|get|search|is|check|resolve)/i.test(method);
      const capPermMap: Record<string, { read: string; write: string }> = {
        'cap:messaging/v1': { read: 'im.chat.read', write: 'im.message.send' },
        'cap:docs/v1': { read: 'docs.read', write: 'docs.write' },
        'cap:tasks/v1': { read: 'tasks.read', write: 'tasks.write' },
        'cap:rtc/v1': { read: 'rtc.meeting.start', write: 'rtc.meeting.start' },
        'cap:directory/v1': { read: 'org.directory.read', write: 'org.directory.read' },
      };
      const mapped = capPermMap[capability];
      if (mapped) {
        const requiredPermission = isReadMethod ? mapped.read : mapped.write;
        const declaredKeys = callerEntry.record.manifest.permissions.declare.map((d) => d.key);
        this.policy.assertAllowed({
          principal,
          requiredPermission,
          pluginGrantedPermissions: [...callerEntry.record.grantedPermissions, ...declaredKeys],
          pluginId: callerPluginId,
        });
      }
    }

    return this.activeWorkspaceAls.run(principal.workspaceId || DEFAULT_WORKSPACE_ID, async () => {
      const fn = impl[method] as (...a: unknown[]) => Promise<TResult> | TResult;
      return await fn.apply(impl, args);
    });
  }

  // ==================== Protocol v2: Links, Previews, Domain Events & Intents ====================

  async createEntityLink(input: {
    fromUri: string;
    toUri: string;
    relation?: string;
    label?: string;
    metadata?: Record<string, unknown>;
    principal: Principal;
    createdByPlugin?: string;
  }): Promise<EntityLink> {
    const fromParsed = parseResourceUri(input.fromUri);
    const toParsed = parseResourceUri(input.toUri);
    if (!fromParsed || !toParsed) {
      throw new Error('Invalid Resource URI: expected nl://<workspaceId>/<pluginId>/<entityType>/<entityId>');
    }
    const wsId = input.principal.workspaceId || DEFAULT_WORKSPACE_ID;
    if (fromParsed.workspaceId !== wsId || toParsed.workspaceId !== wsId) {
      const err = new Error('Cross-workspace entity linking is forbidden within a single-workspace call');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    const relation = (input.relation ?? 'related').trim().toLowerCase().slice(0, 64) || 'related';
    const link = await this.db.upsertEntityLink({
      id: `lnk_${randomUUID().slice(0, 12)}`,
      workspaceId: wsId,
      fromUri: fromParsed.uri,
      toUri: toParsed.uri,
      relation,
      label: input.label?.trim().slice(0, 120) || undefined,
      createdBy: input.principal.id,
      createdByPlugin: input.createdByPlugin ?? 'core',
      metadata: input.metadata,
    });
    await this.audit.record({
      workspaceId: wsId,
      actorId: input.principal.id,
      actorType: input.principal.type,
      pluginId: input.createdByPlugin ?? 'core',
      action: 'entity.link.create',
      resource: `${fromParsed.uri} -> ${toParsed.uri}`,
      decision: 'allow',
      metadata: { relation, linkId: link.id },
    });
    return link;
  }

  async removeEntityLink(input: {
    id?: string;
    fromUri?: string;
    toUri?: string;
    relation?: string;
    principal: Principal;
  }): Promise<{ removed: number }> {
    const wsId = input.principal.workspaceId || DEFAULT_WORKSPACE_ID;
    const removed = await this.db.deleteEntityLink({
      workspaceId: wsId,
      id: input.id,
      fromUri: input.fromUri,
      toUri: input.toUri,
      relation: input.relation,
    });
    return { removed };
  }

  async resolveEntityPreview(uri: string, principal: Principal): Promise<EntityPreview | null> {
    const parsed = parseResourceUri(uri);
    if (!parsed) return null;
    const wsId = principal.workspaceId || DEFAULT_WORKSPACE_ID;
    if (parsed.workspaceId !== wsId) {
      return null;
    }
    const resolver = this.entityPreviewResolvers.get(`${parsed.pluginId}:${parsed.entityType}`);
    if (!resolver) {
      return {
        uri: parsed.uri,
        workspaceId: parsed.workspaceId,
        pluginId: parsed.pluginId,
        entityType: parsed.entityType,
        entityId: parsed.entityId,
        title: `${parsed.entityType} #${parsed.entityId}`,
      };
    }
    try {
      const partial = await this.activeWorkspaceAls.run(wsId, async () =>
        await resolver(parsed.entityId, { workspaceId: wsId, principal, uri: parsed.uri })
      );
      if (!partial) return null;
      return {
        uri: parsed.uri,
        workspaceId: parsed.workspaceId,
        pluginId: parsed.pluginId,
        entityType: parsed.entityType,
        entityId: parsed.entityId,
        ...partial,
      };
    } catch {
      return null;
    }
  }

  async listEntityLinks(
    uri: string,
    principal: Principal,
    options?: { direction?: 'both' | 'out' | 'in'; relation?: string; includePreviews?: boolean }
  ): Promise<EntityLink[]> {
    const parsed = parseResourceUri(uri);
    if (!parsed) throw new Error('Invalid Resource URI');
    const wsId = principal.workspaceId || DEFAULT_WORKSPACE_ID;
    if (parsed.workspaceId !== wsId) {
      const err = new Error('Cannot list links for a resource outside your active workspace');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    const links = await this.db.listEntityLinks(wsId, parsed.uri, options);
    if (!options?.includePreviews) return links;
    return Promise.all(
      links.map(async (lnk) => ({
        ...lnk,
        fromPreview: await this.resolveEntityPreview(lnk.fromUri, principal),
        toPreview: await this.resolveEntityPreview(lnk.toUri, principal),
      }))
    );
  }

  async emitDomainEvent<TData = Record<string, unknown>>(input: {
    sourcePluginId: string;
    type: string;
    data: TData;
    resourceUri?: string;
    principal?: Principal;
    workspaceId?: string;
    version?: string;
  }): Promise<DomainEventEnvelope<TData>> {
    const wsId =
      input.workspaceId ??
      input.principal?.workspaceId ??
      this.activeWorkspaceAls.getStore() ??
      DEFAULT_WORKSPACE_ID;
    const envelope: DomainEventEnvelope<TData> = {
      eventId: `dev_${randomUUID().slice(0, 14)}`,
      type: input.type.trim(),
      version: input.version ?? '1',
      workspaceId: wsId,
      sourcePluginId: input.sourcePluginId,
      actorId: input.principal?.id,
      resourceUri: input.resourceUri,
      timestamp: new Date().toISOString(),
      data: input.data,
    };
    await this.db.appendDomainEvent(envelope as DomainEventEnvelope);

    for (const sub of [...this.domainEventSubscribers]) {
      if (!domainEventMatches(sub.pattern, envelope.type)) continue;
      try {
        await this.activeWorkspaceAls.run(wsId, async () => {
          await sub.handler(envelope as DomainEventEnvelope);
        });
      } catch (err) {
        console.warn(
          `[domainEvents] Subscriber "${sub.pluginId}" failed handling "${envelope.type}":`,
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    this.broadcastRealtime({
      topic: `domain:${envelope.type}`,
      pluginId: input.sourcePluginId,
      workspaceId: wsId,
      payload: envelope,
      timestamp: envelope.timestamp,
      ephemeral: true,
    });

    return envelope;
  }

  async listDomainEvents(options: {
    workspaceId: string;
    typePrefix?: string;
    resourceUri?: string;
    limit?: number;
  }): Promise<DomainEventEnvelope[]> {
    return this.db.listDomainEvents(options);
  }

  listIntents(
    principal: Principal | null,
    acceptsType?: string
  ): Array<IntentContribution & { pluginId: string }> {
    const out: Array<IntentContribution & { pluginId: string }> = [];
    const wsId = principal?.workspaceId;
    for (const entry of this.plugins.values()) {
      if (wsId ? !this.isPluginEnabledForWorkspace(wsId, entry.record.manifest.id) : entry.record.status !== 'enabled') {
        continue;
      }
      const intents = entry.record.manifest.ui.intents ?? [];
      for (const intent of intents) {
        if (acceptsType && !intent.acceptsTypes.includes(acceptsType) && !intent.acceptsTypes.includes('*')) {
          continue;
        }
        if (
          !intent.requiredPermission ||
          (principal &&
            this.policy.evaluate({ principal, requiredPermission: intent.requiredPermission }).allowed)
        ) {
          out.push({ ...intent, pluginId: entry.record.manifest.id });
        }
      }
    }
    return out;
  }

  listRegisteredTools(workspaceId?: string): RegisteredAiTool[] {
    const all = [...this.tools.values()];
    if (!workspaceId) return all;
    return all.filter((t) => this.isPluginEnabledForWorkspace(workspaceId, t.pluginId));
  }

  getRegisteredTool(fullName: string): RegisteredAiTool | undefined {
    return this.tools.get(fullName);
  }

  async exportPluginData(
    pluginId: string,
    actor: Principal,
    options?: { maxRowsPerTable?: number }
  ): Promise<{
    pluginId: string;
    exportedAt: string;
    source: 'plugin_exporter' | 'schema_fallback';
    truncated: boolean;
    tableStats?: Record<string, { totalRows: number; exportedRows: number; truncated: boolean }>;
    excludedTables?: string[];
    data: Record<string, unknown>;
  }> {
    this.policy.assertAllowed({ principal: actor, requiredPermission: 'core.plugins.manage' });
    const entry = this.plugins.get(pluginId);
    let source: 'plugin_exporter' | 'schema_fallback' = 'plugin_exporter';
    let truncated = false;
    let tableStats: Record<string, { totalRows: number; exportedRows: number; truncated: boolean }> | undefined;
    let excludedTables: string[] | undefined;
    let data: Record<string, unknown>;
    if (entry && entry.record.status === 'enabled' && entry.ctx && entry.plugin.exportData) {
      data = await entry.plugin.exportData(entry.ctx);
    } else {
      // Safe-exit fallback: verified-ownership paginated table dump with explicit truncation stats & privacy filters
      source = 'schema_fallback';
      const dumped = await this.db.dumpPluginSchemaTables(pluginId, options?.maxRowsPerTable ?? 50000);
      if (!entry && Object.keys(dumped.tables).length === 0) {
        throw new Error(`Plugin "${pluginId}" not found and has no preserved data tables`);
      }
      truncated = dumped.truncated;
      tableStats = dumped.tableStats;
      excludedTables = dumped.excludedTables;
      data = { tables: dumped.tables };
    }
    await this.audit.record({
      workspaceId: actor.workspaceId,
      actorId: actor.id,
      actorType: actor.type,
      pluginId,
      action: 'plugin.data.export',
      decision: 'allow',
      metadata: { source, truncated },
    });
    return {
      pluginId,
      exportedAt: new Date().toISOString(),
      source,
      truncated,
      ...(tableStats ? { tableStats } : {}),
      ...(excludedTables && excludedTables.length > 0 ? { excludedTables } : {}),
      data,
    };
  }

  // ==================== Queries & Realtime ====================

  listPlugins(principal?: Principal | null): InstalledPluginRecord[] {
    return [...this.plugins.values()]
      .filter(
        (e) =>
          !e.record.ownerUserId ||
          !principal ||
          principal.type === 'system' ||
          principal.id === e.record.ownerUserId
      )
      .map((e) => this.serializePluginRecordForPrincipal(e, principal));
  }

  getPlugin(pluginId: string): InstalledPluginRecord | undefined {
    const entry = this.plugins.get(pluginId);
    return entry ? { ...entry.record } : undefined;
  }

  listDeclaredPermissions(): Array<PermissionDeclaration & { pluginId: string }> {
    const corePermissions: Array<PermissionDeclaration & { pluginId: string }> = [
      {
        pluginId: 'core',
        key: 'core.plugins.manage',
        name: '管理插件与安全策略',
        description: '安装、启停、熔断插件与查看权限授权',
        defaultRoles: ['owner', 'admin'],
        riskLevel: 'critical',
      },
      {
        pluginId: 'core',
        key: 'core.audit.read',
        name: '查看安全审计日志',
        defaultRoles: ['owner', 'admin'],
        riskLevel: 'read',
      },
      {
        pluginId: 'core',
        key: 'core.ai.use',
        name: '使用内置 AI 助手',
        defaultRoles: ['owner', 'admin', 'manager', 'member'],
        riskLevel: 'read',
      },
      {
        pluginId: 'core',
        key: 'core.ai.studio',
        name: '使用 Plugin Studio 编写插件',
        defaultRoles: ['owner', 'admin'],
        riskLevel: 'critical',
      },
      {
        pluginId: 'core',
        key: 'core.models.manage',
        name: '配置 AI 模型网关与密钥',
        defaultRoles: ['owner', 'admin'],
        riskLevel: 'critical',
      },
    ];
    return [...corePermissions, ...this.declaredPermissions.values()];
  }

  onRealtimeEvent(listener: (event: RealtimeEvent) => void): () => void {
    this.realtimeListeners.add(listener);
    return () => {
      this.realtimeListeners.delete(listener);
    };
  }

  private dispatchLocalRealtime(event: RealtimeEvent): void {
    for (const listener of this.realtimeListeners) {
      try {
        listener(event);
      } catch {
        // Isolate listener failures
      }
    }
    const subs = this.topicSubscribers.get(event.topic);
    if (subs) {
      for (const fn of subs) {
        try {
          fn(event.payload);
        } catch {
          // Isolate topic subscriber failures
        }
      }
    }
  }

  broadcastRealtime(event: RealtimeEvent): void {
    const sequenced = this.realtimeJournal.record(event);
    this.pushGateway.handleRealtimeEvent(sequenced, this.instanceFingerprint);
    void Promise.resolve(this.eventBus.publish(sequenced)).catch(() => {
      // Fallback to local delivery if external bus temporarily disconnects
      this.dispatchLocalRealtime(sequenced);
    });
  }

  getRealtimeCursor(): { latestSeq: number; earliestSeq: number; instanceId: string } {
    const cur = this.realtimeJournal.getCursor();
    return { ...cur, instanceId: this.instanceFingerprint };
  }

  async getRealtimeEventsSince(params: {
    workspaceId: string;
    userId: string;
    afterEventSeq: number;
    replayFirstWake?: boolean;
    limit?: number;
  }): Promise<RealtimeReplayResult & { instanceId: string }> {
    const res = await this.realtimeJournal.getEventsSince(params);
    return { ...res, instanceId: this.instanceFingerprint };
  }

  async getUiBootstrap(principal: Principal | null): Promise<UiBootstrapPayload> {
    const identityProvider = this.getIdentityProvider();
    const requiresSetupAdmin =
      identityProvider.mode === 'multi-user' && identityProvider.hasUsers
        ? !(await identityProvider.hasUsers())
        : false;

    const activeWsId = principal?.workspaceId;
    const navItems: Array<NavItem & { pluginId: string }> = [];
    for (const entry of this.plugins.values()) {
      if (
        activeWsId
          ? !this.isPluginEnabledForWorkspace(activeWsId, entry.record.manifest.id)
          : entry.record.status !== 'enabled'
      ) {
        continue;
      }
      if (
        entry.record.ownerUserId &&
        (!principal || (principal.type !== 'system' && principal.id !== entry.record.ownerUserId))
      ) {
        continue;
      }
      for (const item of entry.record.manifest.ui.navItems) {
        if (
          !item.requiredPermission ||
          (principal && this.policy.evaluate({ principal, requiredPermission: item.requiredPermission }).allowed)
        ) {
          navItems.push({ ...item, pluginId: entry.record.manifest.id });
        }
      }
    }
    navItems.sort((a, b) => a.order - b.order);

    const slotsRecord: Record<string, Array<SlotContribution & { pluginId: string }>> = {};
    for (const [targetSlot, contributions] of this.slots.entries()) {
      slotsRecord[targetSlot] = contributions.filter((c) => {
        if (activeWsId && !this.isPluginEnabledForWorkspace(activeWsId, c.pluginId)) {
          return false;
        }
        const ownerId = this.plugins.get(c.pluginId)?.record.ownerUserId;
        if (ownerId && (!principal || (principal.type !== 'system' && principal.id !== ownerId))) {
          return false;
        }
        return (
          !c.requiredPermission ||
          (principal && this.policy.evaluate({ principal, requiredPermission: c.requiredPermission }).allowed)
        );
      });
    }

    const workspaces: WorkspaceSummary[] =
      principal && identityProvider.listUserWorkspaces
        ? await identityProvider.listUserWorkspaces(principal.id).catch(() => [])
        : [];
    const activeWorkspace =
      (principal ? workspaces.find((w) => w.id === principal.workspaceId) : null) ??
      workspaces[0] ??
      null;
    const creationPolicy = identityProvider.getWorkspaceCreationPolicy
      ? await identityProvider.getWorkspaceCreationPolicy().catch(() => ({
          allowMemberCreateWorkspace: false,
        }))
      : { allowMemberCreateWorkspace: false };
    const isAdminActor = Boolean(
      principal &&
        (principal.roles.includes('admin') ||
          principal.roles.includes('owner') ||
          principal.permissions.includes('*') ||
          principal.permissions.includes('core.plugins.manage'))
    );
    const canCreateWorkspace = Boolean(
      principal &&
        identityProvider.mode === 'multi-user' &&
        (isAdminActor || creationPolicy.allowMemberCreateWorkspace)
    );

    const emptyDemoConfig = {
      deploymentMode: undefined as 'self-hosted' | 'sandbox' | 'cloud-multi-tenant' | undefined,
      publicSignupEnabled: false,
      guestQuickTryEnabled: false,
      publicLobbyWorkspaceId: null,
      publicLobbyWorkspaceName: null,
      demoBanner: null,
      maxWorkspaceMembers: 0,
      guestTtlHours: 0,
    };
    const demoConfig = identityProvider.getPublicDemoConfig
      ? await identityProvider.getPublicDemoConfig().catch(() => emptyDemoConfig)
      : emptyDemoConfig;
    const publicLobby =
      demoConfig.publicLobbyWorkspaceId && demoConfig.publicLobbyWorkspaceName
        ? {
            id: demoConfig.publicLobbyWorkspaceId,
            name: demoConfig.publicLobbyWorkspaceName,
            joined: workspaces.some((w) => w.id === demoConfig.publicLobbyWorkspaceId),
          }
        : null;

    return {
      authMode: identityProvider.mode,
      safeMode: this.safeMode,
      instanceFingerprint: this.instanceFingerprint,
      principal,
      requiresSetupAdmin,
      workspaces,
      activeWorkspace,
      canCreateWorkspace,
      allowMemberCreateWorkspace: creationPolicy.allowMemberCreateWorkspace,
      publicSignupEnabled: demoConfig.publicSignupEnabled,
      guestQuickTryEnabled: demoConfig.guestQuickTryEnabled,
      deploymentMode:
        demoConfig.deploymentMode ??
        (demoConfig.publicSignupEnabled || demoConfig.guestQuickTryEnabled
          ? 'sandbox'
          : 'self-hosted'),
      publicLobby,
      demoBanner: demoConfig.demoBanner ?? null,
      maxWorkspaceMembers: demoConfig.maxWorkspaceMembers,
      guestTtlHours: demoConfig.guestTtlHours,
      navItems,
      slots: slotsRecord,
      intents: this.listIntents(principal),
      declaredPermissions: this.listDeclaredPermissions(),
      plugins: this.listPlugins(principal),
    };
  }

  // ==================== Internals ====================

  private async persistEntryState(entry: InternalPluginEntry): Promise<void> {
    await this.db.savePluginState({
      pluginId: entry.record.manifest.id,
      status: entry.record.status,
      grantedPermissions: entry.record.grantedPermissions,
      grantedHosts: entry.record.grantedHosts,
      licenseToken: entry.licenseToken,
      lastError: entry.record.lastError,
    });
  }

  private async evaluateLicense(
    manifest: PluginManifest,
    licenseToken?: string
  ): Promise<{
    status: InstalledPluginRecord['licenseStatus'];
    details?: InstalledPluginRecord['licenseDetails'];
    reason?: string;
  }> {
    if (manifest.pricing.licenseCheck !== 'ed25519-offline') {
      return { status: 'not-required' };
    }
    if (!licenseToken) {
      return { status: 'missing', reason: 'No offline license token provided' };
    }
    const users = await this.getDirectoryProvider().listUsers(DEFAULT_WORKSPACE_ID);
    let lastStatus: InstalledPluginRecord['licenseStatus'] = 'invalid';
    let lastReason: string | undefined = 'No trusted Hub public key verified this license';

    for (const pubKey of this.trustedPublicKeys.values()) {
      const res = verifyOfflineLicense(licenseToken, pubKey, {
        pluginId: manifest.id,
        instanceFingerprint: this.instanceFingerprint,
        currentSeats: users.length,
      });
      if (res.valid && res.payload) {
        return {
          status: 'valid',
          details: {
            orgId: res.payload.orgId,
            plan: res.payload.plan,
            maxSeats: res.payload.maxSeats,
            expiresAt: res.payload.expiresAt,
          },
        };
      }
      if (res.status === 'expired') {
        lastStatus = 'expired';
        lastReason = res.reason;
      } else if (res.status === 'seat_exceeded' || res.status === 'mismatch') {
        lastStatus = 'invalid';
        lastReason = res.reason;
      } else if (!lastReason || lastReason.startsWith('No trusted')) {
        lastReason = res.reason;
      }
    }

    return {
      status: lastStatus,
      reason: lastReason,
    };
  }

  private runDisposers(entry: InternalPluginEntry): void {
    while (entry.disposers.length > 0) {
      const dispose = entry.disposers.pop();
      try {
        dispose?.();
      } catch {
        // Ensure every disposer runs
      }
    }
  }

  private createPluginContext(entry: InternalPluginEntry, pluginDb: PluginDatabase): PluginContext {
    const pluginId = entry.record.manifest.id;
    const manifest = entry.record.manifest;

    const declaredPermKeys = new Set(manifest.permissions.declare.map((d) => d.key));
    const effectivePluginGranted = () => [
      ...entry.record.grantedPermissions,
      ...declaredPermKeys,
    ];

    return {
      pluginId,
      manifest,
      db: pluginDb,
      secrets: this.vault.scoped(pluginId),
      ephemeral: {
        hset: (bucket, field, value, ttlMs) =>
          this.ephemeral.hset(`${pluginId}:${bucket}`, field, value, ttlMs),
        hdel: (bucket, field) => this.ephemeral.hdel(`${pluginId}:${bucket}`, field),
        hgetall: <T = unknown>(bucket: string) =>
          this.ephemeral.hgetall<T>(`${pluginId}:${bucket}`),
        del: (bucket) => this.ephemeral.del(`${pluginId}:${bucket}`),
      },

      network: {
        fetch: async (url: string, init?: RequestInit) => {
          return this.egress.safeFetch(
            url,
            {
              allowedHosts: entry.record.grantedHosts,
              allowPrivateNetwork: manifest.network.allowPrivateNetwork,
            },
            init
          );
        },
      },

      capabilities: {
        register: <T>(
          capability: string,
          implementation: T,
          options?: { priority?: number; providerKey?: string }
        ) => {
          const dispose = this.registerCapabilityEntry(capability, pluginId, implementation, options);
          entry.disposers.push(dispose);
        },
        get: <T>(capability: string) => this.getCapability<T>(capability),
        require: <T>(capability: string) => {
          const impl = this.getCapability<T>(capability);
          if (!impl) {
            throw new Error(`Required capability "${capability}" is not available`);
          }
          return impl;
        },
        getAll: <T>(capability: string) => this.getCapabilities<T>(capability),
        getByProvider: <T>(capability: string, pluginIdOrKey: string) =>
          this.getCapabilityByProvider<T>(capability, pluginIdOrKey),
        call: <TResult = unknown>(
          capability: string,
          method: string,
          args: unknown[],
          principal: Principal,
          options?: { providerId?: string }
        ) =>
          this.invokeCapabilityRpc<TResult>({
            capability,
            method,
            args,
            principal,
            callerPluginId: pluginId,
            providerId: options?.providerId,
          }),
        list: () => this.listCapabilities(),
        listProviders: (capability?: string) => this.listCapabilityProviders(capability),
      },

      hooks: {
        on: <T = Record<string, unknown>>(hookName: string, handler: PluginHookHandler<T>) => {
          const list = this.hooks.get(hookName) ?? [];
          const wrapped = { pluginId, handler: handler as PluginHookHandler };
          list.push(wrapped);
          this.hooks.set(hookName, list);
          const off = () => {
            const cur = this.hooks.get(hookName);
            if (cur) {
              this.hooks.set(
                hookName,
                cur.filter((item) => item !== wrapped)
              );
            }
          };
          entry.disposers.push(off);
          return off;
        },
        emit: <T = Record<string, unknown>>(hookName: string, payload: T, principal: Principal) =>
          this.emitHook(hookName, payload, principal, pluginId),
      },

      events: {
        publish: (topic: string, payload: unknown, targetUserIds?: string[], workspaceId?: string) => {
          const payloadWs =
            payload &&
            typeof payload === 'object' &&
            typeof (payload as Record<string, unknown>).workspaceId === 'string' &&
            (payload as Record<string, unknown>).workspaceId
              ? String((payload as Record<string, unknown>).workspaceId)
              : undefined;
          const resolvedWs =
            workspaceId ?? payloadWs ?? this.activeWorkspaceAls.getStore() ?? DEFAULT_WORKSPACE_ID;
          this.broadcastRealtime({
            topic,
            pluginId,
            workspaceId: resolvedWs,
            targetUserIds,
            payload,
            timestamp: new Date().toISOString(),
          });
        },
        subscribe: (topic: string, handler: (payload: unknown) => void) => {
          let set = this.topicSubscribers.get(topic);
          if (!set) {
            set = new Set();
            this.topicSubscribers.set(topic, set);
          }
          set.add(handler);
          const off = () => {
            this.topicSubscribers.get(topic)?.delete(handler);
          };
          entry.disposers.push(off);
          return off;
        },
      },

      domainEvents: {
        emit: <TData = Record<string, unknown>>(input: {
          type: string;
          data: TData;
          resourceUri?: string;
          principal?: Principal;
          workspaceId?: string;
          version?: string;
        }) =>
          this.emitDomainEvent<TData>({
            sourcePluginId: pluginId,
            ...input,
          }),
        on: <TData = Record<string, unknown>>(
          pattern: string,
          handler: DomainEventHandler<TData>
        ) => {
          const sub = {
            pluginId,
            pattern,
            handler: handler as DomainEventHandler,
          };
          this.domainEventSubscribers.add(sub);
          const off = () => {
            this.domainEventSubscribers.delete(sub);
          };
          entry.disposers.push(off);
          return off;
        },
        listRecent: (options) =>
          this.listDomainEvents({
            workspaceId: options?.workspaceId ?? this.activeWorkspaceAls.getStore() ?? DEFAULT_WORKSPACE_ID,
            typePrefix: options?.typePrefix,
            resourceUri: options?.resourceUri,
            limit: options?.limit,
          }),
      },

      links: {
        link: (input) =>
          this.createEntityLink({
            ...input,
            createdByPlugin: pluginId,
          }),
        unlink: (input) => this.removeEntityLink(input),
        listFor: (uri, principal, options) => this.listEntityLinks(uri, principal, options),
      },

      scheduler: {
        schedule: (options: ScheduleJobOptions) => {
          const wsId =
            options.workspaceId ?? this.activeWorkspaceAls.getStore() ?? DEFAULT_WORKSPACE_ID;
          if (options.handler) {
            const off = this.scheduler.registerHandler(pluginId, options.jobKey, options.handler);
            entry.disposers.push(off);
          }
          return this.scheduler.schedule(pluginId, wsId, options);
        },
        registerHandler: (jobKey: string, handler: ScheduledJobHandler) => {
          const off = this.scheduler.registerHandler(pluginId, jobKey, handler);
          entry.disposers.push(off);
          return off;
        },
        cancel: (jobKey: string, workspaceId?: string) =>
          this.scheduler.cancel(
            pluginId,
            workspaceId ?? this.activeWorkspaceAls.getStore() ?? DEFAULT_WORKSPACE_ID,
            jobKey
          ),
        listJobs: (workspaceId?: string) =>
          this.scheduler.listJobs(
            workspaceId ?? this.activeWorkspaceAls.getStore() ?? DEFAULT_WORKSPACE_ID,
            pluginId
          ),
      },

      entities: {
        setExtension: async (entityType, entityId, namespace, data, principal) => {
          await this.db.setEntityExtension(entityType, entityId, namespace, pluginId, data);
          await this.audit.record({
            workspaceId: principal.workspaceId,
            actorId: principal.id,
            actorType: principal.type,
            pluginId,
            action: 'entity.extension.write',
            resource: `${entityType}:${entityId}:${namespace}`,
            decision: 'allow',
          });
        },
        getExtensions: (entityType, entityId) => this.db.getEntityExtensions(entityType, entityId),
        registerPreviewResolver: (entityType: string, resolver: EntityPreviewResolver) => {
          const key = `${pluginId}:${entityType}`;
          this.entityPreviewResolvers.set(key, resolver);
          const off = () => {
            if (this.entityPreviewResolvers.get(key) === resolver) {
              this.entityPreviewResolvers.delete(key);
            }
          };
          entry.disposers.push(off);
          return off;
        },
        resolvePreview: (uri: string, principal: Principal) =>
          this.resolveEntityPreview(uri, principal),
      },

      actions: {
        register: <TInput = Record<string, unknown>, TOutput = unknown>(
          actionName: string,
          handler: PluginActionHandler<TInput, TOutput>
        ) => {
          const fullKey = `${pluginId}:${actionName}`;
          this.actions.set(fullKey, { pluginId, handler: handler as PluginActionHandler });
          entry.disposers.push(() => {
            if (this.actions.get(fullKey)?.pluginId === pluginId) {
              this.actions.delete(fullKey);
            }
          });
        },
        invoke: <TOutput = unknown>(
          targetPluginId: string,
          actionName: string,
          payload: Record<string, unknown>,
          principal: Principal
        ) => this.invokeAction<TOutput>(targetPluginId, actionName, payload, principal, pluginId),
      },

      tools: {
        register: <TArgs = Record<string, unknown>, TResult = unknown>(
          toolName: string,
          handler: PluginToolHandler<TArgs, TResult>
        ) => {
          const decl = manifest.ai.tools.find((t) => t.name === toolName);
          if (!decl) {
            throw new Error(
              `Plugin "${pluginId}" tried to register undeclared AI tool "${toolName}"`
            );
          }
          const fullName = `${pluginId}.${toolName}`;
          this.tools.set(fullName, {
            pluginId,
            fullName,
            declaration: decl,
            handler: handler as PluginToolHandler,
          });
          entry.disposers.push(() => {
            if (this.tools.get(fullName)?.pluginId === pluginId) {
              this.tools.delete(fullName);
            }
          });
        },
      },

      security: {
        checkPermission: (principal: Principal, requiredPermission: string) =>
          this.policy.evaluate({
            principal,
            requiredPermission,
            pluginGrantedPermissions: effectivePluginGranted(),
            pluginId,
          }),
        assertPermission: (principal: Principal, requiredPermission: string) =>
          this.policy.assertAllowed({
            principal,
            requiredPermission,
            pluginGrantedPermissions: effectivePluginGranted(),
            pluginId,
          }),
        listDeclaredPermissions: () => this.listDeclaredPermissions(),
        audit: async (input) => {
          await this.audit.record({
            workspaceId: input.principal.workspaceId,
            actorId: input.principal.id,
            actorType: input.principal.type,
            pluginId,
            action: input.action,
            resource: input.resource,
            decision: input.decision,
            reason: input.reason,
            metadata: input.metadata,
          });
        },
      },

      identity: {
        getIdentityProvider: () => this.getIdentityProvider(),
        getDirectoryProvider: () => this.getDirectoryProvider(),
      },

      search: {
        registerProvider: (provider) => {
          const off = this.search.registerProvider(pluginId, async (q, principal) => {
            const raw = await provider(q, principal);
            return raw.map((item) => ({ ...item, pluginId }));
          });
          entry.disposers.push(() => {
            off();
            this.search.removePluginDocuments(pluginId);
          });
          return off;
        },
        indexDocument: (doc) => {
          const resolvedWs = doc.workspaceId ?? this.activeWorkspaceAls.getStore();
          this.search.indexDocument({ ...doc, workspaceId: resolvedWs, pluginId });
        },
        removeDocument: (id) => {
          this.search.removeDocument(pluginId, id);
        },
      },

      logger: {
        info: (message, meta) => console.log(`[plugin:${pluginId}] ${message}`, meta ?? ''),
        warn: (message, meta) => console.warn(`[plugin:${pluginId}] ${message}`, meta ?? ''),
        error: (message, meta) => console.error(`[plugin:${pluginId}] ${message}`, meta ?? ''),
      },
    };
  }
}
