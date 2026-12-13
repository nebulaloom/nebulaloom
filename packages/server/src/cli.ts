#!/usr/bin/env node
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DB_STORAGE_DRIVER,
  ExternalPostgresSqlBackend,
  LocalFsStorageDriver,
  S3CompatibleStorageDriver,
  type SqlBackend,
  type StorageBackendDriver,
} from '@nebulaloom/kernel';
import { createNebulaLoomServer } from './app.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

async function createOptionalPostgresBackend(dbUrl?: string): Promise<SqlBackend | undefined> {
  if (!dbUrl) return undefined;
  try {
    // Dynamically load `pg` only when external PostgreSQL cluster URL is configured
    const modName = 'pg';
    const pgMod = (await import(modName)) as {
      Pool: new (opts: { connectionString: string }) => ConstructorParameters<
        typeof ExternalPostgresSqlBackend
      >[0];
    };
    const pool = new pgMod.Pool({ connectionString: dbUrl });
    return new ExternalPostgresSqlBackend(pool, {
      enforceRoleIsolation: process.env.NEBULALOOM_PG_ROLE_ISOLATION !== 'false',
    });
  } catch (err) {
    throw new Error(
      `NEBULALOOM_DB_URL is set, but failed to initialize external PostgreSQL driver ("pg"): ${
        err instanceof Error ? err.message : String(err)
      }. Install with: pnpm add pg`
    );
  }
}

