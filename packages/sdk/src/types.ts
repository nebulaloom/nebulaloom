import type {
  DirectoryProviderContract,
  IdentityProviderContract,
  PermissionDeclaration,
  PluginManifest,
  PluginManifestInput,
  Principal,
  SearchResultItem,
} from '@nebulaloom/protocol';

export interface PluginDatabase {
  readonly schemaName: string;
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<T[]>;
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
    register<T>(capability: string, implementation: T): void;
    get<T>(capability: string): T | null;
    require<T>(capability: string): T;
    list(): string[];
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
  setup(ctx: PluginContext): Promise<void> | void;
  teardown?(ctx: PluginContext): Promise<void> | void;
  exportData?(ctx: PluginContext): Promise<Record<string, unknown>>;
}
