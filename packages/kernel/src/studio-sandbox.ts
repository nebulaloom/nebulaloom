import { randomUUID } from 'node:crypto';
import type {
  DomainEventEnvelope,
  EntityLink,
  PluginManifest,
  Principal,
  ScheduledJobRecord,
  SecurityScanReport,
} from '@nebulaloom/protocol';
import type { NebulaLoomPlugin, PluginContext, PluginDatabase } from '@nebulaloom/sdk';
import { PolicyEngine, scanPluginSource } from '@nebulaloom/security';
import { PGliteSqlBackend } from './db-backend.js';
import { assertPluginSqlIsolated, sanitizeSchemaName } from './db.js';
import type { NebulaLoomKernel } from './kernel.js';
import { loadSandboxedPluginModule } from './sandbox-worker.js';

export type StudioSandboxMode = 'sandbox' | 'live';
export type StudioSimulatedRole = 'owner' | 'manager' | 'member' | 'intern';

export interface StudioTraceEntry {
  id: string;
  timestamp: string;
  kind: 'sql' | 'action' | 'tool' | 'log' | 'capability' | 'event' | 'network' | 'error';
  label: string;
  detail?: string;
  durationMs?: number;
  ok: boolean;
  intercepted?: boolean;
  meta?: Record<string, unknown>;
}

export interface StudioCapturedCard {
  id: string;
  timestamp: string;
  channelId: string;
  channelName?: string;
  deliveredLive: boolean;
  kind: 'card' | 'message';
  text?: string;
  card?: Record<string, unknown>;
}

export interface StudioTableSnapshot {
  tableName: string;
  columns: string[];
  rowCount: number;
  rows: Array<Record<string, unknown>>;
}

export interface StudioCustomTestCase {
  id: string;
  name: string;
  kind: 'action' | 'tool';
  target: string;
  role?: StudioSimulatedRole;
  payload: Record<string, unknown>;
  expectOk?: boolean;
  expectContains?: string;
}

export interface StudioTestCheckResult {
  id: string;
  name: string;
  category: 'compile' | 'security' | 'database' | 'ui' | 'crud' | 'ai' | 'rbac' | 'export' | 'custom';
  status: 'pass' | 'warn' | 'fail' | 'skip';
  durationMs: number;
  summary: string;
  detail?: string;
}

export interface StudioTestReport {
  ok: boolean;
  passedCount: number;
  warnCount: number;
  failedCount: number;
  totalCount: number;
  durationMs: number;
  tablesCreated: string[];
  registeredActions: string[];
  registeredTools: string[];
  checks: StudioTestCheckResult[];
  failedDiagnosticSummary: string;
  ranAt: string;
}

export interface StudioSandboxOptions {
  mode?: StudioSandboxMode;
  allowLiveWrites?: boolean;
  allowLiveNetwork?: boolean;
  hostKernel?: NebulaLoomKernel;
  hostPrincipal?: Principal;
  mockHttpResponses?: Record<string, { status?: number; body: unknown }>;
}

export interface StudioSandboxState {
  sessionId: string;
  pluginId: string;
  mode: StudioSandboxMode;
  allowLiveWrites: boolean;
  allowLiveNetwork: boolean;
  bootedAt: string;
  setupOk: boolean;
  setupError?: string;
  registeredActions: string[];
  registeredTools: string[];
  tables: StudioTableSnapshot[];
  traces: StudioTraceEntry[];
  capturedCards: StudioCapturedCard[];
  emittedEvents: Array<{ type: string; data: unknown; resourceUri?: string; timestamp: string }>;
  scheduledJobs: ScheduledJobRecord[];
  referenceUsers: Array<{ id: string; username: string; displayName: string }>;
  referenceChannels: Array<{ id: string; name: string; type: string }>;
  liveWorkspacePlugins: string[];
}

const MAX_TRACES = 200;
const MAX_CARDS = 40;
const READ_ACTION_REGEX = /^(list|get|search|render|summary|summarize|export|check|status|query|read|describe|preview|count|stats|find|fetch|inspect|view|discover)/i;

function buildSimulatedPrincipal(
  role: StudioSimulatedRole,
  manifest: PluginManifest,
  hostPrincipal?: Principal
): Principal {
  const wsId = hostPrincipal?.workspaceId || 'ws_studio_sandbox';
  if (role === 'owner') {
    return {
      id: hostPrincipal?.id || 'usr_studio_owner',
      workspaceId: wsId,
      type: 'user',
      username: hostPrincipal?.username || 'studio_owner',
      displayName: hostPrincipal?.displayName ? `${hostPrincipal.displayName} (管理员)` : '沙箱管理员',
      roles: ['owner', 'admin'],
      permissions: ['*'],
      isServerAdmin: true,
    };
  }
  const declaredForRole = manifest.permissions.declare
    .filter((d) => d.defaultRoles.includes(role))
    .map((d) => d.key);
  const basePerms: Record<Exclude<StudioSimulatedRole, 'owner'>, string[]> = {
    manager: ['im.chat.read', 'im.message.send', 'tasks.read', 'tasks.write', 'docs.read', 'docs.write', 'org.directory.read'],
    member: ['im.chat.read', 'im.message.send', 'tasks.read', 'tasks.write', 'docs.read', 'org.directory.read'],
    intern: ['im.chat.read', 'org.directory.read'],
  };
  return {
    id: `usr_studio_${role}`,
    workspaceId: wsId,
    type: 'user',
    username: `studio_${role}`,
    displayName:
      role === 'manager' ? '模拟主管 (Manager)' : role === 'member' ? '模拟成员 (Member)' : '模拟实习生 (Intern)',
    roles: [role],
    permissions: Array.from(new Set([...basePerms[role], ...declaredForRole])),
    isServerAdmin: false,
  };
}

function summarizeValue(val: unknown, maxLen = 280): string {
  try {
    const str = typeof val === 'string' ? val : JSON.stringify(val);
    if (!str) return '';
    return str.length > maxLen ? `${str.slice(0, maxLen)}…` : str;
  } catch {
    return String(val);
  }
}

/**
 * Real Ephemeral PostgreSQL (PGlite) + Optional Live-Local-Environment Bridge
 * for interactive in-app plugin preview, testing, and debugging.
 */
export class StudioSandboxSession {
  readonly sessionId = `sbx_${randomUUID().slice(0, 10)}`;
  readonly bootedAt = new Date().toISOString();
  readonly plugin: NebulaLoomPlugin;
  readonly schemaName: string;

  mode: StudioSandboxMode;
  allowLiveWrites: boolean;
  allowLiveNetwork: boolean;
  lastUsedAt = Date.now();

  private readonly backend: PGliteSqlBackend;
  private readonly policy = new PolicyEngine();
  private readonly hostKernel?: NebulaLoomKernel;
  private readonly hostPrincipal?: Principal;
  private readonly mockHttpResponses: Record<string, { status?: number; body: unknown }>;

  private readonly registeredActions = new Map<
    string,
    (payload: Record<string, unknown>, meta: { principal: Principal; sourcePluginId?: string }) => Promise<unknown> | unknown
  >();
  private readonly registeredTools = new Map<
    string,
    (args: Record<string, unknown>, meta: { principal: Principal }) => Promise<unknown> | unknown
  >();
  private readonly traces: StudioTraceEntry[] = [];
  private readonly capturedCards: StudioCapturedCard[] = [];
  private readonly emittedEvents: Array<{ type: string; data: unknown; resourceUri?: string; timestamp: string }> = [];
  private readonly scheduledJobs: ScheduledJobRecord[] = [];
  private readonly secretsStore = new Map<string, string>();
  private readonly ephemeralStore = new Map<string, Map<string, unknown>>();
  private readonly entityExtensions = new Map<string, Record<string, unknown>>();
  private readonly localLinks: EntityLink[] = [];

