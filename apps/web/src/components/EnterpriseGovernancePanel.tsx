import { useCallback, useEffect, useState } from 'react';
import {
  Award,
  BarChart3,
  CheckCircle2,
  Code2,
  Download,
  KeyRound,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { apiRequest, buildAuthHeaders, resolveApiUrl } from '../api';
import { useI18n } from '../i18n';

interface EnterpriseOverview {
  ok: boolean;
  isServerAdmin: boolean;
  serverVersion: string;
  instanceFingerprint: string;
  policy: {
    workspaceId: string;
    externalCollaborationMode: 'open' | 'allowlist' | 'disabled';
    requireHitlForAiActions: boolean;
    dlpRedactSecrets: boolean;
    auditRetentionDays: number;
    allowCustomPlugins: boolean;
    localAnalyticsEnabled?: boolean;
    updatedBy: string;
    updatedAt: string | null;
  };
  sovereigntyGuarantees?: {
    telemetryEnabled: boolean;
    mandatoryCloudDependencies: string[];
    licenseExpiryNeverLocksCoreDataExport: boolean;
    licenseOutageNeverParalyzesCoreOffice: boolean;
    localAnalyticsEnabled: boolean;
    metricsRecomputableFromLocalDb: boolean;
    coreDataExportCoverage?: string[];
    coreDataExportExclusions?: string[];
  };
  license: {
    tier: string;
    verified: boolean;
    expired?: boolean;
    dataExportUnlocked?: boolean;
    coreOfficeUnlocked?: boolean;
    licensee: string;
    maxSeats: number;
    expiresAt: string | null;
    openSourceBaseline: {
      coreLicense: string;
      sdkLicense: string;
      commercialContact: string;
    };
  };
  auditChain: {
    valid: boolean;
    reason: string | null;
    checkedEntries: number;
  };
  adoptionMetrics: {
    enabled?: boolean;
    activeProjects: number | null;
    externalProjectMembers: number | null;
    aiProposalsTotal: number | null;
    verifiedIdentityLinks: number | null;
    workspaceCrossOrgActiveProjects7d?: number | null;
    weeklyActiveCrossOrgTeams?: number | null;
    crossOrgMetrics7d?: {
      status: 'ok' | 'insufficient_data' | 'unavailable';
      windowDays: number;
      workspaceCrossOrgActiveProjects7d: number | null;
      workspaceCrossOrgPartnerOrgs7d: number | null;
      workspaceIsCrossOrgActive7d: boolean | null;
      weeklyActiveCrossOrgTeams: number | null;
      definition: string;
    } | null;
    workspaceFeatureAdoption?: {
      status: 'ok' | 'unavailable';
      projectsCount: number | null;
      aiProposalsCount: number | null;
      approvedProposalsCount: number | null;
      verifiedProposalsCount: number | null;
    } | null;
    firstValueLoop?: {
      status?: 'ok' | 'unavailable';
      completedSteps: number;
      totalSteps: number;
      completed: boolean;
    } | null;
    enabledPluginsCount: number;
    customPluginsCount: number;
  };
  pluginEcosystemMatrix: Array<{
    id: string;
    name: string;
    version: string;
    status: string;
    isOfficial: boolean;
    runtime: string;
    minCoreVersion: string;
    compatibleWithCore: boolean;
    pricingModel: string;
    licenseStatus: string;
    declaredPermissionsCount: number;
  }>;
}

export function EnterpriseGovernancePanel({
  onToast,
}: {
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l } = useI18n();
  const [data, setData] = useState<EnterpriseOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // Policy draft
  const [extMode, setExtMode] = useState<'open' | 'allowlist' | 'disabled'>('open');
  const [requireHitl, setRequireHitl] = useState(true);
  const [dlpRedact, setDlpRedact] = useState(true);
  const [retentionDays, setRetentionDays] = useState(180);
  const [allowCustomPlugins, setAllowCustomPlugins] = useState(true);
  const [localAnalyticsEnabled, setLocalAnalyticsEnabled] = useState(true);

  // License activation
  const [licenseToken, setLicenseToken] = useState('');

  // SDK export
  const [sdkPluginId, setSdkPluginId] = useState('custom.my-workflow');

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<EnterpriseOverview>('/api/enterprise/governance/overview');
      setData(res);
      setExtMode(res.policy.externalCollaborationMode);
      setRequireHitl(res.policy.requireHitlForAiActions);
      setDlpRedact(res.policy.dlpRedactSecrets);
      setRetentionDays(res.policy.auditRetentionDays);
      setAllowCustomPlugins(res.policy.allowCustomPlugins);
      setLocalAnalyticsEnabled(res.policy.localAnalyticsEnabled !== false);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleSavePolicy = async () => {
    setBusy(true);
    try {
      await apiRequest('/api/enterprise/governance/policy', {
        method: 'PUT',
        body: {
          externalCollaborationMode: extMode,
          requireHitlForAiActions: requireHitl,
          dlpRedactSecrets: dlpRedact,
          auditRetentionDays: retentionDays,
          allowCustomPlugins,
          localAnalyticsEnabled,
        },
      });
      await loadOverview();
      onToast(l('企业治理基线策略已保存并写入审计链', 'Enterprise governance policy saved & audited'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleActivateLicense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!licenseToken.trim()) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ license: { licensee: string; maxSeats: number } }>(
        '/api/enterprise/license/activate',
        { method: 'POST', body: { licenseToken: licenseToken.trim() } }
      );
      setLicenseToken('');
      await loadOverview();
      onToast(
        l(
          `离线商业授权已激活（${res.license.licensee} · ${res.license.maxSeats} 席位）`,
          `Commercial license activated (${res.license.licensee} · ${res.license.maxSeats} seats)`
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleExportSdk = async () => {
    if (!sdkPluginId.trim()) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ packageName: string; files: Record<string, string> }>(
        '/api/studio/export-sdk-package',
        { method: 'POST', body: { pluginId: sdkPluginId.trim() } }
      );
      const blob = new Blob([JSON.stringify(res, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${res.packageName}-sdk-scaffold.json`;
      a.click();
      URL.revokeObjectURL(url);
      onToast(l(`已导出 MIT 标准 SDK 工程包：${res.packageName}`, `Exported MIT SDK scaffold: ${res.packageName}`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 text-xs text-slate-400">
        {l('正在加载企业治理与插件生态报告...', 'Loading enterprise governance & ecosystem report...')}
      </div>
    );
  }
  if (!data) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-6 text-xs text-slate-400">
        {l('仅组织管理员或站点管理员可访问企业治理与生态面板。', 'Workspace or Server Admin access required.')}
      </div>
    );
  }

  return (
    <div className="space-y-4 text-xs">
      {/* Top Privacy-Safe Adoption & Compliance Strip */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-white flex items-center gap-2 text-sm">
            <BarChart3 className="w-4 h-4 text-indigo-400" />
            {l('企业协作采纳与合规概览（零明文、零 PII 聚合指标）', 'Privacy-Safe Collaboration & Compliance Overview')}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                void (async () => {
                  try {
                    const res = await fetch(resolveApiUrl('/api/enterprise/data/export'), {
                      method: 'GET',
                      credentials: 'include',
                      headers: buildAuthHeaders(),
                    });
                    if (!res.ok) {
                      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
                      throw new Error(errBody.error || `Export failed (${res.status})`);
                    }
                    const blob = await res.blob();
                    const cd = res.headers.get('content-disposition') || '';
                    const match = cd.match(/filename="?([^";]+)"?/i);
                    const filename = match?.[1] || `nebulaloom-core-export-${data.policy.workspaceId || 'workspace'}.json`;
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = filename;
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                    onToast(l(`已下载核心业务数据文件：${filename}`, `Downloaded core data export: ${filename}`));
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : String(err), 'error');
                  }
                })();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-700/80 hover:bg-emerald-600 text-white keep-white cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {l('导出核心业务数据 JSON', 'Export Core Data JSON')}
            </button>
            <button
              type="button"
              onClick={() => {
                void (async () => {
                  try {
                    const res = await fetch(resolveApiUrl('/api/enterprise/audit/export?format=csv'), {
                      method: 'GET',
                      credentials: 'include',
                      headers: buildAuthHeaders(),
                    });
                    if (!res.ok) {
                      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
                      throw new Error(errBody.error || `Export failed (${res.status})`);
                    }
                    const blob = await res.blob();
                    const cd = res.headers.get('content-disposition') || '';
                    const match = cd.match(/filename="?([^";]+)"?/i);
                    const filename = match?.[1] || 'nebulaloom-audit-export.csv';
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = filename;
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                    onToast(l(`已下载合规审计文件：${filename}`, `Downloaded audit export: ${filename}`));
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : String(err), 'error');
                  }
                })();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {l('导出合规审计 CSV', 'Export Audit CSV')}
            </button>
            <button
              type="button"
              onClick={() => void loadOverview()}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          {(() => {
            const fmtNum = (v: number | null | undefined) =>
              data.adoptionMetrics.enabled === false
                ? l('已关闭', 'Off')
                : v === null || v === undefined
                  ? l('不可用', 'N/A')
                  : v;
            const crossOrg = data.adoptionMetrics.crossOrgMetrics7d;
            const crossOrgLabel = data.isServerAdmin
              ? l('7日跨组织活跃团队', '7d Cross-Org Teams')
              : l('7日跨组织活跃项目', '7d Cross-Org Projects');
            const crossOrgVal =
              data.adoptionMetrics.enabled === false
                ? l('已关闭', 'Off')
                : !crossOrg || crossOrg.status === 'unavailable'
                  ? l('不可用', 'Unavailable')
                  : crossOrg.status === 'insufficient_data'
                    ? l('尚无足够数据', 'Insufficient data')
                    : data.isServerAdmin
                      ? crossOrg.weeklyActiveCrossOrgTeams
                      : crossOrg.workspaceCrossOrgActiveProjects7d;
            return [
              [l('活跃项目空间', 'Active Projects'), fmtNum(data.adoptionMetrics.activeProjects), 'text-indigo-300'],
              [l('跨站外部伙伴', 'External Partners'), fmtNum(data.adoptionMetrics.externalProjectMembers), 'text-cyan-300'],
              [crossOrgLabel, crossOrgVal, crossOrg?.status === 'ok' ? 'text-emerald-300' : 'text-slate-400'],
              [l('AI PM 提案数', 'AI PM Proposals'), fmtNum(data.adoptionMetrics.aiProposalsTotal), 'text-amber-300'],
              [l('已启用插件', 'Enabled Plugins'), data.adoptionMetrics.enabledPluginsCount, 'text-white'],
              [
                l('审计哈希链', 'Audit Chain'),
                data.auditChain.valid ? `✓ ${data.auditChain.checkedEntries}` : 'ALERT',
                data.auditChain.valid ? 'text-emerald-300' : 'text-rose-300',
              ],
            ];
          })().map(([lbl, val, cls]) => (
            <div key={String(lbl)} className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
              <div className="text-[10px] text-slate-500">{lbl}</div>
              <div className={`text-sm font-bold mt-0.5 ${cls}`}>{val}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Workspace Governance Baseline + License Clarity */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
          <div className="font-semibold text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            {l('组织级企业安全治理基线', 'Workspace Security Governance Baseline')}
          </div>
          <div className="space-y-2.5">
            <div>
              <label className="block text-slate-400 mb-1">{l('默认跨站外部协作策略', 'Default External Collaboration Policy')}</label>
              <select
                value={extMode}
                onChange={(e) => setExtMode(e.target.value as 'open' | 'allowlist' | 'disabled')}
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-white"
              >
                <option value="open">{l('开放验证互联（凭邀请加入）', 'Open Verified Federation')}</option>
                <option value="allowlist">{l('仅信任域名白名单', 'Trusted Allowlist Only')}</option>
                <option value="disabled">{l('严格内部孤岛（禁用外联）', 'Strict Air-Gap (Disabled)')}</option>
              </select>
            </div>
            <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
              <input type="checkbox" checked={requireHitl} onChange={(e) => setRequireHitl(e.target.checked)} />
              <span>{l('AI 写操作强制经过人工授权确认（HITL）', 'Require human approval (HITL) for AI mutations')}</span>
            </label>
            <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
              <input type="checkbox" checked={dlpRedact} onChange={(e) => setDlpRedact(e.target.checked)} />
              <span>{l('启用出站 DLP 敏感密钥与凭据自动脱敏', 'Enable outbound DLP secret redaction')}</span>
            </label>
            <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
              <input type="checkbox" checked={allowCustomPlugins} onChange={(e) => setAllowCustomPlugins(e.target.checked)} />
              <span>{l('允许在插件工坊构建并安装组织自定义插件', 'Allow custom workspace plugins from Plugin Studio')}</span>
            </label>
            <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={localAnalyticsEnabled}
                onChange={(e) => setLocalAnalyticsEnabled(e.target.checked)}
              />
              <span>
                {l(
                  '启用纯本地可复算协作指标（零外发遥测，可随时关闭）',
                  'Enable local-only recomputable collaboration metrics (zero external telemetry, toggleable)'
                )}
              </span>
            </label>
            <div className="rounded-xl border border-emerald-500/25 bg-emerald-950/20 px-3 py-2 text-[11px] text-emerald-200/90 space-y-1">
              <div>
                {l(
                  '自主可控承诺：默认零遥测、零云端强依赖；即使商业授权到期或授权服务离线，核心办公协作与核心业务数据导出仍保持可用。',
                  'Sovereignty guarantee: zero telemetry by default, zero mandatory cloud dependencies; license expiry or outage never locks core office or core business data export.'
                )}
              </div>
              <div className="text-[10px] text-emerald-300/75">
                {l(
                  '导出覆盖：项目、成员、资源、AI 提案、文档及修订、待办、群聊与审计元数据（不含成员私密单聊及二进制附件，附件请使用维护脚本冷备）。',
                  'Export covers: projects, members, resources, AI proposals, docs/revisions, tasks, group chats & audit metadata (excludes private 1-on-1 DMs & binary blobs; back up blobs via self-host scripts).'
                )}
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 pt-1">
              <label className="flex items-center gap-2 text-slate-300">
                <span>{l('审计保留天数：', 'Audit retention (days):')}</span>
                <input
                  type="number"
                  min={7}
                  max={3650}
                  value={retentionDays}
                  onChange={(e) => setRetentionDays(Number(e.target.value) || 180)}
                  className="w-20 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-white font-mono"
                />
              </label>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSavePolicy()}
                className="keep-white px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                {l('保存治理基线', 'Save Policy')}
              </button>
            </div>
          </div>
        </div>

        {/* Commercial License & Open-Source Clarity */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
          <div className="font-semibold text-white flex items-center gap-2">
            <Award className="w-4 h-4 text-amber-400" />
            {l('双许可与企业商业授权状态', 'Dual-License & Commercial Edition Status')}
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-white">{data.license.licensee}</span>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                  data.license.verified
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : data.license.expired
                      ? 'bg-amber-500/20 text-amber-300'
                      : 'bg-indigo-500/20 text-indigo-300'
                }`}
              >
                {data.license.verified
                  ? data.license.tier
                  : data.license.expired
                    ? l('授权已过期（核心办公与导出未锁死）', 'Expired (Core Office & Export Unlocked)')
                    : l('开源非商用免费版', 'Community Free')}
              </span>
            </div>
            <div className="text-[11px] text-slate-400">{data.license.openSourceBaseline.coreLicense}</div>
            <div className="text-[11px] text-emerald-300">{data.license.openSourceBaseline.sdkLicense}</div>
            <div className="text-[10px] font-mono text-slate-500">
              {l('实例指纹', 'Instance Fingerprint')}: {data.instanceFingerprint}
            </div>
          </div>
          {data.isServerAdmin && (
            <form onSubmit={(e) => void handleActivateLicense(e)} className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                value={licenseToken}
                onChange={(e) => setLicenseToken(e.target.value)}
                placeholder={l('粘贴 OL1.xxx 离线商业授权令牌...', 'Paste OL1.xxx offline commercial license token...')}
                className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-white"
              />
              <button
                type="submit"
                disabled={busy || !licenseToken.trim()}
                className="keep-white px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-semibold cursor-pointer disabled:opacity-50 shrink-0"
              >
                {l('激活授权', 'Activate')}
              </button>
            </form>
          )}
        </div>
      </div>

      {/* Developer Experience: Standard MIT SDK Package Export + Plugin Ecosystem Compatibility Matrix */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-white flex items-center gap-2">
            <Code2 className="w-4 h-4 text-cyan-400" />
            {l('插件生态兼容矩阵与标准 SDK (MIT) 工程导出', 'Plugin Ecosystem Compatibility Matrix & MIT SDK Export')}
          </div>
          <div className="flex items-center gap-2">
            <input
              value={sdkPluginId}
              onChange={(e) => setSdkPluginId(e.target.value)}
              placeholder="custom.my-plugin"
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 font-mono text-white w-44"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleExportSdk()}
              className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white keep-white font-medium cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              {l('导出 SDK 脚手架', 'Export SDK Scaffold')}
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[11px]">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="py-1.5 pr-3">{l('插件 ID', 'Plugin ID')}</th>
                <th className="py-1.5 pr-3">{l('版本', 'Ver')}</th>
                <th className="py-1.5 pr-3">{l('运行沙箱', 'Runtime')}</th>
                <th className="py-1.5 pr-3">{l('核心兼容', 'Core Compat')}</th>
                <th className="py-1.5 pr-3">{l('权限声明', 'Perms')}</th>
                <th className="py-1.5">{l('状态', 'Status')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {data.pluginEcosystemMatrix.map((p) => (
                <tr key={p.id}>
                  <td className="py-1.5 pr-3 font-mono text-slate-200">{p.id}</td>
                  <td className="py-1.5 pr-3 font-mono text-slate-400">{p.version}</td>
                  <td className="py-1.5 pr-3 text-slate-400">{p.runtime}</td>
                  <td className="py-1.5 pr-3">
                    {p.compatibleWithCore ? (
                      <span className="inline-flex items-center gap-1 text-emerald-300">
                        <CheckCircle2 className="w-3 h-3" /> {p.minCoreVersion}
                      </span>
                    ) : (
                      <span className="text-rose-300">⚠ {p.minCoreVersion}</span>
                    )}
                  </td>
                  <td className="py-1.5 pr-3 text-slate-400">{p.declaredPermissionsCount}</td>
                  <td className="py-1.5">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] ${
                        p.status === 'enabled'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {p.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
