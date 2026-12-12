import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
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
    providers: { google: boolean; github: boolean };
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

  const stateSecret = createHmac('sha256', kernel.instanceFingerprint)
    .update('nebulaloom-oauth-state-v1')
    .digest();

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

  const signState = (payload: Record<string, unknown>): string => {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = createHmac('sha256', stateSecret).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  };

  const verifyState = (raw: string): Record<string, unknown> | null => {
    const parts = raw.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts as [string, string];
    const expected = createHmac('sha256', stateSecret).update(encoded).digest('base64url');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    try {
      const obj = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<
        string,
        unknown
      >;
      if (typeof obj.exp === 'number' && obj.exp < Date.now()) return null;
      return obj;
    } catch {
      return null;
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

  // ==================== 2. Google & GitHub OAuth 2.0 Flows ====================

  app.get('/api/auth/oauth/:provider', async (c) => {
    try {
      const provider = c.req.param('provider').toLowerCase();
      if (provider !== 'google' && provider !== 'github') {
        return c.json({ error: 'Unsupported OAuth provider' }, 400);
      }
      const cfg = await loadConfig();
      const origin = resolvePublicOrigin(c);
      const callbackUrl = `${origin}/api/auth/oauth/${provider}/callback`;
      const inviteCode = c.req.query('inviteCode')?.trim() || '';
      const orgName = c.req.query('orgName')?.trim() || '';
      const createOrgRaw = c.req.query('createOrg');
      const createOrg = createOrgRaw === 'false' || createOrgRaw === '0' ? false : true;
      const returnToRaw = c.req.query('returnTo')?.trim() || '/';
      const returnTo = returnToRaw.startsWith('/') && !returnToRaw.startsWith('//') ? returnToRaw : '/';

      const nonce = randomBytes(16).toString('hex');
      const state = signState({
        nonce,
        provider,
        inviteCode,
        orgName,
        createOrg,
        returnTo,
        exp: Date.now() + 10 * 60_000,
      });

      const isHttps = origin.startsWith('https://');
      setCookie(c, OAUTH_STATE_COOKIE, state, {
        httpOnly: true,
        sameSite: 'Lax',
        secure: isHttps,
        path: '/',
        maxAge: 600,
      });

      if (provider === 'google') {
        if (!cfg.googleEnabled || !cfg.googleClientId || !cfg.googleClientSecret) {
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
      return handleError(c, err);
    }
  });

  app.get('/api/auth/oauth/:provider/callback', async (c) => {
    const provider = c.req.param('provider').toLowerCase();
    const failRedirect = (msg: string) =>
      c.redirect(`/?authError=${encodeURIComponent(msg)}`);
    try {
      if (provider !== 'google' && provider !== 'github') {
        return failRedirect('不支持的第三方登录提供商');
      }
      const errParam = c.req.query('error');
      if (errParam) {
        return failRedirect(`授权已取消或失败：${errParam}`);
      }
      const code = c.req.query('code')?.trim() || '';
      const stateParam = c.req.query('state')?.trim() || '';
      const cookieState = getCookie(c, OAUTH_STATE_COOKIE) || '';
      deleteCookie(c, OAUTH_STATE_COOKIE, { path: '/' });

      if (!code || !stateParam || !cookieState || stateParam !== cookieState) {
        return failRedirect('OAuth 安全校验失败（state 不匹配或已过期），请重试');
      }
      const parsedState = verifyState(stateParam);
      if (!parsedState || parsedState.provider !== provider) {
        return failRedirect('OAuth 状态签名无效或已过期，请重试');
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
          return failRedirect('Google OAuth 未配置');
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
          return failRedirect(`Google 令牌换取失败：${tokenData.error || tokenRes.status}`);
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
          return failRedirect('未能从 Google 获取有效账号邮箱');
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
          return failRedirect('GitHub OAuth 未配置');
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
          return failRedirect(`GitHub 令牌换取失败：${tokenData.error || tokenRes.status}`);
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
          return failRedirect('未能从 GitHub 获取已验证邮箱，请确认 GitHub 账号已绑定邮箱');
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
        return failRedirect('当前服务器认证插件不支持 OAuth 登录');
      }
      const res = await idp.authenticateOrRegisterOAuth({
        provider,
        ...profile,
        inviteCode: typeof parsedState.inviteCode === 'string' ? parsedState.inviteCode : undefined,
        orgName: typeof parsedState.orgName === 'string' ? parsedState.orgName : undefined,
        createOrg: typeof parsedState.createOrg === 'boolean' ? parsedState.createOrg : true,
      });
      applySessionCookie(c, res.session.token);
      const returnTo = typeof parsedState.returnTo === 'string' ? parsedState.returnTo : '/';
      return c.redirect(returnTo);
    } catch (err) {
      return failRedirect(err instanceof Error ? err.message : 'OAuth 登录失败');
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
