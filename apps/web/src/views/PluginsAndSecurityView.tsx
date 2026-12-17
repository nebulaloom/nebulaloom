import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  CloudDownload,
  Database,
  Download,
  FileJson,
  Globe,
  KeyRound,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  apiRequest,
  buildAuthHeaders,
  resolveApiUrl,
  type BootstrapData,
  type InstalledPlugin,
} from '../api';
import { useI18n } from '../i18n';
import { TurnstileWidget } from '../components/TurnstileWidget';
import { EnterpriseGovernancePanel } from '../components/EnterpriseGovernancePanel';

interface RemoteHubPlugin {
  id: string;
  name: string;
  description: string;
  visibility: 'public-free' | 'commercial' | 'private';
  publisherName: string;
  latestVersion: string;
  priceCents: number;
  currency: string;
  downloads: number;
  securityScore: number;
  registryId?: string;
  registryName?: string;
  minCoreVersion?: string;
}

interface RegistryItem {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  priority: number;
  connected?: boolean;
}

interface PermissionDiffSummary {
  addedPermissions: string[];
  removedPermissions: string[];
  addedHosts: string[];
  removedHosts: string[];
  requiresReconsent: boolean;
}

interface AvailableUpdate {
  pluginId: string;
  pluginName: string;
  currentVersion: string;
  availableVersion: string;
  registryId: string;
  registryName: string;
  minCoreVersion: string;
  releaseNotes: string;
  permissionDiff: PermissionDiffSummary;
  requiresPermissionApproval: boolean;
}

interface AuditEntry {
  id: string;
  timestamp: string;
  actorId: string;
  pluginId?: string;
  action: string;
  resource?: string;
  decision: string;
  reason?: string;
  hash: string;
}

