import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import type { Hono } from 'hono';

const UPDATE_ASSET_MIME: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.sig': 'text/plain; charset=utf-8',
  '.apk': 'application/vnd.android.package-archive',
  '.dmg': 'application/x-apple-diskimage',
  '.gz': 'application/gzip',
  '.exe': 'application/octet-stream',
  '.msi': 'application/x-msi',
  '.deb': 'application/vnd.debian.binary-package',
  '.appimage': 'application/octet-stream',
  '.ipa': 'application/octet-stream',
  '.zip': 'application/zip',
};

const SAFE_UPDATE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/;
const VERSIONED_UPDATE_ASSET_RE =
  /^NebulaLoom-v\d+\.\d+\.\d+(?:-(?:alpha|beta|rc|pre|canary)[A-Za-z0-9.]*)?-/i;
const PRIVATE_MIRROR_FILES = new Set(['retention-state.json']);

/** Versioned filenames (e.g. `NebulaLoom-v0.1.11-android.apk`) receive 1-year immutable caching. */
export const VERSIONED_ASSET_CACHE_CONTROL = 'public, max-age=31536000, immutable';
/** Manifests (`latest.json`, `mobile-latest.json`, `SHA256SUMS.txt`) receive <=60s short caching. */
export const MANIFEST_CACHE_CONTROL = 'public, max-age=30, s-maxage=30, must-revalidate';
export const ORIGIN_FALLBACK_MANIFEST_CACHE_CONTROL = 'no-cache, max-age=0, must-revalidate';

export function isVersionedUpdateAsset(fileName: string): boolean {
  return VERSIONED_UPDATE_ASSET_RE.test(fileName);
}

export function resolveClientUpdateDir(explicitDir?: string): string | null {
  const raw = (explicitDir ?? process.env.NEBULALOOM_CLIENT_UPDATE_DIR ?? '').trim();
  if (raw) {
    return resolve(raw);
  }
  const defaultContainerDir = '/data/updates';
  if (existsSync(defaultContainerDir)) {
    try {
      if (statSync(defaultContainerDir).isDirectory()) {
        return defaultContainerDir;
      }
    } catch {
      // ignore stat errors
    }
  }
  return null;
}

const mirrorVersionCache = new Map<string, { version: string | null; checkedAt: number }>();

/**
 * Reads the currently published version from the self-hosted mirror's `latest.json`
 * (or `mobile-latest.json` fallback), cached briefly so `/api/health` and `/api/bootstrap`
 * never advertise a `recommendedClientVersion` that the local `/updates` mirror cannot serve yet.
 */
export function readMirrorLatestVersion(mirrorDir: string | null, cacheTtlMs = 5_000): string | null {
  if (!mirrorDir) return null;
  const key = resolve(mirrorDir);
  const now = Date.now();
  const cached = mirrorVersionCache.get(key);
  if (cached && now - cached.checkedAt < cacheTtlMs) {
    return cached.version;
  }
  let found: string | null = null;
  for (const manifestName of ['latest.json', 'mobile-latest.json']) {
    const filePath = join(key, manifestName);
    if (!existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as { version?: unknown; tag?: unknown };
      const raw = typeof parsed.version === 'string' && parsed.version.trim()
        ? parsed.version
        : typeof parsed.tag === 'string'
          ? parsed.tag
          : '';
      const cleaned = raw.trim().replace(/^v/i, '');
      if (cleaned) {
        found = cleaned;
        break;
      }
    } catch {
      // ignore malformed/in-flight manifest
    }
  }
  mirrorVersionCache.set(key, { version: found, checkedAt: now });
  return found;
}

function extractAssetFilename(rawUrl: unknown, explicitFileName?: unknown): string | null {
  if (typeof explicitFileName === 'string' && SAFE_UPDATE_FILENAME_RE.test(explicitFileName.trim())) {
    return explicitFileName.trim();
  }
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    const seg = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() ?? '').trim();
    return SAFE_UPDATE_FILENAME_RE.test(seg) ? seg : null;
  } catch {
    const seg = rawUrl.trim().split('/').filter(Boolean).pop() ?? '';
    return SAFE_UPDATE_FILENAME_RE.test(seg) ? seg : null;
  }
}

