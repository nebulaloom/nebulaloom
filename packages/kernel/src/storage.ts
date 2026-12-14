import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Principal } from '@nebulaloom/protocol';
import { sha256Hex } from '@nebulaloom/security';
import type { KernelDatabase } from './db.js';

export interface StoredBlobMeta {
  id: string;
  workspaceId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  uploadedBy: string;
  createdAt: string;
  signedPath: string;
  storageBackend?: 'db' | 'local-fs' | 's3';
  accessScope?: 'workspace' | 'private';
}

export interface StoredBlobWithData extends StoredBlobMeta {
  data: Buffer;
}

export interface StorageBackendDriver {
  readonly driverName: 'db' | 'local-fs' | 's3';
  put(key: string, data: Buffer, mimeType: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  getRange?(key: string, start: number, end: number): Promise<Buffer | null>;
  delete?(key: string): Promise<void>;
  /** Real backend health probe (verifies disk R/W for local-fs or bucket reachability for S3) */
  checkHealth?(): Promise<{ ok: boolean; driver: string; detail?: string }>;
  /** Optional direct presigned GET URL for CDN / Edge offload (only when public S3/COS endpoint is configured) */
  getPresignedGetUrl?(key: string, expiresSec?: number): string | null;
}

/** Explicit marker driver to keep binary blobs inline in PostgreSQL (`core_storage_blobs.data_base64`). */
export const DB_STORAGE_DRIVER: StorageBackendDriver = {
  driverName: 'db',
  async put() {},
  async get() {
    return null;
  },
  async checkHealth() {
    return { ok: true, driver: 'db', detail: 'inline_pg_blobs' };
  },
};

const DEFAULT_MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MB default quota for chat media & office docs
const DEFAULT_SIGNED_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

interface BlobRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  data_base64: string;
  storage_backend?: string | null;
  storage_key?: string | null;
  access_scope?: string | null;
  uploaded_by: string;
  created_at: Date | string;
}

/**
 * Local Disk Storage Driver (Zero-Config Production Default for Self-Hosters).
 * Stores raw binary blobs on disk sharded by key prefix instead of bloating PostgreSQL with Base64,
 * and supports O(chunk) partial file reads for Range 206 video/audio streaming.
 */