  private ctx!: PluginContext;
  private setupOk = false;
  private setupError?: string;
  private closed = false;

  private constructor(plugin: NebulaLoomPlugin, options: StudioSandboxOptions) {
    this.plugin = plugin;
    this.mode = options.mode ?? 'sandbox';
    this.allowLiveWrites = Boolean(options.allowLiveWrites);
    this.allowLiveNetwork = Boolean(options.allowLiveNetwork);
    this.hostKernel = options.hostKernel;
    this.hostPrincipal = options.hostPrincipal;
    this.mockHttpResponses = options.mockHttpResponses ?? {};
    this.schemaName = sanitizeSchemaName(plugin.manifest.id);
    this.backend = new PGliteSqlBackend();
  }

  static async create(
    sourceCode: string,
    options: StudioSandboxOptions = {}
  ): Promise<StudioSandboxSession> {
    const plugin = loadSandboxedPluginModule(sourceCode, 'studio-sandbox.js');
    const session = new StudioSandboxSession(plugin, options);
    await session.boot();
    return session;
  }

  static async createFromPlugin(
    plugin: NebulaLoomPlugin,
    options: StudioSandboxOptions = {}
  ): Promise<StudioSandboxSession> {
    const session = new StudioSandboxSession(plugin, options);
    await session.boot();
    return session;
  }

  private pushTrace(entry: Omit<StudioTraceEntry, 'id' | 'timestamp'>): void {
    this.traces.push({
      id: `trc_${randomUUID().slice(0, 8)}`,
      timestamp: new Date().toISOString(),
      ...entry,
    });
    if (this.traces.length > MAX_TRACES) {
      this.traces.shift();
    }
  }

  private pushCard(entry: Omit<StudioCapturedCard, 'id' | 'timestamp'>): void {
    this.capturedCards.unshift({
      id: `crd_${randomUUID().slice(0, 8)}`,
      timestamp: new Date().toISOString(),
      ...entry,
    });
    if (this.capturedCards.length > MAX_CARDS) {
      this.capturedCards.pop();
    }
  }

  updateMode(opts: {
    mode?: StudioSandboxMode;
    allowLiveWrites?: boolean;
    allowLiveNetwork?: boolean;
  }): void {
    if (opts.mode) this.mode = opts.mode;
    if (opts.allowLiveWrites !== undefined) this.allowLiveWrites = opts.allowLiveWrites;
    if (opts.allowLiveNetwork !== undefined) this.allowLiveNetwork = opts.allowLiveNetwork;
    this.lastUsedAt = Date.now();
  }

  resolvePrincipal(role?: StudioSimulatedRole): Principal {
    if (this.mode === 'live' && this.hostPrincipal && (!role || role === 'owner')) {
      return this.hostPrincipal;
    }
    if (role) {
      return buildSimulatedPrincipal(role, this.plugin.manifest, this.hostPrincipal);
    }
    return this.hostPrincipal ?? buildSimulatedPrincipal('owner', this.plugin.manifest);
  }

  private buildPluginDatabase(): PluginDatabase {
    const schemaName = this.schemaName;
    const query = async <T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params: unknown[] = []
    ): Promise<T[]> => {
      if (this.closed) throw new Error('Sandbox session is closed');
      if (typeof sql !== 'string' || !sql.trim()) {
        throw new Error('ctx.db.query requires a non-empty SQL string');
      }
      const started = Date.now();
      try {
        assertPluginSqlIsolated(sql, schemaName);
        const rows = await this.backend.queryInSchema<T>(schemaName, sql, params);
        this.pushTrace({
          kind: 'sql',
          label: sql.trim().replace(/\s+/g, ' ').slice(0, 120),
          detail: params.length > 0 ? `params=${summarizeValue(params, 160)} · ${rows.length} rows` : `${rows.length} rows`,
          durationMs: Date.now() - started,
          ok: true,
        });
        return rows;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.pushTrace({
          kind: 'sql',
          label: sql.trim().replace(/\s+/g, ' ').slice(0, 120),
          detail: msg,
          durationMs: Date.now() - started,
          ok: false,
        });
        throw err;
      }
    };

