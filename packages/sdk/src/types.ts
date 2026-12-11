import type {
  CapabilityProviderDescriptor,
  DirectoryProviderContract,
  DomainEventEnvelope,
  EntityLink,
  EntityPreview,
  IdentityProviderContract,
  PermissionDeclaration,
  PluginManifest,
  PluginManifestInput,
  PluginMigration,
  Principal,
  ScheduledJobRecord,
  SearchResultItem,
} from '@nebulaloom/protocol';

export interface PluginDatabase {
  readonly schemaName: string;
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<T[]>;
  queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<T | null>;
  exec(sql: string): Promise<void>;
}

export interface PluginSecretsHandle {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  listKeys(): Promise<string[]>;
}

export interface PluginEphemeralHandle {
  hset(bucket: string, field: string, value: unknown, ttlMs: number): Promise<void>;
  hdel(bucket: string, field: string): Promise<void>;
  hgetall<T = unknown>(bucket: string): Promise<Record<string, T>>;
  del(bucket: string): Promise<void>;
}

export interface PluginActionContext {
  principal: Principal;
  sourcePluginId?: string;
}

export type PluginActionHandler<TInput = Record<string, unknown>, TOutput = unknown> = (
  payload: TInput,
  ctx: PluginActionContext
) => Promise<TOutput> | TOutput;

export type PluginHookHandler<TPayload = Record<string, unknown>> = (
  payload: TPayload,
  ctx: { principal: Principal; sourcePluginId: string }
) => Promise<TPayload | void> | TPayload | void;

export type PluginToolHandler<TArgs = Record<string, unknown>, TResult = unknown> = (
  args: TArgs,
  ctx: { principal: Principal }
) => Promise<TResult> | TResult;

export type EntityPreviewResolver = (
  entityId: string,
  ctx: { workspaceId: string; principal: Principal; uri: string }
) => Promise<Omit<EntityPreview, 'uri' | 'workspaceId' | 'pluginId' | 'entityType' | 'entityId'> | null> | Omit<EntityPreview, 'uri' | 'workspaceId' | 'pluginId' | 'entityType' | 'entityId'> | null;

export type DomainEventHandler<TData = Record<string, unknown>> = (
  event: DomainEventEnvelope<TData>
) => Promise<void> | void;

export type ScheduledJobHandler = (job: ScheduledJobRecord) => Promise<void> | void;

export interface ScheduleJobOptions {
  /** Stable per-(workspaceId, pluginId) job key; re-scheduling updates the existing job idempotently */
  jobKey: string;
  workspaceId?: string;
  /** Run once at a specific ISO timestamp */
  runAt?: string | Date;
  /** Run once after N milliseconds */
  delayMs?: number;
  /** Repeat every N milliseconds (minimum 1000ms) */
  intervalMs?: number;
  /** Standard 5-field UTC cron expression: "min hour dom mon dow" (e.g. "0 9 * * 1-5") */
  cron?: string;
  payload?: Record<string, unknown>;
  /** Optional inline handler (also automatically registered for `jobKey`) */
  handler?: ScheduledJobHandler;
}

