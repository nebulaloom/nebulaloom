import type { AuditLogEntry } from '@nebulaloom/protocol';
import type { PluginDatabase } from '@nebulaloom/sdk';
import type { EncryptedBlob, SecretVaultStore } from '@nebulaloom/security';
import { PGliteSqlBackend, type SqlBackend } from './db-backend.js';

const FORBIDDEN_CROSS_SCHEMA_PATTERNS: RegExp[] = [
  /\bcore_audit_logs\b/i,
  /\bcore_secrets\b/i,
  /\bcore_plugin_state\b/i,
  /\bcore_plugin_bundles\b/i,
  /\bcore_hub_config\b/i,
  /\bcore_model_configs\b/i,
  /\bcore_storage_blobs\b/i,
  /\bcore_realtime_events\b/i,
  /\bcore_push_devices\b/i,
  /\bcore_instance_identity\b/i,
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

      CREATE TABLE IF NOT EXISTS core_plugin_bundles (
        plugin_id TEXT PRIMARY KEY,
        origin TEXT NOT NULL,
        source_code TEXT NOT NULL,
        signed_envelope_json TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS core_hub_config (
        id TEXT PRIMARY KEY,
        hub_url TEXT NOT NULL,
        hub_public_key_pem TEXT,
        org_token_secret_ref TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS core_model_configs (
        id TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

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
        uploaded_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      ALTER TABLE core_storage_blobs ADD COLUMN IF NOT EXISTS storage_backend TEXT NOT NULL DEFAULT 'db';
      ALTER TABLE core_storage_blobs ADD COLUMN IF NOT EXISTS storage_key TEXT;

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
        public_key_pem TEXT NOT NULL,
        private_key_secret_ref TEXT NOT NULL,
        federation_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        allowlist_domains_json TEXT NOT NULL DEFAULT '[]',
        denylist_domains_json TEXT NOT NULL DEFAULT '[]',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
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

    const exec = async (sql: string): Promise<void> => {
      assertPluginSqlIsolated(sql, schemaName);
      await this.backend.execInSchema(schemaName, sql, roleName);
    };

    return { schemaName, query, exec };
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

  async savePluginBundle(bundle: {
    pluginId: string;
    origin: string;
    sourceCode: string;
    signedEnvelopeJson?: string;
  }): Promise<void> {
    await this.coreQuery(
      `INSERT INTO core_plugin_bundles (plugin_id, origin, source_code, signed_envelope_json, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (plugin_id) DO UPDATE SET
         origin = EXCLUDED.origin,
         source_code = EXCLUDED.source_code,
         signed_envelope_json = EXCLUDED.signed_envelope_json,
         updated_at = NOW()`,
      [bundle.pluginId, bundle.origin, bundle.sourceCode, bundle.signedEnvelopeJson ?? null]
    );
  }

  async loadPluginBundles(): Promise<
    Array<{
      pluginId: string;
      origin: string;
      sourceCode: string;
      signedEnvelopeJson?: string;
    }>
  > {
    const rows = await this.coreQuery<{
      plugin_id: string;
      origin: string;
      source_code: string;
      signed_envelope_json: string | null;
    }>('SELECT * FROM core_plugin_bundles ORDER BY updated_at ASC');
    return rows.map((r) => ({
      pluginId: r.plugin_id,
      origin: r.origin,
      sourceCode: r.source_code,
      signedEnvelopeJson: r.signed_envelope_json ?? undefined,
    }));
  }

  async loadInstanceIdentity(): Promise<{
    publicDomain: string;
    publicKeyPem: string;
    privateKeySecretRef: string;
    federationEnabled: boolean;
    allowlistDomains: string[];
    denylistDomains: string[];
    updatedAt: string;
  } | null> {
    const rows = await this.coreQuery<{
      public_domain: string;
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
    publicKeyPem: string;
    privateKeySecretRef: string;
    federationEnabled: boolean;
    allowlistDomains: string[];
    denylistDomains: string[];
  }): Promise<void> {
    await this.coreQuery(
      `INSERT INTO core_instance_identity
       (id, public_domain, public_key_pem, private_key_secret_ref, federation_enabled, allowlist_domains_json, denylist_domains_json, updated_at)
       VALUES ('default', $1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (id) DO UPDATE SET
         public_domain = EXCLUDED.public_domain,
         public_key_pem = EXCLUDED.public_key_pem,
         private_key_secret_ref = EXCLUDED.private_key_secret_ref,
         federation_enabled = EXCLUDED.federation_enabled,
         allowlist_domains_json = EXCLUDED.allowlist_domains_json,
         denylist_domains_json = EXCLUDED.denylist_domains_json,
         updated_at = NOW()`,
      [
        input.publicDomain,
        input.publicKeyPem,
        input.privateKeySecretRef,
        input.federationEnabled,
        JSON.stringify(input.allowlistDomains),
        JSON.stringify(input.denylistDomains),
      ]
    );
  }

  async close(): Promise<void> {
    await this.backend.close();
  }
}
