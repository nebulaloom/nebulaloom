import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Globe,
  KeyRound,
  Lock,
  Mail,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import {
  opsFetch,
  type AdminAuthProtectionConfig,
  type AdminAuthProvidersConfig,
  type OpsFederationConfig,
  type OpsOverviewData,
} from './ops-api';

export function OpsSecurityTab({
  lang,
  overview,
  onToast,
  onRefreshOverview,
}: {
  lang: 'zh' | 'en';
  overview: OpsOverviewData | null;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  onRefreshOverview: () => void;
}) {
  const t = (zh: string, en: string) => (lang === 'zh' ? zh : en);
  const [cfg, setCfg] = useState<AdminAuthProtectionConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    reachable?: boolean;
    secretValid?: boolean;
    message?: string;
    error?: string;
  } | null>(null);

  // Form state
  const [turnstileEnabled, setTurnstileEnabled] = useState(false);
  const [siteKey, setSiteKey] = useState('');
  const [secretKeyInput, setSecretKeyInput] = useState('');
  const [loginMode, setLoginMode] = useState<'adaptive' | 'always'>('adaptive');
  const [adaptiveThreshold, setAdaptiveThreshold] = useState(2);
  const [allowNativeFallback, setAllowNativeFallback] = useState(true);
  const [rateLimit, setRateLimit] = useState(15);
  const [maxFailures, setMaxFailures] = useState(5);
  const [lockMinutes, setLockMinutes] = useState(10);

  // OAuth & Transactional Mail (Vault)
  const [authCfg, setAuthCfg] = useState<AdminAuthProvidersConfig | null>(null);
  const [googleEnabled, setGoogleEnabled] = useState(false);
  const [googleClientId, setGoogleClientId] = useState('');
  const [googleSecretInput, setGoogleSecretInput] = useState('');
  const [githubEnabled, setGithubEnabled] = useState(false);
  const [githubClientId, setGithubClientId] = useState('');
  const [githubSecretInput, setGithubSecretInput] = useState('');
  const [mailProvider, setMailProvider] = useState<'none' | 'smtp' | 'resend'>('none');
  const [mailFrom, setMailFrom] = useState('');
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState(465);
  const [smtpSecure, setSmtpSecure] = useState(true);
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPassInput, setSmtpPassInput] = useState('');
  const [resendKeyInput, setResendKeyInput] = useState('');
  const [requireEmailVerification, setRequireEmailVerification] = useState(true);
  const [savingAuthCfg, setSavingAuthCfg] = useState(false);
  const [testMailTo, setTestMailTo] = useState('');
  const [testingMail, setTestingMail] = useState(false);
  const [mailTestResult, setMailTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  // Platform Federation Governance
  const [fedCfg, setFedCfg] = useState<OpsFederationConfig | null>(null);
  const [fedEnabled, setFedEnabled] = useState(true);
  const [fedPublicDomain, setFedPublicDomain] = useState('');
  const [fedAllowlistText, setFedAllowlistText] = useState('');
  const [fedDenylistText, setFedDenylistText] = useState('');
  const [savingFed, setSavingFed] = useState(false);

  const loadConfig = async () => {
    setLoading(true);
    try {
      const [protRes, authRes, fedRes] = await Promise.all([
        opsFetch<{ ok: boolean; config: AdminAuthProtectionConfig }>('/api/security/auth-protection'),
        opsFetch<{ ok: boolean; config: AdminAuthProvidersConfig }>('/api/security/auth-providers').catch(() => null),
        opsFetch<{ ok: boolean; federation: OpsFederationConfig }>('/api/ops/federation').catch(() => null),
      ]);
      const c = protRes.config;
      setCfg(c);
      setTurnstileEnabled(c.turnstileEnabled);
      setSiteKey(c.turnstileSiteKey || '');
      setSecretKeyInput('');
      setLoginMode(c.turnstileLoginMode);
      setAdaptiveThreshold(c.turnstileAdaptiveThreshold);
      setAllowNativeFallback(c.turnstileAllowNativeFallback);
      setRateLimit(c.loginRateLimitPerMin);
      setMaxFailures(c.loginMaxFailures);
      setLockMinutes(c.loginLockMinutes);

      if (authRes?.config) {
        const a = authRes.config;
        setAuthCfg(a);
        setGoogleEnabled(a.googleEnabled);
        setGoogleClientId(a.googleClientId || '');
        setGoogleSecretInput('');
        setGithubEnabled(a.githubEnabled);
        setGithubClientId(a.githubClientId || '');
        setGithubSecretInput('');
        setMailProvider(a.mailProvider || 'none');
        setMailFrom(a.mailFrom || '');
        setSmtpHost(a.smtpHost || '');
        setSmtpPort(a.smtpPort || 465);
        setSmtpSecure(Boolean(a.smtpSecure));
        setSmtpUser(a.smtpUser || '');
        setSmtpPassInput('');
        setResendKeyInput('');
        setRequireEmailVerification(Boolean(a.requireEmailVerification));
      }

      if (fedRes?.federation) {
        const f = fedRes.federation;
        setFedCfg(f);
        setFedEnabled(Boolean(f.federationEnabled));
        setFedPublicDomain(f.publicDomain || '');
        setFedAllowlistText((f.allowlistDomains || []).join('\n'));
        setFedDenylistText((f.denylistDomains || []).join('\n'));
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : t('加载安全策略失败', 'Failed to load security policy'), 'err');
    } finally {
      setLoading(false);
    }
  };

  const handleSaveAuthProviders = async () => {
    setSavingAuthCfg(true);
    try {
      const payload: Record<string, unknown> = {
        googleEnabled,
        googleClientId: googleClientId.trim(),
        githubEnabled,
        githubClientId: githubClientId.trim(),
        mailProvider,
        mailFrom: mailFrom.trim(),
        smtpHost: smtpHost.trim(),
        smtpPort,
        smtpSecure,
        smtpUser: smtpUser.trim(),
        requireEmailVerification,
      };
      if (googleSecretInput.trim()) payload.googleClientSecret = googleSecretInput.trim();
      if (githubSecretInput.trim()) payload.githubClientSecret = githubSecretInput.trim();
      if (smtpPassInput.trim()) payload.smtpPass = smtpPassInput.trim();
      if (resendKeyInput.trim()) payload.resendApiKey = resendKeyInput.trim();
      const res = await opsFetch<{ ok: boolean; config: AdminAuthProvidersConfig }>(
        '/api/security/auth-providers',
        { method: 'PUT', body: JSON.stringify(payload) }
      );
      setAuthCfg(res.config);
      setGoogleSecretInput('');
      setGithubSecretInput('');
      setSmtpPassInput('');
      setResendKeyInput('');
      onToast(t('OAuth 与注册发信配置已加密保存并即时生效', 'OAuth & mail settings saved to Vault & active'), 'ok');
    } catch (err) {
      onToast(err instanceof Error ? err.message : t('保存失败', 'Save failed'), 'err');
    } finally {
      setSavingAuthCfg(false);
    }
  };

  const handleTestMail = async () => {
    const to = testMailTo.trim();
    if (!to) {
      setMailTestResult({ ok: false, message: t('请填写测试收件邮箱', 'Enter a recipient email') });
      return;
    }
    setTestingMail(true);
    setMailTestResult(null);
    try {
      const res = await opsFetch<{ ok: boolean; message?: string; error?: string }>(
        '/api/security/auth-providers/test-mail',
        { method: 'POST', body: JSON.stringify({ to }) }
      );
      setMailTestResult({ ok: true, message: res.message || t('测试邮件已发送', 'Test email sent') });
    } catch (err) {
      setMailTestResult({
        ok: false,
        message: err instanceof Error ? err.message : t('测试发信失败', 'Test email failed'),
      });
    } finally {
      setTestingMail(false);
    }
  };

  const handleSaveFederation = async () => {
    setSavingFed(true);
    try {
      const parseDomains = (raw: string) =>
        raw
          .split(/[\s,;]+/)
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
      const res = await opsFetch<{ ok: boolean; federation: OpsFederationConfig }>('/api/ops/federation', {
        method: 'PUT',
        body: JSON.stringify({
          federationEnabled: fedEnabled,
          publicDomain: fedPublicDomain.trim() || undefined,
          allowlistDomains: parseDomains(fedAllowlistText),
          denylistDomains: parseDomains(fedDenylistText),
        }),
      });
      setFedCfg(res.federation);
      setFedAllowlistText((res.federation.allowlistDomains || []).join('\n'));
      setFedDenylistText((res.federation.denylistDomains || []).join('\n'));
      onToast(t('平台星云联邦互联策略已更新', 'Platform federation policy saved'), 'ok');
      onRefreshOverview();
    } catch (err) {
      onToast(err instanceof Error ? err.message : t('保存联邦策略失败', 'Failed to save federation policy'), 'err');
    } finally {
      setSavingFed(false);
    }
  };

  useEffect(() => {
    void loadConfig();
  }, []);

  const handleSave = async () => {
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        turnstileEnabled,
        turnstileSiteKey: siteKey.trim(),
        turnstileLoginMode: loginMode,
        turnstileAdaptiveThreshold: adaptiveThreshold,
        turnstileAllowNativeFallback: allowNativeFallback,
        loginRateLimitPerMin: rateLimit,
        loginMaxFailures: maxFailures,
        loginLockMinutes: lockMinutes,
      };
      if (secretKeyInput.trim()) {
        payload.turnstileSecretKey = secretKeyInput.trim();
      }
      const res = await opsFetch<{ ok: boolean; config: AdminAuthProtectionConfig }>(
        '/api/security/auth-protection',
        { method: 'PUT', body: JSON.stringify(payload) }
      );
      setCfg(res.config);
      setSecretKeyInput('');
      onToast(t('安全策略已写入 Vault 并实时生效', 'Security policy saved to Vault & active'), 'ok');
      onRefreshOverview();
    } catch (err) {
      onToast(err instanceof Error ? err.message : t('保存失败', 'Save failed'), 'err');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const payload: Record<string, string> = {};
      if (siteKey.trim()) payload.turnstileSiteKey = siteKey.trim();
      if (secretKeyInput.trim()) payload.turnstileSecretKey = secretKeyInput.trim();
      const res = await opsFetch<{
        ok: boolean;
        reachable?: boolean;
        secretValid?: boolean;
        message?: string;
        error?: string;
      }>('/api/security/auth-protection/test', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        error: err instanceof Error ? err.message : t('测试请求失败', 'Test failed'),
      });
    } finally {
      setTesting(false);
    }
  };

  const zt = overview?.zeroTrust;
  const opsDomain = overview?.server.opsDomain || 'ops.nebulaloom.com';

  return (
    <div className="space-y-6">
      {/* Cloudflare Zero Trust Access Status & Setup Guide */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-indigo-400" />
              <h3 className="text-sm font-semibold text-white">
                {t('Cloudflare Zero Trust Access 边缘双锁防护', 'Cloudflare Zero Trust Access Perimeter')}
              </h3>
              {zt?.detected ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/35 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                  <CheckCircle2 className="w-3 h-3" />
                  {t('已接入 Zero Trust', 'Zero Trust Active')}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/35 px-2.5 py-0.5 text-[11px] font-medium text-amber-300">
                  <AlertTriangle className="w-3 h-3" />
                  {t('待在 Cloudflare 开启 Access 策略', 'Zero Trust Policy Pending')}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">
              {zt?.detected
                ? t(
                    `当前请求已通过 Cloudflare Access 边缘鉴权（操作员：${zt.operatorEmail}），叠加星织超级管理员会话实现双重纵深防护。`,
                    `Request verified by Cloudflare Access (${zt.operatorEmail}), layered with NebulaLoom super-admin session auth.`
                  )
                : t(
                    `当前已由应用层强制锁定仅允许超管与 ${opsDomain} 访问；强烈建议再叠加 Cloudflare Zero Trust（免费版支持 50 席位），在请求到达源站前拦截全部未授权流量。`,
                    `Application-level super-admin & host isolation is active. Layer Cloudflare Zero Trust (Free up to 50 seats) so unauthorized traffic never reaches origin.`
                  )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span
              className={`rounded-lg px-2.5 py-1 border ${
                overview?.server.opsStrictHost
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                  : 'bg-slate-800 border-slate-700 text-slate-300'
              }`}
            >
              NEBULALOOM_OPS_STRICT_HOST: {overview?.server.opsStrictHost ? 'ON' : 'OFF'}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-1.5">
            <div className="font-semibold text-indigo-300">
              {t('第 1 步 · 创建 Self-hosted Application', 'Step 1 · Create Self-Hosted App')}
            </div>
            <p className="text-slate-400 leading-relaxed">
              {t(
                `登录 Cloudflare Zero Trust → Access → Applications → Add an application → Self-hosted，域名填写 `,
                `In Cloudflare Zero Trust → Access → Applications → Add Self-hosted app, set domain to `
              )}
              <code className="text-slate-200 bg-slate-800 px-1.5 py-0.5 rounded">{opsDomain}</code>
              {t('（确认 DNS 橙云代理已开启）。', ' (orange-cloud proxy ON).')}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-1.5">
            <div className="font-semibold text-indigo-300">
              {t('第 2 步 · 绑定创始人邮箱白名单', 'Step 2 · Bind Founder Email Allowlist')}
            </div>
            <p className="text-slate-400 leading-relaxed">
              {t(
                'Policy Action 选择 Allow，Include 规则选择 Emails，仅填写核心运维/创始人邮箱（免密一次性 Email OTP 或绑定 GitHub / Google IdP）。',
                'Create an Allow policy with Include → Emails listing only founder/SRE emails (One-time PIN or GitHub/Google IdP).'
              )}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 space-y-1.5">
            <div className="font-semibold text-indigo-300">
              {t('第 3 步 · 生效后自动识别徽章', 'Step 3 · Automatic Verification')}
            </div>
            <p className="text-slate-400 leading-relaxed">
              {t(
                '策略保存后刷新本页，上方状态将自动切换为绿色「已接入 Zero Trust」，且非白名单访客甚至无法触达登录页。',
                'Reload after saving: this banner automatically turns green with your verified email, blocking non-allowlisted visitors at the edge.'
              )}
            </p>
          </div>
        </div>
      </div>

      {/* Turnstile & Brute-Force Protection Visual Config */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-white">
                {t('登录防爆破与 Cloudflare Turnstile 托管策略', 'Brute-Force Protection & Cloudflare Turnstile')}
              </h3>
            </div>
            <p className="text-xs text-slate-400">
              {t(
                '所有 Secret Key 均通过 Vault AES-256-GCM 加密存储，修改后无需重启容器即时生效。',
                'Secret keys are encrypted in Vault (AES-256-GCM) and take effect immediately without container restart.'
              )}
            </p>
          </div>
          <button
            onClick={() => void loadConfig()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t('刷新配置', 'Reload')}
          </button>
        </div>

        {cfg?.forceDisabledByEnv && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0" />
            <span>
              {t(
                '检测到服务器环境变量 NEBULALOOM_TURNSTILE_FORCE_DISABLE=true，当前人机验证处于应急熔断关闭状态。',
                'NEBULALOOM_TURNSTILE_FORCE_DISABLE=true is active on host; Turnstile is currently force-bypassed.'
              )}
            </span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Left: Turnstile */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-indigo-400" />
                <span className="text-xs font-semibold text-white">
                  {t('Cloudflare Turnstile 人机验证', 'Cloudflare Turnstile')}
                </span>
              </div>
              <label className="inline-flex items-center gap-2 cursor-pointer text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={turnstileEnabled}
                  onChange={(e) => setTurnstileEnabled(e.target.checked)}
                  className="rounded border-slate-600 bg-slate-900 text-indigo-500"
                />
                <span>{turnstileEnabled ? t('已开启', 'Enabled') : t('已关闭', 'Disabled')}</span>
              </label>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">Site Key</label>
                <input
                  type="text"
                  value={siteKey}
                  onChange={(e) => setSiteKey(e.target.value)}
                  placeholder="0x4AAAAAA..."
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono text-xs focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-slate-400 mb-1">
                  Secret Key{' '}
                  {cfg?.hasTurnstileSecret && (
                    <span className="text-emerald-400 font-mono ml-1">
                      ({t('已保存：', 'Saved: ')}
                      {cfg.turnstileSecretMasked})
                    </span>
                  )}
                </label>
                <input
                  type="password"
                  value={secretKeyInput}
                  onChange={(e) => setSecretKeyInput(e.target.value)}
                  placeholder={
                    cfg?.hasTurnstileSecret
                      ? t('留空保持当前加密 Secret 不变', 'Leave blank to keep existing encrypted secret')
                      : '0x4AAAAAA...'
                  }
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono text-xs focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">
                    {t('触发策略', 'Challenge Mode')}
                  </label>
                  <select
                    value={loginMode}
                    onChange={(e) => setLoginMode(e.target.value as 'adaptive' | 'always')}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 text-xs focus:border-indigo-500 focus:outline-none"
                  >
                    <option value="adaptive">
                      {t('自适应（注册必填 + 登录失败触发）', 'Adaptive (Signup + Failed Login)')}
                    </option>
                    <option value="always">
                      {t('强制每次登录校验', 'Always Challenge')}
                    </option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">
                    {t('自适应触发失败次数', 'Adaptive Threshold')}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={adaptiveThreshold}
                    onChange={(e) => setAdaptiveThreshold(Number(e.target.value) || 2)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-300">
                <input
                  type="checkbox"
                  checked={allowNativeFallback}
                  onChange={(e) => setAllowNativeFallback(e.target.checked)}
                  className="rounded border-slate-600 bg-slate-900 text-indigo-500"
                />
                <span>
                  {t(
                    '允许桌面端 / 移动端 App 降级放行（避免原生壳因无域名无法渲染验证码）',
                    'Allow Tauri Desktop & Capacitor Mobile graceful fallback'
                  )}
                </span>
              </label>
            </div>
          </div>

          {/* Right: Rate Limit & Lockout */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-4">
            <div className="flex items-center gap-2">
              <Zap className="w-4 h-4 text-amber-400" />
              <span className="text-xs font-semibold text-white">
                {t('IP 限流与账号防爆破锁定', 'IP Rate Limit & Account Lockout')}
              </span>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">
                  {t('单 IP 每分钟最大登录尝试（0 为不限）', 'Max Login Attempts / IP / Min (0 = off)')}
                </label>
                <input
                  type="number"
                  min={0}
                  max={600}
                  value={rateLimit}
                  onChange={(e) => setRateLimit(Number(e.target.value) || 0)}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 text-xs focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-400 mb-1">
                    {t('单账号连续失败锁定阈值', 'Max Consecutive Failures')}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={50}
                    value={maxFailures}
                    onChange={(e) => setMaxFailures(Number(e.target.value) || 0)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-slate-400 mb-1">
                    {t('锁定时长（分钟）', 'Lockout Duration (min)')}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    value={lockMinutes}
                    onChange={(e) => setLockMinutes(Number(e.target.value) || 10)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 text-xs focus:border-indigo-500 focus:outline-none"
                  />
                </div>
              </div>
              {cfg && (
                <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-[11px] text-slate-400 space-y-0.5">
                  <div>
                    {t('生效来源：', 'Source: ')}
                    <span className="text-slate-200 font-mono">{cfg.source}</span>
                  </div>
                  {cfg.updatedAt && (
                    <div>
                      {t('最近更新：', 'Updated: ')}
                      <span className="text-slate-200">
                        {cfg.updatedBy} · {new Date(cfg.updatedAt).toLocaleString()}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {testResult && (
          <div
            className={`rounded-xl border px-4 py-3 text-xs ${
              testResult.ok
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
            }`}
          >
            {testResult.message || testResult.error || (testResult.ok ? 'OK' : 'Failed')}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-slate-800">
          <button
            onClick={() => void handleTest()}
            disabled={testing || saving}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700 cursor-pointer disabled:opacity-50"
          >
            {testing ? t('检测中...', 'Testing...') : t('连通性与密钥自测', 'Test Turnstile Connectivity')}
          </button>
          <button
            onClick={() => void handleSave()}
            disabled={saving || loading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 cursor-pointer disabled:opacity-50"
          >
            {saving ? t('保存中...', 'Saving...') : t('保存并即时生效', 'Save & Apply Now')}
          </button>
        </div>
      </div>

      {/* OAuth (Google / GitHub) & Signup Verification Mail (Resend / SMTP) */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Mail className="w-4 h-4 text-cyan-400" />
              <h3 className="text-sm font-semibold text-white">
                {t('Google / GitHub OAuth 登录与注册激活邮件', 'Google / GitHub OAuth & Verification Mail')}
              </h3>
              {authCfg?.mailConfigured ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/35 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                  <CheckCircle2 className="w-3 h-3" />
                  {t('发信已就绪', 'Mail Ready')}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 border border-amber-500/35 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                  {t('未配置发信（邮箱注册免阻断直通）', 'Mail Not Configured')}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">
              {t(
                '所有 OAuth Secret、SMTP 密码与 Resend Key 均经 Vault AES-256-GCM 加密存储，保存后无需重启容器即时生效。',
                'OAuth secrets, SMTP passwords, and Resend API keys are AES-256-GCM encrypted in Vault and apply live.'
              )}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
          {/* Left: Google & GitHub OAuth */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-4">
            <div className="space-y-2.5 pb-3 border-b border-slate-800/80">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">Google OAuth 2.0</span>
                <label className="inline-flex items-center gap-2 cursor-pointer text-slate-300">
                  <input
                    type="checkbox"
                    checked={googleEnabled}
                    onChange={(e) => setGoogleEnabled(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-900 text-indigo-500"
                  />
                  <span>{googleEnabled ? t('已启用', 'Enabled') : t('已关闭', 'Disabled')}</span>
                </label>
              </div>
              <input
                type="text"
                value={googleClientId}
                onChange={(e) => setGoogleClientId(e.target.value)}
                placeholder="Google Client ID (*.apps.googleusercontent.com)"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono text-xs focus:border-indigo-500 focus:outline-none"
              />
              <input
                type="password"
                value={googleSecretInput}
                onChange={(e) => setGoogleSecretInput(e.target.value)}
                placeholder={
                  authCfg?.hasGoogleSecret
                    ? t(`留空保持现有 Secret (${authCfg.googleSecretMasked})`, `Keep existing (${authCfg.googleSecretMasked})`)
                    : 'Google Client Secret (GOCSPX-...)'
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono text-xs focus:border-indigo-500 focus:outline-none"
              />
              <div className="text-[11px] text-slate-500 font-mono truncate">
                Callback: https://{overview?.server.publicDomain || 'app.nebulaloom.com'}/api/auth/oauth/google/callback
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">GitHub OAuth App</span>
                <label className="inline-flex items-center gap-2 cursor-pointer text-slate-300">
                  <input
                    type="checkbox"
                    checked={githubEnabled}
                    onChange={(e) => setGithubEnabled(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-900 text-indigo-500"
                  />
                  <span>{githubEnabled ? t('已启用', 'Enabled') : t('已关闭', 'Disabled')}</span>
                </label>
              </div>
              <input
                type="text"
                value={githubClientId}
                onChange={(e) => setGithubClientId(e.target.value)}
                placeholder="GitHub Client ID (Ov23li...)"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono text-xs focus:border-indigo-500 focus:outline-none"
              />
              <input
                type="password"
                value={githubSecretInput}
                onChange={(e) => setGithubSecretInput(e.target.value)}
                placeholder={
                  authCfg?.hasGithubSecret
                    ? t(`留空保持现有 Secret (${authCfg.githubSecretMasked})`, `Keep existing (${authCfg.githubSecretMasked})`)
                    : 'GitHub Client Secret'
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono text-xs focus:border-indigo-500 focus:outline-none"
              />
              <div className="text-[11px] text-slate-500 font-mono truncate">
                Callback: https://{overview?.server.publicDomain || 'app.nebulaloom.com'}/api/auth/oauth/github/callback
              </div>
            </div>
          </div>

          {/* Right: Transactional Signup Verification Mail */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-white">
                {t('注册邮箱激活发信服务', 'Signup Verification Mailer')}
              </span>
              <label className="inline-flex items-center gap-2 cursor-pointer text-slate-300">
                <input
                  type="checkbox"
                  checked={requireEmailVerification}
                  onChange={(e) => setRequireEmailVerification(e.target.checked)}
                  className="rounded border-slate-600 bg-slate-900 text-indigo-500"
                />
                <span>{t('要求邮箱激活', 'Require Activation')}</span>
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-slate-400 mb-1">{t('发信通道', 'Provider')}</label>
                <select
                  value={mailProvider}
                  onChange={(e) => setMailProvider(e.target.value as 'none' | 'smtp' | 'resend')}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 text-xs focus:border-indigo-500 focus:outline-none"
                >
                  <option value="none">{t('关闭发信（暂不发验证邮件）', 'Disabled')}</option>
                  <option value="resend">Resend HTTPS API (推荐)</option>
                  <option value="smtp">SMTP (SMTPS 465 / STARTTLS 587)</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-400 mb-1">{t('发件人地址 (From)', 'From Address')}</label>
                <input
                  type="text"
                  value={mailFrom}
                  onChange={(e) => setMailFrom(e.target.value)}
                  placeholder="NebulaLoom <noreply@nebulaloom.com>"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 text-xs focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>

            {mailProvider === 'resend' && (
              <div>
                <label className="block text-slate-400 mb-1">
                  Resend API Key{' '}
                  {authCfg?.hasResendKey && (
                    <span className="text-emerald-400 font-mono">({authCfg.resendKeyMasked})</span>
                  )}
                </label>
                <input
                  type="password"
                  value={resendKeyInput}
                  onChange={(e) => setResendKeyInput(e.target.value)}
                  placeholder={authCfg?.hasResendKey ? t('留空保持现有 Key', 'Keep existing key') : 're_...'}
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono text-xs focus:border-indigo-500 focus:outline-none"
                />
              </div>
            )}

            {mailProvider === 'smtp' && (
              <div className="space-y-2.5">
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2">
                    <label className="block text-slate-400 mb-1">SMTP Host</label>
                    <input
                      type="text"
                      value={smtpHost}
                      onChange={(e) => setSmtpHost(e.target.value)}
                      placeholder="smtp.resend.com / smtp.exmail.qq.com"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono text-xs focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">Port</label>
                    <input
                      type="number"
                      value={smtpPort}
                      onChange={(e) => setSmtpPort(Number(e.target.value) || 465)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono text-xs focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-slate-400 mb-1">SMTP User</label>
                    <input
                      type="text"
                      value={smtpUser}
                      onChange={(e) => setSmtpUser(e.target.value)}
                      placeholder="noreply@nebulaloom.com"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono text-xs focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-400 mb-1">
                      SMTP Pass{' '}
                      {authCfg?.hasSmtpPass && (
                        <span className="text-emerald-400 font-mono">({authCfg.smtpPassMasked})</span>
                      )}
                    </label>
                    <input
                      type="password"
                      value={smtpPassInput}
                      onChange={(e) => setSmtpPassInput(e.target.value)}
                      placeholder={authCfg?.hasSmtpPass ? t('留空保持不变', 'Keep existing') : '••••••••'}
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono text-xs focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                </div>
                <label className="inline-flex items-center gap-2 cursor-pointer text-slate-300">
                  <input
                    type="checkbox"
                    checked={smtpSecure}
                    onChange={(e) => setSmtpSecure(e.target.checked)}
                    className="rounded border-slate-600 bg-slate-900 text-indigo-500"
                  />
                  <span>{t('启用隐式 TLS (465 端口勾选，587 STARTTLS 不勾选)', 'Implicit TLS (465 checked, 587 STARTTLS unchecked)')}</span>
                </label>
              </div>
            )}

            <div className="pt-2 border-t border-slate-800/80 flex items-center gap-2">
              <input
                type="email"
                value={testMailTo}
                onChange={(e) => setTestMailTo(e.target.value)}
                placeholder={t('输入收件邮箱测试发信（请先保存配置）', 'Recipient email to test (save first)')}
                className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-100 text-xs focus:border-indigo-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handleTestMail()}
                disabled={testingMail || savingAuthCfg}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 cursor-pointer disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                {testingMail ? t('发送中...', 'Sending...') : t('发测试信', 'Send Test')}
              </button>
            </div>
            {mailTestResult && (
              <div
                className={`rounded-lg border px-3 py-2 text-[11px] ${
                  mailTestResult.ok
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-500/35 bg-rose-500/10 text-rose-200'
                }`}
              >
                {mailTestResult.message}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end pt-2 border-t border-slate-800">
          <button
            type="button"
            onClick={() => void handleSaveAuthProviders()}
            disabled={savingAuthCfg || loading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 cursor-pointer disabled:opacity-50"
          >
            {savingAuthCfg ? t('保存中...', 'Saving...') : t('保存 OAuth 与邮件配置', 'Save OAuth & Mail Settings')}
          </button>
        </div>
      </div>

      {/* Platform Federation Open Access & Denylist Governance */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Globe className="w-4 h-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-white">
                {t('星云跨站联邦接入治理（开放自建站点一键互联）', 'Nebula Federation Open-Access & Governance')}
              </h3>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium border ${
                  fedEnabled
                    ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                    : 'bg-slate-800 border-slate-700 text-slate-400'
                }`}
              >
                {fedEnabled ? t('开放接入中', 'Federation Open') : t('已关闭', 'Disabled')}
              </span>
            </div>
            <p className="text-xs text-slate-400">
              {t(
                '开启后，任何独立部署的 NebulaLoom 自建站点均可一键完成 Ed25519 公钥握手，通过邀请码加入允许跨站协作的组织。',
                'When enabled, any self-hosted NebulaLoom site can complete Ed25519 handshake in 1 click and join federation-enabled orgs.'
              )}
            </p>
          </div>
          <label className="inline-flex items-center gap-2 cursor-pointer text-xs text-slate-200">
            <input
              type="checkbox"
              checked={fedEnabled}
              onChange={(e) => setFedEnabled(e.target.checked)}
              className="rounded border-slate-600 bg-slate-900 text-indigo-500"
            />
            <span>{fedEnabled ? t('允许外部自建站接入', 'Allow Peer Sites') : t('关闭跨站联邦', 'Closed')}</span>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div>
            <label className="block text-slate-400 mb-1">{t('本站点对外联邦域名', 'Public Federation Domain')}</label>
            <input
              type="text"
              value={fedPublicDomain}
              onChange={(e) => setFedPublicDomain(e.target.value)}
              placeholder="app.nebulaloom.com"
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono text-xs focus:border-indigo-500 focus:outline-none"
            />
            {fedCfg?.instanceFingerprint && (
              <div className="mt-1.5 text-[11px] text-slate-500 font-mono truncate">
                Key Fingerprint: {fedCfg.instanceFingerprint}
              </div>
            )}
          </div>
          <div>
            <label className="block text-slate-400 mb-1">
              {t('白名单域名（留空=对所有验证站点开放）', 'Allowlist Domains (blank = open to all)')}
            </label>
            <textarea
              rows={3}
              value={fedAllowlistText}
              onChange={(e) => setFedAllowlistText(e.target.value)}
              placeholder={t('每行一个域名，留空表示官方云开放接入', 'One domain per line; blank = open')}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono text-xs focus:border-indigo-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">
              {t('恶意站点黑名单（Denylist）', 'Blocked Domains (Denylist)')}
            </label>
            <textarea
              rows={3}
              value={fedDenylistText}
              onChange={(e) => setFedDenylistText(e.target.value)}
              placeholder={t('每行一个恶意/垃圾站点域名，立即封禁其握手与加入', 'One blocked domain per line')}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100 font-mono text-xs focus:border-indigo-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center justify-end pt-2 border-t border-slate-800">
          <button
            type="button"
            onClick={() => void handleSaveFederation()}
            disabled={savingFed || loading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 cursor-pointer disabled:opacity-50"
          >
            {savingFed ? t('保存中...', 'Saving...') : t('保存平台联邦策略', 'Save Federation Policy')}
          </button>
        </div>
      </div>
    </div>
  );
}
