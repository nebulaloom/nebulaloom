import vm from 'node:vm';
import { PluginManifestSchema, type Principal } from '@nebulaloom/protocol';
import { definePlugin, type NebulaLoomPlugin, type PluginContext } from '@nebulaloom/sdk';
import { scanPluginSource } from '@nebulaloom/security';
import { PGliteSqlBackend } from './db-backend.js';
import { assertPluginSqlIsolated, sanitizeSchemaName } from './db.js';

export interface SandboxDryRunReport {
  ok: boolean;
  setupOk: boolean;
  renderPageOk: boolean;
  registeredActions: string[];
  registeredTools: string[];
  tablesCreated: string[];
  renderPagePreview?: Record<string, unknown>;
  warnings: string[];
  errors: string[];
}

/**
 * Evaluates a dynamic (AI-generated or marketplace JS) plugin module inside
 * a restricted VM sandbox that has ZERO access to process, require, fs,
 * child_process, or raw fetch. Only `definePlugin` and standard JS built-ins exist.
 */
export function loadSandboxedPluginModule(sourceCode: string, filename = 'sandbox-plugin.js'): NebulaLoomPlugin {
  let exportedPlugin: NebulaLoomPlugin | null = null;

  const sandboxGlobals = Object.create(null) as Record<string, unknown>;
  sandboxGlobals.definePlugin = (opts: Parameters<typeof definePlugin>[0]) => {
    const plugin = definePlugin(opts);
    exportedPlugin = plugin;
    return plugin;
  };
  sandboxGlobals.exports = {};
  sandboxGlobals.module = { exports: sandboxGlobals.exports };
  sandboxGlobals.JSON = JSON;
  sandboxGlobals.Math = Math;
  sandboxGlobals.Date = Date;
  sandboxGlobals.Array = Array;
  sandboxGlobals.Object = Object;
  sandboxGlobals.Number = Number;
  sandboxGlobals.String = String;
  sandboxGlobals.Boolean = Boolean;
  sandboxGlobals.Map = Map;
  sandboxGlobals.Set = Set;
  sandboxGlobals.Promise = Promise;
  sandboxGlobals.Error = Error;
  sandboxGlobals.TypeError = TypeError;
  sandboxGlobals.RangeError = RangeError;
  sandboxGlobals.RegExp = RegExp;
  sandboxGlobals.URL = URL;
  sandboxGlobals.URLSearchParams = URLSearchParams;
  sandboxGlobals.Intl = Intl;
  sandboxGlobals.parseInt = parseInt;
  sandboxGlobals.parseFloat = parseFloat;
  sandboxGlobals.isNaN = isNaN;
  sandboxGlobals.isFinite = isFinite;
  sandboxGlobals.encodeURIComponent = encodeURIComponent;
  sandboxGlobals.decodeURIComponent = decodeURIComponent;
  sandboxGlobals.crypto = {
    randomUUID: () => crypto.randomUUID(),
  };

  const context = vm.createContext(sandboxGlobals, {
    codeGeneration: { strings: false, wasm: false },
  });

  const script = new vm.Script(sourceCode, { filename });
  script.runInContext(context, { timeout: 1500 });

  const modExports = (sandboxGlobals.module as { exports?: unknown }).exports as
    | NebulaLoomPlugin
    | { default?: NebulaLoomPlugin }
    | undefined;

  const candidate =
    exportedPlugin ??
    (modExports && 'manifest' in modExports ? modExports : modExports?.default);

  if (!candidate || typeof candidate.setup !== 'function' || !candidate.manifest) {
    throw new Error('Sandboxed plugin did not export a valid NebulaLoomPlugin via definePlugin()');
  }

  // Re-validate manifest (merging optional top-level migrations[]) and run static security scan
  const rawCandidate = candidate as unknown as { manifest: Record<string, unknown>; migrations?: unknown[] };
  const mergedRawManifest =
    Array.isArray(rawCandidate.migrations) && rawCandidate.migrations.length > 0
      ? {
          ...rawCandidate.manifest,
          migrations: [
            ...(Array.isArray(rawCandidate.manifest.migrations) ? rawCandidate.manifest.migrations : []),
            ...rawCandidate.migrations,
          ],
        }
      : rawCandidate.manifest;
  const manifest = PluginManifestSchema.parse(mergedRawManifest);
  const scan = scanPluginSource(manifest, sourceCode);
  if (!scan.passed) {
    const criticals = scan.findings
      .filter((f) => f.severity === 'critical')
      .map((f) => `${f.ruleId}: ${f.message}`)
      .join('; ');
    const err = new Error(`[Security Scanner Blocked] ${criticals}`);
    err.name = 'PluginSecurityScanError';
    throw err;
  }

  return {
    manifest,
    setup: candidate.setup,
    teardown: candidate.teardown,
    exportData: candidate.exportData,
  };
}