export class LocalFsStorageDriver implements StorageBackendDriver {
  readonly driverName = 'local-fs' as const;
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = resolve(rootDir);
  }

  private resolveSafePath(key: string): string {
    const clean = key.replace(/[^a-zA-Z0-9._/-]/g, '_').replace(/^\/+/, '');
    const full = resolve(this.rootDir, clean);
    if (!full.startsWith(this.rootDir)) {
      throw new Error('Invalid storage key path');
    }
    return full;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const fullPath = this.resolveSafePath(key);
    await mkdir(dirname(fullPath), { recursive: true, mode: 0o700 });
    await writeFile(fullPath, data, { mode: 0o600 });
  }

  async get(key: string): Promise<Buffer | null> {
    const fullPath = this.resolveSafePath(key);
    try {
      return await readFile(fullPath);
    } catch {
      return null;
    }
  }

  async getRange(key: string, start: number, end: number): Promise<Buffer | null> {
    const fullPath = this.resolveSafePath(key);
    let fh: Awaited<ReturnType<typeof open>> | null = null;
    try {
      fh = await open(fullPath, 'r');
      const len = Math.max(0, end - start + 1);
      const buf = Buffer.allocUnsafe(len);
      const { bytesRead } = await fh.read(buf, 0, len, start);
      return buf.subarray(0, bytesRead);
    } catch {
      return null;
    } finally {
      await fh?.close().catch(() => {});
    }
  }

  async delete(key: string): Promise<void> {
    const fullPath = this.resolveSafePath(key);
    await unlink(fullPath).catch(() => {});
  }

  /** Verifies local blob directory exists and supports real write + read-back + delete */
  async checkHealth(): Promise<{ ok: boolean; driver: string; detail?: string }> {
    const probeFile = join(this.rootDir, `.nl-ready-probe-${randomUUID().slice(0, 8)}`);
    const marker = `ready:${Date.now()}`;
    try {
      await mkdir(this.rootDir, { recursive: true, mode: 0o700 });
      await writeFile(probeFile, marker, { mode: 0o600 });
      const readBack = await readFile(probeFile, 'utf8');
      await unlink(probeFile);
      if (readBack !== marker) {
        return { ok: false, driver: this.driverName, detail: 'probe_readback_mismatch' };
      }
      return { ok: true, driver: this.driverName, detail: 'rw_verified' };
    } catch (err) {
      await unlink(probeFile).catch(() => {});
      return {
        ok: false,
        driver: this.driverName,
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export interface S3StorageConfig {
  endpoint: string;
  bucket: string;
  region?: string;
  accessKeyId: string;
  secretAccessKey: string;
  keyPrefix?: string;
  /**
   * 'path' -> https://endpoint/bucket/key (SeaweedFS S3, MinIO, R2)
   * 'virtual-host' -> https://bucket.endpoint/key (Tencent COS, Aliyun OSS, AWS S3)
   * 'auto' (default) -> virtual-host for *.myqcloud.com / *.aliyuncs.com / *.amazonaws.com, else path
   */
  addressingStyle?: 'auto' | 'path' | 'virtual-host';
  /** Optional public/CDN S3 endpoint for direct 302 presigned GET redirects (offloads app egress) */
  publicEndpoint?: string;
  fetchFn?: typeof fetch;
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256BufferHex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function encodeS3Path(path: string): string {
  return path
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

/**
 * Zero-dependency S3-Compatible Storage Driver using native AWS Signature Version 4.
 * Works out-of-the-box with AWS S3, MinIO, SeaweedFS S3, Cloudflare R2, Aliyun OSS, and Tencent COS.
 */
export class S3CompatibleStorageDriver implements StorageBackendDriver {
  readonly driverName = 's3' as const;
  private readonly endpointUrl: URL;
  private readonly bucket: string;
  private readonly region: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly keyPrefix: string;
  private readonly addressingStyle: 'path' | 'virtual-host';
  private readonly publicEndpointUrl: URL | null;
  private readonly fetchFn: typeof fetch;
  private bucketEnsured = false;

  constructor(config: S3StorageConfig) {
    this.endpointUrl = new URL(config.endpoint.replace(/\/+$/, ''));
    this.publicEndpointUrl = config.publicEndpoint?.trim()
      ? new URL(config.publicEndpoint.trim().replace(/\/+$/, ''))
      : null;
    this.bucket = config.bucket.trim();
    this.region = config.region?.trim() || 'us-east-1';
    this.accessKeyId = config.accessKeyId.trim();
    this.secretAccessKey = config.secretAccessKey.trim();
    const rawPrefix = (config.keyPrefix ?? 'nebulaloom/').trim().replace(/^\/+/, '').replace(/\/+$/, '');
    this.keyPrefix = rawPrefix ? `${rawPrefix}/` : '';
    const requestedStyle = config.addressingStyle ?? 'auto';
    if (requestedStyle === 'path' || requestedStyle === 'virtual-host') {
      this.addressingStyle = requestedStyle;
    } else {
      const h = this.endpointUrl.hostname.toLowerCase();
      this.addressingStyle =
        h.endsWith('.myqcloud.com') || h.endsWith('.aliyuncs.com') || h.endsWith('.amazonaws.com')
          ? 'virtual-host'
          : 'path';
    }
    this.fetchFn = config.fetchFn ?? fetch;
  }

  private resolveTarget(
    key?: string,
    baseEndpoint: URL = this.endpointUrl
  ): { url: string; canonicalUri: string; host: string } {
    const cleanKey = key !== undefined ? `${this.keyPrefix}${key.replace(/^\/+/, '')}` : '';
    if (this.addressingStyle === 'virtual-host') {
      const alreadyPrefixed = baseEndpoint.hostname
        .toLowerCase()
        .startsWith(`${this.bucket.toLowerCase()}.`);
      const targetHostname = alreadyPrefixed
        ? baseEndpoint.hostname
        : `${this.bucket}.${baseEndpoint.hostname}`;
      const portPart = baseEndpoint.port ? `:${baseEndpoint.port}` : '';
      const host = `${targetHostname}${portPart}`;
      const canonicalUri = cleanKey ? `/${encodeS3Path(cleanKey)}` : '/';
      return {
        url: `${baseEndpoint.protocol}//${host}${canonicalUri}`,
        canonicalUri,
        host,
      };
    }
    const canonicalUri = cleanKey
      ? `/${encodeS3Path(this.bucket)}/${encodeS3Path(cleanKey)}`
      : `/${encodeS3Path(this.bucket)}`;
    return {
      url: `${baseEndpoint.origin}${canonicalUri}`,
      canonicalUri,
      host: baseEndpoint.host,
    };
  }

  private signUrl(
    method: 'GET' | 'PUT' | 'DELETE',
    target: { url: string; canonicalUri: string; host: string },
    payload: Buffer | string = '',
    extraHeaders: Record<string, string> = {},
    now = new Date()
  ): { url: string; headers: Record<string, string> } {
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = sha256BufferHex(payload);

    const headersLower: Record<string, string> = {
      host: target.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    for (const [k, v] of Object.entries(extraHeaders)) {
      headersLower[k.toLowerCase()] = v.trim();
    }

    const sortedKeys = Object.keys(headersLower).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${headersLower[k]}\n`).join('');
    const signedHeaders = sortedKeys.join(';');
    const canonicalRequest = [
      method,
      target.canonicalUri,
      '',
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const credentialScope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256BufferHex(canonicalRequest),
    ].join('\n');

    const kDate = hmacSha256(`AWS4${this.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.region);
    const kService = hmacSha256(kRegion, 's3');
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

    const authHeader = `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    const finalHeaders: Record<string, string> = {
      ...extraHeaders,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: authHeader,
    };
    return { url: target.url, headers: finalHeaders };
  }

  buildSignedRequest(
    method: 'GET' | 'PUT' | 'DELETE',
    key: string,
    payload: Buffer | string = '',
    extraHeaders: Record<string, string> = {},
    now = new Date()
  ): { url: string; headers: Record<string, string> } {
    return this.signUrl(method, this.resolveTarget(key), payload, extraHeaders, now);
  }

  async ensureBucket(): Promise<void> {
    if (this.bucketEnsured) return;
    const req = this.signUrl('PUT', this.resolveTarget(undefined), '');
    const res = await this.fetchFn(req.url, { method: 'PUT', headers: req.headers });
    if (res.ok || res.status === 409) {
      this.bucketEnsured = true;
    }
  }

  async put(key: string, data: Buffer, mimeType: string): Promise<void> {
    const attempt = async () => {
      const req = this.buildSignedRequest('PUT', key, data, {
        'Content-Type': mimeType || 'application/octet-stream',
      });
      return this.fetchFn(req.url, {
        method: 'PUT',
        headers: req.headers,
        body: new Uint8Array(data),
      });
    };
    let res = await attempt();
    if (res.status === 404 && !this.bucketEnsured) {
      await this.ensureBucket().catch(() => {});
      res = await attempt();
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`S3 PUT failed (${res.status}): ${txt.slice(0, 200)}`);
    }
    this.bucketEnsured = true;
  }

  async get(key: string): Promise<Buffer | null> {
    const req = this.buildSignedRequest('GET', key);
    const res = await this.fetchFn(req.url, { method: 'GET', headers: req.headers });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`S3 GET failed (${res.status})`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  async getRange(key: string, start: number, end: number): Promise<Buffer | null> {
    const req = this.buildSignedRequest('GET', key, '', {
      Range: `bytes=${start}-${end}`,
    });
    const res = await this.fetchFn(req.url, { method: 'GET', headers: req.headers });
    if (res.status === 404) return null;
    if (!res.ok && res.status !== 206) {
      throw new Error(`S3 GET Range failed (${res.status})`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    const req = this.buildSignedRequest('DELETE', key);
    await this.fetchFn(req.url, { method: 'DELETE', headers: req.headers }).catch(() => {});
  }

  async checkHealth(): Promise<{ ok: boolean; driver: string; detail?: string }> {
    try {
      const target = this.resolveTarget();
      const { headers } = this.signUrl('GET', target, '');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      try {
        const res = await this.fetchFn(target.url, {
          method: 'GET',
          headers,
          signal: controller.signal,
        });
        if (!res.ok) {
          return { ok: false, driver: this.driverName, detail: `s3_status_${res.status}` };
        }
        return { ok: true, driver: this.driverName, detail: `s3_status_${res.status}` };
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      return {
        ok: false,
        driver: this.driverName,
        detail: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Generates an AWS SigV4 query-string presigned GET URL for direct Edge/COS/R2 offload. */
  buildPresignedGetUrl(
    key: string,
    expiresSec = 300,
    baseEndpoint: URL | null = this.publicEndpointUrl,
    now = new Date()
  ): string | null {
    if (!baseEndpoint) return null;
    const ttl = Math.max(30, Math.min(3600, Math.floor(expiresSec)));
    const target = this.resolveTarget(key, baseEndpoint);
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const credentialScope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const params: Array<[string, string]> = [
      ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
      ['X-Amz-Credential', `${this.accessKeyId}/${credentialScope}`],
      ['X-Amz-Date', amzDate],
      ['X-Amz-Expires', String(ttl)],
      ['X-Amz-SignedHeaders', 'host'],
    ];
    const canonicalQuery = params
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');
    const canonicalRequest = [
      'GET',
      target.canonicalUri,
      canonicalQuery,
      `host:${target.host}\n`,
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256BufferHex(canonicalRequest),
    ].join('\n');
    const kDate = hmacSha256(`AWS4${this.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.region);
    const kService = hmacSha256(kRegion, 's3');
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');
    return `${target.url}?${canonicalQuery}&X-Amz-Signature=${signature}`;
  }

  getPresignedGetUrl(key: string, expiresSec = 300): string | null {
    return this.buildPresignedGetUrl(key, expiresSec, this.publicEndpointUrl);
  }
}

/**
 * RFC-001 Unified Object Storage SPI (`cap:storage/v1`).
 * Supports pluggable backends:
 *  - `local-fs` (zero-config self-hosted disk default — zero Base64 DB bloat!)
 *  - `s3`       (AWS S3 / MinIO / SeaweedFS / R2 / OSS / COS via native SigV4)
 *  - `db`       (in-memory / ephemeral test fallback; transparently reads legacy rows)
 */
export interface WorkspaceStorageUsage {
  workspaceId: string;
  usedBytes: number;
  fileCount: number;
  limitBytes: number;
  remainingBytes: number | null;
}

export class BlobStorageService {
  private readonly maxFileBytes: number;
  private readonly maxWorkspaceStorageBytes: number;
  private readonly driver?: StorageBackendDriver;

  constructor(
    private readonly db: KernelDatabase,
    private readonly signingSecret: string,
    options?: {
      maxFileBytes?: number;
      maxWorkspaceStorageBytes?: number;
      driver?: StorageBackendDriver;
    }
  ) {
    this.maxFileBytes = options?.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    const envQuotaMb = Number.parseInt(process.env.NEBULALOOM_MAX_WORKSPACE_STORAGE_MB ?? '0', 10);
    const defaultWsQuota =
      Number.isFinite(envQuotaMb) && envQuotaMb > 0 ? envQuotaMb * 1024 * 1024 : 0;
    this.maxWorkspaceStorageBytes = options?.maxWorkspaceStorageBytes ?? defaultWsQuota;
    this.driver = options?.driver;
  }

  get workspaceQuotaBytes(): number {
    return this.maxWorkspaceStorageBytes;
  }

  get maxFileSizeBytes(): number {
    return this.maxFileBytes;
  }

  /** Real storage readiness probe: verifies blob catalog DB table AND underlying fs/S3 backend */
  async checkHealth(): Promise<{ ok: boolean; driver: string; detail?: string }> {
    try {
      await this.db.coreQuery('SELECT 1 FROM core_storage_blobs LIMIT 1');
    } catch (err) {
      return {
        ok: false,
        driver: this.driverName,
        detail: `blob_catalog_error: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (this.driver?.checkHealth) {
      return this.driver.checkHealth();
    }
    return { ok: true, driver: this.driverName, detail: 'catalog_verified' };
  }

  async getEffectiveWorkspaceLimitBytes(
    workspaceId: string
  ): Promise<{ limitBytes: number; overrideMb: number | null }> {
    const rows = await this.db.coreQuery<{ max_storage_mb: number | null }>(
      `SELECT max_storage_mb FROM core_workspace_quotas WHERE workspace_id = $1`,
      [workspaceId]
    );
    const raw = rows[0]?.max_storage_mb;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      return { limitBytes: Math.floor(raw * 1024 * 1024), overrideMb: Math.floor(raw) };
    }
    return { limitBytes: this.maxWorkspaceStorageBytes, overrideMb: null };
  }

  async setWorkspaceStorageQuotaMb(
    workspaceId: string,
    maxStorageMb: number | null,
    updatedBy: string
  ): Promise<{ workspaceId: string; maxStorageMbOverride: number | null; effectiveLimitBytes: number }> {
    const normalized =
      typeof maxStorageMb === 'number' && Number.isFinite(maxStorageMb) && maxStorageMb > 0
        ? Math.min(1024 * 1024, Math.floor(maxStorageMb))
        : null;
    if (normalized === null) {
      await this.db.coreQuery(`DELETE FROM core_workspace_quotas WHERE workspace_id = $1`, [
        workspaceId,
      ]);
    } else {
      await this.db.coreQuery(
        `INSERT INTO core_workspace_quotas (workspace_id, max_storage_mb, updated_by, updated_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (workspace_id) DO UPDATE SET
           max_storage_mb = EXCLUDED.max_storage_mb,
           updated_by = EXCLUDED.updated_by,
           updated_at = NOW()`,
        [workspaceId, normalized, updatedBy]
      );
    }
    const eff = await this.getEffectiveWorkspaceLimitBytes(workspaceId);
    return {
      workspaceId,
      maxStorageMbOverride: eff.overrideMb,
      effectiveLimitBytes: eff.limitBytes,
    };
  }

  /**
   * Zero-content aggregate storage summary across workspaces for Platform Ops Console.
   * NEVER reads filenames, storage keys, or binary payloads.
   */
  async getAllWorkspacesStorageSummary(): Promise<{
    totalBytes: number;
    totalFiles: number;
    byWorkspace: Map<string, { usedBytes: number; fileCount: number }>;
    overridesMb: Map<string, number | null>;
  }> {
    const [usageRows, quotaRows] = await Promise.all([
      this.db.coreQuery<{
        workspace_id: string;
        used_bytes: string | number;
        file_count: string | number;
      }>(
        `SELECT workspace_id,
                COALESCE(SUM(size_bytes), 0)::bigint AS used_bytes,
                COUNT(*)::int AS file_count
         FROM core_storage_blobs
         GROUP BY workspace_id`
      ),
      this.db.coreQuery<{ workspace_id: string; max_storage_mb: number | null }>(
        `SELECT workspace_id, max_storage_mb FROM core_workspace_quotas`
      ),
    ]);
    let totalBytes = 0;
    let totalFiles = 0;
    const byWorkspace = new Map<string, { usedBytes: number; fileCount: number }>();
    for (const r of usageRows) {
      const usedBytes = Number(r.used_bytes ?? 0);
      const fileCount = Number(r.file_count ?? 0);
      totalBytes += usedBytes;
      totalFiles += fileCount;
      byWorkspace.set(r.workspace_id, { usedBytes, fileCount });
    }
    const overridesMb = new Map<string, number | null>();
    for (const q of quotaRows) {
      overridesMb.set(
        q.workspace_id,
        typeof q.max_storage_mb === 'number' && q.max_storage_mb > 0 ? q.max_storage_mb : null
      );
    }
    return { totalBytes, totalFiles, byWorkspace, overridesMb };
  }

  async getWorkspaceStorageUsage(workspaceId: string): Promise<WorkspaceStorageUsage> {
    const [rows, eff] = await Promise.all([
      this.db.coreQuery<{ used_bytes: string | number; file_count: string | number }>(
        `SELECT COALESCE(SUM(size_bytes), 0)::bigint AS used_bytes, COUNT(*)::int AS file_count
         FROM core_storage_blobs WHERE workspace_id = $1`,
        [workspaceId]
      ),
      this.getEffectiveWorkspaceLimitBytes(workspaceId),
    ]);
    const usedBytes = Number(rows[0]?.used_bytes ?? 0);
    const fileCount = Number(rows[0]?.file_count ?? 0);
    const limitBytes = eff.limitBytes;
    return {
      workspaceId,
      usedBytes,
      fileCount,
      limitBytes,
      remainingBytes: limitBytes > 0 ? Math.max(0, limitBytes - usedBytes) : null,
    };
  }

  get driverName(): 'db' | 'local-fs' | 's3' {
    return this.driver?.driverName ?? 'db';
  }

  private sanitizeFilename(raw: string): string {
    const cleaned = raw
      .replace(/[/\\]/g, '_')
      .replace(/[^a-zA-Z0-9._\u4e00-\u9fa5 -]/g, '')
      .trim();
    return cleaned.slice(0, 120) || 'attachment.bin';
  }

  signDownloadToken(blobId: string, expiresAtMs = Date.now() + DEFAULT_SIGNED_TTL_MS): string {
    const exp = String(Math.floor(expiresAtMs));
    const sig = createHmac('sha256', this.signingSecret)
      .update(`${blobId}.${exp}`)
      .digest('base64url');
    return `${exp}.${sig}`;
  }

  verifyDownloadToken(blobId: string, token: string, nowMs = Date.now()): boolean {
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const exp = Number(parts[0]);
    const sig = parts[1]!;
    if (!Number.isFinite(exp) || exp <= nowMs) return false;
    const expected = createHmac('sha256', this.signingSecret)
      .update(`${blobId}.${parts[0]}`)
      .digest('base64url');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  async putObject(input: {
    filename: string;
    mimeType?: string;
    data: Buffer;
    principal: Principal;
    accessScope?: 'workspace' | 'private';
  }): Promise<StoredBlobMeta> {
    if (input.data.length === 0) {
      throw new Error('Cannot store empty file');
    }
    if (input.data.length > this.maxFileBytes) {
      throw new Error(
        `File exceeds storage quota (${input.data.length} bytes > max ${this.maxFileBytes} bytes)`
      );
    }
    const usage = await this.getWorkspaceStorageUsage(input.principal.workspaceId);
    if (usage.limitBytes > 0 && usage.usedBytes + input.data.length > usage.limitBytes) {
      const usedMb = (usage.usedBytes / (1024 * 1024)).toFixed(1);
      const limitMb = (usage.limitBytes / (1024 * 1024)).toFixed(1);
      const err = new Error(
        `当前组织存储空间已达配额上限（已用 ${usedMb} MB / 上限 ${limitMb} MB），请清理旧文件或联系管理员扩容`
      );
      err.name = 'QuotaExceededError';
      throw err;
    }

    const id = `blob_${randomUUID().slice(0, 12)}`;
    const filename = this.sanitizeFilename(input.filename);
    const mimeType = input.mimeType?.trim() || 'application/octet-stream';
    const digest = sha256Hex(input.data);

    let storageBackend: 'db' | 'local-fs' | 's3' = 'db';
    let storageKey: string | null = null;
    let dataBase64 = '';

    if (this.driver && this.driver.driverName !== 'db') {
      storageBackend = this.driver.driverName;
      storageKey = `${input.principal.workspaceId}/${digest.slice(0, 2)}/${id}`;
      await this.driver.put(storageKey, input.data, mimeType);
    } else {
      dataBase64 = input.data.toString('base64');
    }

    const accessScope = input.accessScope === 'private' ? 'private' : 'workspace';
    const rows = await this.db.coreQuery<BlobRow>(
      `INSERT INTO core_storage_blobs
       (id, workspace_id, filename, mime_type, size_bytes, sha256, data_base64, storage_backend, storage_key, access_scope, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING *`,
      [
        id,
        input.principal.workspaceId,
        filename,
        mimeType,
        input.data.length,
        digest,
        dataBase64,
        storageBackend,
        storageKey,
        accessScope,
        input.principal.id,
      ]
    );
    return this.toMeta(rows[0]!);
  }

  async getObjectMeta(blobId: string): Promise<StoredBlobMeta | null> {
    const rows = await this.db.coreQuery<BlobRow>(
      `SELECT id, workspace_id, filename, mime_type, size_bytes, sha256, storage_backend, storage_key, access_scope, uploaded_by, created_at
       FROM core_storage_blobs WHERE id = $1`,
      [blobId]
    );
    return rows[0] ? this.toMeta(rows[0]) : null;
  }

  async setAccessScope(blobId: string, scope: 'workspace' | 'private'): Promise<void> {
    await this.db.coreQuery(
      `UPDATE core_storage_blobs SET access_scope = $1 WHERE id = $2`,
      [scope === 'private' ? 'private' : 'workspace', blobId]
    );
  }

  async getDirectDownloadUrl(blobId: string, expiresSec = 300): Promise<string | null> {
    if (!this.driver?.getPresignedGetUrl) return null;
    const rows = await this.db.coreQuery<Pick<BlobRow, 'storage_backend' | 'storage_key'>>(
      `SELECT storage_backend, storage_key FROM core_storage_blobs WHERE id = $1`,
      [blobId]
    );
    const row = rows[0];
    if (!row || row.storage_backend !== 's3' || !row.storage_key) return null;
    return this.driver.getPresignedGetUrl(row.storage_key, expiresSec);
  }

  async getObject(blobId: string): Promise<StoredBlobWithData | null> {
    const rows = await this.db.coreQuery<BlobRow>(
      'SELECT * FROM core_storage_blobs WHERE id = $1',
      [blobId]
    );
    const row = rows[0];
    if (!row) return null;

    let data: Buffer | null = null;
    if (row.storage_key && row.storage_backend && row.storage_backend !== 'db' && this.driver) {
      data = await this.driver.get(row.storage_key);
    }
    if (!data && row.data_base64) {
      data = Buffer.from(row.data_base64, 'base64');
    }
    if (!data) return null;

    return {
      ...this.toMeta(row),
      data,
    };
  }

  async getObjectRange(
    blobId: string,
    start: number,
    end: number
  ): Promise<{ meta: StoredBlobMeta; chunk: Buffer } | null> {
    const rows = await this.db.coreQuery<BlobRow>(
      'SELECT * FROM core_storage_blobs WHERE id = $1',
      [blobId]
    );
    const row = rows[0];
    if (!row) return null;
    const meta = this.toMeta(row);

    if (
      row.storage_key &&
      row.storage_backend &&
      row.storage_backend !== 'db' &&
      this.driver?.getRange
    ) {
      const chunk = await this.driver.getRange(row.storage_key, start, end);
      if (chunk) return { meta, chunk };
    }

    const full = await this.getObject(blobId);
    if (!full) return null;
    return { meta, chunk: full.data.subarray(start, end + 1) };
  }

  async listObjects(
    workspaceId: string,
    limit = 50,
    uploadedBy?: string
  ): Promise<StoredBlobMeta[]> {
    const rows = uploadedBy
      ? await this.db.coreQuery<BlobRow>(
          `SELECT id, workspace_id, filename, mime_type, size_bytes, sha256, storage_backend, storage_key, uploaded_by, created_at
           FROM core_storage_blobs
           WHERE workspace_id = $1 AND uploaded_by = $2
           ORDER BY created_at DESC LIMIT $3`,
          [workspaceId, uploadedBy, limit]
        )
      : await this.db.coreQuery<BlobRow>(
          `SELECT id, workspace_id, filename, mime_type, size_bytes, sha256, storage_backend, storage_key, uploaded_by, created_at
           FROM core_storage_blobs WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT $2`,
          [workspaceId, limit]
        );
    return rows.map((r) => this.toMeta(r));
  }

  private toMeta(row: BlobRow): StoredBlobMeta {
    const token = this.signDownloadToken(row.id);
    const backend =
      row.storage_backend === 'local-fs' || row.storage_backend === 's3'
        ? row.storage_backend
        : 'db';
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      filename: row.filename,
      mimeType: row.mime_type,
      sizeBytes: Number(row.size_bytes),
      sha256: row.sha256,
      uploadedBy: row.uploaded_by,
      createdAt: typeof row.created_at === 'string' ? row.created_at : row.created_at.toISOString(),
      signedPath: `/api/storage/files/${encodeURIComponent(row.id)}?sig=${encodeURIComponent(token)}`,
      storageBackend: backend,
      accessScope: row.access_scope === 'private' ? 'private' : 'workspace',
    };
  }
}
