import { generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import type { PluginManifest } from '@nebulaloom/protocol';
import { canonicalJson, sha256Hex } from './crypto.js';

export interface SigningKeyPair {
  publicKeyPem: string;
  privateKeyPem: string;
}

export interface SignedPluginEnvelope {
  manifest: PluginManifest;
  bundleSha256: string;
  signerId: string;
  signedAt: string;
  signature: string;
}

export interface OfflineLicensePayload {
  licenseId: string;
  pluginId: string;
  orgId: string;
  instanceFingerprint?: string;
  plan: string;
  maxSeats: number;
  features: string[];
  issuedAt: string;
  expiresAt: string;
}

export interface LicenseVerificationResult {
  valid: boolean;
  status: 'valid' | 'invalid' | 'expired' | 'mismatch' | 'seat_exceeded';
  payload?: OfflineLicensePayload;
  reason?: string;
}

export function generateSigningKeyPair(): SigningKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return { publicKeyPem: publicKey, privateKeyPem: privateKey };
}

export function signPluginBundle(
  manifest: PluginManifest,
  bundleSha256: string,
  privateKeyPem: string,
  signerId: string
): SignedPluginEnvelope {
  const signedAt = new Date().toISOString();
  const payload = canonicalJson({ manifest, bundleSha256, signerId, signedAt });
  const sig = sign(null, Buffer.from(payload, 'utf8'), privateKeyPem).toString('base64url');
  return {
    manifest,
    bundleSha256,
    signerId,
    signedAt,
    signature: sig,
  };
}

