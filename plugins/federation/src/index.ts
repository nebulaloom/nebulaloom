import { createHash, randomUUID } from 'node:crypto';
import {
  formatUserHandle,
  parseUserHandle,
  type ContactsCapabilityV1,
  type FederatedIdentity,
  type FederationCapabilityV1,
  type InstanceIdentityPublic,
  type MessagingAttachment,
  type MessagingCapabilityV1,
} from '@nebulaloom/protocol';
import { definePlugin } from '@nebulaloom/sdk';
import {
  isPrivateOrReservedIp,
  signHttpRequest,
  verifyHttpRequestSignature,
} from '@nebulaloom/security';

export interface FederationPluginDeps {
  getInstanceIdentity: () => Promise<InstanceIdentityPublic>;
  getInstanceIdentitySync: () => InstanceIdentityPublic | null;
  getInstancePrivateKeyPem: () => Promise<string>;
  fetchFn?: typeof fetch;
}

export interface FederationOutboxRecord {
  id: string;
  targetDomain: string;
  eventType: string;
  status: 'pending' | 'delivered' | 'dead';
  attempts: number;
  lastError: string | null;
  nextRetryAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface FederationPeerRecord {
  domain: string;
  instanceFingerprint: string;
  publicKeyPem: string;
  trustStatus: 'trusted' | 'fingerprint_conflict';
  keyRotationCount: number;
  conflictFingerprint?: string | null;
  fetchedAt: string;
}

export interface FederationRuntimeCapabilityV1 extends FederationCapabilityV1 {
  handleInboundInbox(input: {
    rawBody: string;
    headers: Record<string, string | string[] | undefined>;
    path?: string;
  }): Promise<{ status: number; body: Record<string, unknown> }>;
  listOutbox(limit?: number): Promise<FederationOutboxRecord[]>;
  getOutboxSummary(): Promise<{ pending: number; delivered: number; dead: number }>;
  flushOutbox(opts?: { ignoreBackoff?: boolean }): Promise<{
    attempted: number;
    delivered: number;
    pending: number;
    dead: number;
  }>;
  listPeers?(): Promise<FederationPeerRecord[]>;
  retrustPeer?(domain: string, actorPrincipal?: { id: string; workspaceId: string; displayName?: string }): Promise<FederationPeerRecord | null>;
  resolveLocalPublicUser(
    username: string
  ): Promise<{ handle: string; username: string; domain: string; displayName: string } | null>;
}

interface PeerRow extends Record<string, unknown> {
  domain: string;
  instance_fingerprint: string;
  public_key_pem: string;
  inbox_path: string;
  directory_path: string;
  trust_status?: string | null;
  key_rotation_count?: number | null;
  conflict_fingerprint?: string | null;
  fetched_at: Date | string;
}

interface OutboxRow extends Record<string, unknown> {
  id: string;
  target_domain: string;
  event_type: string;
  payload_json: string;
  status: 'pending' | 'delivered' | 'dead';
  attempts: number;
  last_error: string | null;
  next_retry_at: Date | string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface WellKnownDocument {
  protocol: string;
  domain?: string;
  instanceFingerprint: string;
  publicKeyPem: string;
  endpoints?: { inbox?: string; directory?: string };
}

const outboxTimers = new WeakMap<object, ReturnType<typeof setInterval>>();

function isoStr(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function normalizeDomain(raw: string): string {
  return raw.trim().toLowerCase().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

function isDomainAllowed(domain: string, identity: InstanceIdentityPublic): { allowed: boolean; reason?: string } {
  const norm = normalizeDomain(domain);
  if (!norm) return { allowed: false, reason: 'Empty domain' };
  const deny = new Set(identity.denylistDomains.map((d) => normalizeDomain(d)).filter(Boolean));
  if (deny.has(norm)) {
    return { allowed: false, reason: `Domain "${norm}" is denylisted by instance policy` };
  }
  const allow = identity.allowlistDomains.map((d) => normalizeDomain(d)).filter(Boolean);
  if (allow.length > 0 && !allow.includes(norm)) {
    return { allowed: false, reason: `Domain "${norm}" is not in instance allowlist` };
  }
  return { allowed: true };
}

function assertSafeRemoteDomain(domain: string, usingCustomFetch: boolean): void {
  const host = domain.split(':')[0]!.trim().toLowerCase();
  if (!host || !/^[a-z0-9][a-z0-9.-]*$/.test(host)) {
    throw new Error(`Invalid federation domain: "${domain}"`);
  }
  if (usingCustomFetch) return;
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    isPrivateOrReservedIp(host)
  ) {
    throw new Error(
      `SSRF 防护拦截：禁止联邦请求内网或本机域名 "${domain}"（跨站互联需要可公网访问的 HTTPS 站点域名 / SSRF blocked: private or loopback federation domain "${domain}" is not allowed）`
    );
  }
}

function buildRemoteBaseUrl(domain: string): string {
  const scheme = process.env.NEBULALOOM_FEDERATION_ALLOW_HTTP === '1' ? 'http' : 'https';
  return `${scheme}://${normalizeDomain(domain)}`;
}

function computeDmChannelId(handleA: string, handleB: string): string {
  const pairKey = [handleA.trim().toLowerCase(), handleB.trim().toLowerCase()].sort().join('|');
  const hash = createHash('sha256').update(pairKey).digest('hex').slice(0, 16);
  return `chn_ext_dm_${hash}`;
}

export function createFederationPlugin(deps: FederationPluginDeps) {
  return definePlugin({
    manifest: {
      id: 'official.federation',
      name: '跨站点星云联邦',
      version: '1.0.0',
      description:
        '基于 Ed25519 签名的跨站点服务器互联协议（cap:federation/v1）：支持跨实例好友名片、加密私聊、Host-Authoritative 外部协作群与持久 Outbox 重试队列。默认关闭，需管理员一键开启。',
      author: 'NebulaLoom Official',
      category: 'communication',
      runtime: 'in-process-trusted',
      pricing: { model: 'free', licenseCheck: 'none', priceLabel: '官方开源免费' },
      provides: [
        {
          capability: 'cap:federation/v1',
          description: '基于 Ed25519 签名的跨站点服务器联邦互联与可靠 Outbox 投递能力',
        },
      ],
      consumes: [
        { capability: 'cap:contacts/v1', required: false },
        { capability: 'cap:messaging/v1', required: false },
      ],
      permissions: {
        declare: [],
        request: ['core.events.publish', 'core.audit.write'],
      },
    },

    async setup(ctx) {
      await ctx.db.exec(`
        CREATE TABLE IF NOT EXISTS federation_peers (
          domain TEXT PRIMARY KEY,
          instance_fingerprint TEXT NOT NULL,
          public_key_pem TEXT NOT NULL,
          inbox_path TEXT NOT NULL DEFAULT '/api/federation/v1/inbox',
          directory_path TEXT NOT NULL DEFAULT '/api/federation/v1/users/:username',
          trust_status TEXT NOT NULL DEFAULT 'trusted',
          key_rotation_count INT NOT NULL DEFAULT 0,
          previous_public_key_pem TEXT,
          conflict_fingerprint TEXT,
          fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        ALTER TABLE federation_peers ADD COLUMN IF NOT EXISTS trust_status TEXT NOT NULL DEFAULT 'trusted';
        ALTER TABLE federation_peers ADD COLUMN IF NOT EXISTS key_rotation_count INT NOT NULL DEFAULT 0;
        ALTER TABLE federation_peers ADD COLUMN IF NOT EXISTS previous_public_key_pem TEXT;
        ALTER TABLE federation_peers ADD COLUMN IF NOT EXISTS conflict_fingerprint TEXT;

        CREATE TABLE IF NOT EXISTS federation_nonces (
          origin TEXT NOT NULL,
          nonce TEXT NOT NULL,
          seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (origin, nonce)
        );
        CREATE INDEX IF NOT EXISTS idx_federation_nonces_seen ON federation_nonces(seen_at);

        CREATE TABLE IF NOT EXISTS federation_outbox (
          id TEXT PRIMARY KEY,
          target_domain TEXT NOT NULL,
          event_type TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          attempts INT NOT NULL DEFAULT 0,
          last_error TEXT,
          next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        CREATE INDEX IF NOT EXISTS idx_federation_outbox_status ON federation_outbox(status, next_retry_at);
      `);

      const usingCustomFetch = Boolean(deps.fetchFn);
      const httpFetch: typeof fetch = deps.fetchFn ?? fetch;

      const formatOutbox = (r: OutboxRow): FederationOutboxRecord => ({
        id: r.id,
        targetDomain: r.target_domain,
        eventType: r.event_type,
        status: r.status,
        attempts: Number(r.attempts ?? 0),
        lastError: r.last_error ?? null,
        nextRetryAt: isoStr(r.next_retry_at),
        createdAt: isoStr(r.created_at),
        updatedAt: isoStr(r.updated_at),
      });

      const discoverPeer = async (
        domainRaw: string,
        opts?: { forceRefresh?: boolean }
      ): Promise<PeerRow | null> => {
        const domain = normalizeDomain(domainRaw);
        assertSafeRemoteDomain(domain, usingCustomFetch);

        if (!opts?.forceRefresh) {
          const cached = await ctx.db.query<PeerRow>(
            'SELECT * FROM federation_peers WHERE domain = $1 LIMIT 1',
            [domain]
          );
          if (cached[0]) {
            if (cached[0].trust_status === 'fingerprint_conflict') {
              throw Object.assign(
                new Error(`对端站点 (${domain}) 实例指纹已变更，拒绝自动继承信任（防范域名转让/劫持），需管理员核实后重新信任`),
                { name: 'PermissionDeniedError' }
              );
            }
            const ageMs = Date.now() - new Date(cached[0].fetched_at).getTime();
            if (ageMs < 15 * 60_000) return cached[0];
          }
        }

        const existingRows = await ctx.db.query<PeerRow>(
          'SELECT * FROM federation_peers WHERE domain = $1 LIMIT 1',
          [domain]
        );
        const existing = existingRows[0];

        const base = buildRemoteBaseUrl(domain);
        const candidates = [
          `${base}/.well-known/nebulaloom-federation.json`,
          `${base}/.well-known/nebulaloom-server`,
        ];

        for (const url of candidates) {
          let conflictErr: Error | null = null;
          try {
            const res = await httpFetch(url, {
              method: 'GET',
              headers: { Accept: 'application/json' },
              signal: AbortSignal.timeout(8_000),
            });
            if (!res.ok) continue;
            const doc = (await res.json()) as WellKnownDocument;
            if (!doc?.publicKeyPem || !doc?.instanceFingerprint) continue;
            const inboxPath = doc.endpoints?.inbox || '/api/federation/v1/inbox';
            const directoryPath = doc.endpoints?.directory || '/api/federation/v1/users/:username';

            // Domain transfer / hijack defense: same fingerprint + new key = valid key rotation;
            // DIFFERENT instanceFingerprint = freeze auto-trust until explicit admin verification!
            if (existing && existing.instance_fingerprint !== doc.instanceFingerprint) {
              await ctx.db.query(
                `UPDATE federation_peers
                 SET trust_status = 'fingerprint_conflict', conflict_fingerprint = $1, fetched_at = NOW()
                 WHERE domain = $2`,
                [doc.instanceFingerprint, domain]
              );
              await ctx.security
                .audit({
                  principal: {
                    id: `fed:${domain}`,
                    workspaceId: 'ws_default',
                    type: 'system',
                    username: `federation@${domain}`,
                    displayName: `Federation (${domain})`,
                    roles: ['federation'],
                    permissions: [],
                  },
                  action: 'federation.peer.fingerprint_conflict',
                  resource: domain,
                  decision: 'deny',
                  metadata: {
                    expectedFingerprint: existing.instance_fingerprint,
                    observedFingerprint: doc.instanceFingerprint,
                  },
                })
                .catch(() => {});
              conflictErr = Object.assign(
                new Error(
                  `对端站点 (${domain}) 实例指纹发生变更（原指纹 ${existing.instance_fingerprint.slice(0, 10)}…，新指纹 ${doc.instanceFingerprint.slice(0, 10)}…），已阻断自动继承旧信任，请管理员核实是否发生域名转让或重建`
                ),
                { name: 'PermissionDeniedError' }
              );
            } else {
              const rotatedKey = Boolean(existing && existing.public_key_pem !== doc.publicKeyPem);
              const nextRotations = Number(existing?.key_rotation_count ?? 0) + (rotatedKey ? 1 : 0);
              const rows = await ctx.db.query<PeerRow>(
                `INSERT INTO federation_peers
                 (domain, instance_fingerprint, public_key_pem, inbox_path, directory_path, trust_status, key_rotation_count, previous_public_key_pem, conflict_fingerprint, fetched_at)
                 VALUES ($1, $2, $3, $4, $5, 'trusted', 0, NULL, NULL, NOW())
                 ON CONFLICT (domain) DO UPDATE SET
                   public_key_pem = EXCLUDED.public_key_pem,
                   inbox_path = EXCLUDED.inbox_path,
                   directory_path = EXCLUDED.directory_path,
                   trust_status = 'trusted',
                   key_rotation_count = $6,
                   previous_public_key_pem = $7,
                   conflict_fingerprint = NULL,
                   fetched_at = NOW()
                 RETURNING *`,
                [
                  domain,
                  doc.instanceFingerprint,
                  doc.publicKeyPem,
                  inboxPath,
                  directoryPath,
                  nextRotations,
                  rotatedKey ? existing?.public_key_pem ?? null : null,
                ]
              );
              if (rotatedKey) {
                await ctx.security
                  .audit({
                    principal: {
                      id: `fed:${domain}`,
                      workspaceId: 'ws_default',
                      type: 'system',
                      username: `federation@${domain}`,
                      displayName: `Federation (${domain})`,
                      roles: ['federation'],
                      permissions: [],
                    },
                    action: 'federation.peer.key_rotated',
                    resource: domain,
                    decision: 'allow',
                    metadata: {
                      instanceFingerprint: doc.instanceFingerprint,
                      keyRotationCount: nextRotations,
                    },
                  })
                  .catch(() => {});
              }
              return rows[0] ?? null;
            }
          } catch {
            // try next candidate URL
          }
          if (conflictErr) throw conflictErr;
        }
        return null;
      };

      const MAX_OUTBOX_TTL_MS = 24 * 60 * 60_000; // 24-hour offline peer recovery window

      const sendOutboxRow = async (
        row: OutboxRow
      ): Promise<{ ok: boolean; status: 'delivered' | 'pending' | 'dead'; remoteId?: string; error?: string; alreadyAccepted?: boolean }> => {
        const messagingCap = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        const parsedPayload = JSON.parse(row.payload_json) as Record<string, unknown>;
        const notifyStatus = async (status: 'delivered' | 'dead', code?: string, error?: string) => {
          if (!messagingCap?.onOutboxDeliveryStatus) return;
          await messagingCap
            .onOutboxDeliveryStatus({
              eventType: row.event_type,
              targetDomain: row.target_domain,
              payload: parsedPayload,
              status,
              code,
              error,
            })
            .catch(() => {});
        };

        const identity = await deps.getInstanceIdentity();
        if (!identity.federationEnabled) {
          return { ok: false, status: 'pending', error: 'Federation is disabled locally' };
        }
        if (!identity.publicDomain) {
          await notifyStatus('dead', 'policy_denied', 'Local publicDomain is not configured');
          return { ok: false, status: 'dead', error: 'Local publicDomain is not configured' };
        }
        const policy = isDomainAllowed(row.target_domain, identity);
        if (!policy.allowed) {
          await ctx.db.query(
            `UPDATE federation_outbox SET status = 'dead', attempts = attempts + 1, last_error = $1, updated_at = NOW() WHERE id = $2`,
            [policy.reason ?? 'Policy denied', row.id]
          );
          await notifyStatus('dead', 'policy_denied', policy.reason ?? 'Policy denied');
          return { ok: false, status: 'dead', error: policy.reason };
        }

        // Enforce 24h recovery window: stop retrying expired offline messages cleanly
        const createdMs = new Date(row.created_at).getTime();
        if (Number.isFinite(createdMs) && Date.now() - createdMs > MAX_OUTBOX_TTL_MS) {
          const expReason = '超过 24 小时对方站点仍未恢复，消息已过期停止补投';
          await ctx.db.query(
            `UPDATE federation_outbox SET status = 'dead', attempts = attempts + 1, last_error = $1, updated_at = NOW() WHERE id = $2`,
            [expReason, row.id]
          );
          await notifyStatus('dead', 'expired', expReason);
          return { ok: false, status: 'dead', error: expReason };
        }

        // Revocation-aware retry guard: re-verify sender membership & contact status BEFORE retrying queued delivery!
        if (Number(row.attempts ?? 0) > 0 && messagingCap?.verifyOutboxDeliveryAllowed) {
          const guardRes = await messagingCap
            .verifyOutboxDeliveryAllowed({
              eventType: row.event_type,
              targetDomain: row.target_domain,
              payload: parsedPayload,
            })
            .catch(() => ({ allow: true as const }));
          if (!guardRes.allow) {
            const denyReason = guardRes.reason ?? '权限已撤销，停止补投';
            await ctx.db.query(
              `UPDATE federation_outbox SET status = 'dead', attempts = attempts + 1, last_error = $1, updated_at = NOW() WHERE id = $2`,
              [denyReason, row.id]
            );
            await notifyStatus('dead', guardRes.code ?? 'permission_revoked', denyReason);
            return { ok: false, status: 'dead', error: denyReason };
          }
        }

        const targetDomain = normalizeDomain(row.target_domain);
        assertSafeRemoteDomain(targetDomain, usingCustomFetch);

        const privateKeyPem = await deps.getInstancePrivateKeyPem();
        const envelope = {
          id: row.id,
          eventType: row.event_type,
          payload: parsedPayload,
        };
        const rawBody = JSON.stringify(envelope);
        const inboxPath = '/api/federation/v1/inbox';
        const signedHeaders = signHttpRequest({
          method: 'POST',
          path: inboxPath,
          body: rawBody,
          origin: identity.publicDomain,
          privateKeyPem,
        });

        try {
          const url = `${buildRemoteBaseUrl(targetDomain)}${inboxPath}`;
          const res = await httpFetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...signedHeaders,
            },
            body: rawBody,
            signal: AbortSignal.timeout(8_000),
          });

          if (res.ok) {
            const data = (await res.json().catch(() => ({}))) as { remoteId?: string; alreadyAccepted?: boolean };
            await ctx.db.query(
              `UPDATE federation_outbox SET status = 'delivered', attempts = attempts + 1, last_error = NULL, updated_at = NOW() WHERE id = $1`,
              [row.id]
            );
            if (Number(row.attempts ?? 0) > 0) {
              await notifyStatus('delivered');
            }
            return { ok: true, status: 'delivered', remoteId: data.remoteId ?? row.id, alreadyAccepted: data.alreadyAccepted === true };
          }

          const errText = await res.text().catch(() => `HTTP ${res.status}`);
          const nextAttempts = Number(row.attempts ?? 0) + 1;
          const isPermanent = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
          const isExpired = Number.isFinite(createdMs) && Date.now() - createdMs > MAX_OUTBOX_TTL_MS;
          if (isPermanent || isExpired) {
            await ctx.db.query(
              `UPDATE federation_outbox SET status = 'dead', attempts = $1, last_error = $2, updated_at = NOW() WHERE id = $3`,
              [nextAttempts, `HTTP ${res.status}: ${errText.slice(0, 300)}`, row.id]
            );
            const code = isPermanent
              ? res.status === 403
                ? 'permission_revoked'
                : 'rejected_by_peer'
              : 'expired';
            if (Number(row.attempts ?? 0) > 0) {
              await notifyStatus('dead', code, `HTTP ${res.status}: ${errText.slice(0, 200)}`);
            }
            return { ok: false, status: 'dead', error: `HTTP ${res.status}: ${errText}` };
          }

          const backoffSec = Math.min(900, Math.pow(2, Math.min(nextAttempts, 10)) * 5);
          await ctx.db.query(
            `UPDATE federation_outbox
             SET status = 'pending',
                 attempts = $1,
                 last_error = $2,
                 next_retry_at = NOW() + ($3 || ' seconds')::interval,
                 updated_at = NOW()
             WHERE id = $4`,
            [nextAttempts, `HTTP ${res.status}: ${errText.slice(0, 300)}`, String(backoffSec), row.id]
          );
          return { ok: false, status: 'pending', error: `HTTP ${res.status}: ${errText}` };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const nextAttempts = Number(row.attempts ?? 0) + 1;
          const isExpired = Number.isFinite(createdMs) && Date.now() - createdMs > MAX_OUTBOX_TTL_MS;
          const status = isExpired ? 'dead' : 'pending';
          const backoffSec = Math.min(900, Math.pow(2, Math.min(nextAttempts, 10)) * 5);
          await ctx.db.query(
            `UPDATE federation_outbox
             SET status = $1,
                 attempts = $2,
                 last_error = $3,
                 next_retry_at = NOW() + ($4 || ' seconds')::interval,
                 updated_at = NOW()
             WHERE id = $5`,
            [status, nextAttempts, msg.slice(0, 300), String(backoffSec), row.id]
          );
          if (status === 'dead' && Number(row.attempts ?? 0) > 0) {
            await notifyStatus('dead', 'expired', msg.slice(0, 200));
          }
          return { ok: false, status, error: msg };
        }
      };

      const federationCap: FederationRuntimeCapabilityV1 = {
        isEnabled(): boolean {
          const id = deps.getInstanceIdentitySync();
          return Boolean(id?.federationEnabled && id.publicDomain);
        },

        getLocalDomain(): string | null {
          const id = deps.getInstanceIdentitySync();
          return id?.publicDomain ? normalizeDomain(id.publicDomain) : null;
        },

        getLocalHandle(username: string): string | null {
          const domain = federationCap.getLocalDomain();
          if (!domain) return null;
          return formatUserHandle(username, domain);
        },

        async resolveLocalPublicUser(username: string) {
          const identity = await deps.getInstanceIdentity();
          if (!identity.federationEnabled || !identity.publicDomain) return null;
          const contactsCap = ctx.capabilities.get<ContactsCapabilityV1>('cap:contacts/v1');
          if (!contactsCap) return null;
          const user = await contactsCap.resolveLocalUserByUsername(username);
          if (!user) return null;
          const domain = normalizeDomain(identity.publicDomain);
          return {
            username: user.username,
            displayName: user.displayName,
            domain,
            handle: formatUserHandle(user.username, domain),
          };
        },

        async resolveRemoteUser(handle: string): Promise<FederatedIdentity | null> {
          const identity = await deps.getInstanceIdentity();
          if (!identity.federationEnabled) return null;
          const parsed = parseUserHandle(handle, identity.publicDomain);
          if (!parsed || !parsed.isRemote) return null;
          const policy = isDomainAllowed(parsed.domain, identity);
          if (!policy.allowed) return null;
          assertSafeRemoteDomain(parsed.domain, usingCustomFetch);

          const peer = await discoverPeer(parsed.domain);
          const dirTemplate = peer?.directory_path || '/api/federation/v1/users/:username';
          const dirPath = dirTemplate.replace(':username', encodeURIComponent(parsed.username));
          try {
            const res = await httpFetch(`${buildRemoteBaseUrl(parsed.domain)}${dirPath}`, {
              method: 'GET',
              headers: { Accept: 'application/json' },
              signal: AbortSignal.timeout(8_000),
            });
            if (!res.ok) return null;
            const data = (await res.json()) as {
              user?: { username: string; displayName: string; domain: string; handle: string };
            };
            if (!data.user) return null;
            return {
              handle: data.user.handle || formatUserHandle(data.user.username, parsed.domain),
              username: data.user.username,
              domain: normalizeDomain(data.user.domain || parsed.domain),
              displayName: data.user.displayName || data.user.username,
              publicKeyPem: peer?.public_key_pem,
            };
          } catch {
            return null;
          }
        },

        async deliverSignedEvent(
          targetDomainRaw: string,
          eventType: string,
          payload: Record<string, unknown>
        ): Promise<{ ok: boolean; remoteId?: string; rejected?: boolean; alreadyAccepted?: boolean }> {
          const identity = await deps.getInstanceIdentity();
          if (!identity.federationEnabled || !identity.publicDomain) {
            return { ok: false };
          }
          const targetDomain = normalizeDomain(targetDomainRaw);
          const policy = isDomainAllowed(targetDomain, identity);
          if (!policy.allowed) {
            const err = new Error(policy.reason ?? 'Federation domain policy denied');
            err.name = 'PermissionDeniedError';
            throw err;
          }

          const outboxId = `fob_${randomUUID().slice(0, 12)}`;
          const rows = await ctx.db.query<OutboxRow>(
            `INSERT INTO federation_outbox
             (id, target_domain, event_type, payload_json, status, attempts, next_retry_at, created_at, updated_at)
             VALUES ($1, $2, $3, $4, 'pending', 0, NOW(), NOW(), NOW())
             RETURNING *`,
            [outboxId, targetDomain, eventType, JSON.stringify(payload)]
          );
          const attempt = await sendOutboxRow(rows[0]!);
          return { ok: attempt.ok, remoteId: attempt.remoteId, rejected: attempt.status === 'dead', alreadyAccepted: attempt.alreadyAccepted };
        },

        async handleInboundInbox({ rawBody, headers, path = '/api/federation/v1/inbox' }) {
          const identity = await deps.getInstanceIdentity();
          if (!identity.federationEnabled) {
            return { status: 404, body: { error: 'Federation is disabled on this instance' } };
          }

          const readHeader = (name: string): string => {
            for (const [k, v] of Object.entries(headers)) {
              if (k.toLowerCase() === name) {
                return Array.isArray(v) ? (v[0] ?? '').trim() : (v ?? '').trim();
              }
            }
            return '';
          };

          const origin = normalizeDomain(readHeader('x-nebulaloom-origin'));
          const nonce = readHeader('x-nebulaloom-nonce');
          if (!origin || !nonce) {
            return { status: 401, body: { error: 'Missing federation origin or nonce headers' } };
          }

          const policy = isDomainAllowed(origin, identity);
          if (!policy.allowed) {
            return { status: 403, body: { error: policy.reason ?? 'Origin domain blocked by policy' } };
          }

          let peer: PeerRow | null = null;
          try {
            peer = await discoverPeer(origin);
          } catch (err) {
            return {
              status: 403,
              body: { error: err instanceof Error ? err.message : `Peer fingerprint verification failed for "${origin}"` },
            };
          }
          if (!peer) {
            return {
              status: 401,
              body: { error: `Unable to discover Ed25519 identity for origin "${origin}"` },
            };
          }

          let verifyRes = verifyHttpRequestSignature({
            method: 'POST',
            path,
            body: rawBody,
            headers,
            trustedPublicKeyPem: peer.public_key_pem,
          });
          // Retry once with fresh peer discovery in case remote rotated keys (same fingerprint required!)
          if (!verifyRes.valid && /Invalid Ed25519/i.test(verifyRes.reason ?? '')) {
            let refreshed: PeerRow | null = null;
            try {
              refreshed = await discoverPeer(origin, { forceRefresh: true });
            } catch (err) {
              return {
                status: 403,
                body: { error: err instanceof Error ? err.message : 'Peer fingerprint conflict' },
              };
            }
            if (refreshed && refreshed.public_key_pem !== peer.public_key_pem) {
              peer = refreshed;
              verifyRes = verifyHttpRequestSignature({
                method: 'POST',
                path,
                body: rawBody,
                headers,
                trustedPublicKeyPem: peer.public_key_pem,
              });
            }
          }
          if (!verifyRes.valid) {
            return { status: 401, body: { error: verifyRes.reason ?? 'Invalid federation signature' } };
          }

          // Persistent replay protection across restarts (returns 409 Conflict on duplicate nonce)
          const insertedNonce = await ctx.db.query<{ nonce: string }>(
            `INSERT INTO federation_nonces (origin, nonce, seen_at)
             VALUES ($1, $2, NOW())
             ON CONFLICT (origin, nonce) DO NOTHING
             RETURNING nonce`,
            [origin, nonce]
          );
          if (insertedNonce.length === 0) {
            return { status: 409, body: { error: 'Replayed federation nonce detected' } };
          }

          // Best-effort prune of old nonces (> 15 min)
          void ctx.db
            .query(`DELETE FROM federation_nonces WHERE seen_at < NOW() - INTERVAL '15 minutes'`)
            .catch(() => {});

          let envelope: { id?: string; eventType?: string; payload?: Record<string, unknown> };
          try {
            envelope = JSON.parse(rawBody) as {
              id?: string;
              eventType?: string;
              payload?: Record<string, unknown>;
            };
          } catch {
            return { status: 400, body: { error: 'Invalid JSON federation envelope' } };
          }

          const eventType = String(envelope.eventType ?? '').trim();
          const payload = (envelope.payload ?? {}) as Record<string, unknown>;
          if (!eventType) {
            return { status: 400, body: { error: 'Missing eventType' } };
          }

          const localDomain = normalizeDomain(identity.publicDomain || 'local');
          const contactsCap = ctx.capabilities.get<ContactsCapabilityV1>('cap:contacts/v1');
          const messagingCap = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');

          const systemActor = {
            id: `fed:${origin}`,
            workspaceId: 'ws_default',
            type: 'system' as const,
            username: `federation@${origin}`,
            displayName: `Federation (${origin})`,
            roles: ['federation'],
            permissions: [],
          };

          if (eventType === 'friend.request') {
            if (!contactsCap) return { status: 503, body: { error: 'Contacts capability unavailable' } };
            const targetUsername = String(payload.targetUsername ?? '').trim();
            const fromUsername = String(payload.fromUsername ?? '').trim();
            const fromDisplayName = String(payload.fromDisplayName ?? fromUsername).trim();
            const fromHandle = formatUserHandle(fromUsername, origin);
            const rec = await contactsCap.ingestRemoteContactRequest({
              requestId: typeof payload.requestId === 'string' ? payload.requestId : undefined,
              targetUsername,
              fromHandle,
              fromUsername,
              fromDomain: origin,
              fromDisplayName,
              note: typeof payload.note === 'string' ? payload.note : undefined,
            });
            if (!rec) return { status: 404, body: { error: `Target user "${targetUsername}" not found` } };
            await ctx.security.audit({
              principal: systemActor,
              action: 'federation.inbox.friend_request',
              resource: `${origin}->${targetUsername}`,
              decision: 'allow',
            });
            return { status: 200, body: { ok: true, remoteId: rec.id, alreadyAccepted: rec.status === 'accepted' } };
          }

          if (eventType === 'friend.accept') {
            if (!contactsCap) return { status: 503, body: { error: 'Contacts capability unavailable' } };
            const targetUsername = String(payload.targetUsername ?? '').trim();
            const fromUsername = String(payload.fromUsername ?? '').trim();
            const fromDisplayName = String(payload.fromDisplayName ?? fromUsername).trim();
            const fromHandle = formatUserHandle(fromUsername, origin);
            const rec = await contactsCap.ingestRemoteContactAccept({
              requestId: typeof payload.requestId === 'string' ? payload.requestId : undefined,
              targetUsername,
              fromHandle,
              fromUsername,
              fromDomain: origin,
              fromDisplayName,
            });
            if (!rec) return { status: 404, body: { error: `Target user "${targetUsername}" not found` } };
            await ctx.security.audit({
              principal: systemActor,
              action: 'federation.inbox.friend_accept',
              resource: `${origin}->${targetUsername}`,
              decision: 'allow',
            });
            return { status: 200, body: { ok: true, remoteId: rec.id } };
          }

          if (eventType === 'dm.message') {
            if (!contactsCap || !messagingCap?.ensureExternalChannel || !messagingCap?.ingestFederatedMessage) {
              return { status: 503, body: { error: 'Messaging/Contacts capability unavailable' } };
            }
            const targetUsername = String(payload.targetUsername ?? '').trim();
            const fromUsername = String(payload.fromUsername ?? '').trim();
            const fromDisplayName = String(payload.fromDisplayName ?? fromUsername).trim();
            const fromHandle = formatUserHandle(fromUsername, origin);
            const target = await contactsCap.resolveLocalUserByUsername(targetUsername);
            if (!target) return { status: 404, body: { error: `Target user "${targetUsername}" not found` } };
            const accepted = await contactsCap.isAcceptedContact(target.id, fromHandle);
            if (!accepted) {
              return { status: 403, body: { error: 'Sender is not an accepted contact of recipient' } };
            }
            const targetHandle = formatUserHandle(target.username, localDomain);
            const channelId = computeDmChannelId(targetHandle, fromHandle);
            await messagingCap.ensureExternalChannel({
              channelId,
              type: 'direct',
              name: fromDisplayName,
              memberIds: [target.id, fromHandle],
              createdBy: fromHandle,
              hostDomain: origin,
              externalDomains: [localDomain, origin],
              remoteChannelId: String(payload.channelId ?? channelId),
            });
            const msg = await messagingCap.ingestFederatedMessage({
              channelId,
              senderId: fromHandle,
              senderName: `${fromDisplayName} (${origin})`,
              text: typeof payload.text === 'string' ? payload.text : '',
              attachments: Array.isArray(payload.attachments)
                ? (payload.attachments as MessagingAttachment[])
                : undefined,
              remoteSeq: typeof payload.seq === 'number' ? payload.seq : undefined,
              clientMsgId: typeof envelope.id === 'string' ? `fed:${origin}:${envelope.id}` : undefined,
            });
            await ctx.security.audit({
              principal: systemActor,
              action: 'federation.inbox.dm_message',
              resource: channelId,
              decision: 'allow',
            });
            return { status: 200, body: { ok: true, remoteId: msg.messageId, seq: msg.seq, alreadyAccepted: msg.deduplicated === true } };
          }

          if (eventType === 'group.invite') {
            if (!contactsCap || !messagingCap?.ensureExternalChannel) {
              return { status: 503, body: { error: 'Messaging/Contacts capability unavailable' } };
            }
            const channelId = String(payload.channelId ?? '').trim();
            const name = String(payload.name ?? 'External Group').trim();
            const hostDomain = normalizeDomain(String(payload.hostDomain ?? origin));
            const creatorHandle = String(payload.creatorHandle ?? `@unknown@${origin}`).toLowerCase();
            const targetUsernames = Array.isArray(payload.targetUsernames)
              ? payload.targetUsernames.map(String)
              : [];
            const externalDomains = Array.isArray(payload.externalDomains)
              ? payload.externalDomains.map(String)
              : [localDomain, hostDomain];
            if (!channelId || hostDomain !== origin) {
              return { status: 400, body: { error: 'Invalid group.invite channelId or hostDomain' } };
            }
            const localMemberIds: string[] = [];
            for (const uname of targetUsernames) {
              const u = await contactsCap.resolveLocalUserByUsername(uname);
              if (u && (await contactsCap.isAcceptedContact(u.id, creatorHandle))) {
                localMemberIds.push(u.id);
              }
            }
            if (localMemberIds.length === 0) {
              return { status: 403, body: { error: 'No eligible local accepted contacts for group invite' } };
            }
            await messagingCap.ensureExternalChannel({
              channelId,
              type: 'group',
              name,
              memberIds: [...localMemberIds, creatorHandle],
              createdBy: creatorHandle,
              hostDomain,
              externalDomains: Array.from(new Set([...externalDomains, localDomain, hostDomain])),
              remoteChannelId: channelId,
            });
            await ctx.security.audit({
              principal: systemActor,
              action: 'federation.inbox.group_invite',
              resource: channelId,
              decision: 'allow',
            });
            return { status: 200, body: { ok: true, remoteId: channelId } };
          }

          if (eventType === 'group.message.submit') {
            // Host-Authoritative group message submission: verify membership, sequence locally, fan out to other remote domains
            if (!messagingCap?.getExternalChannel || !messagingCap?.ingestFederatedMessage) {
              return { status: 503, body: { error: 'Messaging capability unavailable' } };
            }
            const channelId = String(payload.channelId ?? '').trim();
            const fromUsername = String(payload.fromUsername ?? '').trim();
            const fromDisplayName = String(payload.fromDisplayName ?? fromUsername).trim();
            const fromHandle = formatUserHandle(fromUsername, origin);
            const ch = await messagingCap.getExternalChannel(channelId);
            if (!ch || ch.type !== 'group') {
              return { status: 404, body: { error: `External group "${channelId}" not found on host` } };
            }
            if (normalizeDomain(ch.hostDomain) !== localDomain) {
              return { status: 403, body: { error: 'This instance is not the host of the group' } };
            }
            const isMember = ch.memberIds.some((m) => m.toLowerCase() === fromHandle.toLowerCase());
            if (!isMember) {
              return { status: 403, body: { error: `Sender "${fromHandle}" is not a member of group "${channelId}"` } };
            }
            const saved = await messagingCap.ingestFederatedMessage({
              channelId,
              senderId: fromHandle,
              senderName: `${fromDisplayName} (${origin})`,
              text: typeof payload.text === 'string' ? payload.text : '',
              attachments: Array.isArray(payload.attachments)
                ? (payload.attachments as MessagingAttachment[])
                : undefined,
              clientMsgId: typeof envelope.id === 'string' ? `fed:${origin}:${envelope.id}` : undefined,
            });

            if (saved.deduplicated) {
              return { status: 200, body: { ok: true, remoteId: saved.messageId, seq: saved.seq, alreadyAccepted: true } };
            }

            // Fan out authoritative message to all OTHER remote member domains (excluding origin)
            const remoteByDomain = new Map<string, string[]>();
            for (const m of ch.memberIds) {
              if (!m.startsWith('@')) continue;
              const p = parseUserHandle(m, localDomain);
              if (!p || !p.isRemote || p.domain === origin) continue;
              const list = remoteByDomain.get(p.domain) ?? [];
              list.push(p.username);
              remoteByDomain.set(p.domain, list);
            }
            for (const [remoteDomain, usernames] of remoteByDomain.entries()) {
              await federationCap
                .deliverSignedEvent(remoteDomain, 'group.message.deliver', {
                  channelId,
                  groupName: ch.name,
                  hostDomain: localDomain,
                  fromHandle,
                  fromDisplayName: `${fromDisplayName} (${origin})`,
                  text: typeof payload.text === 'string' ? payload.text : '',
                  attachments: payload.attachments,
                  seq: saved.seq,
                  targetUsernames: usernames,
                })
                .catch(() => {});
            }

            await ctx.security.audit({
              principal: systemActor,
              action: 'federation.inbox.group_submit',
              resource: channelId,
              decision: 'allow',
              metadata: { fromHandle, seq: saved.seq },
            });
            return { status: 200, body: { ok: true, remoteId: saved.messageId, seq: saved.seq } };
          }

          if (eventType === 'group.message.deliver') {
            if (!contactsCap || !messagingCap?.ensureExternalChannel || !messagingCap?.ingestFederatedMessage) {
              return { status: 503, body: { error: 'Messaging/Contacts capability unavailable' } };
            }
            const channelId = String(payload.channelId ?? '').trim();
            const groupName = String(payload.groupName ?? 'External Group').trim();
            const hostDomain = normalizeDomain(String(payload.hostDomain ?? origin));
            const fromHandle = String(payload.fromHandle ?? `@unknown@${origin}`).toLowerCase();
            const fromDisplayName = String(payload.fromDisplayName ?? fromHandle).trim();
            const targetUsernames = Array.isArray(payload.targetUsernames)
              ? payload.targetUsernames.map(String)
              : [];
            if (!channelId || hostDomain !== origin) {
              return { status: 403, body: { error: 'Only the authoritative host domain may deliver group messages' } };
            }
            const localMemberIds: string[] = [];
            for (const uname of targetUsernames) {
              const u = await contactsCap.resolveLocalUserByUsername(uname);
              if (u) localMemberIds.push(u.id);
            }
            const existing = await messagingCap.getExternalChannel?.(channelId);
            if (existing && existing.type !== 'group') {
              return { status: 403, body: { error: 'Group delivery requires a group channel' } };
            }
            if (!existing && localMemberIds.length === 0) {
              return { status: 404, body: { error: 'No matching local group or members' } };
            }
            if (!existing) {
              await messagingCap.ensureExternalChannel({
                channelId,
                type: 'group',
                name: groupName,
                memberIds: [...localMemberIds, fromHandle],
                createdBy: fromHandle,
                hostDomain,
                externalDomains: [localDomain, hostDomain],
                remoteChannelId: channelId,
              });
            }
            const saved = await messagingCap.ingestFederatedMessage({
              channelId,
              senderId: fromHandle,
              senderName: fromDisplayName.includes(origin) ? fromDisplayName : `${fromDisplayName} (${origin})`,
              text: typeof payload.text === 'string' ? payload.text : '',
              attachments: Array.isArray(payload.attachments)
                ? (payload.attachments as MessagingAttachment[])
                : undefined,
              remoteSeq: typeof payload.seq === 'number' ? payload.seq : undefined,
              clientMsgId: typeof envelope.id === 'string' ? `fed:${origin}:${envelope.id}` : undefined,
            });
            return { status: 200, body: { ok: true, remoteId: saved.messageId, seq: saved.seq, alreadyAccepted: saved.deduplicated === true } };
          }

          if (eventType === 'doc.share') {
            if (!contactsCap || !messagingCap?.ensureExternalChannel || !messagingCap?.ingestFederatedMessage) {
              return { status: 503, body: { error: 'Messaging/Contacts capability unavailable' } };
            }
            const targetUsername = String(payload.targetUsername ?? '').trim();
            const fromHandle = String(payload.fromHandle ?? '').toLowerCase();
            const fromDisplayName = String(payload.fromDisplayName ?? fromHandle).trim();
            const docTitle = String(payload.docTitle ?? 'Shared Document').trim();
            const accessLevel = payload.accessLevel === 'edit' ? 'edit' : 'view';
            const target = await contactsCap.resolveLocalUserByUsername(targetUsername);
            if (!target) return { status: 404, body: { error: `Target user "${targetUsername}" not found` } };
            if (!(await contactsCap.isAcceptedContact(target.id, fromHandle))) {
              return { status: 403, body: { error: 'Sender is not an accepted contact' } };
            }
            const targetHandle = formatUserHandle(target.username, localDomain);
            const channelId = computeDmChannelId(targetHandle, fromHandle);
            await messagingCap.ensureExternalChannel({
              channelId,
              type: 'direct',
              name: fromDisplayName,
              memberIds: [target.id, fromHandle],
              createdBy: fromHandle,
              hostDomain: origin,
              externalDomains: [localDomain, origin],
              remoteChannelId: channelId,
            });
            const saved = await messagingCap.ingestFederatedMessage({
              channelId,
              senderId: fromHandle,
              senderName: `${fromDisplayName} (${origin})`,
              text: `📄 [跨站点文档共享] ${fromDisplayName} 授权你${accessLevel === 'edit' ? '编辑' : '查看'}文档「${docTitle}」（来源站点：${origin}）`,
            });
            return { status: 200, body: { ok: true, remoteId: saved.messageId } };
          }

          return { status: 400, body: { error: `Unsupported federation eventType "${eventType}"` } };
        },

        async listOutbox(limit = 50): Promise<FederationOutboxRecord[]> {
          const rows = await ctx.db.query<OutboxRow>(
            'SELECT * FROM federation_outbox ORDER BY created_at DESC LIMIT $1',
            [Math.min(200, Math.max(1, limit))]
          );
          return rows.map(formatOutbox);
        },

        async getOutboxSummary() {
          const rows = await ctx.db.query<{ status: string; cnt: string | number }>(
            'SELECT status, COUNT(*) AS cnt FROM federation_outbox GROUP BY status'
          );
          const out = { pending: 0, delivered: 0, dead: 0 };
          for (const r of rows) {
            if (r.status === 'pending') out.pending = Number(r.cnt ?? 0);
            else if (r.status === 'delivered') out.delivered = Number(r.cnt ?? 0);
            else if (r.status === 'dead') out.dead = Number(r.cnt ?? 0);
          }
          return out;
        },

        async flushOutbox(opts?: { ignoreBackoff?: boolean }) {
          const identity = await deps.getInstanceIdentity();
          if (!identity.federationEnabled) {
            return { attempted: 0, delivered: 0, pending: 0, dead: 0 };
          }
          const rows = opts?.ignoreBackoff
            ? await ctx.db.query<OutboxRow>(
                `SELECT * FROM federation_outbox WHERE status = 'pending' ORDER BY created_at ASC LIMIT 50`
              )
            : await ctx.db.query<OutboxRow>(
                `SELECT * FROM federation_outbox WHERE status = 'pending' AND next_retry_at <= NOW() ORDER BY created_at ASC LIMIT 50`
              );
          let delivered = 0;
          let pending = 0;
          let dead = 0;
          for (const row of rows) {
            const res = await sendOutboxRow(row);
            if (res.status === 'delivered') delivered += 1;
            else if (res.status === 'dead') dead += 1;
            else pending += 1;
          }
          return { attempted: rows.length, delivered, pending, dead };
        },

        async listPeers() {
          const rows = await ctx.db.query<PeerRow>(
            'SELECT * FROM federation_peers ORDER BY fetched_at DESC LIMIT 100'
          );
          return rows.map((r) => ({
            domain: r.domain,
            instanceFingerprint: r.instance_fingerprint,
            publicKeyPem: r.public_key_pem,
            trustStatus:
              r.trust_status === 'fingerprint_conflict'
                ? ('fingerprint_conflict' as const)
                : ('trusted' as const),
            keyRotationCount: Number(r.key_rotation_count ?? 0),
            conflictFingerprint: r.conflict_fingerprint ?? null,
            fetchedAt: isoStr(r.fetched_at),
          }));
        },

        async retrustPeer(domainRaw: string, actorPrincipal) {
          const domain = normalizeDomain(domainRaw);
          await ctx.db.query('DELETE FROM federation_peers WHERE domain = $1', [domain]);
          const refreshed = await discoverPeer(domain, { forceRefresh: true });
          if (!refreshed) return null;
          await ctx.security
            .audit({
              principal: {
                id: actorPrincipal?.id || 'system:admin',
                workspaceId: actorPrincipal?.workspaceId || 'ws_default',
                type: 'user',
                username: actorPrincipal?.id || 'admin',
                displayName: actorPrincipal?.displayName || 'Admin',
                roles: ['owner'],
                permissions: ['*'],
              },
              action: 'federation.peer.retrusted',
              resource: domain,
              decision: 'allow',
              metadata: { instanceFingerprint: refreshed.instance_fingerprint },
            })
            .catch(() => {});
          return {
            domain: refreshed.domain,
            instanceFingerprint: refreshed.instance_fingerprint,
            publicKeyPem: refreshed.public_key_pem,
            trustStatus: 'trusted' as const,
            keyRotationCount: Number(refreshed.key_rotation_count ?? 0),
            conflictFingerprint: null,
            fetchedAt: isoStr(refreshed.fetched_at),
          };
        },
      };

      ctx.capabilities.register('cap:federation/v1', federationCap, {
        priority: 100,
        providerKey: 'official.federation',
      });

      ctx.actions.register('list_peers', async (_payload, { principal }) => {
        ctx.security.assertPermission(principal, 'core.plugins.manage');
        return { peers: await federationCap.listPeers?.() };
      });

      ctx.actions.register('retrust_peer', async (payload, { principal }) => {
        ctx.security.assertPermission(principal, 'core.plugins.manage');
        const domain = String(payload.domain ?? '').trim();
        if (!domain) throw new Error('缺少 peer domain');
        const peer = await federationCap.retrustPeer?.(domain, {
          id: principal.id,
          workspaceId: principal.workspaceId,
          displayName: principal.displayName,
        });
        return { ok: Boolean(peer), peer };
      });

      ctx.actions.register('list_outbox', async (payload, { principal }) => {
        ctx.security.assertPermission(principal, 'core.plugins.manage');
        const limit = Number(payload.limit ?? 50) || 50;
        const [items, summary] = await Promise.all([
          federationCap.listOutbox(limit),
          federationCap.getOutboxSummary(),
        ]);
        return { items, summary };
      });

      ctx.actions.register('flush_outbox', async (payload, { principal }) => {
        ctx.security.assertPermission(principal, 'core.plugins.manage');
        const ignoreBackoff = payload.ignoreBackoff !== false;
        const result = await federationCap.flushOutbox({ ignoreBackoff });
        return result;
      });

      const retryTimer = setInterval(() => {
        if (!federationCap.isEnabled()) return;
        void federationCap.flushOutbox({ ignoreBackoff: false }).catch((err) => {
          ctx.logger.warn('Federation outbox flush failed', { error: String(err) });
        });
      }, 30_000);
      retryTimer.unref?.();
      outboxTimers.set(ctx, retryTimer);
    },

    async teardown(ctx) {
      const timer = outboxTimers.get(ctx);
      if (timer) {
        clearInterval(timer);
        outboxTimers.delete(ctx);
      }
    },
  });
}

export const federationPlugin = createFederationPlugin({
  getInstanceIdentity: async () => ({
    publicDomain: '',
    instanceFingerprint: 'unbound',
    publicKeyPem: '',
    federationEnabled: false,
    allowlistDomains: [],
    denylistDomains: [],
    updatedAt: new Date().toISOString(),
  }),
  getInstanceIdentitySync: () => null,
  getInstancePrivateKeyPem: async () => {
    throw new Error('Federation plugin must be instantiated via createFederationPlugin(deps)');
  },
});
