import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * OpenClaw Channel Plugin for NebulaLoom (`channels.nebulaloom`).
 *
 * Implements the standard OpenClaw ChannelPlugin adapter contract:
 *  - `config`: resolves single-account or multi-account (`accounts`) credentials
 *  - `gateway.startAccount(ctx)`: connects over WebSocket to `${serverUrl}/ws/openclaw?token=${botToken}`
 *    with preflight diagnostics, automatic exponential-backoff reconnect & inbound media downloading
 *  - `outbound.sendText` / `outbound.sendMedia`: posts text & uploaded attachments via
 *    `POST ${serverUrl}/api/openclaw/v1/files` + `POST ${serverUrl}/api/openclaw/v1/messages`
 */

let nebulaloomPluginRuntime = null;

export function setNebulaLoomRuntime(runtime) {
  nebulaloomPluginRuntime = runtime ?? null;
}

export function getNebulaLoomRuntime() {
  return nebulaloomPluginRuntime;
}

export const AUTH_BACKOFF_BASE_MS = 60_000;
export const AUTH_BACKOFF_MAX_MS = 300_000; // 5 minutes
export const NETWORK_BACKOFF_BASE_MS = 1_500;
export const NETWORK_BACKOFF_MAX_MS = 30_000; // 30 seconds

function normalizeBaseUrl(raw) {
  return String(raw || '').trim().replace(/\/+$/, '');
}

export function buildStreamUrl(serverUrl, botToken, botIdHint = '') {
  const base = normalizeBaseUrl(serverUrl);
  const wsBase = base.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
  const params = new URLSearchParams({ token: String(botToken || '') });
  if (botIdHint && String(botIdHint).trim()) {
    params.set('botId', String(botIdHint).trim());
  }
  return `${wsBase}/ws/openclaw?${params.toString()}`;
}

export function computeReconnectDelayMs({
  isAuthError = false,
  attempt = 0,
  authBaseMs = AUTH_BACKOFF_BASE_MS,
  authMaxMs = AUTH_BACKOFF_MAX_MS,
  networkBaseMs = NETWORK_BACKOFF_BASE_MS,
  networkMaxMs = NETWORK_BACKOFF_MAX_MS,
} = {}) {
  const safeAttempt = Math.max(0, Number(attempt) || 0);
  if (isAuthError) {
    return Math.min(authMaxMs, authBaseMs * Math.pow(2, safeAttempt));
  }
  return Math.min(networkMaxMs, networkBaseMs * Math.pow(2, safeAttempt));
}

export function classifyOpenClawAuthFailure({ httpStatus = 0, code = '', reason = '' } = {}) {
  const normalizedCode = String(code || '').trim().toLowerCase();
  if (normalizedCode === 'disabled') {
    return {
      isAuthError: true,
      state: 'disabled',
      code: 'disabled',
      statusText: '机器人已停用，请在 NebulaLoom 重新启用',
      reason: reason || '该 OpenClaw 机器人已被停用',
    };
  }
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    normalizedCode === 'invalid_token' ||
    normalizedCode === 'missing_token' ||
    normalizedCode === 'token_rotated' ||
    normalizedCode === 'bot_deleted'
  ) {
    return {
      isAuthError: true,
      state: 'token_invalid',
      code: normalizedCode || 'invalid_token',
      statusText: 'Token 失效，请重置',
      reason: reason || 'Token 失效或已重置，请更新本地 OpenClaw 配置',
    };
  }
  return {
    isAuthError: false,
    state: 'reconnecting',
    code: normalizedCode || (httpStatus > 0 ? `http_${httpStatus}` : 'network_error'),
    statusText: httpStatus >= 500 ? `服务端异常 (HTTP ${httpStatus})，正在重连` : '网络连接异常，正在重连',
    reason: reason || (httpStatus > 0 ? `HTTP ${httpStatus}` : 'Network error'),
  };
}

export async function preflightOpenClawChannel({
  serverUrl,
  botToken,
  botIdHint = '',
  fetchFn = globalThis.fetch,
  timeoutMs = 10_000,
}) {
  const base = normalizeBaseUrl(serverUrl);
  if (!base || !botToken) {
    return {
      ok: false,
      httpStatus: 0,
      code: 'missing_token',
      reason: 'Missing serverUrl or botToken',
      bot: null,
      botId: botIdHint || null,
      botName: null,
      state: 'token_invalid',
      statusText: 'Token 失效，请重置',
      isAuthError: true,
      isNetworkError: false,
    };
  }

  const probeEndpoint = async (path) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`Preflight timed out after ${timeoutMs}ms`)), timeoutMs);
    try {
      const headers = {
        Authorization: `Bearer ${botToken}`,
        Accept: 'application/json',
      };
      if (botIdHint && String(botIdHint).trim()) {
        headers['X-OpenClaw-Bot-Id'] = String(botIdHint).trim();
      }
      const res = await fetchFn(`${base}${path}`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      const json = await res.json().catch(() => ({}));
      return { res, json };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    const query = botIdHint && String(botIdHint).trim()
      ? `?botId=${encodeURIComponent(String(botIdHint).trim())}`
      : '';
    let { res, json } = await probeEndpoint(`/api/openclaw/v1/preflight${query}`);
    // Backward compatibility with older NebulaLoom servers that do not expose /preflight yet
    if (res.status === 404) {
      ({ res, json } = await probeEndpoint('/api/openclaw/v1/bot/me'));
    }

    if (res.ok && json?.bot) {
      return {
        ok: true,
        httpStatus: res.status,
        code: 'ok',
        reason: 'ok',
        bot: json.bot,
        botId: json.bot.id ?? botIdHint ?? null,
        botName: json.bot.name ?? null,
        state: 'pending',
        statusText: '预检通过，正在建立连接',
        isAuthError: false,
        isNetworkError: false,
      };
    }

    const headerCode = typeof res.headers?.get === 'function' ? res.headers.get('x-openclaw-error-code') || '' : '';
    const errCode = String(json?.code || headerCode || '').trim();
    const errReason = String(json?.error || json?.message || res.statusText || `HTTP ${res.status}`).trim();
    const classified = classifyOpenClawAuthFailure({
      httpStatus: res.status,
      code: errCode,
      reason: errReason,
    });
    return {
      ok: false,
      httpStatus: res.status,
      code: classified.code,
      reason: classified.reason,
      bot: null,
      botId: json?.botId || botIdHint || null,
      botName: json?.botName || null,
      state: classified.state,
      statusText: classified.statusText,
      isAuthError: classified.isAuthError,
      isNetworkError: !classified.isAuthError,
    };
  } catch (err) {
    const isTimeout = err?.name === 'AbortError' || /timed out/i.test(String(err?.message || ''));
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      httpStatus: 0,
      code: isTimeout ? 'timeout' : 'network_error',
      reason: rawMsg || (isTimeout ? `Preflight timeout (${timeoutMs}ms)` : 'Network request failed'),
      bot: null,
      botId: botIdHint || null,
      botName: null,
      state: 'reconnecting',
      statusText: isTimeout ? '连接预检超时，正在重连' : '网络不可达，正在重连',
      isAuthError: false,
      isNetworkError: true,
    };
  }
}

