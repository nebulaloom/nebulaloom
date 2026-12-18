import { useEffect, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Globe,
  KeyRound,
  Loader2,
  Mail,
  Moon,
  Server,
  ShieldCheck,
  Sparkles,
  Sun,
  UserPlus,
  X,
} from 'lucide-react';
import {
  apiRequest,
  createGuestDemoSessionApi,
  registerPublicAccountApi,
  resendEmailVerificationApi,
  resolveApiUrl,
  setActiveServerToken,
  verifyEmailActivationApi,
} from '../api';
import { NebulaLoomLogo } from '../components/NebulaLoomLogo';
import { LocaleSelector } from '../components/LocaleSelector';
import { ClientUpdateStrip } from '../components/ClientUpdateStrip';
import { TurnstileWidget, isWebTurnstileSupported } from '../components/TurnstileWidget';
import { handleTitlebarDoubleClick, isMacDesktop } from '../lib/desktop-shell';
import { describeIntentForUser, type UserIntent } from '../lib/intent-router';
import {
  nativeOAuthCoordinator,
  type NativeOAuthSnapshot,
  type OAuthProvider,
} from '../lib/native-oauth';
import { getActiveServerProfile, getActiveServerUrl, isNativeClient } from '../lib/server-connection';
import { useI18n } from '../i18n';
import { useTheme } from '../theme';

type SignupOrgMode = 'create' | 'join' | 'none';

