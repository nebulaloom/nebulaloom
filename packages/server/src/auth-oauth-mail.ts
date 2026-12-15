import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import type { Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Principal } from '@nebulaloom/protocol';
import type { NebulaLoomKernel } from '@nebulaloom/kernel';

const VAULT_AUTH_PROVIDERS_KEY = 'auth_providers_mail_v1';
const OAUTH_STATE_COOKIE = 'nebulaloom_oauth_state';

export interface AuthProvidersStoredConfig {
  googleEnabled: boolean;
  googleClientId: string;
  googleClientSecret: string;
  githubEnabled: boolean;
  githubClientId: string;
  githubClientSecret: string;
  mailProvider: 'none' | 'smtp' | 'resend';
  mailFrom: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPass: string;
  resendApiKey: string;
  requireEmailVerification: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface OutboundEmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface AuthOAuthMailDeps {
  kernel: NebulaLoomKernel;
  requirePrincipal: (
    c: Context,
    opts?: { allowMustChangePassword?: boolean }
  ) => Promise<Principal>;
  assertServerSuperAdmin: (principal: Principal, actionLabel: string) => void;
  applySessionCookie: (c: Context, token: string) => void;
  handleError: (c: Context, err: unknown) => Response;
  oauthFetchFn?: typeof fetch;
  mailFetchFn?: typeof fetch;
  customMailSender?: (msg: OutboundEmailMessage) => Promise<void>;
}

export interface AuthProvidersRuntime {
  loadConfig: (force?: boolean) => Promise<AuthProvidersStoredConfig>;
  getPublicCapabilities: () => {
    providers: { google: boolean; github: boolean; nativeHandoff: boolean };
    emailVerificationRequired: boolean;
    mailConfigured: boolean;
  };
  sendActivationEmail: (input: {
    to: string;
    code: string;
    token: string;
    baseUrl: string;
    displayName?: string;
  }) => Promise<{ sent: boolean; provider: string; error?: string }>;
  resolvePublicOrigin: (c: Context) => string;
}

function maskSecret(val: string): string {
  const s = val.trim();
  if (!s) return '';
  if (s.length <= 8) return '••••••••';
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

function envBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  return /^(1|true|yes|on)$/i.test(raw.trim());
}

function resolvePublicOrigin(c: Context, fallbackDomain?: string): string {
  const host = (c.req.header('x-forwarded-host') || c.req.header('host') || '')
    .split(',')[0]
    ?.trim();
  const protoHeader = (c.req.header('x-forwarded-proto') || '').split(',')[0]?.trim().toLowerCase();
  if (host) {
    const isLocal = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
    const proto = protoHeader || (isLocal ? 'http' : 'https');
    return `${proto}://${host}`;
  }
  const dom = (fallbackDomain || process.env.NEBULALOOM_PUBLIC_DOMAIN || '').trim();
  if (dom) {
    return dom.startsWith('http') ? dom.replace(/\/+$/, '') : `https://${dom}`;
  }
  return 'http://127.0.0.1:3100';
}

async function sendViaResend(
  apiKey: string,
  from: string,
  msg: OutboundEmailMessage,
  fetchFn: typeof fetch
): Promise<void> {
  const res = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from,
      to: [msg.to],
      subject: msg.subject,
      html: msg.html,
      text: msg.text,
    }),
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Resend API error (${res.status}): ${errText.slice(0, 240)}`);
  }
}

function encodeMimeHeader(value: string): string {
  if (/^[\x20-\x7E]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

function extractBareAddress(addr: string): string {
  const m = addr.match(/<([^>]+)>/);
  return (m ? m[1]! : addr).trim();
}

function buildMimeMessage(from: string, msg: OutboundEmailMessage): string {
  const boundary = `nl_boundary_${randomBytes(8).toString('hex')}`;
  const dateStr = new Date().toUTCString();
  const messageId = `<${randomBytes(12).toString('hex')}@nebulaloom.local>`;
  const lines = [
    `From: ${from}`,
    `To: ${msg.to}`,
    `Subject: ${encodeMimeHeader(msg.subject)}`,
    `Date: ${dateStr}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(msg.text, 'utf8').toString('base64'),
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(msg.html, 'utf8').toString('base64'),
    '',
    `--${boundary}--`,
    '',
  ];
  return lines.map((l) => (l.startsWith('.') ? `.${l}` : l)).join('\r\n');
}

async function sendViaSmtp(
  cfg: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string;
    from: string;
  },
  msg: OutboundEmailMessage
): Promise<void> {
  const timeoutMs = 15_000;
  let socket: net.Socket | tls.TLSSocket = cfg.secure
    ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host })
    : net.connect({ host: cfg.host, port: cfg.port });

  const createReader = (sock: net.Socket | tls.TLSSocket) => {
    let buffer = '';
    const queue: Array<(line: string) => void> = [];
    const lines: string[] = [];
    let closedErr: Error | null = null;

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);
        const waiter = queue.shift();
        if (waiter) waiter(line);
        else lines.push(line);
      }
    };
    const onErr = (err: Error) => {
      closedErr = err;
    };
    sock.on('data', onData);
    sock.on('error', onErr);

    const readResponse = async (): Promise<{ code: number; text: string }> => {
      const collected: string[] = [];
      for (;;) {
        const line = await new Promise<string>((resolve, reject) => {
          if (closedErr) return reject(closedErr);
          if (lines.length > 0) return resolve(lines.shift()!);
          const timer = setTimeout(() => reject(new Error('SMTP timeout')), timeoutMs);
          queue.push((l) => {
            clearTimeout(timer);
            resolve(l);
          });
        });
        collected.push(line);
        if (/^\d{3} /.test(line)) {
          return { code: Number(line.slice(0, 3)), text: collected.join('\n') };
        }
      }
    };
    const detach = () => {
      sock.off('data', onData);
      sock.off('error', onErr);
    };
    return { readResponse, detach };
  };

  let reader = createReader(socket);
  const sendCmd = async (cmd: string, expectedCodes: number[]) => {
    socket.write(`${cmd}\r\n`);
    const res = await reader.readResponse();
    if (!expectedCodes.includes(res.code)) {
      throw new Error(`SMTP error on "${cmd.split(' ')[0]}": ${res.code} ${res.text}`);
    }
    return res;
  };

  try {
    const greet = await reader.readResponse();
    if (greet.code !== 220) {
      throw new Error(`SMTP greeting failed: ${greet.code} ${greet.text}`);
    }
    const ehlo = await sendCmd('EHLO nebulaloom.local', [250]);

    if (!cfg.secure && /STARTTLS/i.test(ehlo.text)) {
      await sendCmd('STARTTLS', [220]);
      reader.detach();
      socket = tls.connect({ socket, servername: cfg.host });
      await new Promise<void>((resolve, reject) => {
        socket.once('secureConnect', () => resolve());
        socket.once('error', reject);
      });
      reader = createReader(socket);
      await sendCmd('EHLO nebulaloom.local', [250]);
    }

    if (cfg.user && cfg.pass) {
      const authPlain = Buffer.from(`\u0000${cfg.user}\u0000${cfg.pass}`, 'utf8').toString('base64');
      try {
        await sendCmd(`AUTH PLAIN ${authPlain}`, [235]);
      } catch {
        await sendCmd('AUTH LOGIN', [334]);
        await sendCmd(Buffer.from(cfg.user, 'utf8').toString('base64'), [334]);
        await sendCmd(Buffer.from(cfg.pass, 'utf8').toString('base64'), [235]);
      }
    }

    const fromAddr = extractBareAddress(cfg.from || cfg.user);
    const toAddr = extractBareAddress(msg.to);
    await sendCmd(`MAIL FROM:<${fromAddr}>`, [250]);
    await sendCmd(`RCPT TO:<${toAddr}>`, [250, 251]);
    await sendCmd('DATA', [354]);
    const mime = buildMimeMessage(cfg.from || fromAddr, msg);
    socket.write(`${mime}\r\n.\r\n`);
    const dataRes = await reader.readResponse();
    if (dataRes.code !== 250) {
      throw new Error(`SMTP DATA failed: ${dataRes.code} ${dataRes.text}`);
    }
    await sendCmd('QUIT', [221]).catch(() => {});
  } finally {
    try {
      socket.destroy();
    } catch {
      // ignore
    }
  }
}