export function resolveNebulaLoomAccount(cfg, accountId = 'default') {
  const ch = cfg?.channels?.nebulaloom ?? {};
  const pluginCfg = cfg?.plugins?.entries?.nebulaloom?.config ?? {};
  const accounts = ch.accounts ?? pluginCfg.accounts ?? {};
  if (accountId && accounts[accountId]) {
    const acct = accounts[accountId];
    return {
      accountId,
      enabled: acct.enabled !== false,
      serverUrl: normalizeBaseUrl(acct.serverUrl || ch.serverUrl || pluginCfg.serverUrl),
      botToken: String(acct.botToken || ch.botToken || pluginCfg.botToken || '').trim(),
      botId: String(acct.botId || ch.botId || pluginCfg.botId || '').trim(),
      dmPolicy: acct.dmPolicy || ch.dmPolicy || pluginCfg.dmPolicy || 'open',
      groupPolicy: acct.groupPolicy || ch.groupPolicy || pluginCfg.groupPolicy || 'open',
    };
  }
  return {
    accountId: accountId || 'default',
    enabled: ch.enabled !== false && pluginCfg.enabled !== false,
    serverUrl: normalizeBaseUrl(ch.serverUrl || pluginCfg.serverUrl),
    botToken: String(ch.botToken || pluginCfg.botToken || '').trim(),
    botId: String(ch.botId || pluginCfg.botId || '').trim(),
    dmPolicy: ch.dmPolicy || pluginCfg.dmPolicy || 'open',
    groupPolicy: ch.groupPolicy || pluginCfg.groupPolicy || 'open',
  };
}

// Track live stop callbacks and diagnostic status per account
const activeAccountCleanups = new Map();
const activeAccountStatuses = new Map();

export function getNebulaLoomChannelStatus(accountId = 'default') {
  return activeAccountStatuses.get(accountId) ?? null;
}

const DEFAULT_MAX_MEDIA_BYTES = 25 * 1024 * 1024;

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.heic': 'image/heic',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.zip': 'application/zip',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const EXT_BY_MIME = Object.fromEntries(
  Object.entries(MIME_BY_EXT).map(([ext, mime]) => [mime, ext])
);

export function inferMediaKind(mimeType = '', filename = '') {
  const mime = String(mimeType || '').toLowerCase();
  const ext = extname(String(filename || '')).toLowerCase().replace(/^\./, '');
  if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'heic'].includes(ext)) {
    return 'image';
  }
  if (mime.startsWith('video/') || ['mp4', 'webm', 'mov', 'mkv', 'm4v'].includes(ext)) {
    return 'video';
  }
  if (mime.startsWith('audio/') || ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus'].includes(ext)) {
    return 'audio';
  }
  if (mime === 'application/pdf' || ext === 'pdf') {
    return 'pdf';
  }
  return 'file';
}

function inferMimeFromFilename(filename = '', fallback = 'application/octet-stream') {
  const ext = extname(String(filename || '')).toLowerCase();
  return MIME_BY_EXT[ext] || fallback;
}

