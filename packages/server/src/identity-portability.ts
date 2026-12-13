import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import type { Context, Hono } from 'hono';
import type { ContactsCapabilityV1, Principal } from '@nebulaloom/protocol';
import type { NebulaLoomKernel } from '@nebulaloom/kernel';
import type { FederationS2sHandle } from './federation-connect.js';

export interface IdentityPortabilityDeps {
  kernel: NebulaLoomKernel;
  federationS2s: FederationS2sHandle;
  requirePrincipal: (
    c: Context,
    opts?: { allowMustChangePassword?: boolean }
  ) => Promise<Principal>;
  handleError: (c: Context, err: unknown) => Response;
}

interface RecoveryKeyRow extends Record<string, unknown> {
  user_id: string;
  public_key_pem: string;
  fingerprint: string;
  created_at: string | Date;
  rotated_at: string | Date;
}

interface IdentityLinkRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  linked_handle: string;
  linked_domain: string;
  linked_display_name: string;
  linked_recovery_fingerprint: string;
  proof_type: string;
  status: string;
  verified_at: string | Date;
}

interface LinkChallengeRow extends Record<string, unknown> {
  code: string;
  issuer_user_id: string;
  issuer_username: string;
  issuer_display_name: string;
  issuer_domain: string;
  issuer_recovery_fingerprint: string;
  expires_at: string | Date;
  used: boolean;
  created_at: string | Date;
}

interface MigrationNoticeRow extends Record<string, unknown> {
  id: string;
  recipient_user_id: string;
  old_handle: string;
  old_domain: string;
  new_handle: string;
  new_domain: string;
  new_display_name: string;
  recovery_fingerprint: string;
  reason: string;
  note: string;
  signature_verified: boolean;
  status: string;
  created_at: string | Date;
  resolved_at: string | Date | null;
}

export interface PortableContactEntry {
  peerHandle: string;
  peerDomain: string;
  peerDisplayName: string;
  remark: string;
}

export interface PersonalPortabilityBundlePayload {
  schema: 'nebulaloom-personal-portability/v1';
  exportedAt: string;
  sourceHandle: string;
  sourceDomain: string;
  displayName: string;
  recoveryPublicKeyPem: string;
  recoveryFingerprint: string;
  linkedAccounts: Array<{
    handle: string;
    domain: string;
    displayName: string;
    fingerprint: string;
  }>;
  personalContacts: PortableContactEntry[];
  /** Explicit boundary marker confirming ZERO enterprise assets are included */
  excludedEnterpriseData: readonly [
    'enterprise_directory',
    'organization_docs',
    'workspace_chat_history',
    'enterprise_rbac_roles',
    'workspace_secrets',
  ];
}

export interface SignedPersonalPortabilityBundle {
  payload: PersonalPortabilityBundlePayload;
  signature: string;
}

export interface SignedMigrationStatement {
  statementId?: string;
  oldHandle: string;
  oldDomain: string;
  newHandle: string;
  newDomain: string;
  newDisplayName: string;
  recoveryPublicKeyPem: string;
  recoveryFingerprint: string;
  reason: 'departure' | 'site_shutdown' | 'migration';
  note: string;
  issuedAt: string;
  expiresAt?: string;
  signature: string;
}

function toIso(val: string | Date | null | undefined): string | null {
  if (!val) return null;
  return typeof val === 'string' ? val : val.toISOString();
}

function computeKeyFingerprint(publicKeyPem: string): string {
  const hex = createHash('sha256').update(publicKeyPem.trim()).digest('hex');
  return hex.slice(0, 32).match(/.{1,4}/g)!.join(':').toUpperCase();
}

