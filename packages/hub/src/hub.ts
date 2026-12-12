import { randomUUID } from 'node:crypto';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { loadSandboxedPluginModule } from '@nebulaloom/kernel';
import { type PluginManifest, validateHubPluginNamespace } from '@nebulaloom/protocol';
import {
  generateSecureToken,
  hashPassword,
  issueOfflineLicense,
  scanPluginSource,
  sha256Hex,
  signPluginBundle,
  verifyPassword,
  type SignedPluginEnvelope,
  type SigningKeyPair,
} from '@nebulaloom/security';
import { HubDatabase } from './db.js';
import { renderHubPortalHtml } from './portal-html.js';
import { SEED_ANNOUNCEMENTS_PLUGIN_SOURCE, SEED_OKR_PRO_PLUGIN_SOURCE } from './seed-plugins.js';

export type PluginVisibility = 'public-free' | 'commercial' | 'private';

export interface HubDeveloper {
  id: string;
  username: string;
  displayName: string;
  email: string;
  verified: boolean;
  balanceCents: number;
  createdAt: string;
}

export interface HubPluginSummary {
  id: string;
  name: string;
  description: string;
  category: string;
  visibility: PluginVisibility;
  publisherId: string;
  publisherName: string;
  orgId: string | null;
  latestVersion: string;
  priceCents: number;
  currency: string;
  downloads: number;
  verifiedPublisher: boolean;
  securityScore: number;
  updatedAt: string;
  minCoreVersion?: string;
  releaseNotes?: string;
  bundleSha256?: string;
  manifest?: PluginManifest;
}

export interface HubBundle {
  app: Hono;
  db: HubDatabase;
  hubId: string;
  publicKeyPem: string;
  listen: (options: { host?: string; port?: number }) => Promise<{
    url: string;
    close: () => Promise<void>;
  }>;
  close: () => Promise<void>;
}

const HUB_COOKIE = 'nebulaloom_hub_token';

interface DevRow extends Record<string, unknown> {
  id: string;
  username: string;
  display_name: string;
  email: string;
  password_hash: string;
  api_token_hash: string;
  verified: boolean;
  balance_cents: number;
  created_at: Date | string;
}

interface OrgRow extends Record<string, unknown> {
  id: string;
  slug: string;
  name: string;
  owner_id: string;
  access_token_hash: string;
  created_at: Date | string;
}

interface PluginRow extends Record<string, unknown> {
  id: string;
  name: string;
  description: string;
  category: string;
  visibility: PluginVisibility;
  publisher_id: string;
  publisher_name: string;
  org_id: string | null;
  latest_version: string;
  price_cents: number;
  currency: string;
  downloads: number;
  verified_publisher: boolean;
  security_score: number;
  updated_at: Date | string;
}

interface ReleaseRow extends Record<string, unknown> {
  id: string;
  plugin_id: string;
  version: string;
  source_code: string;
  manifest_json: string;
  bundle_sha256: string;
  signed_envelope_json: string;
  security_score: number;
  scan_report_json: string;
  release_notes: string;
  created_at: Date | string;
}