function sanitizeMediaFilename(rawName, mimeType = '') {
  const cleaned = basename(String(rawName || 'attachment'))
    .replace(/[/\\?%*:|"<>]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 120);
  const base = cleaned || 'attachment';
  if (extname(base)) return base;
  const normalizedMime = String(mimeType || '').split(';')[0].trim().toLowerCase();
  const ext = EXT_BY_MIME[normalizedMime] || '';
  return `${base}${ext}`;
}

export function resolveDefaultInboundMediaDir() {
  if (process.env.OPENCLAW_MEDIA_INBOUND_DIR?.trim()) {
    return process.env.OPENCLAW_MEDIA_INBOUND_DIR.trim();
  }
  const openclawHome = join(homedir(), '.openclaw');
  if (existsSync(openclawHome)) {
    return join(openclawHome, 'media', 'inbound');
  }
  return join(tmpdir(), 'nebulaloom-openclaw-media');
}

export function resolveAttachmentDownloadUrl(serverUrl, rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const base = normalizeBaseUrl(serverUrl);
  if (!base) return trimmed;
  return `${base}${trimmed.startsWith('/') ? trimmed : `/${trimmed}`}`;
}

export async function downloadNebulaLoomAttachment({
  serverUrl,
  botToken,
  attachment,
  messageId = 'msg',
  index = 0,
  core = null,
  downloadDir = '',
  fetchFn = globalThis.fetch,
  timeoutMs = 30_000,
  maxBytes = DEFAULT_MAX_MEDIA_BYTES,
}) {
  const rawUrl = String(attachment?.signedUrl || attachment?.signedPath || attachment?.url || '').trim();
  const absoluteUrl = resolveAttachmentDownloadUrl(serverUrl, rawUrl);
  const origName = String(attachment?.filename || 'attachment').trim() || 'attachment';
  const declaredMime = String(attachment?.mimeType || '').trim();
  const kind = attachment?.kind || inferMediaKind(declaredMime, origName);

  if (!absoluteUrl) {
    return {
      id: attachment?.id || `att_${index}`,
      filename: origName,
      mimeType: declaredMime || inferMimeFromFilename(origName),
      kind,
      sizeBytes: Number(attachment?.sizeBytes || 0) || 0,
      url: '',
      localPath: null,
      path: null,
      error: 'Missing attachment URL',
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`Attachment download timed out after ${timeoutMs}ms`)),
    timeoutMs
  );
  try {
    const headers = { Accept: '*/*' };
    if (botToken) {
      headers.Authorization = `Bearer ${botToken}`;
    }
    const res = await fetchFn(absoluteUrl, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} downloading ${origName}`);
    }
    const headerMime = String(res.headers?.get?.('content-type') || '').split(';')[0].trim();
    const mimeType = declaredMime || headerMime || inferMimeFromFilename(origName);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) {
      throw new Error(`Downloaded attachment ${origName} is empty`);
    }
    if (buf.length > maxBytes) {
      throw new Error(`Attachment ${origName} exceeds ${maxBytes} byte limit (${buf.length} bytes)`);
    }

    const safeName = sanitizeMediaFilename(origName, mimeType);
    let localPath = null;

    // Prefer OpenClaw's native inbound media store if available (saves straight to ~/.openclaw/media/inbound)
    if (typeof core?.channel?.media?.saveMediaBuffer === 'function') {
      try {
        const saved = await core.channel.media.saveMediaBuffer(
          buf,
          mimeType,
          'inbound',
          maxBytes,
          safeName
        );
        if (saved?.path) {
          localPath = String(saved.path);
        }
      } catch {
        // Fall through to direct disk write
      }
    }

    if (!localPath) {
      const targetDir = downloadDir || resolveDefaultInboundMediaDir();
      await mkdir(targetDir, { recursive: true });
      const safeMsg = String(messageId || 'msg').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
      localPath = join(targetDir, `${Date.now()}-${safeMsg}-${index}-${safeName}`);
      await writeFile(localPath, buf);
    }

    return {
      id: attachment?.id || `att_${index}`,
      filename: safeName,
      mimeType,
      kind: inferMediaKind(mimeType, safeName),
      sizeBytes: buf.length,
      url: absoluteUrl,
      localPath,
      path: localPath,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function uploadNebulaLoomFile({
  serverUrl,
  botToken,
  filePath,
  mediaUrl,
  buffer,
  filename,
  mimeType,
  fetchFn = globalThis.fetch,
  timeoutMs = 30_000,
}) {
  const base = normalizeBaseUrl(serverUrl);
  if (!base || !botToken) {
    throw new Error('Missing serverUrl or botToken for NebulaLoom file upload');
  }

  let dataBuf = null;
  let resolvedName = String(filename || '').trim();
  let resolvedMime = String(mimeType || '').trim();

  if (buffer) {
    dataBuf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  } else {
    const rawSource = String(filePath || mediaUrl || '').trim();
    if (!rawSource) {
      throw new Error('uploadNebulaLoomFile requires buffer, filePath, or mediaUrl');
    }

    if (/^data:([^;]+);base64,(.+)$/s.test(rawSource)) {
      const m = rawSource.match(/^data:([^;]+);base64,(.+)$/s);
      if (!resolvedMime && m?.[1]) resolvedMime = m[1];
      dataBuf = Buffer.from(m?.[2] || '', 'base64');
      if (!resolvedName) resolvedName = sanitizeMediaFilename('attachment', resolvedMime);
    } else if (/^https?:\/\//i.test(rawSource)) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error('Remote media fetch timeout')), timeoutMs);
      try {
        const remoteRes = await fetchFn(rawSource, { method: 'GET', signal: controller.signal });
        if (!remoteRes.ok) {
          throw new Error(`Failed to fetch remote media (${remoteRes.status}): ${rawSource}`);
        }
        if (!resolvedMime) {
          resolvedMime = String(remoteRes.headers?.get?.('content-type') || '').split(';')[0].trim();
        }
        if (!resolvedName) {
          try {
            const u = new URL(rawSource);
            resolvedName = basename(decodeURIComponent(u.pathname)) || 'attachment';
          } catch {
            resolvedName = 'attachment';
          }
        }
        dataBuf = Buffer.from(await remoteRes.arrayBuffer());
      } finally {
        clearTimeout(timer);
      }
    } else {
      const diskPath = rawSource.startsWith('file://') ? fileURLToPath(rawSource) : rawSource;
      dataBuf = await readFile(diskPath);
      if (!resolvedName) resolvedName = basename(diskPath) || 'attachment';
    }
  }

  if (!resolvedMime) {
    resolvedMime = inferMimeFromFilename(resolvedName);
  }
  resolvedName = sanitizeMediaFilename(resolvedName || 'attachment', resolvedMime);

  const form = new FormData();
  form.append('file', new Blob([dataBuf], { type: resolvedMime }), resolvedName);
  form.append('filename', resolvedName);
  form.append('mimeType', resolvedMime);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('NebulaLoom file upload timeout')), timeoutMs);
  try {
    const res = await fetchFn(`${base}/api/openclaw/v1/files`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${botToken}`,
      },
      body: form,
      signal: controller.signal,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json?.file) {
      const codeSuffix = json?.code ? ` ${json.code}` : '';
      throw new Error(json?.error || `NebulaLoom file upload failed (HTTP ${res.status}${codeSuffix})`);
    }
    return json.file;
  } finally {
    clearTimeout(timer);
  }
}

