import { useState } from 'react';
import { Loader2, Moon, Server, ShieldCheck, Sparkles, Sun, UserPlus } from 'lucide-react';
import {
  apiRequest,
  createGuestDemoSessionApi,
  registerPublicAccountApi,
  setActiveServerToken,
} from '../api';
import { NebulaLoomLogo } from '../components/NebulaLoomLogo';
import { LocaleSelector } from '../components/LocaleSelector';
import { ClientUpdateStrip } from '../components/ClientUpdateStrip';
import { TurnstileWidget, isWebTurnstileSupported } from '../components/TurnstileWidget';
import { handleTitlebarDoubleClick, isMacDesktop } from '../lib/desktop-shell';
import { getActiveServerProfile, getActiveServerUrl } from '../lib/server-connection';
import { useI18n } from '../i18n';
import { useTheme } from '../theme';

export function AuthGate({
  requiresSetupAdmin,
  publicSignupEnabled = false,
  guestQuickTryEnabled = false,
  demoBanner = null,
  noticeBanner = null,
  initialUsername,
  turnstile,
  onAuthenticated,
  onSwitchServer,
}: {
  requiresSetupAdmin: boolean;
  publicSignupEnabled?: boolean;
  guestQuickTryEnabled?: boolean;
  demoBanner?: string | null;
  noticeBanner?: string | null;
  initialUsername?: string;
  turnstile?: {
    enabled: boolean;
    siteKey: string | null;
    loginMode: 'adaptive' | 'always';
  };
  onAuthenticated: () => void;
  onSwitchServer?: () => void;
}) {
  const { isEn, l } = useI18n();
  const { effectiveTheme, cycleQuickTheme } = useTheme();
  const [authTab, setAuthTab] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState(requiresSetupAdmin ? 'admin' : initialUsername ?? '');
  const [displayName, setDisplayName] = useState(
    requiresSetupAdmin ? (isEn ? 'Super Admin' : '超级管理员') : ''
  );
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [guestBusy, setGuestBusy] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [adaptiveChallengeRequired, setAdaptiveChallengeRequired] = useState(false);

  const isRegisterMode = !requiresSetupAdmin && publicSignupEnabled && authTab === 'register';
  const webTurnstileActive = Boolean(turnstile?.enabled && turnstile?.siteKey && isWebTurnstileSupported());
  const shouldShowTurnstile =
    !requiresSetupAdmin &&
    webTurnstileActive &&
    (isRegisterMode ||
      guestQuickTryEnabled ||
      turnstile?.loginMode === 'always' ||
      adaptiveChallengeRequired);

  const activeProfile = getActiveServerProfile();
  const activeUrl = getActiveServerUrl();
  const macDesktop = isMacDesktop();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Dismiss mobile soft keyboard cleanly before transitioning into the full-viewport workspace
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setError('');
    setBusy(true);
    try {
      let res: { session?: { token?: string } };
      if (requiresSetupAdmin) {
        res = await apiRequest<{ session?: { token?: string } }>('/api/auth/setup-admin', {
          method: 'POST',
          body: { username, displayName, password },
        });
      } else if (isRegisterMode) {
        res = await registerPublicAccountApi({
          username,
          displayName: displayName.trim() || undefined,
          password,
          turnstileToken: turnstileToken || undefined,
        });
      } else {
        res = await apiRequest<{ session?: { token?: string } }>('/api/auth/login', {
          method: 'POST',
          body: {
            username,
            password,
            ...(turnstileToken ? { turnstileToken } : {}),
          },
        });
      }
      if (res.session?.token) {
        setActiveServerToken(res.session.token);
      }
      onAuthenticated();
    } catch (err) {
      if ((err as { requireTurnstile?: boolean })?.requireTurnstile) {
        setAdaptiveChallengeRequired(true);
      }
      if (shouldShowTurnstile) {
        setTurnstileToken('');
        setTurnstileResetKey((k) => k + 1);
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGuestQuickTry = async () => {
    setError('');
    setGuestBusy(true);
    try {
      const res = await createGuestDemoSessionApi(undefined, turnstileToken || undefined);
      if (res.session?.token) {
        setActiveServerToken(res.session.token);
      }
      onAuthenticated();
    } catch (err) {
      if ((err as { requireTurnstile?: boolean })?.requireTurnstile) {
        setAdaptiveChallengeRequired(true);
      }
      if (shouldShowTurnstile) {
        setTurnstileToken('');
        setTurnstileResetKey((k) => k + 1);
      }
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setGuestBusy(false);
    }
  };

  return (
    <div
      className={`min-h-[100dvh] bg-slate-950 flex items-center justify-center p-4 sm:p-6 safe-pt safe-pb ${
        macDesktop ? 'pt-12' : ''
      }`}
    >
      {macDesktop && (
        <div
          data-tauri-drag-region
          onDoubleClick={(e) => void handleTitlebarDoubleClick(e)}
          className="fixed top-0 inset-x-0 h-10 z-30"
        />
      )}
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 p-6 sm:p-7 shadow-2xl">
        <div className="flex items-start justify-between gap-3 mb-6">
          <div className="flex items-center gap-3">
            <NebulaLoomLogo size={42} className="shadow-lg rounded-xl" />
            <div>
              <h1 className="text-lg font-bold text-white">
                {requiresSetupAdmin
                  ? l('初始化企业超级管理员', 'Initialize Organization Super Admin')
                  : l('登录 NebulaLoom 工作台', 'Sign in to NebulaLoom')}
              </h1>
              <p className="text-xs text-slate-400">
                {requiresSetupAdmin
                  ? l(
                      '已启用 official.auth-org 账号插件，请创建首个管理员账号',
                      'official.auth-org is enabled — create the first admin account'
                    )
                  : l(
                      '由 official.auth-org 插件接管的多账号安全认证',
                      'Multi-user authentication managed by official.auth-org'
                    )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={cycleQuickTheme}
              title={l('切换深色 / 浅色主题', 'Switch Theme')}
              className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
            >
              {effectiveTheme === 'light' || effectiveTheme === 'warm' ? (
                <Sun className="w-3.5 h-3.5 text-amber-400" />
              ) : (
                <Moon className="w-3.5 h-3.5 text-indigo-400" />
              )}
            </button>
            <LocaleSelector align="right" compact />
          </div>
        </div>

        {/* Session Expired / Re-login Notice Banner */}
        {noticeBanner && (
          <div className="mb-4 px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200 leading-relaxed">
            {noticeBanner}
          </div>
        )}

        {/* Connected Server Bar + Switch Server Button */}
        {onSwitchServer && (
          <div className="mb-4 px-3 py-2 rounded-xl bg-slate-950/80 border border-slate-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Server className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <div className="min-w-0">
                <div className="text-[11px] font-medium text-slate-200 truncate">
                  {activeProfile?.name || window.location.host || l('当前服务器', 'Current Server')}
                </div>
                <div className="text-[10px] font-mono text-slate-500 truncate">
                  {activeUrl || window.location.origin}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={onSwitchServer}
              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] font-medium text-indigo-300 shrink-0 cursor-pointer"
            >
              {l('切换服务器', 'Switch Server')}
            </button>
          </div>
        )}

        {/* Public Demo Instant Guest Quick-Try & Signup Tabs */}
        {!requiresSetupAdmin && (guestQuickTryEnabled || publicSignupEnabled) && (
          <div className="mb-4 space-y-3">
            {guestQuickTryEnabled && (
              <div className="rounded-xl bg-gradient-to-br from-indigo-600/20 via-violet-600/15 to-sky-500/15 border border-indigo-500/35 p-3.5 space-y-2">
                <button
                  type="button"
                  disabled={guestBusy || busy}
                  onClick={() => void handleGuestQuickTry()}
                  className="w-full py-2.5 px-3 rounded-xl bg-gradient-to-r from-indigo-600 to-sky-500 hover:from-indigo-500 hover:to-sky-400 text-sm font-semibold text-white shadow-lg shadow-indigo-900/40 flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-60"
                >
                  {guestBusy ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                  <span className="truncate">
                    {guestBusy
                      ? l('正在为您分配独立沙箱空间...', 'Setting up your workspace...')
                      : l('一键免注册体验（独立空间）', 'Try Without Sign-Up')}
                  </span>
                </button>
                <p className="text-[11px] text-slate-300/90 leading-relaxed text-center">
                  {l(
                    '1 秒进入专属隔离团队（完整体验建群/知识库/Excel/会议），还可一键加入「官方体验大厅」与他人联调',
                    'Starts in your own isolated workspace with full team features, plus 1-click access to the public demo lobby'
                  )}
                </p>
              </div>
            )}

            {publicSignupEnabled && (
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-950/80 border border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    setAuthTab('login');
                    setError('');
                  }}
                  className={`py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    authTab === 'login'
                      ? 'bg-indigo-600 text-white shadow'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {l('已有账号登录', 'Sign In')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAuthTab('register');
                    setError('');
                  }}
                  className={`inline-flex items-center justify-center gap-1 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    authTab === 'register'
                      ? 'bg-indigo-600 text-white shadow'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  {l('注册专属账号', 'Create Account')}
                </button>
              </div>
            )}

            {demoBanner && (
              <div className="text-[11px] text-slate-400 bg-slate-950/60 border border-slate-800/80 rounded-lg px-2.5 py-1.5 leading-relaxed">
                {demoBanner}
              </div>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs text-slate-300 mb-1">{l('用户名', 'Username')}</label>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
              minLength={isRegisterMode ? 3 : 1}
              placeholder={isRegisterMode ? l('3-32 位小写字母/数字，如 alice', 'e.g. alice') : l('例如 admin', 'e.g. admin')}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
            />
          </div>

          {(requiresSetupAdmin || isRegisterMode) && (
            <div>
              <label className="block text-xs text-slate-300 mb-1">
                {l('显示名称', 'Display Name')}
              </label>
              <input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                required={requiresSetupAdmin}
                placeholder={isRegisterMode ? l('例如 小明（可选，默认同用户名）', 'e.g. Alice (optional)') : undefined}
                className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
              />
            </div>
          )}

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              {l('密码（至少 6 位，scrypt 加密存储）', 'Password (min 6 characters)')}
            </label>
            <input
              type="password"
              autoComplete={requiresSetupAdmin || isRegisterMode ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={6}
              placeholder={l('请输入密码', 'Enter password')}
              className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
            />
          </div>

          {shouldShowTurnstile && (
            <TurnstileWidget
              enabled={Boolean(turnstile?.enabled)}
              siteKey={turnstile?.siteKey}
              resetKey={turnstileResetKey}
              onToken={setTurnstileToken}
            />
          )}

          {error && (
            <div className="rounded-lg bg-rose-950/70 border border-rose-500/40 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy || guestBusy}
            className="w-full py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-sm font-semibold text-white transition cursor-pointer disabled:opacity-50"
          >
            {busy
              ? l('处理中...', 'Working...')
              : requiresSetupAdmin
                ? l('创建管理员并进入系统', 'Create Admin & Enter Workspace')
                : isRegisterMode
                  ? guestQuickTryEnabled
                    ? l('注册并创建我的独立体验空间', 'Create Account & Sandbox')
                    : l('注册并创建我的组织工作空间', 'Create Account & Workspace')
                  : l('安全登录', 'Sign In')}
          </button>
        </form>

        <div className="mt-5 pt-4 border-t border-slate-800 space-y-2.5 text-[11px] text-slate-400">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              {l(
                'HttpOnly + SameSite=Strict 会话保护 · 全操作写入防篡改审计链',
                'HttpOnly + SameSite=Strict sessions · Tamper-evident SHA-256 audit log'
              )}
            </span>
          </div>
          <ClientUpdateStrip />
        </div>
      </div>
    </div>
  );
}
