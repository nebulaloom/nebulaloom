import { randomBytes } from 'node:crypto';
import type { Context, Hono } from 'hono';
import type { Principal } from '@nebulaloom/protocol';
import type { NebulaLoomKernel } from '@nebulaloom/kernel';
import {
  isPrivateOrReservedIp,
  signHttpRequest,
  verifyHttpRequestSignature,
} from '@nebulaloom/security';

export interface FederationConnectDeps {
  kernel: NebulaLoomKernel;
  extractToken: (c: Context) => string | null;
  requirePrincipal: (
    c: Context,
    opts?: { allowMustChangePassword?: boolean }
  ) => Promise<Principal>;
  assertServerSuperAdmin: (principal: Principal, actionLabel: string) => void;
  applySessionCookie: (c: Context, token: string) => void;
  handleError: (c: Context, err: unknown) => Response;
  federationFetchFn?: typeof fetch;
}

function normalizeDomain(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^nl-fed:\/\//, '')
    .replace(/\/.*$/, '');
}

function buildRemoteBaseUrl(domain: string): string {
  const norm = normalizeDomain(domain);
  const isLocal = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(norm);
  return `${isLocal ? 'http' : 'https'}://${norm}`;
}

function assertSafeRemoteDomain(domain: string, usingCustomFetch: boolean): void {
  const host = domain.split(':')[0]!.trim().toLowerCase();
  if (!host || !/^[a-z0-9.-]+$/.test(host)) {
    throw new Error(`无效的联邦站点域名：${domain}`);
  }
  if (!usingCustomFetch && (host === 'localhost' || isPrivateOrReservedIp(host))) {
    throw new Error(`SSRF 防护拦截：禁止联邦请求内网或本机地址 (${domain})`);
  }
}

/**
 * Parses universal cross-site or local org invite strings:
 * - `nl-fed://app.nebulaloom.com/NL-ABCD-1234`
 * - `https://app.nebulaloom.com/?fedInvite=NL-ABCD-1234`
 * - `https://app.nebulaloom.com/join?code=NL-ABCD-1234`
 * - `NL-ABCD-1234@app.nebulaloom.com`
 * - `NL-ABCD-1234` (local invite)
 */
export function parseUniversalOrgInvite(raw: string): {
  remoteDomain: string | null;
  inviteCode: string;
} | null {
  const cleaned = String(raw ?? '').trim();
  if (!cleaned) return null;

  if (/^nl-fed:\/\//i.test(cleaned)) {
    const rest = cleaned.replace(/^nl-fed:\/\//i, '');
    const slash = rest.indexOf('/');
    if (slash > 0) {
      const domain = normalizeDomain(rest.slice(0, slash));
      const code = rest.slice(slash + 1).trim().toUpperCase();
      if (domain && code) return { remoteDomain: domain, inviteCode: code };
    }
  }

  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const u = new URL(cleaned);
      const code = (
        u.searchParams.get('fedInvite') ||
        u.searchParams.get('inviteCode') ||
        u.searchParams.get('code') ||
        ''
      )
        .trim()
        .toUpperCase();
      if (code) return { remoteDomain: normalizeDomain(u.host), inviteCode: code };
    } catch {
      // ignore
    }
  }

  const atIdx = cleaned.indexOf('@');
  if (atIdx > 0 && !cleaned.includes(' ')) {
    const code = cleaned.slice(0, atIdx).trim().toUpperCase();
    const domain = normalizeDomain(cleaned.slice(atIdx + 1));
    if (code && domain) return { remoteDomain: domain, inviteCode: code };
  }

  return { remoteDomain: null, inviteCode: cleaned.toUpperCase() };
}

/**
 * Registers zero-friction, Ed25519-signed Cross-Site Federation Onboarding & Org Join routes:
 * - 1-click official network connect + bidirectional handshake diagnostics
 * - Universal cross-site org invite (`nl-fed://<domain>/<code>`) join with zero duplicate password
 * - Per-workspace external access policies (`open` / `allowlist` / `closed`)
 * - 1-click Zero-Password Ed25519 Federated SSO Handoff for joined external orgs
 */