export interface PluginContext {
  readonly pluginId: string;
  readonly manifest: PluginManifest;
  readonly db: PluginDatabase;
  readonly secrets: PluginSecretsHandle;
  /** Shared TTL ephemeral store (in-memory on single node; auto-backed by Redis in HA cluster mode) */
  readonly ephemeral?: PluginEphemeralHandle;
  readonly network: {
    fetch(url: string, init?: RequestInit): Promise<Response>;
  };
  readonly capabilities: {
    register<T>(
      capability: string,
      implementation: T,
      options?: { priority?: number; providerKey?: string }
    ): void;
    get<T>(capability: string): T | null;
    require<T>(capability: string): T;
    getAll<T>(capability: string): Array<{
      pluginId: string;
      providerKey: string;
      priority: number;
      implementation: T;
    }>;
    getByProvider<T>(capability: string, pluginIdOrKey: string): T | null;
    /** Async RPC invocation across both in-process & Worker-sandboxed plugins (enforces User ∩ Plugin checks) */
    call<TResult = unknown>(
      capability: string,
      method: string,
      args: unknown[],
      principal: Principal,
      options?: { providerId?: string }
    ): Promise<TResult>;
    list(): string[];
    listProviders(capability?: string): CapabilityProviderDescriptor[];
  };
  readonly hooks: {
    on<T = Record<string, unknown>>(hookName: string, handler: PluginHookHandler<T>): () => void;
    emit<T = Record<string, unknown>>(
      hookName: string,
      payload: T,
      principal: Principal
    ): Promise<T>;
  };
  readonly events: {
    publish(topic: string, payload: unknown, targetUserIds?: string[], workspaceId?: string): void;
    subscribe(topic: string, handler: (payload: unknown) => void): () => void;
  };
  /** Structured durable cross-plugin domain events with exact & wildcard ("docs.*") subscriptions */
  readonly domainEvents: {
    emit<TData = Record<string, unknown>>(input: {
      type: string;
      data: TData;
      resourceUri?: string;
      principal?: Principal;
      workspaceId?: string;
      version?: string;
    }): Promise<DomainEventEnvelope<TData>>;
    on<TData = Record<string, unknown>>(
      pattern: string,
      handler: DomainEventHandler<TData>
    ): () => void;
    listRecent(options?: {
      workspaceId?: string;
      typePrefix?: string;
      resourceUri?: string;
      limit?: number;
    }): Promise<DomainEventEnvelope[]>;
  };
  /** Bidirectional cross-plugin resource link graph (Resource URI -> Resource URI) */
  readonly links: {
    link(input: {
      fromUri: string;
      toUri: string;
      relation?: string;
      label?: string;
      metadata?: Record<string, unknown>;
      principal: Principal;
    }): Promise<EntityLink>;
    unlink(input: {
      id?: string;
      fromUri?: string;
      toUri?: string;
      relation?: string;
      principal: Principal;
    }): Promise<{ removed: number }>;
    listFor(
      uri: string,
      principal: Principal,
      options?: { direction?: 'both' | 'out' | 'in'; relation?: string; includePreviews?: boolean }
    ): Promise<EntityLink[]>;
  };
  /** Persistent workspace-scoped job scheduler (one-shot, interval, or 5-field cron) */
  readonly scheduler: {
    schedule(options: ScheduleJobOptions): Promise<ScheduledJobRecord>;
    registerHandler(jobKey: string, handler: ScheduledJobHandler): () => void;
    cancel(jobKey: string, workspaceId?: string): Promise<boolean>;
    listJobs(workspaceId?: string): Promise<ScheduledJobRecord[]>;
  };
  readonly entities: {
    setExtension(
      entityType: string,
      entityId: string,
      namespace: string,
      data: Record<string, unknown>,
      principal: Principal
    ): Promise<void>;
    getExtensions(
      entityType: string,
      entityId: string
    ): Promise<Record<string, Record<string, unknown>>>;
    registerPreviewResolver(entityType: string, resolver: EntityPreviewResolver): () => void;
    resolvePreview(uri: string, principal: Principal): Promise<EntityPreview | null>;
  };
  readonly actions: {
    register<TInput = Record<string, unknown>, TOutput = unknown>(
      actionName: string,
      handler: PluginActionHandler<TInput, TOutput>
    ): void;
    invoke<TOutput = unknown>(
      targetPluginId: string,
      actionName: string,
      payload: Record<string, unknown>,
      principal: Principal
    ): Promise<TOutput>;
  };
  readonly tools: {
    register<TArgs = Record<string, unknown>, TResult = unknown>(
      toolName: string,
      handler: PluginToolHandler<TArgs, TResult>
    ): void;
  };
  readonly security: {
    checkPermission(principal: Principal, requiredPermission: string): { allowed: boolean; reason: string };
    assertPermission(principal: Principal, requiredPermission: string): void;
    listDeclaredPermissions(): Array<PermissionDeclaration & { pluginId: string }>;
    audit(input: {
      principal: Principal;
      action: string;
      resource?: string;
      decision: 'allow' | 'deny' | 'pending_approval' | 'error';
      reason?: string;
      metadata?: Record<string, unknown>;
    }): Promise<void>;
  };
  readonly identity: {
    getIdentityProvider(): IdentityProviderContract;
    getDirectoryProvider(): DirectoryProviderContract;
  };
  readonly search: {
    registerProvider(
      provider: (query: string, principal: Principal) => Promise<SearchResultItem[]> | SearchResultItem[]
    ): () => void;
    indexDocument(doc: Omit<SearchResultItem, 'pluginId'>): void;
    removeDocument(id: string): void;
  };
  readonly logger: {
    info(message: string, meta?: Record<string, unknown>): void;
    warn(message: string, meta?: Record<string, unknown>): void;
    error(message: string, meta?: Record<string, unknown>): void;
  };
}

export interface NebulaLoomPlugin {
  readonly manifest: PluginManifest;
  setup(ctx: PluginContext): Promise<void> | void;
  teardown?(ctx: PluginContext): Promise<void> | void;
  exportData?(ctx: PluginContext): Promise<Record<string, unknown>>;
}

export interface DefinePluginOptions {
  manifest: PluginManifestInput;
  /** Optional declarative schema migrations executed idempotently in ascending version order */
  migrations?: PluginMigration[];
  setup(ctx: PluginContext): Promise<void> | void;
  teardown?(ctx: PluginContext): Promise<void> | void;
  exportData?(ctx: PluginContext): Promise<Record<string, unknown>>;
}