export function registerAuthOAuthAndMailRoutes(
  app: Hono,
  deps: AuthOAuthMailDeps
): AuthProvidersRuntime {
  const {
    kernel,
    requirePrincipal,
    assertServerSuperAdmin,
    applySessionCookie,
    handleError,
    oauthFetchFn = fetch,
    mailFetchFn = fetch,
    customMailSender,
  } = deps;

  // High-entropy persistent root secret backed by NEBULALOOM_OAUTH_SECRET or atomic Vault create-if-absent.
  // NEVER derived from public instanceFingerprint; NEVER falls back to ephemeral in-memory keys on Vault outage.
  const VAULT_OAUTH_CRYPTO_ROOT_KEY = 'oauth_crypto_root_v1';
  class OAuthCryptoUnavailableError extends Error {
    constructor(message = 'OAuth 安全密钥存储暂不可用，请稍后重试') {
      super(message);
      this.name = 'OAuthCryptoUnavailableError';
    }
  }
  let cachedCryptoKeys: { stateSecret: Buffer; handoffEncRoot: Buffer } | null = null;
  let cryptoKeysPromise: Promise<{ stateSecret: Buffer; handoffEncRoot: Buffer }> | null = null;

  const getOAuthCryptoKeys = async (): Promise<{ stateSecret: Buffer; handoffEncRoot: Buffer }> => {
    if (cachedCryptoKeys) return cachedCryptoKeys;
    if (cryptoKeysPromise) return cryptoKeysPromise;
    cryptoKeysPromise = (async () => {
      let rawRoot = (process.env.NEBULALOOM_OAUTH_SECRET ?? '').trim();
      if (rawRoot.length < 32) {
        try {
          rawRoot = await kernel.vault.getOrCreateSecret(
            'core',
            VAULT_OAUTH_CRYPTO_ROOT_KEY,
            () => randomBytes(32).toString('hex')
          );
        } catch {
          throw new OAuthCryptoUnavailableError('OAuth 安全密钥存储暂不可用，请稍后重试');
        }
      }
      if (!rawRoot || rawRoot.length < 32) {
        throw new OAuthCryptoUnavailableError('OAuth 安全根密钥长度不足或无效');
      }
      const rootBuf = Buffer.from(rawRoot, 'utf8');
      const keys = {
        stateSecret: createHmac('sha256', rootBuf).update('nebulaloom-oauth-state-v2').digest(),
        handoffEncRoot: createHmac('sha256', rootBuf)
          .update('nebulaloom-oauth-native-enc-root-v2')
          .digest(),
      };
      cachedCryptoKeys = keys;
      return keys;
    })().finally(() => {
      cryptoKeysPromise = null;
    });
    return cryptoKeysPromise;
  };

  const readEnvDefaults = (): AuthProvidersStoredConfig => {
    const gId = (process.env.NEBULALOOM_OAUTH_GOOGLE_CLIENT_ID ?? '').trim();
    const gSec = (process.env.NEBULALOOM_OAUTH_GOOGLE_CLIENT_SECRET ?? '').trim();
    const ghId = (process.env.NEBULALOOM_OAUTH_GITHUB_CLIENT_ID ?? '').trim();
    const ghSec = (process.env.NEBULALOOM_OAUTH_GITHUB_CLIENT_SECRET ?? '').trim();
    const resendKey = (process.env.NEBULALOOM_RESEND_API_KEY ?? '').trim();
    const smtpHost = (process.env.NEBULALOOM_SMTP_HOST ?? '').trim();
    const smtpPort = Number.parseInt(process.env.NEBULALOOM_SMTP_PORT ?? '465', 10) || 465;
    const smtpSecure = envBool(process.env.NEBULALOOM_SMTP_SECURE, smtpPort === 465);
    const smtpUser = (process.env.NEBULALOOM_SMTP_USER ?? '').trim();
    const smtpPass = (process.env.NEBULALOOM_SMTP_PASS ?? '').trim();
    const mailProvider: 'none' | 'smtp' | 'resend' = resendKey
      ? 'resend'
      : smtpHost
        ? 'smtp'
        : 'none';
    const mailFrom =
      (process.env.NEBULALOOM_MAIL_FROM ?? '').trim() ||
      (smtpUser ? `NebulaLoom <${smtpUser}>` : 'NebulaLoom <noreply@nebulaloom.com>');
    const mailReady = mailProvider !== 'none' || Boolean(customMailSender);
    return {
      googleEnabled: Boolean(gId && gSec),
      googleClientId: gId,
      googleClientSecret: gSec,
      githubEnabled: Boolean(ghId && ghSec),
      githubClientId: ghId,
      githubClientSecret: ghSec,
      mailProvider,
      mailFrom,
      smtpHost,
      smtpPort,
      smtpSecure,
      smtpUser,
      smtpPass,
      resendApiKey: resendKey,
      requireEmailVerification: envBool(process.env.NEBULALOOM_REQUIRE_EMAIL_VERIFICATION, mailReady),
      updatedAt: null,
      updatedBy: null,
    };
  };

  let cachedConfig: AuthProvidersStoredConfig | null = null;
  let loadedAt = 0;

  const loadConfig = async (force = false): Promise<AuthProvidersStoredConfig> => {
    if (!force && cachedConfig && Date.now() - loadedAt < 15_000) {
      return cachedConfig;
    }
    const envDef = readEnvDefaults();
    try {
      const raw = await kernel.vault.getSecret('core', VAULT_AUTH_PROVIDERS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AuthProvidersStoredConfig>;
        cachedConfig = {
          ...envDef,
          ...parsed,
          googleClientId: parsed.googleClientId ?? envDef.googleClientId,
          googleClientSecret: parsed.googleClientSecret ?? envDef.googleClientSecret,
          githubClientId: parsed.githubClientId ?? envDef.githubClientId,
          githubClientSecret: parsed.githubClientSecret ?? envDef.githubClientSecret,
          smtpPort: Number(parsed.smtpPort ?? envDef.smtpPort) || 465,
        };
        loadedAt = Date.now();
        return cachedConfig;
      }
    } catch {
      // fallback to env defaults
    }
    cachedConfig = envDef;
    loadedAt = Date.now();
    return cachedConfig;
  };

  const isMailConfigured = (cfg: AuthProvidersStoredConfig): boolean => {
    if (customMailSender) return true;
    if (cfg.mailProvider === 'resend') return Boolean(cfg.resendApiKey.trim());
    if (cfg.mailProvider === 'smtp') return Boolean(cfg.smtpHost.trim());
    return false;
  };

  const getPublicCapabilities = () => {
    const cfg = cachedConfig ?? readEnvDefaults();
    const mailReady = isMailConfigured(cfg);
    return {
      providers: {
        google: Boolean(cfg.googleEnabled && cfg.googleClientId && cfg.googleClientSecret),
        github: Boolean(cfg.githubEnabled && cfg.githubClientId && cfg.githubClientSecret),
        nativeHandoff: true,
      },
      mailConfigured: mailReady,
      emailVerificationRequired: Boolean(cfg.requireEmailVerification && mailReady),
    };
  };

  const deliverEmail = async (
    cfg: AuthProvidersStoredConfig,
    msg: OutboundEmailMessage
  ): Promise<{ sent: boolean; provider: string; error?: string }> => {
    if (customMailSender) {
      await customMailSender(msg);
      return { sent: true, provider: 'custom' };
    }
    if (cfg.mailProvider === 'resend' && cfg.resendApiKey) {
      await sendViaResend(
        cfg.resendApiKey,
        cfg.mailFrom || 'NebulaLoom <noreply@nebulaloom.com>',
        msg,
        mailFetchFn
      );
      return { sent: true, provider: 'resend' };
    }
    if (cfg.mailProvider === 'smtp' && cfg.smtpHost) {
      await sendViaSmtp(
        {
          host: cfg.smtpHost,
          port: cfg.smtpPort || 465,
          secure: cfg.smtpSecure,
          user: cfg.smtpUser,
          pass: cfg.smtpPass,
          from: cfg.mailFrom || cfg.smtpUser || 'NebulaLoom <noreply@nebulaloom.com>',
        },
        msg
      );
      return { sent: true, provider: 'smtp' };
    }
    return { sent: false, provider: 'none', error: '未配置 SMTP 或 Resend 发信服务' };
  };

  const sendActivationEmail: AuthProvidersRuntime['sendActivationEmail'] = async ({
    to,
    code,
    token,
    baseUrl,
    displayName,
  }) => {
    const cfg = await loadConfig();
    const verifyUrl = `${baseUrl.replace(/\/+$/, '')}/api/auth/verify-email?token=${encodeURIComponent(token)}`;
    const greeting = displayName ? `${displayName}` : to;
    const subject = `【NebulaLoom 星织】您的邮箱注册激活码：${code}`;
    const text = [
      `您好 ${greeting}，`,
      '',
      `感谢注册 NebulaLoom（星织）！请输入下方 6 位验证码完成账号激活（24 小时内有效）：`,
      '',
      `激活验证码：${code}`,
      '',
      `或直接点击以下链接一键激活并登录：`,
      verifyUrl,
      '',
      `如果这不是您本人操作，请忽略此邮件。`,
    ].join('\n');
    const html = `
      <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:520px;margin:24px auto;padding:28px;border:1px solid #e2e8f0;border-radius:16px;background:#ffffff;color:#0f172a;">
        <div style="font-size:18px;font-weight:700;color:#4f46e5;margin-bottom:12px;">NebulaLoom · 星织</div>
        <p style="font-size:14px;line-height:1.6;margin:0 0 16px;">您好 ${greeting}，欢迎加入 NebulaLoom！请使用以下 6 位验证码激活您的账号（24 小时内有效）：</p>
        <div style="font-size:32px;font-weight:800;letter-spacing:8px;text-align:center;padding:16px;border-radius:12px;background:#f1f5f9;color:#1e293b;margin:16px 0;">${code}</div>
        <div style="text-align:center;margin:20px 0;">
          <a href="${verifyUrl}" style="display:inline-block;padding:12px 24px;border-radius:10px;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;">一键激活并进入工作台</a>
        </div>
        <p style="font-size:12px;color:#64748b;margin-top:20px;">如按钮无法点击，请复制链接到浏览器打开：<br/><span style="word-break:break-all;">${verifyUrl}</span></p>
      </div>
    `;
    try {
      return await deliverEmail(cfg, { to, subject, text, html });
    } catch (err) {
      return {
        sent: false,
        provider: cfg.mailProvider,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  };

  const signState = async (payload: Record<string, unknown>): Promise<string> => {
    const { stateSecret } = await getOAuthCryptoKeys();
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = createHmac('sha256', stateSecret).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  };

  const verifyState = async (raw: string): Promise<Record<string, unknown> | null> => {
    try {
      if (!raw || raw.length > 4096) return null;
      const parts = raw.split('.');
      if (parts.length !== 2) return null;
      const [encoded, sig] = parts as [string, string];
      const { stateSecret } = await getOAuthCryptoKeys();
      const expected = createHmac('sha256', stateSecret).update(encoded).digest('base64url');
      const a = Buffer.from(sig, 'utf8');
      const b = Buffer.from(expected, 'utf8');
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      const obj = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<
        string,
        unknown
      >;
      if (typeof obj.exp === 'number' && obj.exp < Date.now()) return null;
      return obj;
    } catch (err) {
      if (err instanceof OAuthCryptoUnavailableError) throw err;
      return null;
    }
  };

  const constantTimeEqualUtf8 = (left: string, right: string): boolean => {
    const a = Buffer.from(left, 'utf8');
    const b = Buffer.from(right, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  };

  const sanitizeSameOriginReturnTo = (raw: string | undefined, origin: string): string => {
    const candidate = (raw ?? '').trim();
    if (!candidate || !candidate.startsWith('/') || candidate.startsWith('//')) return '/';
    try {
      const base = new URL(origin);
      const resolved = new URL(candidate, base);
      if (resolved.origin !== base.origin) return '/';
      return `${resolved.pathname}${resolved.search}${resolved.hash}`;
    } catch {
      return '/';
    }
  };

  // ==================== 1. Email Activation Endpoints ====================

  app.post('/api/auth/verify-email', async (c) => {
    try {
      const idp = kernel.getIdentityProvider();
      if (!idp.verifyEmailActivation) {
        return c.json({ error: '当前认证模式不支持邮箱激活' }, 400);
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        token?: string;
        email?: string;
        code?: string;
      };
      const res = await idp.verifyEmailActivation(body);
      applySessionCookie(c, res.session.token);
      return c.json({ ok: true, session: res.session, workspace: res.workspace, email: res.email });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/auth/verify-email', async (c) => {
    try {
      const token = c.req.query('token')?.trim() || '';
      const idp = kernel.getIdentityProvider();
      if (!token || !idp.verifyEmailActivation) {
        return c.redirect('/?authError=invalid_verification_token');
      }
      const res = await idp.verifyEmailActivation({ token });
      applySessionCookie(c, res.session.token);
      return c.redirect('/?emailVerified=1');
    } catch (err) {
      const msg = encodeURIComponent(err instanceof Error ? err.message : '激活失败');
      return c.redirect(`/?authError=${msg}`);
    }
  });

  const resendCooldown = new Map<string, number>();

  app.post('/api/auth/resend-verification', async (c) => {
    try {
      const idp = kernel.getIdentityProvider();
      if (!idp.resendEmailVerification) {
        return c.json({ error: '当前认证模式不支持邮箱激活' }, 400);
      }
      const body = (await c.req.json().catch(() => ({}))) as { email?: string };
      const email = String(body.email ?? '').trim().toLowerCase();
      if (!email) return c.json({ error: '请填写注册邮箱' }, 400);
      const last = resendCooldown.get(email) ?? 0;
      if (Date.now() - last < 45_000) {
        return c.json({ error: '发送过于频繁，请 45 秒后再试' }, 429);
      }
      const payload = await idp.resendEmailVerification(email);
      resendCooldown.set(email, Date.now());
      const sendRes = await sendActivationEmail({
        to: payload.email,
        code: payload.code,
        token: payload.token,
        baseUrl: resolvePublicOrigin(c),
      });
      if (!sendRes.sent) {
        return c.json(
          { error: `激活邮件发送失败：${sendRes.error || '请检查发信配置'}` },
          503
        );
      }
      return c.json({ ok: true, email: payload.email, expiresAt: payload.expiresAt });
    } catch (err) {
      return handleError(c, err);
    }
  });

  // ==================== 2. Google & GitHub OAuth 2.0 Flows (Web + Native App Handoff) ====================

  const sha256Base64Url = (input: string): string =>
    createHash('sha256').update(input, 'utf8').digest('base64url');

  const deriveHandoffKey = async (handoffId: string): Promise<Buffer> => {
    const { handoffEncRoot } = await getOAuthCryptoKeys();
    return createHmac('sha256', handoffEncRoot).update(`v2:${handoffId}`).digest();
  };

  const encryptHandoffPayload = async (
    payloadJson: string,
    handoffId: string,
    codeChallenge: string
  ): Promise<string> => {
    const key = await deriveHandoffKey(handoffId);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(`v2:${handoffId}:${codeChallenge}`, 'utf8'));
    const encrypted = Buffer.concat([cipher.update(payloadJson, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v2.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
  };

  const decryptHandoffPayload = async (
    blob: string,
    handoffId: string,
    codeChallenge: string
  ): Promise<string | null> => {
    try {
      const parts = blob.split('.');
      if (parts.length !== 4 || parts[0] !== 'v2') return null;
      const [, ivB64, tagB64, ctB64] = parts as [string, string, string, string];
      const iv = Buffer.from(ivB64, 'base64url');
      const tag = Buffer.from(tagB64, 'base64url');
      const ct = Buffer.from(ctB64, 'base64url');
      if (iv.length !== 12 || tag.length !== 16 || ct.length === 0) return null;
      const key = await deriveHandoffKey(handoffId);
      const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
      decipher.setAAD(Buffer.from(`v2:${handoffId}:${codeChallenge}`, 'utf8'));
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ct), decipher.final()]);
      return plain.toString('utf8');
    } catch {
      return null;
    }
  };

  const escapeHtml = (raw: string): string =>
    raw
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const buildNativeReturnUrl = (
    returnMode: string,
    loopbackPort: number | null,
    params: Record<string, string>
  ): string | null => {
    const qs = new URLSearchParams(params).toString();
    if (returnMode === 'loopback') {
      const port = Number(loopbackPort);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
      return `http://127.0.0.1:${port}/oauth/callback?${qs}`;
    }
    if (returnMode === 'deeplink') {
      return `nebulaloom://oauth/callback?${qs}`;
    }
    return null;
  };

  const renderNativeOAuthBridgeResponse = (
    c: Context,
    opts: {
      ok: boolean;
      provider?: string;
      returnMode?: string;
      loopbackPort?: number | null;
      returnUrl?: string | null;
      manualCode?: string | null;
      userLabel?: string | null;
      error?: string | null;
    }
  ): Response => {
    const nonce = randomBytes(16).toString('base64');
    const providerTitle =
      opts.provider === 'google' ? 'Google' : opts.provider === 'github' ? 'GitHub' : 'OAuth';
    const isDesktop = opts.returnMode === 'loopback';
    const validPort =
      isDesktop &&
      Number.isInteger(Number(opts.loopbackPort)) &&
      Number(opts.loopbackPort) >= 1024 &&
      Number(opts.loopbackPort) <= 65535
        ? Number(opts.loopbackPort)
        : null;
    const title = opts.ok
      ? `${providerTitle} 授权已完成 — 返回星织客户端`
      : `${providerTitle} 登录未完成 — 星织客户端`;
    const heading = opts.ok
      ? `${providerTitle} 授权已完成，正在通知星织${isDesktop ? '桌面端' : ' App'}…`
      : `${providerTitle} 登录未完成`;
    const subtext = opts.ok
      ? opts.userLabel
        ? `已验证账号：${opts.userLabel}。请在星织客户端中完成登录确认；如未自动切回前台，可点击下方按钮或复制一次性登录码。`
        : '如未自动切回客户端，请点击下方按钮或复制一次性登录码。'
      : opts.error || '登录请求已取消或过期，请返回星织客户端重试。';
    const safeReturnUrl = opts.returnUrl || '';
    const safeManualCode = opts.manualCode || '';
    const safeJsTarget = JSON.stringify(safeReturnUrl)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e');
    const connectSrc = validPort ? `http://127.0.0.1:${validPort}` : "'none'";
    const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="referrer" content="no-referrer" />
  <title>${escapeHtml(title)}</title>
  <style nonce="${nonce}">
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
      padding: 24px; background: radial-gradient(circle at top, #1e1b4b 0%, #020617 65%);
      color: #e2e8f0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .card {
      width: 100%; max-width: 440px; border-radius: 20px; padding: 28px 24px;
      background: rgba(15, 23, 42, 0.92); border: 1px solid rgba(148, 163, 184, 0.2);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45); text-align: center;
    }
    .badge {
      width: 56px; height: 56px; margin: 0 auto 16px; border-radius: 16px;
      display: flex; align-items: center; justify-content: center; font-size: 26px; font-weight: 700;
      background: ${opts.ok ? 'rgba(16, 185, 129, 0.16)' : 'rgba(244, 63, 94, 0.16)'};
      color: ${opts.ok ? '#34d399' : '#fb7185'};
      border: 1px solid ${opts.ok ? 'rgba(52, 211, 153, 0.35)' : 'rgba(251, 113, 133, 0.35)'};
    }
    h1 { margin: 0 0 10px; font-size: 19px; line-height: 1.4; color: #f8fafc; }
    p { margin: 0 0 20px; font-size: 13.5px; line-height: 1.65; color: #94a3b8; word-break: break-word; }
    .status-note {
      margin: 0 0 16px; padding: 10px 12px; border-radius: 10px; font-size: 12.5px;
      background: rgba(79, 70, 229, 0.14); border: 1px solid rgba(99, 102, 241, 0.32); color: #c7d2fe;
      display: none;
    }
    .status-note.show { display: block; }
    .status-note.ok {
      background: rgba(16, 185, 129, 0.14); border-color: rgba(52, 211, 153, 0.35); color: #a7f3d0;
    }
    .btn {
      display: inline-flex; align-items: center; justify-content: center; width: 100%;
      padding: 12px 18px; border-radius: 12px; font-size: 14px; font-weight: 600;
      text-decoration: none; cursor: pointer; border: none;
      background: #4f46e5; color: #ffffff; transition: background 0.15s;
    }
    .btn:hover { background: #6366f1; }
    details {
      margin-top: 16px; text-align: left; border-radius: 12px; padding: 10px 12px;
      background: rgba(2, 6, 23, 0.72); border: 1px solid rgba(148, 163, 184, 0.16);
    }
    summary { cursor: pointer; font-size: 12px; color: #94a3b8; user-select: none; }
    .code-row { margin-top: 10px; display: flex; gap: 8px; }
    .code-input {
      flex: 1; min-width: 0; padding: 8px 10px; border-radius: 8px; font-size: 11px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      background: #0f172a; color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.25);
    }
    .copy-btn {
      padding: 8px 12px; border-radius: 8px; border: 1px solid rgba(99, 102, 241, 0.45);
      background: rgba(79, 70, 229, 0.2); color: #c7d2fe; font-size: 12px; font-weight: 600;
      cursor: pointer; white-space: nowrap;
    }
    .hint { margin-top: 14px; font-size: 11.5px; color: #64748b; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${opts.ok ? '✓' : '!'}</div>
    <h1 id="bridgeHeading">${escapeHtml(heading)}</h1>
    <p id="bridgeSubtext">${escapeHtml(subtext)}</p>
    <div id="statusNote" class="status-note"></div>
    ${safeReturnUrl ? `<a id="returnBtn" class="btn" href="${escapeHtml(safeReturnUrl)}">${opts.ok ? `返回星织${isDesktop ? '桌面端' : ' App'}完成登录` : `返回星织${isDesktop ? '桌面端' : ' App'}`}</a>` : ''}
    ${safeManualCode ? `<details id="manualDetails">
      <summary>未自动跳转？展开复制一次性登录码（120 秒内有效）</summary>
      <div class="code-row">
        <input id="manualCode" class="code-input" readonly value="${escapeHtml(safeManualCode)}" />
        <button id="copyBtn" type="button" class="copy-btn">复制</button>
      </div>
    </details>` : ''}
    <div class="hint">NebulaLoom · 星织安全客户端授权通道（此页面不会在浏览器中保留登录状态）</div>
  </div>
  <script nonce="${nonce}">
    (function () {
      var target = ${safeJsTarget};
      var isDesktop = ${isDesktop ? 'true' : 'false'};
      var statusNote = document.getElementById('statusNote');
      var manualDetails = document.getElementById('manualDetails');
      if (target) {
        if (isDesktop && typeof fetch === 'function') {
          var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
          var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 2500) : null;
          fetch(target, {
            method: 'GET',
            mode: 'cors',
            credentials: 'omit',
            headers: { Accept: 'application/json' },
            signal: ctrl ? ctrl.signal : undefined
          }).then(function (res) {
            if (timer) clearTimeout(timer);
            if (!res.ok) throw new Error('loopback_status_' + res.status);
            if (statusNote) {
              statusNote.className = 'status-note show ok';
              statusNote.textContent = '已自动送达星织桌面端，请切回客户端查看并安全关闭此标签页。';
            }
          }).catch(function () {
            if (timer) clearTimeout(timer);
            if (manualDetails) manualDetails.open = true;
            if (statusNote) {
              statusNote.className = 'status-note show';
              statusNote.textContent = '未能自动连接本机桌面端，请点击上方按钮或复制下方一次性登录码粘贴到桌面端。';
            }
          });
        } else if (!isDesktop) {
          setTimeout(function () {
            try { window.location.href = target; } catch (e) {}
          }, 60);
        }
      }
      var copyBtn = document.getElementById('copyBtn');
      var codeInput = document.getElementById('manualCode');
      if (copyBtn && codeInput) {
        copyBtn.addEventListener('click', function () {
          codeInput.focus();
          codeInput.select();
          var val = codeInput.value;
          var fallbackCopy = function () {
            var ok = false;
            try { ok = Boolean(document.execCommand('copy')); } catch (e) { ok = false; }
            copyBtn.textContent = ok ? '已复制' : '请手动复制';
          };
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(val).then(function () {
              copyBtn.textContent = '已复制';
            }).catch(fallbackCopy);
          } else {
            fallbackCopy();
          }
        });
      }
    })();
  </script>
</body>
</html>`;
    const csp = [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      `connect-src ${connectSrc}`,
      "base-uri 'none'",
      "frame-ancestors 'none'",
      "form-action 'none'",
    ].join('; ');
    return c.html(html, 200, {
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      Pragma: 'no-cache',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': csp,
    });
  };

  const nativeOAuthRateMap = new Map<string, { count: number; resetAt: number }>();
  const checkNativeOAuthRateLimit = (c: Context, bucket: string, maxPerMin: number): boolean => {
    const ip = (
      c.req.header('cf-connecting-ip') ||
      c.req.header('x-forwarded-for')?.split(',')[0] ||
      c.req.header('x-real-ip') ||
      'unknown'
    ).trim();
    const key = `${bucket}:${ip}`;
    const now = Date.now();
    if (nativeOAuthRateMap.size > 2000) {
      for (const [k, v] of nativeOAuthRateMap) {
        if (v.resetAt <= now) nativeOAuthRateMap.delete(k);
      }
    }
    const cur = nativeOAuthRateMap.get(key);
    if (!cur || cur.resetAt <= now) {
      nativeOAuthRateMap.set(key, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    if (cur.count >= maxPerMin) return false;
    cur.count += 1;
    return true;
  };

  interface VerifiedOAuthHandoffPayload {
    profile: {
      providerUserId: string;
      email: string;
      emailVerified: boolean;
      displayName: string;
      avatarUrl?: string;
      preferredUsername?: string;
    };
    inviteCode?: string;
    orgName?: string;
    createOrg: boolean;
  }

  app.post('/api/auth/oauth/native/init', async (c) => {
    try {
      if (!checkNativeOAuthRateLimit(c, 'init', 30)) {
        return c.json({ error: '请求过于频繁，请稍后再试' }, 429, { 'Retry-After': '30' });
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        provider?: string;
        codeChallenge?: string;
        returnMode?: string;
        loopbackPort?: number;
        inviteCode?: string;
        orgName?: string;
        createOrg?: boolean;
      };
      const provider = String(body.provider ?? '').trim().toLowerCase();
      if (provider !== 'google' && provider !== 'github') {
        return c.json({ error: '不支持的第三方登录提供商' }, 400);
      }
      const codeChallenge = String(body.codeChallenge ?? '').trim();
      if (!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)) {
        return c.json({ error: '无效的 PKCE S256 校验参数（codeChallenge 必须为 43 位 Base64URL）' }, 400);
      }
      const returnMode = String(body.returnMode ?? '').trim().toLowerCase();
      if (returnMode !== 'loopback' && returnMode !== 'deeplink') {
        return c.json({ error: '不支持的客户端回调模式' }, 400);
      }
      let loopbackPort: number | null = null;
      if (returnMode === 'loopback') {
        const port = Number(body.loopbackPort);
        if (!Number.isInteger(port) || port < 1024 || port > 65535) {
          return c.json({ error: '无效的本机回调端口' }, 400);
        }
        loopbackPort = port;
      }

      const cfg = await loadConfig();
      if (provider === 'google' && (!cfg.googleEnabled || !cfg.googleClientId || !cfg.googleClientSecret)) {
        return c.json({ error: 'Google 登录暂未配置' }, 400);
      }
      if (provider === 'github' && (!cfg.githubEnabled || !cfg.githubClientId || !cfg.githubClientSecret)) {
        return c.json({ error: 'GitHub 登录暂未配置' }, 400);
      }

      // Ensure OAuth root secret is available before creating a handoff record
      await getOAuthCryptoKeys();

      const now = Date.now();
      const expiresAt = now + 10 * 60_000;
      const handoffId = randomBytes(24).toString('base64url');
      const inviteCode =
        typeof body.inviteCode === 'string' && body.inviteCode.trim()
          ? body.inviteCode.trim().slice(0, 128)
          : null;
      const orgName =
        typeof body.orgName === 'string' && body.orgName.trim()
          ? body.orgName.trim().slice(0, 120)
          : null;
      const createOrg = body.createOrg === false ? false : true;

      await kernel.db.coreQuery(
        'DELETE FROM core_oauth_native_handoffs WHERE expires_at < $1',
        [now]
      );
      await kernel.db.coreQuery(
        `INSERT INTO core_oauth_native_handoffs
         (handoff_id, provider, code_challenge, return_mode, loopback_port, invite_code, org_name, create_org, status, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9, $10)`,
        [handoffId, provider, codeChallenge, returnMode, loopbackPort, inviteCode, orgName, createOrg, now, expiresAt]
      );

      const origin = resolvePublicOrigin(c);
      const authorizeUrl = `${origin}/api/auth/oauth/${provider}?handoff=${encodeURIComponent(handoffId)}`;
      return c.json(
        {
          ok: true,
          handoffId,
          authorizeUrl,
          expiresInSec: 600,
          exchangeWindowSec: 120,
        },
        200,
        { 'Cache-Control': 'no-store' }
      );
    } catch (err) {
      if (err instanceof OAuthCryptoUnavailableError) {
        return c.json(
          { error: err.message, retryable: true },
          503,
          { 'Cache-Control': 'no-store' }
        );
      }
      return handleError(c, err);
    }
  });

  app.post('/api/auth/oauth/native/exchange', async (c) => {
    type RedemptionState = 'not_started' | 'outcome_unknown' | 'consumed';
    let redemptionState: RedemptionState = 'not_started';
    try {
      if (!checkNativeOAuthRateLimit(c, 'exchange', 30)) {
        return c.json(
          { error: '请求过于频繁，请稍后再试', retryable: true, consumed: false },
          429,
          { 'Retry-After': '30', 'Cache-Control': 'no-store' }
        );
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        handoffId?: string;
        code?: string;
        codeVerifier?: string;
      };
      const handoffId = String(body.handoffId ?? '').trim();
      const code = String(body.code ?? '').trim();
      const codeVerifier = String(body.codeVerifier ?? '').trim();
      if (
        !/^[A-Za-z0-9_-]{16,64}$/.test(handoffId) ||
        !/^[A-Za-z0-9_-]{32,128}$/.test(code) ||
        !/^[A-Za-z0-9_-]{43,128}$/.test(codeVerifier)
      ) {
        return c.json(
          { error: '客户端登录凭证格式无效，请重新发起登录', retryable: false, consumed: false },
          400,
          { 'Cache-Control': 'no-store' }
        );
      }

      // Verify OAuth crypto root key is ready BEFORE consuming the one-time credential!
      await getOAuthCryptoKeys();

      const codeChallenge = sha256Base64Url(codeVerifier);
      const exchangeCodeHash = sha256Base64Url(code);
      const now = Date.now();

      // Transition to outcome_unknown right before issuing the atomic DB DELETE so uncertain DB failures NEVER claim consumed=false
      redemptionState = 'outcome_unknown';
      const rows = await kernel.db.coreQuery<{
        provider: string;
        encrypted_token: string | null;
        code_challenge: string;
        user_label: string | null;
      }>(
        `DELETE FROM core_oauth_native_handoffs
          WHERE handoff_id = $1
            AND status = 'ready'
            AND code_challenge = $2
            AND exchange_code_hash = $3
            AND failed_attempts < 5
            AND expires_at > $4
          RETURNING provider, encrypted_token, code_challenge, user_label`,
        [handoffId, codeChallenge, exchangeCodeHash, now]
      );

      const redeemed = rows[0];
      if (!redeemed || !redeemed.encrypted_token) {
        const bumped = await kernel.db
          .coreQuery<{ failed_attempts: number }>(
            `UPDATE core_oauth_native_handoffs
                SET failed_attempts = failed_attempts + 1
              WHERE handoff_id = $1 AND status = 'ready'
              RETURNING failed_attempts`,
            [handoffId]
          )
          .catch(() => [] as Array<{ failed_attempts: number }>);
        if ((bumped[0]?.failed_attempts ?? 0) >= 5) {
          await kernel.db
            .coreQuery('DELETE FROM core_oauth_native_handoffs WHERE handoff_id = $1', [handoffId])
            .catch(() => {});
        }
        return c.json(
          { error: '登录凭证无效、已过期或已被使用，请重新登录', retryable: false },
          400,
          { 'Cache-Control': 'no-store' }
        );
      }

      // From this point on, the one-time handoff credential has been permanently consumed (at-most-once guarantee).
      redemptionState = 'consumed';

      const plainPayload = await decryptHandoffPayload(
        redeemed.encrypted_token,
        handoffId,
        redeemed.code_challenge
      );
      if (!plainPayload) {
        return c.json(
          { error: '登录凭证校验失败，请重新登录', retryable: false, consumed: true },
          400,
          { 'Cache-Control': 'no-store' }
        );
      }

      let parsedPayload: VerifiedOAuthHandoffPayload;
      try {
        parsedPayload = JSON.parse(plainPayload) as VerifiedOAuthHandoffPayload;
      } catch {
        return c.json(
          { error: '登录凭证解析失败，请重新登录', retryable: false, consumed: true },
          400,
          { 'Cache-Control': 'no-store' }
        );
      }

      const idp = kernel.getIdentityProvider();
      if (!idp.authenticateOrRegisterOAuth) {
        return c.json(
          { error: '当前服务器认证插件不支持 OAuth 登录', retryable: false, consumed: true },
          400,
          { 'Cache-Control': 'no-store' }
        );
      }

      // IdP side-effects execute AT MOST ONCE per claimed handoff, strictly after atomic single-use PKCE verification.
      const redeemedProvider: 'google' | 'github' =
        redeemed.provider === 'github' ? 'github' : 'google';
      const authRes = await idp.authenticateOrRegisterOAuth({
        provider: redeemedProvider,
        ...parsedPayload.profile,
        inviteCode: parsedPayload.inviteCode,
        orgName: parsedPayload.orgName,
        createOrg: parsedPayload.createOrg,
      });

      await kernel.audit
        .record({
          workspaceId: 'system',
          actorId: authRes.session.principal.id || 'oauth-native',
          actorType: 'user',
          action: 'auth.oauth.native_exchange',
          resource: redeemed.provider,
          decision: 'allow',
          metadata: { provider: redeemed.provider },
        })
        .catch(() => {});

      return c.json(
        {
          ok: true,
          provider: redeemed.provider,
          userLabel: redeemed.user_label ?? undefined,
          session: { token: authRes.session.token },
        },
        200,
        { 'Cache-Control': 'no-store' }
      );
    } catch (err) {
      if (redemptionState === 'not_started') {
        return c.json(
          {
            error:
              err instanceof OAuthCryptoUnavailableError
                ? err.message
                : '服务端暂时繁忙，请点击重试完成登录',
            retryable: true,
            consumed: false,
          },
          503,
          { 'Cache-Control': 'no-store' }
        );
      }
      if (redemptionState === 'outcome_unknown') {
        return c.json(
          {
            error: '服务端处理异常，无法确认一次性登录凭证是否已消费，请重新发起登录',
            retryable: false,
            outcomeUnknown: true,
          },
          503,
          { 'Cache-Control': 'no-store' }
        );
      }
      return c.json(
        {
          error: '登录凭证已消费，但账号登录未能完成，请重新发起登录',
          retryable: false,
          consumed: true,
        },
        500,
        { 'Cache-Control': 'no-store' }
      );
    }
  });

  app.post('/api/auth/oauth/native/cancel', async (c) => {
    try {
      if (!checkNativeOAuthRateLimit(c, 'cancel', 60)) {
        return c.json({ error: '请求过于频繁，请稍后再试' }, 429, { 'Retry-After': '15' });
      }
      const body = (await c.req.json().catch(() => ({}))) as {
        handoffId?: string;
        codeVerifier?: string;
      };
      const handoffId = String(body.handoffId ?? '').trim();
      const codeVerifier = String(body.codeVerifier ?? '').trim();
      if (/^[A-Za-z0-9_-]{16,64}$/.test(handoffId) && /^[A-Za-z0-9_-]{43,128}$/.test(codeVerifier)) {
        const codeChallenge = sha256Base64Url(codeVerifier);
        await kernel.db.coreQuery(
          'DELETE FROM core_oauth_native_handoffs WHERE handoff_id = $1 AND code_challenge = $2',
          [handoffId, codeChallenge]
        );
      }
      return c.json({ ok: true });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.get('/api/auth/oauth/:provider', async (c) => {
    try {
      const provider = c.req.param('provider').toLowerCase();
      if (provider !== 'google' && provider !== 'github') {
        return c.json({ error: 'Unsupported OAuth provider' }, 400);
      }
      const cfg = await loadConfig();
      const origin = resolvePublicOrigin(c);
      const callbackUrl = `${origin}/api/auth/oauth/${provider}/callback`;
      const handoffId = c.req.query('handoff')?.trim() || '';

      let inviteCode = c.req.query('inviteCode')?.trim() || '';
      let orgName = c.req.query('orgName')?.trim() || '';
      const createOrgRaw = c.req.query('createOrg');
      let createOrg = createOrgRaw === 'false' || createOrgRaw === '0' ? false : true;
      const returnTo = sanitizeSameOriginReturnTo(c.req.query('returnTo'), origin);

      const attemptId = randomBytes(8).toString('hex');

      if (handoffId) {
        if (!/^[A-Za-z0-9_-]{16,64}$/.test(handoffId)) {
          return renderNativeOAuthBridgeResponse(c, {
            ok: false,
            provider,
            error: '客户端登录链接无效，请返回星织客户端重新发起登录。',
          });
        }
        // Record latest active_attempt_id so stale browser tabs cannot interfere with newer attempts
        const rows = await kernel.db.coreQuery<{
          provider: string;
          status: string;
        }>(
          `UPDATE core_oauth_native_handoffs
              SET active_attempt_id = $1
            WHERE handoff_id = $2
              AND status = 'pending'
              AND provider = $3
              AND expires_at > $4
            RETURNING provider, status`,
          [attemptId, handoffId, provider, Date.now()]
        );
        if (!rows[0]) {
          return renderNativeOAuthBridgeResponse(c, {
            ok: false,
            provider,
            error: '本次客户端登录会话已过期或已失效，请返回星织客户端重试。',
          });
        }
      }

      const nonce = randomBytes(16).toString('hex');
      // For native handoffs, keep invite/org metadata strictly in DB (not duplicated in signed state)
      const state = await signState(
        handoffId
          ? {
              nonce,
              attemptId,
              provider,
              handoffId,
              exp: Date.now() + 10 * 60_000,
            }
          : {
              nonce,
              attemptId,
              provider,
              inviteCode,
              orgName,
              createOrg,
              returnTo,
              exp: Date.now() + 10 * 60_000,
            }
      );

      const isHttps = origin.startsWith('https://');
      const cookieOpts = {
        httpOnly: true,
        sameSite: 'Lax' as const,
        secure: isHttps,
        path: '/',
        maxAge: 600,
      };
      // Per-attempt isolated CSRF cookie prevents concurrent tabs/reopens from clobbering each other
      setCookie(c, `${OAUTH_STATE_COOKIE}_${attemptId}`, state, cookieOpts);
      if (!handoffId) {
        // Keep legacy cookie name populated for Web OAuth backward compatibility
        setCookie(c, OAUTH_STATE_COOKIE, state, cookieOpts);
      }

      if (provider === 'google') {
        if (!cfg.googleEnabled || !cfg.googleClientId || !cfg.googleClientSecret) {
          if (handoffId) {
            return renderNativeOAuthBridgeResponse(c, {
              ok: false,
              provider,
              error: '当前服务端暂未启用 Google 登录',
            });
          }
          return c.redirect('/?authError=' + encodeURIComponent('Google 登录暂未配置'));
        }
        const params = new URLSearchParams({
          client_id: cfg.googleClientId,
          redirect_uri: callbackUrl,
          response_type: 'code',
          scope: 'openid email profile',
          state,
          prompt: 'select_account',
        });
        return c.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
      }

      if (!cfg.githubEnabled || !cfg.githubClientId || !cfg.githubClientSecret) {
        if (handoffId) {
          return renderNativeOAuthBridgeResponse(c, {
            ok: false,
            provider,
            error: '当前服务端暂未启用 GitHub 登录',
          });
        }
        return c.redirect('/?authError=' + encodeURIComponent('GitHub 登录暂未配置'));
      }
      const params = new URLSearchParams({
        client_id: cfg.githubClientId,
        redirect_uri: callbackUrl,
        scope: 'read:user user:email',
        state,
      });
      return c.redirect(`https://github.com/login/oauth/authorize?${params.toString()}`);
    } catch (err) {
      if (err instanceof OAuthCryptoUnavailableError) {
        return c.text('OAuth 安全服务暂不可用，请稍后重试', 503, {
          'Cache-Control': 'no-store',
        });
      }
      return handleError(c, err);
    }
  });

  app.get('/api/auth/oauth/:provider/callback', async (c) => {
    const provider = c.req.param('provider').toLowerCase();
    const stateParam = c.req.query('state')?.trim() || '';

    // Unified strict validation BEFORE mutating any handoff state or deleting cookies
    if (provider !== 'google' && provider !== 'github') {
      return c.redirect(`/?authError=${encodeURIComponent('不支持的第三方登录提供商')}`);
    }

    let parsedState: Record<string, unknown> | null = null;
    try {
      parsedState = stateParam ? await verifyState(stateParam) : null;
    } catch (err) {
      if (err instanceof OAuthCryptoUnavailableError) {
        return c.text('OAuth 安全服务暂不可用，请稍后重试', 503, { 'Cache-Control': 'no-store' });
      }
      parsedState = null;
    }
    if (!parsedState || parsedState.provider !== provider) {
      return c.redirect(
        `/?authError=${encodeURIComponent('OAuth 状态签名无效或已过期，请重试')}`
      );
    }

    const attemptId =
      typeof parsedState.attemptId === 'string' && /^[a-f0-9]{16}$/.test(parsedState.attemptId)
        ? parsedState.attemptId
        : '';
    const nativeHandoffId =
      typeof parsedState.handoffId === 'string' &&
      /^[A-Za-z0-9_-]{16,64}$/.test(parsedState.handoffId)
        ? parsedState.handoffId
        : '';

    const attemptCookieName = attemptId ? `${OAUTH_STATE_COOKIE}_${attemptId}` : OAUTH_STATE_COOKIE;
    const attemptCookieVal = getCookie(c, attemptCookieName) || '';
    const legacyCookieVal = !nativeHandoffId ? getCookie(c, OAUTH_STATE_COOKIE) || '' : '';
    const matchedAttemptCookie =
      Boolean(attemptCookieVal) && constantTimeEqualUtf8(attemptCookieVal, stateParam);
    const matchedLegacyCookie =
      Boolean(legacyCookieVal) && constantTimeEqualUtf8(legacyCookieVal, stateParam);

    if (!matchedAttemptCookie && !matchedLegacyCookie) {
      // Unverified CSRF callback: NEVER delete other cookies or mutate pending native handoffs!
      if (nativeHandoffId) {
        return renderNativeOAuthBridgeResponse(c, {
          ok: false,
          provider,
          error: 'OAuth 浏览器安全校验未通过（请勿跨浏览器打开授权链接，请返回星织客户端重新发起登录）。',
        });
      }
      return c.redirect(
        `/?authError=${encodeURIComponent('OAuth 安全校验失败（state 不匹配或已过期），请重试')}`
      );
    }

    // Consume ONLY the matched CSRF cookie(s) belonging to THIS exact attempt
    if (matchedAttemptCookie) {
      deleteCookie(c, attemptCookieName, { path: '/' });
    }
    if (!nativeHandoffId && matchedLegacyCookie) {
      deleteCookie(c, OAUTH_STATE_COOKIE, { path: '/' });
    }

    let claimedNativeRow:
      | {
          code_challenge: string;
          return_mode: string;
          loopback_port: number | null;
          invite_code: string | null;
          org_name: string | null;
          create_org: boolean;
        }
      | undefined;

    const failResponse = async (msg: string): Promise<Response> => {
      if (nativeHandoffId) {
        try {
          let row: { return_mode: string; loopback_port: number | null } | undefined;
          if (claimedNativeRow && attemptId) {
            // Only the attempt that owns `processing` may terminate its own processing row
            const deleted = await kernel.db.coreQuery<{
              return_mode: string;
              loopback_port: number | null;
            }>(
              `DELETE FROM core_oauth_native_handoffs
                WHERE handoff_id = $1
                  AND status = 'processing'
                  AND processing_attempt_id = $2
                RETURNING return_mode, loopback_port`,
              [nativeHandoffId, attemptId]
            );
            row = deleted[0] ?? {
              return_mode: claimedNativeRow.return_mode,
              loopback_port: claimedNativeRow.loopback_port,
            };
          } else if (attemptId) {
            // Only the latest active_attempt_id may cancel a pending handoff (stale tabs CANNOT clobber newer tabs)
            const deleted = await kernel.db.coreQuery<{
              return_mode: string;
              loopback_port: number | null;
            }>(
              `DELETE FROM core_oauth_native_handoffs
                WHERE handoff_id = $1
                  AND status = 'pending'
                  AND provider = $2
                  AND active_attempt_id = $3
                RETURNING return_mode, loopback_port`,
              [nativeHandoffId, provider, attemptId]
            );
            row = deleted[0];
            if (!row) {
              return renderNativeOAuthBridgeResponse(c, {
                ok: false,
                provider,
                error: '该旧授权窗口已失效，请在新打开的授权窗口或星织客户端中继续登录。',
              });
            }
          }
          const returnUrl = row
            ? buildNativeReturnUrl(row.return_mode, row.loopback_port, {
                handoff: nativeHandoffId,
                error: msg,
              })
            : null;
          return renderNativeOAuthBridgeResponse(c, {
            ok: false,
            provider,
            returnMode: row?.return_mode,
            loopbackPort: row?.loopback_port,
            returnUrl,
            error: msg,
          });
        } catch {
          return renderNativeOAuthBridgeResponse(c, {
            ok: false,
            provider,
            error: msg,
          });
        }
      }
      return c.redirect(`/?authError=${encodeURIComponent(msg)}`);
    };

    try {
      const errParam = c.req.query('error');
      if (errParam) {
        const cleanErr = errParam.slice(0, 120);
        return await failResponse(`授权已取消或失败：${cleanErr}`);
      }
      const code = c.req.query('code')?.trim() || '';
      if (!code) {
        return await failResponse('未收到第三方授权码，请重试');
      }

      // Atomically claim exclusive ownership (pending -> processing) scoped to active_attempt_id BEFORE calling Google/GitHub
      if (nativeHandoffId) {
        if (!attemptId) {
          return renderNativeOAuthBridgeResponse(c, {
            ok: false,
            provider,
            error: '授权尝试标识缺失，请返回星织客户端重新发起登录。',
          });
        }
        const claimed = await kernel.db.coreQuery<{
          code_challenge: string;
          return_mode: string;
          loopback_port: number | null;
          invite_code: string | null;
          org_name: string | null;
          create_org: boolean;
        }>(
          `UPDATE core_oauth_native_handoffs
              SET status = 'processing',
                  processing_attempt_id = $1
            WHERE handoff_id = $2
              AND status = 'pending'
              AND provider = $3
              AND active_attempt_id = $1
              AND expires_at > $4
            RETURNING code_challenge, return_mode, loopback_port, invite_code, org_name, create_org`,
          [attemptId, nativeHandoffId, provider, Date.now()]
        );
        claimedNativeRow = claimed[0];
        if (!claimedNativeRow) {
          return renderNativeOAuthBridgeResponse(c, {
            ok: false,
            provider,
            error: '本次客户端登录请求已由更新窗口处理或已失效，请返回客户端查看或重新发起登录。',
          });
        }
      }

      const cfg = await loadConfig();
      const origin = resolvePublicOrigin(c);
      const callbackUrl = `${origin}/api/auth/oauth/${provider}/callback`;

      let profile: {
        providerUserId: string;
        email: string;
        emailVerified: boolean;
        displayName: string;
        avatarUrl?: string;
        preferredUsername?: string;
      };

      if (provider === 'google') {
        if (!cfg.googleClientId || !cfg.googleClientSecret) {
          return await failResponse('Google OAuth 未配置');
        }
        const tokenRes = await oauthFetchFn('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: cfg.googleClientId,
            client_secret: cfg.googleClientSecret,
            redirect_uri: callbackUrl,
            grant_type: 'authorization_code',
          }).toString(),
          signal: AbortSignal.timeout(12_000),
        });
        const tokenData = (await tokenRes.json().catch(() => ({}))) as {
          access_token?: string;
          error?: string;
        };
        if (!tokenRes.ok || !tokenData.access_token) {
          return await failResponse(`Google 令牌换取失败：${tokenData.error || tokenRes.status}`);
        }
        const userRes = await oauthFetchFn('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${tokenData.access_token}` },
          signal: AbortSignal.timeout(10_000),
        });
        const userJson = (await userRes.json().catch(() => ({}))) as {
          sub?: string;
          email?: string;
          email_verified?: boolean;
          name?: string;
          picture?: string;
        };
        if (!userRes.ok || !userJson.sub || !userJson.email) {
          return await failResponse('未能从 Google 获取有效账号邮箱');
        }
        profile = {
          providerUserId: String(userJson.sub),
          email: String(userJson.email).toLowerCase(),
          emailVerified: Boolean(userJson.email_verified),
          displayName: String(userJson.name || userJson.email.split('@')[0]),
          avatarUrl: userJson.picture,
          preferredUsername: userJson.email.split('@')[0],
        };
      } else {
        if (!cfg.githubClientId || !cfg.githubClientSecret) {
          return await failResponse('GitHub OAuth 未配置');
        }
        const tokenRes = await oauthFetchFn('https://github.com/login/oauth/access_token', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            client_id: cfg.githubClientId,
            client_secret: cfg.githubClientSecret,
            code,
            redirect_uri: callbackUrl,
          }),
          signal: AbortSignal.timeout(12_000),
        });
        const tokenData = (await tokenRes.json().catch(() => ({}))) as {
          access_token?: string;
          error?: string;
        };
        if (!tokenRes.ok || !tokenData.access_token) {
          return await failResponse(`GitHub 令牌换取失败：${tokenData.error || tokenRes.status}`);
        }
        const ghHeaders = {
          Authorization: `Bearer ${tokenData.access_token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'NebulaLoom-OAuth/1.0',
        };
        const [uRes, emailsRes] = await Promise.all([
          oauthFetchFn('https://api.github.com/user', {
            headers: ghHeaders,
            signal: AbortSignal.timeout(10_000),
          }),
          oauthFetchFn('https://api.github.com/user/emails', {
            headers: ghHeaders,
            signal: AbortSignal.timeout(10_000),
          }),
        ]);
        const uJson = (await uRes.json().catch(() => ({}))) as {
          id?: number | string;
          login?: string;
          name?: string;
          email?: string | null;
          avatar_url?: string;
        };
        const emailsJson = (await emailsRes.json().catch(() => [])) as Array<{
          email: string;
          primary: boolean;
          verified: boolean;
        }>;
        const primaryVerified = Array.isArray(emailsJson)
          ? (emailsJson.find((e) => e.primary && e.verified) ??
            emailsJson.find((e) => e.verified) ??
            null)
          : null;
        const resolvedEmail = (primaryVerified ? primaryVerified.email : uJson.email || '').trim().toLowerCase();
        if (!uRes.ok || !uJson.id || !resolvedEmail) {
          return await failResponse('未能从 GitHub 获取已验证邮箱，请确认 GitHub 账号已绑定邮箱');
        }
        profile = {
          providerUserId: String(uJson.id),
          email: resolvedEmail,
          emailVerified: Boolean(primaryVerified?.verified),
          displayName: String(uJson.name || uJson.login || resolvedEmail.split('@')[0]),
          avatarUrl: uJson.avatar_url,
          preferredUsername: uJson.login || resolvedEmail.split('@')[0],
        };
      }

      const idp = kernel.getIdentityProvider();
      if (!idp.authenticateOrRegisterOAuth) {
        return await failResponse('当前服务器认证插件不支持 OAuth 登录');
      }

      if (nativeHandoffId && claimedNativeRow) {
        // Store AES-256-GCM encrypted verified identity ONLY; mint real Session strictly once in /native/exchange
        const exchangeCode = randomBytes(32).toString('base64url');
        const exchangeCodeHash = sha256Base64Url(exchangeCode);
        const handoffPayload: VerifiedOAuthHandoffPayload = {
          profile,
          inviteCode: claimedNativeRow.invite_code ?? undefined,
          orgName: claimedNativeRow.org_name ?? undefined,
          createOrg: Boolean(claimedNativeRow.create_org),
        };
        const encryptedPayload = await encryptHandoffPayload(
          JSON.stringify(handoffPayload),
          nativeHandoffId,
          claimedNativeRow.code_challenge
        );
        const userLabel = profile.displayName || profile.email;
        const nowTs = Date.now();
        const readyExpiresAt = nowTs + 120_000;
        const updated = await kernel.db.coreQuery<{
          return_mode: string;
          loopback_port: number | null;
        }>(
          `UPDATE core_oauth_native_handoffs
              SET status = 'ready',
                  exchange_code_hash = $1,
                  encrypted_token = $2,
                  user_label = $3,
                  invite_code = NULL,
                  org_name = NULL,
                  expires_at = $4
            WHERE handoff_id = $5
              AND status = 'processing'
              AND processing_attempt_id = $6
              AND provider = $7
              AND expires_at > $8
            RETURNING return_mode, loopback_port`,
          [
            exchangeCodeHash,
            encryptedPayload,
            null,
            readyExpiresAt,
            nativeHandoffId,
            attemptId,
            provider,
            nowTs,
          ]
        );
        const row = updated[0];
        if (!row) {
          return await failResponse('本次客户端登录请求已取消或已失效，请返回客户端重试');
        }
        const returnUrl = buildNativeReturnUrl(row.return_mode, row.loopback_port, {
          handoff: nativeHandoffId,
          code: exchangeCode,
        });
        return renderNativeOAuthBridgeResponse(c, {
          ok: true,
          provider,
          returnMode: row.return_mode,
          loopbackPort: row.loopback_port,
          returnUrl,
          manualCode: `${nativeHandoffId}.${exchangeCode}`,
          userLabel,
        });
      }

      const res = await idp.authenticateOrRegisterOAuth({
        provider,
        ...profile,
        inviteCode: typeof parsedState.inviteCode === 'string' ? parsedState.inviteCode : undefined,
        orgName: typeof parsedState.orgName === 'string' ? parsedState.orgName : undefined,
        createOrg: typeof parsedState.createOrg === 'boolean' ? parsedState.createOrg : true,
      });
      applySessionCookie(c, res.session.token);
      const returnTo = sanitizeSameOriginReturnTo(
        typeof parsedState.returnTo === 'string' ? parsedState.returnTo : '/',
        origin
      );
      return c.redirect(returnTo);
    } catch (err) {
      return await failResponse(
        nativeHandoffId ? '授权处理失败，请返回星织客户端重试' : err instanceof Error ? err.message : 'OAuth 登录失败'
      );
    }
  });

  // ==================== 3. Super-Admin Vault Visual Management (Ops Console) ====================

  const toAdminView = (cfg: AuthProvidersStoredConfig) => ({
    googleEnabled: cfg.googleEnabled,
    googleClientId: cfg.googleClientId,
    hasGoogleSecret: Boolean(cfg.googleClientSecret),
    googleSecretMasked: maskSecret(cfg.googleClientSecret),
    githubEnabled: cfg.githubEnabled,
    githubClientId: cfg.githubClientId,
    hasGithubSecret: Boolean(cfg.githubClientSecret),
    githubSecretMasked: maskSecret(cfg.githubClientSecret),
    mailProvider: cfg.mailProvider,
    mailFrom: cfg.mailFrom,
    smtpHost: cfg.smtpHost,
    smtpPort: cfg.smtpPort,
    smtpSecure: cfg.smtpSecure,
    smtpUser: cfg.smtpUser,
    hasSmtpPass: Boolean(cfg.smtpPass),
    smtpPassMasked: maskSecret(cfg.smtpPass),
    hasResendKey: Boolean(cfg.resendApiKey),
    resendKeyMasked: maskSecret(cfg.resendApiKey),
    requireEmailVerification: cfg.requireEmailVerification,
    mailConfigured: isMailConfigured(cfg),
    updatedAt: cfg.updatedAt,
    updatedBy: cfg.updatedBy,
  });

  app.get('/api/security/auth-providers', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      assertServerSuperAdmin(principal, '查看 OAuth 与邮件激活配置');
      const cfg = await loadConfig(true);
      return c.json({ ok: true, config: toAdminView(cfg) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.put('/api/security/auth-providers', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      assertServerSuperAdmin(principal, '修改 OAuth 与邮件激活配置');
      const cur = await loadConfig(true);
      const body = (await c.req.json().catch(() => ({}))) as Partial<AuthProvidersStoredConfig>;

      const next: AuthProvidersStoredConfig = {
        googleEnabled: body.googleEnabled !== undefined ? Boolean(body.googleEnabled) : cur.googleEnabled,
        googleClientId:
          body.googleClientId !== undefined ? String(body.googleClientId).trim() : cur.googleClientId,
        googleClientSecret:
          body.googleClientSecret && String(body.googleClientSecret).trim()
            ? String(body.googleClientSecret).trim()
            : cur.googleClientSecret,
        githubEnabled: body.githubEnabled !== undefined ? Boolean(body.githubEnabled) : cur.githubEnabled,
        githubClientId:
          body.githubClientId !== undefined ? String(body.githubClientId).trim() : cur.githubClientId,
        githubClientSecret:
          body.githubClientSecret && String(body.githubClientSecret).trim()
            ? String(body.githubClientSecret).trim()
            : cur.githubClientSecret,
        mailProvider:
          body.mailProvider === 'smtp' || body.mailProvider === 'resend' || body.mailProvider === 'none'
            ? body.mailProvider
            : cur.mailProvider,
        mailFrom: body.mailFrom !== undefined ? String(body.mailFrom).trim() : cur.mailFrom,
        smtpHost: body.smtpHost !== undefined ? String(body.smtpHost).trim() : cur.smtpHost,
        smtpPort:
          body.smtpPort !== undefined && Number(body.smtpPort) > 0
            ? Math.min(65535, Math.floor(Number(body.smtpPort)))
            : cur.smtpPort,
        smtpSecure: body.smtpSecure !== undefined ? Boolean(body.smtpSecure) : cur.smtpSecure,
        smtpUser: body.smtpUser !== undefined ? String(body.smtpUser).trim() : cur.smtpUser,
        smtpPass:
          body.smtpPass && String(body.smtpPass).trim() ? String(body.smtpPass).trim() : cur.smtpPass,
        resendApiKey:
          body.resendApiKey && String(body.resendApiKey).trim()
            ? String(body.resendApiKey).trim()
            : cur.resendApiKey,
        requireEmailVerification:
          body.requireEmailVerification !== undefined
            ? Boolean(body.requireEmailVerification)
            : cur.requireEmailVerification,
        updatedAt: new Date().toISOString(),
        updatedBy: principal.displayName || principal.username || principal.id,
      };

      await kernel.vault.setSecret('core', VAULT_AUTH_PROVIDERS_KEY, JSON.stringify(next));
      cachedConfig = next;
      loadedAt = Date.now();

      await kernel.audit
        .record({
          workspaceId: 'system',
          actorId: principal.id,
          actorType: 'user',
          action: 'ops.auth_providers.updated',
          resource: 'auth-providers',
          decision: 'allow',
          metadata: {
            googleEnabled: next.googleEnabled,
            githubEnabled: next.githubEnabled,
            mailProvider: next.mailProvider,
            requireEmailVerification: next.requireEmailVerification,
          },
        })
        .catch(() => {});

      return c.json({ ok: true, config: toAdminView(next) });
    } catch (err) {
      return handleError(c, err);
    }
  });

  app.post('/api/security/auth-providers/test-mail', async (c) => {
    try {
      const principal = await requirePrincipal(c);
      assertServerSuperAdmin(principal, '测试注册发信服务');
      const cfg = await loadConfig(true);
      const body = (await c.req.json().catch(() => ({}))) as { to?: string };
      const to = String(body.to ?? '').trim();
      if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
        return c.json({ error: '请填写有效的测试收件邮箱' }, 400);
      }
      const res = await deliverEmail(cfg, {
        to,
        subject: '【NebulaLoom 星织】发信配置测试成功',
        text: '恭喜！您的 NebulaLoom 注册验证邮件服务已连通并可正常投递。',
        html: '<p>恭喜！您的 <strong>NebulaLoom（星织）</strong> 注册验证邮件服务已连通并可正常投递。</p>',
      });
      if (!res.sent) {
        return c.json({ ok: false, error: res.error || '发信失败' }, 400);
      }
      return c.json({
        ok: true,
        provider: res.provider,
        message: `测试邮件已通过 ${res.provider} 发送至 ${to}`,
      });
    } catch (err) {
      return handleError(c, err);
    }
  });

  return {
    loadConfig,
    getPublicCapabilities,
    sendActivationEmail,
    resolvePublicOrigin: (c) => resolvePublicOrigin(c),
  };
}