export interface FederationS2sHandle {
  normalizeDomain: (raw: string) => string;
  buildRemoteBaseUrl: (domain: string) => string;
  verifyInboundSignedRequest: (
    c: Context,
    path: string
  ) => Promise<{ originDomain: string; rawBody: string; parsedBody: Record<string, unknown> }>;
  sendSignedS2sPost: <T>(
    targetDomain: string,
    path: string,
    bodyObj: Record<string, unknown>
  ) => Promise<T>;
  listPinnedPeers?: () => Promise<Array<{
    domain: string;
    instanceFingerprint: string;
    trustStatus: string;
    conflictFingerprint: string | null;
    keyRotationCount: number;
    updatedAt: string;
  }>>;
  retrustPinnedPeer?: (domain: string) => Promise<void>;
}

export async function registerFederationConnectRoutes(
  app: Hono,
  deps: FederationConnectDeps
): Promise<FederationS2sHandle> {
  const {
    kernel,
    requirePrincipal,
    assertServerSuperAdmin,
    applySessionCookie,
    handleError,
    federationFetchFn,
  } = deps;

  const usingCustomFetch = Boolean(federationFetchFn);
  const httpFetch = federationFetchFn ?? fetch;
  const db = kernel.db.backend;

  await db.coreExec(`
    CREATE TABLE IF NOT EXISTS core_federation_pinned_peers (
      domain TEXT PRIMARY KEY,
      instance_fingerprint TEXT NOT NULL,
      public_key_pem TEXT NOT NULL,
      trust_status TEXT NOT NULL DEFAULT 'trusted',
      conflict_fingerprint TEXT,
      key_rotation_count INT NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const isOriginAllowedByInstance = async (
    originDomain: string
  ): Promise<{ allowed: boolean; reason?: string }> => {
    const id = await kernel.getInstanceIdentity();
    if (!id.federationEnabled) {
      return { allowed: false, reason: '目标站点尚未开启星云联邦互联' };
    }
    const norm = normalizeDomain(originDomain);
    if (id.denylistDomains.some((d) => normalizeDomain(d) === norm)) {
      return { allowed: false, reason: `来源站点 ${norm} 已被平台安全策略屏蔽` };
    }
    if (
      id.allowlistDomains.length > 0 &&
      !id.allowlistDomains.some((d) => normalizeDomain(d) === norm)
    ) {
      return { allowed: false, reason: `来源站点 ${norm} 不在目标站点的互联白名单内` };
    }
    return { allowed: true };
  };

  const fetchWellKnown = async (
    remoteDomain: string
  ): Promise<{
    domain: string;
    instanceFingerprint: string;
    publicKeyPem: string;
    endpoints?: Record<string, string>;
  }> => {
    const norm = normalizeDomain(remoteDomain);
    assertSafeRemoteDomain(norm, usingCustomFetch);
    const res = await httpFetch(`${buildRemoteBaseUrl(norm)}/.well-known/nebulaloom-federation.json`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      throw new Error(`无法获取对方站点 (${norm}) 的联邦身份文档（HTTP ${res.status}）`);
    }
    const doc = (await res.json()) as {
      domain?: string;
      instanceFingerprint?: string;
      publicKeyPem?: string;
      endpoints?: Record<string, string>;
    };
    if (!doc.publicKeyPem || !doc.instanceFingerprint) {
      throw new Error(`对方站点 (${norm}) 返回的联邦身份文档格式无效`);
    }

    const existingRows = await db.coreQuery<{
      domain: string;
      instance_fingerprint: string;
      public_key_pem: string;
      trust_status: string;
      key_rotation_count: number;
    }>(`SELECT * FROM core_federation_pinned_peers WHERE domain = $1 LIMIT 1`, [norm]);
    const existing = existingRows[0];

    if (existing) {
      if (existing.trust_status === 'fingerprint_conflict' || existing.instance_fingerprint !== doc.instanceFingerprint) {
        await db.coreQuery(
          `UPDATE core_federation_pinned_peers
           SET trust_status = 'fingerprint_conflict', conflict_fingerprint = $1, updated_at = NOW()
           WHERE domain = $2`,
          [doc.instanceFingerprint, norm]
        );
        const err = new Error(
          `对端站点 (${norm}) 实例指纹发生变更（原 ${existing.instance_fingerprint.slice(0, 10)}… → 现 ${doc.instanceFingerprint.slice(0, 10)}…），已拒绝自动继承旧信任（防止域名转让/劫持），请管理员核实后重新信任`
        );
        err.name = 'PermissionDeniedError';
        throw err;
      }
      if (existing.public_key_pem !== doc.publicKeyPem) {
        const nextRot = Number(existing.key_rotation_count ?? 0) + 1;
        await db.coreQuery(
          `UPDATE core_federation_pinned_peers
           SET public_key_pem = $1, key_rotation_count = $2, updated_at = NOW()
           WHERE domain = $3`,
          [doc.publicKeyPem, nextRot, norm]
        );
      }
    } else {
      await db.coreQuery(
        `INSERT INTO core_federation_pinned_peers (domain, instance_fingerprint, public_key_pem, trust_status, key_rotation_count, updated_at)
         VALUES ($1, $2, $3, 'trusted', 0, NOW())
         ON CONFLICT (domain) DO NOTHING`,
        [norm, doc.instanceFingerprint, doc.publicKeyPem]
      );
    }

    return {
      domain: normalizeDomain(doc.domain || norm),
      instanceFingerprint: doc.instanceFingerprint,
      publicKeyPem: doc.publicKeyPem,
      endpoints: doc.endpoints,
    };
  };

  const verifyInboundSignedRequest = async (
    c: Context,
    path: string
  ): Promise<{ originDomain: string; rawBody: string; parsedBody: Record<string, unknown> }> => {
    const rawBody = await c.req.text();
    const headers: Record<string, string | undefined> = {};
    c.req.raw.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    const originDomain = normalizeDomain(headers['x-nebulaloom-origin'] ?? '');
    if (!originDomain) {
      const err = new Error('缺少联邦来源域名头 X-NebulaLoom-Origin');
      err.name = 'UnauthorizedError';
      throw err;
    }
    const policy = await isOriginAllowedByInstance(originDomain);
    if (!policy.allowed) {
      const err = new Error(policy.reason || '来源站点被拒绝');
      err.name = 'PermissionDeniedError';
      throw err;
    }
    const remoteDoc = await fetchWellKnown(originDomain);
    const verify = verifyHttpRequestSignature({
      method: 'POST',
      path,
      body: rawBody,
      headers,
      trustedPublicKeyPem: remoteDoc.publicKeyPem,
    });
    if (!verify.valid) {
      const err = new Error(`联邦 Ed25519 签名验证失败：${verify.reason || 'invalid signature'}`);
      err.name = 'UnauthorizedError';
      throw err;
    }
    let parsedBody: Record<string, unknown> = {};
    try {
      parsedBody = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
    } catch {
      parsedBody = {};
    }
    return { originDomain, rawBody, parsedBody };
  };

  const sendSignedS2sPost = async <T>(
    targetDomain: string,
    path: string,
    bodyObj: Record<string, unknown>
  ): Promise<T> => {
    const identity = await kernel.getInstanceIdentity();
    if (!identity.federationEnabled || !identity.publicDomain) {
      throw new Error('请先在本站开启星云联邦并设置公网域名后再进行跨站互联');
    }
    const normTarget = normalizeDomain(targetDomain);
    assertSafeRemoteDomain(normTarget, usingCustomFetch);
    const privateKeyPem = await kernel.getInstancePrivateKeyPem();
    const rawBody = JSON.stringify(bodyObj);
    const signedHeaders = signHttpRequest({
      method: 'POST',
      path,
      body: rawBody,
      origin: identity.publicDomain,
      privateKeyPem,
    });
    const res = await httpFetch(`${buildRemoteBaseUrl(normTarget)}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...signedHeaders,
      },
      body: rawBody,
      redirect: 'error',
      signal: AbortSignal.timeout(12_000),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new Error(String(data.error || `对方站点返回错误 HTTP ${res.status}`));
    }
    return data as T;
  };

  // ==================== 1. Bidirectional Handshake (Inbound S2S & 1-Click Quick Connect) ====================

  app.post('/api/federation/v1/handshake', async (c) => {
    try {
      const { originDomain } = await verifyInboundSignedRequest(c, '/api/federation/v1/handshake');
      const localId = await kernel.getInstanceIdentity();
      return c.json({
        ok: true,
        mutualVerified: true,
        remoteDomain: localId.publicDomain,
        instanceFingerprint: localId.instanceFingerprint,
        acceptedOrigin: originDomain,
        serverTime: new Date().toISOString(),
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/federation/quick-connect', async (c) => {
    const startedAt = Date.now();
    try {
      const principal = await requirePrincipal(c);
      assertServerSuperAdmin(principal, '执行一键联邦互联接入');
      const body = (await c.req.json().catch(() => ({}))) as {
        targetDomain?: string;
        localPublicDomain?: string;
      };
      const targetDomain = normalizeDomain(body.targetDomain || 'app.nebulaloom.com');
      const curId = await kernel.getInstanceIdentity();

      // Resolve local domain candidate (do NOT mutate federationEnabled until target discovery succeeds!)
      const headerHost = normalizeDomain(
        (c.req.header('x-forwarded-host') || c.req.header('host') || '').split(',')[0] ?? ''
      );
      const nextLocalDomain = normalizeDomain(
        body.localPublicDomain || curId.publicDomain || headerHost
      );

      // Step 1: Outbound discovery of target site BEFORE mutating local federation state
      let targetDoc: { domain: string; instanceFingerprint: string; publicKeyPem: string };
      try {
        targetDoc = await fetchWellKnown(targetDomain);
      } catch (err) {
        const diagnosis = `无法访问目标站点 ${targetDomain} 的星云联邦发现文档：${
          err instanceof Error ? err.message : String(err)
        }`;
        return c.json(
          {
            ok: false,
            error: diagnosis,
            outboundReachable: false,
            mutualVerified: false,
            targetDomain,
            localDomain: nextLocalDomain,
            latencyMs: Date.now() - startedAt,
            diagnosis,
          },
          502
        );
      }

      // Re-read latest identity right before updating to avoid overwriting concurrent admin updates
      const latestId = await kernel.getInstanceIdentity();
      const effectiveLocalDomain = normalizeDomain(
        body.localPublicDomain || latestId.publicDomain || headerHost
      );
      if (!latestId.federationEnabled || (effectiveLocalDomain && effectiveLocalDomain !== latestId.publicDomain)) {
        await kernel.updateInstanceIdentity(
          {
            federationEnabled: true,
            ...(effectiveLocalDomain ? { publicDomain: effectiveLocalDomain } : {}),
          },
          principal
        );
      }

      // Step 2: Bidirectional Ed25519 Handshake (proves target can also verify OUR .well-known!)
      try {
        const hs = await sendSignedS2sPost<{
          ok: boolean;
          mutualVerified: boolean;
          remoteDomain: string;
          instanceFingerprint: string;
        }>(targetDomain, '/api/federation/v1/handshake', {
          pingAt: new Date().toISOString(),
        });
        return c.json({
          ok: true,
          outboundReachable: true,
          mutualVerified: Boolean(hs.mutualVerified),
          targetDomain: targetDoc.domain,
          targetFingerprint: targetDoc.instanceFingerprint,
          localDomain: nextLocalDomain,
          latencyMs: Date.now() - startedAt,
          diagnosis: `双向 Ed25519 签名握手通过！本站 (${nextLocalDomain}) 已与 ${targetDoc.domain} 畅通互联。`,
        });
      } catch (hsErr) {
        const errMsg = hsErr instanceof Error ? hsErr.message : String(hsErr);
        return c.json({
          ok: false,
          outboundReachable: true,
          mutualVerified: false,
          targetDomain: targetDoc.domain,
          targetFingerprint: targetDoc.instanceFingerprint,
          localDomain: nextLocalDomain,
          latencyMs: Date.now() - startedAt,
          diagnosis:
            `已发现目标站点 ${targetDoc.domain}，但对方反向验证本站 (${nextLocalDomain}) 签名失败：${errMsg}。` +
            `如果本站部署在内网/无公网 HTTPS 域名，请配置公网反代或 Cloudflare Tunnel 后重试，或直接用客户端多站点切换加入对方站点。`,
        });
      }
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 2. Per-Workspace External Access Policy ====================

  app.get('/api/workspaces/:id/federation-policy', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const workspaceId = c.req.param('id');
      if (principal.workspaceId !== workspaceId && principal.isServerAdmin !== true) {
        return c.json({ error: '无权查看其他组织的联邦策略' }, 403);
      }
      const idp = kernel.getIdentityProvider();
      const policy = idp.getWorkspaceFederationPolicy
        ? await idp.getWorkspaceFederationPolicy(workspaceId)
        : null;
      const localId = await kernel.getInstanceIdentity();
      const wsList = idp.listUserWorkspaces ? await idp.listUserWorkspaces(principal.id) : [];
      const ws = wsList.find((w) => w.id === workspaceId);
      const inviteCode = ws?.inviteCode ?? null;
      const portableInvite =
        inviteCode && localId.publicDomain
          ? `nl-fed://${localId.publicDomain}/${inviteCode}`
          : inviteCode;
      return c.json({
        ok: true,
        policy,
        siteFederationEnabled: localId.federationEnabled,
        localDomain: localId.publicDomain,
        inviteCode,
        portableInvite,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.put('/api/workspaces/:id/federation-policy', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const workspaceId = c.req.param('id');
      const idp = kernel.getIdentityProvider();
      if (!idp.setWorkspaceFederationPolicy) {
        return c.json({ error: '当前认证插件不支持组织级联邦策略' }, 400);
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        allowExternalJoin?: boolean;
        mode?: 'open' | 'allowlist' | 'closed';
        allowlistDomains?: string[];
        denylistDomains?: string[];
        defaultExternalRole?: string;
      };
      const policy = await idp.setWorkspaceFederationPolicy(principal, workspaceId, body);
      return c.json({ ok: true, policy });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 3. Cross-Site Organization Join (Inbound S2S & User Accept) ====================

  const inboundJoinRate = new Map<string, number[]>();

  // Never relay private quota details or arbitrary upstream diagnostics in a preview.
  const previewError = (c: Context, err: unknown) => {
    const code = err instanceof Error ? err.name : '';
    if (code === 'UnauthorizedError') return c.json({ error: '请先完成身份验证' }, 401);
    if (code === 'PermissionDeniedError') return c.json({ error: '当前策略不允许加入该团队' }, 403);
    return c.json({ error: '邀请无效、暂不可用或目标站点不支持预览' }, 400);
  };

  const inboundInvite = (path: string, preview: boolean) => app.post(path, async (c) => {
    try {
      const { originDomain, parsedBody } = await verifyInboundSignedRequest(c, path);
      // Anti-abuse per-origin rate limit (30/min)
      const now = Date.now();
      const hist = (inboundJoinRate.get(originDomain) ?? []).filter((ts) => now - ts < 60_000);
      if (hist.length >= 30) {
        return c.json({ error: '来源站点跨站入组请求过于频繁，请稍后再试' }, 429);
      }
      hist.push(now);
      inboundJoinRate.set(originDomain, hist);

      const idp = kernel.getIdentityProvider();
      if (!idp.acceptFederatedOrgJoin) {
        return c.json({ error: '目标站点认证插件不支持跨站联邦入组' }, 400);
      }
      const inviteCode = String(parsedBody.inviteCode ?? '').trim();
      const member = (parsedBody.member ?? {}) as {
        username?: string;
        displayName?: string;
      };
      const localId = await kernel.getInstanceIdentity();
      if (preview) {
        if (!idp.previewFederatedOrgInvite) return c.json({ error: '目标站点不支持邀请预览' }, 400);
        const { name } = await idp.previewFederatedOrgInvite({
          inviteCode, originDomain,
        });
        return c.json({ ok: true, name, domain: normalizeDomain(localId.publicDomain || '') });
      }
      const result = await idp.acceptFederatedOrgJoin({
        inviteCode,
        originDomain,
        remoteUsername: String(member.username ?? ''),
        remoteDisplayName: String(member.displayName ?? member.username ?? ''),
        hostDomain: normalizeDomain(localId.publicDomain || '') || undefined,
      });
      await kernel.audit
        .record({
          workspaceId: result.workspace.id,
          actorId: result.membership.userId,
          actorType: 'user',
          action: 'federation.org_join.accepted',
          resource: result.workspace.id,
          decision: 'allow',
          metadata: {
            originDomain,
            federatedHandle: result.membership.federatedHandle,
            role: result.membership.role,
          },
        })
        .catch(() => {});
      return c.json({ ok: true, ...result });
    } catch (err) {
      return preview ? previewError(c, err) : handleError(c, err);
    }
  });

  inboundInvite('/api/federation/v1/org-join', false);
  inboundInvite('/api/federation/v1/org-invite-preview', true);

  const userInvite = (action: 'accept' | 'preview') => app.post(`/api/federation/org-invites/${action}`, async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const body = (await c.req.json().catch(() => ({}))) as { invite?: string; inviteCode?: string };
      const raw = body?.invite || body?.inviteCode;
      const parsed = typeof raw === 'string' ? parseUniversalOrgInvite(raw) : null;
      if (!parsed) {
        return c.json({ error: '请输入有效的组织邀请码或跨站邀请链接（nl-fed://域名/邀请码）' }, 400);
      }

      const idp = kernel.getIdentityProvider();
      const localId = await kernel.getInstanceIdentity();
      const localDomainNorm = normalizeDomain(localId.publicDomain || '');

      // Same-site invite -> direct local workspace join!
      if (!parsed.remoteDomain || (localDomainNorm && parsed.remoteDomain === localDomainNorm)) {
        if (!idp.joinWorkspaceByInviteCode) {
          return c.json({ error: '当前服务器不支持邀请码加入组织' }, 400);
        }
        if (action === 'preview') {
          if (!idp.previewWorkspaceInvite) return c.json({ error: '当前服务器不支持邀请预览' }, 400);
          const { name } = await idp.previewWorkspaceInvite(principal, parsed.inviteCode);
          return c.json({ ok: true, kind: 'local', name, domain: localDomainNorm });
        }
        const joined = await idp.joinWorkspaceByInviteCode(principal, parsed.inviteCode, deps.extractToken(c));
        return c.json({ ok: true, kind: 'local', workspace: joined.workspace, principal: joined.principal });
      }

      // Never fall back to org-join: older hosts must fail closed without joining.
      if (action === 'preview') {
        const remote = await sendSignedS2sPost<{ ok?: unknown; name?: unknown; domain?: unknown }>(
          parsed.remoteDomain, '/api/federation/v1/org-invite-preview', {
            inviteCode: parsed.inviteCode,
          }
        );
        if (remote?.ok !== true || typeof remote.name !== 'string' || !remote.name.trim() ||
            remote.domain !== parsed.remoteDomain) {
          return c.json({ error: '对方站点返回的邀请预览无效' }, 502);
        }
        return c.json({ ok: true, kind: 'federated', name: remote.name, domain: parsed.remoteDomain });
      }

      // Cross-site federated org join!
      const remoteRes = await sendSignedS2sPost<{
        ok: boolean;
        workspace: {
          id: string;
          slug: string;
          name: string;
          hostDomain: string;
          hostOrgUri: string;
        };
        membership: {
          userId: string;
          orgUsername: string;
          federatedHandle: string;
          role: string;
          homeServer: string;
        };
        alreadyMember: boolean;
      }>(parsed.remoteDomain, '/api/federation/v1/org-join', {
        inviteCode: parsed.inviteCode,
        member: {
          username: principal.username,
          displayName: principal.displayName,
        },
      });

      const joinedOrg = idp.recordFederatedJoinedOrg
        ? await idp.recordFederatedJoinedOrg(principal.id, {
            remoteDomain: parsed.remoteDomain,
            remoteWorkspaceId: remoteRes.workspace.id,
            remoteWorkspaceSlug: remoteRes.workspace.slug,
            remoteWorkspaceName: remoteRes.workspace.name,
            hostOrgUri: remoteRes.workspace.hostOrgUri,
            role: remoteRes.membership.role,
          })
        : null;

      return c.json({
        ok: true,
        kind: 'federated',
        joinedOrg,
        remoteWorkspace: remoteRes.workspace,
        membership: remoteRes.membership,
        alreadyMember: remoteRes.alreadyMember,
      });
    } catch (err) {
      return action === 'preview' ? previewError(c, err) : handleError(c, err);
    }
  });

  userInvite('preview');
  userInvite('accept');

  app.get('/api/federation/joined-orgs', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const idp = kernel.getIdentityProvider();
      const items = idp.listFederatedJoinedOrgs
        ? await idp.listFederatedJoinedOrgs(principal.id)
        : [];
      return c.json({ ok: true, items });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.delete('/api/federation/joined-orgs/:id', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const idp = kernel.getIdentityProvider();
      if (idp.removeFederatedJoinedOrg) {
        await idp.removeFederatedJoinedOrg(principal.id, c.req.param('id'));
      }
      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 4. 1-Click Zero-Password Ed25519 Federated SSO Handoff ====================

  app.post('/api/federation/v1/sso-exchange', async (c) => {
    try {
      const { originDomain, parsedBody } = await verifyInboundSignedRequest(
        c,
        '/api/federation/v1/sso-exchange'
      );
      const workspaceId = String(parsedBody.workspaceId ?? '').trim();
      const remoteUsername = String(parsedBody.username ?? '').trim().toLowerCase();
      const rawRedirect = typeof parsedBody.redirectPath === 'string' ? parsedBody.redirectPath.trim() : '';
      const redirectPath = rawRedirect.startsWith('/') && !rawRedirect.startsWith('//') ? rawRedirect : '/';
      if (!workspaceId || !remoteUsername) {
        return c.json({ error: 'Missing workspaceId or username' }, 400);
      }
      const idp = kernel.getIdentityProvider();
      if (!idp.issueFederatedExternalSession) {
        return c.json({ error: 'Host does not support federated SSO' }, 400);
      }
      const session = await idp.issueFederatedExternalSession({
        originDomain,
        remoteUsername,
        workspaceId,
      });
      const ticket = randomBytes(24).toString('base64url');
      await kernel.ephemeral.hset(
        `fed_sso_ticket:${ticket}`,
        'payload',
        { token: session.token, workspaceId, redirectPath },
        60_000
      );
      const localId = await kernel.getInstanceIdentity();
      const hostDomain = normalizeDomain(localId.publicDomain || '');
      const launchUrl = hostDomain
        ? `${buildRemoteBaseUrl(hostDomain)}/api/auth/federated-sso?ticket=${encodeURIComponent(ticket)}`
        : `/api/auth/federated-sso?ticket=${encodeURIComponent(ticket)}`;
      return c.json({ ok: true, ticket, launchUrl, redirectPath, expiresInSec: 60 });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/auth/federated-sso', async (c) => {
    try {
      const ticket = c.req.query('ticket')?.trim() || '';
      if (!ticket) return c.redirect('/?authError=invalid_federated_ticket');
      const key = `fed_sso_ticket:${ticket}`;
      const bucket = await kernel.ephemeral.hgetall<{
        token: string;
        workspaceId: string;
        redirectPath?: string;
      }>(key);
      const entry = bucket?.payload;
      if (!entry?.token) {
        return c.redirect(
          '/?authError=' + encodeURIComponent('跨站单点登录票据已过期，请重新点击打开')
        );
      }
      await kernel.ephemeral.del(key);
      applySessionCookie(c, entry.token);
      const nextPath =
        entry.redirectPath && entry.redirectPath.startsWith('/') && !entry.redirectPath.startsWith('//')
          ? entry.redirectPath
          : '/';
      return c.redirect(nextPath);
    } catch {
      return c.redirect('/?authError=federated_sso_failed');
    }
  });

  app.post('/api/auth/federated-sso/exchange', async (c) => {
    try {
      const body = (await c.req.json().catch(() => ({}))) as { ticket?: string };
      const ticket = String(body.ticket ?? '').trim();
      if (!ticket) {
        return c.json({ error: '缺少跨站单点登录票据' }, 400);
      }
      const key = `fed_sso_ticket:${ticket}`;
      const bucket = await kernel.ephemeral.hgetall<{
        token: string;
        workspaceId: string;
        redirectPath?: string;
      }>(key);
      const entry = bucket?.payload;
      if (!entry?.token) {
        return c.json({ error: '跨站单点登录票据无效或已过期，请重新点击免密进入' }, 401);
      }
      await kernel.ephemeral.del(key);
      applySessionCookie(c, entry.token);
      return c.json({
        ok: true,
        token: entry.token,
        workspaceId: entry.workspaceId,
        redirectPath: entry.redirectPath || '/',
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/federation/joined-orgs/:id/sso-launch', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      const idp = kernel.getIdentityProvider();
      const joined = idp.listFederatedJoinedOrgs
        ? await idp.listFederatedJoinedOrgs(principal.id)
        : [];
      const target = joined.find((j) => j.id === c.req.param('id'));
      if (!target) {
        return c.json({ error: '未找到对应的已加入跨站组织' }, 404);
      }
      const res = await sendSignedS2sPost<{
        ok: boolean;
        ticket: string;
        launchUrl: string;
        expiresInSec: number;
      }>(target.remoteDomain, '/api/federation/v1/sso-exchange', {
        workspaceId: target.remoteWorkspaceId,
        username: principal.username,
      });
      return c.json({
        ok: true,
        ticket: res.ticket,
        launchUrl: res.launchUrl,
        remoteDomain: target.remoteDomain,
        remoteBaseUrl: buildRemoteBaseUrl(target.remoteDomain),
        remoteWorkspaceName: target.remoteWorkspaceName,
        expiresInSec: res.expiresInSec,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  return {
    normalizeDomain,
    buildRemoteBaseUrl,
    verifyInboundSignedRequest,
    sendSignedS2sPost,
    listPinnedPeers: async () => {
      const rows = await db.coreQuery<{
        domain: string;
        instance_fingerprint: string;
        trust_status: string;
        conflict_fingerprint: string | null;
        key_rotation_count: number;
        updated_at: string | Date;
      }>(`SELECT * FROM core_federation_pinned_peers ORDER BY updated_at DESC LIMIT 100`);
      return rows.map((r) => ({
        domain: r.domain,
        instanceFingerprint: r.instance_fingerprint,
        trustStatus: r.trust_status,
        conflictFingerprint: r.conflict_fingerprint ?? null,
        keyRotationCount: Number(r.key_rotation_count ?? 0),
        updatedAt: typeof r.updated_at === 'string' ? r.updated_at : r.updated_at.toISOString(),
      }));
    },
    retrustPinnedPeer: async (domainRaw: string) => {
      const norm = normalizeDomain(domainRaw);
      await db.coreQuery(`DELETE FROM core_federation_pinned_peers WHERE domain = $1`, [norm]);
      await fetchWellKnown(norm);
    },
  };
}
