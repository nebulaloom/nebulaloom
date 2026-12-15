import { createHash, randomUUID } from 'node:crypto';
import type {
  AuditLogEntry,
  DomainEventEnvelope,
  EntityLink,
  PluginMigration,
  ScheduledJobKind,
  ScheduledJobRecord,
} from '@nebulaloom/protocol';
import type { PluginDatabase } from '@nebulaloom/sdk';
import type { EncryptedBlob, SecretVaultStore } from '@nebulaloom/security';
import { PGliteSqlBackend, type SqlBackend } from './db-backend.js';

const FORBIDDEN_CROSS_SCHEMA_PATTERNS: RegExp[] = [
  /\bcore_audit_logs\b/i,
  /\bcore_secrets\b/i,
  /\bcore_plugin_state\b/i,
  /\bcore_workspace_plugin_states\b/i,
  /\bcore_plugin_bundles\b/i,
  /\bcore_plugin_schemas\b/i,
  /\bcore_plugin_snapshots\b/i,
  /\bcore_hub_config\b/i,
  /\bcore_model_configs\b/i,
  /\bcore_storage_blobs\b/i,
  /\bcore_workspace_quotas\b/i,
  /\bcore_realtime_events\b/i,
  /\bcore_push_devices\b/i,
  /\bcore_instance_identity\b/i,
  /\bcore_entity_links\b/i,
  /\bcore_domain_events\b/i,
  /\bcore_scheduled_jobs\b/i,
  /\bcore_studio_drafts\b/i,
  /\bcore_projects\b/i,
  /\bcore_project_members\b/i,
  /\bcore_project_resources\b/i,
  /\bcore_project_joined_remotes\b/i,
  /\bcore_project_doc_grants\b/i,
  /\bcore_project_ai_proposals\b/i,
  /\bcore_project_ai_schedules\b/i,
  /\bcore_identity_recovery_keys\b/i,
  /\bcore_identity_links\b/i,
  /\bcore_identity_link_challenges\b/i,
  /\bcore_identity_migration_notices\b/i,
  /\bcore_site_backup_drills\b/i,
  /\bcore_enterprise_policies\b/i,
  /\bcore_enterprise_licenses\b/i,
  /\bcore_oauth_native_handoffs\b/i,
  /\bpublic\s*\./i,
  /\bpg_catalog\s*\./i,
  /\binformation_schema\s*\./i,
  /\bset\s+(local\s+)?search_path\b/i,
  /\bset\s+(local\s+)?role\b/i,
  /\b(create|alter|drop)\s+(role|user|database)\b/i,
  /\bcopy\s+.+\s+(from|to)\s+/i,
];

export function sanitizeSchemaName(pluginId: string): string {
  const safe = pluginId.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return `plugin_${safe}`;
}

/**
 * Validates that a plugin SQL statement does not attempt to escape its own
 * isolated PostgreSQL schema into core tables or other plugins' schemas.
 */
export function assertPluginSqlIsolated(sql: string, ownSchema: string): void {
  for (const pattern of FORBIDDEN_CROSS_SCHEMA_PATTERNS) {
    if (pattern.test(sql)) {
      const err = new Error(
        `[DB Isolation Guard] Blocked forbidden cross-schema/privileged SQL in schema "${ownSchema}"`
      );
      err.name = 'DatabaseIsolationError';
      throw err;
    }
  }
  const otherPluginRef = sql.match(/\b(plugin_[a-z0-9_]+)\s*\./gi);
  if (otherPluginRef) {
    for (const ref of otherPluginRef) {
      const referencedSchema = ref.replace(/\s*\.$/, '').toLowerCase();
      if (referencedSchema !== ownSchema.toLowerCase()) {
        const err = new Error(
          `[DB Isolation Guard] Plugin in "${ownSchema}" cannot access foreign schema "${referencedSchema}"`
        );
        err.name = 'DatabaseIsolationError';
        throw err;
      }
    }
  }
}

/**
 * Dual-mode PostgreSQL engine:
 *  - Personal / single-node default: embedded PGlite (WASM PostgreSQL, zero external setup)
 *  - Enterprise production cluster: ExternalPostgresSqlBackend with real per-plugin DB Role isolation
 */
export class KernelDatabase {
  readonly backend: SqlBackend;

  constructor(dataDirOrBackend?: string | SqlBackend) {
    if (typeof dataDirOrBackend === 'object' && dataDirOrBackend !== null) {
      this.backend = dataDirOrBackend;
    } else {
      this.backend = new PGliteSqlBackend(dataDirOrBackend);
    }
  }

