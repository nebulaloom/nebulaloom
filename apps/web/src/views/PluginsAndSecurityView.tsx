import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudDownload,
  Database,
  Download,
  Globe,
  KeyRound,
  Power,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import {
  apiRequest,
  buildAuthHeaders,
  resolveApiUrl,
  type BootstrapData,
  type InstalledPlugin,
} from '../api';
import { useI18n } from '../i18n';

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
  onRefresh,
  onToast,
}: {
  bootstrap: BootstrapData;
  onRefresh: () => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l } = useI18n();
  const isServerAdmin = bootstrap.principal?.isServerAdmin !== false;
  const [tab, setTab] = useState<'plugins' | 'hub' | 'security'>('plugins');
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [auditScope, setAuditScope] = useState<'global' | 'sandbox'>('global');
  const [chainValid, setChainValid] = useState<{ valid: boolean; reason?: string }>({ valid: true });
  const [egressUrl, setEgressUrl] = useState('http://169.254.169.254/latest/meta-data');
  const [egressRes, setEgressRes] = useState<{ allowed: boolean; reason: string } | null>(null);
  const [busyPluginId, setBusyPluginId] = useState<string | null>(null);

  // Live Hub Federation state
  const [hubUrl, setHubUrl] = useState('https://hub.nebulaloom.com');
  const [hubApiToken, setHubApiToken] = useState('');
  const [hubOrgToken, setHubOrgToken] = useState('');
  const [hubConnected, setHubConnected] = useState(false);
  const [hubPlugins, setHubPlugins] = useState<RemoteHubPlugin[]>([]);
  const [hubBusy, setHubBusy] = useState(false);
  const [licenseInputs, setLicenseInputs] = useState<Record<string, string>>({});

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
          message: json.error || `导入失败 (HTTP ${res.status})`,
          findings: json.scanReport?.findings,
        });
        onToast(json.error || '本地插件包导入失败', 'error');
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
        config: { hubUrl: string; connected: boolean };
      }>('/api/hub/config');
      setHubUrl(cfg.config.hubUrl);
      setHubConnected(cfg.config.connected);
      const cat = await apiRequest<{ plugins: RemoteHubPlugin[] }>('/api/hub/catalog');
      setHubPlugins(cat.plugins);
    } catch {
      // Hub server may not be started yet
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
      onToast('已连接 NebulaLoom Hub 并拉取 Ed25519 信任公钥！');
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
      await apiRequest('/api/hub/install', {
        method: 'POST',
        body: {
          pluginId: p.id,
          licenseToken,
          autoEnable: p.visibility !== 'commercial' || Boolean(licenseToken),
        },
      });
      onRefresh();
      onToast(`已从 Hub 下载并完成 Ed25519 验签安装：${p.name}`);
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

  useEffect(() => {
    if (tab === 'security') {
      void loadAudit();
    } else if (tab === 'hub') {
      void loadHub();
    }
  }, [tab]);

  const togglePlugin = async (p: InstalledPlugin) => {
    setBusyPluginId(p.manifest.id);
    try {
      const endpoint =
        p.status === 'enabled'
          ? `/api/plugins/${encodeURIComponent(p.manifest.id)}/disable`
          : `/api/plugins/${encodeURIComponent(p.manifest.id)}/enable`;
      await apiRequest(endpoint, { method: 'POST', body: {} });
      onRefresh();
      onToast(
        p.status === 'enabled'
          ? `插件「${p.manifest.name}」已停用并回收全部资源`
          : `插件「${p.manifest.name}」已启用并分配独立数据库 Schema`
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
      await apiRequest(path, { method: 'POST', body: { reason: '管理员手动安全熔断隔离' } });
      onRefresh();
      onToast(p.status === 'quarantined' ? '已解除安全隔离' : `已对 ${p.manifest.name} 执行一键安全熔断`);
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
      onToast('已签发 Ed25519 离线商业许可证并通过本地验签，现在可以启用该插件！');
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
      onToast(`已导出 ${p.manifest.id} 业务数据（零数据锁定承诺）`);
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
    <div className="p-6 max-w-6xl mx-auto space-y-6 overflow-y-auto h-full">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-white">
            {l('插件生态与七层安全中心', 'Plugin Ecosystem & 7-Layer Security Center')}
          </h2>
          <p className="text-xs text-slate-400 mt-1 break-words">
            {l('实例指纹：', 'Instance Fingerprint: ')}
            <span className="font-mono text-slate-300">{bootstrap.instanceFingerprint}</span> ·{' '}
            {l('认证模式：', 'Auth: ')}
            <span className="text-indigo-300 font-medium">{bootstrap.authMode}</span> ·{' '}
            {l('活跃能力：', 'Capabilities: ')}
            <span className="font-mono text-emerald-300 break-all">{bootstrap.capabilities.join(', ')}</span>
          </p>
          <p className="text-[11px] text-amber-300/90 mt-1">
            {l(
              '授权协议：个人与非商用免费（PolyForm Noncommercial 1.0.0）· 企业商用授权请联系 stephen@orangelab.cn（SDK 为 MIT 开源）',
              'License: Free for personal/non-commercial use (PolyForm Noncommercial 1.0.0) · Commercial license: stephen@orangelab.cn (Plugin SDK is MIT)'
            )}
          </p>
        </div>

        <div className="flex flex-wrap rounded-lg bg-slate-900 border border-slate-800 p-1 max-w-full">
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
            className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap ${
              tab === 'hub' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            {l('中心插件市场 (Hub)', 'Central Hub')}
          </button>
          <button
            onClick={() => setTab('security')}
            className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap ${
              tab === 'security' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            {l('安全防火墙与审计链', 'Firewall & Audit')}
          </button>
        </div>
      </div>

      {!isServerAdmin && (
        <div className="rounded-xl border border-indigo-500/35 bg-indigo-950/45 px-4 py-3 text-xs text-indigo-200 flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="font-semibold text-white">
              {l('公开体验模式 · 全局只读保护：', 'Public Sandbox · Global Read-Only Guard: ')}
            </span>
            {l(
              '你可以自由浏览全部插件与权限声明、体验 SSRF 防火墙在线攻防演练、查看本沙箱 SHA-256 审计链与 Hub 市场；全局插件启停/熔断/导入仅限私有部署超管控制。',
              'Browse all plugins & permission manifests, test the live SSRF firewall, inspect your sandbox SHA-256 audit chain & browse Hub; global enable/disable/quarantine/install are reserved for self-hosted super admins.'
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
            <div className="flex items-center gap-2 shrink-0">
              <input
                ref={bundleInputRef}
                type="file"
                accept=".js,.mjs,.cjs,text/javascript,application/javascript"
                className="hidden"
                onChange={(e) => void handleImportLocalBundle(e)}
              />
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
            const isEnabled = p.status === 'enabled';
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
                        {p.manifest.id} · 运行层级：{p.manifest.runtime}
                      </div>
                    </div>

                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                        isEnabled
                          ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                          : p.status === 'quarantined'
                            ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                            : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {p.status}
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
                        <ShieldCheck className="w-3 h-3" /> 签名可信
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
                          ? `离线授权有效 (${p.licenseDetails?.maxSeats}席位)`
                          : '商业插件 · 需 Ed25519 离线许可证'}
                      </span>
                    )}
                  </div>

                  {p.manifest.provides.length > 0 && (
                    <div className="text-[11px] text-slate-400">
                      提供能力：
                      <span className="font-mono text-indigo-300">
                        {p.manifest.provides.map((c) => c.capability).join(', ')}
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800">
                  <button
                    disabled={!isServerAdmin || busyPluginId !== null || p.status === 'quarantined'}
                    title={
                      isServerAdmin
                        ? undefined
                        : l('公开体验服全局只读，私有部署后可自由启停任意插件', 'Protected in public demo; full control on self-hosted instances')
                    }
                    onClick={() => void togglePlugin(p)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      isEnabled
                        ? 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                        : 'bg-indigo-600 hover:bg-indigo-500 text-white'
                    }`}
                  >
                    <Power className="w-3.5 h-3.5" />
                    {isEnabled ? '停用插件' : '启用插件'}
                  </button>

                  {isServerAdmin && isCommercial && p.licenseStatus !== 'valid' && bootstrap.devLicenseHelperAvailable && (
                    <button
                      disabled={busyPluginId !== null}
                      onClick={() => void handleIssueDevLicense(p)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-300 text-xs cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5" /> 签发演示离线 License
                    </button>
                  )}

                  {isServerAdmin && isEnabled && (
                    <button
                      onClick={() => void handleExport(p)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" /> 导出数据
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
                    {p.status === 'quarantined' ? '解除隔离' : '安全熔断'}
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
                <Globe className="w-4 h-4 text-indigo-400 shrink-0" /> 连接中心插件平台 / 企业私有源
              </div>
              <span
                className={`text-[11px] px-2 py-0.5 rounded-full ${
                  hubConnected
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'bg-slate-800 text-slate-400'
                }`}
              >
                {hubConnected ? '已信任 Hub Ed25519 公钥' : '未同步公钥'}
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              <input
                value={hubUrl}
                onChange={(e) => setHubUrl(e.target.value)}
                placeholder="Hub 地址（如 https://hub.nebulaloom.com 或自建私有源）"
                className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white font-mono"
              />
              <input
                type="password"
                value={hubApiToken}
                onChange={(e) => setHubApiToken(e.target.value)}
                placeholder="可选：开发者 API Token（发布/私有插件）"
                className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
              />
              <input
                type="password"
                value={hubOrgToken}
                onChange={(e) => setHubOrgToken(e.target.value)}
                placeholder="可选：企业组织私有源 Token"
                className="rounded-lg bg-slate-950 border border-slate-700 px-3 py-1.5 text-xs text-white"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="submit"
                disabled={hubBusy}
                className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                {hubBusy ? '连接验签中...' : '同步公钥并拉取插件目录'}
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
              <a
                href={hubUrl}
                target="_blank"
                rel="noreferrer"
                className="text-xs text-indigo-400 hover:underline ml-auto"
              >
                打开中心开发者平台官网 ↗
              </a>
            </div>
          </form>

          {hubPlugins.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-400 space-y-1.5">
              <div>未拉取到远程插件目录。</div>
              <div className="text-slate-500 font-mono">
                可点击上方「官方 Hub」连接 https://hub.nebulaloom.com，或运行 pnpm run hub 启动本地/私有中心平台后同步。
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
                        {hp.id} · v{hp.latestVersion} · 安全评分 {hp.securityScore}/100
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
                        ? `¥${(hp.priceCents / 100).toFixed(0)}/年`
                        : hp.visibility === 'private'
                          ? '组织私有'
                          : '免费开源'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-300">{hp.description}</p>
                  {hp.visibility === 'commercial' && (
                    <input
                      value={licenseInputs[hp.id] ?? ''}
                      onChange={(e) =>
                        setLicenseInputs({ ...licenseInputs, [hp.id]: e.target.value })
                      }
                      placeholder="可选：粘贴从中心平台购买的 OL1.xxx 离线商业许可证"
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
                      ? '安装至本实例（私有部署可用）'
                      : busyPluginId === hp.id
                        ? '下载验签安装中...'
                        : '下载、Ed25519 验签并安装'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {/* SSRF Egress Firewall Live Tester */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
            <div className="text-sm font-semibold text-white">
              Layer 2 出站网络防火墙（SSRF / 内网探测防御实测）
            </div>
            <p className="text-xs text-slate-400">
              假设某插件的 Manifest 仅获批访问 <code className="text-indigo-300">api.deepseek.com</code> 与{' '}
              <code className="text-indigo-300">api.openai.com</code>，测试以下 URL 是否放行：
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
                检测防火墙策略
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
                {egressRes.allowed ? '✅ 放行：' : '🛡️ 已阻断：'}
                {egressRes.reason}
              </div>
            )}
          </div>

          {/* Tamper-Evident Audit Chain */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-sm font-semibold text-white flex items-center gap-2">
                Layer 7 不可篡改 SHA-256 哈希链审计日志
                <span className="text-[11px] font-normal px-2 py-0.5 rounded-full bg-slate-800 text-slate-300">
                  {auditScope === 'sandbox' ? '仅本人 / 本沙箱记录' : '全实例审计视图'}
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
                    <CheckCircle2 className="w-3.5 h-3.5" /> 哈希链完整性校验通过
                  </>
                ) : (
                  <>
                    <AlertTriangle className="w-3.5 h-3.5" /> 检测到篡改：{chainValid.reason}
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
    </div>
  );
}