function hasLocalMirrorAsset(mirrorDir: string, fileName: string): boolean {
  if (!SAFE_UPDATE_FILENAME_RE.test(fileName)) return false;
  const fullPath = resolve(mirrorDir, fileName);
  if (!fullPath.startsWith(resolve(mirrorDir))) return false;
  try {
    return existsSync(fullPath) && statSync(fullPath).isFile();
  } catch {
    return false;
  }
}

/**
 * Rewrites asset download URLs inside `latest.json` (Tauri desktop) and
 * `mobile-latest.json` (Android / iOS) to point directly to this self-hosted
 * mirror whenever the referenced package exists in `mirrorDir`.
 */
export function rewriteUpdateManifestForMirror(
  manifest: Record<string, unknown>,
  baseUrl: string,
  mirrorDir: string
): Record<string, unknown> {
  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  if (!cleanBase) return { ...manifest };

  const cloned = JSON.parse(JSON.stringify(manifest)) as Record<string, unknown>;
  let rewroteAnyAsset = false;

  const rewriteField = (obj: Record<string, unknown>) => {
    const fileName = extractAssetFilename(obj.url, obj.fileName);
    if (fileName && hasLocalMirrorAsset(mirrorDir, fileName)) {
      obj.url = `${cleanBase}/${fileName}`;
      rewroteAnyAsset = true;
    }
  };

  if (cloned.android && typeof cloned.android === 'object' && !Array.isArray(cloned.android)) {
    rewriteField(cloned.android as Record<string, unknown>);
  }
  if (cloned.ios && typeof cloned.ios === 'object' && !Array.isArray(cloned.ios)) {
    rewriteField(cloned.ios as Record<string, unknown>);
  }
  if (cloned.platforms && typeof cloned.platforms === 'object' && !Array.isArray(cloned.platforms)) {
    const platforms = cloned.platforms as Record<string, unknown>;
    for (const entry of Object.values(platforms)) {
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        rewriteField(entry as Record<string, unknown>);
      }
    }
  }

  if (rewroteAnyAsset || existsSync(mirrorDir)) {
    cloned.releaseUrl = `${cleanBase}/`;
  }

  return cloned;
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function describeInstallerAsset(fileName: string): { label: string; group: number } | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.apk')) return { label: 'Android 安装包 (APK)', group: 1 };
  if (lower.includes('macos-arm64') && lower.endsWith('.dmg')) {
    return { label: 'macOS (Apple Silicon / M1–M4) DMG', group: 2 };
  }
  if (lower.includes('macos-x64') && lower.endsWith('.dmg')) {
    return { label: 'macOS (Intel x64) DMG', group: 3 };
  }
  if (lower.includes('windows') && lower.endsWith('.exe')) {
    return { label: 'Windows (x64 安装向导 EXE)', group: 4 };
  }
  if (lower.includes('windows') && lower.endsWith('.msi')) {
    return { label: 'Windows (x64 企业静默安装 MSI)', group: 5 };
  }
  if (lower.includes('linux') && lower.endsWith('.deb')) {
    return { label: 'Linux (Debian / Ubuntu DEB)', group: 6 };
  }
  if (lower.includes('linux') && lower.endsWith('.appimage')) {
    return { label: 'Linux (通用 AppImage)', group: 7 };
  }
  if (lower.endsWith('.ipa')) return { label: 'iOS 安装包 (IPA)', group: 8 };
  if (lower === 'sha256sums.txt') return { label: 'SHA-256 完整性校验清单', group: 9 };
  return null;
}

function loadSha256Map(mirrorDir: string): Map<string, string> {
  const map = new Map<string, string>();
  const sumsPath = join(mirrorDir, 'SHA256SUMS.txt');
  if (!existsSync(sumsPath)) return map;
  try {
    const raw = readFileSync(sumsPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const m = /^([a-fA-F0-9]{64})\s+\*?(.+?)\s*$/.exec(line.trim());
      if (m?.[1] && m[2]) {
        map.set(m[2].trim(), m[1].toLowerCase());
      }
    }
  } catch {
    // ignore malformed checksum file
  }
  return map;
}