  async init(): Promise<void> {
    await this.backend.init();
    await this.backend.coreExec(`
      CREATE TABLE IF NOT EXISTS core_secrets (
        key TEXT PRIMARY KEY,
        blob_json TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS core_audit_logs (
        id TEXT PRIMARY KEY,
        timestamp TIMESTAMPTZ NOT NULL,
        workspace_id TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        actor_type TEXT NOT NULL,
        plugin_id TEXT,
        action TEXT NOT NULL,
        resource TEXT,
        decision TEXT NOT NULL,
        reason TEXT,
        metadata_json TEXT,
        prev_hash TEXT NOT NULL,
        hash TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS core_entity_extensions (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        namespace TEXT NOT NULL,
        plugin_id TEXT NOT NULL,
        data_json JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (entity_type, entity_id, namespace)
      );

      CREATE TABLE IF NOT EXISTS core_plugin_state (
        plugin_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        granted_permissions_json TEXT NOT NULL,
        granted_hosts_json TEXT NOT NULL,
        license_token TEXT,
        last_error TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS core_workspace_plugin_states (
        workspace_id TEXT NOT NULL,
        plugin_id TEXT NOT NULL,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        config_json TEXT NOT NULL DEFAULT '{}',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (workspace_id, plugin_id)
      );
      CREATE INDEX IF NOT EXISTS idx_core_workspace_plugin_states_ws
        ON core_workspace_plugin_states (workspace_id);

      CREATE TABLE IF NOT EXISTS core_plugin_bundles (
        plugin_id TEXT PRIMARY KEY,
        origin TEXT NOT NULL,
        source_code TEXT NOT NULL,
        signed_envelope_json TEXT,
        owner_user_id TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE core_plugin_bundles ADD COLUMN IF NOT EXISTS owner_user_id TEXT;

      CREATE TABLE IF NOT EXISTS core_plugin_schemas (
        schema_name TEXT PRIMARY KEY,
        plugin_id TEXT NOT NULL UNIQUE,
        origin TEXT NOT NULL,
        protected BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        uninstalled_at TIMESTAMPTZ
      );

      CREATE TABLE IF NOT EXISTS core_studio_drafts (
        draft_id TEXT PRIMARY KEY,
        plugin_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL DEFAULT 'ws_default',
        created_by TEXT NOT NULL,
        draft_json TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_core_studio_drafts_owner
        ON core_studio_drafts (created_by, updated_at DESC);

      CREATE TABLE IF NOT EXISTS core_plugin_snapshots (
        id TEXT PRIMARY KEY,
        plugin_id TEXT NOT NULL,
        version TEXT NOT NULL,
        origin TEXT NOT NULL,
        source_code TEXT NOT NULL,
        signed_envelope_json TEXT,
        manifest_json TEXT NOT NULL,
        granted_permissions_json TEXT NOT NULL DEFAULT '[]',
        granted_hosts_json TEXT NOT NULL DEFAULT '[]',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_core_plugin_snapshots_pid
        ON core_plugin_snapshots(plugin_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS core_hub_config (
        id TEXT PRIMARY KEY,
        hub_url TEXT NOT NULL,
        hub_public_key_pem TEXT,
        org_token_secret_ref TEXT,
        registries_json TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE core_hub_config ADD COLUMN IF NOT EXISTS registries_json TEXT;

      CREATE TABLE IF NOT EXISTS core_model_configs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL DEFAULT '__global__',
        config_json TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE core_model_configs ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT '__global__';
      CREATE INDEX IF NOT EXISTS idx_core_model_configs_ws
        ON core_model_configs (workspace_id);

      CREATE TABLE IF NOT EXISTS core_storage_blobs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        data_base64 TEXT NOT NULL DEFAULT '',
        storage_backend TEXT NOT NULL DEFAULT 'db',
        storage_key TEXT,
        access_scope TEXT NOT NULL DEFAULT 'workspace',
        uploaded_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      ALTER TABLE core_storage_blobs ADD COLUMN IF NOT EXISTS storage_backend TEXT NOT NULL DEFAULT 'db';
      ALTER TABLE core_storage_blobs ADD COLUMN IF NOT EXISTS storage_key TEXT;
      ALTER TABLE core_storage_blobs ADD COLUMN IF NOT EXISTS access_scope TEXT NOT NULL DEFAULT 'workspace';

      CREATE TABLE IF NOT EXISTS core_workspace_quotas (
        workspace_id TEXT PRIMARY KEY,
        max_storage_mb INTEGER,
        updated_by TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS core_realtime_events (
        event_seq BIGINT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        plugin_id TEXT NOT NULL,
        topic TEXT NOT NULL,
        target_user_ids_json TEXT,
        payload_json TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_core_realtime_events_ws_seq
        ON core_realtime_events (workspace_id, event_seq ASC);
      CREATE INDEX IF NOT EXISTS idx_core_realtime_events_created
        ON core_realtime_events (created_at DESC);

      CREATE TABLE IF NOT EXISTS core_push_devices (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        provider TEXT NOT NULL,
        push_token TEXT NOT NULL,
        device_name TEXT,
        app_version TEXT,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_core_push_devices_ws_user
        ON core_push_devices (workspace_id, user_id, active);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_core_push_devices_token_unique
        ON core_push_devices (workspace_id, provider, push_token);

      CREATE TABLE IF NOT EXISTS core_instance_identity (
        id TEXT PRIMARY KEY,
        public_domain TEXT NOT NULL DEFAULT '',
        instance_fingerprint TEXT NOT NULL DEFAULT '',
        public_key_pem TEXT NOT NULL,
        private_key_secret_ref TEXT NOT NULL,
        federation_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        allowlist_domains_json TEXT NOT NULL DEFAULT '[]',
        denylist_domains_json TEXT NOT NULL DEFAULT '[]',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE core_instance_identity ADD COLUMN IF NOT EXISTS instance_fingerprint TEXT NOT NULL DEFAULT '';

      CREATE TABLE IF NOT EXISTS core_entity_links (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        from_uri TEXT NOT NULL,
        to_uri TEXT NOT NULL,
        relation TEXT NOT NULL DEFAULT 'related',
        label TEXT,
        created_by TEXT NOT NULL,
        created_by_plugin TEXT NOT NULL,
        metadata_json TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (workspace_id, from_uri, to_uri, relation)
      );
      CREATE INDEX IF NOT EXISTS idx_core_entity_links_ws_from
        ON core_entity_links (workspace_id, from_uri);
      CREATE INDEX IF NOT EXISTS idx_core_entity_links_ws_to
        ON core_entity_links (workspace_id, to_uri);

      CREATE TABLE IF NOT EXISTS core_domain_events (
        event_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        source_plugin_id TEXT NOT NULL,
        type TEXT NOT NULL,
        version TEXT NOT NULL DEFAULT '1',
        actor_id TEXT,
        resource_uri TEXT,
        data_json TEXT NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_core_domain_events_ws_time
        ON core_domain_events (workspace_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_core_domain_events_ws_type
        ON core_domain_events (workspace_id, type);

      CREATE TABLE IF NOT EXISTS core_scheduled_jobs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        plugin_id TEXT NOT NULL,
        job_key TEXT NOT NULL,
        schedule_kind TEXT NOT NULL,
        cron_expr TEXT,
        interval_ms BIGINT,
        next_run_at TIMESTAMPTZ,
        payload_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'active',
        last_run_at TIMESTAMPTZ,
        last_error TEXT,
        run_count INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (workspace_id, plugin_id, job_key)
      );
      CREATE INDEX IF NOT EXISTS idx_core_scheduled_jobs_due
        ON core_scheduled_jobs (status, next_run_at ASC);

      CREATE TABLE IF NOT EXISTS core_oauth_native_handoffs (
        handoff_id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        code_challenge TEXT NOT NULL,
        return_mode TEXT NOT NULL,
        loopback_port INTEGER,
        invite_code TEXT,
        org_name TEXT,
        create_org BOOLEAN NOT NULL DEFAULT TRUE,
        status TEXT NOT NULL DEFAULT 'pending',
        active_attempt_id TEXT,
        processing_attempt_id TEXT,
        exchange_code_hash TEXT,
        encrypted_token TEXT,
        user_label TEXT,
        failed_attempts INTEGER NOT NULL DEFAULT 0,
        created_at BIGINT NOT NULL,
        expires_at BIGINT NOT NULL
      );
      ALTER TABLE core_oauth_native_handoffs ADD COLUMN IF NOT EXISTS active_attempt_id TEXT;
      ALTER TABLE core_oauth_native_handoffs ADD COLUMN IF NOT EXISTS processing_attempt_id TEXT;
      CREATE INDEX IF NOT EXISTS idx_core_oauth_native_handoffs_expires
        ON core_oauth_native_handoffs (expires_at);
    `);
  }

  async coreQuery<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> {
    return this.backend.coreQuery<T>(sql, params);
  }

  async createPluginDatabase(pluginId: string): Promise<PluginDatabase> {
    const schemaName = sanitizeSchemaName(pluginId);
    const { roleName } = await this.backend.provisionPluginSchema(schemaName, pluginId);

    const query = async <T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params: unknown[] = []
    ): Promise<T[]> => {
      assertPluginSqlIsolated(sql, schemaName);
      return this.backend.queryInSchema<T>(schemaName, sql, params, roleName);
    };

