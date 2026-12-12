import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import {
  opsFetch,
  type AdminAuthProtectionConfig,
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

  const loadConfig = async () => {
    setLoading(true);
    try {
      const res = await opsFetch<{ ok: boolean; config: AdminAuthProtectionConfig }>(
        '/api/security/auth-protection'
      );
      const c = res.config;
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
    } catch (err) {
      onToast(err instanceof Error ? err.message : t('加载安全策略失败', 'Failed to load security policy'), 'err');
    } finally {
      setLoading(false);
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
    </div>
  );
}
