import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Database,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { apiRequest } from '../api';
import { useI18n } from '../i18n';
import { SiteMaintenance } from './SiteMaintenance';

interface LifecycleStep {
  id: string;
  title: string;
  status: 'pass' | 'warn' | 'fail' | 'pending' | 'queued';
  detail: string;
}

interface BackupDrillRecord {
  id: string;
  kind: string;
  status: string;
  verifiedTables: number;
  verifiedRows: number;
  snapshotBytes: number;
  sha256: string;
  durationMs: number;
  triggeredBy: string;
  summary: string;
  createdAt: string;
}

interface SiteLifecycleOverview {
  ok: boolean;
  serverVersion: string;
  targetVersion: string;
  deploymentProfile: 'lite-single-box' | 'enterprise-ha';
  deploymentChannel: string;
  customForkDetected: boolean;
  customPluginsCount: number;
  publicDomain: string;
  federationEnabled: boolean;
  runtime: {
    dbDriver: string;
    eventBusDriver: string;
    storageDriver: string;
    uptimeSec: number;
    memoryRssMb: number;
    nodeVersion: string;
    protocolVersion: number;
    minClientVersion: string;
  };
  steps: LifecycleStep[];
  recentDrills: BackupDrillRecord[];
}

export function SiteLifecyclePanel({
  onToast,
}: {
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l } = useI18n();
  const [subTab, setSubTab] = useState<'upgrade' | 'drill' | 'wizard'>('upgrade');
  const [data, setData] = useState<SiteLifecycleOverview | null>(null);
  const [busy, setBusy] = useState(false);

  // Setup wizard form
  const [profile, setProfile] = useState<'lite-single-box' | 'enterprise-ha'>('enterprise-ha');
  const [domain, setDomain] = useState('');
  const [tlsMode, setTlsMode] = useState<'caddy-auto' | 'nginx-proxy' | 'intranet-http'>('caddy-auto');
  const [enableFed, setEnableFed] = useState(true);
  const [wizardOutput, setWizardOutput] = useState<{
    envTemplate: string;
    composeCommand: string;
    reverseProxyConfig: string;
    migrationChecklist: string[];
  } | null>(null);

  const loadOverview = useCallback(async () => {
    try {
      const res = await apiRequest<SiteLifecycleOverview>('/api/admin/site-lifecycle/overview');
      setData(res);
      setDomain((prev) => prev || res.publicDomain || 'team.example.com');
    } catch {
      setData(null);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleRunDrill = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<{ drill: BackupDrillRecord }>('/api/admin/site-lifecycle/backup-drill', {
        method: 'POST',
      });
      await loadOverview();
      onToast(
        res.drill.status === 'passed'
          ? l(
              `隔离沙箱恢复演练通过（${res.drill.verifiedTables} 张核心表，${res.drill.durationMs}ms）`,
              `Isolated restore drill passed (${res.drill.verifiedTables} tables, ${res.drill.durationMs}ms)`
            )
          : l('恢复演练未通过，请查看详情', 'Restore drill failed'),
        res.drill.status === 'passed' ? 'info' : 'error'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateWizard = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiRequest<{
        envTemplate: string;
        composeCommand: string;
        reverseProxyConfig: string;
        migrationChecklist: string[];
      }>('/api/admin/site-lifecycle/wizard/generate', {
        method: 'POST',
        body: { profile, domain: domain.trim(), tlsMode, enableFederation: enableFed },
      });
      setWizardOutput(res);
      onToast(l('已生成标准自部署配置模板（全新随机密钥，不含运行中私钥）', 'Generated fresh self-hosting deployment bundle'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <Server className="w-4 h-4 text-cyan-400" />
            {l('站点管理中心 · 安装向导、恢复演练与可视化升级（v2.3）', 'Site Lifecycle Center · Setup Wizard, Restore Drill & Visual Upgrade')}
          </h3>
          <p className="text-xs text-slate-400 mt-1">
            {l(
              '仅站点维护管理员可见。提供标准部署五步升级检查、隔离沙箱非破坏性恢复演练，以及 Lite / 企业 HA 自部署配置生成器。',
              'Site Maintainers only. Visual 5-step upgrade checks, isolated non-destructive restore drills, and Lite / Enterprise HA setup wizard.'
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadOverview()}
          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Runtime Health Strip */}
      {data && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
            <div className="text-[10px] text-slate-500">{l('运行架构', 'Profile')}</div>
            <div className="font-semibold text-white">
              {data.deploymentProfile === 'enterprise-ha' ? 'Enterprise HA' : 'Lite Single-Box'}
            </div>
            <div className="text-[10px] text-slate-500">v{data.serverVersion}</div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
            <div className="text-[10px] text-slate-500">{l('数据与存储', 'DB / Bus / S3')}</div>
            <div className="font-mono text-[11px] text-cyan-300">
              {data.runtime.dbDriver} / {data.runtime.eventBusDriver} / {data.runtime.storageDriver}
            </div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
            <div className="text-[10px] text-slate-500">{l('进程内存', 'Memory RSS')}</div>
            <div className="font-semibold text-emerald-300">{data.runtime.memoryRssMb} MB</div>
            <div className="text-[10px] text-slate-500">{data.runtime.nodeVersion}</div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5">
            <div className="text-[10px] text-slate-500">{l('分支保护', 'Build Channel')}</div>
            <div className={`font-semibold ${data.customForkDetected ? 'text-amber-300' : 'text-emerald-300'}`}>
              {data.customForkDetected ? l('自定义分支（受保护）', 'Custom Fork') : l('官方标准版', 'Official')}
            </div>
          </div>
        </div>
      )}

      {/* Sub-Tabs */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-800 pb-2 text-xs">
        {(
          [
            ['upgrade', ShieldCheck, l('可视化升级流水线', 'Upgrade Pipeline')],
            ['drill', Database, l('备份与恢复演练', 'Restore Drills')],
            ['wizard', Terminal, l('自部署安装向导', 'Setup Wizard')],
          ] as const
        ).map(([key, Icon, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setSubTab(key)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium cursor-pointer ${
              subTab === key
                ? 'bg-indigo-600 text-white keep-white'
                : 'text-slate-400 hover:text-white hover:bg-slate-800'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* TAB 1: Visual 5-Step Upgrade Pipeline + Existing Host-Approved Maintenance */}
      {subTab === 'upgrade' && (
        <div className="space-y-4">
          {data && (
            <div className="grid grid-cols-1 md:grid-cols-5 gap-2 text-xs">
              {data.steps.map((s, idx) => (
                <div
                  key={s.id}
                  className={`rounded-xl border p-3 space-y-1 ${
                    s.status === 'pass'
                      ? 'border-emerald-500/35 bg-emerald-950/20'
                      : s.status === 'fail'
                        ? 'border-rose-500/40 bg-rose-950/25'
                        : 'border-amber-500/35 bg-amber-950/20'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 font-semibold text-white">
                    <span>
                      {idx + 1}. {s.title}
                    </span>
                    {s.status === 'pass' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    )}
                  </div>
                  <p className="text-[11px] text-slate-300 leading-relaxed">{s.detail}</p>
                </div>
              ))}
            </div>
          )}
          <SiteMaintenance />
        </div>
      )}

      {/* TAB 2: Non-Destructive Backup & Restore Drills */}
      {subTab === 'drill' && (
        <div className="space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-slate-400">
              {l(
                '在独立内存沙箱中对当前核心表元数据快照执行真实恢复与 SHA-256 完整性核验，不改动线上业务库、不导出明文密钥。',
                'Executes a real isolated in-memory restore & SHA-256 verification drill without touching live production tables or exporting secrets.'
              )}
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRunDrill()}
              className="keep-white inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" />
              {busy ? l('演练中...', 'Running...') : l('立即执行隔离恢复演练', 'Run Isolated Restore Drill')}
            </button>
          </div>
          {(data?.recentDrills ?? []).length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-slate-500">
              {l('暂无恢复演练记录，点击上方按钮立即执行首次演练。', 'No restore drills yet — click above to run one.')}
            </div>
          ) : (
            <div className="space-y-2">
              {data!.recentDrills.map((dr) => (
                <div
                  key={dr.id}
                  className="rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          dr.status === 'passed'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : 'bg-rose-500/15 text-rose-300'
                        }`}
                      >
                        {dr.status === 'passed' ? l('演练通过', 'PASSED') : l('失败', 'FAILED')}
                      </span>
                      <span className="text-white font-medium">{dr.summary}</span>
                    </div>
                    <div className="text-[10px] font-mono text-slate-500">
                      SHA-256: {dr.sha256.slice(0, 24)}… · {dr.triggeredBy} · {new Date(dr.createdAt).toLocaleString()}
                    </div>
                  </div>
                  <span className="text-[11px] font-mono text-slate-400">{dr.durationMs}ms</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Self-Hosting Installation & HA Migration Wizard */}
      {subTab === 'wizard' && (
        <div className="space-y-3 text-xs">
          <form onSubmit={(e) => void handleGenerateWizard(e)} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <input
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="team.example.com"
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
            />
            <select
              value={profile}
              onChange={(e) => setProfile(e.target.value as 'lite-single-box' | 'enterprise-ha')}
              className="rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-2 text-white"
            >
              <option value="lite-single-box">{l('Lite 单机版（零依赖 PGlite）', 'Lite Single-Box (PGlite)')}</option>
              <option value="enterprise-ha">{l('Enterprise HA（PG 16 + Redis + S3）', 'Enterprise HA (PG+Redis+S3)')}</option>
            </select>
            <select
              value={tlsMode}
              onChange={(e) => setTlsMode(e.target.value as 'caddy-auto' | 'nginx-proxy' | 'intranet-http')}
              className="rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-2 text-white"
            >
              <option value="caddy-auto">{l('Caddy 自动 HTTPS', 'Caddy Auto HTTPS')}</option>
              <option value="nginx-proxy">{l('Nginx 反向代理', 'Nginx Reverse Proxy')}</option>
              <option value="intranet-http">{l('纯内网 HTTP 孤岛', 'Intranet HTTP Only')}</option>
            </select>
            <button
              type="submit"
              disabled={busy || !domain.trim()}
              className="keep-white px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold cursor-pointer disabled:opacity-50"
            >
              {l('生成部署配置', 'Generate Config')}
            </button>
          </form>
          <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer">
            <input type="checkbox" checked={enableFed} onChange={(e) => setEnableFed(e.target.checked)} />
            <span>{l('开启跨站星云互联（支持与其他站点共建项目空间与互加好友）', 'Enable Cross-Site Federation')}</span>
          </label>

          {wizardOutput && (
            <div className="space-y-3 pt-2 border-t border-slate-800">
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-indigo-300">.env</span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(wizardOutput.envTemplate);
                      onToast(l('已复制 .env 配置模板', 'Copied .env template'));
                    }}
                    className="inline-flex items-center gap-1 text-indigo-300 hover:underline cursor-pointer"
                  >
                    <Copy className="w-3 h-3" />
                    {l('复制', 'Copy')}
                  </button>
                </div>
                <pre className="rounded-xl bg-slate-950 border border-slate-800 p-3 font-mono text-[11px] text-emerald-300 overflow-x-auto">
                  {wizardOutput.envTemplate}
                </pre>
              </div>
              <div className="space-y-1">
                <span className="font-semibold text-cyan-300">{l('反向代理 / TLS 配置', 'Reverse Proxy Config')}</span>
                <pre className="rounded-xl bg-slate-950 border border-slate-800 p-3 font-mono text-[11px] text-slate-200 overflow-x-auto">
                  {wizardOutput.reverseProxyConfig}
                </pre>
              </div>
              <ul className="space-y-1 text-[11px] text-slate-300">
                {wizardOutput.migrationChecklist.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