export function renderUpdateMirrorHtml(mirrorDir: string, baseUrl: string): string {
  let version = '';
  let notes = '';
  let pubDate = '';

  for (const manifestName of ['mobile-latest.json', 'latest.json']) {
    const p = join(mirrorDir, manifestName);
    if (!existsSync(p)) continue;
    try {
      const m = JSON.parse(readFileSync(p, 'utf8')) as {
        version?: string;
        notes?: string;
        pub_date?: string;
      };
      if (!version && m.version) version = String(m.version).trim().replace(/^v/i, '');
      if (!notes && m.notes) notes = String(m.notes).trim();
      if (!pubDate && m.pub_date) pubDate = String(m.pub_date).trim();
    } catch {
      // ignore invalid manifest
    }
  }

  const shaMap = loadSha256Map(mirrorDir);
  const extractAssetVer = (name: string): string | null => {
    const m = /^NebulaLoom-v(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc|pre|canary)[A-Za-z0-9.]*)?)-/i.exec(
      name
    );
    return m?.[1] ?? null;
  };
  const files = readdirSync(mirrorDir)
    .filter((f) => SAFE_UPDATE_FILENAME_RE.test(f) && !PRIVATE_MIRROR_FILES.has(f))
    .map((f) => {
      const desc = describeInstallerAsset(f);
      if (!desc) return null;
      const assetVer = extractAssetVer(f);
      try {
        const st = statSync(join(mirrorDir, f));
        if (!st.isFile()) return null;
        return {
          name: f,
          label: desc.label,
          group: desc.group,
          version: assetVer,
          isLatest: !version || !assetVer || assetVer === version,
          size: st.size,
          sha256: shaMap.get(f) ?? '',
        };
      } catch {
        return null;
      }
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item))
    .sort((a, b) => Number(b.isLatest) - Number(a.isLatest) || a.group - b.group || a.name.localeCompare(b.name));

  const cleanBase = baseUrl.trim().replace(/\/+$/, '');
  const versionBadge = version ? `v${escapeHtml(version)}` : 'Latest';
  const latestFiles = files.filter((f) => f.isLatest);
  const previousFiles = files.filter((f) => !f.isLatest);
  const renderAssetRow = (f: (typeof files)[number]) => `
          <div class="asset">
            <div class="asset-meta">
              <div class="asset-label">${escapeHtml(f.label)}${!f.isLatest && f.version ? ` (v${escapeHtml(f.version)})` : ''}</div>
              <div class="asset-file">${escapeHtml(f.name)} · ${escapeHtml(formatFileSize(f.size))}</div>
              ${f.sha256 ? `<div class="asset-sha">SHA-256: ${escapeHtml(f.sha256)}</div>` : ''}
            </div>
            <a class="dl-btn" href="${escapeHtml(`${cleanBase}/${f.name}`)}" download>下载</a>
          </div>`;

  const rowsHtml =
    latestFiles.length === 0
      ? `<p class="empty">当前镜像目录尚未同步客户端安装包，请联系管理员同步 Release 产物。</p>`
      : latestFiles.map(renderAssetRow).join('\n');

  const previousSectionHtml =
    previousFiles.length > 0
      ? `<section class="card"><h2>上一保留版本（回滚备用 · 自动保留 N=2）</h2>${previousFiles.map(renderAssetRow).join('\n')}</section>`
      : '';

  const notesHtml = notes
    ? `<section class="card"><h2>更新摘要 / Release Notes</h2><pre class="notes">${escapeHtml(notes)}</pre></section>`
    : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>NebulaLoom 客户端高速下载镜像 (${versionBadge})</title>
  <style>
    :root { color-scheme: dark light; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0f172a; color: #e2e8f0; line-height: 1.55; padding: 24px 16px 48px; }
    .wrap { max-width: 780px; margin: 0 auto; }
    .hero { margin-bottom: 20px; }
    .badge { display: inline-block; padding: 3px 10px; border-radius: 999px; background: rgba(99,102,241,.2); border: 1px solid rgba(99,102,241,.45); color: #a5b4fc; font-size: 12px; font-weight: 600; font-family: ui-monospace, monospace; }
    h1 { margin: 10px 0 6px; font-size: 22px; color: #f8fafc; }
    .sub { margin: 0; font-size: 13px; color: #94a3b8; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 14px; padding: 16px; margin-bottom: 16px; }
    h2 { margin: 0 0 12px; font-size: 14px; color: #cbd5e1; }
    .asset { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 0; border-top: 1px solid rgba(51,65,85,.7); }
    .asset:first-of-type { border-top: none; padding-top: 2px; }
    .asset-meta { min-width: 0; }
    .asset-label { font-size: 14px; font-weight: 600; color: #f8fafc; }
    .asset-file { font-size: 12px; font-family: ui-monospace, monospace; color: #94a3b8; word-break: break-all; }
    .asset-sha { font-size: 11px; font-family: ui-monospace, monospace; color: #64748b; word-break: break-all; margin-top: 2px; }
    .dl-btn { flex-shrink: 0; text-decoration: none; background: #4f46e5; color: #fff; padding: 8px 14px; border-radius: 10px; font-size: 13px; font-weight: 600; }
    .dl-btn:hover { background: #6366f1; }
    .notes { margin: 0; white-space: pre-wrap; word-break: break-word; font-family: inherit; font-size: 13px; color: #cbd5e1; }
    .manifests { display: flex; flex-wrap: wrap; gap: 10px; font-size: 12px; font-family: ui-monospace, monospace; }
    .manifests a { color: #818cf8; text-decoration: none; }
    .manifests a:hover { text-decoration: underline; }
    .empty { color: #94a3b8; font-size: 13px; }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="hero">
      <span class="badge">NebulaLoom ${versionBadge}</span>
      <h1>客户端自建更新镜像下载中心</h1>
      <p class="sub">直连当前组织服务端高速下载，无需访问 GitHub。${pubDate ? `发布时间：${escapeHtml(pubDate)}` : ''}</p>
    </header>
    ${notesHtml}
    <section class="card">
      <h2>全平台安装包 / Client Installers (${versionBadge})</h2>
      ${rowsHtml}
    </section>
    ${previousSectionHtml}
    <section class="card">
      <h2>自动更新清单 / Updater Manifests</h2>
      <div class="manifests">
        <a href="${escapeHtml(`${cleanBase}/mobile-latest.json`)}">mobile-latest.json</a>
        <a href="${escapeHtml(`${cleanBase}/latest.json`)}">latest.json</a>
        <a href="${escapeHtml(`${cleanBase}/SHA256SUMS.txt`)}">SHA256SUMS.txt</a>
      </div>
    </section>
  </div>
</body>
</html>`;
}

function parseByteRange(
  rangeHeader: string | undefined,
  fileSize: number
): { start: number; end: number } | 'invalid' | null {
  if (!rangeHeader) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return 'invalid';
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return 'invalid';

  let start: number;
  let end: number;
  if (!rawStart) {
    const suffix = Number.parseInt(rawEnd!, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, fileSize - suffix);
    end = fileSize - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd ? Number.parseInt(rawEnd, 10) : fileSize - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize) {
      return 'invalid';
    }
    end = Math.min(end, fileSize - 1);
    if (end < start) return 'invalid';
  }
  return { start, end };
}

function resolveEffectiveBaseUrl(
  configuredBaseUrl: string | null,
  req: { url: string; header: (k: string) => string | undefined }
): string {
  if (configuredBaseUrl) return configuredBaseUrl.replace(/\/+$/, '');
  const host = req.header('x-forwarded-host') || req.header('host');
  const protoHeader = (req.header('x-forwarded-proto') || '').split(',')[0]?.trim().toLowerCase();
  if (host) {
    const proto =
      protoHeader === 'https' || protoHeader === 'http'
        ? protoHeader
        : req.url.toLowerCase().startsWith('https://')
          ? 'https'
          : 'http';
    return `${proto}://${host}/updates`;
  }
  try {
    const parsed = new URL(req.url);
    return `${parsed.origin}/updates`;
  } catch {
    return '/updates';
  }
}

export function registerClientUpdateMirrorRoutes(
  app: Hono,
  options: {
    clientUpdateDir: string | null;
    clientUpdateBaseUrl: string | null;
    updateCdnBaseUrl?: string | null;
  }
): void {
  const mirrorCorsHeaders: Record<string, string> = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Max-Age': '86400',
  };

  app.options('/updates', () => new Response(null, { status: 204, headers: mirrorCorsHeaders }));
  app.options('/updates/*', () => new Response(null, { status: 204, headers: mirrorCorsHeaders }));

  const resolveDeliveryBase = (
    req: { url: string; header: (k: string) => string | undefined; query: (k: string) => string | undefined }
  ): { baseUrl: string; isOriginOverride: boolean } => {
    const isOriginOverride = req.query('source') === 'origin';
    const cdnBase = options.updateCdnBaseUrl?.trim().replace(/\/+$/, '') || null;
    const originBase = resolveEffectiveBaseUrl(options.clientUpdateBaseUrl, req);
    return {
      baseUrl: !isOriginOverride && cdnBase ? cdnBase : originBase,
      isOriginOverride,
    };
  };

  const handleMirrorIndex = (c: {
    req: {
      method: string;
      url: string;
      header: (k: string) => string | undefined;
      query: (k: string) => string | undefined;
    };
  }) => {
    const mirrorDir = options.clientUpdateDir;
    if (!mirrorDir || !existsSync(mirrorDir)) {
      return new Response(
        JSON.stringify({ error: 'Client update mirror is not configured on this server' }),
        {
          status: 404,
          headers: {
            ...mirrorCorsHeaders,
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        }
      );
    }
    const { baseUrl } = resolveDeliveryBase(c.req);
    const html = renderUpdateMirrorHtml(mirrorDir, baseUrl);
    const bodyBuf = Buffer.from(html, 'utf8');
    return new Response(c.req.method === 'HEAD' ? null : bodyBuf, {
      status: 200,
      headers: {
        ...mirrorCorsHeaders,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': String(bodyBuf.byteLength),
        'Cache-Control': MANIFEST_CACHE_CONTROL,
      },
    });
  };

  app.on(['GET', 'HEAD'], '/updates', handleMirrorIndex);
  app.on(['GET', 'HEAD'], '/updates/', handleMirrorIndex);

  app.on(['GET', 'HEAD'], '/updates/:filename', (c) => {
    const mirrorDir = options.clientUpdateDir;
    const filename = c.req.param('filename')?.trim() ?? '';

    if (!mirrorDir || !existsSync(mirrorDir)) {
      return new Response(
        JSON.stringify({ error: 'Client update mirror is not configured on this server' }),
        {
          status: 404,
          headers: {
            ...mirrorCorsHeaders,
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        }
      );
    }

    if (!SAFE_UPDATE_FILENAME_RE.test(filename)) {
      return new Response(JSON.stringify({ error: 'Invalid update asset filename' }), {
        status: 400,
        headers: {
          ...mirrorCorsHeaders,
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    if (PRIVATE_MIRROR_FILES.has(filename)) {
      return new Response(JSON.stringify({ error: 'Update asset not found' }), {
        status: 404,
        headers: {
          ...mirrorCorsHeaders,
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    const resolvedMirrorDir = resolve(mirrorDir);
    const fullPath = resolve(resolvedMirrorDir, filename);
    if (!fullPath.startsWith(resolvedMirrorDir) || !existsSync(fullPath)) {
      return new Response(JSON.stringify({ error: 'Update asset not found' }), {
        status: 404,
        headers: {
          ...mirrorCorsHeaders,
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    let st;
    try {
      st = statSync(fullPath);
    } catch {
      return new Response(JSON.stringify({ error: 'Update asset unavailable' }), {
        status: 404,
        headers: {
          ...mirrorCorsHeaders,
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }
    if (!st.isFile()) {
      return new Response(JSON.stringify({ error: 'Update asset not found' }), {
        status: 404,
        headers: {
          ...mirrorCorsHeaders,
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    // Rewrite manifest URLs dynamically: prefer NEBULALOOM_UPDATE_CDN_BASE unless ?source=origin fallback
    if (filename === 'latest.json' || filename === 'mobile-latest.json') {
      try {
        const parsed = JSON.parse(readFileSync(fullPath, 'utf8')) as Record<string, unknown>;
        const { baseUrl, isOriginOverride } = resolveDeliveryBase(c.req);
        const rewritten = rewriteUpdateManifestForMirror(parsed, baseUrl, resolvedMirrorDir);
        const bodyBuf = Buffer.from(`${JSON.stringify(rewritten, null, 2)}\n`, 'utf8');
        const etag = `"${createHash('sha256').update(bodyBuf).digest('hex').slice(0, 16)}"`;
        const cacheControl = isOriginOverride
          ? ORIGIN_FALLBACK_MANIFEST_CACHE_CONTROL
          : MANIFEST_CACHE_CONTROL;
        if (c.req.header('if-none-match') === etag) {
          return new Response(null, {
            status: 304,
            headers: {
              ...mirrorCorsHeaders,
              ETag: etag,
              'Cache-Control': cacheControl,
            },
          });
        }
        return new Response(c.req.method === 'HEAD' ? null : bodyBuf, {
          status: 200,
          headers: {
            ...mirrorCorsHeaders,
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': String(bodyBuf.byteLength),
            ETag: etag,
            'Cache-Control': cacheControl,
          },
        });
      } catch {
        return new Response(JSON.stringify({ error: 'Invalid update manifest JSON' }), {
          status: 500,
          headers: {
            ...mirrorCorsHeaders,
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        });
      }
    }

    const ext = extname(filename).toLowerCase();
    const contentType = UPDATE_ASSET_MIME[ext] ?? 'application/octet-stream';
    const isVersioned = isVersionedUpdateAsset(filename);
    const isTextOrSig = ext === '.json' || ext === '.txt' || ext === '.sig';
    const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const cacheControl = isVersioned ? VERSIONED_ASSET_CACHE_CONTROL : MANIFEST_CACHE_CONTROL;
    const baseHeaders: Record<string, string> = {
      ...mirrorCorsHeaders,
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      ETag: etag,
      'Cache-Control': cacheControl,
      ...(isTextOrSig ? {} : { 'Content-Disposition': `attachment; filename="${filename}"` }),
    };

    const parsedRange = parseByteRange(c.req.header('range'), st.size);
    if (parsedRange === 'invalid') {
      return new Response('Requested Range Not Satisfiable', {
        status: 416,
        headers: {
          ...mirrorCorsHeaders,
          'Content-Range': `bytes */${st.size}`,
        },
      });
    }

    if (parsedRange) {
      const { start, end } = parsedRange;
      const chunkLength = end - start + 1;
      const headers: Record<string, string> = {
        ...baseHeaders,
        'Content-Range': `bytes ${start}-${end}/${st.size}`,
        'Content-Length': String(chunkLength),
      };
      if (c.req.method === 'HEAD') {
        return new Response(null, { status: 206, headers });
      }
      const stream = Readable.toWeb(createReadStream(fullPath, { start, end })) as ReadableStream;
      return new Response(stream, { status: 206, headers });
    }

    const headers: Record<string, string> = {
      ...baseHeaders,
      'Content-Length': String(st.size),
    };
    if (c.req.method === 'HEAD') {
      return new Response(null, { status: 200, headers });
    }
    const stream = Readable.toWeb(createReadStream(fullPath)) as ReadableStream;
    return new Response(stream, { status: 200, headers });
  });
}