export function verifyPluginBundle(
  envelope: SignedPluginEnvelope,
  trustedPublicKeyPem: string,
  actualBundleSha256?: string
): { valid: boolean; reason?: string } {
  if (actualBundleSha256 && envelope.bundleSha256 !== actualBundleSha256) {
    return { valid: false, reason: 'Bundle SHA-256 digest mismatch (possible tampering)' };
  }
  try {
    const payload = canonicalJson({
      manifest: envelope.manifest,
      bundleSha256: envelope.bundleSha256,
      signerId: envelope.signerId,
      signedAt: envelope.signedAt,
    });
    const ok = verify(
      null,
      Buffer.from(payload, 'utf8'),
      trustedPublicKeyPem,
      Buffer.from(envelope.signature, 'base64url')
    );
    return ok ? { valid: true } : { valid: false, reason: 'Invalid Ed25519 signature' };
  } catch (err) {
    return {
      valid: false,
      reason: `Signature verification error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function issueOfflineLicense(
  payload: OfflineLicensePayload,
  privateKeyPem: string
): string {
  const canonical = canonicalJson(payload);
  const payloadB64 = Buffer.from(canonical, 'utf8').toString('base64url');
  const sigB64 = sign(null, Buffer.from(payloadB64, 'utf8'), privateKeyPem).toString('base64url');
  return `OL1.${payloadB64}.${sigB64}`;
}

export function verifyOfflineLicense(
  token: string,
  trustedPublicKeyPem: string,
  context: {
    pluginId: string;
    instanceFingerprint?: string;
    currentSeats?: number;
    now?: Date;
  }
): LicenseVerificationResult {
  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'OL1') {
    return { valid: false, status: 'invalid', reason: 'Malformed license token format' };
  }
  const payloadB64 = parts[1]!;
  const sigB64 = parts[2]!;
  try {
    const ok = verify(
      null,
      Buffer.from(payloadB64, 'utf8'),
      trustedPublicKeyPem,
      Buffer.from(sigB64, 'base64url')
    );
    if (!ok) {
      return { valid: false, status: 'invalid', reason: 'Ed25519 signature verification failed' };
    }
    const payload = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as OfflineLicensePayload;

    if (payload.pluginId !== context.pluginId) {
      return {
        valid: false,
        status: 'mismatch',
        payload,
        reason: `License is issued for plugin "${payload.pluginId}", not "${context.pluginId}"`,
      };
    }

    if (
      payload.instanceFingerprint &&
      context.instanceFingerprint &&
      payload.instanceFingerprint !== context.instanceFingerprint
    ) {
      return {
        valid: false,
        status: 'mismatch',
        payload,
        reason: 'License instance fingerprint mismatch',
      };
    }

    const now = context.now ?? new Date();
    if (new Date(payload.expiresAt).getTime() <= now.getTime()) {
      return {
        valid: false,
        status: 'expired',
        payload,
        reason: `License expired at ${payload.expiresAt}`,
      };
    }

    if (
      typeof context.currentSeats === 'number' &&
      payload.maxSeats > 0 &&
      context.currentSeats > payload.maxSeats
    ) {
      return {
        valid: false,
        status: 'seat_exceeded',
        payload,
        reason: `Active seats (${context.currentSeats}) exceed licensed limit (${payload.maxSeats})`,
      };
    }

    return { valid: true, status: 'valid', payload };
  } catch (err) {
    return {
      valid: false,
      status: 'invalid',
      reason: `License parse/verify failure: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

// ==================== S2S HTTP Ed25519 Request Signing & Anti-Replay ====================

export interface HttpSignedHeaders {
  'x-nebulaloom-origin': string;
  'x-nebulaloom-timestamp': string;
  'x-nebulaloom-nonce': string;
  'x-nebulaloom-signature': string;
}

/**
 * Bounded TTL nonce tracker rejecting replayed S2S signed HTTP requests within the timestamp skew window.
 */
export class NonceReplayGuard {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly ttlMs = 10 * 60_000,
    private readonly maxEntries = 20_000
  ) {}

  checkAndRemember(origin: string, nonce: string, nowMs = Date.now()): boolean {
    const key = `${origin.toLowerCase()}:${nonce}`;
    const existing = this.seen.get(key);
    if (existing !== undefined && existing > nowMs) {
      return false;
    }
    if (this.seen.size >= this.maxEntries) {
      this.prune(nowMs);
      if (this.seen.size >= this.maxEntries) {
        const firstKey = this.seen.keys().next().value;
        if (firstKey !== undefined) this.seen.delete(firstKey);
      }
    }
    this.seen.set(key, nowMs + this.ttlMs);
    return true;
  }

  private prune(nowMs: number): void {
    for (const [k, expiresAt] of this.seen.entries()) {
      if (expiresAt <= nowMs) this.seen.delete(k);
    }
  }
}

function buildHttpSignaturePayload(input: {
  method: string;
  path: string;
  origin: string;
  timestamp: string;
  nonce: string;
  body: string | Buffer;
}): string {
  const method = input.method.trim().toUpperCase();
  const normalizedPath = input.path.startsWith('/') ? input.path : `/${input.path}`;
  const bodyStr = typeof input.body === 'string' ? input.body : input.body.toString('utf8');
  const bodyHash = sha256Hex(bodyStr);
  return `${method}\n${normalizedPath}\n${input.origin.trim().toLowerCase()}\n${input.timestamp}\n${input.nonce}\n${bodyHash}`;
}

export function signHttpRequest(input: {
  method: string;
  path: string;
  body?: string | Buffer;
  origin: string;
  privateKeyPem: string;
  timestampMs?: number;
  nonce?: string;
}): HttpSignedHeaders {
  const origin = input.origin.trim().toLowerCase();
  const timestamp = String(input.timestampMs ?? Date.now());
  const nonce = input.nonce ?? randomBytes(16).toString('hex');
  const payload = buildHttpSignaturePayload({
    method: input.method,
    path: input.path,
    origin,
    timestamp,
    nonce,
    body: input.body ?? '',
  });
  const signature = sign(null, Buffer.from(payload, 'utf8'), input.privateKeyPem).toString('base64url');
  return {
    'x-nebulaloom-origin': origin,
    'x-nebulaloom-timestamp': timestamp,
    'x-nebulaloom-nonce': nonce,
    'x-nebulaloom-signature': signature,
  };
}

export function verifyHttpRequestSignature(input: {
  method: string;
  path: string;
  body?: string | Buffer;
  headers: Record<string, string | string[] | undefined>;
  trustedPublicKeyPem: string;
  maxSkewMs?: number;
  nowMs?: number;
  nonceGuard?: NonceReplayGuard;
}): { valid: boolean; origin?: string; reason?: string } {
  const readHeader = (name: string): string => {
    for (const [k, v] of Object.entries(input.headers)) {
      if (k.toLowerCase() === name) {
        return Array.isArray(v) ? (v[0] ?? '').trim() : (v ?? '').trim();
      }
    }
    return '';
  };

  const origin = readHeader('x-nebulaloom-origin').toLowerCase();
  const timestamp = readHeader('x-nebulaloom-timestamp');
  const nonce = readHeader('x-nebulaloom-nonce');
  const signature = readHeader('x-nebulaloom-signature');

  if (!origin || !timestamp || !nonce || !signature) {
    return { valid: false, reason: 'Missing required X-NebulaLoom-* signature headers' };
  }
  if (nonce.length < 8 || nonce.length > 128) {
    return { valid: false, origin, reason: 'Invalid nonce length' };
  }

  const tsNum = Number(timestamp);
  const nowMs = input.nowMs ?? Date.now();
  const maxSkewMs = input.maxSkewMs ?? 5 * 60_000;
  if (!Number.isFinite(tsNum) || Math.abs(nowMs - tsNum) > maxSkewMs) {
    return { valid: false, origin, reason: 'Timestamp outside allowed skew window' };
  }

  const payload = buildHttpSignaturePayload({
    method: input.method,
    path: input.path,
    origin,
    timestamp,
    nonce,
    body: input.body ?? '',
  });

  try {
    const ok = verify(
      null,
      Buffer.from(payload, 'utf8'),
      input.trustedPublicKeyPem,
      Buffer.from(signature, 'base64url')
    );
    if (!ok) {
      return { valid: false, origin, reason: 'Invalid Ed25519 HTTP request signature' };
    }
  } catch (err) {
    return {
      valid: false,
      origin,
      reason: `HTTP signature verification error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (input.nonceGuard && !input.nonceGuard.checkAndRemember(origin, nonce, nowMs)) {
    return { valid: false, origin, reason: 'Replayed nonce detected' };
  }

  return { valid: true, origin };
}