function canonicalJson(obj: unknown): string {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(canonicalJson).join(',')}]`;
  const rec = obj as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`).join(',')}}`;
}

function signEd25519Payload(payload: unknown, privateKeyPem: string): string {
  const data = Buffer.from(canonicalJson(payload), 'utf8');
  return cryptoSign(null, data, createPrivateKey(privateKeyPem)).toString('base64url');
}

function verifyEd25519Payload(payload: unknown, signatureB64Url: string, publicKeyPem: string): boolean {
  try {
    const data = Buffer.from(canonicalJson(payload), 'utf8');
    const sig = Buffer.from(signatureB64Url, 'base64url');
    return cryptoVerify(null, data, createPublicKey(publicKeyPem), sig);
  } catch {
    return false;
  }
}

function privateKeyMatchesPublic(privateKeyPem: string, publicKeyPem: string): boolean {
  try {
    const derived = createPublicKey(createPrivateKey(privateKeyPem))
      .export({ type: 'spki', format: 'pem' })
      .toString()
      .trim();
    return derived === publicKeyPem.trim();
  } catch {
    return false;
  }
}

function generateLinkChallengeCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += chars[bytes[i]! % chars.length];
    if (i === 3) out += '-';
  }
  return `IDLINK-${out}`;
}

function parseHandle(raw: string): { username: string; domain: string; normalized: string } | null {
  const cleaned = String(raw ?? '').trim().toLowerCase().replace(/^nlc:/, '');
  const m = /^@?([a-z0-9._-]{2,64})@([a-z0-9.-]+(?::\d{1,5})?)$/.exec(cleaned);
  if (!m) return null;
  return { username: m[1]!, domain: m[2]!, normalized: `@${m[1]!}@${m[2]!}` };
}

/**
 * Registers NebulaLoom v2.1.0 Personal Identity Linking, Cross-Site Portability &
 * Departure / Site-Shutdown Relationship Recovery routes.
 *
 * Security invariants:
 * 1. NEVER auto-merges accounts by matching email alone — requires explicit mutual proof of control.
 * 2. Portability bundles strictly exclude enterprise directory, org docs, chat logs, RBAC roles, and secrets.
 * 3. Offline recovery works even when the user's previous company/self-hosted server is permanently offline,
 *    using the user's Ed25519 personal recovery keypair to sign verifiable migration notices.
 * 4. Recipients always explicitly review & approve migration notices before reconnecting.
 */
export async function registerIdentityPortabilityRoutes(
  app: Hono,
  deps: IdentityPortabilityDeps
): Promise<void> {
  const { kernel, federationS2s, requirePrincipal, handleError } = deps;
  const db = kernel.db.backend;
  const { normalizeDomain, verifyInboundSignedRequest, sendSignedS2sPost } = federationS2s;

  await db.coreExec(`
    CREATE TABLE IF NOT EXISTS core_identity_recovery_keys (
      user_id TEXT PRIMARY KEY,
      public_key_pem TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      rotated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS core_identity_links (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      linked_handle TEXT NOT NULL,
      linked_domain TEXT NOT NULL,
      linked_display_name TEXT NOT NULL DEFAULT '',
      linked_recovery_fingerprint TEXT NOT NULL DEFAULT '',
      proof_type TEXT NOT NULL DEFAULT 'mutual_challenge',
      status TEXT NOT NULL DEFAULT 'verified',
      verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, linked_handle)
    );
    CREATE INDEX IF NOT EXISTS idx_core_identity_links_user ON core_identity_links (user_id, status);

    CREATE TABLE IF NOT EXISTS core_identity_link_challenges (
      code TEXT PRIMARY KEY,
      issuer_user_id TEXT NOT NULL,
      issuer_username TEXT NOT NULL,
      issuer_display_name TEXT NOT NULL DEFAULT '',
      issuer_domain TEXT NOT NULL DEFAULT 'local',
      issuer_recovery_fingerprint TEXT NOT NULL DEFAULT '',
      expires_at TIMESTAMPTZ NOT NULL,
      used BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS core_identity_migration_notices (
      id TEXT PRIMARY KEY,
      recipient_user_id TEXT NOT NULL,
      old_handle TEXT NOT NULL,
      old_domain TEXT NOT NULL,
      new_handle TEXT NOT NULL,
      new_domain TEXT NOT NULL,
      new_display_name TEXT NOT NULL DEFAULT '',
      recovery_fingerprint TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT 'migration',
      note TEXT NOT NULL DEFAULT '',
      signature_verified BOOLEAN NOT NULL DEFAULT TRUE,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      resolved_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_core_identity_mig_recipient ON core_identity_migration_notices (recipient_user_id, status);

    CREATE TABLE IF NOT EXISTS core_identity_seen_statements (
      statement_id TEXT PRIMARY KEY,
      recovery_fingerprint TEXT NOT NULL,
      new_handle TEXT NOT NULL,
      seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const getLocalDomain = async (): Promise<string> => {
    const id = await kernel.getInstanceIdentity();
    return normalizeDomain(id.publicDomain || '') || 'local';
  };

  const formatSelfHandle = (principal: Principal, localDomain: string): string =>
    `@${principal.username.toLowerCase()}@${localDomain || 'local'}`;

  const recoverySecretName = (userId: string) => `identity-recovery-key:${userId}`;

  const ensureRecoveryKey = async (
    principal: Principal,
    forceRotate = false
  ): Promise<{ publicKeyPem: string; privateKeyPem: string; fingerprint: string; createdAt: string; rotatedAt: string }> => {
    if (!forceRotate) {
      const existing = await db.coreQuery<RecoveryKeyRow>(
        `SELECT * FROM core_identity_recovery_keys WHERE user_id = $1 LIMIT 1`,
        [principal.id]
      );
      if (existing[0]) {
        const priv = await kernel.vault.getSecret('core', recoverySecretName(principal.id)).catch(() => null);
        if (priv) {
          return {
            publicKeyPem: existing[0].public_key_pem,
            privateKeyPem: priv,
            fingerprint: existing[0].fingerprint,
            createdAt: toIso(existing[0].created_at)!,
            rotatedAt: toIso(existing[0].rotated_at)!,
          };
        }
      }
    }

    const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const fingerprint = computeKeyFingerprint(publicKey);
    await kernel.vault.setSecret('core', recoverySecretName(principal.id), privateKey);
    const [saved] = await db.coreQuery<RecoveryKeyRow>(
      `INSERT INTO core_identity_recovery_keys (user_id, public_key_pem, fingerprint, created_at, rotated_at)
       VALUES ($1, $2, $3, NOW(), NOW())
       ON CONFLICT (user_id) DO UPDATE
       SET public_key_pem = EXCLUDED.public_key_pem,
           fingerprint = EXCLUDED.fingerprint,
           rotated_at = NOW()
       RETURNING *`,
      [principal.id, publicKey, fingerprint]
    );
    await kernel.audit
      .record({
        workspaceId: principal.workspaceId,
        actorId: principal.id,
        actorType: 'user',
        action: forceRotate ? 'identity.recovery_key.rotated' : 'identity.recovery_key.created',
        resource: principal.id,
        decision: 'allow',
        metadata: { fingerprint },
      })
      .catch(() => {});

    return {
      publicKeyPem: saved!.public_key_pem,
      privateKeyPem: privateKey,
      fingerprint: saved!.fingerprint,
      createdAt: toIso(saved!.created_at)!,
      rotatedAt: toIso(saved!.rotated_at)!,
    };
  };

  const upsertVerifiedLink = async (input: {
    userId: string;
    linkedHandle: string;
    linkedDomain: string;
    linkedDisplayName: string;
    linkedRecoveryFingerprint: string;
    proofType: 'mutual_challenge' | 'recovery_key';
  }) => {
    const id = `idlnk_${randomUUID().slice(0, 10)}`;
    const [row] = await db.coreQuery<IdentityLinkRow>(
      `INSERT INTO core_identity_links
       (id, user_id, linked_handle, linked_domain, linked_display_name, linked_recovery_fingerprint, proof_type, status, verified_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'verified', NOW())
       ON CONFLICT (user_id, linked_handle) DO UPDATE
       SET linked_display_name = EXCLUDED.linked_display_name,
           linked_recovery_fingerprint = EXCLUDED.linked_recovery_fingerprint,
           proof_type = EXCLUDED.proof_type,
           status = 'verified',
           verified_at = NOW()
       RETURNING *`,
      [
        id,
        input.userId,
        input.linkedHandle.toLowerCase(),
        input.linkedDomain.toLowerCase(),
        input.linkedDisplayName,
        input.linkedRecoveryFingerprint,
        input.proofType,
      ]
    );
    return row!;
  };

  const formatLink = (r: IdentityLinkRow) => ({
    id: r.id,
    linkedHandle: r.linked_handle,
    linkedDomain: r.linked_domain,
    linkedDisplayName: r.linked_display_name,
    linkedRecoveryFingerprint: r.linked_recovery_fingerprint,
    proofType: r.proof_type,
    status: r.status,
    verifiedAt: toIso(r.verified_at)!,
  });

  const formatNotice = (r: MigrationNoticeRow) => ({
    id: r.id,
    oldHandle: r.old_handle,
    oldDomain: r.old_domain,
    newHandle: r.new_handle,
    newDomain: r.new_domain,
    newDisplayName: r.new_display_name,
    recoveryFingerprint: r.recovery_fingerprint,
    reason: r.reason,
    note: r.note,
    signatureVerified: Boolean(r.signature_verified),
    status: r.status,
    createdAt: toIso(r.created_at)!,
    resolvedAt: toIso(r.resolved_at),
  });

  // ==================== 1. Overview & Recovery Key ====================

  app.get('/api/identity/portability/overview', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const localDomain = await getLocalDomain();
      const key = await ensureRecoveryKey(principal, false);
      const links = await db.coreQuery<IdentityLinkRow>(
        `SELECT * FROM core_identity_links WHERE user_id = $1 AND status = 'verified' ORDER BY verified_at DESC`,
        [principal.id]
      );
      const notices = await db.coreQuery<MigrationNoticeRow>(
        `SELECT * FROM core_identity_migration_notices WHERE recipient_user_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [principal.id]
      );
      const contactsRes = await kernel
        .invokeAction<{ accepted?: Array<{ peerHandle: string }> }>('official.auth-org', 'list_contacts', {}, principal)
        .catch(() => ({ accepted: [] }));
      const acceptedContactsCount = (contactsRes.accepted ?? []).length;

      return c.json({
        ok: true,
        self: {
          userId: principal.id,
          username: principal.username,
          displayName: principal.displayName || principal.username,
          handle: formatSelfHandle(principal, localDomain),
          domain: localDomain,
          isExternal: Boolean(principal.isExternal),
        },
        recoveryKey: {
          fingerprint: key.fingerprint,
          publicKeyPem: key.publicKeyPem,
          createdAt: key.createdAt,
          rotatedAt: key.rotatedAt,
        },
        acceptedContactsCount,
        linkedAccounts: links.map(formatLink),
        migrationNotices: notices.map(formatNotice),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/identity/recovery-key/rotate', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const key = await ensureRecoveryKey(principal, true);
      return c.json({
        ok: true,
        recoveryKey: {
          fingerprint: key.fingerprint,
          publicKeyPem: key.publicKeyPem,
          createdAt: key.createdAt,
          rotatedAt: key.rotatedAt,
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 2. Mutual Proof-of-Control Account Linking ====================

  app.post('/api/identity/link/challenge', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      if (principal.isExternal) {
        return c.json({ error: '外部访客影子身份不可发起个人账号关联，请回原归属站点操作' }, 403);
      }
      const localDomain = await getLocalDomain();
      const key = await ensureRecoveryKey(principal, false);
      const code = generateLinkChallengeCode();
      const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

      await db.coreQuery(
        `INSERT INTO core_identity_link_challenges
         (code, issuer_user_id, issuer_username, issuer_display_name, issuer_domain, issuer_recovery_fingerprint, expires_at, used)
         VALUES ($1, $2, $3, $4, $5, $6, $7, FALSE)`,
        [
          code,
          principal.id,
          principal.username,
          principal.displayName || principal.username,
          localDomain,
          key.fingerprint,
          expiresAt,
        ]
      );

      const portableToken = localDomain !== 'local' ? `${code}@${localDomain}` : code;
      return c.json({
        ok: true,
        code,
        portableToken,
        issuerHandle: formatSelfHandle(principal, localDomain),
        issuerDomain: localDomain,
        issuerRecoveryFingerprint: key.fingerprint,
        expiresAt,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/identity/link/verify', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      if (principal.isExternal) {
        return c.json({ error: '外部影子身份不可关联个人账号，请回原归属站点操作' }, 403);
      }
      const body = (await c.req.json().catch(() => ({}))) as { token?: string; code?: string };
      const raw = String(body.token || body.code || '').trim();
      const m = /^(IDLINK-[A-Z0-9]{4}-[A-Z0-9]{4})(?:@([a-z0-9.-]+(?::\d{1,5})?))?$/i.exec(raw);
      if (!m) {
        return c.json({ error: '请输入有效的账号关联凭证（如 IDLINK-XXXX-XXXX@站点域名）' }, 400);
      }
      const code = m[1]!.toUpperCase();
      const targetDomain = m[2] ? normalizeDomain(m[2]) : '';
      const localDomain = await getLocalDomain();
      const selfHandle = formatSelfHandle(principal, localDomain);
      const selfKey = await ensureRecoveryKey(principal, false);

      const isLocal = !targetDomain || targetDomain === localDomain || targetDomain === 'local';

      if (isLocal) {
        const [ch] = await db.coreQuery<LinkChallengeRow>(
          `SELECT * FROM core_identity_link_challenges WHERE code = $1 LIMIT 1`,
          [code]
        );
        if (!ch || ch.used || Date.parse(String(ch.expires_at)) <= Date.now()) {
          return c.json({ error: '关联凭证无效、已使用或已过期（有效期 10 分钟）' }, 400);
        }
        if (ch.issuer_user_id === principal.id) {
          return c.json({ error: '不能将当前账号与自己关联，请在另一个要关联的账号中粘贴此凭证' }, 400);
        }
        await db.coreQuery(`UPDATE core_identity_link_challenges SET used = TRUE WHERE code = $1`, [code]);

        const issuerHandle = `@${ch.issuer_username.toLowerCase()}@${ch.issuer_domain || localDomain}`;
        const saved = await upsertVerifiedLink({
          userId: principal.id,
          linkedHandle: issuerHandle,
          linkedDomain: ch.issuer_domain || localDomain,
          linkedDisplayName: ch.issuer_display_name || ch.issuer_username,
          linkedRecoveryFingerprint: ch.issuer_recovery_fingerprint,
          proofType: 'mutual_challenge',
        });
        await upsertVerifiedLink({
          userId: ch.issuer_user_id,
          linkedHandle: selfHandle,
          linkedDomain: localDomain,
          linkedDisplayName: principal.displayName || principal.username,
          linkedRecoveryFingerprint: selfKey.fingerprint,
          proofType: 'mutual_challenge',
        });
        await kernel.audit
          .record({
            workspaceId: principal.workspaceId,
            actorId: principal.id,
            actorType: 'user',
            action: 'identity.account_linked',
            resource: issuerHandle,
            decision: 'allow',
            metadata: { proofType: 'mutual_challenge', local: true },
          })
          .catch(() => {});

        return c.json({ ok: true, link: formatLink(saved) });
      }

      // Cross-site mutual proof-of-control via Ed25519 signed S2S callback
      const remoteRes = await sendSignedS2sPost<{
        ok: boolean;
        issuer: {
          handle: string;
          domain: string;
          displayName: string;
          recoveryFingerprint: string;
        };
      }>(targetDomain, '/api/federation/v1/identity-link-confirm', {
        code,
        peer: {
          handle: selfHandle,
          domain: localDomain,
          displayName: principal.displayName || principal.username,
          recoveryFingerprint: selfKey.fingerprint,
        },
      });
      if (!remoteRes?.ok || !remoteRes.issuer?.handle) {
        return c.json({ error: '对方站点未能确认关联凭证' }, 502);
      }

      const saved = await upsertVerifiedLink({
        userId: principal.id,
        linkedHandle: remoteRes.issuer.handle,
        linkedDomain: remoteRes.issuer.domain || targetDomain,
        linkedDisplayName: remoteRes.issuer.displayName || remoteRes.issuer.handle,
        linkedRecoveryFingerprint: remoteRes.issuer.recoveryFingerprint || '',
        proofType: 'mutual_challenge',
      });
      await kernel.audit
        .record({
          workspaceId: principal.workspaceId,
          actorId: principal.id,
          actorType: 'user',
          action: 'identity.account_linked',
          resource: remoteRes.issuer.handle,
          decision: 'allow',
          metadata: { proofType: 'mutual_challenge', remoteDomain: targetDomain },
        })
        .catch(() => {});

      return c.json({ ok: true, link: formatLink(saved) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.delete('/api/identity/links/:id', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      await db.coreQuery(
        `UPDATE core_identity_links SET status = 'unlinked' WHERE id = $1 AND user_id = $2`,
        [c.req.param('id'), principal.id]
      );
      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 3. Personal Portability Bundle Export (Zero Enterprise Data!) ====================

  app.post('/api/identity/portability/export', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      if (principal.isExternal) {
        return c.json({ error: '请回原归属站点导出个人身份与联系人迁移包' }, 403);
      }
      const body = (await c.req.json().catch(() => ({}))) as { includeOfflineKey?: boolean };
      const localDomain = await getLocalDomain();
      const key = await ensureRecoveryKey(principal, false);

      // Pull ONLY accepted personal contacts — NEVER enterprise org directory, docs, or chat logs!
      const contactsRes = await kernel
        .invokeAction<{
          accepted?: Array<{
            peerHandle: string;
            peerDomain: string;
            peerDisplayName: string;
            remark?: string;
          }>;
        }>('official.auth-org', 'list_contacts', {}, principal)
        .catch(() => ({ accepted: [] }));

      const personalContacts: PortableContactEntry[] = (contactsRes.accepted ?? [])
        .filter((ct) => Boolean(ct.peerHandle))
        .map((ct) => ({
          peerHandle: ct.peerHandle.toLowerCase(),
          peerDomain: normalizeDomain(ct.peerDomain || localDomain) || localDomain,
          peerDisplayName: ct.peerDisplayName || ct.peerHandle,
          remark: ct.remark || '',
        }));

      const linkRows = await db.coreQuery<IdentityLinkRow>(
        `SELECT * FROM core_identity_links WHERE user_id = $1 AND status = 'verified' ORDER BY verified_at DESC`,
        [principal.id]
      );

      const payload: PersonalPortabilityBundlePayload = {
        schema: 'nebulaloom-personal-portability/v1',
        exportedAt: new Date().toISOString(),
        sourceHandle: formatSelfHandle(principal, localDomain),
        sourceDomain: localDomain,
        displayName: principal.displayName || principal.username,
        recoveryPublicKeyPem: key.publicKeyPem,
        recoveryFingerprint: key.fingerprint,
        linkedAccounts: linkRows.map((l) => ({
          handle: l.linked_handle,
          domain: l.linked_domain,
          displayName: l.linked_display_name,
          fingerprint: l.linked_recovery_fingerprint,
        })),
        personalContacts,
        excludedEnterpriseData: [
          'enterprise_directory',
          'organization_docs',
          'workspace_chat_history',
          'enterprise_rbac_roles',
          'workspace_secrets',
        ],
      };

      const bundle: SignedPersonalPortabilityBundle = {
        payload,
        signature: signEd25519Payload(payload, key.privateKeyPem),
      };

      await kernel.audit
        .record({
          workspaceId: principal.workspaceId,
          actorId: principal.id,
          actorType: 'user',
          action: 'identity.portability.exported',
          resource: principal.id,
          decision: 'allow',
          metadata: {
            contactCount: personalContacts.length,
            includeOfflineKey: Boolean(body.includeOfflineKey),
            fingerprint: key.fingerprint,
          },
        })
        .catch(() => {});

      return c.json({
        ok: true,
        bundle,
        offlineRecoveryPrivateKeyPem: body.includeOfflineKey ? key.privateKeyPem : undefined,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 4. Offline Recovery & Relationship Reconnection (Departure / Site Shutdown) ====================

  const storeLocalMigrationNotice = async (
    targetUsername: string,
    statement: SignedMigrationStatement
  ): Promise<{ stored: boolean; reason?: 'user_not_found' | 'blocked_by_recipient' | 'replayed_or_expired' }> => {
    if (statement.expiresAt) {
      const expMs = Date.parse(statement.expiresAt);
      if (Number.isFinite(expMs) && expMs <= Date.now()) {
        return { stored: false, reason: 'replayed_or_expired' };
      }
    }
    const lookupRes = await kernel
      .invokeAction<{ found?: boolean; user?: { userId?: string | null } }>(
        'official.auth-org',
        'lookup_handle',
        { handle: `@${targetUsername}` },
        {
          id: 'system_identity_portability',
          workspaceId: 'ws_default',
          type: 'user',
          username: 'system',
          displayName: 'System',
          roles: ['owner'],
          permissions: ['*'],
          isServerAdmin: true,
        }
      )
      .catch(() => ({ found: false, user: undefined }));
    const recipientUserId = lookupRes.found && lookupRes.user?.userId ? lookupRes.user.userId : null;
    if (!recipientUserId) return { stored: false, reason: 'user_not_found' };

    // Strict Anti-Bypass Guard: NEVER bypass recipient's current block/refusal decision!
    const contactsCap = kernel.getCapability<ContactsCapabilityV1>('cap:contacts/v1');
    if (contactsCap?.getContactByPeer) {
      const [oldRel, newRel] = await Promise.all([
        contactsCap.getContactByPeer(recipientUserId, statement.oldHandle).catch(() => null),
        contactsCap.getContactByPeer(recipientUserId, statement.newHandle).catch(() => null),
      ]);
      if (oldRel?.status === 'blocked' || newRel?.status === 'blocked') {
        return { stored: false, reason: 'blocked_by_recipient' };
      }
    }

    // Per-recipient statement anti-replay check
    const replayScopeId = statement.statementId
      ? `${statement.statementId}:${recipientUserId}`
      : '';
    if (replayScopeId) {
      const insertedStmt = await db.coreQuery<{ statement_id: string }>(
        `INSERT INTO core_identity_seen_statements (statement_id, recovery_fingerprint, new_handle)
         VALUES ($1, $2, $3)
         ON CONFLICT (statement_id) DO NOTHING
         RETURNING statement_id`,
        [replayScopeId, statement.recoveryFingerprint, statement.newHandle.toLowerCase()]
      );
      if (insertedStmt.length === 0) {
        return { stored: false, reason: 'replayed_or_expired' };
      }
    }

    const noticeId = `idmig_${randomUUID().slice(0, 10)}`;
    await db.coreQuery(
      `INSERT INTO core_identity_migration_notices
       (id, recipient_user_id, old_handle, old_domain, new_handle, new_domain, new_display_name, recovery_fingerprint, reason, note, signature_verified, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TRUE, 'pending')`,
      [
        noticeId,
        recipientUserId,
        statement.oldHandle.toLowerCase(),
        statement.oldDomain.toLowerCase(),
        statement.newHandle.toLowerCase(),
        statement.newDomain.toLowerCase(),
        statement.newDisplayName,
        statement.recoveryFingerprint,
        statement.reason,
        statement.note,
      ]
    );
    return { stored: true };
  };

  app.post('/api/identity/portability/import-recover', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      if (principal.isExternal) {
        return c.json({ error: '请登录你的新个人/归属账号后再执行关系恢复' }, 403);
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        bundle?: SignedPersonalPortabilityBundle;
        offlineRecoveryPrivateKeyPem?: string;
        reason?: 'departure' | 'site_shutdown' | 'migration';
        note?: string;
        notifyContacts?: boolean;
      };

      const bundle = body.bundle;
      if (!bundle?.payload || bundle.payload.schema !== 'nebulaloom-personal-portability/v1' || !bundle.signature) {
        return c.json({ error: '无效的个人身份迁移包格式' }, 400);
      }
      const { payload } = bundle;
      const expectedFp = computeKeyFingerprint(payload.recoveryPublicKeyPem || '');
      if (expectedFp !== payload.recoveryFingerprint) {
        return c.json({ error: '迁移包恢复公钥指纹不匹配，已拒绝导入' }, 400);
      }
      if (!verifyEd25519Payload(payload, bundle.signature, payload.recoveryPublicKeyPem)) {
        return c.json({ error: '迁移包 Ed25519 数字签名校验失败（文件可能已被篡改）' }, 400);
      }

      const privPem = String(body.offlineRecoveryPrivateKeyPem ?? '').trim();
      if (!privPem) {
        return c.json({ error: '请提供对应的个人离线恢复私钥以证明对原身份的控制权' }, 400);
      }
      if (!privateKeyMatchesPublic(privPem, payload.recoveryPublicKeyPem)) {
        return c.json({ error: '离线恢复私钥与迁移包公钥不匹配，无法证明身份所有权' }, 403);
      }

      const localDomain = await getLocalDomain();
      const newHandle = formatSelfHandle(principal, localDomain);
      const reason: 'departure' | 'site_shutdown' | 'migration' =
        body.reason === 'departure' || body.reason === 'site_shutdown' ? body.reason : 'migration';
      const note = String(body.note ?? '').trim().slice(0, 240);

      // Cryptographically sign a verifiable migration statement using the OLD personal recovery key!
      // Includes statementId + expiresAt for anti-replay and proves ownership of oldHandle EVEN IF oldDomain is gone.
      const nowMs = Date.now();
      const unsignedStatement = {
        statementId: `stmt_${randomUUID()}`,
        oldHandle: payload.sourceHandle.toLowerCase(),
        oldDomain: normalizeDomain(payload.sourceDomain) || 'local',
        newHandle,
        newDomain: localDomain,
        newDisplayName: principal.displayName || principal.username,
        recoveryPublicKeyPem: payload.recoveryPublicKeyPem,
        recoveryFingerprint: payload.recoveryFingerprint,
        reason,
        note,
        issuedAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + 7 * 24 * 60 * 60_000).toISOString(),
      };
      const statement: SignedMigrationStatement = {
        ...unsignedStatement,
        signature: signEd25519Payload(unsignedStatement, privPem),
      };

      // Link the previous identity to the new account (strictly personal link; ZERO enterprise permissions inherited!)
      const link = await upsertVerifiedLink({
        userId: principal.id,
        linkedHandle: payload.sourceHandle,
        linkedDomain: normalizeDomain(payload.sourceDomain) || 'local',
        linkedDisplayName: payload.displayName || payload.sourceHandle,
        linkedRecoveryFingerprint: payload.recoveryFingerprint,
        proofType: 'recovery_key',
      });

      const deliveries: Array<{ peerHandle: string; delivered: boolean; error?: string }> = [];
      if (body.notifyContacts !== false) {
        for (const ct of payload.personalContacts ?? []) {
          const parsed = parseHandle(ct.peerHandle);
          if (!parsed) {
            deliveries.push({ peerHandle: ct.peerHandle, delivered: false, error: 'invalid_handle' });
            continue;
          }
          if (parsed.normalized === newHandle.toLowerCase()) continue;
          const peerDomain = normalizeDomain(parsed.domain);
          if (!peerDomain || peerDomain === localDomain || peerDomain === 'local') {
            const res = await storeLocalMigrationNotice(parsed.username, statement);
            deliveries.push({ peerHandle: parsed.normalized, delivered: res.stored, error: res.reason });
          } else {
            try {
              const s2s = await sendSignedS2sPost<{ ok?: boolean; delivered?: boolean; reason?: string }>(
                peerDomain,
                '/api/federation/v1/identity-migration-notice',
                { targetUsername: parsed.username, statement }
              );
              deliveries.push({
                peerHandle: parsed.normalized,
                delivered: Boolean(s2s?.ok && s2s?.delivered),
                ...(s2s?.reason ? { error: s2s.reason } : {}),
              });
            } catch (err) {
              deliveries.push({
                peerHandle: parsed.normalized,
                delivered: false,
                error: err instanceof Error ? err.message : 'delivery_failed',
              });
            }
          }
        }
      }

      await kernel.audit
        .record({
          workspaceId: principal.workspaceId,
          actorId: principal.id,
          actorType: 'user',
          action: 'identity.portability.recovered',
          resource: payload.sourceHandle,
          decision: 'allow',
          metadata: {
            reason,
            newHandle,
            statementId: unsignedStatement.statementId,
            contactsNotified: deliveries.filter((d) => d.delivered).length,
            contactsTotal: deliveries.length,
          },
        })
        .catch(() => {});

      return c.json({
        ok: true,
        linkedPreviousIdentity: formatLink(link),
        statement,
        deliveries,
        identityIndexRestored: true,
        trustRelationshipsAutoRestored: false,
        requiresRecipientApproval: true,
        enterprisePermissionsInherited: false,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/identity/migration-notices', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const rows = await db.coreQuery<MigrationNoticeRow>(
        `SELECT * FROM core_identity_migration_notices WHERE recipient_user_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [principal.id]
      );
      return c.json({ ok: true, notices: rows.map(formatNotice) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/identity/migration-notices/:id/respond', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json().catch(() => ({}))) as { action?: 'accept' | 'dismiss' };
      const action = body.action === 'accept' ? 'accept' : body.action === 'dismiss' ? 'dismiss' : null;
      if (!action) return c.json({ error: '无效的操作类型，应为 accept 或 dismiss' }, 400);

      const [notice] = await db.coreQuery<MigrationNoticeRow>(
        `SELECT * FROM core_identity_migration_notices WHERE id = $1 AND recipient_user_id = $2 LIMIT 1`,
        [c.req.param('id'), principal.id]
      );
      if (!notice) return c.json({ error: '迁移通知不存在' }, 404);
      if (notice.status !== 'pending') {
        return c.json({ ok: true, notice: formatNotice(notice), alreadyResolved: true });
      }

      let contactResult: unknown = null;
      if (action === 'accept') {
        const contactsCap = kernel.getCapability<ContactsCapabilityV1>('cap:contacts/v1');
        if (contactsCap?.getContactByPeer) {
          const [oldRel, newRel] = await Promise.all([
            contactsCap.getContactByPeer(principal.id, notice.old_handle).catch(() => null),
            contactsCap.getContactByPeer(principal.id, notice.new_handle).catch(() => null),
          ]);
          if (oldRel?.status === 'blocked' || newRel?.status === 'blocked') {
            return c.json({ error: '对方已在黑名单中，已保持拒绝状态' }, 403);
          }
        }
        // Reconnect by sending a real verified contact request to the friend's new handle
        contactResult = await kernel
          .invokeAction(
            'official.auth-org',
            'request_contact',
            {
              handle: notice.new_handle,
              note: `已核实身份迁移 (${notice.old_handle} → ${notice.new_handle})`,
            },
            principal
          )
          .catch((err) => ({ error: err instanceof Error ? err.message : String(err) }));
      }

      const [updated] = await db.coreQuery<MigrationNoticeRow>(
        `UPDATE core_identity_migration_notices
         SET status = $1, resolved_at = NOW()
         WHERE id = $2
         RETURNING *`,
        [action === 'accept' ? 'accepted' : 'dismissed', notice.id]
      );

      return c.json({ ok: true, notice: formatNotice(updated!), contactResult });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 5. Ed25519 Signed S2S Endpoints ====================

  app.post('/api/federation/v1/identity-link-confirm', async (c) => {
    try {
      const { originDomain, parsedBody } = await verifyInboundSignedRequest(
        c,
        '/api/federation/v1/identity-link-confirm'
      );
      const code = String(parsedBody.code ?? '').trim().toUpperCase();
      const peer = (parsedBody.peer ?? {}) as {
        handle?: string;
        domain?: string;
        displayName?: string;
        recoveryFingerprint?: string;
      };
      if (!code || !peer.handle) {
        return c.json({ error: '缺少关联凭证或对端身份' }, 400);
      }
      const [ch] = await db.coreQuery<LinkChallengeRow>(
        `SELECT * FROM core_identity_link_challenges WHERE code = $1 LIMIT 1`,
        [code]
      );
      if (!ch || ch.used || Date.parse(String(ch.expires_at)) <= Date.now()) {
        return c.json({ error: '关联凭证无效、已使用或已过期' }, 400);
      }
      await db.coreQuery(`UPDATE core_identity_link_challenges SET used = TRUE WHERE code = $1`, [code]);

      const peerDomain = normalizeDomain(peer.domain || originDomain) || originDomain;
      if (peerDomain !== originDomain) {
        return c.json({ error: '对端域名与签名源站点不一致' }, 403);
      }
      await upsertVerifiedLink({
        userId: ch.issuer_user_id,
        linkedHandle: String(peer.handle).toLowerCase(),
        linkedDomain: originDomain,
        linkedDisplayName: String(peer.displayName || peer.handle).slice(0, 80),
        linkedRecoveryFingerprint: String(peer.recoveryFingerprint || ''),
        proofType: 'mutual_challenge',
      });

      const localDomain = await getLocalDomain();
      return c.json({
        ok: true,
        issuer: {
          handle: `@${ch.issuer_username.toLowerCase()}@${ch.issuer_domain || localDomain}`,
          domain: ch.issuer_domain || localDomain,
          displayName: ch.issuer_display_name || ch.issuer_username,
          recoveryFingerprint: ch.issuer_recovery_fingerprint,
        },
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/federation/v1/identity-migration-notice', async (c) => {
    try {
      const { originDomain, parsedBody } = await verifyInboundSignedRequest(
        c,
        '/api/federation/v1/identity-migration-notice'
      );
      const targetUsername = String(parsedBody.targetUsername ?? '').trim().toLowerCase();
      const statement = parsedBody.statement as SignedMigrationStatement | undefined;
      if (!targetUsername || !statement?.oldHandle || !statement?.newHandle || !statement?.signature) {
        return c.json({ error: '缺少目标用户或签名迁移声明' }, 400);
      }
      if (normalizeDomain(statement.newDomain) !== originDomain) {
        return c.json({ error: '迁移声明的新站点与 S2S 签名站点不匹配' }, 403);
      }
      const fp = computeKeyFingerprint(statement.recoveryPublicKeyPem || '');
      if (fp !== statement.recoveryFingerprint) {
        return c.json({ error: '恢复公钥指纹不一致' }, 400);
      }
      const { signature, ...unsigned } = statement;
      if (!verifyEd25519Payload(unsigned, signature, statement.recoveryPublicKeyPem)) {
        return c.json({ error: '个人恢复密钥签名校验失败' }, 403);
      }

      const res = await storeLocalMigrationNotice(targetUsername, statement);
      if (res.reason === 'replayed_or_expired') {
        return c.json({ error: '迁移声明已过期或已处理，拒绝重放', reason: res.reason }, 409);
      }
      return c.json({ ok: true, delivered: res.stored, ...(res.reason ? { reason: res.reason } : {}) });
    } catch (err) {
      return handleError(c, err);
    }
  });
}
