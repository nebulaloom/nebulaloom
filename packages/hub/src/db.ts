import { mkdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { generateSigningKeyPair, type SigningKeyPair } from '@nebulaloom/security';

export class HubDatabase {
  private readonly pg: PGlite;
  private closed = false;

  constructor(dataDir?: string) {
    if (dataDir && !dataDir.startsWith('memory://') && !dataDir.startsWith('idb://')) {
      mkdirSync(dataDir, { recursive: true });
    }
    this.pg = dataDir ? new PGlite(dataDir) : new PGlite();
  }

  async init(): Promise<void> {
    await this.pg.waitReady;
    await this.pg.exec(`
      CREATE TABLE IF NOT EXISTS hub_keypair (
        id TEXT PRIMARY KEY,
        public_key_pem TEXT NOT NULL,
        private_key_pem TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS hub_developers (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        email TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        api_token_hash TEXT NOT NULL UNIQUE,
        verified BOOLEAN NOT NULL DEFAULT FALSE,
        balance_cents INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS hub_orgs (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        access_token_hash TEXT NOT NULL UNIQUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS hub_org_members (
        org_id TEXT NOT NULL,
        developer_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'owner',
        PRIMARY KEY (org_id, developer_id)
      );

      CREATE TABLE IF NOT EXISTS hub_plugins (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        category TEXT NOT NULL,
        visibility TEXT NOT NULL,
        publisher_id TEXT NOT NULL,
        publisher_name TEXT NOT NULL,
        org_id TEXT,
        latest_version TEXT NOT NULL,
        price_cents INTEGER NOT NULL DEFAULT 0,
        currency TEXT NOT NULL DEFAULT 'CNY',
        downloads INTEGER NOT NULL DEFAULT 0,
        verified_publisher BOOLEAN NOT NULL DEFAULT FALSE,
        security_score INTEGER NOT NULL DEFAULT 100,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS hub_releases (
        id TEXT PRIMARY KEY,
        plugin_id TEXT NOT NULL,
        version TEXT NOT NULL,
        source_code TEXT NOT NULL,
        manifest_json TEXT NOT NULL,
        bundle_sha256 TEXT NOT NULL,
        signed_envelope_json TEXT NOT NULL,
        security_score INTEGER NOT NULL,
        scan_report_json TEXT NOT NULL,
        release_notes TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (plugin_id, version)
      );

      CREATE TABLE IF NOT EXISTS hub_orders (
        id TEXT PRIMARY KEY,
        plugin_id TEXT NOT NULL,
        buyer_developer_id TEXT NOT NULL,
        buyer_org_id TEXT NOT NULL,
        instance_fingerprint TEXT,
        amount_cents INTEGER NOT NULL,
        developer_payout_cents INTEGER NOT NULL,
        platform_fee_cents INTEGER NOT NULL,
        plan TEXT NOT NULL,
        max_seats INTEGER NOT NULL,
        license_id TEXT NOT NULL,
        license_token TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
  }

  async query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ): Promise<T[]> {
    const res = await this.pg.query<T>(sql, params);
    return res.rows;
  }

  async getOrCreateHubKeyPair(provided?: SigningKeyPair): Promise<SigningKeyPair> {
    const rows = await this.query<{ public_key_pem: string; private_key_pem: string }>(
      'SELECT public_key_pem, private_key_pem FROM hub_keypair WHERE id = $1',
      ['primary']
    );
    if (rows[0]) {
      return {
        publicKeyPem: rows[0].public_key_pem,
        privateKeyPem: rows[0].private_key_pem,
      };
    }
    const pair = provided ?? generateSigningKeyPair();
    await this.query(
      'INSERT INTO hub_keypair (id, public_key_pem, private_key_pem) VALUES ($1, $2, $3)',
      ['primary', pair.publicKeyPem, pair.privateKeyPem]
    );
    return pair;
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      await this.pg.close();
    }
  }
}