export async function createNebulaLoomHub(options?: {
  dataDir?: string;
  hubId?: string;
  keyPair?: SigningKeyPair;
  seedShowcasePlugins?: boolean;
}): Promise<HubBundle> {
  const db = new HubDatabase(options?.dataDir);
  await db.init();
  const keyPair = await db.getOrCreateHubKeyPair(options?.keyPair);
  const hubId = options?.hubId ?? 'nebulaloom-official-hub';

  const toDeveloper = (r: DevRow): HubDeveloper => ({
    id: r.id,
    username: r.username,
    displayName: r.display_name,
    email: r.email,
    verified: r.verified,
    balanceCents: Number(r.balance_cents),
    createdAt: typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
  });

  const toPluginSummary = (r: PluginRow): HubPluginSummary => ({
    id: r.id,
    name: r.name,
    description: r.description,
    category: r.category,
    visibility: r.visibility,
    publisherId: r.publisher_id,
    publisherName: r.publisher_name,
    orgId: r.org_id,
    latestVersion: r.latest_version,
    priceCents: Number(r.price_cents),
    currency: r.currency,
    downloads: Number(r.downloads),
    verifiedPublisher: r.verified_publisher,
    securityScore: Number(r.security_score),
    updatedAt: typeof r.updated_at === 'string' ? r.updated_at : r.updated_at.toISOString(),
  });

  /** Shared core publishing & cryptographic signing pipeline */
  const publishPluginInternal = async (input: {
    publisher: HubDeveloper;
    sourceCode: string;
    visibility: PluginVisibility;
    orgId?: string | null;
    priceCents?: number;
    currency?: string;
    releaseNotes?: string;
  }) => {
    // 1. Validate inside VM sandbox + strict Manifest schema + static security scanner
    const plugin = loadSandboxedPluginModule(input.sourceCode, 'hub-upload.js');
    const scanReport = scanPluginSource(plugin.manifest, input.sourceCode);
    if (!scanReport.passed) {
      throw new Error(
        `Security scan failed: ${scanReport.findings
          .filter((f) => f.severity === 'critical')
          .map((f) => `${f.ruleId} ${f.message}`)
          .join('; ')}`
      );
    }

    // 2. Enforce manifest pricing consistency for commercial visibility
    if (
      input.visibility === 'commercial' &&
      plugin.manifest.pricing.licenseCheck !== 'ed25519-offline'
    ) {
      throw new Error(
        'Commercial plugins must declare pricing.licenseCheck = "ed25519-offline" in manifest'
      );
    }

    // 3. Enforce ownership when updating an existing plugin
    const existing = await db.query<PluginRow>('SELECT * FROM hub_plugins WHERE id = $1', [
      plugin.manifest.id,
    ]);
    if (existing[0] && existing[0].publisher_id !== input.publisher.id) {
      throw new Error(`Plugin ID "${plugin.manifest.id}" is already owned by another publisher`);
    }

    // 4. Verify org membership if publishing into an organization
    let resolvedOrgId: string | null = null;
    let resolvedOrgSlug: string | null = null;
    if (input.orgId) {
      const member = await db.query(
        'SELECT * FROM hub_org_members WHERE org_id = $1 AND developer_id = $2',
        [input.orgId, input.publisher.id]
      );
      if (member.length === 0) {
        throw new Error('You are not a member of the specified organization');
      }
      const orgRows = await db.query<{ slug: string }>('SELECT slug FROM hub_orgs WHERE id = $1', [
        input.orgId,
      ]);
      resolvedOrgId = input.orgId;
      resolvedOrgSlug = orgRows[0]?.slug ?? null;
    }

    // 4.5 RFC-005 Namespace hard governance (reserve official.*, require <namespace>.<slug>, bind org.<slug>.*)
    const nsCheck = validateHubPluginNamespace(plugin.manifest.id, {
      publisherUsername: input.publisher.username,
      publisherVerified: input.publisher.verified,
      orgSlug: resolvedOrgSlug,
    });
    if (!nsCheck.valid) {
      throw new Error(nsCheck.reason ?? `Invalid plugin namespace: ${plugin.manifest.id}`);
    }

    // 5. Compute SHA-256 digest & sign with Hub Ed25519 private key
    const bundleSha256 = sha256Hex(input.sourceCode);
    const signedEnvelope: SignedPluginEnvelope = signPluginBundle(
      plugin.manifest,
      bundleSha256,
      keyPair.privateKeyPem,
      `${hubId}:${input.publisher.username}`
    );

    const priceCents =
      input.visibility === 'commercial' ? Math.max(100, Math.round(input.priceCents ?? 19900)) : 0;
    const currency = input.currency ?? 'CNY';

    await db.query(
      `INSERT INTO hub_plugins
       (id, name, description, category, visibility, publisher_id, publisher_name, org_id, latest_version, price_cents, currency, verified_publisher, security_score, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW())
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         description = EXCLUDED.description,
         category = EXCLUDED.category,
         visibility = EXCLUDED.visibility,
         org_id = EXCLUDED.org_id,
         latest_version = EXCLUDED.latest_version,
         price_cents = EXCLUDED.price_cents,
         currency = EXCLUDED.currency,
         security_score = EXCLUDED.security_score,
         updated_at = NOW()`,
      [
        plugin.manifest.id,
        plugin.manifest.name,
        plugin.manifest.description,
        plugin.manifest.category,
        input.visibility,
        input.publisher.id,
        input.publisher.displayName,
        resolvedOrgId,
        plugin.manifest.version,
        priceCents,
        currency,
        input.publisher.verified,
        scanReport.score,
      ]
    );

    const releaseId = `rel_${randomUUID().slice(0, 10)}`;
    await db.query(
      `INSERT INTO hub_releases
       (id, plugin_id, version, source_code, manifest_json, bundle_sha256, signed_envelope_json, security_score, scan_report_json, release_notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (plugin_id, version) DO UPDATE SET
         source_code = EXCLUDED.source_code,
         manifest_json = EXCLUDED.manifest_json,
         bundle_sha256 = EXCLUDED.bundle_sha256,
         signed_envelope_json = EXCLUDED.signed_envelope_json,
         security_score = EXCLUDED.security_score,
         scan_report_json = EXCLUDED.scan_report_json,
         release_notes = EXCLUDED.release_notes`,
      [
        releaseId,
        plugin.manifest.id,
        plugin.manifest.version,
        input.sourceCode,
        JSON.stringify(plugin.manifest),
        bundleSha256,
        JSON.stringify(signedEnvelope),
        scanReport.score,
        JSON.stringify(scanReport),
        input.releaseNotes ?? '',
      ]
    );

    const pluginRows = await db.query<PluginRow>('SELECT * FROM hub_plugins WHERE id = $1', [
      plugin.manifest.id,
    ]);
    return {
      plugin: toPluginSummary(pluginRows[0]!),
      release: {
        id: releaseId,
        version: plugin.manifest.version,
        bundleSha256,
        signedEnvelope,
        securityScore: scanReport.score,
        scanReport,
      },
    };
  };

  // Seed showcase official Hub plugins on first boot
  if (options?.seedShowcasePlugins !== false) {
    const existingOfficial = await db.query<DevRow>(
      'SELECT * FROM hub_developers WHERE username = $1',
      ['nebulaloom']
    );
    let officialDev: HubDeveloper;
    if (existingOfficial[0]) {
      officialDev = toDeveloper(existingOfficial[0]);
    } else {
      const id = 'dev_nebulaloom_official';
      const tokenHash = sha256Hex(generateSecureToken(32));
      await db.query(
        `INSERT INTO hub_developers (id, username, display_name, email, password_hash, api_token_hash, verified)
         VALUES ($1, 'nebulaloom', 'NebulaLoom 官方团队', 'official@nebulaloom.dev', $2, $3, TRUE)`,
        [id, hashPassword(generateSecureToken(16)), tokenHash]
      );
      const rows = await db.query<DevRow>('SELECT * FROM hub_developers WHERE id = $1', [id]);
      officialDev = toDeveloper(rows[0]!);
    }

    const existingPlugins = await db.query<{ c: string }>('SELECT COUNT(*)::text AS c FROM hub_plugins');
    if (Number(existingPlugins[0]?.c ?? 0) === 0) {
      await publishPluginInternal({
        publisher: officialDev,
        sourceCode: SEED_ANNOUNCEMENTS_PLUGIN_SOURCE,
        visibility: 'public-free',
        releaseNotes: 'NebulaLoom Hub 官方开源示例插件',
      });
      await publishPluginInternal({
        publisher: officialDev,
        sourceCode: SEED_OKR_PRO_PLUGIN_SOURCE,
        visibility: 'commercial',
        priceCents: 19900,
        currency: 'CNY',
        releaseNotes: '支持 Ed25519 内网离线授权的商业 OKR 绩效插件',
      });
    }
  }

  const app = new Hono();

  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Access-Control-Allow-Origin', '*');
    c.header(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, Accept, Accept-Language, X-NebulaLoom-Org-Token, X-NebulaLoom-Locale, X-NebulaLoom-Workspace'
    );
    c.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  });

  app.options('*', (c) => c.body(null, 204));

  const resolveDeveloper = async (c: Parameters<typeof getCookie>[0]): Promise<HubDeveloper | null> => {
    const auth = c.req.header('authorization');
    const token = auth?.toLowerCase().startsWith('bearer ')
      ? auth.slice(7).trim()
      : getCookie(c, HUB_COOKIE);
    if (!token) return null;
    const rows = await db.query<DevRow>('SELECT * FROM hub_developers WHERE api_token_hash = $1', [
      sha256Hex(token),
    ]);
    return rows[0] ? toDeveloper(rows[0]) : null;
  };

  const resolveOrgByToken = async (c: Parameters<typeof getCookie>[0]): Promise<OrgRow | null> => {
    const orgToken = c.req.header('x-nebulaloom-org-token');
    if (!orgToken) return null;
    const rows = await db.query<OrgRow>('SELECT * FROM hub_orgs WHERE access_token_hash = $1', [
      sha256Hex(orgToken.trim()),
    ]);
    return rows[0] ?? null;
  };

  const handleErr = (c: { json: (b: unknown, s?: number) => Response }, err: unknown, status = 400) =>
    c.json({ error: err instanceof Error ? err.message : String(err) }, status);

  const hubRateBuckets = new Map<string, number[]>();
  const extractHubClientIp = (c: { req: { header: (k: string) => string | undefined } }): string => {
    const cf = c.req.header('cf-connecting-ip')?.trim();
    if (cf) return cf;
    const xff = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
    if (xff) return xff;
    return c.req.header('x-real-ip')?.trim() || 'local';
  };
  const checkHubRateLimit = (
    c: { req: { header: (k: string) => string | undefined } },
    bucket: string,
    maxHits: number,
    windowMs: number
  ): { limited: boolean; retryAfterSec?: number } => {
    if (!Number.isFinite(maxHits) || maxHits <= 0) return { limited: false };
    const now = Date.now();
    const key = `${bucket}:${extractHubClientIp(c)}`;
    const hits = (hubRateBuckets.get(key) ?? []).filter((ts) => now - ts < windowMs);
    if (hits.length >= maxHits) {
      const oldest = hits[0] ?? now;
      return { limited: true, retryAfterSec: Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000)) };
    }
    hits.push(now);
    hubRateBuckets.set(key, hits);
    if (hubRateBuckets.size > 4000) {
      for (const [k, v] of hubRateBuckets.entries()) {
        if (v.every((ts) => now - ts >= windowMs)) hubRateBuckets.delete(k);
      }
    }
    return { limited: false };
  };
  const hubTurnstileSiteKey = (process.env.NEBULALOOM_TURNSTILE_SITE_KEY ?? '').trim();
  const hubTurnstileSecretKey = (process.env.NEBULALOOM_TURNSTILE_SECRET_KEY ?? '').trim();
  const hubTurnstileEnabled = Boolean(hubTurnstileSiteKey && hubTurnstileSecretKey);

  // ==================== Developer Portal HTML ====================

  app.get('/', (c) =>
    c.html(renderHubPortalHtml(hubId, keyPair.publicKeyPem, hubTurnstileEnabled ? hubTurnstileSiteKey : null))
  );

  // ==================== Public Discovery ====================

  app.get('/hub/api/health', (c) => c.json({ ok: true, hubId }));

  app.get('/hub/api/public-key', (c) =>
    c.json({
      hubId,
      algorithm: 'ed25519',
      publicKeyPem: keyPair.publicKeyPem,
    })
  );

  // ==================== Developer Auth & Organizations ====================

  app.post('/hub/api/auth/register', async (c) => {
    try {
      const maxReg = Number(process.env.NEBULALOOM_HUB_SIGNUP_RATE_LIMIT ?? 10);
      const rl = checkHubRateLimit(c, 'register', maxReg, 10 * 60 * 1000);
      if (rl.limited) {
        return c.json(
          { error: `注册请求过于频繁，请 ${rl.retryAfterSec} 秒后再试`, retryAfterSec: rl.retryAfterSec },
          429
        );
      }
      const body = (await c.req.json()) as {
        username?: string;
        displayName?: string;
        email?: string;
        password?: string;
        turnstileToken?: string;
      };
      if (hubTurnstileEnabled) {
        const tok = String(body.turnstileToken ?? '').trim();
        if (!tok) {
          return c.json({ error: '请先完成人机安全验证后再注册', requireTurnstile: true }, 403);
        }
        const form = new URLSearchParams();
        form.set('secret', hubTurnstileSecretKey);
        form.set('response', tok);
        const ip = extractHubClientIp(c);
        if (ip && ip !== 'local') form.set('remoteip', ip);
        const vr = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: form.toString(),
          signal: AbortSignal.timeout(8000),
        });
        const vj = (await vr.json().catch(() => ({}))) as { success?: boolean };
        if (vj.success !== true) {
          return c.json({ error: '人机验证未通过或已过期，请重试', requireTurnstile: true }, 403);
        }
      }
      const username = String(body.username ?? '').trim().toLowerCase();
      if (!/^[a-z0-9_-]{3,32}$/.test(username)) {
        return c.json({ error: '用户名需为 3-32 位小写字母、数字、下划线或短横线' }, 400);
      }
      const displayName = String(body.displayName ?? username).trim();
      const email = String(body.email ?? `${username}@nebulaloom.dev`).trim();
      const password = String(body.password ?? '');
      const passwordHash = hashPassword(password);

      const id = `dev_${randomUUID().slice(0, 10)}`;
      const apiToken = `olh_${generateSecureToken(28)}`;
      await db.query(
        `INSERT INTO hub_developers (id, username, display_name, email, password_hash, api_token_hash, verified)
         VALUES ($1,$2,$3,$4,$5,$6,FALSE)`,
        [id, username, displayName, email, passwordHash, sha256Hex(apiToken)]
      );
      setCookie(c, HUB_COOKIE, apiToken, {
        httpOnly: true,
        sameSite: 'Lax',
        path: '/',
        maxAge: 30 * 24 * 3600,
      });
      const rows = await db.query<DevRow>('SELECT * FROM hub_developers WHERE id = $1', [id]);
      return c.json({ developer: toDeveloper(rows[0]!), apiToken }, 201);
    } catch (err) {
      return handleErr(c, err);
    }
  });

  app.post('/hub/api/auth/login', async (c) => {
    try {
      const maxLogin = Number(process.env.NEBULALOOM_HUB_LOGIN_RATE_LIMIT ?? 15);
      const rl = checkHubRateLimit(c, 'login', maxLogin, 60 * 1000);
      if (rl.limited) {
        return c.json(
          { error: `登录尝试过于频繁，请 ${rl.retryAfterSec} 秒后再试`, retryAfterSec: rl.retryAfterSec },
          429
        );
      }
      const body = (await c.req.json()) as { username?: string; password?: string };
      const username = String(body.username ?? '').trim().toLowerCase();
      const password = String(body.password ?? '');
      const rows = await db.query<DevRow>('SELECT * FROM hub_developers WHERE username = $1', [
        username,
      ]);
      const dev = rows[0];
      if (!dev || !verifyPassword(password, dev.password_hash)) {
        return c.json({ error: '开发者用户名或密码错误' }, 401);
      }
      // Rotate API token on fresh login
      const apiToken = `olh_${generateSecureToken(28)}`;
      await db.query('UPDATE hub_developers SET api_token_hash = $1 WHERE id = $2', [
        sha256Hex(apiToken),
        dev.id,
      ]);
      setCookie(c, HUB_COOKIE, apiToken, {
        httpOnly: true,
        sameSite: 'Lax',
        path: '/',
        maxAge: 30 * 24 * 3600,
      });
      return c.json({ developer: toDeveloper(dev), apiToken });
    } catch (err) {
      return handleErr(c, err);
    }
  });

  app.post('/hub/api/auth/logout', (c) => {
    deleteCookie(c, HUB_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  app.get('/hub/api/auth/me', async (c) => {
    const dev = await resolveDeveloper(c);
    if (!dev) return c.json({ developer: null, orgs: [], orders: [] });
    const orgs = await db.query<OrgRow>(
      `SELECT o.* FROM hub_orgs o
       JOIN hub_org_members m ON m.org_id = o.id
       WHERE m.developer_id = $1 ORDER BY o.created_at DESC`,
      [dev.id]
    );
    const orders = await db.query(
      'SELECT * FROM hub_orders WHERE buyer_developer_id = $1 ORDER BY created_at DESC LIMIT 50',
      [dev.id]
    );
    return c.json({
      developer: dev,
      orgs: orgs.map((o) => ({ id: o.id, slug: o.slug, name: o.name })),
      orders,
    });
  });

  app.post('/hub/api/orgs', async (c) => {
    try {
      const dev = await resolveDeveloper(c);
      if (!dev) return c.json({ error: '请先登录开发者账号' }, 401);
      const body = (await c.req.json()) as { slug?: string; name?: string };
      const slug = String(body.slug ?? '').trim().toLowerCase();
      const name = String(body.name ?? slug).trim();
      if (!/^[a-z0-9-]{2,32}$/.test(slug)) {
        return c.json({ error: '组织标识需为 2-32 位小写字母、数字或短横线' }, 400);
      }
      const id = `org_${randomUUID().slice(0, 10)}`;
      const orgAccessToken = `olorg_${generateSecureToken(28)}`;
      await db.query(
        'INSERT INTO hub_orgs (id, slug, name, owner_id, access_token_hash) VALUES ($1,$2,$3,$4,$5)',
        [id, slug, name, dev.id, sha256Hex(orgAccessToken)]
      );
      await db.query(
        'INSERT INTO hub_org_members (org_id, developer_id, role) VALUES ($1,$2,$3)',
        [id, dev.id, 'owner']
      );
      return c.json({ org: { id, slug, name }, orgAccessToken }, 201);
    } catch (err) {
      return handleErr(c, err);
    }
  });

  // ==================== Plugin Publishing, Catalog & Download ====================

  app.post('/hub/api/plugins/publish', async (c) => {
    try {
      const dev = await resolveDeveloper(c);
      if (!dev) return c.json({ error: '发布插件前请先登录或传入开发者 Bearer Token' }, 401);
      const body = (await c.req.json()) as {
        sourceCode?: string;
        visibility?: PluginVisibility;
        orgId?: string;
        priceCents?: number;
        currency?: string;
        releaseNotes?: string;
      };
      if (!body.sourceCode) {
        return c.json({ error: '缺少插件源码 sourceCode' }, 400);
      }
      const visibility: PluginVisibility =
        body.visibility === 'commercial' || body.visibility === 'private'
          ? body.visibility
          : 'public-free';

      const published = await publishPluginInternal({
        publisher: dev,
        sourceCode: body.sourceCode,
        visibility,
        orgId: body.orgId ?? null,
        priceCents: body.priceCents,
        currency: body.currency,
        releaseNotes: body.releaseNotes,
      });
      return c.json(published, 201);
    } catch (err) {
      return handleErr(c, err);
    }
  });

  app.get('/hub/api/catalog', async (c) => {
    const dev = await resolveDeveloper(c);
    const orgByToken = await resolveOrgByToken(c);
    const q = (c.req.query('q') ?? '').trim().toLowerCase();
    const visibilityFilter = c.req.query('visibility');

    const rows = await db.query<PluginRow>('SELECT * FROM hub_plugins ORDER BY updated_at DESC');

    let allowedOrgIds = new Set<string>();
    if (orgByToken) allowedOrgIds.add(orgByToken.id);
    if (dev) {
      const mems = await db.query<{ org_id: string }>(
        'SELECT org_id FROM hub_org_members WHERE developer_id = $1',
        [dev.id]
      );
      for (const m of mems) allowedOrgIds.add(m.org_id);
    }

    const latestRelRows = await db.query<ReleaseRow>(
      `SELECT r.* FROM hub_releases r
       JOIN hub_plugins p ON p.id = r.plugin_id AND p.latest_version = r.version`
    );
    const relByPlugin = new Map<string, ReleaseRow>();
    for (const rel of latestRelRows) {
      relByPlugin.set(rel.plugin_id, rel);
    }

    const visible = rows
      .filter((r) => {
        if (r.visibility !== 'private') return true;
        if (dev && r.publisher_id === dev.id) return true;
        if (r.org_id && allowedOrgIds.has(r.org_id)) return true;
        return false;
      })
      .filter((r) => !visibilityFilter || r.visibility === visibilityFilter)
      .filter(
        (r) =>
          !q ||
          r.id.toLowerCase().includes(q) ||
          r.name.toLowerCase().includes(q) ||
          r.description.toLowerCase().includes(q)
      )
      .map((r) => {
        const base = toPluginSummary(r);
        const rel = relByPlugin.get(r.id);
        if (rel) {
          try {
            const manifest = JSON.parse(rel.manifest_json) as PluginManifest;
            base.minCoreVersion = manifest.minCoreVersion;
            base.manifest = manifest;
          } catch {
            // ignore
          }
          base.releaseNotes = rel.release_notes ?? '';
          base.bundleSha256 = rel.bundle_sha256;
        }
        return base;
      });

    return c.json({ hubId, plugins: visible });
  });

  app.get('/hub/api/plugins/:id/releases', async (c) => {
    const pluginId = c.req.param('id');
    const dev = await resolveDeveloper(c);
    const orgByToken = await resolveOrgByToken(c);
    const pRows = await db.query<PluginRow>('SELECT * FROM hub_plugins WHERE id = $1', [pluginId]);
    const plugin = pRows[0];
    if (!plugin) return c.json({ error: `Plugin "${pluginId}" not found on Hub` }, 404);
    if (plugin.visibility === 'private') {
      let authorized = false;
      if (dev && plugin.publisher_id === dev.id) authorized = true;
      if (orgByToken && plugin.org_id && orgByToken.id === plugin.org_id) authorized = true;
      if (dev && plugin.org_id) {
        const m = await db.query(
          'SELECT 1 FROM hub_org_members WHERE org_id = $1 AND developer_id = $2',
          [plugin.org_id, dev.id]
        );
        if (m.length > 0) authorized = true;
      }
      if (!authorized) {
        return c.json({ error: 'Private plugin access denied' }, 403);
      }
    }
    const rels = await db.query<ReleaseRow>(
      'SELECT * FROM hub_releases WHERE plugin_id = $1 ORDER BY created_at DESC',
      [pluginId]
    );
    return c.json({
      plugin: toPluginSummary(plugin),
      releases: rels.map((rel) => {
        let manifest: PluginManifest | undefined;
        try {
          manifest = JSON.parse(rel.manifest_json) as PluginManifest;
        } catch {
          manifest = undefined;
        }
        return {
          version: rel.version,
          minCoreVersion: manifest?.minCoreVersion ?? '>=0.1.0',
          bundleSha256: rel.bundle_sha256,
          securityScore: Number(rel.security_score),
          releaseNotes: rel.release_notes ?? '',
          manifest,
          createdAt: typeof rel.created_at === 'string' ? rel.created_at : rel.created_at.toISOString(),
        };
      }),
    });
  });

  app.get('/hub/api/plugins/:id/download', async (c) => {
    const pluginId = c.req.param('id');
    const version = c.req.query('version');
    const dev = await resolveDeveloper(c);
    const orgByToken = await resolveOrgByToken(c);

    const pRows = await db.query<PluginRow>('SELECT * FROM hub_plugins WHERE id = $1', [pluginId]);
    const plugin = pRows[0];
    if (!plugin) return c.json({ error: `Plugin "${pluginId}" not found on Hub` }, 404);

    // Enforce private plugin access control
    if (plugin.visibility === 'private') {
      let authorized = false;
      if (dev && plugin.publisher_id === dev.id) authorized = true;
      if (orgByToken && plugin.org_id && orgByToken.id === plugin.org_id) authorized = true;
      if (dev && plugin.org_id) {
        const m = await db.query(
          'SELECT 1 FROM hub_org_members WHERE org_id = $1 AND developer_id = $2',
          [plugin.org_id, dev.id]
        );
        if (m.length > 0) authorized = true;
      }
      if (!authorized) {
        return c.json(
          { error: 'Private plugin access denied: valid developer session or X-NebulaLoom-Org-Token required' },
          403
        );
      }
    }

    const targetVersion = version ?? plugin.latest_version;
    const relRows = await db.query<ReleaseRow>(
      'SELECT * FROM hub_releases WHERE plugin_id = $1 AND version = $2',
      [pluginId, targetVersion]
    );
    const rel = relRows[0];
    if (!rel) return c.json({ error: `Version "${targetVersion}" not found` }, 404);

    await db.query('UPDATE hub_plugins SET downloads = downloads + 1 WHERE id = $1', [pluginId]);

    return c.json({
      hubId,
      publicKeyPem: keyPair.publicKeyPem,
      plugin: toPluginSummary({ ...plugin, downloads: Number(plugin.downloads) + 1 }),
      release: {
        version: rel.version,
        sourceCode: rel.source_code,
        bundleSha256: rel.bundle_sha256,
        signedEnvelope: JSON.parse(rel.signed_envelope_json) as SignedPluginEnvelope,
        securityScore: Number(rel.security_score),
        scanReport: JSON.parse(rel.scan_report_json),
        releaseNotes: rel.release_notes,
      },
    });
  });

  // ==================== Commercial Checkout & Ed25519 Offline Licensing ====================

  app.post('/hub/api/plugins/:id/purchase', async (c) => {
    try {
      const buyer = await resolveDeveloper(c);
      if (!buyer) return c.json({ error: '购买商业插件授权前请先登录开发者/企业账号' }, 401);
      const pluginId = c.req.param('id');
      const pRows = await db.query<PluginRow>('SELECT * FROM hub_plugins WHERE id = $1', [pluginId]);
      const plugin = pRows[0];
      if (!plugin) return c.json({ error: '插件不存在' }, 404);
      if (plugin.visibility !== 'commercial') {
        return c.json({ error: '该插件不是商业收费插件，无需购买许可证' }, 400);
      }

      const body = (await c.req.json().catch(() => ({}))) as {
        orgId?: string;
        instanceFingerprint?: string;
        maxSeats?: number;
        plan?: string;
        durationDays?: number;
      };

      const maxSeats = Math.max(1, Math.round(body.maxSeats ?? 100));
      const durationDays = Math.max(1, Math.round(body.durationDays ?? 365));
      const plan = body.plan ?? 'enterprise-annual';
      const buyerOrgId = body.orgId?.trim() || `org_${buyer.username}`;

      const amountCents = Number(plugin.price_cents);
      const developerPayoutCents = Math.round(amountCents * 0.85); // 85% creator share
      const platformFeeCents = amountCents - developerPayoutCents;

      const now = new Date();
      const expiresAt = new Date(now.getTime() + durationDays * 24 * 3600 * 1000);
      const licenseId = `lic_${randomUUID().slice(0, 12)}`;
      const licenseToken = issueOfflineLicense(
        {
          licenseId,
          pluginId: plugin.id,
          orgId: buyerOrgId,
          instanceFingerprint: body.instanceFingerprint?.trim() || undefined,
          plan,
          maxSeats,
          features: ['commercial', 'offline-verified'],
          issuedAt: now.toISOString(),
          expiresAt: expiresAt.toISOString(),
        },
        keyPair.privateKeyPem
      );

      const orderId = `ord_${randomUUID().slice(0, 10)}`;
      await db.query(
        `INSERT INTO hub_orders
         (id, plugin_id, buyer_developer_id, buyer_org_id, instance_fingerprint, amount_cents, developer_payout_cents, platform_fee_cents, plan, max_seats, license_id, license_token, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          orderId,
          plugin.id,
          buyer.id,
          buyerOrgId,
          body.instanceFingerprint ?? null,
          amountCents,
          developerPayoutCents,
          platformFeeCents,
          plan,
          maxSeats,
          licenseId,
          licenseToken,
          expiresAt.toISOString(),
        ]
      );

      // Credit publisher's creator revenue ledger (85% revenue share)
      await db.query(
        'UPDATE hub_developers SET balance_cents = balance_cents + $1 WHERE id = $2',
        [developerPayoutCents, plugin.publisher_id]
      );

      return c.json(
        {
          order: {
            id: orderId,
            pluginId: plugin.id,
            amountCents,
            developerPayoutCents,
            platformFeeCents,
            currency: plugin.currency,
            plan,
            maxSeats,
            expiresAt: expiresAt.toISOString(),
          },
          licenseId,
          licenseToken,
          hubPublicKeyPem: keyPair.publicKeyPem,
        },
        201
      );
    } catch (err) {
      return handleErr(c, err);
    }
  });

  const listen: HubBundle['listen'] = async (opts) => {
    const host = opts.host ?? '127.0.0.1';
    const port = opts.port ?? 3200;
    const server = serve({ fetch: app.fetch, hostname: host, port });
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    return {
      url: `http://${host}:${actualPort}`,
      close: async () => {
        await new Promise<void>((res) => server.close(() => res()));
        await db.close();
      },
    };
  };

  return {
    app,
    db,
    hubId,
    publicKeyPem: keyPair.publicKeyPem,
    listen,
    close: () => db.close(),
  };
}