function resolveStorageDriverFromEnv(dataDir: string): StorageBackendDriver {
  const mode = (process.env.NEBULALOOM_STORAGE_DRIVER ?? 'auto').toLowerCase();
  const s3Endpoint = process.env.NEBULALOOM_S3_ENDPOINT?.trim();
  const s3Bucket = process.env.NEBULALOOM_S3_BUCKET?.trim();
  const s3AccessKey = process.env.NEBULALOOM_S3_ACCESS_KEY?.trim();
  const s3SecretKey = process.env.NEBULALOOM_S3_SECRET_KEY?.trim();

  if (mode === 's3' || (mode === 'auto' && s3Endpoint && s3Bucket && s3AccessKey && s3SecretKey)) {
    if (!s3Endpoint || !s3Bucket || !s3AccessKey || !s3SecretKey) {
      throw new Error(
        'NEBULALOOM_STORAGE_DRIVER=s3 requires NEBULALOOM_S3_ENDPOINT, NEBULALOOM_S3_BUCKET, NEBULALOOM_S3_ACCESS_KEY, and NEBULALOOM_S3_SECRET_KEY'
      );
    }
    const styleRaw = (process.env.NEBULALOOM_S3_ADDRESSING_STYLE ?? 'auto').trim().toLowerCase();
    const addressingStyle: 'auto' | 'path' | 'virtual-host' =
      styleRaw === 'path' || styleRaw === 'virtual-host' ? styleRaw : 'auto';
    return new S3CompatibleStorageDriver({
      endpoint: s3Endpoint,
      bucket: s3Bucket,
      region: process.env.NEBULALOOM_S3_REGION?.trim() || 'us-east-1',
      accessKeyId: s3AccessKey,
      secretAccessKey: s3SecretKey,
      keyPrefix: process.env.NEBULALOOM_S3_PREFIX?.trim() || 'nebulaloom',
      addressingStyle,
      publicEndpoint: process.env.NEBULALOOM_S3_PUBLIC_ENDPOINT?.trim() || undefined,
    });
  }

  if (mode === 'db') {
    return DB_STORAGE_DRIVER;
  }

  const defaultBlobDir =
    basename(resolve(dataDir)) === 'pgdata'
      ? resolve(dataDir, '../blobs')
      : resolve(dataDir, 'blobs');
  const blobDir = process.env.NEBULALOOM_BLOB_DIR?.trim() || defaultBlobDir;
  return new LocalFsStorageDriver(blobDir);
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const safeMode = args.has('--safe-mode') || process.env.NEBULALOOM_SAFE_MODE === 'true';
  const host = process.env.NEBULALOOM_HOST ?? '127.0.0.1';
  const port = Number(process.env.NEBULALOOM_PORT ?? 3100);
  const dataDir =
    process.env.NEBULALOOM_DATA_DIR ??
    resolve(__dirname, '../../../.nebulaloom-data/pgdata');
  const webDistDir = resolve(__dirname, '../../../apps/web/dist');
  const autoEnableRaw = process.env.NEBULALOOM_AUTO_ENABLE_PLUGINS;
  const autoEnablePlugins = autoEnableRaw
    ? autoEnableRaw.split(',').map((s) => s.trim()).filter(Boolean)
    : undefined;
  const maxBlobMb = Number(process.env.NEBULALOOM_MAX_BLOB_MB ?? '');
  const maxBlobBytes =
    Number.isFinite(maxBlobMb) && maxBlobMb > 0 ? Math.floor(maxBlobMb * 1024 * 1024) : undefined;

  const dbBackend = await createOptionalPostgresBackend(process.env.NEBULALOOM_DB_URL);
  const storageDriver = resolveStorageDriverFromEnv(dataDir);

  const corsOriginsRaw = process.env.NEBULALOOM_CORS_ORIGINS;
  const corsOrigins = corsOriginsRaw
    ? corsOriginsRaw.split(',').map((s) => s.trim()).filter(Boolean)
    : undefined;

  const bundle = await createNebulaLoomServer({
    dataDir,
    dbBackend,
    storageDriver,
    maxBlobBytes,
    redisUrl: process.env.NEBULALOOM_REDIS_URL,
    hubUrl: process.env.NEBULALOOM_HUB_URL,
    vaultMasterKey: process.env.NEBULALOOM_VAULT_MASTER_KEY,
    safeMode,
    useWorkerThreadsForUntrusted: process.env.NEBULALOOM_WORKER_SANDBOX !== 'false',
    webDistDir,
    autoEnablePlugins,
    corsOrigins,
    updateCdnBaseUrl: process.env.NEBULALOOM_UPDATE_CDN_BASE,
    clientUpdateDir: process.env.NEBULALOOM_CLIENT_UPDATE_DIR,
    upgradeQueueDir: process.env.NEBULALOOM_UPGRADE_QUEUE_DIR,
    opsDomain: process.env.NEBULALOOM_OPS_DOMAIN,
    opsStrictHost: /^(1|true|yes|on)$/i.test((process.env.NEBULALOOM_OPS_STRICT_HOST ?? '').trim()),
    enableLocalAdminSocket: true,
  });

  const running = await bundle.listen({
    host,
    port,
    bootstrapToken: process.env.NEBULALOOM_BOOTSTRAP_TOKEN,
    allowUnsafePublicNoAuth: process.env.NEBULALOOM_ALLOW_UNSAFE_PUBLIC === 'true',
  });

  console.log(`\n🚀 NebulaLoom Organization OS is running!`);
  console.log(`   WebUI & API : ${running.url}`);
  console.log(`   Auth Mode   : ${bundle.kernel.getIdentityProvider().mode}`);
  console.log(
    `   DB / Bus    : ${bundle.kernel.db.backend.driverName} / ${bundle.kernel.eventBus.driverName} (ephemeral: ${bundle.kernel.ephemeral.driverName})`
  );
  console.log(`   Storage     : ${bundle.kernel.storage.driverName}`);
  console.log(`   Sandbox     : ${bundle.kernel.useWorkerThreadsForUntrusted ? 'Worker Threads ENABLED' : 'vm (disabled)'}`);
  console.log(`   Safe Mode   : ${safeMode ? 'ENABLED' : 'off'}`);
  console.log(`   Instance ID : ${bundle.kernel.instanceFingerprint}`);
  console.log(`   Data Dir    : ${dataDir}\n`);

  const shutdown = async () => {
    console.log('\nShutting down NebulaLoom gracefully...');
    await running.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('❌ Failed to start NebulaLoom:', err instanceof Error ? err.message : err);
  process.exit(1);
});