    const queryOne = async <T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params: unknown[] = []
    ): Promise<T | null> => {
      const rows = await query<T>(sql, params);
      return rows[0] ?? null;
    };

    const exec = async (sql: string): Promise<void> => {
      if (this.closed) throw new Error('Sandbox session is closed');
      if (typeof sql !== 'string' || !sql.trim()) {
        throw new Error('ctx.db.exec requires a non-empty SQL string');
      }
      const started = Date.now();
      try {
        assertPluginSqlIsolated(sql, schemaName);
        await this.backend.execInSchema(schemaName, sql);
        this.pushTrace({
          kind: 'sql',
          label: `EXEC ${sql.trim().replace(/\s+/g, ' ').slice(0, 110)}`,
          durationMs: Date.now() - started,
          ok: true,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.pushTrace({
          kind: 'sql',
          label: `EXEC ${sql.trim().replace(/\s+/g, ' ').slice(0, 110)}`,
          detail: msg,
          durationMs: Date.now() - started,
          ok: false,
        });
        throw err;
      }
    };

    return { schemaName, query, queryOne, exec };
  }

  private createMessagingProxy(): Record<string, unknown> {
    const self = this;
    const realMessaging = self.hostKernel?.getCapability<Record<string, unknown>>('cap:messaging/v1') ?? null;

    const sendCardOrMessage = async (
      kind: 'card' | 'message',
      methodName: string,
      args: unknown[]
    ) => {
      const first = (args[0] ?? {}) as Record<string, unknown>;
      const channelId = String(first.channelId ?? first.channel ?? 'chn_preview');
      const cardObj =
        kind === 'card'
          ? ((first.card as Record<string, unknown>) ?? first)
          : first.card && typeof first.card === 'object'
            ? (first.card as Record<string, unknown>)
            : undefined;
      const text =
        typeof first.text === 'string'
          ? first.text
          : typeof first.content === 'string'
            ? first.content
            : typeof first.markdown === 'string'
              ? first.markdown
              : undefined;

      const canDeliverLive =
        self.mode === 'live' &&
        self.allowLiveWrites &&
        realMessaging &&
        typeof realMessaging[methodName] === 'function';

      if (canDeliverLive) {
        const started = Date.now();
        try {
          const res = await (realMessaging[methodName] as (...a: unknown[]) => Promise<unknown>)(...args);
          self.pushCard({
            channelId,
            deliveredLive: true,
            kind,
            text,
            card: cardObj,
          });
          self.pushTrace({
            kind: 'capability',
            label: `cap:messaging/v1.${methodName} (真实发送)`,
            detail: `channel=${channelId}`,
            durationMs: Date.now() - started,
            ok: true,
          });
          return res;
        } catch (err) {
          self.pushTrace({
            kind: 'capability',
            label: `cap:messaging/v1.${methodName}`,
            detail: err instanceof Error ? err.message : String(err),
            durationMs: Date.now() - started,
            ok: false,
          });
          throw err;
        }
      }

      self.pushCard({
        channelId,
        deliveredLive: false,
        kind,
        text,
        card: cardObj,
      });
      self.pushTrace({
        kind: 'capability',
        label: `cap:messaging/v1.${methodName} (已捕获预览)`,
        detail: `channel=${channelId} · ${self.mode === 'live' ? '开启“允许真实写入/发群”可真发送' : '沙箱安全拦截'}`,
        ok: true,
        intercepted: true,
      });
      return {
        id: `msg_preview_${randomUUID().slice(0, 8)}`,
        channelId,
        simulated: true,
      };
    };

    return {
      sendInteractiveCard: (...args: unknown[]) => sendCardOrMessage('card', 'sendInteractiveCard', args),
      sendCard: (...args: unknown[]) => sendCardOrMessage('card', 'sendCard', args),
      sendMessage: (...args: unknown[]) => sendCardOrMessage('message', 'sendMessage', args),
      sendSystemMessage: (...args: unknown[]) => sendCardOrMessage('message', 'sendSystemMessage', args),
      listChannels: async (principal?: Principal) => {
        if (realMessaging && typeof realMessaging.listChannels === 'function') {
          try {
            return await (realMessaging.listChannels as (p: Principal) => Promise<unknown>)(
              self.hostPrincipal ?? principal ?? self.resolvePrincipal('owner')
            );
          } catch {
            // fallback
          }
        }
        return [
          { id: 'chn_general', name: '全员协同大厅 (示例)', type: 'group' },
          { id: 'chn_ops', name: '运营测试群 (示例)', type: 'group' },
        ];
      },
    };
  }

  private getEffectiveGrantedPermissions(): string[] {
    return [
      ...this.plugin.manifest.permissions.request,
      ...this.plugin.manifest.permissions.declare.map((d) => d.key),
    ];
  }

  private async boot(): Promise<void> {
    await this.backend.init();
    await this.backend.provisionPluginSchema(this.schemaName);
    const db = this.buildPluginDatabase();
    const manifest = this.plugin.manifest;
    const pluginId = manifest.id;
    const self = this;

    // Run declarative manifest migrations first if present
    if (Array.isArray(manifest.migrations) && manifest.migrations.length > 0) {
      for (const mig of manifest.migrations) {
        await db.exec(mig.upSql);
      }
    }

    this.ctx = {
      pluginId,
      manifest,
      db,
      secrets: {
        get: async (key) => self.secretsStore.get(key) ?? null,
        set: async (key, value) => {
          self.secretsStore.set(key, value);
        },
        delete: async (key) => {
          self.secretsStore.delete(key);
        },
        listKeys: async () => [...self.secretsStore.keys()],
      },
      ephemeral: {
        hset: async (bucket, field, value) => {
          let m = self.ephemeralStore.get(bucket);
          if (!m) {
            m = new Map();
            self.ephemeralStore.set(bucket, m);
          }
          m.set(field, value);
        },
        hdel: async (bucket, field) => {
          self.ephemeralStore.get(bucket)?.delete(field);
        },
        hgetall: async <T = unknown>(bucket: string) => {
          const m = self.ephemeralStore.get(bucket);
          return m ? (Object.fromEntries(m.entries()) as Record<string, T>) : {};
        },
        del: async (bucket) => {
          self.ephemeralStore.delete(bucket);
        },
      },
      network: {
        fetch: async (url: string, init?: RequestInit): Promise<Response> => {
          const started = Date.now();
          // 1. Check user-provided mock rule first
          for (const [pattern, mock] of Object.entries(self.mockHttpResponses)) {
            if (url === pattern || url.includes(pattern)) {
              self.pushTrace({
                kind: 'network',
                label: `${init?.method ?? 'GET'} ${url} (Mock)`,
                detail: `HTTP ${mock.status ?? 200}`,
                durationMs: Date.now() - started,
                ok: true,
                intercepted: true,
              });
              return new Response(
                typeof mock.body === 'string' ? mock.body : JSON.stringify(mock.body),
                {
                  status: mock.status ?? 200,
                  headers: { 'content-type': 'application/json' },
                }
              );
            }
          }

          // 2. Real local/live outbound fetch when explicitly allowed in Live mode
          if (self.mode === 'live' && self.allowLiveNetwork && self.hostKernel) {
            const parsed = new URL(url);
            const allowedHosts =
              manifest.network.allowedHosts.length > 0
                ? manifest.network.allowedHosts
                : [parsed.hostname];
            const allowPrivate =
              Boolean(manifest.network.allowPrivateNetwork) &&
              self.hostPrincipal?.isServerAdmin !== false;
            try {
              const res = await self.hostKernel.egress.safeFetch(
                url,
                { allowedHosts, allowPrivateNetwork: allowPrivate },
                init
              );
              self.pushTrace({
                kind: 'network',
                label: `${init?.method ?? 'GET'} ${url} (真实请求)`,
                detail: `HTTP ${res.status}`,
                durationMs: Date.now() - started,
                ok: res.ok,
              });
              return res;
            } catch (err) {
              self.pushTrace({
                kind: 'network',
                label: `${init?.method ?? 'GET'} ${url}`,
                detail: err instanceof Error ? err.message : String(err),
                durationMs: Date.now() - started,
                ok: false,
              });
              throw err;
            }
          }

          const errMsg = `沙箱模式默认拦截外部网络请求 (${url})。切换到「本机真实环境联调」并开启“允许外部请求”即可实测`;
          self.pushTrace({
            kind: 'network',
            label: `${init?.method ?? 'GET'} ${url} (已拦截)`,
            detail: errMsg,
            durationMs: Date.now() - started,
            ok: false,
            intercepted: true,
          });
          throw new Error(errMsg);
        },
      },
      events: {
        publish: (topic, payload) => {
          self.pushTrace({
            kind: 'event',
            label: `realtime:${topic}`,
            detail: summarizeValue(payload, 180),
            ok: true,
          });
        },
        subscribe: () => () => {},
      },
      domainEvents: {
        emit: async <TData = Record<string, unknown>>(input: {
          type: string;
          data: TData;
          resourceUri?: string;
          principal?: Principal;
          workspaceId?: string;
          version?: string;
        }): Promise<DomainEventEnvelope<TData>> => {
          const ev: DomainEventEnvelope<TData> = {
            eventId: `dev_${randomUUID().slice(0, 8)}`,
            type: input.type,
            version: input.version ?? '1',
            workspaceId: input.workspaceId ?? self.hostPrincipal?.workspaceId ?? 'ws_studio_sandbox',
            sourcePluginId: pluginId,
            resourceUri: input.resourceUri,
            timestamp: new Date().toISOString(),
            data: input.data,
          };
          self.emittedEvents.unshift({
            type: ev.type,
            data: ev.data,
            resourceUri: ev.resourceUri,
            timestamp: ev.timestamp,
          });
          self.pushTrace({
            kind: 'event',
            label: `domainEvent:${ev.type}`,
            detail: summarizeValue(ev.data, 180),
            ok: true,
          });
          return ev;
        },
        on: () => () => {},
        listRecent: async (options) => {
          if (self.mode === 'live' && self.hostKernel && self.hostPrincipal) {
            return self.hostKernel.listDomainEvents({
              workspaceId: options?.workspaceId ?? self.hostPrincipal.workspaceId,
              typePrefix: options?.typePrefix,
              resourceUri: options?.resourceUri,
              limit: options?.limit,
            });
          }
          return [];
        },
      },
      links: {
        link: async (input) => {
          const item: EntityLink = {
            id: `lnk_${randomUUID().slice(0, 8)}`,
            workspaceId: input.principal.workspaceId,
            fromUri: input.fromUri,
            toUri: input.toUri,
            relation: input.relation ?? 'related',
            label: input.label,
            createdBy: input.principal.id,
            createdByPlugin: pluginId,
            createdAt: new Date().toISOString(),
          };
          self.localLinks.push(item);
          return item;
        },
        unlink: async () => ({ removed: 0 }),
        listFor: async (uri, principal, options) => {
          if (self.mode === 'live' && self.hostKernel && self.hostPrincipal) {
            return self.hostKernel.listEntityLinks(uri, self.hostPrincipal, options).catch(() => self.localLinks);
          }
          return self.localLinks.filter((l) => l.fromUri === uri || l.toUri === uri);
        },
      },
      scheduler: {
        schedule: async (opts) => {
          const job: ScheduledJobRecord = {
            id: `job_${randomUUID().slice(0, 8)}`,
            workspaceId: opts.workspaceId ?? self.hostPrincipal?.workspaceId ?? 'ws_studio_sandbox',
            pluginId,
            jobKey: opts.jobKey,
            scheduleKind: opts.cron ? 'cron' : opts.intervalMs ? 'interval' : 'once',
            cronExpr: opts.cron ?? null,
            intervalMs: opts.intervalMs ?? null,
            nextRunAt: new Date(Date.now() + (opts.delayMs ?? opts.intervalMs ?? 60_000)).toISOString(),
            payload: opts.payload ?? {},
            status: 'active',
            runCount: 0,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          const idx = self.scheduledJobs.findIndex((j) => j.jobKey === job.jobKey);
          if (idx >= 0) self.scheduledJobs[idx] = job;
          else self.scheduledJobs.push(job);
          self.pushTrace({
            kind: 'event',
            label: `scheduler:${job.jobKey}`,
            detail: job.cronExpr ?? `${job.intervalMs ?? 0}ms`,
            ok: true,
          });
          return job;
        },
        registerHandler: () => () => {},
        cancel: async (jobKey) => {
          const idx = self.scheduledJobs.findIndex((j) => j.jobKey === jobKey);
          if (idx >= 0) {
            self.scheduledJobs.splice(idx, 1);
            return true;
          }
          return false;
        },
        listJobs: async () => [...self.scheduledJobs],
      },
      hooks: {
        on: () => () => {},
        emit: async <T = Record<string, unknown>>(hookName: string, payload: T) => {
          self.pushTrace({
            kind: 'event',
            label: `hook:${hookName}`,
            detail: summarizeValue(payload, 140),
            ok: true,
          });
          return payload;
        },
      },
      entities: {
        setExtension: async (entityType, entityId, namespace, data) => {
          self.entityExtensions.set(`${entityType}:${entityId}:${namespace}`, data);
        },
        getExtensions: async (entityType, entityId) => {
          const out: Record<string, Record<string, unknown>> = {};
          const prefix = `${entityType}:${entityId}:`;
          for (const [k, v] of self.entityExtensions.entries()) {
            if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
          }
          return out;
        },
        registerPreviewResolver: () => () => {},
        resolvePreview: async (uri, principal) => {
          if (self.mode === 'live' && self.hostKernel) {
            return self.hostKernel.resolveEntityPreview(uri, self.hostPrincipal ?? principal).catch(() => null);
          }
          return null;
        },
      },
      actions: {
        register: (actionName, handler) => {
          if (!actionName || typeof handler !== 'function') {
            throw new Error(`Invalid ctx.actions.register("${actionName}")`);
          }
          self.registeredActions.set(
            actionName,
            handler as (payload: Record<string, unknown>, meta: { principal: Principal; sourcePluginId?: string }) => Promise<unknown> | unknown
          );
        },
        invoke: async <T = unknown>(
          targetPluginId: string,
          actionName: string,
          payload: Record<string, unknown>,
          principal: Principal
        ): Promise<T> => {
          // 1. Self action invocation
          if (targetPluginId === pluginId) {
            const fn = self.registeredActions.get(actionName);
            if (!fn) throw new Error(`Action "${pluginId}:${actionName}" is not registered`);
            return (await fn(payload ?? {}, { principal, sourcePluginId: pluginId })) as T;
          }

          const started = Date.now();
          const isReadAction = READ_ACTION_REGEX.test(actionName);

          // 2. Intercept IM send_message to always capture preview card/message
          if (targetPluginId === 'official.im' && actionName === 'send_message') {
            const channelId = String(payload?.channelId ?? 'chn_preview');
            const cardObj =
              payload?.card && typeof payload.card === 'object'
                ? (payload.card as Record<string, unknown>)
                : undefined;
            const text = typeof payload?.text === 'string' ? payload.text : undefined;

            if (self.mode === 'live' && self.allowLiveWrites && self.hostKernel && self.hostPrincipal) {
              const res = await self.hostKernel.invokeAction<T>(
                targetPluginId,
                actionName,
                payload ?? {},
                self.hostPrincipal,
                pluginId
              );
              self.pushCard({
                channelId,
                deliveredLive: true,
                kind: cardObj ? 'card' : 'message',
                text,
                card: cardObj,
              });
              self.pushTrace({
                kind: 'action',
                label: `${targetPluginId}:${actionName} (真实发送)`,
                detail: `channel=${channelId}`,
                durationMs: Date.now() - started,
                ok: true,
              });
              return res;
            }
            self.pushCard({
              channelId,
              deliveredLive: false,
              kind: cardObj ? 'card' : 'message',
              text,
              card: cardObj,
            });
            self.pushTrace({
              kind: 'action',
              label: `${targetPluginId}:${actionName} (已捕获预览)`,
              detail: `channel=${channelId}`,
              durationMs: Date.now() - started,
              ok: true,
              intercepted: true,
            });
            return { message: { id: `msg_preview_${randomUUID().slice(0, 8)}`, channelId }, simulated: true } as T;
          }

          // 3. Cross-plugin reads (or live writes when explicitly toggled ON) against the real local NebulaLoom instance
          const canInvokeLive =
            self.hostKernel &&
            self.hostPrincipal &&
            ((self.mode === 'live' && (isReadAction || self.allowLiveWrites)) ||
              (self.mode === 'sandbox' &&
                targetPluginId === 'official.im' &&
                (actionName === 'list_candidates' || actionName === 'list_channels')));

          if (canInvokeLive && self.hostKernel && self.hostPrincipal) {
            try {
              const res = await self.hostKernel.invokeAction<T>(
                targetPluginId,
                actionName,
                payload ?? {},
                self.hostPrincipal,
                pluginId
              );
              self.pushTrace({
                kind: 'action',
                label: `${targetPluginId}:${actionName} (本机真实数据)`,
                detail: summarizeValue(res, 160),
                durationMs: Date.now() - started,
                ok: true,
              });
              return res;
            } catch (err) {
              self.pushTrace({
                kind: 'action',
                label: `${targetPluginId}:${actionName}`,
                detail: err instanceof Error ? err.message : String(err),
                durationMs: Date.now() - started,
                ok: false,
              });
              throw err;
            }
          }

          // 4. Safe fallback / write interception
          self.pushTrace({
            kind: 'action',
            label: `${targetPluginId}:${actionName} (${isReadAction ? '沙箱空数据' : '写入已安全拦截'})`,
            detail:
              self.mode === 'live'
                ? '开启“允许真实写入/发群”后将写入本机真实插件'
                : '切换到「本机真实环境联调」可读取本机真实任务/文档/群聊/审批数据',
            durationMs: Date.now() - started,
            ok: true,
            intercepted: true,
          });
          return { ok: true, simulated: true, items: [], tasks: [], documents: [], channels: [], users: [] } as T;
        },
      },
      tools: {
        register: (toolName, handler) => {
          if (!toolName || typeof handler !== 'function') {
            throw new Error(`Invalid ctx.tools.register("${toolName}")`);
          }
          self.registeredTools.set(
            toolName,
            handler as (args: Record<string, unknown>, meta: { principal: Principal }) => Promise<unknown> | unknown
          );
        },
      },
      capabilities: {
        register: () => {},
        get: <T>(cap: string): T | null => {
          if (cap === 'cap:messaging/v1') {
            return self.createMessagingProxy() as unknown as T;
          }
          if (cap === 'cap:ai-gateway/v1' && self.hostKernel) {
            return self.hostKernel.getCapability<T>(cap);
          }
          if (self.mode === 'live' && self.hostKernel) {
            return self.hostKernel.getCapability<T>(cap);
          }
          return null;
        },
        require: <T>(cap: string): T => {
          const got = self.ctx.capabilities.get<T>(cap);
          if (!got) {
            throw new Error(`能力 "${cap}" 在当前模式下不可用（可切换到“本机真实环境联调”模式）`);
          }
          return got;
        },
        getAll: () => [],
        getByProvider: () => null,
        call: async <TResult = unknown>(
          cap: string,
          method: string,
          args: unknown[],
          principal: Principal
        ): Promise<TResult> => {
          const impl = self.ctx.capabilities.get<Record<string, unknown>>(cap);
          if (impl && typeof impl[method] === 'function') {
            return (await (impl[method] as (...a: unknown[]) => Promise<unknown>)(...args)) as TResult;
          }
          if (self.mode === 'live' && self.hostKernel && self.hostPrincipal) {
            return self.hostKernel.invokeCapabilityRpc<TResult>({
              capability: cap,
              method,
              args,
              principal: self.hostPrincipal ?? principal,
              callerPluginId: pluginId,
            });
          }
          throw new Error(`能力 "${cap}.${method}" 在沙箱模式下未启用，请切换至“本机真实环境联调”`);
        },
        list: () => (self.hostKernel ? self.hostKernel.listCapabilities() : ['cap:messaging/v1']),
        listProviders: (cap) => (self.hostKernel ? self.hostKernel.listCapabilityProviders(cap) : []),
      },
      security: {
        checkPermission: (principal, requiredPermission) =>
          self.policy.evaluate({
            principal,
            requiredPermission,
            pluginGrantedPermissions: self.getEffectiveGrantedPermissions(),
            pluginId,
          }),
        assertPermission: (principal, requiredPermission) => {
          self.policy.assertAllowed({
            principal,
            requiredPermission,
            pluginGrantedPermissions: self.getEffectiveGrantedPermissions(),
            pluginId,
          });
        },
        listDeclaredPermissions: () => manifest.permissions.declare.map((d) => ({ ...d, pluginId })),
        audit: async (event) => {
          self.pushTrace({
            kind: 'log',
            label: `audit:${event.action} (${event.decision})`,
            detail: event.reason ?? event.resource,
            ok: event.decision === 'allow',
          });
        },
      },
      identity: {
        getIdentityProvider: () =>
          self.hostKernel?.getIdentityProvider() ?? {
            mode: 'local-single-user',
            resolveSession: async () => self.resolvePrincipal('owner'),
          },
        getDirectoryProvider: () => {
          if (self.hostKernel) {
            return self.hostKernel.getDirectoryProvider();
          }
          return {
            listUsers: async () => [
              {
                id: 'usr_studio_owner',
                workspaceId: 'ws_studio_sandbox',
                username: 'owner',
                displayName: '管理员',
                departmentId: 'dept_root',
                roles: ['owner'],
                status: 'active' as const,
                createdAt: self.bootedAt,
              },
              {
                id: 'usr_studio_member',
                workspaceId: 'ws_studio_sandbox',
                username: 'alice',
                displayName: '林小夏',
                departmentId: 'dept_root',
                roles: ['member'],
                status: 'active' as const,
                createdAt: self.bootedAt,
              },
            ],
            getUserById: async () => null,
            listDepartments: async () => [
              { id: 'dept_root', workspaceId: 'ws_studio_sandbox', name: '产品研发部', parentId: null, createdAt: self.bootedAt },
            ],
            listRoles: async () => [],
            resolvePermissionsForRoles: async () => ['*'],
          };
        },
      },
      search: {
        registerProvider: () => () => {},
        indexDocument: () => {},
        removeDocument: () => {},
      },
      logger: {
        info: (msg, meta) =>
          self.pushTrace({ kind: 'log', label: `[INFO] ${msg}`, detail: meta ? summarizeValue(meta, 180) : undefined, ok: true }),
        warn: (msg, meta) =>
          self.pushTrace({ kind: 'log', label: `[WARN] ${msg}`, detail: meta ? summarizeValue(meta, 180) : undefined, ok: true }),
        error: (msg, meta) =>
          self.pushTrace({ kind: 'error', label: `[ERROR] ${msg}`, detail: meta ? summarizeValue(meta, 180) : undefined, ok: false }),
      },
    };

    try {
      await Promise.race([
        Promise.resolve(this.plugin.setup(this.ctx)),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('setup(ctx) exceeded 4000ms timeout')), 4000)
        ),
      ]);
      this.setupOk = true;
    } catch (err) {
      this.setupOk = false;
      this.setupError = err instanceof Error ? err.message : String(err);
      this.pushTrace({
        kind: 'error',
        label: 'setup(ctx) failed',
        detail: this.setupError,
        ok: false,
      });
    }
  }

  getRegisteredActions(): string[] {
    return [...this.registeredActions.keys()];
  }

  getRegisteredTools(): string[] {
    return [...this.registeredTools.keys()];
  }

  isSetupOk(): boolean {
    return this.setupOk;
  }

  getSetupError(): string | undefined {
    return this.setupError;
  }

  async invokeAction<T = unknown>(
    actionName: string,
    payload: Record<string, unknown> = {},
    role?: StudioSimulatedRole
  ): Promise<{ result: T; durationMs: number }> {
    this.lastUsedAt = Date.now();
    const fn = this.registeredActions.get(actionName);
    if (!fn) {
      throw new Error(`插件未注册动作 "${actionName}"（已注册：${this.getRegisteredActions().join(', ') || '无'}）`);
    }
    const principal = this.resolvePrincipal(role);
    const started = Date.now();
    try {
      const result = (await Promise.race([
        Promise.resolve(fn(payload, { principal })),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`Action "${actionName}" exceeded 10000ms timeout`)), 10000)
        ),
      ])) as T;
      const durationMs = Date.now() - started;
      this.pushTrace({
        kind: 'action',
        label: `action:${actionName} (${principal.displayName})`,
        detail: summarizeValue(result, 180),
        durationMs,
        ok: true,
      });
      return { result, durationMs };
    } catch (err) {
      const durationMs = Date.now() - started;
      const msg = err instanceof Error ? err.message : String(err);
      this.pushTrace({
        kind: 'error',
        label: `action:${actionName} failed`,
        detail: msg,
        durationMs,
        ok: false,
      });
      throw err;
    }
  }

  async invokeTool<T = unknown>(
    toolName: string,
    args: Record<string, unknown> = {},
    role?: StudioSimulatedRole
  ): Promise<{ result: T; durationMs: number }> {
    this.lastUsedAt = Date.now();
    const fn = this.registeredTools.get(toolName);
    if (!fn) {
      throw new Error(`插件未注册 AI 工具 "${toolName}"`);
    }
    const principal = this.resolvePrincipal(role);
    const started = Date.now();
    try {
      const result = (await Promise.race([
        Promise.resolve(fn(args, { principal })),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`AI Tool "${toolName}" exceeded 10000ms timeout`)), 10000)
        ),
      ])) as T;
      const durationMs = Date.now() - started;
      this.pushTrace({
        kind: 'tool',
        label: `tool:${toolName} (${principal.displayName})`,
        detail: summarizeValue(result, 180),
        durationMs,
        ok: true,
      });
      return { result, durationMs };
    } catch (err) {
      const durationMs = Date.now() - started;
      const msg = err instanceof Error ? err.message : String(err);
      this.pushTrace({
        kind: 'error',
        label: `tool:${toolName} failed`,
        detail: msg,
        durationMs,
        ok: false,
      });
      throw err;
    }
  }

  async exportData(): Promise<unknown> {
    this.lastUsedAt = Date.now();
    if (!this.plugin.exportData) return null;
    return this.plugin.exportData(this.ctx);
  }

  async inspectTables(): Promise<StudioTableSnapshot[]> {
    if (this.closed) return [];
    const tables = await this.backend.coreQuery<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = $1 AND table_type = 'BASE TABLE'
       ORDER BY table_name ASC`,
      [this.schemaName]
    );
    const snapshots: StudioTableSnapshot[] = [];
    for (const t of tables) {
      const safeName = t.table_name.replace(/"/g, '""');
      const cols = await this.backend.coreQuery<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = $2
         ORDER BY ordinal_position ASC`,
        [this.schemaName, t.table_name]
      );
      const countRows = await this.backend.queryInSchema<{ cnt: string | number }>(
        this.schemaName,
        `SELECT COUNT(*)::int AS cnt FROM "${safeName}"`
      );
      const rows = await this.backend.queryInSchema<Record<string, unknown>>(
        this.schemaName,
        `SELECT * FROM "${safeName}" LIMIT 50`
      );
      snapshots.push({
        tableName: t.table_name,
        columns: cols.map((c) => c.column_name),
        rowCount: Number(countRows[0]?.cnt ?? rows.length),
        rows,
      });
    }
    return snapshots;
  }

  async getReferenceData(): Promise<{
    users: Array<{ id: string; username: string; displayName: string }>;
    channels: Array<{ id: string; name: string; type: string }>;
  }> {
    let users: Array<{ id: string; username: string; displayName: string }> = [];
    let channels: Array<{ id: string; name: string; type: string }> = [];
    if (this.hostKernel && this.hostPrincipal) {
      const [uRes, cRes] = await Promise.all([
        this.hostKernel
          .invokeAction<{ users: Array<{ id: string; username: string; displayName: string }> }>(
            'official.im',
            'list_candidates',
            {},
            this.hostPrincipal
          )
          .catch(() => null),
        this.hostKernel
          .invokeAction<{ channels: Array<{ id: string; name: string; type: string }> }>(
            'official.im',
            'list_channels',
            {},
            this.hostPrincipal
          )
          .catch(() => null),
      ]);
      if (uRes?.users) users = uRes.users;
      if (cRes?.channels) channels = cRes.channels;
    }
    if (users.length === 0) {
      users = [
        { id: 'usr_studio_owner', username: 'owner', displayName: '当前用户 (管理员)' },
        { id: 'usr_studio_alice', username: 'alice', displayName: '林小夏' },
      ];
    }
    if (channels.length === 0) {
      channels = [{ id: 'chn_general', name: '全员协同大厅', type: 'group' }];
    }
    return { users, channels };
  }

  async getState(): Promise<StudioSandboxState> {
    this.lastUsedAt = Date.now();
    const [tables, refData] = await Promise.all([this.inspectTables(), this.getReferenceData()]);
    const liveWorkspacePlugins = this.hostKernel
      ? this.hostKernel
          .listPlugins()
          .filter((p) => p.status === 'enabled')
          .map((p) => p.manifest.id)
      : [];
    return {
      sessionId: this.sessionId,
      pluginId: this.plugin.manifest.id,
      mode: this.mode,
      allowLiveWrites: this.allowLiveWrites,
      allowLiveNetwork: this.allowLiveNetwork,
      bootedAt: this.bootedAt,
      setupOk: this.setupOk,
      setupError: this.setupError,
      registeredActions: this.getRegisteredActions(),
      registeredTools: this.getRegisteredTools(),
      tables,
      traces: [...this.traces].reverse(),
      capturedCards: [...this.capturedCards],
      emittedEvents: [...this.emittedEvents],
      scheduledJobs: [...this.scheduledJobs],
      referenceUsers: refData.users,
      referenceChannels: refData.channels,
      liveWorkspacePlugins,
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.plugin.teardown) {
        await Promise.resolve(this.plugin.teardown(this.ctx)).catch(() => {});
      }
    } finally {
      await this.backend.close().catch(() => {});
    }
  }
}