export async function sendNebulaLoomMessage({
  serverUrl,
  botToken,
  channelId,
  text,
  attachments,
  replyToId,
  card,
  fetchFn = globalThis.fetch,
}) {
  const base = normalizeBaseUrl(serverUrl);
  const res = await fetchFn(`${base}/api/openclaw/v1/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${botToken}`,
    },
    body: JSON.stringify({
      channelId,
      text,
      attachments: Array.isArray(attachments) && attachments.length > 0 ? attachments : undefined,
      replyToId,
      card,
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const codeSuffix = json?.code ? ` ${json.code}` : '';
    throw new Error(json.error || `NebulaLoom send failed (HTTP ${res.status}${codeSuffix})`);
  }
  return json;
}

export const nebulaloomChannelPlugin = {
  id: 'nebulaloom',
  meta: {
    id: 'nebulaloom',
    label: 'NebulaLoom',
    selectionLabel: 'NebulaLoom (Organization OS IM)',
    docsPath: '/channels/nebulaloom',
    blurb: 'Connect OpenClaw to NebulaLoom DMs and Group Chats via WebSocket stream.',
  },
  capabilities: {
    chatTypes: ['direct', 'group'],
    threads: true,
    reactions: false,
    media: true,
  },
  config: {
    listAccountIds: (cfg) => {
      const ch = cfg?.channels?.nebulaloom ?? {};
      const pluginCfg = cfg?.plugins?.entries?.nebulaloom?.config ?? {};
      const accounts = ch.accounts ?? pluginCfg.accounts;
      const acctKeys = accounts ? Object.keys(accounts) : [];
      if (acctKeys.length > 0) return acctKeys;
      const serverUrl = ch.serverUrl || pluginCfg.serverUrl;
      const botToken = ch.botToken || pluginCfg.botToken;
      return botToken && serverUrl ? ['default'] : [];
    },
    resolveAccount: (cfg, accountId) => resolveNebulaLoomAccount(cfg, accountId),
    isConfigured: (account) => Boolean(account?.serverUrl && account?.botToken),
  },
  gateway: {
    async startAccount(ctx) {
      const account = ctx.account ?? resolveNebulaLoomAccount(ctx.cfg, ctx.accountId);
      if (!account.serverUrl || !account.botToken) {
        ctx.log?.warn?.('[nebulaloom] Missing serverUrl or botToken; skipping channel startup');
        return;
      }

      // Immediately clean up any previous generation for this accountId so reloads never retain old sockets
      const prevCleanup = activeAccountCleanups.get(account.accountId);
      if (prevCleanup) {
        activeAccountCleanups.delete(account.accountId);
        try {
          prevCleanup();
        } catch {
          // ignore
        }
      }

      const logInfo = (msg) => ctx.log?.info?.(`[nebulaloom:${account.accountId}] ${msg}`);
      const logWarn = (msg) => ctx.log?.warn?.(`[nebulaloom:${account.accountId}] ${msg}`);
      const logErr = (msg) => ctx.log?.error?.(`[nebulaloom:${account.accountId}] ${msg}`);

      // Warn clearly if channels.nebulaloom.botToken and plugins.entries.nebulaloom.config.botToken diverge
      const chTok = String(ctx.cfg?.channels?.nebulaloom?.botToken || '').trim();
      const plTok = String(ctx.cfg?.plugins?.entries?.nebulaloom?.config?.botToken || '').trim();
      if (chTok && plTok && chTok !== plTok) {
        logWarn(
          'Detected different botToken values in channels.nebulaloom vs plugins.entries.nebulaloom.config; using channels.nebulaloom.botToken. Keep both synced to avoid 401 disconnects.'
        );
      }

      let activeWs = null;
      let pingTimer = null;
      let reconnectTimer = null;
      let stopped = false;
      let networkAttempt = 0;
      let authAttempt = 0;
      let lastWsError = '';
      let lastKnownBotId = account.botId || '';
      let lastKnownBotName = '';

      const backoffOptions = {
        authBaseMs: Number(ctx.authBackoffBaseMs) > 0 ? Number(ctx.authBackoffBaseMs) : AUTH_BACKOFF_BASE_MS,
        authMaxMs: Number(ctx.authBackoffMaxMs) > 0 ? Number(ctx.authBackoffMaxMs) : AUTH_BACKOFF_MAX_MS,
        networkBaseMs:
          Number(ctx.networkBackoffBaseMs) > 0 ? Number(ctx.networkBackoffBaseMs) : NETWORK_BACKOFF_BASE_MS,
        networkMaxMs:
          Number(ctx.networkBackoffMaxMs) > 0 ? Number(ctx.networkBackoffMaxMs) : NETWORK_BACKOFF_MAX_MS,
      };
      const fetchFn = typeof ctx.fetch === 'function' ? ctx.fetch : globalThis.fetch;
      const preflightTimeoutMs = Number(ctx.preflightTimeoutMs) > 0 ? Number(ctx.preflightTimeoutMs) : 10_000;

      const updateStatus = (patch) => {
        const next = {
          accountId: account.accountId,
          serverUrl: account.serverUrl,
          botId: lastKnownBotId || null,
          botName: lastKnownBotName || null,
          state: 'pending',
          statusText: '待连接',
          httpStatus: null,
          code: null,
          reason: null,
          nextRetryMs: null,
          updatedAt: new Date().toISOString(),
          ...patch,
        };
        activeAccountStatuses.set(account.accountId, next);
        if (typeof ctx.setStatus === 'function') {
          try {
            ctx.setStatus({
              accountId: account.accountId,
              running: next.state === 'connected',
              connected: next.state === 'connected',
              state: next.state,
              statusText: next.statusText,
              lastError: next.state === 'connected' ? null : `${next.statusText}${next.reason ? ` (${next.reason})` : ''}`,
              httpStatus: next.httpStatus,
              code: next.code,
              nextRetryMs: next.nextRetryMs,
            });
          } catch {
            // ignore optional runtime status callback errors
          }
        }
        return next;
      };

      const scheduleReconnect = ({ isAuthError, state, statusText, httpStatus, code, reason, source, wsCode }) => {
        if (stopped || ctx.abortSignal?.aborted) return;
        const delayMs = computeReconnectDelayMs({
          isAuthError,
          attempt: isAuthError ? authAttempt++ : networkAttempt++,
          ...backoffOptions,
        });
        updateStatus({
          state,
          statusText,
          httpStatus: httpStatus ?? null,
          code: code ?? null,
          reason: reason ?? null,
          nextRetryMs: delayMs,
        });
        const detailParts = [
          wsCode ? `wsCode=${wsCode}` : '',
          httpStatus ? `http=${httpStatus}` : '',
          code ? `code=${code}` : '',
          reason ? `reason=${reason}` : '',
          lastWsError && !String(reason || '').includes(lastWsError) ? `wsErr=${lastWsError}` : '',
        ].filter(Boolean);
        const detail = detailParts.join(', ');
        if (isAuthError) {
          logErr(
            `${source} rejected (${detail}) -> 状态: ${statusText}; backing off ${delayMs}ms (max ${backoffOptions.authMaxMs}ms, stopped 30s rapid polling)`
          );
        } else {
          logWarn(`${source} disconnected (${detail}); reconnecting in ${delayMs}ms...`);
        }
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          void connect();
        }, delayMs);
      };

      const sendWsStatus = (channelId, status, detail = '') => {
        if (!channelId || !activeWs || activeWs.readyState !== WebSocket.OPEN) return;
        try {
          activeWs.send(
            JSON.stringify({
              type: 'status',
              channelId,
              status,
              detail,
            })
          );
        } catch {
          // ignore transient socket errors
        }
      };

      const dispatchInboundToOpenClaw = async (frame) => {
        const isGroup = frame.chatType === 'group';
        const peerKind = isGroup ? 'group' : 'direct';
        const peerId = isGroup ? frame.channelId : frame.senderId;
        let deliveredCount = 0;

        const replyDeliver = async (payload) => {
          const replyText =
            typeof payload === 'string'
              ? payload.trim()
              : String(payload?.text ?? payload?.body ?? '').trim();

          const rawMediaItems = [];
          if (payload && typeof payload === 'object') {
            if (typeof payload.mediaUrl === 'string' && payload.mediaUrl.trim()) {
              rawMediaItems.push({ mediaUrl: payload.mediaUrl.trim() });
            }
            if (typeof payload.mediaPath === 'string' && payload.mediaPath.trim()) {
              rawMediaItems.push({ filePath: payload.mediaPath.trim() });
            }
            if (typeof payload.filePath === 'string' && payload.filePath.trim()) {
              rawMediaItems.push({ filePath: payload.filePath.trim() });
            }
            if (Array.isArray(payload.mediaUrls)) {
              for (const u of payload.mediaUrls) {
                if (typeof u === 'string' && u.trim()) rawMediaItems.push({ mediaUrl: u.trim() });
              }
            }
            const extraLists = [payload.attachments, payload.files, payload.media];
            for (const list of extraLists) {
              if (!Array.isArray(list)) continue;
              for (const item of list) {
                if (typeof item === 'string' && item.trim()) {
                  rawMediaItems.push({ mediaUrl: item.trim() });
                } else if (item && typeof item === 'object') {
                  rawMediaItems.push(item);
                }
              }
            }
          }

          const uploadedAttachments = [];
          const seenSources = new Set();
          for (const item of rawMediaItems) {
            const existingUrl = String(item.url || '').trim();
            if (existingUrl.startsWith('/api/storage/files/')) {
              if (seenSources.has(existingUrl)) continue;
              seenSources.add(existingUrl);
              uploadedAttachments.push(item);
              continue;
            }
            const sourceKey = String(item.filePath || item.path || item.mediaUrl || item.url || '');
            if (sourceKey && seenSources.has(sourceKey)) continue;
            if (sourceKey) seenSources.add(sourceKey);
            try {
              const uploaded = await uploadNebulaLoomFile({
                serverUrl: account.serverUrl,
                botToken: account.botToken,
                filePath: item.filePath || item.path,
                mediaUrl: item.mediaUrl || item.url,
                buffer: item.buffer,
                filename: item.filename || item.name,
                mimeType: item.mimeType || item.contentType,
                fetchFn,
              });
              uploadedAttachments.push(uploaded);
            } catch (uploadErr) {
              logWarn(
                `Failed to upload outbound media (${sourceKey || item.filename || 'buffer'}): ${
                  uploadErr instanceof Error ? uploadErr.message : String(uploadErr)
                }`
              );
            }
          }

          const isSentinel = replyText === 'NO_REPLY' || replyText === 'HEARTBEAT_OK';
          if ((isSentinel || !replyText) && uploadedAttachments.length === 0) return;

          await sendNebulaLoomMessage({
            serverUrl: account.serverUrl,
            botToken: account.botToken,
            channelId: frame.channelId,
            text: isSentinel ? '' : replyText,
            attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
            replyToId: isGroup ? frame.messageId : undefined,
            fetchFn,
          });
          deliveredCount += 1;
          logInfo(
            `Delivered reply to ${frame.channelId} (${replyText.length} chars${
              uploadedAttachments.length > 0 ? `, ${uploadedAttachments.length} attachment(s)` : ''
            })`
          );
        };

        // OpenClaw 2026+ injects PluginRuntime into register(api.runtime), not startAccount(ctx.runtime)
        const core = getNebulaLoomRuntime() ?? ctx.runtime;
        const replyRuntime = core?.channel?.reply;
        const routingRuntime = core?.channel?.routing;
        const sessionRuntime = core?.channel?.session;

        // Download any inbound attachments into OpenClaw's inbound media dir so Agent vision & file tools can read them
        const incomingAttachments = Array.isArray(frame.attachments) ? frame.attachments : [];
        const downloadedAttachments = [];
        for (let i = 0; i < incomingAttachments.length; i += 1) {
          const att = incomingAttachments[i];
          if (!att || typeof att !== 'object') continue;
          try {
            const saved = await downloadNebulaLoomAttachment({
              serverUrl: account.serverUrl,
              botToken: account.botToken,
              attachment: att,
              messageId: frame.messageId,
              index: i,
              core,
              downloadDir: ctx.mediaInboundDir || '',
              fetchFn,
            });
            downloadedAttachments.push(saved);
            logInfo(
              `Downloaded inbound attachment "${saved.filename}" (${saved.mimeType}, ${saved.sizeBytes} bytes) -> ${saved.localPath}`
            );
          } catch (dlErr) {
            const fallbackUrl = resolveAttachmentDownloadUrl(account.serverUrl, att.url);
            logWarn(
              `Failed to download inbound attachment "${att.filename || 'attachment'}": ${
                dlErr instanceof Error ? dlErr.message : String(dlErr)
              }`
            );
            downloadedAttachments.push({
              id: att.id || `att_${i}`,
              filename: att.filename || 'attachment',
              mimeType: att.mimeType || inferMimeFromFilename(att.filename),
              kind: att.kind || inferMediaKind(att.mimeType, att.filename),
              sizeBytes: Number(att.sizeBytes || 0) || 0,
              url: fallbackUrl,
              localPath: null,
              path: null,
            });
          }
        }

        const mediaPaths = downloadedAttachments.map((a) => a.localPath).filter(Boolean);
        const mediaUrls = downloadedAttachments.map((a) => a.url).filter(Boolean);
        const mediaTypes = downloadedAttachments.map((a) => a.mimeType).filter(Boolean);
        const attachmentNotes =
          downloadedAttachments.length > 0
            ? downloadedAttachments
                .map((a, idx) => {
                  const loc = a.localPath ? `localPath=${a.localPath}` : `url=${a.url}`;
                  return `[附件 ${idx + 1}: ${a.filename} (${a.mimeType}, ${a.sizeBytes} bytes, ${loc})]`;
                })
                .join('\n')
            : '';
        const mediaFallbackLabel =
          downloadedAttachments.length > 0
            ? `[用户发送了 ${downloadedAttachments.length} 个${
                downloadedAttachments.every((a) => a.kind === 'image') ? '图片' : '附件'
              }: ${downloadedAttachments.map((a) => a.filename).join(', ')}]`
            : '';

        if (typeof replyRuntime?.dispatchReplyWithBufferedBlockDispatcher === 'function') {
          let route = null;
          if (typeof routingRuntime?.resolveAgentRoute === 'function') {
            try {
              route = routingRuntime.resolveAgentRoute({
                cfg: ctx.cfg,
                channel: 'nebulaloom',
                accountId: account.accountId,
                peer: { kind: peerKind, id: peerId },
              });
            } catch (routeErr) {
              logWarn(
                `resolveAgentRoute failed, falling back to default agent: ${
                  routeErr instanceof Error ? routeErr.message : String(routeErr)
                }`
              );
            }
          }

          const agentId = route?.agentId || ctx.cfg?.defaultAgent || 'main';
          const explicitDmScope = ctx.cfg?.session?.dmScope;
          const dmScope = explicitDmScope || 'per-channel-peer';
          let sessionKey = route?.sessionKey;
          // Isolate NebulaLoom DMs per user by default so they never collide with an overflowing global :main session
          if (!isGroup && !explicitDmScope && sessionKey && sessionKey.endsWith(':main')) {
            sessionKey = undefined;
          }
          if (!sessionKey && typeof routingRuntime?.buildAgentSessionKey === 'function') {
            try {
              sessionKey = routingRuntime.buildAgentSessionKey({
                agentId,
                channel: 'nebulaloom',
                accountId: account.accountId,
                peer: { kind: peerKind, id: peerId },
                dmScope,
              });
            } catch {
              sessionKey = undefined;
            }
          }
          if (!sessionKey) {
            sessionKey = `agent:${agentId}:nebulaloom:${peerKind}:${peerId}`;
          }

          const timestampMs = Date.parse(frame.timestamp) || Date.now();
          const rawText = String(frame.rawText ?? frame.text ?? '');
          const cleanText = String(frame.text ?? rawText).trim();
          const effectiveCleanText = cleanText || mediaFallbackLabel;
          const bodyForAgent = attachmentNotes
            ? cleanText
              ? `${cleanText}\n\n${attachmentNotes}`
              : `${mediaFallbackLabel}\n${attachmentNotes}`
            : effectiveCleanText;
          const envelopeFrom = isGroup
            ? `${frame.channelName || frame.channelId}:${frame.senderName || frame.senderId}`
            : frame.senderName || frame.senderId;

          let formattedBody = bodyForAgent;
          if (typeof replyRuntime.formatAgentEnvelope === 'function') {
            try {
              const envelope =
                typeof replyRuntime.resolveEnvelopeFormatOptions === 'function'
                  ? replyRuntime.resolveEnvelopeFormatOptions(ctx.cfg)
                  : undefined;
              formattedBody = replyRuntime.formatAgentEnvelope({
                channel: 'NebulaLoom',
                from: envelopeFrom,
                timestamp: new Date(timestampMs),
                envelope,
                body: bodyForAgent,
              });
            } catch {
              formattedBody = bodyForAgent;
            }
          }

          const rawContext = {
            Body: formattedBody,
            BodyForAgent: bodyForAgent,
            RawBody: rawText || mediaFallbackLabel,
            CommandBody: effectiveCleanText,
            From: `nebulaloom:${frame.senderId}`,
            To: `nebulaloom:${frame.channelId}`,
            SessionKey: sessionKey,
            AccountId: account.accountId,
            ChatType: peerKind,
            GroupSubject: isGroup ? frame.channelName : undefined,
            SenderName: frame.senderName,
            SenderId: frame.senderId,
            SenderUsername: frame.senderUsername,
            Provider: 'nebulaloom',
            Surface: 'nebulaloom',
            OriginatingChannel: 'nebulaloom',
            OriginatingTo: `nebulaloom:${frame.channelId}`,
            MessageSid: frame.messageId,
            Timestamp: timestampMs,
            CommandAuthorized: true,
            ...(mediaPaths.length > 0 ? { MediaPath: mediaPaths[0], MediaPaths: mediaPaths } : {}),
            ...(mediaTypes.length > 0 ? { MediaType: mediaTypes[0], MediaTypes: mediaTypes } : {}),
            ...(mediaUrls.length > 0 ? { MediaUrl: mediaUrls[0], MediaUrls: mediaUrls } : {}),
            ...(downloadedAttachments.length > 0
              ? {
                  Attachments: downloadedAttachments,
                  media: downloadedAttachments,
                }
              : {}),
          };

          const ctxPayload =
            typeof replyRuntime.finalizeInboundContext === 'function'
              ? replyRuntime.finalizeInboundContext(rawContext)
              : rawContext;

          if (
            typeof sessionRuntime?.recordInboundSession === 'function' &&
            typeof sessionRuntime?.resolveStorePath === 'function'
          ) {
            try {
              const storePath = sessionRuntime.resolveStorePath(ctx.cfg?.session?.store, {
                agentId,
              });
              await sessionRuntime.recordInboundSession({
                storePath,
                sessionKey: ctxPayload.SessionKey ?? sessionKey,
                ctx: ctxPayload,
                onRecordError: (err) =>
                  logWarn(
                    `recordInboundSession warning: ${err instanceof Error ? err.message : String(err)}`
                  ),
              });
            } catch (recErr) {
              logWarn(
                `Session store record skipped: ${recErr instanceof Error ? recErr.message : String(recErr)}`
              );
            }
          }

          logInfo(
            `Dispatching message ${frame.messageId} (${peerKind}) to agent="${agentId}" session="${
              ctxPayload.SessionKey ?? sessionKey
            }"`
          );
          sendWsStatus(frame.channelId, 'processing', '正在思考并调用工具处理...');

          let lastDispatchErr = '';
          try {
            await replyRuntime.dispatchReplyWithBufferedBlockDispatcher({
              ctx: ctxPayload,
              cfg: ctx.cfg,
              dispatcherOptions: {
                deliver: replyDeliver,
                onError: (err) => {
                  lastDispatchErr = err instanceof Error ? err.message : String(err);
                  logErr(`dispatch error: ${lastDispatchErr}`);
                },
              },
            });
          } catch (dispatchErr) {
            lastDispatchErr = dispatchErr instanceof Error ? dispatchErr.message : String(dispatchErr);
            logErr(`dispatch threw: ${lastDispatchErr}`);
          } finally {
            if (deliveredCount > 0) {
              sendWsStatus(frame.channelId, 'done', '处理完成');
            } else if (lastDispatchErr) {
              sendWsStatus(frame.channelId, 'error', '处理异常');
            } else {
              sendWsStatus(frame.channelId, 'idle', '');
            }
          }

          if (deliveredCount === 0 && lastDispatchErr) {
            await sendNebulaLoomMessage({
              serverUrl: account.serverUrl,
              botToken: account.botToken,
              channelId: frame.channelId,
              text: `⚠️ OpenClaw 处理消息时发生异常：${lastDispatchErr.slice(0, 240)}`,
              replyToId: isGroup ? frame.messageId : undefined,
            }).catch(() => {});
          }
          return;
        }

        if (typeof ctx.handleInboundMessage === 'function') {
          const out = await ctx.handleInboundMessage({
            channel: 'nebulaloom',
            accountId: account.accountId,
            chatType: frame.chatType,
            chatId: frame.channelId,
            messageId: frame.messageId,
            senderId: frame.senderId,
            senderName: frame.senderName,
            text: String(frame.text || '').trim() || mediaFallbackLabel,
            attachments: downloadedAttachments,
            mediaPaths,
            mediaUrls,
            mediaTypes,
          });
          if (out) await replyDeliver(out);
          return;
        }

        logWarn(`Received NebulaLoom message ${frame.messageId}, but no OpenClaw runtime dispatcher was attached`);
      };

      const connect = async () => {
        if (stopped || ctx.abortSignal?.aborted) return;
        lastWsError = '';
        updateStatus({ state: 'pending', statusText: '正在校验 Token 并连接...' });

        // Preflight HTTP probe before opening WebSocket so 401/invalid_token/disabled reasons
        // are captured explicitly instead of opaque undici WebSocket code=1006 closures.
        const probe = await preflightOpenClawChannel({
          serverUrl: account.serverUrl,
          botToken: account.botToken,
          botIdHint: lastKnownBotId,
          fetchFn,
          timeoutMs: preflightTimeoutMs,
        });
        if (stopped || ctx.abortSignal?.aborted) return;

        if (probe.botId) lastKnownBotId = probe.botId;
        if (probe.botName) lastKnownBotName = probe.botName;

        if (!probe.ok) {
          scheduleReconnect({
            isAuthError: probe.isAuthError,
            state: probe.state,
            statusText: probe.statusText,
            httpStatus: probe.httpStatus,
            code: probe.code,
            reason: probe.reason,
            source: 'Preflight',
          });
          return;
        }

        const wsUrl = buildStreamUrl(account.serverUrl, account.botToken, lastKnownBotId);
        logInfo(`Connecting OpenClaw channel stream to ${account.serverUrl}...`);

        const ws = new WebSocket(wsUrl);
        activeWs = ws;

        ws.addEventListener('open', () => {
          if (stopped || activeWs !== ws) {
            try {
              ws.close(1000, 'superseded');
            } catch {}
            return;
          }
          networkAttempt = 0;
          authAttempt = 0;
          updateStatus({
            state: 'connected',
            statusText: '已连接',
            httpStatus: 200,
            code: 'ok',
            reason: null,
            nextRetryMs: null,
          });
          logInfo('NebulaLoom channel WebSocket stream connected');
          if (pingTimer) clearInterval(pingTimer);
          pingTimer = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'ping' }));
            }
          }, 25_000);
        });

        ws.addEventListener('message', (ev) => {
          if (stopped || activeWs !== ws) return;
          try {
            const frame = JSON.parse(String(ev.data));
            if (frame.type === 'hello') {
              if (frame.bot?.id) lastKnownBotId = frame.bot.id;
              if (frame.bot?.name) lastKnownBotName = frame.bot.name;
              updateStatus({
                state: 'connected',
                statusText: '已连接',
                httpStatus: 200,
                code: 'ok',
              });
              logInfo(`Authenticated as bot "${frame.bot?.name}" (@${frame.bot?.handle})`);
            } else if (frame.type === 'message') {
              void dispatchInboundToOpenClaw(frame).catch((err) =>
                logErr(`Failed to handle message: ${err instanceof Error ? err.message : String(err)}`)
              );
            }
          } catch {
            // ignore non-JSON frames
          }
        });

        ws.addEventListener('close', (ev) => {
          if (activeWs === ws) {
            activeWs = null;
          }
          if (pingTimer) {
            clearInterval(pingTimer);
            pingTimer = null;
          }
          if (stopped || ctx.abortSignal?.aborted) return;

          void (async () => {
            const wsCode = Number(ev?.code || 0);
            const wsReason = String(ev?.reason || '').trim();

            if (wsCode === 4401) {
              scheduleReconnect({
                isAuthError: true,
                state: 'token_invalid',
                statusText: 'Token 失效，请重置',
                httpStatus: 401,
                code: wsReason || 'invalid_token',
                reason:
                  wsReason === 'bot_deleted'
                    ? '机器人已被删除，请重新配置'
                    : 'Bot Token 已重置或被撤销，请更新本地 OpenClaw 配置',
                source: 'Stream',
                wsCode,
              });
              return;
            }

            if (wsCode === 4403) {
              scheduleReconnect({
                isAuthError: true,
                state: 'disabled',
                statusText: '机器人已停用，请在 NebulaLoom 重新启用',
                httpStatus: 401,
                code: wsReason || 'disabled',
                reason: '该 OpenClaw 机器人已被管理员或所有者停用',
                source: 'Stream',
                wsCode,
              });
              return;
            }

            // For opaque 1006 abnormal closures (e.g. HTTP 401 upgrade rejection under undici),
            // probe /api/openclaw/v1/preflight immediately so logs capture real HTTP status & reason.
            if (wsCode === 1006 || wsCode === 0) {
              const diag = await preflightOpenClawChannel({
                serverUrl: account.serverUrl,
                botToken: account.botToken,
                botIdHint: lastKnownBotId,
                fetchFn,
                timeoutMs: preflightTimeoutMs,
              });
              if (stopped || ctx.abortSignal?.aborted) return;
              if (diag.botId) lastKnownBotId = diag.botId;
              if (diag.botName) lastKnownBotName = diag.botName;

              if (!diag.ok) {
                scheduleReconnect({
                  isAuthError: diag.isAuthError,
                  state: diag.state,
                  statusText: diag.statusText,
                  httpStatus: diag.httpStatus,
                  code: diag.code,
                  reason: diag.reason,
                  source: 'Stream',
                  wsCode: wsCode || 1006,
                });
                return;
              }

              scheduleReconnect({
                isAuthError: false,
                state: 'reconnecting',
                statusText: '连接意外中断，正在重连',
                httpStatus: diag.httpStatus,
                code: 'abnormal_close',
                reason: wsReason || lastWsError || 'WebSocket connection dropped while token is still valid',
                source: 'Stream',
                wsCode: wsCode || 1006,
              });
              return;
            }

            scheduleReconnect({
              isAuthError: false,
              state: 'reconnecting',
              statusText: '连接已断开，正在重连',
              httpStatus: 0,
              code: `ws_${wsCode}`,
              reason: wsReason || lastWsError || 'WebSocket closed by server',
              source: 'Stream',
              wsCode,
            });
          })();
        });

        ws.addEventListener('error', (ev) => {
          const msg =
            (ev && typeof ev === 'object' && 'message' in ev && ev.message) ||
            (ev && typeof ev === 'object' && 'error' in ev && ev.error?.message) ||
            '';
          if (msg) lastWsError = String(msg);
        });
      };

      void connect();

      await new Promise((resolve) => {
        let resolved = false;
        const teardown = () => {
          if (resolved) return;
          resolved = true;
          stopped = true;
          if (activeAccountCleanups.get(account.accountId) === teardown) {
            activeAccountCleanups.delete(account.accountId);
          }
          if (pingTimer) {
            clearInterval(pingTimer);
            pingTimer = null;
          }
          if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
          }
          const ws = activeWs;
          activeWs = null;
          if (ws) {
            try {
              ws.close(1000, 'channel_stopped');
            } catch {
              // ignore
            }
          }
          resolve();
        };

        activeAccountCleanups.set(account.accountId, teardown);

        if (ctx.abortSignal?.aborted) {
          teardown();
          return;
        }
        ctx.abortSignal?.addEventListener('abort', teardown, { once: true });
      });
    },
    async stopAccount(ctx) {
      const accountId = ctx?.accountId || ctx?.account?.accountId || 'default';
      const cleanup = activeAccountCleanups.get(accountId);
      if (cleanup) {
        activeAccountCleanups.delete(accountId);
        try {
          cleanup();
        } catch {
          // ignore
        }
      }
    },
  },
  outbound: {
    deliveryMode: 'direct',
    async sendText(params) {
      const account = params.account ?? resolveNebulaLoomAccount(params.cfg, params.accountId);
      if (!account.serverUrl || !account.botToken) {
        return { ok: false, error: 'NebulaLoom channel account is not configured' };
      }
      const target = String(params.to ?? '').replace(/^nebulaloom:/i, '').trim();
      try {
        const res = await sendNebulaLoomMessage({
          serverUrl: account.serverUrl,
          botToken: account.botToken,
          channelId: target,
          text: params.text,
          attachments: params.attachments,
          replyToId: params.replyToId,
        });
        return { ok: true, messageId: res.messageId };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    async sendMedia(params) {
      const account = params.account ?? resolveNebulaLoomAccount(params.cfg, params.accountId);
      if (!account.serverUrl || !account.botToken) {
        return { ok: false, error: 'NebulaLoom channel account is not configured' };
      }
      const target = String(params.to ?? '').replace(/^nebulaloom:/i, '').trim();
      try {
        const sources = [];
        if (params.buffer || params.filePath || params.mediaPath || params.mediaUrl) {
          sources.push({
            buffer: params.buffer,
            filePath: params.filePath || params.mediaPath,
            mediaUrl: params.mediaUrl,
            filename: params.filename,
            mimeType: params.mimeType,
          });
        }
        if (Array.isArray(params.mediaUrls)) {
          for (const u of params.mediaUrls) {
            if (typeof u === 'string' && u.trim()) sources.push({ mediaUrl: u.trim() });
          }
        }
        if (Array.isArray(params.attachments)) {
          for (const item of params.attachments) {
            if (item && typeof item === 'object') sources.push(item);
          }
        }
        if (sources.length === 0) {
          return { ok: false, error: 'sendMedia requires mediaUrl, mediaPath, filePath, or buffer' };
        }
        const uploaded = [];
        for (const src of sources) {
          if (typeof src.url === 'string' && src.url.startsWith('/api/storage/files/')) {
            uploaded.push(src);
          } else {
            uploaded.push(
              await uploadNebulaLoomFile({
                serverUrl: account.serverUrl,
                botToken: account.botToken,
                filePath: src.filePath || src.path,
                mediaUrl: src.mediaUrl || src.url,
                buffer: src.buffer,
                filename: src.filename || src.name,
                mimeType: src.mimeType || src.contentType,
              })
            );
          }
        }
        const res = await sendNebulaLoomMessage({
          serverUrl: account.serverUrl,
          botToken: account.botToken,
          channelId: target,
          text: String(params.text ?? params.caption ?? '').trim(),
          attachments: uploaded,
          replyToId: params.replyToId,
        });
        return { ok: true, messageId: res.messageId, attachments: uploaded };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  },
};
