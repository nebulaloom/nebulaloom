import { mkdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

export interface SqlQueryResult<T extends Record<string, unknown> = Record<string, unknown>> {
  rows: T[];
}

/**
 * Minimal client interface compatible with node-postgres (`pg.PoolClient`) and custom drivers.
 */
export interface ExternalPgClientLike {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<SqlQueryResult<T>>;
  release(): void;
}

export interface ExternalPgPoolLike {
  connect(): Promise<ExternalPgClientLike>;
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<SqlQueryResult<T>>;
  end(): Promise<void>;
}

export interface SqlBackend {
  readonly driverName: 'pglite' | 'postgres';
  init(): Promise<void>;
  coreExec(sql: string): Promise<void>;
  coreQuery<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<T[]>;
  provisionPluginSchema(schemaName: string, pluginId: string): Promise<{ roleName?: string }>;
  queryInSchema<T extends Record<string, unknown> = Record<string, unknown>>(
    schemaName: string,
    sql: string,
    params?: unknown[],
    roleName?: string
  ): Promise<T[]>;
  execInSchema(schemaName: string, sql: string, roleName?: string): Promise<void>;
  /**
   * Executes multiple read-only queries inside a single connection/lock
   * `REPEATABLE READ READ ONLY` transaction snapshot so multi-page exports
   * are guaranteed duplicate-free and omission-free even under concurrent writes.
   */
  withReadOnlySnapshot<T>(
    fn: (
      query: <R extends Record<string, unknown> = Record<string, unknown>>(
        sql: string,
        params?: unknown[]
      ) => Promise<R[]>
    ) => Promise<T>
  ): Promise<T>;
  close(): Promise<void>;
}

export function sanitizeRoleName(pluginId: string): string {
  const safe = pluginId.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return `ol_role_${safe}`.slice(0, 60);
}

/**
 * Generates PostgreSQL DBA-grade engine-level isolation DDL for a plugin:
 *  - Creates a NOLOGIN least-privilege role scoped exclusively to this plugin
 *  - Revokes ALL access on `public` schema so cross-schema reads fail in the PG engine itself
 *  - Grants USAGE + CREATE solely on the plugin's own schema
 */
export function generatePluginRoleIsolationDdl(pluginId: string, schemaName: string): {
  roleName: string;
  statements: string[];
} {
  if (!/^[a-z0-9_]+$/i.test(schemaName)) {
    throw new Error(`Invalid plugin schema name for role isolation: ${schemaName}`);
  }
  const roleName = sanitizeRoleName(pluginId);
  const statements = [
    `CREATE SCHEMA IF NOT EXISTS "${schemaName}"`,
    `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${roleName}') THEN CREATE ROLE "${roleName}" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT; END IF; END $$`,
    `DO $$ BEGIN EXECUTE format('GRANT %I TO %I', '${roleName}', current_user); EXCEPTION WHEN duplicate_object OR insufficient_privilege THEN NULL; END $$`,
    `REVOKE ALL ON SCHEMA public FROM "${roleName}"`,
    `GRANT USAGE, CREATE ON SCHEMA "${schemaName}" TO "${roleName}"`,
    `GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA "${schemaName}" TO "${roleName}"`,
    `GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA "${schemaName}" TO "${roleName}"`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA "${schemaName}" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "${roleName}"`,
    // Reconcile ownership of pre-existing objects in this plugin's schema (essential after pg_restore --no-owner DR!)
    `DO $$ DECLARE r RECORD; BEGIN
      FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = '${schemaName}' AND tableowner <> '${roleName}' LOOP
        EXECUTE format('ALTER TABLE %I.%I OWNER TO %I', '${schemaName}', r.tablename, '${roleName}');
      END LOOP;
      FOR r IN SELECT sequencename FROM pg_sequences WHERE schemaname = '${schemaName}' AND sequenceowner <> '${roleName}' LOOP
        EXECUTE format('ALTER SEQUENCE %I.%I OWNER TO %I', '${schemaName}', r.sequencename, '${roleName}');
      END LOOP;
      FOR r IN SELECT viewname FROM pg_views WHERE schemaname = '${schemaName}' AND viewowner <> '${roleName}' LOOP
        EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '${schemaName}', r.viewname, '${roleName}');
      END LOOP;
    END $$`,
  ];
  return { roleName, statements };
}

/**
 * Embedded PGlite (WASM PostgreSQL) backend for zero-dependency personal & single-node deployment.
 */
export class PGliteSqlBackend implements SqlBackend {
  readonly driverName = 'pglite' as const;
  private readonly pg: PGlite;
  private lock: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(dataDir?: string) {
    if (dataDir && !dataDir.startsWith('memory://') && !dataDir.startsWith('idb://')) {
      mkdirSync(dataDir, { recursive: true });
    }
    this.pg = dataDir ? new PGlite(dataDir) : new PGlite();
  }

  private async serialized<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.lock;
    this.lock = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async init(): Promise<void> {
    await this.pg.waitReady;
  }

  async coreExec(sql: string): Promise<void> {
    await this.serialized(async () => {
      if (this.closed) throw new Error('Database is closed');
      await this.pg.exec('SET search_path TO public');
      await this.pg.exec(sql);
    });
  }

  async coreQuery<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> {
    return this.serialized(async () => {
      if (this.closed) throw new Error('Database is closed');
      await this.pg.exec('SET search_path TO public');
      const res = await this.pg.query<T>(sql, params);
      return res.rows;
    });
  }

  async provisionPluginSchema(schemaName: string): Promise<{ roleName?: string }> {
    await this.serialized(async () => {
      if (this.closed) throw new Error('Database is closed');
      await this.pg.exec(`CREATE SCHEMA IF NOT EXISTS "${schemaName}"`);
    });
    return {};
  }

  async queryInSchema<T extends Record<string, unknown> = Record<string, unknown>>(
    schemaName: string,
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> {
    return this.serialized(async () => {
      if (this.closed) throw new Error('Database is closed');
      await this.pg.exec(`SET search_path TO "${schemaName}"`);
      try {
        const res = await this.pg.query<T>(sql, params);
        return res.rows;
      } finally {
        if (!this.closed) {
          await this.pg.exec('SET search_path TO public');
        }
      }
    });
  }

  async execInSchema(schemaName: string, sql: string): Promise<void> {
    await this.serialized(async () => {
      if (this.closed) throw new Error('Database is closed');
      await this.pg.exec(`SET search_path TO "${schemaName}"`);
      try {
        await this.pg.exec(sql);
      } finally {
        if (!this.closed) {
          await this.pg.exec('SET search_path TO public');
        }
      }
    });
  }

  async close(): Promise<void> {
    await this.serialized(async () => {
      if (!this.closed) {
        this.closed = true;
        await this.pg.close();
      }
    });
  }

  async withReadOnlySnapshot<T>(
    fn: (
      query: <R extends Record<string, unknown> = Record<string, unknown>>(
        sql: string,
        params?: unknown[]
      ) => Promise<R[]>
    ) => Promise<T>
  ): Promise<T> {
    return this.serialized(async () => {
      if (this.closed) throw new Error('Database is closed');
      await this.pg.exec('SET search_path TO public');
      await this.pg.exec('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      try {
        const result = await fn(async <R extends Record<string, unknown>>(sql: string, params: unknown[] = []) => {
          const res = await this.pg.query<R>(sql, params);
          return res.rows;
        });
        await this.pg.exec('COMMIT');
        return result;
      } catch (err) {
        await this.pg.exec('ROLLBACK').catch(() => {});
        throw err;
      }
    });
  }
}

/**
 * Production External PostgreSQL Cluster backend.
 * Wraps every plugin query inside a transaction with `SET LOCAL search_path` AND
 * `SET LOCAL ROLE "<plugin_role>"` so isolation is enforced by PostgreSQL itself!
 */
export class ExternalPostgresSqlBackend implements SqlBackend {
  readonly driverName = 'postgres' as const;
  private readonly enforceRoleIsolation: boolean;

  constructor(
    private readonly pool: ExternalPgPoolLike,
    options?: { enforceRoleIsolation?: boolean }
  ) {
    this.enforceRoleIsolation = options?.enforceRoleIsolation ?? true;
  }

  async init(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async coreExec(sql: string): Promise<void> {
    await this.pool.query(sql);
  }

  async coreQuery<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> {
    const res = await this.pool.query<T>(sql, params);
    return res.rows;
  }

  async provisionPluginSchema(schemaName: string, pluginId: string): Promise<{ roleName?: string }> {
    if (!this.enforceRoleIsolation) {
      await this.pool.query(`CREATE SCHEMA IF NOT EXISTS "${schemaName}"`);
      return {};
    }
    const { roleName, statements } = generatePluginRoleIsolationDdl(pluginId, schemaName);
    for (const stmt of statements) {
      await this.pool.query(stmt);
    }
    return { roleName };
  }

  async queryInSchema<T extends Record<string, unknown> = Record<string, unknown>>(
    schemaName: string,
    sql: string,
    params: unknown[] = [],
    roleName?: string
  ): Promise<T[]> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path TO "${schemaName}"`);
      if (this.enforceRoleIsolation && roleName) {
        await client.query(`SET LOCAL ROLE "${roleName}"`);
      }
      const res = await client.query<T>(sql, params);
      await client.query('COMMIT');
      return res.rows;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async execInSchema(schemaName: string, sql: string, roleName?: string): Promise<void> {
    await this.queryInSchema(schemaName, sql, [], roleName);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async withReadOnlySnapshot<T>(
    fn: (
      query: <R extends Record<string, unknown> = Record<string, unknown>>(
        sql: string,
        params?: unknown[]
      ) => Promise<R[]>
    ) => Promise<T>
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      try {
        const result = await fn(async <R extends Record<string, unknown>>(sql: string, params: unknown[] = []) => {
          const res = await client.query<R>(sql, params);
          return res.rows;
        });
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      }
    } finally {
      client.release();
    }
  }
}