function synthesizeFormPayload(
  fields: Array<{
    name: string;
    label: string;
    type: string;
    required?: boolean;
    defaultValue?: string;
    options?: Array<{ label: string; value: string }>;
  }>,
  refData: {
    users: Array<{ id: string; username: string; displayName: string }>;
    channels: Array<{ id: string; name: string; type: string }>;
  }
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.defaultValue !== undefined && f.defaultValue !== '') {
      payload[f.name] = f.type === 'number' ? Number(f.defaultValue) : f.defaultValue;
      continue;
    }
    switch (f.type) {
      case 'number':
        payload[f.name] = 1280;
        break;
      case 'select':
        payload[f.name] = f.options?.[0]?.value ?? 'normal';
        break;
      case 'date':
        payload[f.name] = new Date().toISOString().slice(0, 10);
        break;
      case 'user':
        payload[f.name] = refData.users[0]?.id ?? 'usr_studio_owner';
        break;
      case 'channel':
        payload[f.name] = refData.channels[0]?.id ?? 'chn_general';
        break;
      case 'textarea':
        payload[f.name] = `自动验收测试说明（${f.label || f.name}）`;
        break;
      default:
        payload[f.name] = `自动测试：${f.label || f.name}`;
        break;
    }
  }
  return payload;
}