export function AuthGate({
  requiresSetupAdmin,
  publicSignupEnabled = false,
  guestQuickTryEnabled = false,
  demoBanner = null,
  noticeBanner = null,
  initialUsername,
  invitation = '',
  pendingIntent = null,
  onClearPendingIntent,
  onInvitation,
  turnstile,
  oauthProviders,
  emailVerificationRequired = false,
  onAuthenticated,
  onSwitchServer,
}: {
  requiresSetupAdmin: boolean;
  publicSignupEnabled?: boolean;
  guestQuickTryEnabled?: boolean;
  demoBanner?: string | null;
  noticeBanner?: string | null;
  initialUsername?: string;
  invitation?: string;
  pendingIntent?: UserIntent | null;
  onClearPendingIntent?: () => void;
  onInvitation?: (value: string) => void;
  turnstile?: {
    enabled: boolean;
    siteKey: string | null;
    loginMode: 'adaptive' | 'always';
  };
  oauthProviders?: {
    google: boolean;
    github: boolean;
    nativeHandoff?: boolean;
  };
  emailVerificationRequired?: boolean;
  onAuthenticated: () => void;
  onSwitchServer?: () => void;
}) {
  const { isEn, l } = useI18n();
  const { effectiveTheme, cycleQuickTheme } = useTheme();
  const [authTab, setAuthTab] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState(requiresSetupAdmin ? 'admin' : initialUsername ?? '');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState(
    requiresSetupAdmin ? (isEn ? 'Super Admin' : '超级管理员') : ''
  );
  const [password, setPassword] = useState('');
  const [orgMode, setOrgMode] = useState<SignupOrgMode>(
    invitation
      ? 'join'
      : pendingIntent && (pendingIntent.kind === 'join_project' || pendingIntent.kind === 'add_contact' || pendingIntent.kind === 'open_doc')
        ? 'none'
        : 'create'
  );
  const [orgName, setOrgName] = useState('');
  const [inviteCode, setInviteCode] = useState(invitation);
  const [fedHomeDomain, setFedHomeDomain] = useState(() => {
    try {
      return window.localStorage.getItem('nebulaloom_last_fed_home_domain') || '';
    } catch {
      return '';
    }
  });

  // Email activation state
  const [pendingVerifyEmail, setPendingVerifyEmail] = useState<string | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [resendCooldownSec, setResendCooldownSec] = useState(0);
  const [infoMsg, setInfoMsg] = useState('');

  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [guestBusy, setGuestBusy] = useState(false);
  const [nativeOAuthSnap, setNativeOAuthSnap] = useState<NativeOAuthSnapshot>(() =>
    nativeOAuthCoordinator.getSnapshot()
  );
  const [showManualOAuthCode, setShowManualOAuthCode] = useState(false);
  const [manualOAuthCode, setManualOAuthCode] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [adaptiveChallengeRequired, setAdaptiveChallengeRequired] = useState(false);

  useEffect(() => {
    const authErr = new URLSearchParams(window.location.search).get('authError');
    if (authErr) {
      setError(authErr);
    }
  }, [publicSignupEnabled]);

  useEffect(() => {
    if (resendCooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldownSec((s) => (s <= 1 ? 0 : s - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldownSec]);

  const isRegisterMode = !requiresSetupAdmin && publicSignupEnabled && authTab === 'register';
  const webTurnstileActive = Boolean(
    turnstile?.enabled && turnstile?.siteKey && isWebTurnstileSupported()
  );
  const shouldShowTurnstile =
    !requiresSetupAdmin &&
    !pendingVerifyEmail &&
    webTurnstileActive &&
    (isRegisterMode ||
      guestQuickTryEnabled ||
      turnstile?.loginMode === 'always' ||
      adaptiveChallengeRequired);

  const hasOAuth =
    !requiresSetupAdmin &&
    !pendingVerifyEmail &&
    Boolean(oauthProviders?.google || oauthProviders?.github);

  const activeProfile = getActiveServerProfile();
  const activeUrl = getActiveServerUrl();
  const macDesktop = isMacDesktop();
  const nativeClient = isNativeClient();
  const serverSupportsNativeOAuth = oauthProviders?.nativeHandoff === true;
  const nativeOAuthPending = nativeOAuthSnap.pending;
  const nativeOAuthBusy =
    nativeOAuthSnap.phase === 'initializing' || nativeOAuthSnap.phase === 'exchanging';

  useEffect(() => {
    if (!nativeClient) return;
    nativeOAuthCoordinator.ensureNativeListeners();
    const unsubSnap = nativeOAuthCoordinator.subscribeSnapshot((snap) => {
      setNativeOAuthSnap(snap);
      if (snap.error) {
        setError(snap.error);
      }
      if (snap.phase === 'completed' || snap.phase === 'idle') {
        setShowManualOAuthCode(false);
        setManualOAuthCode('');
      }
    });
    void nativeOAuthCoordinator.checkBufferedCallbacks();
    return () => {
      unsubSnap();
    };
  }, [nativeClient]);

  const getOAuthSignupParams = () => {
    let createOrg = true;
    let chosenOrgName: string | undefined;
    let effectiveInvite: string | undefined;
    const trimmedInvite = inviteCode.trim() || undefined;
    if (isRegisterMode) {
      if (orgMode === 'join' && trimmedInvite) {
        createOrg = false;
        effectiveInvite = trimmedInvite;
      } else if (orgMode === 'create') {
        createOrg = true;
        if (orgName.trim()) chosenOrgName = orgName.trim();
      } else if (orgMode === 'none') {
        createOrg = false;
      }
    } else if (trimmedInvite) {
      createOrg = false;
      effectiveInvite = trimmedInvite;
    }
    return { createOrg, orgName: chosenOrgName, inviteCode: effectiveInvite };
  };

  const buildOAuthStartUrl = (provider: OAuthProvider) => {
    const { createOrg, orgName: chosenOrgName, inviteCode: effectiveInvite } = getOAuthSignupParams();
    const qs = new URLSearchParams();
    if (!createOrg) qs.set('createOrg', 'false');
    if (chosenOrgName) qs.set('orgName', chosenOrgName);
    if (effectiveInvite) qs.set('inviteCode', effectiveInvite);
    const base = resolveApiUrl(`/api/auth/oauth/${provider}`);
    const query = qs.toString();
    return query ? `${base}?${query}` : base;
  };

  const handleStartNativeOAuth = async (provider: OAuthProvider) => {
    setError('');
    setInfoMsg('');
    setShowManualOAuthCode(false);
    setManualOAuthCode('');
    await nativeOAuthCoordinator.start({
      provider,
      ...getOAuthSignupParams(),
    });
  };

  const handleCancelNativeOAuth = () => {
    setShowManualOAuthCode(false);
    setManualOAuthCode('');
    setError('');
    nativeOAuthCoordinator.invalidate('cancelled');
  };

  const handleManualNativeOAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    await nativeOAuthCoordinator.submitManualCode(manualOAuthCode);
  };

  const handleVerifyEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingVerifyEmail || !verifyCode.trim()) return;
    setError('');
    setBusy(true);
    try {
      const res = await verifyEmailActivationApi({
        email: pendingVerifyEmail,
        code: verifyCode.trim(),
      });
      if (res.session?.token) {
        setActiveServerToken(res.session.token);
      }
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleResendCode = async () => {
    if (!pendingVerifyEmail || resendCooldownSec > 0) return;
    setError('');
    setInfoMsg('');
    try {
      await resendEmailVerificationApi(pendingVerifyEmail);
      setResendCooldownSec(45);
      setInfoMsg(l('激活邮件已重新发送，请查收收件箱或垃圾箱', 'Activation email resent — please check your inbox.'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setError('');
    setInfoMsg('');
    setBusy(true);
    try {
      if (requiresSetupAdmin) {
        const res = await apiRequest<{ session?: { token?: string } }>('/api/auth/setup-admin', {
          method: 'POST',
          body: {
            username,
            displayName,
            password,
            ...(orgName.trim() ? { workspaceName: orgName.trim() } : {}),
          },
        });
        if (res.session?.token) setActiveServerToken(res.session.token);
        onAuthenticated();
        return;
      }

      if (isRegisterMode) {
        const res = await registerPublicAccountApi({
          email: email.trim() || undefined,
          username: username.trim() || undefined,
          displayName: displayName.trim() || undefined,
          password,
          orgName: orgMode === 'create' ? orgName.trim() || undefined : undefined,
          createOrg: orgMode === 'create',

          turnstileToken: turnstileToken || undefined,
        });
        if (res.requiresEmailVerification && res.email) {
          setPendingVerifyEmail(res.email);
          setResendCooldownSec(45);
          if (res.emailSent === false && res.emailError) {
            setError(
              l(
                `账号已创建，但发信服务返回异常：${res.emailError}`,
                `Account created, but email delivery failed: ${res.emailError}`
              )
            );
          } else {
            setInfoMsg(
              l(
                `激活邮件已发送至 ${res.email}，请输入邮件中的 6 位验证码或直接点击邮件内的激活链接`,
                `Activation email sent to ${res.email}. Enter the 6-digit code or click the link in your inbox.`
              )
            );
          }
          return;
        }
        if (res.session?.token) setActiveServerToken(res.session.token);
        onAuthenticated();
        return;
      }

      const res = await apiRequest<{ session?: { token?: string } }>('/api/auth/login', {
        method: 'POST',
        body: {
          username: username.trim(),
          password,
          ...(turnstileToken ? { turnstileToken } : {}),
        },
      });
      if (res.session?.token) setActiveServerToken(res.session.token);
      onAuthenticated();
    } catch (err) {
      const apiErr = err as { code?: string; requireTurnstile?: boolean; message?: string };
      if (apiErr?.code === 'EmailNotVerifiedError' && username.includes('@')) {
        setPendingVerifyEmail(username.trim().toLowerCase());
        setError(apiErr.message || l('邮箱尚未激活，请输入激活码', 'Email not activated yet'));
        return;
      }
      if (apiErr?.requireTurnstile) {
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
      className={`nl-entry-viewport w-full bg-slate-950 flex items-center justify-center overflow-x-hidden ${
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
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 p-4 sm:p-7 shadow-2xl">
        <div className="nl-auth-header flex items-start justify-between gap-3 mb-5">
          <div className="nl-auth-brand flex items-center gap-3 min-w-0">
            <NebulaLoomLogo size={42} className="shrink-0 shadow-lg rounded-xl" />
            <div>
              <h1 className="text-lg font-bold text-white">
                {requiresSetupAdmin
                  ? l('初始化企业超级管理员', 'Initialize Organization Super Admin')
                  : pendingVerifyEmail
                    ? l('激活您的邮箱账号', 'Verify Your Email')
                    : isRegisterMode
                      ? l('创建 NebulaLoom 账号', 'Create NebulaLoom Account')
                      : l('登录 NebulaLoom 工作台', 'Sign in to NebulaLoom')}
              </h1>
              <p className="text-xs text-slate-400">
                {requiresSetupAdmin
                  ? l('创建首个平台超级管理员账号', 'Create the first super admin account')
                  : l('连接你的团队与合作伙伴', 'Connect with teams and partners')}
              </p>
            </div>
          </div>

          <div className="nl-auth-controls flex items-center gap-1.5 shrink-0">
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

        {pendingIntent && !requiresSetupAdmin && (() => {
          const desc = describeIntentForUser(pendingIntent, l);
          return (
            <div className="mb-4 px-3.5 py-2.5 rounded-xl bg-indigo-500/12 border border-indigo-500/35 flex items-start justify-between gap-2">
              <div className="min-w-0 space-y-0.5">
                <div className="text-[11px] font-semibold text-indigo-300">
                  {desc.badge} · {l('登录后自动继续', 'Continues automatically after sign-in')}
                </div>
                <div className="text-xs font-medium text-white truncate">{desc.title}</div>
                <div className="text-[11px] text-slate-400">{desc.subtitle}</div>
              </div>
              {onClearPendingIntent && (
                <button
                  type="button"
                  onClick={onClearPendingIntent}
                  aria-label={l('取消待继续操作', 'Dismiss pending action')}
                  className="p-1 rounded-md text-slate-400 hover:text-white cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          );
        })()}

        {noticeBanner && (
          <div className="mb-4 px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200 leading-relaxed">
            {noticeBanner}
          </div>
        )}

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
              {l('切换站点', 'Switch Site')}
            </button>
          </div>
        )}

        {/* ==================== Email Verification Step ==================== */}
        {pendingVerifyEmail ? (
          <form onSubmit={(e) => void handleVerifyEmailSubmit(e)} className="space-y-4">
            <div className="rounded-xl border border-indigo-500/35 bg-indigo-500/10 p-3.5 text-xs text-indigo-200 space-y-1.5">
              <div className="flex items-center gap-2 font-semibold text-white">
                <Mail className="w-4 h-4 text-indigo-400" />
                <span>{pendingVerifyEmail}</span>
              </div>
              <p className="text-slate-300 leading-relaxed">
                {infoMsg ||
                  l(
                    '请输入注册邮件中的 6 位数字验证码，或直接点击邮件内的激活链接完成激活。',
                    'Enter the 6-digit code from your activation email, or click the activation link in your inbox.'
                  )}
              </p>
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1">
                {l('6 位邮箱激活验证码', '6-Digit Activation Code')}
              </label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                value={verifyCode}
                onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="123456"
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3 py-2.5 text-center text-lg font-mono tracking-[0.4em] text-white focus:outline-none focus:border-indigo-500"
              />
            </div>

            {error && (
              <div className="rounded-lg bg-rose-950/70 border border-rose-500/40 px-3 py-2 text-xs text-rose-300">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={busy || verifyCode.length < 6}
              className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-sm font-semibold text-white transition cursor-pointer disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              {l('激活并进入工作台', 'Activate & Continue')}
            </button>

            <div className="flex items-center justify-between text-xs pt-1">
              <button
                type="button"
                disabled={resendCooldownSec > 0}
                onClick={() => void handleResendCode()}
                className="text-indigo-400 hover:text-indigo-300 disabled:text-slate-500 cursor-pointer"
              >
                {resendCooldownSec > 0
                  ? l(`重新发送 (${resendCooldownSec}s)`, `Resend (${resendCooldownSec}s)`)
                  : l('重新发送激活邮件', 'Resend activation email')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setPendingVerifyEmail(null);
                  setVerifyCode('');
                  setError('');
                }}
                className="text-slate-400 hover:text-slate-200 cursor-pointer"
              >
                {l('返回登录', 'Back to Sign In')}
              </button>
            </div>
          </form>
        ) : (
          <>
            {/* Guest Quick-Try & Login/Register Switch */}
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
                          ? l('正在准备体验空间...', 'Setting up your workspace...')
                          : l('一键免注册体验（独立空间）', 'Try Without Sign-Up')}
                      </span>
                    </button>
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
                      {l('注册新账号', 'Create Account')}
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

            {invitation && <p className="text-xs text-emerald-300 mb-3">{l('登录后查看团队邀请，确认前不会加入。','Sign in to review your invitation. You decide whether to join.')}</p>}
            {invitation && !pendingVerifyEmail && /^[a-z0-9-]+$/i.test(inviteCode.trim()) && typeof window !== 'undefined' && /^https?:$/i.test(window.location.protocol) && (
              <div className="rounded-lg border border-cyan-500/30 bg-cyan-950/25 p-2.5 space-y-2">
                <div className="text-[11px] font-medium text-cyan-200 flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                  <span>
                    {l(
                      '用已有站点的账号加入，无需重复注册',
                      'Already have a self-hosted NebulaLoom account? Join without re-signing up'
                    )}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={fedHomeDomain}
                    onChange={(e) => setFedHomeDomain(e.target.value)}
                    placeholder={l('输入你的站点域名，如 openloom.tytalk.cn', 'Your site domain, e.g. openloom.tytalk.cn')}
                    className="flex-1 min-w-0 rounded-md bg-slate-950 border border-slate-700 px-2.5 py-1 text-[11px] font-mono text-white focus:outline-none focus:border-cyan-500"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const cleaned = fedHomeDomain
                        .trim()
                        .toLowerCase()
                        .replace(/^https?:\/\//, '')
                        .replace(/\/.*$/, '');
                      if (!cleaned || !/^[a-z0-9.-]+(:\d+)?$/.test(cleaned)) {
                        setError(
                          l('请输入有效的自建站域名（例如 openloom.tytalk.cn）', 'Enter a valid site domain')
                        );
                        return;
                      }
                      try {
                        window.localStorage.setItem('nebulaloom_last_fed_home_domain', cleaned);
                      } catch {
                        // ignore
                      }
                      const hostDomain = window.location.host;
                      const portable = `nl-fed://${hostDomain}/${inviteCode.trim().toUpperCase()}`;
                      const proto = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(cleaned) ? 'http' : 'https';
                      window.location.href = `${proto}://${cleaned}/?autoFedJoin=${encodeURIComponent(portable)}`;
                    }}
                    className="shrink-0 px-2.5 py-1 rounded-md bg-cyan-600 hover:bg-cyan-500 text-[11px] font-semibold text-white cursor-pointer"
                  >
                    {l('前往登录 →', 'Sign in →')}
                  </button>
                </div>
              </div>
            )}
            {/* 1-Click Google & GitHub OAuth Buttons */}
            {hasOAuth && (
              <div className="mb-4 space-y-2.5">
                {nativeClient && nativeOAuthPending && (
                  <div className="rounded-xl border border-indigo-500/40 bg-indigo-950/35 px-3.5 py-3 text-xs space-y-2.5">
                    <div className="flex items-start gap-2.5">
                      <Loader2 className="w-4 h-4 text-indigo-400 animate-spin shrink-0 mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-indigo-100">
                          {l(
                            `正在系统浏览器中完成 ${nativeOAuthPending.provider === 'google' ? 'Google' : 'GitHub'} 登录…`,
                            `Finishing ${nativeOAuthPending.provider === 'google' ? 'Google' : 'GitHub'} sign-in in your browser…`
                          )}
                        </div>
                        <div className="text-[11px] text-indigo-200/80 mt-0.5 leading-relaxed">
                          {l(
                            '授权完成后将自动切回星织客户端并进入工作台，无需留在网页端。',
                            'You will be returned directly to NebulaLoom once authorization completes.'
                          )}
                        </div>
                        {nativeOAuthSnap.storageWarning && (
                          <div className="text-[11px] text-amber-300 mt-1 leading-relaxed">
                            {l(
                              '提示：当前系统存储受限，登录期间请保持星织客户端运行，勿强制关闭。',
                              'Note: local storage is restricted; please keep NebulaLoom open until sign-in completes.'
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {nativeOAuthSnap.canRetryExchange && (
                        <button
                          type="button"
                          disabled={nativeOAuthBusy}
                          onClick={() => void nativeOAuthCoordinator.retryLastExchange()}
                          className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          {l('重试完成登录', 'Retry Sign-In')}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void nativeOAuthCoordinator.reopenBrowser()}
                        className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium cursor-pointer"
                      >
                        {l('重新打开浏览器', 'Reopen Browser')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowManualOAuthCode((v) => !v)}
                        className="px-2.5 py-1.5 rounded-lg border border-indigo-500/30 bg-slate-950/60 hover:bg-slate-900 text-indigo-200 text-[11px] cursor-pointer"
                      >
                        {l('未自动跳回？粘贴登录码', 'Paste Login Code')}
                      </button>
                      <button
                        type="button"
                        onClick={handleCancelNativeOAuth}
                        className="ml-auto px-2 py-1.5 rounded-lg text-slate-400 hover:text-slate-200 text-[11px] cursor-pointer"
                      >
                        {l('取消', 'Cancel')}
                      </button>
                    </div>
                    {showManualOAuthCode && (
                      <form onSubmit={handleManualNativeOAuthSubmit} className="flex items-center gap-1.5 pt-1">
                        <input
                          type="text"
                          value={manualOAuthCode}
                          onChange={(e) => setManualOAuthCode(e.target.value)}
                          placeholder={l('粘贴浏览器中的一次性登录码', 'Paste one-time code from browser')}
                          className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-[11px] font-mono text-white"
                        />
                        <button
                          type="submit"
                          disabled={nativeOAuthBusy || !manualOAuthCode.trim()}
                          className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          {l('确认', 'Verify')}
                        </button>
                      </form>
                    )}
                  </div>
                )}
                {nativeClient && !serverSupportsNativeOAuth && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-950/25 px-3 py-2 text-[11px] text-amber-200/90 leading-relaxed">
                    {l(
                      '当前连接的服务端尚未升级至 v2.10.1+，暂不支持客户端第三方登录自动回跳，请先使用邮箱/密码登录或升级服务端。',
                      'This server version does not yet support native app OAuth return (requires v2.10.1+). Please sign in with email/password or upgrade the server.'
                    )}
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2">
                  {oauthProviders?.google &&
                    (nativeClient ? (
                      <button
                        type="button"
                        disabled={nativeOAuthBusy || busy || !serverSupportsNativeOAuth}
                        onClick={() => void handleStartNativeOAuth('google')}
                        className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border border-slate-700 bg-slate-950 hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed text-xs font-semibold text-slate-100 transition cursor-pointer"
                      >
                        <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                          <path
                            fill="#4285F4"
                            d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64Z"
                          />
                          <path
                            fill="#34A853"
                            d="M12 24c3.24 0 5.95-1.07 7.94-2.9l-3.87-3a7.17 7.17 0 0 1-10.67-3.77H1.4v3.09A12 12 0 0 0 12 24Z"
                          />
                          <path
                            fill="#FBBC05"
                            d="M5.4 14.33A7.22 7.22 0 0 1 5.02 12c0-.81.14-1.6.38-2.33V6.58H1.4A12 12 0 0 0 0 12c0 1.94.46 3.77 1.4 5.42l4-3.09Z"
                          />
                          <path
                            fill="#EA4335"
                            d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.4 6.58l4 3.09A7.16 7.16 0 0 1 12 4.77Z"
                          />
                        </svg>
                        <span>Google</span>
                      </button>
                    ) : (
                      <a
                        href={buildOAuthStartUrl('google')}
                        className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border border-slate-700 bg-slate-950 hover:bg-slate-800 text-xs font-semibold text-slate-100 transition"
                      >
                        <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                          <path
                            fill="#4285F4"
                            d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.44a5.5 5.5 0 0 1-2.39 3.61v3h3.87c2.26-2.08 3.57-5.15 3.57-8.64Z"
                          />
                          <path
                            fill="#34A853"
                            d="M12 24c3.24 0 5.95-1.07 7.94-2.9l-3.87-3a7.17 7.17 0 0 1-10.67-3.77H1.4v3.09A12 12 0 0 0 12 24Z"
                          />
                          <path
                            fill="#FBBC05"
                            d="M5.4 14.33A7.22 7.22 0 0 1 5.02 12c0-.81.14-1.6.38-2.33V6.58H1.4A12 12 0 0 0 0 12c0 1.94.46 3.77 1.4 5.42l4-3.09Z"
                          />
                          <path
                            fill="#EA4335"
                            d="M12 4.77c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.4 6.58l4 3.09A7.16 7.16 0 0 1 12 4.77Z"
                          />
                        </svg>
                        <span>Google</span>
                      </a>
                    ))}
                  {oauthProviders?.github &&
                    (nativeClient ? (
                      <button
                        type="button"
                        disabled={nativeOAuthBusy || busy || !serverSupportsNativeOAuth}
                        onClick={() => void handleStartNativeOAuth('github')}
                        className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border border-slate-700 bg-slate-950 hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed text-xs font-semibold text-slate-100 transition cursor-pointer"
                      >
                        <svg className="w-4 h-4 fill-current shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.57.1.78-.25.78-.55v-1.94c-3.2.7-3.87-1.36-3.87-1.36-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.03 11.03 0 0 1 5.8 0c2.21-1.49 3.18-1.18 3.18-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.39-5.26 5.68.41.36.78 1.07.78 2.16v3.2c0 .31.21.66.79.55A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
                        </svg>
                        <span>GitHub</span>
                      </button>
                    ) : (
                      <a
                        href={buildOAuthStartUrl('github')}
                        className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border border-slate-700 bg-slate-950 hover:bg-slate-800 text-xs font-semibold text-slate-100 transition"
                      >
                        <svg className="w-4 h-4 fill-current shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.57.1.78-.25.78-.55v-1.94c-3.2.7-3.87-1.36-3.87-1.36-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.03 11.03 0 0 1 5.8 0c2.21-1.49 3.18-1.18 3.18-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.39-5.26 5.68.41.36.78 1.07.78 2.16v3.2c0 .31.21.66.79.55A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
                        </svg>
                        <span>GitHub</span>
                      </a>
                    ))}
                </div>
                <div className="flex items-center gap-2 text-[11px] text-slate-500">
                  <div className="h-px flex-1 bg-slate-800" />
                  <span>{l('或使用邮箱 / 账号继续', 'or continue with email / account')}</span>
                  <div className="h-px flex-1 bg-slate-800" />
                </div>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-3.5">
              {isRegisterMode ? (
                <>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      {l('电子邮箱 *', 'Email Address *')}
                    </label>
                    <input
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      autoComplete="email"
                      required
                      placeholder="you@company.com"
                      className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-xs text-slate-300 mb-1">
                        {l('姓名 / 昵称', 'Display Name')}
                      </label>
                      <input
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder={l('如：李达兴', 'e.g. Alice')}
                        className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-300 mb-1">
                        {l('个人短号（选填）', 'Handle (optional)')}
                      </label>
                      <input
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder={l('留空自动生成', 'Auto-generated')}
                        className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <label className="block text-xs text-slate-300 mb-1">
                      {requiresSetupAdmin
                        ? l('管理员用户名', 'Admin Username')
                        : l('邮箱 / 组织账号 / 用户名', 'Email / Org Account / Username')}
                    </label>
                    <input
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      autoComplete="username"
                      required
                      placeholder={
                        requiresSetupAdmin
                          ? 'admin'
                          : l('邮箱、daxing@组织标识 或用户名', 'Email, user@org-slug, or username')
                      }
                      className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                  {requiresSetupAdmin && (
                    <>
                      <div>
                        <label className="block text-xs text-slate-300 mb-1">
                          {l('团队 / 组织名称（选填）', 'Team / Organization Name (optional)')}
                        </label>
                        <input
                          value={orgName}
                          onChange={(e) => setOrgName(e.target.value)}
                          placeholder={l('例如：星辰研发（留空则使用默认团队）', 'e.g. Starlight Studio (defaults to Default Team)')}
                          className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-slate-300 mb-1">
                          {l('管理员显示名称', 'Display Name')}
                        </label>
                        <input
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          required
                          className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-sm text-white focus:outline-none focus:border-indigo-500"
                        />
                      </div>
                    </>
                  )}
                </>
              )}

              <div>
                <label className="block text-xs text-slate-300 mb-1">
                  {l('密码（至少 6 位）', 'Password (min 6 characters)')}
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

              {/* Independent Organization Option on Signup (Default: Create Own Org, decoupled from Username) */}
              {isRegisterMode && (
                <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
                      <Building2 className="w-3.5 h-3.5 text-indigo-400" />
                      {l('组织空间设置（与个人账号独立）', 'Organization Setup (Independent)')}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-slate-900 border border-slate-800 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {setOrgMode('create'); onInvitation?.('');}}
                      className={`py-1 px-1 rounded-md font-medium truncate cursor-pointer transition ${
                        orgMode === 'create'
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {l('建我的组织', 'Create Org')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {setOrgMode('join'); onInvitation?.(inviteCode);}}
                      className={`py-1 px-1 rounded-md font-medium truncate cursor-pointer transition ${
                        orgMode === 'join'
                          ? 'bg-emerald-600 text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {l('邀请码加入', 'Join Invite')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {setOrgMode('none'); onInvitation?.('');}}
                      className={`py-1 px-1 rounded-md font-medium truncate cursor-pointer transition ${
                        orgMode === 'none'
                          ? 'bg-slate-700 text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {l('暂不建组织', 'Skip')}
                    </button>
                  </div>

                  {orgMode === 'create' && (
                    <input
                      value={orgName}
                      onChange={(e) => setOrgName(e.target.value)}
                      maxLength={60}
                      placeholder={l('组织名称（选填，如：星织创新实验室）', 'Organization name (optional, e.g. Acme Lab)')}
                      className="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                    />
                  )}
                  {orgMode === 'join' && (
                    <div className="space-y-2.5">
                      <div className="relative">
                        <KeyRound className="w-3.5 h-3.5 text-emerald-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                          value={inviteCode}
                          onChange={(e) => {setInviteCode(e.target.value); onInvitation?.(e.target.value);}}
                          required={orgMode === 'join'}
                          placeholder="NL-XXXX-XXXX"
                          className="w-full rounded-lg bg-slate-900 border border-slate-700 pl-8 pr-3 py-1.5 text-xs font-mono uppercase tracking-wider text-white focus:outline-none focus:border-emerald-500"
                        />
                      </div>
                    </div>
                  )}
                  {orgMode === 'none' && (
                    <p className="text-[11px] text-slate-400">
                      {l(
                        '先创建个人账号，之后随时可加入团队、协作项目或创建自己的团队。',
                        'Create a personal account first — join any team or project, or create your own later.'
                      )}
                    </p>
                  )}
                </div>
              )}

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
                      ? emailVerificationRequired
                        ? l('注册并发送邮箱激活码', 'Register & Send Activation Code')
                        : orgMode === 'join'
                          ? l('注册后查看邀请', 'Register to review invite')
                          : orgMode === 'none'
                            ? l('注册个人账号', 'Create Personal Account')
                            : l('注册并创建我的组织', 'Create Account & Organization')
                      : l('安全登录', 'Sign In')}
              </button>
            </form>
          </>
        )}

        <div className="mt-5 pt-4 border-t border-slate-800 space-y-2.5 text-[11px] text-slate-400">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              {l(
                '使用一个账号，与不同团队协作',
                'One account for collaboration across teams'
              )}
            </span>
          </div>
          <ClientUpdateStrip />
        </div>
      </div>
    </div>
  );
}