/**
 * Executes a real in-memory runtime smoke test of a compiled sandboxed plugin:
 * 1. Runs `setup(ctx)` against an isolated ephemeral mock context (capturing tables, actions, tools).
 * 2. Verifies manifest ↔ runtime consistency (declared AI tools, `/custom/<id>` nav route).
 * 3. Invokes `render_page` (if registered) and validates its `a2ui/page-v1` document contract.
 */
export async function dryRunSandboxedPlugin(
  plugin: NebulaLoomPlugin
): Promise<SandboxDryRunReport> {
  const registeredActions = new Map<
    string,
    (payload: Record<string, unknown>, meta: { principal: Principal }) => Promise<unknown> | unknown
  >();
  const registeredTools: string[] = [];
  const tablesCreated: string[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];

  const mockPrincipal: Principal = {
    id: 'usr_dryrun_admin',
    workspaceId: 'ws_dryrun',
    type: 'user',
    username: 'studio_verifier',
    displayName: 'Studio Dry-Run Admin',
    roles: ['owner', 'admin'],
    permissions: ['*'],
  };

  const captureTables = (sql: string) => {
    const matches = sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z_][a-zA-Z0-9_]*)/gi);
    for (const m of matches) {
      if (m[1] && !tablesCreated.includes(m[1])) {
        tablesCreated.push(m[1]);
      }
    }
  };

  const schemaName = sanitizeSchemaName(plugin.manifest.id);
  const pgBackend = new PGliteSqlBackend();
  await pgBackend.init();
  await pgBackend.provisionPluginSchema(schemaName);

  const runQuery = async <T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> => {
    if (typeof sql !== 'string' || !sql.trim()) {
      throw new Error('ctx.db.query requires a non-empty SQL string');
    }
    assertPluginSqlIsolated(sql, schemaName);
    captureTables(sql);
    return pgBackend.queryInSchema<T>(schemaName, sql, params);
  };

  const mockCtx: PluginContext = {
    pluginId: plugin.manifest.id,
    manifest: plugin.manifest,
    db: {
      schemaName,
      exec: async (sql: string) => {
        if (typeof sql !== 'string' || !sql.trim()) {
          throw new Error('ctx.db.exec requires a non-empty SQL string');
        }
        assertPluginSqlIsolated(sql, schemaName);
        captureTables(sql);
        await pgBackend.execInSchema(schemaName, sql);
      },
      query: runQuery,
      queryOne: async <T extends Record<string, unknown> = Record<string, unknown>>(
        sql: string,
        params: unknown[] = []
      ): Promise<T | null> => {
        const rows = await runQuery<T>(sql, params);
        return rows[0] ?? null;
      },
    },
    events: {
      publish: () => {},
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
      }) => ({
        eventId: 'dry_run_ev',
        type: input.type,
        version: input.version ?? '1',
        workspaceId: input.workspaceId ?? 'ws_default',
        sourcePluginId: plugin.manifest.id,
        resourceUri: input.resourceUri,
        timestamp: new Date().toISOString(),
        data: input.data,
      }),
      on: () => () => {},
      listRecent: async () => [],
    },
    links: {
      link: async (input) => ({
        id: 'dry_run_lnk',
        workspaceId: input.principal.workspaceId,
        fromUri: input.fromUri,
        toUri: input.toUri,
        relation: input.relation ?? 'related',
        label: input.label,
        createdBy: input.principal.id,
        createdByPlugin: plugin.manifest.id,
        createdAt: new Date().toISOString(),
      }),
      unlink: async () => ({ removed: 0 }),
      listFor: async () => [],
    },
    scheduler: {
      schedule: async (opts) => ({
        id: 'dry_run_job',
        workspaceId: opts.workspaceId ?? 'ws_default',
        pluginId: plugin.manifest.id,
        jobKey: opts.jobKey,
        scheduleKind: opts.cron ? 'cron' : opts.intervalMs ? 'interval' : 'once',
        cronExpr: opts.cron ?? null,
        intervalMs: opts.intervalMs ?? null,
        nextRunAt: new Date().toISOString(),
        payload: opts.payload ?? {},
        status: 'active',
        runCount: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
      registerHandler: () => () => {},
      cancel: async () => false,
      listJobs: async () => [],
    },
    hooks: {
      on: () => () => {},
      emit: async <T = Record<string, unknown>>(_hookName: string, payload: T) => payload,
    },
    entities: {
      setExtension: async () => {},
      getExtensions: async () => ({}),
      registerPreviewResolver: () => () => {},
      resolvePreview: async () => null,
    },
    actions: {
      register: (actionName, handler) => {
        if (!actionName || typeof handler !== 'function') {
          throw new Error(`Invalid ctx.actions.register("${actionName}")`);
        }
        registeredActions.set(
          actionName,
          handler as (payload: Record<string, unknown>, meta: { principal: Principal }) => Promise<unknown> | unknown
        );
      },
      invoke: async <T = unknown>(
        targetPluginId: string,
        actionName: string,
        payload: Record<string, unknown>,
        principal: Principal
      ): Promise<T> => {
        if (targetPluginId === plugin.manifest.id) {
          const fn = registeredActions.get(actionName);
          if (fn) {
            return (await fn(payload ?? {}, { principal })) as T;
          }
        }
        return {} as T;
      },
    },
    tools: {
      register: (toolName, handler) => {
        if (!toolName || typeof handler !== 'function') {
          throw new Error(`Invalid ctx.tools.register("${toolName}")`);
        }
        registeredTools.push(toolName);
      },
    },
    capabilities: {
      register: () => {},
      get: () => null,
      require: <T>(cap: string): T => {
        throw new Error(`Capability "${cap}" is unavailable during dry-run verification`);
      },
      getAll: () => [],
      getByProvider: () => null,
      call: async <TResult = unknown>(cap: string, method: string): Promise<TResult> => {
        throw new Error(`Capability "${cap}.${method}" is unavailable during dry-run verification`);
      },
      list: () => [],
      listProviders: () => [],
    },
    security: {
      checkPermission: () => ({ allowed: true, reason: 'dry-run' }),
      assertPermission: () => {},
      listDeclaredPermissions: () => [],
      audit: async () => {},
    },
    identity: {
      getIdentityProvider: () => ({
        mode: 'local-single-user',
        resolveSession: async () => mockPrincipal,
      }),
      getDirectoryProvider: () => ({
        listUsers: async () => [],
        getUserById: async () => null,
        listDepartments: async () => [],
        listRoles: async () => [],
        resolvePermissionsForRoles: async () => ['*'],
      }),
    },
    search: {
      registerProvider: () => () => {},
      indexDocument: () => {},
      removeDocument: () => {},
    },
    secrets: {
      get: async () => null,
      set: async () => {},
      delete: async () => {},
      listKeys: async () => [],
    },
    network: {
      fetch: async () => {
        throw new Error('Outbound network fetch is stubbed during dry-run verification');
      },
    },
    ephemeral: {
      hset: async () => {},
      hdel: async () => {},
      hgetall: async () => ({}),
      del: async () => {},
    },
    logger: {
      info: () => {},
      warn: () => {},
      error: () => {},
    },
  };

  let setupOk = false;
  let renderPageOk = false;
  let renderPagePreview: Record<string, unknown> | undefined;

  try {
    try {
      if (Array.isArray(plugin.manifest.migrations) && plugin.manifest.migrations.length > 0) {
        for (const mig of plugin.manifest.migrations) {
          await mockCtx.db.exec(mig.upSql);
        }
      }
      await Promise.race([
        Promise.resolve(plugin.setup(mockCtx)),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('setup(ctx) exceeded 3000ms dry-run timeout')), 3000)
        ),
      ]);
      setupOk = true;
    } catch (err) {
      errors.push(`setup(ctx) runtime failure: ${err instanceof Error ? err.message : String(err)}`);
    }

    // Check navItems route contract
    const expectedRoute = `/custom/${plugin.manifest.id}`;
    if (plugin.manifest.ui.navItems.length === 0) {
      warnings.push(`manifest.ui.navItems is empty; add route "${expectedRoute}" so users can open the plugin in the sidebar`);
    } else if (!plugin.manifest.ui.navItems.some((n) => n.route === expectedRoute)) {
      warnings.push(`manifest.ui.navItems route should be "${expectedRoute}" to render inside NebulaLoom CustomPluginView`);
    }

    // Check declared AI tools vs registered ctx.tools
    for (const declaredTool of plugin.manifest.ai.tools) {
      if (!registeredTools.includes(declaredTool.name)) {
        errors.push(
          `Manifest declares AI tool "${declaredTool.name}", but setup(ctx) never called ctx.tools.register('${declaredTool.name}', ...)`
        );
      }
    }

    // Dry-run render_page if present
    const renderPageFn = registeredActions.get('render_page');
    if (!renderPageFn) {
      warnings.push(
        'Plugin did not register action "render_page" (a2ui/page-v1); it will fall back to basic legacy record view'
      );
    } else if (setupOk) {
      try {
        const page = (await Promise.race([
          Promise.resolve(renderPageFn({ tab: 'all', search: '' }, { principal: mockPrincipal })),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('render_page exceeded 2000ms dry-run timeout')), 2000)
          ),
        ])) as Record<string, unknown> | null;

        if (!page || typeof page !== 'object') {
          errors.push('render_page must return an object matching a2ui/page-v1 schema');
        } else if (page.schemaVersion !== 'a2ui/page-v1') {
          errors.push(`render_page returned schemaVersion="${String(page.schemaVersion)}", expected "a2ui/page-v1"`);
        } else if (!Array.isArray(page.items)) {
          errors.push('render_page must return an `items` array');
        } else {
          renderPageOk = true;
          renderPagePreview = page;
        }
      } catch (err) {
        errors.push(`render_page runtime failure: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return {
      ok: setupOk && errors.length === 0,
      setupOk,
      renderPageOk,
      registeredActions: [...registeredActions.keys()],
      registeredTools,
      tablesCreated,
      renderPagePreview,
      warnings,
      errors,
    };
  } finally {
    await pgBackend.close().catch(() => {});
  }
}