    const queryOne = async <T extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params: unknown[] = []
    ): Promise<T | null> => {
      const rows = await query<T>(sql, params);
      return rows[0] ?? null;
    };

    const exec = async (sql: string): Promise<void> => {
      assertPluginSqlIsolated(sql, schemaName);
      await this.backend.execInSchema(schemaName, sql, roleName);
    };

    return { schemaName, query, queryOne, exec };
  }

  createVaultStore(): SecretVaultStore {
    return {
      get: async (key: string): Promise<EncryptedBlob | null> => {
        const rows = await this.coreQuery<{ blob_json: string }>(
          'SELECT blob_json FROM core_secrets WHERE key = $1',
          [key]
        );
        const row = rows[0];
        return row ? (JSON.parse(row.blob_json) as EncryptedBlob) : null;
      },
      set: async (key: string, value: EncryptedBlob): Promise<void> => {
        await this.coreQuery(
          `INSERT INTO core_secrets (key, blob_json, updated_at)
           VALUES ($1, $2, NOW())
           ON CONFLICT (key) DO UPDATE SET blob_json = EXCLUDED.blob_json, updated_at = NOW()`,
          [key, JSON.stringify(value)]
        );
      },
      setIfAbsent: async (key: string, value: EncryptedBlob): Promise<boolean> => {
        const rows = await this.coreQuery<{ key: string }>(
          `INSERT INTO core_secrets (key, blob_json, updated_at)
           VALUES ($1, $2, NOW())
           ON CONFLICT (key) DO NOTHING
           RETURNING key`,
          [key, JSON.stringify(value)]
        );
        return rows.length > 0;
      },
      delete: async (key: string): Promise<void> => {
        await this.coreQuery('DELETE FROM core_secrets WHERE key = $1', [key]);
      },
      listKeys: async (prefix: string): Promise<string[]> => {
        const rows = await this.coreQuery<{ key: string }>(
          'SELECT key FROM core_secrets WHERE key LIKE $1',
          [`${prefix}%`]
        );
        return rows.map((r) => r.key);
      },
    };
  }

  async appendAuditLog(entry: AuditLogEntry): Promise<void> {
    await this.coreQuery(
      `INSERT INTO core_audit_logs
       (id, timestamp, workspace_id, actor_id, actor_type, plugin_id, action, resource, decision, reason, metadata_json, prev_hash, hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        entry.id,
        entry.timestamp,
        entry.workspaceId,
        entry.actorId,
        entry.actorType,
        entry.pluginId ?? null,
        entry.action,
        entry.resource ?? null,
        entry.decision,
        entry.reason ?? null,
        entry.metadata ? JSON.stringify(entry.metadata) : null,
        entry.prevHash,
        entry.hash,
      ]
    );
  }

  async loadAuditLogs(): Promise<AuditLogEntry[]> {
    const rows = await this.coreQuery<{
      id: string;
      timestamp: Date | string;
      workspace_id: string;
      actor_id: string;
      actor_type: string;
      plugin_id: string | null;
      action: string;
      resource: string | null;
      decision: 'allow' | 'deny' | 'pending_approval' | 'error';
      reason: string | null;
      metadata_json: string | null;
      prev_hash: string;
      hash: string;
    }>('SELECT * FROM core_audit_logs ORDER BY timestamp ASC');

    return rows.map((r) => ({
      id: r.id,
      timestamp: typeof r.timestamp === 'string' ? r.timestamp : r.timestamp.toISOString(),
      workspaceId: r.workspace_id,
      actorId: r.actor_id,
      actorType: r.actor_type,
      pluginId: r.plugin_id ?? undefined,
      action: r.action,
      resource: r.resource ?? undefined,
      decision: r.decision,
      reason: r.reason ?? undefined,
      metadata: r.metadata_json ? (JSON.parse(r.metadata_json) as Record<string, unknown>) : undefined,
      prevHash: r.prev_hash,
      hash: r.hash,
    }));
  }

  async setEntityExtension(
    entityType: string,
    entityId: string,
    namespace: string,
    pluginId: string,
    data: Record<string, unknown>
  ): Promise<void> {
    await this.coreQuery(
      `INSERT INTO core_entity_extensions (entity_type, entity_id, namespace, plugin_id, data_json, updated_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, NOW())
       ON CONFLICT (entity_type, entity_id, namespace)
       DO UPDATE SET data_json = EXCLUDED.data_json, plugin_id = EXCLUDED.plugin_id, updated_at = NOW()`,
      [entityType, entityId, namespace, pluginId, JSON.stringify(data)]
    );
  }

  async getEntityExtensions(
    entityType: string,
    entityId: string
  ): Promise<Record<string, Record<string, unknown>>> {
    const rows = await this.coreQuery<{ namespace: string; data_json: Record<string, unknown> }>(
      `SELECT namespace, data_json FROM core_entity_extensions WHERE entity_type = $1 AND entity_id = $2`,
      [entityType, entityId]
    );
    const out: Record<string, Record<string, unknown>> = {};
    for (const row of rows) {
      out[row.namespace] = row.data_json;
    }
    return out;
  }

  async savePluginState(state: {
    pluginId: string;
    status: string;
    grantedPermissions: string[];
    grantedHosts: string[];
    licenseToken?: string;
    lastError?: string;
  }): Promise<void> {
    await this.coreQuery(
      `INSERT INTO core_plugin_state
       (plugin_id, status, granted_permissions_json, granted_hosts_json, license_token, last_error, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (plugin_id) DO UPDATE SET
         status = EXCLUDED.status,
         granted_permissions_json = EXCLUDED.granted_permissions_json,
         granted_hosts_json = EXCLUDED.granted_hosts_json,
         license_token = EXCLUDED.license_token,
         last_error = EXCLUDED.last_error,
         updated_at = NOW()`,
      [
        state.pluginId,
        state.status,
        JSON.stringify(state.grantedPermissions),
        JSON.stringify(state.grantedHosts),
        state.licenseToken ?? null,
        state.lastError ?? null,
      ]
    );
  }

  async loadPluginStates(): Promise<
    Array<{
      pluginId: string;
      status: string;
      grantedPermissions: string[];
      grantedHosts: string[];
      licenseToken?: string;
      lastError?: string;
    }>
  > {
    const rows = await this.coreQuery<{
      plugin_id: string;
      status: string;
      granted_permissions_json: string;
      granted_hosts_json: string;
      license_token: string | null;
      last_error: string | null;
    }>('SELECT * FROM core_plugin_state ORDER BY updated_at ASC');
    return rows.map((r) => ({
      pluginId: r.plugin_id,
      status: r.status,
      grantedPermissions: JSON.parse(r.granted_permissions_json) as string[],
      grantedHosts: JSON.parse(r.granted_hosts_json) as string[],
      licenseToken: r.license_token ?? undefined,
      lastError: r.last_error ?? undefined,
    }));
  }

  async saveWorkspacePluginState(state: {
    workspaceId: string;
    pluginId: string;
    enabled: boolean;
    config?: Record<string, unknown>;
  }): Promise<void> {
    await this.coreQuery(
      `INSERT INTO core_workspace_plugin_states
       (workspace_id, plugin_id, enabled, config_json, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (workspace_id, plugin_id) DO UPDATE SET
         enabled = EXCLUDED.enabled,
         config_json = COALESCE($4, core_workspace_plugin_states.config_json),
         updated_at = NOW()`,
      [
        state.workspaceId,
        state.pluginId,
        state.enabled,
        JSON.stringify(state.config ?? {}),
      ]
    );
  }

  async loadAllWorkspacePluginStates(): Promise<
    Array<{
      workspaceId: string;
      pluginId: string;
      enabled: boolean;
      config: Record<string, unknown>;
      updatedAt: string;
    }>
  > {
    const rows = await this.coreQuery<{
      workspace_id: string;
      plugin_id: string;
      enabled: boolean;
      config_json: string;
      updated_at: Date | string;
    }>('SELECT * FROM core_workspace_plugin_states ORDER BY updated_at ASC');
    return rows.map((r) => {
      let config: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(r.config_json || '{}');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          config = parsed as Record<string, unknown>;
        }
      } catch {
        config = {};
      }
      return {
        workspaceId: r.workspace_id,
        pluginId: r.plugin_id,
        enabled: Boolean(r.enabled),
        config,
        updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
      };
    });
  }

  async savePluginBundle(bundle: {
    pluginId: string;
    origin: string;
    sourceCode: string;
    signedEnvelopeJson?: string;
    ownerUserId?: string;
  }): Promise<void> {
    await this.coreQuery(
      `INSERT INTO core_plugin_bundles (plugin_id, origin, source_code, signed_envelope_json, owner_user_id, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (plugin_id) DO UPDATE SET
         origin = EXCLUDED.origin,
         source_code = EXCLUDED.source_code,
         signed_envelope_json = EXCLUDED.signed_envelope_json,
         owner_user_id = EXCLUDED.owner_user_id,
         updated_at = NOW()`,
      [
        bundle.pluginId,
        bundle.origin,
        bundle.sourceCode,
        bundle.signedEnvelopeJson ?? null,
        bundle.ownerUserId ?? null,
      ]
    );
  }

  async loadPluginBundle(pluginId: string): Promise<{
    pluginId: string;
    origin: string;
    sourceCode: string;
    signedEnvelopeJson?: string;
    ownerUserId?: string;
  } | null> {
    const rows = await this.coreQuery<{
      plugin_id: string;
      origin: string;
      source_code: string;
      signed_envelope_json: string | null;
      owner_user_id?: string | null;
    }>('SELECT * FROM core_plugin_bundles WHERE plugin_id = $1 LIMIT 1', [pluginId]);
    const r = rows[0];
    if (!r) return null;
    return {
      pluginId: r.plugin_id,
      origin: r.origin,
      sourceCode: r.source_code,
      signedEnvelopeJson: r.signed_envelope_json ?? undefined,
      ownerUserId: r.owner_user_id ?? undefined,
    };
  }

  /**
   * Removes persisted plugin bundle, enabled state, workspace overrides, and upgrade snapshots
   * so an uninstalled plugin NEVER resurrects on restart.
   * Business data tables inside the plugin's own schema are intentionally PRESERVED by default.
   */
  /**
   * Claims or verifies exclusive 1-to-1 ownership between a normalized PostgreSQL schema name
   * and an exact plugin ID. Prevents non-injective collisions (e.g. `official-docs` vs `official.docs`
   * or `acme-foo` vs `acme.foo`) from hijacking or purging another plugin's data.
   */
  async claimPluginSchemaOwnership(
    pluginId: string,
    origin: string,
    options?: { allowExistingLegacy?: boolean }
  ): Promise<{ schemaName: string; protected: boolean }> {
    const schemaName = sanitizeSchemaName(pluginId);
    if (!/^plugin_[a-z0-9_]+$/.test(schemaName)) {
      throw new Error(`Invalid plugin schema identifier "${schemaName}" for "${pluginId}"`);
    }
    const isProtected = origin === 'official' || pluginId.startsWith('official.');

    if (!isProtected && !options?.allowExistingLegacy) {
      // Refuse hijacking an unowned legacy schema on disk that has no ownership row for this pluginId
      const [unownedLegacy] = await this.coreQuery<{ schema_name: string }>(
        `SELECT s.schema_name
         FROM information_schema.schemata s
         LEFT JOIN core_plugin_schemas own ON own.schema_name = s.schema_name
         WHERE s.schema_name = $1 AND own.schema_name IS NULL
         LIMIT 1`,
        [schemaName]
      );
      if (unownedLegacy) {
        const err = new Error(
          `Schema ownership conflict: "${schemaName}" already exists on disk without a matching ownership record for "${pluginId}"`
        );
        err.name = 'PermissionDeniedError';
        throw err;
      }
    }

    // Atomic guarded upsert: ONLY inserts if schema_name is unclaimed OR updates if existing owner === pluginId!
    // Under concurrent colliding claims, PostgreSQL's PRIMARY KEY on schema_name serializes writers and
    // the WHERE predicate guarantees the colliding loser gets 0 rows back and is deterministically rejected.
    const [claimed] = await this.coreQuery<{
      schema_name: string;
      plugin_id: string;
      protected: boolean;
    }>(
      `INSERT INTO core_plugin_schemas (schema_name, plugin_id, origin, protected, created_at, uninstalled_at)
       VALUES ($1, $2, $3, $4, NOW(), NULL)
       ON CONFLICT (schema_name) DO UPDATE SET
         origin = CASE WHEN core_plugin_schemas.protected THEN core_plugin_schemas.origin ELSE EXCLUDED.origin END,
         protected = core_plugin_schemas.protected OR EXCLUDED.protected,
         uninstalled_at = NULL
       WHERE core_plugin_schemas.plugin_id = EXCLUDED.plugin_id
       RETURNING schema_name, plugin_id, protected`,
      [schemaName, pluginId, origin, isProtected]
    );

    if (!claimed || claimed.plugin_id !== pluginId || claimed.schema_name !== schemaName) {
      const [holder] = await this.coreQuery<{ plugin_id: string }>(
        `SELECT plugin_id FROM core_plugin_schemas WHERE schema_name = $1 LIMIT 1`,
        [schemaName]
      );
      const err = new Error(
        `Schema ownership conflict: "${pluginId}" maps to "${schemaName}" which is already owned by "${holder?.plugin_id ?? 'another plugin'}"`
      );
      err.name = 'PermissionDeniedError';
      throw err;
    }

    return { schemaName: claimed.schema_name, protected: Boolean(claimed.protected) };
  }

  async getPluginSchemaOwnership(pluginId: string): Promise<{
    schemaName: string;
    pluginId: string;
    origin: string;
    protected: boolean;
    uninstalledAt: string | null;
  } | null> {
    const [row] = await this.coreQuery<{
      schema_name: string;
      plugin_id: string;
      origin: string;
      protected: boolean;
      uninstalled_at: string | Date | null;
    }>(
      `SELECT schema_name, plugin_id, origin, protected, uninstalled_at
       FROM core_plugin_schemas WHERE plugin_id = $1 LIMIT 1`,
      [pluginId]
    );
    if (!row) return null;
    return {
      schemaName: row.schema_name,
      pluginId: row.plugin_id,
      origin: row.origin,
      protected: Boolean(row.protected),
      uninstalledAt: row.uninstalled_at
        ? typeof row.uninstalled_at === 'string'
          ? row.uninstalled_at
          : row.uninstalled_at.toISOString()
        : null,
    };
  }

  async markPluginSchemaUninstalled(pluginId: string): Promise<void> {
    await this.coreQuery(
      `UPDATE core_plugin_schemas SET uninstalled_at = NOW() WHERE plugin_id = $1`,
      [pluginId]
    );
  }

  async deletePluginInstallation(pluginId: string): Promise<void> {
    await this.coreQuery('DELETE FROM core_plugin_bundles WHERE plugin_id = $1', [pluginId]);
    await this.coreQuery('DELETE FROM core_plugin_state WHERE plugin_id = $1', [pluginId]);
    await this.coreQuery('DELETE FROM core_plugin_snapshots WHERE plugin_id = $1', [pluginId]);
    await this.coreQuery('DELETE FROM core_workspace_plugin_states WHERE plugin_id = $1', [pluginId]);
    await this.coreQuery('DELETE FROM core_scheduled_jobs WHERE plugin_id = $1', [pluginId]).catch(() => {});
  }

  /**
   * Destructive data purge: drops a plugin's isolated schema ONLY after verifying
   * an exact, non-protected ownership record in `core_plugin_schemas`.
   */
  async dropPluginSchema(pluginId: string): Promise<void> {
    const schemaName = sanitizeSchemaName(pluginId);
    if (!/^plugin_[a-z0-9_]+$/.test(schemaName) || pluginId.startsWith('official.')) {
      const err = new Error(`Refusing to drop protected or unsafe schema for "${pluginId}"`);
      err.name = 'PermissionDeniedError';
      throw err;
    }
    const ownership = await this.getPluginSchemaOwnership(pluginId);
    if (
      !ownership ||
      ownership.pluginId !== pluginId ||
      ownership.schemaName !== schemaName ||
      ownership.protected ||
      ownership.origin === 'official'
    ) {
      const err = new Error(
        `Refusing destructive schema drop for "${pluginId}": verified non-protected schema ownership record is required`
      );
      err.name = 'PermissionDeniedError';
      throw err;
    }
    await this.backend.coreExec(`DROP SCHEMA IF EXISTS "${ownership.schemaName}" CASCADE`);
    await this.coreQuery(
      `DELETE FROM core_plugin_schemas WHERE plugin_id = $1 AND schema_name = $2`,
      [pluginId, ownership.schemaName]
    );
  }

  /**
   * Paginated, privacy-aware schema-level fallback exporter for disabled or uninstalled plugins.
   * Verifies exact schema ownership, reports exact per-table totalRows/exportedRows/truncated
   * counts (zero silent truncation), redacts credential columns, and excludes private 1-on-1 DMs.
   */
  async dumpPluginSchemaTables(
    pluginId: string,
    maxRowsPerTable = 50000
  ): Promise<{
    tables: Record<string, unknown[]>;
    tableStats: Record<string, { totalRows: number; exportedRows: number; truncated: boolean }>;
    truncated: boolean;
    excludedTables: string[];
  }> {
    const schemaName = sanitizeSchemaName(pluginId);
    const SENSITIVE_COL_RE = /(password|secret|token_hash|session_token|private_key|refresh_token)/i;
    const AUTH_EXCLUDED_TABLES = new Set(['sessions', 'oauth_tokens', 'password_resets', 'login_challenges']);
    const PAGE_SIZE = 2000;
    const effectiveLimit = maxRowsPerTable <= 0 ? Number.MAX_SAFE_INTEGER : maxRowsPerTable;

    // Single-connection REPEATABLE READ READ ONLY snapshot guarantees consistent count + multi-page ctid ordering
    // with ZERO duplicates or omissions even when concurrent writers update/insert/delete rows mid-export.
    return this.backend.withReadOnlySnapshot(async (txQuery) => {
      const [ownRow] = await txQuery<{ schema_name: string; plugin_id: string }>(
        `SELECT schema_name, plugin_id FROM core_plugin_schemas WHERE plugin_id = $1 LIMIT 1`,
        [pluginId]
      );
      if (!ownRow || ownRow.plugin_id !== pluginId || ownRow.schema_name !== schemaName) {
        const err = new Error(`No verified schema ownership record for plugin "${pluginId}"`);
        err.name = 'PermissionDeniedError';
        throw err;
      }

      const tables = await txQuery<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = $1 AND table_type = 'BASE TABLE'
         ORDER BY table_name ASC`,
        [schemaName]
      );

      const out: Record<string, unknown[]> = {};
      const tableStats: Record<string, { totalRows: number; exportedRows: number; truncated: boolean }> = {};
      const excludedTables: string[] = [];
      let anyTruncated = false;

      for (const t of tables) {
        if (!/^[a-zA-Z0-9_]+$/.test(t.table_name)) continue;
        if (pluginId === 'official.auth-org' && AUTH_EXCLUDED_TABLES.has(t.table_name)) {
          excludedTables.push(t.table_name);
          continue;
        }

        // Enforce consistent 1-on-1 DM privacy (including read receipts & channel prefs metadata!)
        // and deterministic total ordering via ctid inside the frozen REPEATABLE READ snapshot
        let countSql = `SELECT COUNT(*)::text AS cnt FROM "${schemaName}"."${t.table_name}"`;
        let pageSqlBase = `SELECT * FROM "${schemaName}"."${t.table_name}" ORDER BY ctid ASC`;
        if (pluginId === 'official.im' && t.table_name === 'channels') {
          countSql = `SELECT COUNT(*)::text AS cnt FROM "${schemaName}"."channels" WHERE type <> 'direct'`;
          pageSqlBase = `SELECT * FROM "${schemaName}"."channels" WHERE type <> 'direct' ORDER BY ctid ASC`;
        } else if (pluginId === 'official.im' && t.table_name === 'messages') {
          countSql = `SELECT COUNT(*)::text AS cnt FROM "${schemaName}"."messages" m JOIN "${schemaName}"."channels" c ON c.id = m.channel_id WHERE c.type <> 'direct'`;
          pageSqlBase = `SELECT m.* FROM "${schemaName}"."messages" m JOIN "${schemaName}"."channels" c ON c.id = m.channel_id WHERE c.type <> 'direct' ORDER BY m.ctid ASC`;
        } else if (pluginId === 'official.im' && t.table_name === 'message_reads') {
          countSql = `SELECT COUNT(*)::text AS cnt FROM "${schemaName}"."message_reads" r JOIN "${schemaName}"."channels" c ON c.id = r.channel_id WHERE c.type <> 'direct'`;
          pageSqlBase = `SELECT r.* FROM "${schemaName}"."message_reads" r JOIN "${schemaName}"."channels" c ON c.id = r.channel_id WHERE c.type <> 'direct' ORDER BY r.ctid ASC`;
        } else if (pluginId === 'official.im' && t.table_name === 'channel_user_prefs') {
          countSql = `SELECT COUNT(*)::text AS cnt FROM "${schemaName}"."channel_user_prefs" p JOIN "${schemaName}"."channels" c ON c.id = p.channel_id WHERE c.type <> 'direct'`;
          pageSqlBase = `SELECT p.* FROM "${schemaName}"."channel_user_prefs" p JOIN "${schemaName}"."channels" c ON c.id = p.channel_id WHERE c.type <> 'direct' ORDER BY p.ctid ASC`;
        }

        const [cntRow] = await txQuery<{ cnt: string }>(countSql);
        const totalRows = Number(cntRow?.cnt) || 0;
        const rows: Record<string, unknown>[] = [];
        let offset = 0;

        while (rows.length < effectiveLimit && offset < totalRows) {
          const batchSize = Math.min(PAGE_SIZE, effectiveLimit - rows.length);
          const batch = await txQuery<Record<string, unknown>>(
            `${pageSqlBase} LIMIT $1 OFFSET $2`,
            [batchSize, offset]
          );
          if (batch.length === 0) break;
          for (const r of batch) {
            const clean: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(r)) {
              if (SENSITIVE_COL_RE.test(k)) continue;
              clean[k] = v;
            }
            rows.push(clean);
          }
          offset += batch.length;
          if (batch.length < batchSize) break;
        }

        const truncated = rows.length < totalRows;
        if (truncated) anyTruncated = true;
        out[t.table_name] = rows;
        tableStats[t.table_name] = { totalRows, exportedRows: rows.length, truncated };
      }

      return { tables: out, tableStats, truncated: anyTruncated, excludedTables };
    });
  }

  async saveStudioDraft(row: {
    draftId: string;
    pluginId: string;
    workspaceId: string;
    createdBy: string;
    draftJson: string;
  }): Promise<void> {
    await this.coreQuery(
      `INSERT INTO core_studio_drafts (draft_id, plugin_id, workspace_id, created_by, draft_json, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (draft_id) DO UPDATE SET
         plugin_id = EXCLUDED.plugin_id,
         workspace_id = EXCLUDED.workspace_id,
         draft_json = EXCLUDED.draft_json,
         updated_at = NOW()`,
      [row.draftId, row.pluginId, row.workspaceId, row.createdBy, row.draftJson]
    );
  }

  async loadStudioDrafts(): Promise<Array<{ draftId: string; draftJson: string; updatedAt: string }>> {
    const rows = await this.coreQuery<{
      draft_id: string;
      draft_json: string;
      updated_at: Date | string;
    }>('SELECT draft_id, draft_json, updated_at FROM core_studio_drafts ORDER BY updated_at ASC');
    return rows.map((r) => ({
      draftId: r.draft_id,
      draftJson: r.draft_json,
      updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
    }));
  }

  async deleteStudioDraft(draftId: string): Promise<void> {
    await this.coreQuery('DELETE FROM core_studio_drafts WHERE draft_id = $1', [draftId]);
  }

  async savePluginSnapshot(snapshot: {
    pluginId: string;
    version: string;
    origin: string;
    sourceCode: string;
    signedEnvelopeJson?: string;
    manifestJson: string;
    grantedPermissions: string[];
    grantedHosts: string[];
    keepLatest?: number;
  }): Promise<{ id: string }> {
    const id = `snap_${randomUUID().slice(0, 10)}`;
    await this.coreQuery(
      `INSERT INTO core_plugin_snapshots
       (id, plugin_id, version, origin, source_code, signed_envelope_json, manifest_json, granted_permissions_json, granted_hosts_json, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())`,
      [
        id,
        snapshot.pluginId,
        snapshot.version,
        snapshot.origin,
        snapshot.sourceCode,
        snapshot.signedEnvelopeJson ?? null,
        snapshot.manifestJson,
        JSON.stringify(snapshot.grantedPermissions),
        JSON.stringify(snapshot.grantedHosts),
      ]
    );
    // Keep latest N snapshots (default 3, satisfies RFC-005 >= 2 revisions retention)
    const keep = Math.max(2, snapshot.keepLatest ?? 3);
    const all = await this.coreQuery<{ id: string }>(
      'SELECT id FROM core_plugin_snapshots WHERE plugin_id = $1 ORDER BY created_at DESC, id DESC',
      [snapshot.pluginId]
    );
    for (const stale of all.slice(keep)) {
      await this.coreQuery('DELETE FROM core_plugin_snapshots WHERE id = $1', [stale.id]);
    }
    return { id };
  }

  async listPluginSnapshots(pluginId: string): Promise<
    Array<{
      id: string;
      pluginId: string;
      version: string;
      origin: string;
      sourceCode: string;
      signedEnvelopeJson?: string;
      manifestJson: string;
      grantedPermissions: string[];
      grantedHosts: string[];
      createdAt: string;
    }>
  > {
    const rows = await this.coreQuery<{
      id: string;
      plugin_id: string;
      version: string;
      origin: string;
      source_code: string;
      signed_envelope_json: string | null;
      manifest_json: string;
      granted_permissions_json: string;
      granted_hosts_json: string;
      created_at: string | Date;
    }>(
      'SELECT * FROM core_plugin_snapshots WHERE plugin_id = $1 ORDER BY created_at DESC, id DESC',
      [pluginId]
    );
    return rows.map((r) => ({
      id: r.id,
      pluginId: r.plugin_id,
      version: r.version,
      origin: r.origin,
      sourceCode: r.source_code,
      signedEnvelopeJson: r.signed_envelope_json ?? undefined,
      manifestJson: r.manifest_json,
      grantedPermissions: JSON.parse(r.granted_permissions_json || '[]') as string[],
      grantedHosts: JSON.parse(r.granted_hosts_json || '[]') as string[],
      createdAt: typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
    }));
  }

  async runPluginMigrations(
    pluginDb: PluginDatabase,
    migrations: PluginMigration[]
  ): Promise<{ appliedVersions: number[]; totalApplied: number }> {
    if (!migrations || migrations.length === 0) {
      return { appliedVersions: [], totalApplied: 0 };
    }
    await pluginDb.exec(`
      CREATE TABLE IF NOT EXISTS plugin_schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    const existingRows = await pluginDb.query<{ version: number | string; checksum: string }>(
      'SELECT version, checksum FROM plugin_schema_migrations ORDER BY version ASC'
    );
    const applied = new Map<number, string>();
    for (const r of existingRows) {
      applied.set(Number(r.version), r.checksum);
    }

    const sorted = [...migrations].sort((a, b) => a.version - b.version);
    const newlyApplied: number[] = [];
    for (const mig of sorted) {
      const checksum = createHash('sha256').update(mig.upSql).digest('hex');
      if (applied.has(mig.version)) {
        continue;
      }
      await pluginDb.exec(mig.upSql);
      await pluginDb.query(
        'INSERT INTO plugin_schema_migrations (version, name, checksum) VALUES ($1, $2, $3)',
        [mig.version, mig.name, checksum]
      );
      applied.set(mig.version, checksum);
      newlyApplied.push(mig.version);
    }
    return { appliedVersions: newlyApplied, totalApplied: applied.size };
  }

  async loadPluginBundles(): Promise<
    Array<{
      pluginId: string;
      origin: string;
      sourceCode: string;
      signedEnvelopeJson?: string;
      ownerUserId?: string;
    }>
  > {
    const rows = await this.coreQuery<{
      plugin_id: string;
      origin: string;
      source_code: string;
      signed_envelope_json: string | null;
      owner_user_id?: string | null;
    }>('SELECT * FROM core_plugin_bundles ORDER BY updated_at ASC');
    return rows.map((r) => ({
      pluginId: r.plugin_id,
      origin: r.origin,
      sourceCode: r.source_code,
      signedEnvelopeJson: r.signed_envelope_json ?? undefined,
      ownerUserId: r.owner_user_id ?? undefined,
    }));
  }

  async loadInstanceIdentity(): Promise<{
    publicDomain: string;
    instanceFingerprint: string;
    publicKeyPem: string;
    privateKeySecretRef: string;
    federationEnabled: boolean;
    allowlistDomains: string[];
    denylistDomains: string[];
    updatedAt: string;
  } | null> {
    const rows = await this.coreQuery<{
      public_domain: string;
      instance_fingerprint?: string | null;
      public_key_pem: string;
      private_key_secret_ref: string;
      federation_enabled: boolean;
      allowlist_domains_json: string;
      denylist_domains_json: string;
      updated_at: string | Date;
    }>(`SELECT * FROM core_instance_identity WHERE id = 'default' LIMIT 1`);
    const r = rows[0];
    if (!r) return null;
    return {
      publicDomain: r.public_domain ?? '',
      instanceFingerprint: r.instance_fingerprint ?? '',
      publicKeyPem: r.public_key_pem,
      privateKeySecretRef: r.private_key_secret_ref,
      federationEnabled: Boolean(r.federation_enabled),
      allowlistDomains: JSON.parse(r.allowlist_domains_json || '[]') as string[],
      denylistDomains: JSON.parse(r.denylist_domains_json || '[]') as string[],
      updatedAt: typeof r.updated_at === 'string' ? r.updated_at : r.updated_at.toISOString(),
    };
  }

  async saveInstanceIdentity(input: {
    publicDomain: string;
    instanceFingerprint?: string;
    publicKeyPem: string;
    privateKeySecretRef: string;
    federationEnabled: boolean;
    allowlistDomains: string[];
    denylistDomains: string[];
  }): Promise<void> {
    await this.coreQuery(
      `INSERT INTO core_instance_identity
       (id, public_domain, instance_fingerprint, public_key_pem, private_key_secret_ref, federation_enabled, allowlist_domains_json, denylist_domains_json, updated_at)
       VALUES ('default', $1, $2, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (id) DO UPDATE SET
         public_domain = EXCLUDED.public_domain,
         instance_fingerprint = COALESCE(NULLIF(EXCLUDED.instance_fingerprint, ''), core_instance_identity.instance_fingerprint),
         public_key_pem = EXCLUDED.public_key_pem,
         private_key_secret_ref = EXCLUDED.private_key_secret_ref,
         federation_enabled = EXCLUDED.federation_enabled,
         allowlist_domains_json = EXCLUDED.allowlist_domains_json,
         denylist_domains_json = EXCLUDED.denylist_domains_json,
         updated_at = NOW()`,
      [
        input.publicDomain,
        input.instanceFingerprint ?? '',
        input.publicKeyPem,
        input.privateKeySecretRef,
        input.federationEnabled,
        JSON.stringify(input.allowlistDomains),
        JSON.stringify(input.denylistDomains),
      ]
    );
  }

  // ==================== Protocol v2: Entity Links, Domain Events & Scheduled Jobs ====================

  async upsertEntityLink(input: {
    id: string;
    workspaceId: string;
    fromUri: string;
    toUri: string;
    relation: string;
    label?: string;
    createdBy: string;
    createdByPlugin: string;
    metadata?: Record<string, unknown>;
  }): Promise<EntityLink> {
    await this.coreQuery(
      `INSERT INTO core_entity_links
       (id, workspace_id, from_uri, to_uri, relation, label, created_by, created_by_plugin, metadata_json, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
       ON CONFLICT (workspace_id, from_uri, to_uri, relation) DO UPDATE SET
         label = COALESCE(EXCLUDED.label, core_entity_links.label),
         metadata_json = COALESCE(EXCLUDED.metadata_json, core_entity_links.metadata_json)`,
      [
        input.id,
        input.workspaceId,
        input.fromUri,
        input.toUri,
        input.relation,
        input.label ?? null,
        input.createdBy,
        input.createdByPlugin,
        input.metadata ? JSON.stringify(input.metadata) : null,
      ]
    );
    const rows = await this.coreQuery<{
      id: string;
      workspace_id: string;
      from_uri: string;
      to_uri: string;
      relation: string;
      label: string | null;
      created_by: string;
      created_by_plugin: string;
      metadata_json: string | null;
      created_at: string | Date;
    }>(
      `SELECT * FROM core_entity_links WHERE workspace_id = $1 AND from_uri = $2 AND to_uri = $3 AND relation = $4 LIMIT 1`,
      [input.workspaceId, input.fromUri, input.toUri, input.relation]
    );
    const r = rows[0]!;
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      fromUri: r.from_uri,
      toUri: r.to_uri,
      relation: r.relation,
      label: r.label ?? undefined,
      createdBy: r.created_by,
      createdByPlugin: r.created_by_plugin,
      metadata: r.metadata_json ? (JSON.parse(r.metadata_json) as Record<string, unknown>) : undefined,
      createdAt: typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
    };
  }

  async deleteEntityLink(input: {
    workspaceId: string;
    id?: string;
    fromUri?: string;
    toUri?: string;
    relation?: string;
  }): Promise<number> {
    if (input.id) {
      const deleted = await this.coreQuery<{ id: string }>(
        `DELETE FROM core_entity_links WHERE workspace_id = $1 AND id = $2 RETURNING id`,
        [input.workspaceId, input.id]
      );
      return deleted.length;
    }
    if (input.fromUri && input.toUri) {
      if (input.relation) {
        const deleted = await this.coreQuery<{ id: string }>(
          `DELETE FROM core_entity_links WHERE workspace_id = $1 AND from_uri = $2 AND to_uri = $3 AND relation = $4 RETURNING id`,
          [input.workspaceId, input.fromUri, input.toUri, input.relation]
        );
        return deleted.length;
      }
      const deleted = await this.coreQuery<{ id: string }>(
        `DELETE FROM core_entity_links WHERE workspace_id = $1 AND from_uri = $2 AND to_uri = $3 RETURNING id`,
        [input.workspaceId, input.fromUri, input.toUri]
      );
      return deleted.length;
    }
    return 0;
  }

  async listEntityLinks(
    workspaceId: string,
    uri: string,
    options?: { direction?: 'both' | 'out' | 'in'; relation?: string }
  ): Promise<EntityLink[]> {
    const dir = options?.direction ?? 'both';
    const params: unknown[] = [workspaceId, uri];
    let where =
      dir === 'out'
        ? `workspace_id = $1 AND from_uri = $2`
        : dir === 'in'
          ? `workspace_id = $1 AND to_uri = $2`
          : `workspace_id = $1 AND (from_uri = $2 OR to_uri = $2)`;
    if (options?.relation) {
      params.push(options.relation);
      where += ` AND relation = $${params.length}`;
    }
    const rows = await this.coreQuery<{
      id: string;
      workspace_id: string;
      from_uri: string;
      to_uri: string;
      relation: string;
      label: string | null;
      created_by: string;
      created_by_plugin: string;
      metadata_json: string | null;
      created_at: string | Date;
    }>(`SELECT * FROM core_entity_links WHERE ${where} ORDER BY created_at DESC LIMIT 200`, params);
    return rows.map((r) => ({
      id: r.id,
      workspaceId: r.workspace_id,
      fromUri: r.from_uri,
      toUri: r.to_uri,
      relation: r.relation,
      label: r.label ?? undefined,
      createdBy: r.created_by,
      createdByPlugin: r.created_by_plugin,
      metadata: r.metadata_json ? (JSON.parse(r.metadata_json) as Record<string, unknown>) : undefined,
      createdAt: typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
    }));
  }

  async appendDomainEvent(ev: DomainEventEnvelope): Promise<void> {
    await this.coreQuery(
      `INSERT INTO core_domain_events
       (event_id, workspace_id, source_plugin_id, type, version, actor_id, resource_uri, data_json, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        ev.eventId,
        ev.workspaceId,
        ev.sourcePluginId,
        ev.type,
        ev.version,
        ev.actorId ?? null,
        ev.resourceUri ?? null,
        JSON.stringify(ev.data ?? {}),
        ev.timestamp,
      ]
    );
  }

  async listDomainEvents(options: {
    workspaceId: string;
    typePrefix?: string;
    resourceUri?: string;
    limit?: number;
  }): Promise<DomainEventEnvelope[]> {
    const params: unknown[] = [options.workspaceId];
    const conds: string[] = ['workspace_id = $1'];
    if (options.typePrefix) {
      params.push(`${options.typePrefix}%`);
      conds.push(`type LIKE $${params.length}`);
    }
    if (options.resourceUri) {
      params.push(options.resourceUri);
      conds.push(`resource_uri = $${params.length}`);
    }
    const limit = Math.min(200, Math.max(1, options.limit ?? 50));
    params.push(limit);
    const rows = await this.coreQuery<{
      event_id: string;
      workspace_id: string;
      source_plugin_id: string;
      type: string;
      version: string;
      actor_id: string | null;
      resource_uri: string | null;
      data_json: string;
      created_at: string | Date;
    }>(
      `SELECT * FROM core_domain_events WHERE ${conds.join(' AND ')} ORDER BY created_at DESC LIMIT $${params.length}`,
      params
    );
    return rows.map((r) => ({
      eventId: r.event_id,
      workspaceId: r.workspace_id,
      sourcePluginId: r.source_plugin_id,
      type: r.type,
      version: r.version,
      actorId: r.actor_id ?? undefined,
      resourceUri: r.resource_uri ?? undefined,
      timestamp: typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
      data: JSON.parse(r.data_json || '{}') as Record<string, unknown>,
    }));
  }

  private mapScheduledJob(r: {
    id: string;
    workspace_id: string;
    plugin_id: string;
    job_key: string;
    schedule_kind: string;
    cron_expr: string | null;
    interval_ms: string | number | null;
    next_run_at: string | Date | null;
    payload_json: string;
    status: string;
    last_run_at: string | Date | null;
    last_error: string | null;
    run_count: number;
    created_at: string | Date;
    updated_at: string | Date;
  }): ScheduledJobRecord {
    const iso = (v: string | Date | null) => (!v ? null : typeof v === 'string' ? v : v.toISOString());
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      pluginId: r.plugin_id,
      jobKey: r.job_key,
      scheduleKind: r.schedule_kind as ScheduledJobKind,
      cronExpr: r.cron_expr,
      intervalMs: r.interval_ms !== null && r.interval_ms !== undefined ? Number(r.interval_ms) : null,
      nextRunAt: iso(r.next_run_at),
      payload: JSON.parse(r.payload_json || '{}') as Record<string, unknown>,
      status: r.status as ScheduledJobRecord['status'],
      lastRunAt: iso(r.last_run_at),
      lastError: r.last_error,
      runCount: Number(r.run_count ?? 0),
      createdAt: iso(r.created_at)!,
      updatedAt: iso(r.updated_at)!,
    };
  }

  async upsertScheduledJob(input: {
    id: string;
    workspaceId: string;
    pluginId: string;
    jobKey: string;
    scheduleKind: ScheduledJobKind;
    cronExpr: string | null;
    intervalMs: number | null;
    nextRunAt: string;
    payload: Record<string, unknown>;
  }): Promise<ScheduledJobRecord> {
    await this.coreQuery(
      `INSERT INTO core_scheduled_jobs
       (id, workspace_id, plugin_id, job_key, schedule_kind, cron_expr, interval_ms, next_run_at, payload_json, status, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active', NOW())
       ON CONFLICT (workspace_id, plugin_id, job_key) DO UPDATE SET
         schedule_kind = EXCLUDED.schedule_kind,
         cron_expr = EXCLUDED.cron_expr,
         interval_ms = EXCLUDED.interval_ms,
         next_run_at = EXCLUDED.next_run_at,
         payload_json = EXCLUDED.payload_json,
         status = 'active',
         last_error = NULL,
         updated_at = NOW()`,
      [
        input.id,
        input.workspaceId,
        input.pluginId,
        input.jobKey,
        input.scheduleKind,
        input.cronExpr,
        input.intervalMs,
        input.nextRunAt,
        JSON.stringify(input.payload),
      ]
    );
    const rows = await this.coreQuery<Parameters<KernelDatabase['mapScheduledJob']>[0]>(
      `SELECT * FROM core_scheduled_jobs WHERE workspace_id = $1 AND plugin_id = $2 AND job_key = $3 LIMIT 1`,
      [input.workspaceId, input.pluginId, input.jobKey]
    );
    return this.mapScheduledJob(rows[0]!);
  }

  async deleteScheduledJob(workspaceId: string, pluginId: string, jobKey: string): Promise<boolean> {
    const rows = await this.coreQuery<{ id: string }>(
      `DELETE FROM core_scheduled_jobs WHERE workspace_id = $1 AND plugin_id = $2 AND job_key = $3 RETURNING id`,
      [workspaceId, pluginId, jobKey]
    );
    return rows.length > 0;
  }

  async listScheduledJobs(workspaceId: string, pluginId?: string): Promise<ScheduledJobRecord[]> {
    const params: unknown[] = [workspaceId];
    let sql = `SELECT * FROM core_scheduled_jobs WHERE workspace_id = $1`;
    if (pluginId) {
      params.push(pluginId);
      sql += ` AND plugin_id = $2`;
    }
    sql += ` ORDER BY updated_at DESC LIMIT 200`;
    const rows = await this.coreQuery<Parameters<KernelDatabase['mapScheduledJob']>[0]>(sql, params);
    return rows.map((r) => this.mapScheduledJob(r));
  }

  async listDueScheduledJobs(nowIso: string): Promise<ScheduledJobRecord[]> {
    const rows = await this.coreQuery<Parameters<KernelDatabase['mapScheduledJob']>[0]>(
      `SELECT * FROM core_scheduled_jobs
       WHERE status = 'active' AND next_run_at IS NOT NULL AND next_run_at <= $1
       ORDER BY next_run_at ASC LIMIT 50`,
      [nowIso]
    );
    return rows.map((r) => this.mapScheduledJob(r));
  }

  async recordScheduledJobRun(input: {
    id: string;
    status: ScheduledJobRecord['status'];
    nextRunAt: string | null;
    lastRunAt: string;
    lastError: string | null;
  }): Promise<void> {
    await this.coreQuery(
      `UPDATE core_scheduled_jobs
       SET status = $1,
           next_run_at = $2,
           last_run_at = $3,
           last_error = $4,
           run_count = run_count + 1,
           updated_at = NOW()
       WHERE id = $5`,
      [input.status, input.nextRunAt, input.lastRunAt, input.lastError, input.id]
    );
  }

  async close(): Promise<void> {
    await this.backend.close();
  }
}
