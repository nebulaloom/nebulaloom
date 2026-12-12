import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Cpu,
  Database,
  FileSearch,
  Globe,
  HardDrive,
  Lock,
  LogOut,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Search,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  UserCheck,
  UserX,
  Users,
  X,
} from 'lucide-react';
import {
  OpsApiError,
  formatBytes,
  formatTime,
  formatUptime,
  opsFetch,
  type OpsAuditEntry,
  type OpsAuthConfig,
  type OpsOverviewData,
  type OpsPrincipal,
  type OpsUserItem,
  type OpsWorkspaceItem,
} from './ops-api';
import { OpsSecurityTab } from './OpsSecurityTab';
import { OpsTurnstileBox } from './OpsTurnstileBox';

type OpsTab = 'overview' | 'workspaces' | 'users' | 'security' | 'audit';

export function OpsApp() {
  const [lang, setLang] = useState<'zh' | 'en'>(() => {
    if (typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('zh')) {
      return 'zh';
    }
    return 'zh';
  });
  const t = useCallback((zh: string, en: string) => (lang === 'zh' ? zh : en), [lang]);

  // Auth state
  const [booting, setBooting] = useState(true);
  const [principal, setPrincipal] = useState<OpsPrincipal | null>(null);
  const [authConfig, setAuthConfig] = useState<OpsAuthConfig | null>(null);
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [forceTurnstileOnLogin, setForceTurnstileOnLogin] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // Console state
  const [tab, setTab] = useState<OpsTab>('overview');
  const [overview, setOverview] = useState<OpsOverviewData | null>(null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);

  // Workspaces state
  const [workspaces, setWorkspaces] = useState<OpsWorkspaceItem[]>([]);
  const [wsTotal, setWsTotal] = useState(0);
  const [wsSearch, setWsSearch] = useState('');
  const [wsStatusFilter, setWsStatusFilter] = useState<'all' | 'active' | 'suspended' | 'archived'>('all');
  const [wsSort, setWsSort] = useState<'created_desc' | 'members_desc' | 'storage_desc'>('created_desc');
  const [loadingWs, setLoadingWs] = useState(false);
  const [wsError, setWsError] = useState<string | null>(null);
  const [needsZeroTrustReload, setNeedsZeroTrustReload] = useState(false);

  // Modals for Workspace Quota & Status
  const [quotaModalWs, setQuotaModalWs] = useState<OpsWorkspaceItem | null>(null);
  const [quotaMaxMembers, setQuotaMaxMembers] = useState('');
  const [quotaMaxStorageMb, setQuotaMaxStorageMb] = useState('');
  const [statusModalWs, setStatusModalWs] = useState<OpsWorkspaceItem | null>(null);
  const [suspendReason, setSuspendReason] = useState('');
  const [modalBusy, setModalBusy] = useState(false);

  // Users state
  const [users, setUsers] = useState<OpsUserItem[]>([]);
  const [usersTotal, setUsersTotal] = useState(0);
  const [userSearch, setUserSearch] = useState('');
  const [userStatusFilter, setUserStatusFilter] = useState<'all' | 'active' | 'disabled'>('all');
  const [userTypeFilter, setUserTypeFilter] = useState<'all' | 'regular' | 'guest' | 'admin'>('all');
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [usersError, setUsersError] = useState<string | null>(null);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  // Audit state
  const [auditEntries, setAuditEntries] = useState<OpsAuditEntry[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditChain, setAuditChain] = useState<{ valid: boolean; reason?: string }>({ valid: true });
  const [auditActionPrefix, setAuditActionPrefix] = useState('');
  const [auditDecision, setAuditDecision] = useState<'all' | 'allow' | 'deny'>('all');
  const [loadingAudit, setLoadingAudit] = useState(false);

  // Toast
  const [toast, setToast] = useState<{ msg: string; tone: 'ok' | 'err' } | null>(null);
  const showToast = useCallback((msg: string, tone: 'ok' | 'err' = 'ok') => {
    setToast({ msg, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const isSuperAdmin =
    principal !== null &&
    (principal.isServerAdmin === true ||
      (principal.isLocalSingleUser === true && principal.isServerAdmin !== false));

  const checkSession = useCallback(async () => {
    setBooting(true);
    try {
      const [cfgRes, meRes] = await Promise.all([
        opsFetch<OpsAuthConfig>('/api/auth/config').catch(() => null),
        opsFetch<{ principal: OpsPrincipal | null }>('/api/auth/me').catch(() => ({
          principal: null,
        })),
      ]);
      if (cfgRes) setAuthConfig(cfgRes);
      setPrincipal(meRes.principal ?? null);
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    setOverviewError(null);
    try {
      const data = await opsFetch<OpsOverviewData>('/api/ops/overview');
      setOverview(data);
    } catch (err) {
      if (err instanceof OpsApiError && err.code === 'ZeroTrustRedirect') {
        setNeedsZeroTrustReload(true);
        setOverviewError(err.message);
        return;
      }
      if (err instanceof OpsApiError && err.status === 401) {
        setPrincipal(null);
        return;
      }
      setOverviewError(err instanceof Error ? err.message : t('加载总览失败', 'Failed to load overview'));
    } finally {
      setLoadingOverview(false);
    }
  }, [t]);

  const loadWorkspaces = useCallback(async () => {
    setLoadingWs(true);
    setWsError(null);
    try {
      const qs = new URLSearchParams();
      if (wsSearch.trim()) qs.set('q', wsSearch.trim());
      if (wsStatusFilter !== 'all') qs.set('status', wsStatusFilter);
      qs.set('sort', wsSort);
      qs.set('limit', '100');
      const res = await opsFetch<{ ok: boolean; items: OpsWorkspaceItem[]; total: number }>(
        `/api/ops/workspaces?${qs.toString()}`
      );
      setWorkspaces(res.items);
      setWsTotal(res.total);
    } catch (err) {
      if (err instanceof OpsApiError && err.code === 'ZeroTrustRedirect') {
        setNeedsZeroTrustReload(true);
      }
      const msg = err instanceof Error ? err.message : t('加载组织列表失败', 'Failed to load workspaces');
      setWsError(msg);
      showToast(msg, 'err');
    } finally {
      setLoadingWs(false);
    }
  }, [wsSearch, wsStatusFilter, wsSort, showToast, t]);

  const loadUsers = useCallback(async () => {
    setLoadingUsers(true);
    setUsersError(null);
    try {
      const qs = new URLSearchParams();
      if (userSearch.trim()) qs.set('q', userSearch.trim());
      if (userStatusFilter !== 'all') qs.set('status', userStatusFilter);
      if (userTypeFilter !== 'all') qs.set('type', userTypeFilter);
      qs.set('limit', '100');
      const res = await opsFetch<{ ok: boolean; items: OpsUserItem[]; total: number }>(
        `/api/ops/users?${qs.toString()}`
      );
      setUsers(res.items);
      setUsersTotal(res.total);
    } catch (err) {
      if (err instanceof OpsApiError && err.code === 'ZeroTrustRedirect') {
        setNeedsZeroTrustReload(true);
      }
      const msg = err instanceof Error ? err.message : t('加载用户列表失败', 'Failed to load users');
      setUsersError(msg);
      showToast(msg, 'err');
    } finally {
      setLoadingUsers(false);
    }
  }, [userSearch, userStatusFilter, userTypeFilter, showToast, t]);

  const loadAudit = useCallback(async () => {
    setLoadingAudit(true);
    try {
      const qs = new URLSearchParams();
      qs.set('limit', '120');
      if (auditActionPrefix) qs.set('action', auditActionPrefix);
      if (auditDecision !== 'all') qs.set('decision', auditDecision);
      const res = await opsFetch<{
        ok: boolean;
        entries: OpsAuditEntry[];
        total: number;
        chainVerification: { valid: boolean; reason?: string };
      }>(`/api/ops/audit?${qs.toString()}`);
      setAuditEntries(res.entries);
      setAuditTotal(res.total);
      setAuditChain(res.chainVerification);
    } catch (err) {
      if (err instanceof OpsApiError && err.code === 'ZeroTrustRedirect') {
        setNeedsZeroTrustReload(true);
      }
      showToast(err instanceof Error ? err.message : t('加载审计链失败', 'Failed to load audit log'), 'err');
    } finally {
      setLoadingAudit(false);
    }
  }, [auditActionPrefix, auditDecision, showToast, t]);

  useEffect(() => {
    if (!isSuperAdmin) return;
    void loadOverview();
  }, [isSuperAdmin, loadOverview]);

  useEffect(() => {
    if (!isSuperAdmin) return;
    if (tab === 'workspaces') void loadWorkspaces();
    if (tab === 'users') void loadUsers();
    if (tab === 'audit') void loadAudit();
  }, [isSuperAdmin, tab, loadWorkspaces, loadUsers, loadAudit]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginBusy(true);
    setLoginError(null);
    try {
      const res = await opsFetch<{
        ok?: boolean;
        principal?: OpsPrincipal;
        session?: { token: string; principal: OpsPrincipal; expiresAt: string };
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: username.trim(),
          password,
          ...(turnstileToken ? { turnstileToken } : {}),
        }),
      });
      const signedIn = res.session?.principal ?? res.principal ?? null;
      if (!signedIn) {
        throw new Error(t('登录成功但未返回会话用户信息，请刷新重试', 'Login succeeded without principal'));
      }
      setPrincipal(signedIn);
      setPassword('');
      setTurnstileToken('');
      setForceTurnstileOnLogin(false);
    } catch (err) {
      if (err instanceof OpsApiError && err.requiresTurnstile) {
        setForceTurnstileOnLogin(true);
      }
      setTurnstileResetKey((k) => k + 1);
      setLoginError(err instanceof Error ? err.message : t('登录失败', 'Sign-in failed'));
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    try {
      await opsFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // always clear locally even on 401
    }
    setPrincipal(null);
    setOverview(null);
    setWorkspaces([]);
    setUsers([]);
    setAuditEntries([]);
  };

  const handleSaveQuota = async () => {
    if (!quotaModalWs) return;
    setModalBusy(true);
    try {
      const maxMembers = quotaMaxMembers.trim() === '' ? null : Number(quotaMaxMembers);
      const maxStorageMb = quotaMaxStorageMb.trim() === '' ? null : Number(quotaMaxStorageMb);
      await opsFetch(`/api/ops/workspaces/${encodeURIComponent(quotaModalWs.id)}/quota`, {
        method: 'PATCH',
        body: JSON.stringify({ maxMembers, maxStorageMb }),
      });
      showToast(t(`已更新组织「${quotaModalWs.name}」的配额限制`, `Updated quota for ${quotaModalWs.name}`), 'ok');
      setQuotaModalWs(null);
      void loadWorkspaces();
      void loadOverview();
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('更新配额失败', 'Failed to update quota'), 'err');
    } finally {
      setModalBusy(false);
    }
  };

  const handleToggleWorkspaceStatus = async () => {
    if (!statusModalWs) return;
    setModalBusy(true);
    const nextStatus = statusModalWs.status === 'active' ? 'suspended' : 'active';
    try {
      await opsFetch(`/api/ops/workspaces/${encodeURIComponent(statusModalWs.id)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: nextStatus,
          reason: nextStatus === 'suspended' ? suspendReason.trim() : undefined,
        }),
      });
      showToast(
        nextStatus === 'suspended'
          ? t(`已冻结组织「${statusModalWs.name}」并切断在线连接`, `Suspended ${statusModalWs.name}`)
          : t(`已恢复组织「${statusModalWs.name}」`, `Restored ${statusModalWs.name}`),
        'ok'
      );
      setStatusModalWs(null);
      setSuspendReason('');
      void loadWorkspaces();
      void loadOverview();
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('变更状态失败', 'Status update failed'), 'err');
    } finally {
      setModalBusy(false);
    }
  };

  const handleToggleUserStatus = async (u: OpsUserItem) => {
    const nextStatus = u.status === 'active' ? 'disabled' : 'active';
    setBusyUserId(u.id);
    try {
      const res = await opsFetch<{ ok: boolean; revokedSessionCount: number }>(
        `/api/ops/users/${encodeURIComponent(u.id)}/status`,
        {
          method: 'PATCH',
          body: JSON.stringify({ status: nextStatus }),
        }
      );
      showToast(
        nextStatus === 'disabled'
          ? t(
              `已停用账号 @${u.username}（踢出 ${res.revokedSessionCount} 个会话）`,
              `Disabled @${u.username} (${res.revokedSessionCount} sessions revoked)`
            )
          : t(`已恢复账号 @${u.username}`, `Re-enabled @${u.username}`),
        'ok'
      );
      void loadUsers();
      void loadOverview();
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('操作失败', 'Action failed'), 'err');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleRevokeSessions = async (u: OpsUserItem) => {
    setBusyUserId(u.id);
    try {
      const res = await opsFetch<{ ok: boolean; revokedSessionCount: number }>(
        `/api/ops/users/${encodeURIComponent(u.id)}/revoke-sessions`,
        { method: 'POST' }
      );
      showToast(
        t(
          `已强制撤销 @${u.username} 的 ${res.revokedSessionCount} 个在线会话`,
          `Revoked ${res.revokedSessionCount} sessions for @${u.username}`
        ),
        'ok'
      );
      void loadUsers();
      void loadOverview();
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('撤销会话失败', 'Failed to revoke sessions'), 'err');
    } finally {
      setBusyUserId(null);
    }
  };

  const handlePruneGuests = async () => {
    try {
      const res = await opsFetch<{ ok: boolean; removedCount: number }>('/api/ops/guests/prune', {
        method: 'POST',
      });
      showToast(
        t(`已清理 ${res.removedCount} 个过期体验游客账号`, `Pruned ${res.removedCount} stale guest accounts`),
        'ok'
      );
      void loadOverview();
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('清理失败', 'Prune failed'), 'err');
    }
  };

  if (booting) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-200 flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm text-slate-400">
          <RefreshCw className="w-4 h-4 animate-spin text-indigo-400" />
          <span>{t('正在连接 NebulaLoom Ops 控制平面...', 'Connecting to NebulaLoom Ops Plane...')}</span>
        </div>
      </div>
    );
  }

  // ==================== Login Gate ====================
  if (!principal) {
    const showTurnstile = Boolean(
      authConfig?.turnstile?.enabled &&
        authConfig?.turnstile?.siteKey &&
        (authConfig.turnstile.loginMode === 'always' || forceTurnstileOnLogin)
    );
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/90 p-7 shadow-2xl space-y-6">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shadow-lg shadow-indigo-500/25">
                <Shield className="w-5 h-5 text-white" />
              </div>
              <div>
                <h1 className="text-base font-bold text-white tracking-tight">
                  NebulaLoom Ops Console
                </h1>
                <p className="text-xs text-slate-400">
                  {t('星织平台运营与基础设施控制平面', 'Platform Operations & Control Plane')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
              className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-300 hover:text-white cursor-pointer"
            >
              {lang === 'zh' ? 'EN' : '中文'}
            </button>
          </div>

          <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-3.5 py-2.5 text-[11px] text-emerald-300 flex items-start gap-2">
            <Lock className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>
              {t(
                '零正文越权隔离：仅限平台超级管理员登录。本控制平面严禁访问任何租户聊天、文档或附件正文内容。',
                'Zero-Content Isolation: Platform Super-Admins only. Strictly metadata & infrastructure telemetry — zero tenant message/doc content access.'
              )}
            </span>
          </div>

          <form onSubmit={(e) => void handleLogin(e)} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                {t('平台超级管理员账号', 'Super-Admin Username')}
              </label>
              <input
                type="text"
                required
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                {t('管理员密码', 'Password')}
              </label>
              <input
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>

            {showTurnstile && (
              <OpsTurnstileBox
                siteKey={authConfig?.turnstile?.siteKey}
                enabled={showTurnstile}
                resetKey={turnstileResetKey}
                lang={lang}
                onToken={setTurnstileToken}
              />
            )}

            {loginError && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                {loginError}
              </div>
            )}

            <button
              type="submit"
              disabled={loginBusy || (showTurnstile && !turnstileToken)}
              className="w-full rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 transition cursor-pointer disabled:opacity-50"
            >
              {loginBusy ? t('安全校验中...', 'Authenticating...') : t('进入 Ops 控制台', 'Sign In to Ops Console')}
            </button>
          </form>

          <div className="pt-2 border-t border-slate-800 flex items-center justify-between text-[11px] text-slate-500">
            <span>HttpOnly · SameSite=Strict · Audit Logged</span>
            <span>noindex</span>
          </div>
        </div>
      </div>
    );
  }

  // ==================== Non-SuperAdmin Rejection Gate ====================
  if (!isSuperAdmin) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl border border-rose-500/35 bg-slate-900 p-7 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-rose-500/15 border border-rose-500/35 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6 text-rose-400" />
          </div>
          <h2 className="text-base font-bold text-white">
            {t('访问被拒绝 · 需要平台超级管理员权限', 'Access Denied · Super-Admin Required')}
          </h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            {t(
              `当前登录账号 @${principal.username} 属于普通组织用户，无权访问独立 Ops 运维控制平面。请切换为平台超级管理员账号，或返回业务工作台。`,
              `Account @${principal.username} is not a platform super-admin and cannot access the Ops Console.`
            )}
          </p>
          <div className="flex items-center justify-center gap-3 pt-2">
            <button
              onClick={() => void handleLogout()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              {t('退出并切换账号', 'Sign Out')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const maxTrendVal = Math.max(
    1,
    ...(overview?.dailyTrends ?? []).map((d) => Math.max(d.newUsers, d.newWorkspaces))
  );

  // ==================== Main Ops Console Shell ====================
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-slate-950/90 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center shrink-0">
              <Shield className="w-4 h-4 text-white" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-white truncate">NebulaLoom Ops</span>
                {overview && (
                  <span className="hidden sm:inline-flex items-center rounded-md bg-slate-800 px-2 py-0.5 text-[10px] font-mono text-slate-300">
                    v{overview.server.version} · {overview.server.region}
                  </span>
                )}
              </div>
              <div className="text-[10px] text-emerald-400/90 truncate">
                {t('零正文越权控制平面 · 仅元数据与运维指标', 'Zero-Content Control Plane · Metadata & Ops Only')}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {overview?.zeroTrust.detected ? (
              <span
                className="hidden md:inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 border border-emerald-500/35 px-2.5 py-1 text-[11px] text-emerald-300"
                title={overview.zeroTrust.operatorEmail ?? undefined}
              >
                <Lock className="w-3 h-3" />
                Zero Trust
              </span>
            ) : (
              <button
                onClick={() => setTab('security')}
                className="hidden md:inline-flex items-center gap-1 rounded-lg bg-amber-500/10 border border-amber-500/30 px-2.5 py-1 text-[11px] text-amber-300 hover:bg-amber-500/20 cursor-pointer"
              >
                <AlertTriangle className="w-3 h-3" />
                {t('建议开启 Zero Trust', 'Enable Zero Trust')}
              </button>
            )}

            {overview?.server.publicDomain && (
              <a
                href={`https://${overview.server.publicDomain}`}
                target="_blank"
                rel="noopener noreferrer"
                className="hidden sm:inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 hover:text-white hover:border-slate-700"
              >
                <Globe className="w-3 h-3" />
                {overview.server.publicDomain} ↗
              </a>
            )}

            <button
              onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
              className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 hover:text-white cursor-pointer"
            >
              {lang === 'zh' ? 'EN' : '中文'}
            </button>

            <div className="hidden sm:flex items-center gap-1.5 rounded-lg bg-slate-900 border border-slate-800 px-2.5 py-1 text-[11px] text-slate-300">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              <span className="font-mono">@{principal.username}</span>
            </div>

            <button
              onClick={() => void handleLogout()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 hover:text-rose-300 hover:border-rose-500/40 cursor-pointer"
              title={t('退出登录', 'Sign Out')}
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{t('退出', 'Exit')}</span>
            </button>
          </div>
        </div>

        {/* Tab Ribbon */}
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex items-center gap-1 overflow-x-auto pb-2">
          {(
            [
              { id: 'overview', icon: Activity, label: t('总览与健康', 'Overview') },
              {
                id: 'workspaces',
                icon: Building2,
                label: t('组织租户', 'Workspaces'),
                badge: overview?.workspaces.total,
              },
              {
                id: 'users',
                icon: Users,
                label: t('账号与会话', 'Users & Sessions'),
                badge: overview?.users.total,
              },
              { id: 'security', icon: ShieldCheck, label: t('安全防刷与 Zero Trust', 'Security & Zero Trust') },
              { id: 'audit', icon: FileSearch, label: t('平台审计链', 'Audit Chain') },
            ] as Array<{ id: OpsTab; icon: typeof Activity; label: string; badge?: number }>
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-500/30'
                    : 'text-slate-400 hover:text-white hover:bg-slate-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
                {typeof item.badge === 'number' && (
                  <span
                    className={`rounded-full px-1.5 py-0.2 text-[10px] font-mono ${
                      active ? 'bg-white/20 text-white' : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        {toast && (
          <div
            className={`fixed bottom-5 right-5 z-50 rounded-xl border px-4 py-3 text-xs font-medium shadow-2xl flex items-center gap-2 ${
              toast.tone === 'ok'
                ? 'border-emerald-500/40 bg-slate-900 text-emerald-200'
                : 'border-rose-500/40 bg-slate-900 text-rose-200'
            }`}
          >
            {toast.tone === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-400" />
            )}
            <span>{toast.msg}</span>
          </div>
        )}

        {needsZeroTrustReload && (
          <div className="rounded-xl border border-amber-500/45 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-amber-400 shrink-0" />
              <span>
                {t(
                  'Cloudflare Zero Trust 边缘认证刚开启或已过期，接口请求已被边缘重定向拦截。请刷新页面完成邮箱一次性验证码校验即可恢复。',
                  'Cloudflare Zero Trust edge session expired or was just enabled. Reload this page to complete edge verification.'
                )}
              </span>
            </div>
            <button
              onClick={() => window.location.reload()}
              className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400 cursor-pointer shrink-0"
            >
              {t('立即刷新并验证', 'Reload & Verify')}
            </button>
          </div>
        )}

        {overviewError && !needsZeroTrustReload && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200 flex items-center justify-between gap-2">
            <span>{overviewError}</span>
            <button
              onClick={() => void loadOverview()}
              className="rounded-lg bg-rose-500/20 px-2.5 py-1 hover:bg-rose-500/30 cursor-pointer"
            >
              {t('重试', 'Retry')}
            </button>
          </div>
        )}

        {/* ==================== TAB 1: OVERVIEW ==================== */}
        {tab === 'overview' && overview && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-slate-200">
                  <Server className="w-3.5 h-3.5 text-indigo-400" />
                  {overview.server.instanceId}
                </span>
                <span className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1">
                  {t('模式：', 'Mode: ')}
                  <span className="text-slate-200 font-mono">{overview.server.deploymentMode}</span>
                </span>
                <span className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1">
                  {t('运行时长：', 'Uptime: ')}
                  <span className="text-slate-200">{formatUptime(overview.server.uptimeSec, lang)}</span>
                </span>
                <span className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1">
                  WS: <span className="text-emerald-300 font-mono">{overview.server.wsConnections}</span>
                </span>
              </div>
              <button
                onClick={() => void loadOverview()}
                disabled={loadingOverview}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 hover:text-white hover:border-slate-700 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingOverview ? 'animate-spin' : ''}`} />
                {t('刷新指标', 'Refresh')}
              </button>
            </div>

            {/* 4 KPI Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-2">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>{t('组织空间租户', 'Tenant Workspaces')}</span>
                  <Building2 className="w-4 h-4 text-indigo-400" />
                </div>
                <div className="text-2xl font-bold text-white font-mono">
                  {overview.workspaces.total}
                </div>
                <div className="flex flex-wrap gap-2 text-[11px] text-slate-400">
                  <span className="text-emerald-400">
                    {t('活跃', 'Active')} {overview.workspaces.active}
                  </span>
                  {overview.workspaces.suspended > 0 && (
                    <span className="text-rose-400">
                      {t('冻结', 'Suspended')} {overview.workspaces.suspended}
                    </span>
                  )}
                  <span>
                    +7d: <strong className="text-slate-200">{overview.workspaces.new7d}</strong>
                  </span>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-2">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>{t('注册账号与活跃', 'Users & Activity')}</span>
                  <Users className="w-4 h-4 text-cyan-400" />
                </div>
                <div className="text-2xl font-bold text-white font-mono">
                  {overview.users.total}
                </div>
                <div className="flex flex-wrap gap-2 text-[11px] text-slate-400">
                  <span className="text-cyan-300">
                    DAU/WAU: {overview.users.active24h}/{overview.users.active7d}
                  </span>
                  <span>
                    {t('在线会话', 'Sessions')}:{' '}
                    <strong className="text-slate-200">{overview.users.activeSessions}</strong>
                  </span>
                </div>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-2">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>{t('对象存储总量', 'Object Storage')}</span>
                  <HardDrive className="w-4 h-4 text-violet-400" />
                </div>
                <div className="text-2xl font-bold text-white font-mono">
                  {formatBytes(overview.storage.totalBytes)}
                </div>
                <div className="flex flex-wrap gap-2 text-[11px] text-slate-400">
                  <span>
                    {overview.storage.totalFiles} {t('个文件', 'files')}
                  </span>
                  <span className="font-mono text-violet-300">{overview.storage.driver}</span>
                  {overview.storage.defaultWorkspaceLimitMb > 0 && (
                    <span>
                      {t('默认限额', 'Quota')}: {overview.storage.defaultWorkspaceLimitMb}MB
                    </span>
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-2">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>{t('安全与审计链', 'Security & Audit')}</span>
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                </div>
                <div className="text-2xl font-bold text-white font-mono">
                  {overview.security.auditChainValid
                    ? t('完整', 'VALID')
                    : t('异常', 'BROKEN')}
                </div>
                <div className="flex flex-wrap gap-2 text-[11px] text-slate-400">
                  <span
                    className={
                      overview.security.turnstileEnabled ? 'text-emerald-400' : 'text-amber-400'
                    }
                  >
                    Turnstile: {overview.security.turnstileEnabled ? 'ON' : 'OFF'}
                  </span>
                  <span>
                    24h {t('拦截', 'Blocked')}:{' '}
                    <strong className="text-slate-200">
                      {overview.security.recentBlockedLogins24h}
                    </strong>
                  </span>
                </div>
              </div>
            </div>

            {/* 7-Day Growth & Infrastructure Drivers */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              {/* 7-Day Trend Bar Chart */}
              <div className="lg:col-span-2 rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-white">
                      {t('近 7 日新增趋势（UTC）', '7-Day Growth Trend (UTC)')}
                    </h3>
                    <p className="text-xs text-slate-400">
                      {t('每日新增注册账号与新建组织空间数', 'Daily new user signups and tenant workspaces')}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 text-[11px]">
                    <span className="inline-flex items-center gap-1.5 text-slate-300">
                      <span className="w-2.5 h-2.5 rounded-sm bg-indigo-500" />
                      {t('新用户', 'Users')}
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-slate-300">
                      <span className="w-2.5 h-2.5 rounded-sm bg-emerald-400" />
                      {t('新组织', 'Workspaces')}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-7 gap-2 h-40 items-end pt-4">
                  {overview.dailyTrends.map((day) => {
                    const uPct = Math.max(4, Math.round((day.newUsers / maxTrendVal) * 100));
                    const wPct = Math.max(4, Math.round((day.newWorkspaces / maxTrendVal) * 100));
                    return (
                      <div key={day.date} className="flex flex-col items-center gap-2 h-full justify-end">
                        <div className="w-full flex items-end justify-center gap-1.5 h-28">
                          <div
                            className="w-4 rounded-t bg-indigo-500/85 transition-all"
                            style={{ height: `${day.newUsers > 0 ? uPct : 4}%` }}
                            title={`${day.date} ${t('新用户', 'Users')}: ${day.newUsers}`}
                          />
                          <div
                            className="w-4 rounded-t bg-emerald-400/85 transition-all"
                            style={{ height: `${day.newWorkspaces > 0 ? wPct : 4}%` }}
                            title={`${day.date} ${t('新组织', 'Workspaces')}: ${day.newWorkspaces}`}
                          />
                        </div>
                        <div className="text-[10px] font-mono text-slate-400">
                          {day.date.slice(5)}
                        </div>
                        <div className="text-[10px] font-mono text-slate-500">
                          {day.newUsers}/{day.newWorkspaces}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Infrastructure Health & Drivers */}
              <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
                <div className="flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-indigo-400" />
                  <h3 className="text-sm font-semibold text-white">
                    {t('基础设施运行态', 'Runtime Infrastructure')}
                  </h3>
                </div>
                <div className="space-y-2.5 text-xs">
                  <div className="flex items-center justify-between py-1.5 border-b border-slate-800/80">
                    <span className="text-slate-400 flex items-center gap-1.5">
                      <Database className="w-3.5 h-3.5" /> DB Driver
                    </span>
                    <span className="font-mono text-emerald-300">{overview.server.drivers.db}</span>
                  </div>
                  <div className="flex items-center justify-between py-1.5 border-b border-slate-800/80">
                    <span className="text-slate-400">EventBus / Ephemeral</span>
                    <span className="font-mono text-cyan-300">
                      {overview.server.drivers.eventBus} / {overview.server.drivers.ephemeral}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1.5 border-b border-slate-800/80">
                    <span className="text-slate-400">Storage Backend</span>
                    <span className="font-mono text-violet-300">
                      {overview.server.drivers.storage}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1.5 border-b border-slate-800/80">
                    <span className="text-slate-400">{t('进程内存 (RSS / Heap)', 'Memory (RSS / Heap)')}</span>
                    <span className="font-mono text-slate-200">
                      {overview.server.memory.rssMb} / {overview.server.memory.heapUsedMb} MB
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1.5 border-b border-slate-800/80">
                    <span className="text-slate-400">{t('插件状态', 'Plugins')}</span>
                    <span className="font-mono text-slate-200">
                      {overview.plugins.enabledCount}/{overview.plugins.totalRegistered}{' '}
                      {overview.plugins.erroredCount > 0 && (
                        <span className="text-rose-400">({overview.plugins.erroredCount} err)</span>
                      )}
                    </span>
                  </div>
                  <div className="flex items-center justify-between py-1.5">
                    <span className="text-slate-400">{t('24h 实时事件吞吐', '24h Realtime Events')}</span>
                    <span className="font-mono text-slate-200">
                      {overview.server.realtimeEvents24h.toLocaleString()}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Privacy Charter + Maintenance Actions */}
            <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/5 p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1 max-w-2xl">
                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                  <ShieldCheck className="w-4 h-4" />
                  {t('零正文越权隐私架构承诺（Zero-Content Isolation）', 'Zero-Content Privacy Isolation Architecture')}
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  {t(
                    '所有 /api/ops/* 接口在内核与 PostgreSQL 角色隔离层即严格限定为元数据与聚合统计，从代码层拒绝读取任何租户 IM 私聊/群聊、文档正文、审批单详情、邮件内容或附件二进制数据。',
                    'Every /api/ops/* endpoint is strictly confined to tenant metadata and aggregate counters at the kernel & PostgreSQL role layer — never reading messages, documents, emails, or file payloads.'
                  )}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => void handlePruneGuests()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-indigo-500/50 hover:text-white cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5 text-amber-400" />
                  {t(`清理过期游客 (${overview.users.guests})`, `Prune Stale Guests (${overview.users.guests})`)}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== TAB 2: WORKSPACES ==================== */}
        {tab === 'workspaces' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
                <div className="relative flex-1 max-w-sm">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={wsSearch}
                    onChange={(e) => setWsSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void loadWorkspaces();
                    }}
                    placeholder={t('搜索组织名称 / slug / ID / 创建者...', 'Search workspace name, slug, ID, owner...')}
                    className="w-full rounded-xl border border-slate-800 bg-slate-900 pl-8 pr-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <select
                  value={wsStatusFilter}
                  onChange={(e) =>
                    setWsStatusFilter(e.target.value as 'all' | 'active' | 'suspended' | 'archived')
                  }
                  className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-200"
                >
                  <option value="all">{t('全部状态', 'All Status')}</option>
                  <option value="active">{t('正常活跃', 'Active')}</option>
                  <option value="suspended">{t('已冻结', 'Suspended')}</option>
                  <option value="archived">{t('已归档', 'Archived')}</option>
                </select>
                <select
                  value={wsSort}
                  onChange={(e) =>
                    setWsSort(e.target.value as 'created_desc' | 'members_desc' | 'storage_desc')
                  }
                  className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-200"
                >
                  <option value="created_desc">{t('按创建时间', 'Newest First')}</option>
                  <option value="members_desc">{t('按成员数排序', 'Most Members')}</option>
                  <option value="storage_desc">{t('按存储用量排序', 'Most Storage')}</option>
                </select>
              </div>
              <button
                onClick={() => void loadWorkspaces()}
                disabled={loadingWs}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-300 hover:text-white cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingWs ? 'animate-spin' : ''}`} />
                {t('刷新', 'Refresh')} ({wsTotal})
              </button>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-[11px] uppercase text-slate-400 bg-slate-950/50">
                  <tr>
                    <th className="px-4 py-3">{t('组织与标识', 'Workspace')}</th>
                    <th className="px-4 py-3">{t('负责人', 'Owner')}</th>
                    <th className="px-4 py-3">{t('成员 / 配额', 'Members / Quota')}</th>
                    <th className="px-4 py-3">{t('存储 / 配额', 'Storage / Quota')}</th>
                    <th className="px-4 py-3">{t('状态', 'Status')}</th>
                    <th className="px-4 py-3">{t('创建时间', 'Created')}</th>
                    <th className="px-4 py-3 text-right">{t('运维操作', 'Actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {workspaces.map((w) => {
                    const memberPct =
                      w.effectiveMaxMembers > 0
                        ? Math.min(100, Math.round((w.memberCount / w.effectiveMaxMembers) * 100))
                        : 0;
                    const storageLimitBytes = w.effectiveMaxStorageMb * 1024 * 1024;
                    const storagePct =
                      storageLimitBytes > 0
                        ? Math.min(100, Math.round((w.storageUsedBytes / storageLimitBytes) * 100))
                        : 0;
                    const protectedWs = w.isDefaultWorkspace || w.isPublicLobby;
                    return (
                      <tr key={w.id} className="hover:bg-slate-800/35">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-white flex items-center gap-1.5">
                            <span>{w.name}</span>
                            {w.isDefaultWorkspace && (
                              <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] text-indigo-300">
                                SYSTEM
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500">
                            {w.slug} · {w.id}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="text-slate-200">
                            {w.ownerDisplayName || w.ownerUsername || w.ownerUserId}
                          </div>
                          {w.ownerUsername && (
                            <div className="text-[11px] font-mono text-slate-500">
                              @{w.ownerUsername}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 min-w-[130px]">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-mono text-slate-200">
                              {w.memberCount} / {w.effectiveMaxMembers || '∞'}
                            </span>
                            {w.maxMembersOverride && (
                              <span className="text-[10px] text-indigo-300">
                                {t('自定义', 'Custom')}
                              </span>
                            )}
                          </div>
                          {w.effectiveMaxMembers > 0 && (
                            <div className="mt-1 h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                              <div
                                className={`h-full rounded-full ${
                                  memberPct >= 90 ? 'bg-rose-500' : 'bg-indigo-500'
                                }`}
                                style={{ width: `${memberPct}%` }}
                              />
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 min-w-[150px]">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-mono text-slate-200">
                              {formatBytes(w.storageUsedBytes)} /{' '}
                              {w.effectiveMaxStorageMb ? `${w.effectiveMaxStorageMb} MB` : '∞'}
                            </span>
                            {w.maxStorageMbOverride && (
                              <span className="text-[10px] text-violet-300">
                                {t('自定义', 'Custom')}
                              </span>
                            )}
                          </div>
                          {storageLimitBytes > 0 && (
                            <div className="mt-1 h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                              <div
                                className={`h-full rounded-full ${
                                  storagePct >= 90 ? 'bg-rose-500' : 'bg-violet-500'
                                }`}
                                style={{ width: `${storagePct}%` }}
                              />
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${
                              w.status === 'active'
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : w.status === 'suspended'
                                  ? 'bg-rose-500/15 text-rose-300'
                                  : 'bg-slate-700/60 text-slate-300'
                            }`}
                          >
                            {w.status === 'active'
                              ? t('活跃', 'Active')
                              : w.status === 'suspended'
                                ? t('已冻结', 'Suspended')
                                : t('已归档', 'Archived')}
                          </span>
                          {w.suspendedReason && (
                            <div
                              className="text-[10px] text-rose-300/80 mt-0.5 max-w-[160px] truncate"
                              title={w.suspendedReason}
                            >
                              {w.suspendedReason}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-slate-400 font-mono text-[11px]">
                          {formatTime(w.createdAt, lang)}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              onClick={() => {
                                setQuotaModalWs(w);
                                setQuotaMaxMembers(
                                  w.maxMembersOverride ? String(w.maxMembersOverride) : ''
                                );
                                setQuotaMaxStorageMb(
                                  w.maxStorageMbOverride ? String(w.maxStorageMbOverride) : ''
                                );
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:border-indigo-500/50 cursor-pointer"
                            >
                              <SlidersHorizontal className="w-3 h-3" />
                              {t('配额', 'Quota')}
                            </button>
                            {!protectedWs && (
                              <button
                                onClick={() => {
                                  setStatusModalWs(w);
                                  setSuspendReason(w.suspendedReason || '');
                                }}
                                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] cursor-pointer ${
                                  w.status === 'active'
                                    ? 'border-rose-500/35 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20'
                                    : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                                }`}
                              >
                                {w.status === 'active' ? (
                                  <>
                                    <PauseCircle className="w-3 h-3" />
                                    {t('冻结', 'Suspend')}
                                  </>
                                ) : (
                                  <>
                                    <PlayCircle className="w-3 h-3" />
                                    {t('恢复', 'Restore')}
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                  {workspaces.length === 0 && !loadingWs && (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        {wsError ? (
                          <span className="text-rose-300">{wsError}</span>
                        ) : (
                          t('未找到匹配的组织空间', 'No matching workspaces found')
                        )}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ==================== TAB 3: USERS ==================== */}
        {tab === 'users' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
                <div className="relative flex-1 max-w-sm">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void loadUsers();
                    }}
                    placeholder={t('搜索用户名 / 昵称 / 邮箱 / ID...', 'Search username, display name, email...')}
                    className="w-full rounded-xl border border-slate-800 bg-slate-900 pl-8 pr-3 py-2 text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <select
                  value={userTypeFilter}
                  onChange={(e) =>
                    setUserTypeFilter(e.target.value as 'all' | 'regular' | 'guest' | 'admin')
                  }
                  className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-200"
                >
                  <option value="all">{t('全部类型', 'All Types')}</option>
                  <option value="regular">{t('正式注册账号', 'Regular Users')}</option>
                  <option value="guest">{t('体验游客', 'Guests')}</option>
                  <option value="admin">{t('平台超管', 'Super-Admins')}</option>
                </select>
                <select
                  value={userStatusFilter}
                  onChange={(e) =>
                    setUserStatusFilter(e.target.value as 'all' | 'active' | 'disabled')
                  }
                  className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-200"
                >
                  <option value="all">{t('全部状态', 'All Status')}</option>
                  <option value="active">{t('正常', 'Active')}</option>
                  <option value="disabled">{t('已停用', 'Disabled')}</option>
                </select>
              </div>
              <button
                onClick={() => void loadUsers()}
                disabled={loadingUsers}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-300 hover:text-white cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingUsers ? 'animate-spin' : ''}`} />
                {t('刷新', 'Refresh')} ({usersTotal})
              </button>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-[11px] uppercase text-slate-400 bg-slate-950/50">
                  <tr>
                    <th className="px-4 py-3">{t('账号信息', 'Account')}</th>
                    <th className="px-4 py-3">{t('类型', 'Type')}</th>
                    <th className="px-4 py-3">{t('组织数', 'Workspaces')}</th>
                    <th className="px-4 py-3">{t('活跃会话', 'Sessions')}</th>
                    <th className="px-4 py-3">{t('最近登录', 'Last Login')}</th>
                    <th className="px-4 py-3">{t('状态', 'Status')}</th>
                    <th className="px-4 py-3 text-right">{t('操作', 'Actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {users.map((u) => {
                    const isSelf = u.id === principal.id;
                    const busy = busyUserId === u.id;
                    return (
                      <tr key={u.id} className="hover:bg-slate-800/35">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-white flex items-center gap-1.5">
                            <span>{u.displayName}</span>
                            {isSelf && (
                              <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] text-indigo-300">
                                {t('当前账号', 'You')}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500">
                            @{u.username}
                            {u.email ? ` · ${u.email}` : ''}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          {u.isServerAdmin ? (
                            <span className="rounded-full bg-indigo-500/15 border border-indigo-500/35 px-2 py-0.5 text-[10px] text-indigo-300">
                              Super-Admin
                            </span>
                          ) : u.isGuest ? (
                            <span className="rounded-full bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 text-[10px] text-amber-300">
                              Guest
                            </span>
                          ) : (
                            <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300">
                              Member
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-200">{u.workspaceCount}</td>
                        <td className="px-4 py-3 font-mono text-slate-200">
                          {u.activeSessionCount}
                        </td>
                        <td className="px-4 py-3 font-mono text-[11px] text-slate-400">
                          {formatTime(u.lastLoginAt, lang)}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${
                              u.status === 'active'
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-rose-500/15 text-rose-300'
                            }`}
                          >
                            {u.status === 'active' ? t('正常', 'Active') : t('已停用', 'Disabled')}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {!isSelf && (
                            <div className="inline-flex items-center gap-1.5">
                              {u.activeSessionCount > 0 && (
                                <button
                                  onClick={() => void handleRevokeSessions(u)}
                                  disabled={busy}
                                  className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:border-amber-500/50 cursor-pointer disabled:opacity-50"
                                >
                                  {t('踢下线', 'Revoke')}
                                </button>
                              )}
                              <button
                                onClick={() => void handleToggleUserStatus(u)}
                                disabled={busy}
                                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] cursor-pointer disabled:opacity-50 ${
                                  u.status === 'active'
                                    ? 'border-rose-500/35 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20'
                                    : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                                }`}
                              >
                                {u.status === 'active' ? (
                                  <>
                                    <UserX className="w-3 h-3" />
                                    {t('停用', 'Disable')}
                                  </>
                                ) : (
                                  <>
                                    <UserCheck className="w-3 h-3" />
                                    {t('恢复', 'Enable')}
                                  </>
                                )}
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {users.length === 0 && !loadingUsers && (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500">
                        {usersError ? (
                          <span className="text-rose-300">{usersError}</span>
                        ) : (
                          t('未找到匹配的用户账号', 'No matching users found')
                        )}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ==================== TAB 4: SECURITY & ZERO TRUST ==================== */}
        {tab === 'security' && (
          <OpsSecurityTab
            lang={lang}
            overview={overview}
            onToast={showToast}
            onRefreshOverview={() => void loadOverview()}
          />
        )}

        {/* ==================== TAB 5: AUDIT CHAIN ==================== */}
        {tab === 'audit' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium ${
                    auditChain.valid
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                      : 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                  }`}
                >
                  {auditChain.valid ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5" />
                  )}
                  {auditChain.valid
                    ? t('SHA-256 防篡改审计链校验通过', 'SHA-256 Hash Chain Verified')
                    : auditChain.reason || t('审计链校验异常', 'Chain Integrity Broken')}
                </span>
                <select
                  value={auditActionPrefix}
                  onChange={(e) => setAuditActionPrefix(e.target.value)}
                  className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-200"
                >
                  <option value="">{t('全部事件分类', 'All Categories')}</option>
                  <option value="ops.">{t('平台运维 (ops.*)', 'Platform Ops (ops.*)')}</option>
                  <option value="auth.">{t('登录与认证 (auth.*)', 'Auth & Security (auth.*)')}</option>
                  <option value="workspace.">{t('组织变更 (workspace.*)', 'Workspaces (workspace.*)')}</option>
                </select>
                <select
                  value={auditDecision}
                  onChange={(e) => setAuditDecision(e.target.value as 'all' | 'allow' | 'deny')}
                  className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-200"
                >
                  <option value="all">{t('全部结果', 'All Decisions')}</option>
                  <option value="allow">{t('放行 (allow)', 'Allow')}</option>
                  <option value="deny">{t('拦截 (deny)', 'Deny')}</option>
                </select>
              </div>
              <button
                onClick={() => void loadAudit()}
                disabled={loadingAudit}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 hover:text-white cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingAudit ? 'animate-spin' : ''}`} />
                {t('刷新', 'Refresh')} ({auditTotal})
              </button>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-[11px] uppercase text-slate-400 bg-slate-950/50">
                  <tr>
                    <th className="px-4 py-3">{t('时间', 'Time')}</th>
                    <th className="px-4 py-3">{t('事件动作', 'Action')}</th>
                    <th className="px-4 py-3">{t('执行者 / 域', 'Actor / Scope')}</th>
                    <th className="px-4 py-3">{t('结果', 'Decision')}</th>
                    <th className="px-4 py-3">{t('脱敏元数据', 'Sanitized Metadata')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {auditEntries.map((entry) => (
                    <tr key={entry.id} className="hover:bg-slate-800/35">
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                        {formatTime(entry.timestamp, lang)}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-200 whitespace-nowrap">
                        {entry.action}
                        {entry.resource && (
                          <div className="text-[10px] text-slate-500">{entry.resource}</div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-slate-300">
                        <div>{entry.actorId}</div>
                        <div className="text-[10px] text-slate-500">{entry.workspaceId}</div>
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            entry.decision === 'allow'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-rose-500/15 text-rose-300'
                          }`}
                        >
                          {entry.decision}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[10px] text-slate-400 max-w-md truncate">
                        {entry.reason ? `${entry.reason} · ` : ''}
                        {entry.metadata ? JSON.stringify(entry.metadata) : '—'}
                      </td>
                    </tr>
                  ))}
                  {auditEntries.length === 0 && !loadingAudit && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                        {t('暂无匹配的审计记录', 'No matching audit entries')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </main>

      {/* ==================== MODAL: WORKSPACE QUOTA ==================== */}
      {quotaModalWs && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">
                {t(`调整组织配额 · ${quotaModalWs.name}`, `Adjust Quota · ${quotaModalWs.name}`)}
              </h3>
              <button
                onClick={() => setQuotaModalWs(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-400">
              {t(
                '留空或填 0 表示恢复使用全局默认配额；设置正整数后立即对该组织生效。',
                'Leave blank or 0 to inherit global default. Positive integers take effect immediately.'
              )}
            </p>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-300 mb-1">
                  {t('最大成员数上限', 'Max Active Members')}
                </label>
                <input
                  type="number"
                  min={0}
                  max={100000}
                  value={quotaMaxMembers}
                  onChange={(e) => setQuotaMaxMembers(e.target.value)}
                  placeholder={t(
                    `全局默认：${overview?.defaults.maxWorkspaceMembers || '不限'}`,
                    `Global default: ${overview?.defaults.maxWorkspaceMembers || 'Unlimited'}`
                  )}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-slate-300 mb-1">
                  {t('最大对象存储配额（MB）', 'Max Object Storage (MB)')}
                </label>
                <input
                  type="number"
                  min={0}
                  max={1048576}
                  value={quotaMaxStorageMb}
                  onChange={(e) => setQuotaMaxStorageMb(e.target.value)}
                  placeholder={t(
                    `全局默认：${overview?.storage.defaultWorkspaceLimitMb || '不限'} MB`,
                    `Global default: ${overview?.storage.defaultWorkspaceLimitMb || 'Unlimited'} MB`
                  )}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setQuotaModalWs(null)}
                className="rounded-xl border border-slate-700 px-3.5 py-2 text-xs text-slate-300 hover:text-white cursor-pointer"
              >
                {t('取消', 'Cancel')}
              </button>
              <button
                onClick={() => void handleSaveQuota()}
                disabled={modalBusy}
                className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 cursor-pointer disabled:opacity-50"
              >
                {modalBusy ? t('保存中...', 'Saving...') : t('保存配额', 'Save Quota')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: SUSPEND / RESTORE WORKSPACE ==================== */}
      {statusModalWs && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">
                {statusModalWs.status === 'active'
                  ? t(`冻结组织空间 · ${statusModalWs.name}`, `Suspend Workspace · ${statusModalWs.name}`)
                  : t(`恢复组织空间 · ${statusModalWs.name}`, `Restore Workspace · ${statusModalWs.name}`)}
              </h3>
              <button
                onClick={() => setStatusModalWs(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              {statusModalWs.status === 'active'
                ? t(
                    '冻结后，该组织内所有成员的实时连接将立即断开且无法再访问该组织数据（数据不会删除，可随时解冻恢复）。操作会写入不可篡改审计链。',
                    'Suspending immediately disconnects active WebSockets and blocks access to this workspace (data is preserved and restorable). Action is audit-logged.'
                  )
                : t(
                    '恢复后，该组织成员即可重新登录并使用组织内所有协作功能。',
                    'Restoring immediately allows workspace members to resume access.'
                  )}
            </p>
            {statusModalWs.status === 'active' && (
              <div className="text-xs">
                <label className="block text-slate-300 mb-1">
                  {t('冻结原因（写入审计链）', 'Suspension Reason (Audit Logged)')}
                </label>
                <input
                  type="text"
                  value={suspendReason}
                  onChange={(e) => setSuspendReason(e.target.value)}
                  placeholder={t('例如：滥用存储资源 / 涉嫌垃圾群发', 'e.g. Storage abuse / spam activity')}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 focus:border-rose-500 focus:outline-none"
                />
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setStatusModalWs(null)}
                className="rounded-xl border border-slate-700 px-3.5 py-2 text-xs text-slate-300 hover:text-white cursor-pointer"
              >
                {t('取消', 'Cancel')}
              </button>
              <button
                onClick={() => void handleToggleWorkspaceStatus()}
                disabled={modalBusy}
                className={`rounded-xl px-4 py-2 text-xs font-semibold text-white cursor-pointer disabled:opacity-50 ${
                  statusModalWs.status === 'active'
                    ? 'bg-rose-600 hover:bg-rose-500'
                    : 'bg-emerald-600 hover:bg-emerald-500'
                }`}
              >
                {modalBusy
                  ? t('处理中...', 'Applying...')
                  : statusModalWs.status === 'active'
                    ? t('确认立即冻结', 'Confirm Suspend')
                    : t('确认恢复', 'Confirm Restore')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