/**
 * Runs a full real-PGlite automated verification suite on plugin source code:
 * Compile -> Security Scan -> Real PostgreSQL DDL -> render_page -> Live CRUD Roundtrip
 * -> AI Tools -> RBAC Guard -> exportData -> User Custom Cases.
 */
export async function runStudioPluginTestSuite(
  sourceCode: string,
  options: StudioSandboxOptions & { customCases?: StudioCustomTestCase[] } = {}
): Promise<StudioTestReport> {
  const suiteStart = Date.now();
  const checks: StudioTestCheckResult[] = [];
  let plugin: NebulaLoomPlugin | null = null;
  let scanReport: SecurityScanReport | null = null;

  // 1. VM Compile & Manifest Schema
  const tCompile = Date.now();
  try {
    plugin = loadSandboxedPluginModule(sourceCode, 'studio-test-suite.js');
    checks.push({
      id: 'compile',
      name: 'VM 编译与 Manifest 契约',
      category: 'compile',
      status: 'pass',
      durationMs: Date.now() - tCompile,
      summary: `编译通过：${plugin.manifest.name} (${plugin.manifest.id} v${plugin.manifest.version})`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    checks.push({
      id: 'compile',
      name: 'VM 编译与 Manifest 契约',
      category: 'compile',
      status: 'fail',
      durationMs: Date.now() - tCompile,
      summary: '插件代码编译或 Manifest 格式不合法',
      detail: msg,
    });
    return finalizeTestReport(checks, suiteStart, [], [], []);
  }

  // 2. Static Security Scan
  const tSec = Date.now();
  scanReport = scanPluginSource(plugin.manifest, sourceCode);
  const criticals = scanReport.findings.filter((f) => f.severity === 'critical');
  checks.push({
    id: 'security',
    name: '静态安全扫描',
    category: 'security',
    status: scanReport.passed ? 'pass' : 'fail',
    durationMs: Date.now() - tSec,
    summary: scanReport.passed
      ? `安全评分 ${scanReport.score}/100，无危急风险`
      : `发现 ${criticals.length} 项危急安全风险（评分 ${scanReport.score}/100）`,
    detail:
      criticals.length > 0
        ? criticals.map((f) => `[${f.ruleId}] ${f.message}`).join('\n')
        : undefined,
  });

  // Boot fresh isolated real PGlite session
  const tSetup = Date.now();
  let session: StudioSandboxSession | null = null;
  try {
    session = await StudioSandboxSession.createFromPlugin(plugin, {
      mode: options.mode ?? 'sandbox',
      allowLiveWrites: false, // Automated test suite NEVER triggers real external writes
      allowLiveNetwork: false,
      hostKernel: options.hostKernel,
      hostPrincipal: options.hostPrincipal,
      mockHttpResponses: options.mockHttpResponses,
    });

    const tables = await session.inspectTables();
    const tablesCreated = tables.map((t) => t.tableName);
    const registeredActions = session.getRegisteredActions();
    const registeredTools = session.getRegisteredTools();

    // 3. Real PostgreSQL DDL & Setup
    checks.push({
      id: 'setup_ddl',
      name: '真实数据库初始化 (setup)',
      category: 'database',
      status: session.isSetupOk() ? 'pass' : 'fail',
      durationMs: Date.now() - tSetup,
      summary: session.isSetupOk()
        ? `真实 PostgreSQL 初始化成功，建表 ${tablesCreated.length} 张${tablesCreated.length ? `（${tablesCreated.join(', ')}）` : ''}`
        : `setup(ctx) 执行报错`,
      detail: session.getSetupError(),
    });

    if (!session.isSetupOk()) {
      return finalizeTestReport(checks, suiteStart, tablesCreated, registeredActions, registeredTools);
    }

    // 4. render_page UI Contract
    let initialPage: Record<string, unknown> | null = null;
    const tRender = Date.now();
    if (!registeredActions.includes('render_page')) {
      checks.push({
        id: 'render_page',
        name: '可视化页面渲染 (a2ui/page-v1)',
        category: 'ui',
        status: 'warn',
        durationMs: Date.now() - tRender,
        summary: '未注册 render_page 动作，将回退至基础列表页',
      });
    } else {
      try {
        const { result } = await session.invokeAction<Record<string, unknown>>('render_page', {
          tab: 'all',
          search: '',
        }, 'owner');
        if (!result || typeof result !== 'object' || result.schemaVersion !== 'a2ui/page-v1' || !Array.isArray(result.items)) {
          checks.push({
            id: 'render_page',
            name: '可视化页面渲染 (a2ui/page-v1)',
            category: 'ui',
            status: 'fail',
            durationMs: Date.now() - tRender,
            summary: 'render_page 返回格式不符合 a2ui/page-v1 规范',
            detail: `Expected { schemaVersion: "a2ui/page-v1", items: [...] }, got: ${summarizeValue(result, 240)}`,
          });
        } else {
          initialPage = result;
          const viewModes = Array.isArray(result.viewModes) ? result.viewModes.join('/') : 'list';
          checks.push({
            id: 'render_page',
            name: '可视化页面渲染 (a2ui/page-v1)',
            category: 'ui',
            status: 'pass',
            durationMs: Date.now() - tRender,
            summary: `页面「${String(result.title ?? plugin.manifest.name)}」渲染正常（视图：${viewModes}，初始记录 ${result.items.length} 条）`,
          });
        }
      } catch (err) {
        checks.push({
          id: 'render_page',
          name: '可视化页面渲染 (a2ui/page-v1)',
          category: 'ui',
          status: 'fail',
          durationMs: Date.now() - tRender,
          summary: 'render_page 执行异常',
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 5. Real PostgreSQL End-to-End CRUD Roundtrip Test
    const tCrud = Date.now();
    const createForm = initialPage?.createForm as
      | {
          action?: string;
          fields?: Array<{
            name: string;
            label: string;
            type: string;
            required?: boolean;
            defaultValue?: string;
            options?: Array<{ label: string; value: string }>;
          }>;
        }
      | undefined;

    if (createForm?.action && Array.isArray(createForm.fields) && createForm.fields.length > 0) {
      try {
        const refData = await session.getReferenceData();
        const beforeCount = Array.isArray(initialPage?.items) ? initialPage.items.length : 0;
        const samplePayload = synthesizeFormPayload(createForm.fields, refData);
        await session.invokeAction(createForm.action, samplePayload, 'owner');

        const { result: afterPage } = await session.invokeAction<Record<string, unknown>>(
          'render_page',
          { tab: 'all', search: '' },
          'owner'
        );
        const afterItems = Array.isArray(afterPage?.items)
          ? (afterPage.items as Array<Record<string, unknown>>)
          : [];

        if (afterItems.length <= beforeCount) {
          checks.push({
            id: 'crud_roundtrip',
            name: '表单创建与数据库读写闭环 (CRUD)',
            category: 'crud',
            status: 'fail',
            durationMs: Date.now() - tCrud,
            summary: `调用 ${createForm.action} 后列表记录数未增加（${beforeCount} → ${afterItems.length}）`,
            detail: `提交载荷：${summarizeValue(samplePayload, 200)}`,
          });
        } else {
          // Also test searching & a safe non-destructive item action if present
          const firstItem = afterItems[0];
          const firstTitle = String(firstItem?.title ?? '').slice(0, 6);
          if (firstTitle) {
            await session.invokeAction('render_page', { tab: 'all', search: firstTitle }, 'owner');
          }
          let transitionNote = '';
          const itemActions = Array.isArray(firstItem?.actions)
            ? (firstItem.actions as Array<{
                label?: string;
                action?: string;
                payload?: Record<string, unknown>;
                style?: string;
                confirmText?: string;
              }>)
            : [];
          const safeAction = itemActions.find(
            (a) =>
              a.action &&
              a.style !== 'danger' &&
              !a.confirmText &&
              !/delete|remove|drop/i.test(a.action)
          );
          if (safeAction?.action) {
            await session.invokeAction(safeAction.action, safeAction.payload ?? {}, 'owner');
            transitionNote = ` · 按钮「${safeAction.label ?? safeAction.action}」流转通过`;
          }
          checks.push({
            id: 'crud_roundtrip',
            name: '表单创建与数据库读写闭环 (CRUD)',
            category: 'crud',
            status: 'pass',
            durationMs: Date.now() - tCrud,
            summary: `自动填表写入真实数据库成功（记录 ${beforeCount} → ${afterItems.length} 条）· 搜索过滤正常${transitionNote}`,
          });
        }
      } catch (err) {
        checks.push({
          id: 'crud_roundtrip',
          name: '表单创建与数据库读写闭环 (CRUD)',
          category: 'crud',
          status: 'fail',
          durationMs: Date.now() - tCrud,
          summary: `执行表单提交 (${createForm.action}) 或回显时报错`,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    } else {
      checks.push({
        id: 'crud_roundtrip',
        name: '表单创建与数据库读写闭环 (CRUD)',
        category: 'crud',
        status: 'skip',
        durationMs: Date.now() - tCrud,
        summary: '当前页面未声明 createForm，已跳过自动填表测试',
      });
    }

    // 6. AI Tools Consistency & Smoke Test
    const tTools = Date.now();
    const declaredTools = plugin.manifest.ai.tools;
    const missingTools = declaredTools.filter((t) => !registeredTools.includes(t.name));
    if (missingTools.length > 0) {
      checks.push({
        id: 'ai_tools',
        name: 'AI 助手工具契约',
        category: 'ai',
        status: 'fail',
        durationMs: Date.now() - tTools,
        summary: `缺少 ${missingTools.length} 个已声明的 AI 工具注册`,
        detail: `Manifest 声明了 ${missingTools.map((t) => t.name).join(', ')}，但 setup(ctx) 未调用 ctx.tools.register()`,
      });
    } else if (declaredTools.length === 0) {
      checks.push({
        id: 'ai_tools',
        name: 'AI 助手工具契约',
        category: 'ai',
        status: 'pass',
        durationMs: Date.now() - tTools,
        summary: '未声明额外 AI 工具（可选）',
      });
    } else {
      try {
        let smokeTested = 0;
        for (const t of declaredTools) {
          if (t.riskLevel === 'read') {
            await session.invokeTool(t.name, {}, 'owner');
            smokeTested += 1;
          }
        }
        checks.push({
          id: 'ai_tools',
          name: 'AI 助手工具契约',
          category: 'ai',
          status: 'pass',
          durationMs: Date.now() - tTools,
          summary: `${declaredTools.length} 个 AI 工具全部注册一致，${smokeTested} 个查询工具试跑通过`,
        });
      } catch (err) {
        checks.push({
          id: 'ai_tools',
          name: 'AI 助手工具契约',
          category: 'ai',
          status: 'fail',
          durationMs: Date.now() - tTools,
          summary: 'AI 只读工具试跑报错',
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 7. RBAC Permission Guard Check (negative test with intern role)
    const tRbac = Date.now();
    const hasRestrictedWrite = plugin.manifest.permissions.declare.some(
      (d) => (d.riskLevel === 'write' || d.riskLevel === 'critical') && !d.defaultRoles.includes('intern')
    );
    if (hasRestrictedWrite && createForm?.action) {
      try {
        const refData = await session.getReferenceData();
        const samplePayload = synthesizeFormPayload(createForm.fields ?? [], refData);
        await session.invokeAction(createForm.action, samplePayload, 'intern');
        checks.push({
          id: 'rbac_guard',
          name: '权限边界校验 (RBAC)',
          category: 'rbac',
          status: 'warn',
          durationMs: Date.now() - tRbac,
          summary: `无写入权限的实习生角色仍调用成功了 ${createForm.action}（建议检查 ctx.security.assertPermission）`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isPermDenied =
          /permission|denied|forbidden|权限|拒绝|allowed/i.test(msg) ||
          (err instanceof Error && err.name === 'PermissionDeniedError');
        checks.push({
          id: 'rbac_guard',
          name: '权限边界校验 (RBAC)',
          category: 'rbac',
          status: isPermDenied ? 'pass' : 'warn',
          durationMs: Date.now() - tRbac,
          summary: isPermDenied
            ? '低权限角色触发写操作时已被精确拦截'
            : `低权限角色调用抛出非权限异常：${msg.slice(0, 100)}`,
        });
      }
    } else {
      checks.push({
        id: 'rbac_guard',
        name: '权限边界校验 (RBAC)',
        category: 'rbac',
        status: 'pass',
        durationMs: Date.now() - tRbac,
        summary: '权限声明符合最小权限规范',
      });
    }

    // 8. Export Data Sovereignty Check
    const tExport = Date.now();
    if (typeof plugin.exportData === 'function') {
      try {
        const exported = await session.exportData();
        JSON.stringify(exported);
        checks.push({
          id: 'export_data',
          name: '数据主权导出 (exportData)',
          category: 'export',
          status: 'pass',
          durationMs: Date.now() - tExport,
          summary: 'exportData(ctx) 正常返回可序列化 JSON 数据',
        });
      } catch (err) {
        checks.push({
          id: 'export_data',
          name: '数据主权导出 (exportData)',
          category: 'export',
          status: 'fail',
          durationMs: Date.now() - tExport,
          summary: 'exportData(ctx) 执行失败',
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    } else {
      checks.push({
        id: 'export_data',
        name: '数据主权导出 (exportData)',
        category: 'export',
        status: 'warn',
        durationMs: Date.now() - tExport,
        summary: '未实现 exportData(ctx)，建议补充以支持一键数据备份',
      });
    }

    // 9. User Custom Test Cases
    for (const tc of options.customCases ?? []) {
      const tCase = Date.now();
      const expectOk = tc.expectOk ?? true;
      try {
        const execRes =
          tc.kind === 'tool'
            ? await session.invokeTool(tc.target, tc.payload ?? {}, tc.role ?? 'owner')
            : await session.invokeAction(tc.target, tc.payload ?? {}, tc.role ?? 'owner');
        const serialized = JSON.stringify(execRes.result ?? null);
        if (!expectOk) {
          checks.push({
            id: `custom_${tc.id}`,
            name: `自定义用例：${tc.name}`,
            category: 'custom',
            status: 'fail',
            durationMs: Date.now() - tCase,
            summary: '预期该调用失败，但实际执行成功了',
            detail: serialized.slice(0, 240),
          });
        } else if (tc.expectContains && !serialized.includes(tc.expectContains)) {
          checks.push({
            id: `custom_${tc.id}`,
            name: `自定义用例：${tc.name}`,
            category: 'custom',
            status: 'fail',
            durationMs: Date.now() - tCase,
            summary: `返回结果未包含预期内容「${tc.expectContains}」`,
            detail: serialized.slice(0, 240),
          });
        } else {
          checks.push({
            id: `custom_${tc.id}`,
            name: `自定义用例：${tc.name}`,
            category: 'custom',
            status: 'pass',
            durationMs: Date.now() - tCase,
            summary: `通过 (${execRes.durationMs}ms)`,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        checks.push({
          id: `custom_${tc.id}`,
          name: `自定义用例：${tc.name}`,
          category: 'custom',
          status: expectOk ? 'fail' : 'pass',
          durationMs: Date.now() - tCase,
          summary: expectOk ? `调用失败：${msg.slice(0, 120)}` : `如预期拦截：${msg.slice(0, 120)}`,
          detail: expectOk ? msg : undefined,
        });
      }
    }

    return finalizeTestReport(checks, suiteStart, tablesCreated, registeredActions, registeredTools);
  } finally {
    if (session) {
      await session.close();
    }
  }
}

function finalizeTestReport(
  checks: StudioTestCheckResult[],
  startedAt: number,
  tablesCreated: string[],
  registeredActions: string[],
  registeredTools: string[]
): StudioTestReport {
  const passedCount = checks.filter((c) => c.status === 'pass').length;
  const warnCount = checks.filter((c) => c.status === 'warn').length;
  const failed = checks.filter((c) => c.status === 'fail');
  const failedDiagnosticSummary = failed
    .map((c) => `[${c.name}] ${c.summary}${c.detail ? `\n  详情：${c.detail}` : ''}`)
    .join('\n');

  return {
    ok: failed.length === 0,
    passedCount,
    warnCount,
    failedCount: failed.length,
    totalCount: checks.length,
    durationMs: Date.now() - startedAt,
    tablesCreated,
    registeredActions,
    registeredTools,
    checks,
    failedDiagnosticSummary,
    ranAt: new Date().toISOString(),
  };
}