export function PluginsAndSecurityView({
  bootstrap,
  initialTab,
  onRefresh,
  onNavigate,
  onToast,
}: {
  bootstrap: BootstrapData;
  initialTab?: string;
  onRefresh: () => void;
  onNavigate?: (route: string) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l } = useI18n();
  const isServerAdmin = bootstrap.principal?.isServerAdmin !== false;
  const isWorkspaceAdmin = Boolean(
    isServerAdmin ||
      bootstrap.principal?.roles?.includes('owner') ||
      bootstrap.principal?.roles?.includes('admin') ||
      bootstrap.principal?.permissions?.includes('*')
  );
  const resolveInitialTab = (t?: string): 'plugins' | 'hub' | 'security' | 'enterprise' => {
    if (t === 'enterprise' && isWorkspaceAdmin) return 'enterprise';
    if (t === 'hub' || t === 'security' || t === 'plugins') return t;
    return 'plugins';
  };
  const [tab, setTab] = useState<'plugins' | 'hub' | 'security' | 'enterprise'>(() =>
    resolveInitialTab(initialTab)
  );
  useEffect(() => {
    if (initialTab) {
      setTab(resolveInitialTab(initialTab));
    }
  }, [initialTab, isWorkspaceAdmin]);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [auditScope, setAuditScope] = useState<'global' | 'sandbox'>('global');
  const [chainValid, setChainValid] = useState<{ valid: boolean; reason?: string }>({ valid: true });
  const [egressUrl, setEgressUrl] = useState('http://169.254.169.254/latest/meta-data');
  const [egressRes, setEgressRes] = useState<{ allowed: boolean; reason: string } | null>(null);
  const [busyPluginId, setBusyPluginId] = useState<string | null>(null);

  // Cross-Site Federation configuration state (Server Admin only)
  const [fedConfig, setFedConfig] = useState<{
    publicDomain: string;
    instanceFingerprint: string;
    federationEnabled: boolean;
    allowlistDomains: string[];
    denylistDomains: string[];
  } | null>(null);
  const [fedOutboxSummary, setFedOutboxSummary] = useState<{
    pending: number;
    delivered: number;
    dead: number;
  }>({ pending: 0, delivered: 0, dead: 0 });
  const [fedDomainInput, setFedDomainInput] = useState('');
  const [fedAllowInput, setFedAllowInput] = useState('');
  const [fedDenyInput, setFedDenyInput] = useState('');
  const [fedSaving, setFedSaving] = useState(false);
  const [fedFlushing, setFedFlushing] = useState(false);

  // Auth Brute-Force & Optional Cloudflare Turnstile Config (Server Admin only)
  const [authProtConfig, setAuthProtConfig] = useState<{
    turnstileEnabled: boolean;
    turnstileConfigured: boolean;
    turnstileSiteKey: string;
    hasTurnstileSecret: boolean;
    turnstileSecretMasked: string | null;
    turnstileLoginMode: 'adaptive' | 'always';
    turnstileAdaptiveThreshold: number;
    turnstileAllowNativeFallback: boolean;
    loginRateLimitPerMin: number;
    loginMaxFailures: number;
    loginLockMinutes: number;
    forceDisabledByEnv: boolean;
    source: 'vault' | 'env' | 'default';
    updatedAt: string | null;
    updatedBy: string | null;
  } | null>(null);
  const [apSiteKey, setApSiteKey] = useState('');
  const [apSecretKey, setApSecretKey] = useState('');
  const [apLoginMode, setApLoginMode] = useState<'adaptive' | 'always'>('adaptive');
  const [apThreshold, setApThreshold] = useState(3);
  const [apNativeFallback, setApNativeFallback] = useState(true);
  const [apRateLimit, setApRateLimit] = useState(15);
  const [apMaxFailures, setApMaxFailures] = useState(5);
  const [apLockMinutes, setApLockMinutes] = useState(10);
  const [apSaving, setApSaving] = useState(false);
  const [apTesting, setApTesting] = useState(false);
  const [apShowLiveWidget, setApShowLiveWidget] = useState(false);
  const [apTestToken, setApTestToken] = useState('');
  const [apTestResetKey, setApTestResetKey] = useState(0);
  const [apTestResult, setApTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Live Hub Federation state
  const [hubUrl, setHubUrl] = useState('https://hub.nebulaloom.com');
  const [hubApiToken, setHubApiToken] = useState('');
  const [hubOrgToken, setHubOrgToken] = useState('');
  const [hubConnected, setHubConnected] = useState(false);
  const [hubRegistries, setHubRegistries] = useState<RegistryItem[]>([]);
  const [hubPlugins, setHubPlugins] = useState<RemoteHubPlugin[]>([]);
  const [availableUpdates, setAvailableUpdates] = useState<AvailableUpdate[]>([]);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [hubBusy, setHubBusy] = useState(false);
  const [licenseInputs, setLicenseInputs] = useState<Record<string, string>>({});

  // Secondary private registry quick-add
  const [newRegId, setNewRegId] = useState('');
  const [newRegName, setNewRegName] = useState('');
  const [newRegUrl, setNewRegUrl] = useState('');
  const [newRegOrgToken, setNewRegOrgToken] = useState('');

  // Permission Diff Approval Modal (RFC-005)
  const [pendingDiffApproval, setPendingDiffApproval] = useState<{
    pluginId: string;
    pluginName: string;
    fromVersion: string | null;
    toVersion: string;
    registryId?: string;
    licenseToken?: string;
    permissionDiff: PermissionDiffSummary;
  } | null>(null);

  // Lockfile import ref
  const lockfileInputRef = useRef<HTMLInputElement | null>(null);
  const [syncingLockfile, setSyncingLockfile] = useState(false);

  // Local plugin bundle upload (.js / .mjs)
  const bundleInputRef = useRef<HTMLInputElement | null>(null);
  const [importingBundle, setImportingBundle] = useState(false);
  const [importError, setImportError] = useState<{
    message: string;
    findings?: Array<{ severity: string; ruleId?: string; message: string }>;
  } | null>(null);

  const handleImportLocalBundle = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportingBundle(true);
    setImportError(null);
    try {
      const sourceCode = await file.text();
      const res = await fetch(resolveApiUrl('/api/plugins/import-bundle'), {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          filename: file.name,
          sourceCode,
          autoEnable: true,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        plugin?: InstalledPlugin;
        scanReport?: {
          score: number;
          findings?: Array<{ severity: string; ruleId?: string; message: string }>;
        };
      };
      if (!res.ok) {
        setImportError({
          message: json.error || l(`导入失败 (HTTP ${res.status})`, `Import failed (HTTP ${res.status})`),
          findings: json.scanReport?.findings,
        });
        onToast(json.error || l('本地插件包导入失败', 'Failed to import local plugin bundle'), 'error');
        return;
      }
      onRefresh();
      onToast(
        l(
          `已通过安全扫描（${json.scanReport?.score ?? 100}/100）并成功安装插件「${json.plugin?.manifest.name ?? file.name}」`,
          `Security scan passed (${json.scanReport?.score ?? 100}/100) and installed "${json.plugin?.manifest.name ?? file.name}"`
        )
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setImportError({ message: msg });
      onToast(msg, 'error');
    } finally {
      setImportingBundle(false);
    }
  };

  const loadHub = async () => {
    try {
      const cfg = await apiRequest<{
        config: { hubUrl: string; connected: boolean; registries?: RegistryItem[] };
      }>('/api/hub/config');
      setHubUrl(cfg.config.hubUrl);
      setHubConnected(cfg.config.connected);
      setHubRegistries(cfg.config.registries ?? []);
      const cat = await apiRequest<{ plugins: RemoteHubPlugin[] }>('/api/hub/catalog');
      setHubPlugins(cat.plugins);
    } catch {
      // Hub server may not be started yet
    }
  };

  const handleCheckUpdates = async () => {
    if (!isServerAdmin) return;
    setCheckingUpdates(true);
    try {
      const res = await apiRequest<{ updates: AvailableUpdate[]; registriesChecked: string[] }>(
        '/api/hub/updates'
      );
      setAvailableUpdates(res.updates ?? []);
      onToast(
        res.updates.length > 0
          ? l(`发现 ${res.updates.length} 个兼容插件可升级`, `Found ${res.updates.length} compatible plugin update(s)`)
          : l('所有已安装插件均已是当前核心兼容的最新版本', 'All installed plugins are up to date')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('检查更新失败', 'Update check failed'), 'error');
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleAddRegistry = async () => {
    if (!newRegId.trim() || !newRegUrl.trim()) return;
    setHubBusy(true);
    try {
      const res = await apiRequest<{ config: { registries?: RegistryItem[] } }>('/api/hub/registries', {
        method: 'POST',
        body: {
          id: newRegId.trim(),
          name: newRegName.trim() || newRegId.trim(),
          url: newRegUrl.trim(),
          orgAccessToken: newRegOrgToken.trim() || undefined,
        },
      });
      setHubRegistries(res.config.registries ?? []);
      setNewRegId('');
      setNewRegName('');
      setNewRegUrl('');
      setNewRegOrgToken('');
      await loadHub();
      onToast(l('已添加并同步企业/第三方插件源', 'Registry added and synced'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setHubBusy(false);
    }
  };

  const handleRemoveRegistry = async (registryId: string) => {
    setHubBusy(true);
    try {
      const res = await apiRequest<{ config: { registries?: RegistryItem[] } }>(
        `/api/hub/registries/${encodeURIComponent(registryId)}`,
        { method: 'DELETE' }
      );
      setHubRegistries(res.config.registries ?? []);
      await loadHub();
      onToast(l(`已移除插件源 ${registryId}`, `Removed registry ${registryId}`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setHubBusy(false);
    }
  };

  const handleUpgradePlugin = async (opts: {
    pluginId: string;
    pluginName: string;
    version?: string;
    registryId?: string;
    licenseToken?: string;
    approvePermissionDiff?: boolean;
  }) => {
    setBusyPluginId(opts.pluginId);
    try {
      const res = await apiRequest<{
        status: string;
        requiresPermissionApproval?: boolean;
        fromVersion?: string | null;
        toVersion?: string;
        permissionDiff?: PermissionDiffSummary;
      }>(`/api/plugins/${encodeURIComponent(opts.pluginId)}/upgrade`, {
        method: 'POST',
        body: {
          version: opts.version,
          registryId: opts.registryId,
          licenseToken: opts.licenseToken,
          approvePermissionDiff: Boolean(opts.approvePermissionDiff),
        },
      });
      if (res.requiresPermissionApproval && res.permissionDiff) {
        setPendingDiffApproval({
          pluginId: opts.pluginId,
          pluginName: opts.pluginName,
          fromVersion: res.fromVersion ?? null,
          toVersion: res.toVersion ?? opts.version ?? 'latest',
          registryId: opts.registryId,
          licenseToken: opts.licenseToken,
          permissionDiff: res.permissionDiff,
        });
        return;
      }
      setPendingDiffApproval(null);
      setAvailableUpdates((prev) => prev.filter((u) => u.pluginId !== opts.pluginId));
      onRefresh();
      onToast(
        l(
          `已原子升级「${opts.pluginName}」至 v${res.toVersion ?? opts.version ?? 'latest'}`,
          `Atomically upgraded "${opts.pluginName}" to v${res.toVersion ?? opts.version ?? 'latest'}`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleRollbackPlugin = async (p: InstalledPlugin) => {
    setBusyPluginId(p.manifest.id);
    try {
      const res = await apiRequest<{ restoredVersion: string }>(
        `/api/plugins/${encodeURIComponent(p.manifest.id)}/rollback`,
        { method: 'POST', body: {} }
      );
      onRefresh();
      onToast(
        l(
          `已将「${p.manifest.name}」一键回滚至历史版本 v${res.restoredVersion}`,
          `Rolled back "${p.manifest.name}" to v${res.restoredVersion}`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleExportLockfile = async () => {
    try {
      const res = await apiRequest<{ lockfile: unknown }>('/api/plugins/lockfile');
      const blob = new Blob([JSON.stringify(res.lockfile, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'nebulaloom-plugins.lock.json';
      a.click();
      URL.revokeObjectURL(url);
      onToast(l('已导出团队锁文件 nebulaloom-plugins.lock.json', 'Exported nebulaloom-plugins.lock.json'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleImportLockfile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setSyncingLockfile(true);
    try {
      const parsed = JSON.parse(await file.text());
      const res = await apiRequest<{
        applied: Array<{ id: string; version: string; action: string }>;
        skipped: Array<{ id: string }>;
        pendingApproval: Array<{ id: string; fromVersion: string | null; toVersion: string; permissionDiff: PermissionDiffSummary }>;
        errors: Array<{ id: string; error: string }>;
      }>('/api/plugins/sync-lockfile', {
        method: 'POST',
        body: { lockfile: parsed, approvePermissionDiff: false },
      });
      onRefresh();
      if (res.pendingApproval.length > 0) {
        const first = res.pendingApproval[0]!;
        setPendingDiffApproval({
          pluginId: first.id,
          pluginName: first.id,
          fromVersion: first.fromVersion,
          toVersion: first.toVersion,
          permissionDiff: first.permissionDiff,
        });
      }
      onToast(
        l(
          `锁文件同步完成：应用 ${res.applied.length} 项，跳过 ${res.skipped.length} 项${res.pendingApproval.length > 0 ? `，${res.pendingApproval.length} 项需权限确认` : ''}${res.errors.length > 0 ? `，${res.errors.length} 项失败` : ''}`,
          `Lockfile synced: ${res.applied.length} applied, ${res.skipped.length} skipped, ${res.pendingApproval.length} pending approval, ${res.errors.length} errors`
        ),
        res.errors.length > 0 ? 'error' : 'info'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSyncingLockfile(false);
    }
  };

  const handleSyncHub = async (e: React.FormEvent) => {
    e.preventDefault();
    setHubBusy(true);
    try {
      await apiRequest('/api/hub/config', {
        method: 'POST',
        body: {
          hubUrl,
          apiToken: hubApiToken || undefined,
          orgAccessToken: hubOrgToken || undefined,
        },
      });
      await loadHub();
      onToast(
        l(
          '已连接 NebulaLoom Hub 并拉取 Ed25519 信任公钥！',
          'Connected to NebulaLoom Hub and synced Ed25519 trust public key!'
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setHubBusy(false);
    }
  };

  const handleInstallFromHub = async (p: RemoteHubPlugin) => {
    setBusyPluginId(p.id);
    try {
      const licenseToken = licenseInputs[p.id]?.trim() || undefined;
      const res = await apiRequest<{
        status?: string;
        requiresPermissionApproval?: boolean;
        fromVersion?: string | null;
        toVersion?: string;
        permissionDiff?: PermissionDiffSummary;
      }>('/api/hub/install', {
        method: 'POST',
        body: {
          pluginId: p.id,
          registryId: p.registryId,
          licenseToken,
          autoEnable: p.visibility !== 'commercial' || Boolean(licenseToken),
        },
      });
      if (res.requiresPermissionApproval && res.permissionDiff) {
        setPendingDiffApproval({
          pluginId: p.id,
          pluginName: p.name,
          fromVersion: res.fromVersion ?? null,
          toVersion: res.toVersion ?? p.latestVersion,
          registryId: p.registryId,
          licenseToken,
          permissionDiff: res.permissionDiff,
        });
        return;
      }
      onRefresh();
      onToast(
        l(
          `已从 Hub 下载并完成 Ed25519 验签安装：${p.name}`,
          `Downloaded, Ed25519-verified, and installed from Hub: ${p.name}`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyPluginId(null);
    }
  };

  const loadAudit = async () => {
    try {
      const res = await apiRequest<{
        scope?: 'global' | 'sandbox';
        entries: AuditEntry[];
        chainVerification: { valid: boolean; reason?: string };
      }>('/api/security/audit?limit=50');
      setAuditLogs(res.entries);
      setChainValid(res.chainVerification);
      if (res.scope) setAuditScope(res.scope);
    } catch {
      // May not have audit permission under restricted roles
    }
  };

  const loadFederationConfig = async () => {
    if (!isServerAdmin) return;
    try {
      const res = await apiRequest<{
        identity: {
          publicDomain: string;
          instanceFingerprint: string;
          federationEnabled: boolean;
          allowlistDomains: string[];
          denylistDomains: string[];
        };
        outboxSummary: { pending: number; delivered: number; dead: number };
      }>('/api/federation/config');
      setFedConfig(res.identity);
      setFedDomainInput(res.identity.publicDomain || '');
      setFedAllowInput((res.identity.allowlistDomains ?? []).join(', '));
      setFedDenyInput((res.identity.denylistDomains ?? []).join(', '));
      setFedOutboxSummary(res.outboxSummary ?? { pending: 0, delivered: 0, dead: 0 });
    } catch {
      // ignore
    }
  };

  const handleSaveFederation = async (overrideEnabled?: boolean) => {
    if (!isServerAdmin || fedSaving) return;
    setFedSaving(true);
    try {
      const nextEnabled =
        overrideEnabled !== undefined ? overrideEnabled : Boolean(fedConfig?.federationEnabled);
      const parseDomains = (s: string) =>
        s
          .split(/[,\n]/)
          .map((x) => x.trim().toLowerCase())
          .filter(Boolean);
      const res = await apiRequest<{
        identity: {
          publicDomain: string;
          instanceFingerprint: string;
          federationEnabled: boolean;
          allowlistDomains: string[];
          denylistDomains: string[];
        };
        outboxSummary: { pending: number; delivered: number; dead: number };
      }>('/api/federation/config', {
        method: 'PUT',
        body: {
          publicDomain: fedDomainInput.trim().toLowerCase(),
          federationEnabled: nextEnabled,
          allowlistDomains: parseDomains(fedAllowInput),
          denylistDomains: parseDomains(fedDenyInput),
        },
      });
      setFedConfig(res.identity);
      setFedOutboxSummary(res.outboxSummary ?? { pending: 0, delivered: 0, dead: 0 });
      onToast(
        res.identity.federationEnabled
          ? l('已开启跨站点星云联邦（Ed25519 签名互联在线）', 'Cross-Site Federation enabled')
          : l('已关闭跨站点星云联邦（当前为纯单节点隔离模式）', 'Cross-Site Federation disabled')
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setFedSaving(false);
    }
  };

  const handleFlushFederationOutbox = async () => {
    if (!isServerAdmin || fedFlushing) return;
    setFedFlushing(true);
    try {
      const res = await apiRequest<{
        result: { attempted: number; delivered: number; pending: number; dead: number };
        summary: { pending: number; delivered: number; dead: number };
      }>('/api/federation/outbox/flush', { method: 'POST' });
      setFedOutboxSummary(res.summary);
      onToast(
        l(
          `已重试 ${res.result.attempted} 条跨站投递（成功 ${res.result.delivered}，待重试 ${res.result.pending}）`,
          `Retried ${res.result.attempted} deliveries (${res.result.delivered} delivered, ${res.result.pending} pending)`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setFedFlushing(false);
    }
  };

  const loadAuthProtectionConfig = async () => {
    if (!isServerAdmin) return;
    try {
      const res = await apiRequest<{
        config: NonNullable<typeof authProtConfig>;
      }>('/api/security/auth-protection');
      const cfg = res.config;
      setAuthProtConfig(cfg);
      setApSiteKey(cfg.turnstileSiteKey || '');
      setApSecretKey('');
      setApLoginMode(cfg.turnstileLoginMode || 'adaptive');
      setApThreshold(cfg.turnstileAdaptiveThreshold ?? 3);
      setApNativeFallback(cfg.turnstileAllowNativeFallback !== false);
      setApRateLimit(cfg.loginRateLimitPerMin ?? 15);
      setApMaxFailures(cfg.loginMaxFailures ?? 5);
      setApLockMinutes(cfg.loginLockMinutes ?? 10);
    } catch {
      // ignore
    }
  };

  const handleSaveAuthProtection = async (opts?: {
    overrideEnabled?: boolean;
    clearSecret?: boolean;
  }) => {
    if (!isServerAdmin || apSaving) return;
    setApSaving(true);
    try {
      const nextEnabled =
        opts?.overrideEnabled !== undefined
          ? opts.overrideEnabled
          : Boolean(authProtConfig?.turnstileEnabled);
      const res = await apiRequest<{
        config: NonNullable<typeof authProtConfig>;
      }>('/api/security/auth-protection', {
        method: 'PUT',
        body: {
          turnstileEnabled: nextEnabled,
          turnstileSiteKey: apSiteKey.trim(),
          ...(apSecretKey.trim() ? { turnstileSecretKey: apSecretKey.trim() } : {}),
          ...(opts?.clearSecret ? { clearTurnstileSecret: true } : {}),
          turnstileLoginMode: apLoginMode,
          turnstileAdaptiveThreshold: apThreshold,
          turnstileAllowNativeFallback: apNativeFallback,
          loginRateLimitPerMin: apRateLimit,
          loginMaxFailures: apMaxFailures,
          loginLockMinutes: apLockMinutes,
        },
      });
      setAuthProtConfig(res.config);
      setApSiteKey(res.config.turnstileSiteKey || '');
      setApSecretKey('');
      onRefresh();
      onToast(
        res.config.turnstileEnabled
          ? l(
              '登录防爆破与 Cloudflare Turnstile 防护已保存并即时生效（AES-256 Vault 加密托管）',
              'Auth protection & Cloudflare Turnstile saved and active immediately (Vault encrypted)'
            )
          : l(
              '登录安全防护策略已保存（Turnstile 当前关闭，仅启用本地离线防爆破）',
              'Auth protection saved (Turnstile off; local brute-force guard active)'
            )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setApSaving(false);
    }
  };

  const handleTestAuthProtection = async () => {
    if (!isServerAdmin || apTesting) return;
    setApTesting(true);
    setApTestResult(null);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>(
        '/api/security/auth-protection/test',
        {
          method: 'POST',
          body: {
            turnstileSiteKey: apSiteKey.trim() || undefined,
            turnstileSecretKey: apSecretKey.trim() || undefined,
            turnstileToken: apTestToken || undefined,
          },
        }
      );
      setApTestResult({ ok: Boolean(res.ok), message: res.message });
      if (apTestToken) {
        setApTestToken('');
        setApTestResetKey((k) => k + 1);
      }
    } catch (err) {
      setApTestResult({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setApTesting(false);
    }
  };

  useEffect(() => {
    if (tab === 'security') {
      void loadAudit();
      void loadFederationConfig();
      void loadAuthProtectionConfig();
    } else if (tab === 'hub') {
      void loadHub();
    }
  }, [tab]);

  const togglePlugin = async (p: InstalledPlugin, scope: 'server' | 'workspace' = isServerAdmin ? 'server' : 'workspace') => {
    setBusyPluginId(p.manifest.id);
    try {
      if (scope === 'workspace') {
        const currentlyOn = p.workspaceEnabled !== false && p.status === 'enabled';
        const endpoint = currentlyOn
          ? `/api/workspaces/plugins/${encodeURIComponent(p.manifest.id)}/disable`
          : `/api/workspaces/plugins/${encodeURIComponent(p.manifest.id)}/enable`;
        await apiRequest(endpoint, { method: 'POST', body: {} });
        onRefresh();
        onToast(
          currentlyOn
            ? l(
                `已在本组织停用「${p.manifest.name}」（不影响其他组织）`,
                `Disabled "${p.manifest.name}" for this workspace (other workspaces unaffected)`
              )
            : l(
                `已在本组织启用「${p.manifest.name}」`,
                `Enabled "${p.manifest.name}" for this workspace`
              )
        );
        return;
      }
      const nodeEnabled = (p.serverStatus ?? p.status) === 'enabled';
      const endpoint = nodeEnabled
        ? `/api/plugins/${encodeURIComponent(p.manifest.id)}/disable`
        : `/api/plugins/${encodeURIComponent(p.manifest.id)}/enable`;
      await apiRequest(endpoint, { method: 'POST', body: {} });
      onRefresh();
      onToast(
        nodeEnabled
          ? l(
              `插件「${p.manifest.name}」已停用并回收全部资源`,
              `Plugin "${p.manifest.name}" disabled and resources reclaimed`
            )
          : l(
              `插件「${p.manifest.name}」已启用并分配独立数据库 Schema`,
              `Plugin "${p.manifest.name}" enabled with isolated database schema`
            )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleQuarantine = async (p: InstalledPlugin) => {
    setBusyPluginId(p.manifest.id);
    try {
      const path =
        p.status === 'quarantined'
          ? `/api/plugins/${encodeURIComponent(p.manifest.id)}/unquarantine`
          : `/api/plugins/${encodeURIComponent(p.manifest.id)}/quarantine`;
      await apiRequest(path, {
        method: 'POST',
        body: { reason: l('管理员手动安全熔断隔离', 'Manually quarantined by administrator') },
      });
      onRefresh();
      onToast(
        p.status === 'quarantined'
          ? l('已解除安全隔离', 'Plugin unquarantined')
          : l(`已对 ${p.manifest.name} 执行一键安全熔断`, `Quarantined "${p.manifest.name}"`)
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleIssueDevLicense = async (p: InstalledPlugin) => {
    setBusyPluginId(p.manifest.id);
    try {
      await apiRequest(`/api/plugins/${encodeURIComponent(p.manifest.id)}/dev-issue-license`, {
        method: 'POST',
        body: { orgId: 'my-self-hosted-org', maxSeats: 200, days: 365 },
      });
      onRefresh();
      onToast(
        l(
          '已签发 Ed25519 离线商业许可证并通过本地验签，现在可以启用该插件！',
          'Issued & locally verified Ed25519 offline commercial license. You can now enable this plugin!'
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleExport = async (p: InstalledPlugin) => {
    try {
      const data = await apiRequest(`/api/plugins/${encodeURIComponent(p.manifest.id)}/export`);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${p.manifest.id}-export.json`;
      a.click();
      URL.revokeObjectURL(url);
      onToast(
        l(
          `已导出 ${p.manifest.id} 业务数据（零数据锁定承诺）`,
          `Exported business data for ${p.manifest.id} (zero lock-in guarantee)`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleTestEgress = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{ allowed: boolean; reason: string }>('/api/security/egress-test', {
        method: 'POST',
        body: { url: egressUrl, allowedHosts: ['api.deepseek.com', 'api.openai.com'] },
      });
      setEgressRes(res);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-5 overflow-y-auto h-full">
      <div className="flex flex-col xl:flex-row xl:items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg sm:text-xl font-bold text-white">
            {l('插件生态与七层安全中心', 'Plugin Ecosystem & 7-Layer Security Center')}
          </h2>
          <div className="text-xs text-slate-400 mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>
              {l('实例指纹：', 'Instance: ')}
              <span className="font-mono text-slate-300">{bootstrap.instanceFingerprint}</span>
            </span>
            <span className="text-slate-600">·</span>
            <span>
              {l('认证：', 'Auth: ')}
              <span className="text-indigo-300 font-medium">{bootstrap.authMode}</span>
            </span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1">
            <span className="text-[11px] text-slate-400 mr-1 whitespace-nowrap">
              {l('活跃能力：', 'Capabilities:')}
            </span>
            {bootstrap.capabilities.map((cap) => (
              <span
                key={cap}
                className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 whitespace-nowrap"
              >
                {cap}
              </span>
            ))}
          </div>
          <p className="text-[11px] text-amber-300/90 mt-2 leading-relaxed">
            {l(
              '授权协议：个人与非商用免费（PolyForm Noncommercial 1.0.0）· 企业商用授权请联系 contact@nebulascale.ai（SDK 为 MIT 开源）',
              'License: Free for personal/non-commercial use (PolyForm Noncommercial 1.0.0) · Commercial license: contact@nebulascale.ai (Plugin SDK is MIT)'
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onNavigate && (
            <button
              type="button"
              onClick={() => onNavigate('/studio')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-xs font-semibold text-white shadow cursor-pointer whitespace-nowrap"
            >
              ✨ {l('打开零代码插件工坊', 'Build Plugin (No-Code Studio)')}
            </button>
          )}
          <div className="flex flex-nowrap overflow-x-auto no-scrollbar rounded-lg bg-slate-900 border border-slate-800 p-1 max-w-full shrink-0">
          <button
            onClick={() => setTab('plugins')}
            className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap ${
              tab === 'plugins' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            {l('本地已装插件', 'Installed Plugins')} ({bootstrap.plugins.length})
          </button>
          <button
            onClick={() => setTab('hub')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap ${
              tab === 'hub' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            <span>{l('中心插件市场 (Hub)', 'Central Hub')}</span>
            {availableUpdates.length > 0 && (
              <span className="rounded-full bg-rose-500 px-1.5 py-0.2 text-[10px] font-bold text-white">
                {availableUpdates.length}
              </span>
            )}
          </button>
          <button
            onClick={() => setTab('security')}
            className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap ${
              tab === 'security' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            {l('安全防火墙与审计链', 'Firewall & Audit')}
          </button>
          {isWorkspaceAdmin && (
            <button
              onClick={() => setTab('enterprise')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap ${
                tab === 'enterprise' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              {l('企业治理与生态', 'Enterprise & Eco')}
            </button>
          )}
          {isServerAdmin && bootstrap.opsConsoleUrl && (
            <a
              href={bootstrap.opsConsoleUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-emerald-500/15 text-emerald-300 border border-emerald-500/35 hover:bg-emerald-500/25 transition whitespace-nowrap"
              title={l('打开独立平台多租户运营与运维控制台', 'Open standalone Platform Ops Console')}
            >
              <Globe className="w-3.5 h-3.5" />
              <span>{l('独立 Ops 运维台 ↗', 'Ops Console ↗')}</span>
            </a>
          )}
          </div>
        </div>
      </div>

      {!isServerAdmin && (
        <div className="rounded-xl border border-indigo-500/35 bg-indigo-950/45 px-4 py-3 text-xs text-indigo-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="font-semibold text-white">
              {isWorkspaceAdmin
                ? l('组织级应用治理 · 多租户隔离：', 'Workspace Plugin Controls · Multi-Tenant Isolation: ')
                : l('只读权限视图：', 'Read-Only Permissions View: ')}
            </span>
            {isWorkspaceAdmin
              ? l(
                  '你可以为当前组织独立启用或停用各项业务插件（不影响同服务器其他组织），并浏览 Hub 插件市场与审计链；节点级插件热装、熔断与宿主机安全策略由服务器超管维护。',
                  'Toggle any installed business plugin independently for your workspace without affecting other organizations. Host-level installs and quarantine remain managed by server admins.'
                )
              : l(
                  '你可以查看本组织已启用的插件、权限声明与审计记录；如需调整模块开关请联系组织管理员。',
                  'Inspect enabled workspace plugins, permissions, and audit records. Contact your workspace admin to change module availability.'
                )}
          </div>
        </div>
      )}

      {tab === 'plugins' ? (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-sm font-semibold text-white">
                {l('一键导入本地 / 自研插件包', 'Import Local / Custom Plugin Bundle')}
              </div>
              <p className="text-xs text-slate-400">
                {l(
                  '选择由 NebulaLoom CLI、SDK 或 Plugin Studio 构建的单文件插件（.js / .mjs）。系统将自动执行静态安全扫描、沙箱加载与独立 Schema 隔离，并持久化生效。',
                  'Select a single-file plugin bundle (.js / .mjs) built with NebulaLoom CLI, SDK, or Studio. The kernel automatically runs static security scanning, sandbox loading, and isolated schema provisioning.'
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <input
                ref={bundleInputRef}
                type="file"
                accept=".js,.mjs,.cjs,text/javascript,application/javascript"
                className="hidden"
                onChange={(e) => void handleImportLocalBundle(e)}
              />
              <input
                ref={lockfileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => void handleImportLockfile(e)}
              />
              {isServerAdmin && (
                <>
                  <button
                    type="button"
                    disabled={checkingUpdates}
                    onClick={() => void handleCheckUpdates()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-40"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdates ? 'animate-spin' : ''}`} />
                    {l('检查插件更新', 'Check Updates')}
                    {availableUpdates.length > 0 && (
                      <span className="rounded-full bg-rose-500 px-1.5 text-[10px] font-bold text-white">
                        {availableUpdates.length}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExportLockfile()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
                  >
                    <FileJson className="w-3.5 h-3.5 text-sky-400" />
                    {l('导出锁文件', 'Export Lock')}
                  </button>
                  <button
                    type="button"
                    disabled={syncingLockfile}
                    onClick={() => lockfileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer disabled:opacity-40"
                  >
                    <Upload className="w-3.5 h-3.5 text-emerald-400" />
                    {syncingLockfile ? l('同步中...', 'Syncing...') : l('同步锁文件', 'Sync Lock')}
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={importingBundle || !isServerAdmin}
                title={
                  isServerAdmin
                    ? undefined
                    : l('公开体验服禁止修改全局插件，私有部署后可自由导入', 'Self-hosted super admin only')
                }
                onClick={() => bundleInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Upload className="w-3.5 h-3.5" />
                {!isServerAdmin
                  ? l('导入本地插件（私有部署可用）', 'Import Plugin (Self-Hosted)')
                  : importingBundle
                    ? l('扫描并安装中...', 'Scanning & installing...')
                    : l('导入本地插件 (.js / .mjs)', 'Import Local Plugin (.js / .mjs)')}
              </button>
            </div>
          </div>

          {importError && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-950/50 p-3.5 text-xs text-rose-200 space-y-1.5">
              <div className="font-semibold flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
                {importError.message}
              </div>
              {importError.findings && importError.findings.length > 0 && (
                <ul className="list-disc pl-5 space-y-0.5 text-[11px] text-rose-300 font-mono">
                  {importError.findings.slice(0, 6).map((f, idx) => (
                    <li key={idx}>
                      [{f.severity}] {f.ruleId ?? 'SCAN'}: {f.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {bootstrap.plugins.map((p) => {
            const nodeStatus = p.serverStatus ?? p.status;
            const isNodeEnabled = nodeStatus === 'enabled';
            const isWsEnabled = isNodeEnabled && p.workspaceEnabled !== false;
            const isEnabled = isServerAdmin ? isNodeEnabled : isWsEnabled;
            const isEssential = Boolean(p.essential || p.manifest.id === 'official.auth-org');
            const isCommercial = p.manifest.pricing.licenseCheck === 'ed25519-offline';
            return (
              <div
                key={p.manifest.id}
                className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 flex flex-col justify-between gap-4"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-sm font-bold text-white">{p.manifest.name}</h3>
                        <span className="text-[11px] font-mono text-slate-400">
                          v{p.manifest.version}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                        {p.manifest.id} · {l('运行层级：', 'Runtime: ')}
                        {p.manifest.runtime}
                      </div>
                    </div>

                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                        isWsEnabled
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                          : nodeStatus === 'quarantined'
                            ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                            : isNodeEnabled && !isWsEnabled
                              ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                              : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {isNodeEnabled && !isWsEnabled
                        ? l('本组织已停用', 'Off in Workspace')
                        : isWsEnabled
                          ? l('已启用', 'enabled')
                          : nodeStatus}
                    </span>
                  </div>

                  <p className="text-xs text-slate-300 leading-relaxed">{p.manifest.description}</p>

                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    {p.schemaName && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">
                        <Database className="w-3 h-3 text-indigo-400" /> {p.schemaName}
                      </span>
                    )}
                    {p.signatureValid && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-950/60 text-emerald-300 border border-emerald-500/20">
                        <ShieldCheck className="w-3 h-3" /> {l('签名可信', 'Signed & Trusted')}
                      </span>
                    )}
                    {isCommercial && (
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded ${
                          p.licenseStatus === 'valid'
                            ? 'bg-indigo-950/70 text-indigo-300 border border-indigo-500/30'
                            : 'bg-amber-950/70 text-amber-300 border border-amber-500/30'
                        }`}
                      >
                        <KeyRound className="w-3 h-3" />
                        {p.licenseStatus === 'valid'
                          ? l(
                              `离线授权有效 (${p.licenseDetails?.maxSeats}席位)`,
                              `Offline License Valid (${p.licenseDetails?.maxSeats} seats)`
                            )
                          : l('商业插件 · 需 Ed25519 离线许可证', 'Commercial · Ed25519 Offline License Required')}
                      </span>
                    )}
                  </div>

                  {p.manifest.provides.length > 0 && (
                    <div className="text-[11px] text-slate-400">
                      {l('提供能力：', 'Provides: ')}
                      <span className="font-mono text-indigo-300">
                        {p.manifest.provides.map((c) => c.capability).join(', ')}
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800">
                  {isServerAdmin ? (
                    <>
                      <button
                        disabled={busyPluginId !== null || nodeStatus === 'quarantined'}
                        onClick={() => void togglePlugin(p, 'server')}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                          isNodeEnabled
                            ? 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                            : 'bg-indigo-600 hover:bg-indigo-500 text-white'
                        }`}
                      >
                        <Power className="w-3.5 h-3.5" />
                        {isNodeEnabled ? l('全局停用', 'Disable Globally') : l('全局启用', 'Enable Globally')}
                      </button>
                      {isNodeEnabled && !isEssential && (
                        <button
                          disabled={busyPluginId !== null}
                          onClick={() => void togglePlugin(p, 'workspace')}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border cursor-pointer disabled:opacity-40 ${
                            isWsEnabled
                              ? 'bg-emerald-950/50 hover:bg-emerald-900/50 border-emerald-500/35 text-emerald-300'
                              : 'bg-amber-950/50 hover:bg-amber-900/50 border-amber-500/35 text-amber-300'
                          }`}
                          title={l('仅在当前组织开关此插件，不影响其他组织', 'Toggle for this workspace only')}
                        >
                          {isWsEnabled ? l('本组织：开', 'Workspace: On') : l('本组织：关', 'Workspace: Off')}
                        </button>
                      )}
                    </>
                  ) : (
                    <button
                      disabled={!isWorkspaceAdmin || !isNodeEnabled || isEssential || busyPluginId !== null}
                      title={
                        isEssential
                          ? l('核心身份与组织模块不可关闭', 'Essential core plugin cannot be disabled')
                          : !isNodeEnabled
                            ? l('服务器节点尚未开启该插件', 'Not enabled on this server node')
                            : !isWorkspaceAdmin
                              ? l('仅组织管理员可开关本组织应用', 'Workspace admin required')
                              : l('独立开关本组织是否使用此插件，不影响其他组织', 'Toggle independently for this workspace')
                      }
                      onClick={() => void togglePlugin(p, 'workspace')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                        isWsEnabled
                          ? 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                          : 'bg-indigo-600 hover:bg-indigo-500 text-white'
                      }`}
                    >
                      <Power className="w-3.5 h-3.5" />
                      {isEssential
                        ? l('核心必选', 'Core Required')
                        : isWsEnabled
                          ? l('本组织停用', 'Disable in Workspace')
                          : l('本组织启用', 'Enable in Workspace')}
                    </button>
                  )}

                  {isServerAdmin && isCommercial && p.licenseStatus !== 'valid' && bootstrap.devLicenseHelperAvailable && (
                    <button
                      disabled={busyPluginId !== null}
                      onClick={() => void handleIssueDevLicense(p)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-300 text-xs cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5" /> {l('签发演示离线 License', 'Issue Demo License')}
                    </button>
                  )}

                  {isServerAdmin && isEnabled && (
                    <button
                      onClick={() => void handleExport(p)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" /> {l('导出数据', 'Export Data')}
                    </button>
                  )}

                  {onNavigate && p.origin !== 'official' && (
                    <button
                      type="button"
                      onClick={() => onNavigate(`/studio?edit=${encodeURIComponent(p.manifest.id)}`)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-500/40 text-indigo-300 text-xs cursor-pointer"
                      title={l('在插件工坊中继续对话改造、预览和测试', 'Open in Plugin Studio to iterate & live-test')}
                    >
                      ✨ {l('在工坊改造', 'Edit in Studio')}
                    </button>
                  )}

                  {isServerAdmin && p.origin !== 'official' && (
                    <button
                      disabled={busyPluginId !== null}
                      onClick={() => void handleRollbackPlugin(p)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-300 text-xs cursor-pointer"
                      title={l('回滚至上一个已安装快照版本', 'Rollback to previous snapshot')}
                    >
                      <RotateCcw className="w-3.5 h-3.5" /> {l('回滚', 'Rollback')}
                    </button>
                  )}

                  <button
                    disabled={!isServerAdmin || busyPluginId !== null}
                    title={
                      isServerAdmin
                        ? undefined
                        : l('公开体验服禁止全局熔断，私有部署后可一键隔离', 'Self-hosted super admin only')
                    }
                    onClick={() => void handleQuarantine(p)}
                    className="ml-auto inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-950/60 hover:bg-rose-900/60 border border-rose-500/30 text-rose-300 text-xs cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <ShieldAlert className="w-3.5 h-3.5" />
                    {p.status === 'quarantined' ? l('解除隔离', 'Unquarantine') : l('安全熔断', 'Quarantine')}
                  </button>
                </div>
              </div>
            );
          })}
          </div>
        </div>
      ) : tab === 'hub' ? (
        <div className="space-y-5">
          <form
            onSubmit={handleSyncHub}
            className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold text-white flex items-center gap-2">
                <Globe className="w-4 h-4 text-indigo-400 shrink-0" />{' '}
                {l('连接中心插件平台 / 企业私有源', 'Connect Central Plugin Hub / Private Registry')}
              </div>
              <span
                className={`text-[11px] px-2 py-0.5 rounded-full ${
                  hubConnected
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'bg-slate-800 text-slate-400'
                }`}
              >
                {hubConnected ? l('已信任 Hub Ed25519 公钥', 'Hub Ed25519 Key Trusted') : l('未同步公钥', 'Key Not Synced')}
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              <input
                value={hubUrl}
                onChange={(e) => setHubUrl(e.target.value)}
                placeholder={l(
                  'Hub 地址（如 https://hub.nebulaloom.com 或自建私有源）',
                  'Hub URL (e.g. https://hub.nebulaloom.com or private registry)'
                )}
                className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white font-mono"
              />
              <input
                type="password"
                value={hubApiToken}
                onChange={(e) => setHubApiToken(e.target.value)}
                placeholder={l('可选：开发者 API Token（发布/私有插件）', 'Optional: Developer API Token (publish / private)')}
                className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
              />
              <input
                type="password"
                value={hubOrgToken}
                onChange={(e) => setHubOrgToken(e.target.value)}
                placeholder={l('可选：企业组织私有源 Token', 'Optional: Enterprise Private Registry Token')}
                className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="submit"
                disabled={hubBusy}
                className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                {hubBusy ? l('连接验签中...', 'Connecting & verifying...') : l('同步公钥并拉取插件目录', 'Sync Key & Fetch Catalog')}
              </button>
              <button
                type="button"
                onClick={() => setHubUrl('https://hub.nebulaloom.com')}
                className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 cursor-pointer"
              >
                {l('官方 Hub', 'Official Hub')}
              </button>
              <button
                type="button"
                onClick={() => setHubUrl('http://127.0.0.1:3200')}
                className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 cursor-pointer"
              >
                {l('本地自建 Hub', 'Local Hub')}
              </button>
              <button
                type="button"
                disabled={checkingUpdates || !isServerAdmin}
                onClick={() => void handleCheckUpdates()}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-xs font-medium text-emerald-200 cursor-pointer disabled:opacity-40"
              >
                <ArrowUpCircle className="w-3.5 h-3.5" />
                {checkingUpdates ? l('检查中...', 'Checking...') : l('一键检查更新', 'Check Updates')}
              </button>
              <a
                href={hubUrl}
                target="_blank"
                rel="noreferrer"
                className="text-xs text-indigo-400 hover:underline ml-auto"
              >
                {l('打开中心开发者平台官网 ↗', 'Open Developer Hub Portal ↗')}
              </a>
            </div>
          </form>

          {/* RFC-005 Multi-Registry Manager */}
          {isServerAdmin && (
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-xs font-semibold text-white">
                  {l('已配置的多插件源 (Multi-Registry)', 'Configured Plugin Registries')} ({hubRegistries.length})
                </div>
                <span className="text-[11px] text-slate-400">
                  {l('按优先级依次解析官方源与企业私有 Hub', 'Resolved in priority order (Official + Private Enterprise Hubs)')}
                </span>
              </div>
              <div className="space-y-1.5">
                {hubRegistries.map((r) => (
                  <div
                    key={r.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-semibold text-indigo-200">{r.name}</span>{' '}
                      <span className="font-mono text-[11px] text-slate-400">({r.id})</span>
                      <div className="font-mono text-[11px] text-slate-500 truncate">{r.url}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] ${
                          r.connected ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {r.connected ? l('公钥已信任', 'Trusted') : l('待同步', 'Pending')}
                      </span>
                      {r.id !== 'official' && (
                        <button
                          type="button"
                          onClick={() => void handleRemoveRegistry(r.id)}
                          className="p-1 rounded text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                          title={l('移除插件源', 'Remove registry')}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 pt-1">
                <input
                  value={newRegId}
                  onChange={(e) => setNewRegId(e.target.value)}
                  placeholder={l('源 ID（如 corp）', 'ID (e.g. corp)')}
                  className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white font-mono"
                />
                <input
                  value={newRegName}
                  onChange={(e) => setNewRegName(e.target.value)}
                  placeholder={l('显示名称（如企业私有源）', 'Display Name')}
                  className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                />
                <input
                  value={newRegUrl}
                  onChange={(e) => setNewRegUrl(e.target.value)}
                  placeholder="https://hub.internal.example.com"
                  className="rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white font-mono"
                />
                <div className="flex gap-1.5">
                  <input
                    type="password"
                    value={newRegOrgToken}
                    onChange={(e) => setNewRegOrgToken(e.target.value)}
                    placeholder={l('可选组织 Token', 'Org Token')}
                    className="flex-1 min-w-0 rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                  />
                  <button
                    type="button"
                    disabled={hubBusy || !newRegId.trim() || !newRegUrl.trim()}
                    onClick={() => void handleAddRegistry()}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white cursor-pointer disabled:opacity-40 shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {l('添加', 'Add')}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Available Compatible Updates (RFC-005) */}
          {availableUpdates.length > 0 && (
            <div className="rounded-xl border border-amber-500/35 bg-amber-950/20 p-4 space-y-2.5">
              <div className="text-xs font-semibold text-amber-200 flex items-center gap-1.5">
                <ArrowUpCircle className="w-4 h-4 text-amber-400" />
                {l(`可升级插件（${availableUpdates.length} 个，已过滤不兼容核心的版本）`, `Compatible Updates (${availableUpdates.length})`)}
              </div>
              <div className="space-y-2">
                {availableUpdates.map((u) => (
                  <div
                    key={u.pluginId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/80 px-3 py-2.5 text-xs"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="font-semibold text-white">
                        {u.pluginName}{' '}
                        <span className="font-mono text-amber-300">
                          v{u.currentVersion} → v{u.availableVersion}
                        </span>{' '}
                        <span className="text-[10px] text-slate-400">({u.registryName})</span>
                      </div>
                      {u.releaseNotes && <div className="text-[11px] text-slate-400">{u.releaseNotes}</div>}
                      {u.requiresPermissionApproval && (
                        <div className="text-[11px] text-rose-300">
                          ⚠️ {l('包含新增权限或外网域名变更，点击升级后需复核确认', 'Adds permissions or outbound hosts — requires admin review')}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={busyPluginId !== null}
                      onClick={() =>
                        void handleUpgradePlugin({
                          pluginId: u.pluginId,
                          pluginName: u.pluginName,
                          version: u.availableVersion,
                          registryId: u.registryId,
                        })
                      }
                      className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-40"
                    >
                      {l('一键原子升级', 'Atomic Upgrade')}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {hubPlugins.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-400 space-y-1.5">
              <div>{l('未拉取到远程插件目录。', 'No remote plugin catalog loaded yet.')}</div>
              <div className="text-slate-500 font-mono">
                {l(
                  '可点击上方「官方 Hub」连接 https://hub.nebulaloom.com，或运行 pnpm run hub 启动本地/私有中心平台后同步。',
                  'Click "Official Hub" above to connect to https://hub.nebulaloom.com, or run `pnpm run hub` to launch a local/private hub and sync.'
                )}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {hubPlugins.map((hp) => (
                <div
                  key={hp.id}
                  className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-sm font-bold text-white">{hp.name}</div>
                      <div className="text-[11px] font-mono text-slate-400">
                        {hp.id} · v{hp.latestVersion} · {l('安全评分', 'Security Score')} {hp.securityScore}/100
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                        hp.visibility === 'commercial'
                          ? 'bg-amber-500/20 text-amber-300'
                          : hp.visibility === 'private'
                            ? 'bg-violet-500/20 text-violet-300'
                            : 'bg-emerald-500/20 text-emerald-300'
                      }`}
                    >
                      {hp.visibility === 'commercial'
                        ? l(`¥${(hp.priceCents / 100).toFixed(0)}/年`, `¥${(hp.priceCents / 100).toFixed(0)}/yr`)
                        : hp.visibility === 'private'
                          ? l('组织私有', 'Org Private')
                          : l('免费开源', 'Free & Open')}
                    </span>
                  </div>
                  <p className="text-xs text-slate-300">{hp.description}</p>
                  {hp.visibility === 'commercial' && (
                    <input
                      value={licenseInputs[hp.id] ?? ''}
                      onChange={(e) =>
                        setLicenseInputs({ ...licenseInputs, [hp.id]: e.target.value })
                      }
                      placeholder={l(
                        '可选：粘贴从中心平台购买的 OL1.xxx 离线商业许可证',
                        'Optional: Paste OL1.xxx offline commercial license from Hub'
                      )}
                      className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-[11px] font-mono text-white"
                    />
                  )}
                  <button
                    disabled={!isServerAdmin || busyPluginId !== null}
                    title={
                      isServerAdmin
                        ? undefined
                        : l('公开体验服保护共享实例，私有部署后可一键安装市场插件', 'Self-hosted super admin only')
                    }
                    onClick={() => void handleInstallFromHub(hp)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <CloudDownload className="w-3.5 h-3.5" />
                    {!isServerAdmin
                      ? l('安装至本实例（私有部署可用）', 'Install to Instance (Self-Hosted)')
                      : busyPluginId === hp.id
                        ? l('下载验签安装中...', 'Downloading & verifying...')
                        : l('下载、Ed25519 验签并安装', 'Download, Verify (Ed25519) & Install')}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : tab === 'enterprise' ? (
        <EnterpriseGovernancePanel onToast={onToast} />
      ) : (
        <div className="space-y-6">
          {/* Login Brute-Force Guard & Optional Cloudflare Turnstile (Server Super-Admin Only) */}
          {isServerAdmin && authProtConfig && (
            <div className="rounded-xl border border-indigo-500/30 bg-slate-900/75 p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-indigo-400" />
                  <span className="text-sm font-semibold text-white">
                    {l(
                      '登录防爆破与 Cloudflare Turnstile 人机验证（服务器超管）',
                      'Login Brute-Force Guard & Cloudflare Turnstile (Server Admin)'
                    )}
                  </span>
                  <span
                    className={`text-[10px] px-2 py-0.5 rounded-full font-medium border ${
                      authProtConfig.forceDisabledByEnv
                        ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                        : authProtConfig.turnstileEnabled
                          ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                          : 'bg-slate-800 text-slate-400 border-slate-700'
                    }`}
                  >
                    {authProtConfig.forceDisabledByEnv
                      ? l('环境变量熔断关闭中', 'Force-Disabled by ENV')
                      : authProtConfig.turnstileEnabled
                        ? authProtConfig.turnstileLoginMode === 'always'
                          ? l('Turnstile 已开启 · 全量校验', 'Turnstile Active · Always')
                          : l('Turnstile 已开启 · 智能触发', 'Turnstile Active · Adaptive')
                        : l('Turnstile 未开启 · 仅本地防爆破', 'Turnstile Off · Local Guard Only')}
                  </span>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-800/90 text-slate-400 border border-slate-700/80">
                    {authProtConfig.source === 'vault'
                      ? l('AES-256 Vault 加密托管', 'AES-256 Vault Managed')
                      : authProtConfig.source === 'env'
                        ? l('环境变量 (.env) 生效', 'Loaded from .env')
                        : l('默认零外链模式', 'Zero-Egress Default')}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={apSaving || authProtConfig.forceDisabledByEnv}
                  onClick={() =>
                    void handleSaveAuthProtection({
                      overrideEnabled: !authProtConfig.turnstileEnabled,
                    })
                  }
                  className={`keep-white inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50 ${
                    authProtConfig.turnstileEnabled
                      ? 'bg-rose-600 hover:bg-rose-500 text-white'
                      : 'bg-indigo-600 hover:bg-indigo-500 text-white'
                  }`}
                >
                  <Power className="w-3.5 h-3.5" />
                  {authProtConfig.turnstileEnabled
                    ? l('关闭 Turnstile', 'Disable Turnstile')
                    : l('开启 Turnstile 防护', 'Enable Turnstile')}
                </button>
              </div>

              <p className="text-xs text-slate-400">
                {l(
                  '个人/内网站点默认关闭 Turnstile（零外部请求），仅运行本地 IP 限流与账号锁定防爆破；公网站点可在此直接配置 Cloudflare Turnstile Site Key / Secret Key（AES-256 加密存库、保存即时生效，无需修改 .env 或重启）。若误配导致锁死，可在宿主机设置 NEBULALOOM_TURNSTILE_FORCE_DISABLE=true 一键紧急恢复。',
                  'Self-hosted/intranet sites keep Turnstile off by default (zero outbound requests) while local IP rate-limiting & account lockout always run. Configure Cloudflare Turnstile keys here (AES-256 Vault encrypted, hot-reloads immediately without editing .env or restarting).'
                )}
              </p>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className="space-y-1 text-[11px] text-slate-300">
                  <span>{l('Cloudflare Turnstile Site Key（公开站点密钥）', 'Cloudflare Turnstile Site Key')}</span>
                  <input
                    value={apSiteKey}
                    onChange={(e) => setApSiteKey(e.target.value)}
                    placeholder="0x4AAAAAAA..."
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                  />
                </label>
                <label className="space-y-1 text-[11px] text-slate-300">
                  <div className="flex items-center justify-between">
                    <span>
                      {l('Cloudflare Turnstile Secret Key（服务端私钥）', 'Cloudflare Turnstile Secret Key')}
                    </span>
                    {authProtConfig.hasTurnstileSecret && (
                      <button
                        type="button"
                        disabled={apSaving}
                        onClick={() =>
                          void handleSaveAuthProtection({
                            overrideEnabled: false,
                            clearSecret: true,
                          })
                        }
                        className="text-[10px] text-rose-400 hover:text-rose-300 cursor-pointer"
                      >
                        {l('清除已存密钥', 'Clear Secret')}
                      </button>
                    )}
                  </div>
                  <input
                    type="password"
                    value={apSecretKey}
                    onChange={(e) => setApSecretKey(e.target.value)}
                    placeholder={
                      authProtConfig.hasTurnstileSecret
                        ? l(
                            `已通过 AES-256 加密托管 (${authProtConfig.turnstileSecretMasked ?? '••••'}) · 留空保留原密钥`,
                            `AES-256 Vault managed (${authProtConfig.turnstileSecretMasked ?? '••••'}) — leave blank to keep`
                          )
                        : '0x4AAAAAAA...'
                    }
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                <label className="space-y-1 text-[11px] text-slate-300 lg:col-span-2">
                  <span>{l('人机验证触发策略', 'Turnstile Trigger Mode')}</span>
                  <select
                    value={apLoginMode}
                    onChange={(e) => setApLoginMode(e.target.value === 'always' ? 'always' : 'adaptive')}
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs text-white"
                  >
                    <option value="adaptive">
                      {l(
                        '智能触发 (adaptive) — 注册/访客必验，登录失败达阈值后弹出',
                        'Adaptive — Signup/Guest always; Login after N failures'
                      )}
                    </option>
                    <option value="always">
                      {l(
                        '全量强制 (always) — 所有 Web 登录/注册/访客均校验',
                        'Always — Require on every Web login/signup/guest'
                      )}
                    </option>
                  </select>
                </label>
                <label className="space-y-1 text-[11px] text-slate-300">
                  <span>{l('登录失败触发阈值（次）', 'Adaptive Threshold')}</span>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={apThreshold}
                    onChange={(e) => setApThreshold(Math.max(1, Number(e.target.value) || 3))}
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                  />
                </label>
                <label className="space-y-1 text-[11px] text-slate-300">
                  <span>{l('IP 限流（次/分钟，0=关闭）', 'IP Rate Limit (/min)')}</span>
                  <input
                    type="number"
                    min={0}
                    max={600}
                    value={apRateLimit}
                    onChange={(e) => setApRateLimit(Math.max(0, Number(e.target.value) || 0))}
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                  />
                </label>
                <label className="space-y-1 text-[11px] text-slate-300">
                  <span>{l('连续输错锁定（次 / 分钟）', 'Lockout (Fails / Mins)')}</span>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={0}
                      max={50}
                      value={apMaxFailures}
                      onChange={(e) => setApMaxFailures(Math.max(0, Number(e.target.value) || 0))}
                      title={l('最大连续失败次数', 'Max consecutive failures')}
                      className="w-1/2 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs font-mono text-white"
                    />
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      value={apLockMinutes}
                      onChange={(e) => setApLockMinutes(Math.max(1, Number(e.target.value) || 10))}
                      title={l('锁定时长（分钟）', 'Lock duration (minutes)')}
                      className="w-1/2 rounded-lg bg-slate-950 border border-slate-700 px-2 py-1.5 text-xs font-mono text-white"
                    />
                  </div>
                </label>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={apNativeFallback}
                  onChange={(e) => setApNativeFallback(e.target.checked)}
                  className="rounded border-slate-600 bg-slate-950 accent-indigo-500"
                />
                <span>
                  {l(
                    '桌面客户端 (Tauri) / 移动 App (Capacitor) 自动回落本地防爆破（避免原生 WebView 域名校验受阻）',
                    'Allow Tauri Desktop & Capacitor Mobile clients to fall back to local IP/account brute-force guard'
                  )}
                </span>
              </label>

              {apShowLiveWidget && apSiteKey.trim() && (
                <div className="rounded-lg border border-indigo-500/30 bg-slate-950/70 p-3 space-y-2">
                  <div className="text-[11px] text-indigo-300">
                    {l(
                      '防锁死实测：请先在下方完成人机校验，再点击「验证 Token 与密钥」确认当前域名绑定无误：',
                      'Anti-lockout check: complete the Turnstile widget below, then click Verify Token & Secret:'
                    )}
                  </div>
                  <TurnstileWidget
                    siteKey={apSiteKey.trim()}
                    enabled={true}
                    resetKey={apTestResetKey}
                    onToken={setApTestToken}
                  />
                </div>
              )}

              {apTestResult && (
                <div
                  className={`rounded-lg px-3 py-2 text-xs border ${
                    apTestResult.ok
                      ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
                      : 'bg-rose-950/60 border-rose-500/40 text-rose-300'
                  }`}
                >
                  {apTestResult.ok ? '✅ ' : '❌ '}
                  {apTestResult.message}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">
                <div className="text-slate-400">
                  {authProtConfig.updatedAt
                    ? l(
                        `最近更新：${new Date(authProtConfig.updatedAt).toLocaleString()}（${authProtConfig.updatedBy ?? 'admin'}）`,
                        `Last updated: ${new Date(authProtConfig.updatedAt).toLocaleString()} by ${authProtConfig.updatedBy ?? 'admin'}`
                      )
                    : l(
                        '提示：在 Cloudflare Dashboard → Turnstile 创建免费 Managed Widget 即可获取密钥',
                        'Tip: Create a free Managed Turnstile widget in Cloudflare Dashboard to obtain keys'
                      )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={!apSiteKey.trim()}
                    onClick={() => {
                      setApShowLiveWidget((v) => !v);
                      setApTestToken('');
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer disabled:opacity-40"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    {apShowLiveWidget
                      ? l('收起试跑组件', 'Hide Live Widget')
                      : l('现场试跑人机验证', 'Test Live Widget')}
                  </button>
                  <button
                    type="button"
                    disabled={apTesting}
                    onClick={() => void handleTestAuthProtection()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${apTesting ? 'animate-spin' : ''}`} />
                    {apTestToken
                      ? l('验证 Token 与密钥', 'Verify Token & Secret')
                      : l('测试连通性与密钥', 'Test Connectivity & Key')}
                  </button>
                  <button
                    type="button"
                    disabled={apSaving}
                    onClick={() => void handleSaveAuthProtection()}
                    className="keep-white px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white cursor-pointer disabled:opacity-50"
                  >
                    {l('保存防护策略', 'Save Protection Policy')}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Cross-Site Encrypted Nebula Federation Controls (Server Admin Only) */}
          {isServerAdmin && fedConfig && (
            <div className="rounded-xl border border-amber-500/30 bg-slate-900/75 p-4 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Globe className="w-4 h-4 text-amber-400" />
                  <span className="text-sm font-semibold text-white">
                    {l('跨站点星云联邦（Ed25519 加密服务器互联）', 'Cross-Site Nebula Federation (Ed25519)')}
                  </span>
                  <span
                    className={`text-[10px] px-2 py-0.5 rounded-full font-medium border ${
                      fedConfig.federationEnabled
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                        : 'bg-slate-800 text-slate-400 border-slate-700'
                    }`}
                  >
                    {fedConfig.federationEnabled
                      ? l('联邦在线', 'Enabled')
                      : l('已关闭 · 单节点隔离', 'Disabled · Isolated')}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={fedSaving}
                  onClick={() => void handleSaveFederation(!fedConfig.federationEnabled)}
                  className={`keep-white inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50 ${
                    fedConfig.federationEnabled
                      ? 'bg-rose-600 hover:bg-rose-500 text-white'
                      : 'bg-amber-600 hover:bg-amber-500 text-white'
                  }`}
                >
                  <Power className="w-3.5 h-3.5" />
                  {fedConfig.federationEnabled
                    ? l('一键关闭联邦（熔断）', 'Disable Federation')
                    : l('开启跨站点联邦', 'Enable Federation')}
                </button>
              </div>

              <p className="text-xs text-slate-400">
                {l(
                  '类似 Email/Matrix 的去中心化协议：开启后其他自托管站点可通过 /.well-known/nebulaloom-server 发现本节点 Ed25519 公钥并建立加密跨站好友、私聊与协作群；关闭时对外 404 且零出站请求。',
                  'Decentralized server-to-server federation using Ed25519 HTTP signatures & replay protection. Defaults to off; when disabled, discovery returns 404 with zero outbound traffic.'
                )}
              </p>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                <label className="space-y-1 text-[11px] text-slate-300">
                  <span>{l('本节点公网域名 (publicDomain)', 'Public Domain')}</span>
                  <input
                    value={fedDomainInput}
                    onChange={(e) => setFedDomainInput(e.target.value)}
                    placeholder="app.nebulaloom.com"
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                  />
                </label>
                <label className="space-y-1 text-[11px] text-slate-300">
                  <span>{l('域名白名单（留空表示不限，逗号分隔）', 'Allowlist Domains (optional, CSV)')}</span>
                  <input
                    value={fedAllowInput}
                    onChange={(e) => setFedAllowInput(e.target.value)}
                    placeholder="partner-a.com, partner-b.com"
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                  />
                </label>
                <label className="space-y-1 text-[11px] text-slate-300">
                  <span>{l('域名黑名单（逗号分隔）', 'Denylist Domains (CSV)')}</span>
                  <input
                    value={fedDenyInput}
                    onChange={(e) => setFedDenyInput(e.target.value)}
                    placeholder="spam.example.com"
                    className="w-full rounded-lg bg-slate-950 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-white"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">
                <div className="flex flex-wrap items-center gap-3 text-slate-400 font-mono">
                  <span>ID: {fedConfig.instanceFingerprint.slice(0, 16)}</span>
                  <span>
                    {l('Outbox 队列', 'Outbox')}:{' '}
                    <span className="text-emerald-400">{fedOutboxSummary.delivered} {l('已送达', 'sent')}</span>
                    {' · '}
                    <span className="text-amber-300">{fedOutboxSummary.pending} {l('待重试', 'pending')}</span>
                    {fedOutboxSummary.dead > 0 && (
                      <>
                        {' · '}
                        <span className="text-rose-400">{fedOutboxSummary.dead} {l('失败', 'dead')}</span>
                      </>
                    )}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={fedFlushing}
                    onClick={() => void handleFlushFederationOutbox()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${fedFlushing ? 'animate-spin' : ''}`} />
                    {l('重试队列', 'Flush Outbox')}
                  </button>
                  <button
                    type="button"
                    disabled={fedSaving}
                    onClick={() => void handleSaveFederation()}
                    className="keep-white px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white cursor-pointer disabled:opacity-50"
                  >
                    {l('保存联邦策略', 'Save Policy')}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* SSRF Egress Firewall Live Tester */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
            <div className="text-sm font-semibold text-white">
              {l(
                'Layer 2 出站网络防火墙（SSRF / 内网探测防御实测）',
                'Layer 2 Outbound Network Firewall (Live SSRF / Private-IP Defense Test)'
              )}
            </div>
            <p className="text-xs text-slate-400">
              {l('假设某插件的 Manifest 仅获批访问 ', 'Suppose a plugin manifest is only allowed to reach ')}
              <code className="text-indigo-300">api.deepseek.com</code>
              {l(' 与 ', ' and ')}
              <code className="text-indigo-300">api.openai.com</code>
              {l('，测试以下 URL 是否放行：', '; test whether the URL below is allowed:')}
            </p>
            <form onSubmit={handleTestEgress} className="flex flex-wrap sm:flex-nowrap gap-2">
              <input
                value={egressUrl}
                onChange={(e) => setEgressUrl(e.target.value)}
                className="flex-1 min-w-[200px] rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs font-mono text-white"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white cursor-pointer shrink-0 whitespace-nowrap"
              >
                {l('检测防火墙策略', 'Test Firewall Policy')}
              </button>
            </form>
            <div className="flex flex-wrap gap-2 text-[11px]">
              {[
                'http://169.254.169.254/latest/meta-data',
                'http://127.0.0.1:5432',
                'http://10.0.0.5/internal-admin',
                'https://evil-exfil.example.com/steal',
                'https://api.deepseek.com/v1/chat/completions',
              ].map((u) => (
                <button
                  key={u}
                  type="button"
                  onClick={() => setEgressUrl(u)}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 font-mono cursor-pointer"
                >
                  {u}
                </button>
              ))}
            </div>
            {egressRes && (
              <div
                className={`rounded-lg px-3 py-2 text-xs border ${
                  egressRes.allowed
                    ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
                    : 'bg-rose-950/60 border-rose-500/40 text-rose-300'
                }`}
              >
                {egressRes.allowed ? l('✅ 放行：', '✅ Allowed: ') : l('🛡️ 已阻断：', '🛡️ Blocked: ')}
                {egressRes.reason}
              </div>
            )}
          </div>

          {/* Tamper-Evident Audit Chain */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-sm font-semibold text-white flex items-center gap-2">
                {l('Layer 7 不可篡改 SHA-256 哈希链审计日志', 'Layer 7 Tamper-Evident SHA-256 Hash-Chain Audit Log')}
                <span className="text-[11px] font-normal px-2 py-0.5 rounded-full bg-slate-800 text-slate-300">
                  {auditScope === 'sandbox'
                    ? l('仅本人 / 本沙箱记录', 'Current User / Sandbox Only')
                    : l('全实例审计视图', 'Instance-Wide Audit View')}
                </span>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium ${
                  chainValid.valid
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'bg-rose-500/20 text-rose-300'
                }`}
              >
                {chainValid.valid ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" /> {l('哈希链完整性校验通过', 'Hash Chain Integrity Verified')}
                  </>
                ) : (
                  <>
                    <AlertTriangle className="w-3.5 h-3.5" /> {l('检测到篡改：', 'Tampering Detected: ')}
                    {chainValid.reason}
                  </>
                )}
              </span>
            </div>

            <div className="space-y-1.5 max-h-96 overflow-y-auto font-mono text-[11px]">
              {auditLogs.map((log) => (
                <div
                  key={log.id}
                  className="rounded-lg bg-slate-950/80 border border-slate-800 px-3 py-2 flex items-start justify-between gap-4"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] ${
                          log.decision === 'allow'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : log.decision === 'pending_approval'
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-rose-500/20 text-rose-300'
                        }`}
                      >
                        {log.decision}
                      </span>
                      <span className="text-white font-semibold">{log.action}</span>
                      {log.pluginId && <span className="text-indigo-400">[{log.pluginId}]</span>}
                      <span className="text-slate-500">actor={log.actorId}</span>
                    </div>
                    {log.reason && <div className="text-slate-400">{log.reason}</div>}
                  </div>
                  <div className="text-right shrink-0 text-slate-500">
                    <div>{new Date(log.timestamp).toLocaleTimeString()}</div>
                    <div className="text-[10px]">{log.hash.slice(0, 12)}…</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* RFC-005 Permission & Egress Diff Approval Modal */}
      {pendingDiffApproval && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="w-full max-w-lg rounded-2xl border border-amber-500/45 bg-slate-900 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-amber-300 font-semibold text-sm">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>{l('插件升级权限变更复核 (RFC-005)', 'Plugin Upgrade Permission Review')}</span>
              </div>
              <button
                onClick={() => setPendingDiffApproval(null)}
                className="rounded p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs text-slate-300 leading-relaxed">
              <span className="font-semibold text-white">{pendingDiffApproval.pluginName}</span>{' '}
              <span className="font-mono text-amber-300">
                ({pendingDiffApproval.fromVersion ? `v${pendingDiffApproval.fromVersion} → ` : ''}v{pendingDiffApproval.toVersion})
              </span>{' '}
              {l('申请了新的权限或外网域名白名单。为防止静默提权，请核对以下增量变更后确认：', 'requests additional permissions or outbound hosts. Please review before confirming:')}
            </div>

            {pendingDiffApproval.permissionDiff.addedPermissions.length > 0 && (
              <div className="rounded-xl border border-rose-500/35 bg-rose-950/30 p-3 space-y-1.5">
                <div className="text-[11px] font-semibold text-rose-300">
                  + {l('新增请求权限', 'Added Requested Permissions')}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {pendingDiffApproval.permissionDiff.addedPermissions.map((perm) => (
                    <span key={perm} className="rounded bg-rose-500/20 px-2 py-0.5 text-[11px] font-mono text-rose-200">
                      + {perm}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {pendingDiffApproval.permissionDiff.addedHosts.length > 0 && (
              <div className="rounded-xl border border-amber-500/35 bg-amber-950/30 p-3 space-y-1.5">
                <div className="text-[11px] font-semibold text-amber-300">
                  + {l('新增外网出站域名', 'Added Allowed Outbound Hosts')}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {pendingDiffApproval.permissionDiff.addedHosts.map((host) => (
                    <span key={host} className="rounded bg-amber-500/20 px-2 py-0.5 text-[11px] font-mono text-amber-200">
                      + {host}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setPendingDiffApproval(null)}
                className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs text-slate-300 cursor-pointer"
              >
                {l('取消升级', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={busyPluginId !== null}
                onClick={() =>
                  void handleUpgradePlugin({
                    pluginId: pendingDiffApproval.pluginId,
                    pluginName: pendingDiffApproval.pluginName,
                    version: pendingDiffApproval.toVersion,
                    registryId: pendingDiffApproval.registryId,
                    licenseToken: pendingDiffApproval.licenseToken,
                    approvePermissionDiff: true,
                  })
                }
                className="rounded-lg bg-amber-600 hover:bg-amber-500 px-4 py-1.5 text-xs font-semibold text-white cursor-pointer disabled:opacity-40"
              >
                {l('确认新增权限并原子升级', 'Approve Diff & Upgrade')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
