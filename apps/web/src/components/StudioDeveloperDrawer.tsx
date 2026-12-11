import { useRef, useState } from 'react';
import {
  Activity,
  Code2,
  Database,
  Download,
  Globe,
  Play,
  Save,
  ShieldCheck,
  Terminal,
  Upload,
  Wrench,
} from 'lucide-react';
import { useI18n } from '../i18n';

export interface StudioTraceEntry {
  id: string;
  timestamp: string;
  kind: 'sql' | 'action' | 'tool' | 'log' | 'capability' | 'event' | 'network' | 'error';
  label: string;
  detail?: string;
  durationMs?: number;
  ok: boolean;
  intercepted?: boolean;
}

export interface StudioTableSnapshot {
  tableName: string;
  columns: string[];
  rowCount: number;
  rows: Array<Record<string, unknown>>;
}

export interface StudioCapturedCard {
  id: string;
  timestamp: string;
  channelId: string;
  channelName?: string;
  deliveredLive: boolean;
  kind: 'card' | 'message';
  text?: string;
  card?: Record<string, unknown>;
}

export interface StudioSandboxStateDto {
  sessionId: string;
  pluginId: string;
  mode: 'sandbox' | 'live';
  allowLiveWrites: boolean;
  allowLiveNetwork: boolean;
  bootedAt: string;
  setupOk: boolean;
  setupError?: string;
  registeredActions: string[];
  registeredTools: string[];
  tables: StudioTableSnapshot[];
  traces: StudioTraceEntry[];
  capturedCards: StudioCapturedCard[];
  emittedEvents: Array<{ type: string; data: unknown; resourceUri?: string; timestamp: string }>;
  scheduledJobs: Array<{ jobKey: string; scheduleKind: string; cronExpr?: string | null; intervalMs?: number | null }>;
  referenceUsers: Array<{ id: string; username: string; displayName: string }>;
  referenceChannels: Array<{ id: string; name: string; type: string }>;
  liveWorkspacePlugins: string[];
}

const SDK_SNIPPETS: Array<{ label: string; code: string }> = [
  {
    label: 'ctx.db 建表/查询',
    code: `\nawait ctx.db.exec(\`CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW());\`);\nconst rows = await ctx.db.query('SELECT * FROM items ORDER BY created_at DESC LIMIT 50');\n`,
  },
  {
    label: '发群聊互动卡片',
    code: `\nconst messaging = ctx.capabilities.get('cap:messaging/v1');\nif (messaging && typeof messaging.sendInteractiveCard === 'function') {\n  await messaging.sendInteractiveCard({\n    channelId: payload.channelId || 'chn_general',\n    card: {\n      schemaVersion: 'a2ui/card-v1',\n      title: '通知标题',\n      tone: 'info',\n      fields: [{ label: '状态', value: '已完成' }],\n      body: '详情内容'\n    }\n  });\n}\n`,
  },
  {
    label: '读取本机真实待办',
    code: `\nconst tRes = await ctx.actions.invoke('official.tasks', 'list_tasks', {}, principal);\nconst tasks = (tRes && Array.isArray(tRes.tasks)) ? tRes.tasks : [];\n`,
  },
  {
    label: '读取本机真实文档',
    code: `\nconst dRes = await ctx.actions.invoke('official.docs', 'list_documents', {}, principal);\nconst docs = (dRes && Array.isArray(dRes.documents)) ? dRes.documents : [];\n`,
  },
  {
    label: '调用本机 AI 汇总',
    code: `\nconst ai = ctx.capabilities.get('cap:ai-gateway/v1');\nif (ai && typeof ai.complete === 'function') {\n  const out = await ai.complete({ prompt: '请帮我总结以下数据：...', system: '你是数据分析助手' });\n  ctx.logger.info('AI summary', { text: out.text });\n}\n`,
  },
];

export function StudioDeveloperDrawer({
  sourceCode,
  pluginId,
  sandboxState,
  scanReport,
  permissionDiff,
  canPublishHub,
  savingCode,
  onSourceChange,
  onSaveAndReload,
  onInvokeAction,
  onInvokeTool,
  onPublishHub,
  onExportJs,
}: {
  sourceCode: string;
  pluginId: string;
  sandboxState: StudioSandboxStateDto | null;
  scanReport: { passed: boolean; score: number; findings: Array<{ severity: string; ruleId: string; message: string }> } | null;
  permissionDiff: { addedPermissions: string[]; addedHosts: string[]; requiresReconsent: boolean } | null;
  canPublishHub: boolean;
  savingCode: boolean;
  onSourceChange: (next: string) => void;
  onSaveAndReload: () => Promise<void>;
  onInvokeAction: (action: string, payload: Record<string, unknown>, role: 'owner' | 'manager' | 'member' | 'intern') => Promise<unknown>;
  onInvokeTool: (tool: string, args: Record<string, unknown>, role: 'owner' | 'manager' | 'member' | 'intern') => Promise<unknown>;
  onPublishHub: () => Promise<void>;
  onExportJs: () => void;
}) {
  const { l } = useI18n();
  const [devTab, setDevTab] = useState<'code' | 'db' | 'trace' | 'playground' | 'security'>('code');
  const [selectedTable, setSelectedTable] = useState<string>('');
  const [playKind, setPlayKind] = useState<'action' | 'tool'>('action');
  const [playTarget, setPlayTarget] = useState<string>('');
  const [playRole, setPlayRole] = useState<'owner' | 'manager' | 'member' | 'intern'>('owner');
  const [playJson, setPlayJson] = useState<string>('{}');
  const [playResult, setPlayResult] = useState<string>('');
  const [playBusy, setPlayBusy] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const lines = sourceCode.split('\n');
  const actions = sandboxState?.registeredActions ?? [];
  const tools = sandboxState?.registeredTools ?? [];
  const effectiveTarget =
    playTarget || (playKind === 'action' ? actions[0] ?? 'render_page' : tools[0] ?? '');

  const tables = sandboxState?.tables ?? [];
  const activeTable = tables.find((t) => t.tableName === selectedTable) ?? tables[0] ?? null;

  const insertSnippet = (snippet: string) => {
    const el = textareaRef.current;
    if (!el) {
      onSourceChange(sourceCode + snippet);
      return;
    }
    const start = el.selectionStart ?? sourceCode.length;
    const end = el.selectionEnd ?? sourceCode.length;
    const next = sourceCode.slice(0, start) + snippet + sourceCode.slice(end);
    onSourceChange(next);
  };

  const handleRunPlayground = async () => {
    if (!effectiveTarget) return;
    setPlayBusy(true);
    try {
      const parsed = JSON.parse(playJson || '{}') as Record<string, unknown>;
      const res =
        playKind === 'action'
          ? await onInvokeAction(effectiveTarget, parsed, playRole)
          : await onInvokeTool(effectiveTarget, parsed, playRole);
      setPlayResult(JSON.stringify(res, null, 2));
    } catch (err) {
      setPlayResult(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setPlayBusy(false);
    }
  };

  return (
    <div className="border-t border-slate-800 bg-slate-950/95 flex flex-col h-[340px] shrink-0">
      {/* DevTabs Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b border-slate-800 bg-slate-900/80">
        <div className="flex items-center gap-1 overflow-x-auto">
          {[
            { id: 'code' as const, icon: Code2, label: l('源码编辑', 'Source Code') },
            {
              id: 'db' as const,
              icon: Database,
              label: `${l('沙箱数据库', 'Live DB')} (${tables.reduce((s, t) => s + t.rowCount, 0)})`,
            },
            {
              id: 'trace' as const,
              icon: Activity,
              label: `${l('SQL 与日志', 'SQL & Logs')} (${sandboxState?.traces.length ?? 0})`,
            },
            { id: 'playground' as const, icon: Terminal, label: l('接口 / 工具调试', 'Playground') },
            { id: 'security' as const, icon: ShieldCheck, label: l('安全与发布', 'Security & Hub') },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setDevTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap cursor-pointer transition ${
                  devTab === t.id
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800'
                }`}
              >
                <Icon className="w-3.5 h-3.5" /> {t.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          {devTab === 'code' && (
            <>
              <button
                type="button"
                onClick={onExportJs}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 cursor-pointer"
              >
                <Download className="w-3 h-3" /> {l('导出 .js', 'Export .js')}
              </button>
              <button
                type="button"
                disabled={savingCode}
                onClick={() => void onSaveAndReload()}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-[11px] font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3 h-3" /> {savingCode ? l('重载中...', 'Reloading...') : l('保存并热重载 (⌘S)', 'Save & Reload')}
              </button>
            </>
          )}
        </div>
      </div>

      {/* DevTab Body */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {devTab === 'code' && (
          <div className="h-full flex flex-col">
            <div className="flex items-center gap-1.5 px-3 py-1 border-b border-slate-800/80 bg-slate-900/40 overflow-x-auto">
              <Wrench className="w-3 h-3 text-slate-500 shrink-0" />
              <span className="text-[10px] text-slate-500 shrink-0">{l('快捷插入：', 'Snippets:')}</span>
              {SDK_SNIPPETS.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  onClick={() => insertSnippet(s.code)}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300 whitespace-nowrap cursor-pointer"
                >
                  + {s.label}
                </button>
              ))}
            </div>
            <div className="flex-1 min-h-0 flex overflow-hidden">
              <div className="w-10 bg-slate-950 border-r border-slate-800/80 py-2 text-right pr-2 font-mono text-[11px] leading-5 text-slate-600 select-none overflow-hidden">
                {lines.slice(0, 600).map((_, i) => (
                  <div key={i}>{i + 1}</div>
                ))}
              </div>
              <textarea
                ref={textareaRef}
                value={sourceCode}
                spellCheck={false}
                onChange={(e) => onSourceChange(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault();
                    void onSaveAndReload();
                  } else if (e.key === 'Tab') {
                    e.preventDefault();
                    const el = e.currentTarget;
                    const start = el.selectionStart;
                    const end = el.selectionEnd;
                    const next = sourceCode.slice(0, start) + '  ' + sourceCode.slice(end);
                    onSourceChange(next);
                    requestAnimationFrame(() => {
                      el.selectionStart = el.selectionEnd = start + 2;
                    });
                  }
                }}
                className="flex-1 h-full bg-slate-950 text-slate-200 font-mono text-xs leading-5 p-2 resize-none focus:outline-none overflow-auto"
              />
            </div>
          </div>
        )}

        {devTab === 'db' && (
          <div className="h-full flex">
            <div className="w-44 border-r border-slate-800 p-2 space-y-1 overflow-y-auto bg-slate-900/40">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 px-2 py-1">
                {l('实时数据表', 'Live Tables')}
              </div>
              {tables.length === 0 && (
                <div className="text-[11px] text-slate-500 px-2 py-4">{l('暂无表', 'No tables yet')}</div>
              )}
              {tables.map((t) => (
                <button
                  key={t.tableName}
                  type="button"
                  onClick={() => setSelectedTable(t.tableName)}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between cursor-pointer ${
                    activeTable?.tableName === t.tableName
                      ? 'bg-indigo-600/20 text-indigo-300 border border-indigo-500/40'
                      : 'text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <span className="truncate font-mono">{t.tableName}</span>
                  <span className="text-[10px] font-mono text-slate-400">{t.rowCount}</span>
                </button>
              ))}
            </div>
            <div className="flex-1 overflow-auto p-3">
              {!activeTable ? (
                <div className="text-xs text-slate-500 py-8 text-center">
                  {l('在上方实时预览里新增一条记录后，这里会立刻展示真实 PostgreSQL 落库数据。', 'Create a record in Live Preview above to inspect real PostgreSQL rows here.')}
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="text-xs text-slate-400 font-mono">
                    {activeTable.tableName} · {activeTable.rowCount} {l('行', 'rows')}
                  </div>
                  <div className="overflow-x-auto rounded-lg border border-slate-800">
                    <table className="w-full text-left text-[11px] font-mono">
                      <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                        <tr>
                          {activeTable.columns.map((c) => (
                            <th key={c} className="px-2.5 py-1.5 whitespace-nowrap">
                              {c}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {activeTable.rows.length === 0 && (
                          <tr>
                            <td colSpan={Math.max(1, activeTable.columns.length)} className="px-3 py-6 text-center text-slate-500">
                              {l('表已创建，暂无数据行', 'Table ready, 0 rows yet')}
                            </td>
                          </tr>
                        )}
                        {activeTable.rows.map((row, rIdx) => (
                          <tr key={rIdx} className="hover:bg-slate-900/60">
                            {activeTable.columns.map((col) => (
                              <td key={col} className="px-2.5 py-1.5 text-slate-200 max-w-[220px] truncate">
                                {typeof row[col] === 'object' && row[col] !== null
                                  ? JSON.stringify(row[col])
                                  : String(row[col] ?? '')}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {devTab === 'trace' && (
          <div className="h-full overflow-y-auto p-2.5 space-y-1.5 font-mono text-[11px]">
            {(sandboxState?.traces ?? []).length === 0 && (
              <div className="text-xs text-slate-500 text-center py-8">{l('暂无运行日志', 'No trace logs yet')}</div>
            )}
            {(sandboxState?.traces ?? []).map((tr) => (
              <div
                key={tr.id}
                className={`rounded-lg border px-2.5 py-1.5 flex items-start justify-between gap-3 ${
                  tr.ok
                    ? tr.intercepted
                      ? 'border-amber-500/30 bg-amber-950/20 text-amber-200'
                      : 'border-slate-800 bg-slate-900/60 text-slate-200'
                    : 'border-rose-500/40 bg-rose-950/30 text-rose-200'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="px-1.5 py-0.2 rounded bg-slate-800 text-[10px] uppercase text-slate-400">
                      {tr.kind}
                    </span>
                    <span className="truncate">{tr.label}</span>
                  </div>
                  {tr.detail && <div className="text-[10px] text-slate-400 mt-0.5 break-all">{tr.detail}</div>}
                </div>
                {typeof tr.durationMs === 'number' && (
                  <span className="text-[10px] text-slate-500 shrink-0">{tr.durationMs}ms</span>
                )}
              </div>
            ))}
          </div>
        )}

        {devTab === 'playground' && (
          <div className="h-full grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-800">
            <div className="p-3 flex flex-col gap-2 overflow-y-auto">
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  value={playKind}
                  onChange={(e) => {
                    setPlayKind(e.target.value as 'action' | 'tool');
                    setPlayTarget('');
                  }}
                  className="rounded-md bg-slate-900 border border-slate-700 px-2 py-1 text-xs text-white"
                >
                  <option value="action">Action</option>
                  <option value="tool">AI Tool</option>
                </select>
                <select
                  value={effectiveTarget}
                  onChange={(e) => setPlayTarget(e.target.value)}
                  className="flex-1 min-w-[120px] rounded-md bg-slate-900 border border-slate-700 px-2 py-1 text-xs text-white font-mono"
                >
                  {(playKind === 'action' ? actions : tools).map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
                <select
                  value={playRole}
                  onChange={(e) => setPlayRole(e.target.value as 'owner' | 'manager' | 'member' | 'intern')}
                  className="rounded-md bg-slate-900 border border-slate-700 px-2 py-1 text-xs text-white"
                >
                  <option value="owner">Owner</option>
                  <option value="manager">Manager</option>
                  <option value="member">Member</option>
                  <option value="intern">Intern</option>
                </select>
                <button
                  type="button"
                  disabled={playBusy || !effectiveTarget}
                  onClick={() => void handleRunPlayground()}
                  className="inline-flex items-center gap-1 px-3 py-1 rounded-md bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  <Play className="w-3 h-3" /> {playBusy ? '...' : l('执行', 'Run')}
                </button>
              </div>
              <textarea
                value={playJson}
                onChange={(e) => setPlayJson(e.target.value)}
                rows={7}
                spellCheck={false}
                placeholder='{"tab": "all"}'
                className="flex-1 w-full rounded-lg bg-slate-900 border border-slate-800 p-2 font-mono text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
              />
            </div>
            <div className="p-3 overflow-auto bg-slate-950">
              <div className="text-[10px] uppercase tracking-wider text-slate-500 mb-1.5">
                {l('返回结果 (JSON)', 'Response JSON')}
              </div>
              <pre className="text-[11px] font-mono text-emerald-300 whitespace-pre-wrap break-all">
                {playResult || l('// 点击左侧「执行」测试任意 Action 或 AI 工具', '// Click Run to invoke an Action or AI Tool')}
              </pre>
            </div>
          </div>
        )}

        {devTab === 'security' && (
          <div className="h-full overflow-y-auto p-3.5 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-mono text-slate-400">{pluginId}</span>
                {scanReport && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                      scanReport.passed
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/40'
                        : 'bg-rose-500/15 text-rose-300 border border-rose-500/40'
                    }`}
                  >
                    {l('静态安全评分', 'Security Score')}: {scanReport.score}/100
                  </span>
                )}
              </div>
              {canPublishHub && (
                <button
                  type="button"
                  onClick={() => void onPublishHub()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs text-slate-200 cursor-pointer"
                >
                  <Globe className="w-3.5 h-3.5 text-indigo-400" />
                  <Upload className="w-3 h-3" /> {l('推送到中心 Hub 插件市场', 'Publish to Central Hub')}
                </button>
              )}
            </div>

            {permissionDiff && (permissionDiff.addedPermissions.length > 0 || permissionDiff.addedHosts.length > 0) && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 p-2.5 space-y-1">
                <div className="font-semibold text-amber-300">{l('申请的工作空间权限 / 外网白名单', 'Requested Workspace Permissions / Hosts')}</div>
                <div className="flex flex-wrap gap-1.5">
                  {permissionDiff.addedPermissions.map((p) => (
                    <span key={p} className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-200 font-mono text-[11px]">
                      {p}
                    </span>
                  ))}
                  {permissionDiff.addedHosts.map((h) => (
                    <span key={h} className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-200 font-mono text-[11px]">
                      host:{h}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {scanReport && scanReport.findings.length > 0 ? (
              <div className="space-y-1.5">
                {scanReport.findings.map((f, idx) => (
                  <div
                    key={idx}
                    className={`rounded-lg border px-3 py-2 ${
                      f.severity === 'critical'
                        ? 'border-rose-500/40 bg-rose-950/30 text-rose-200'
                        : 'border-slate-800 bg-slate-900/60 text-slate-300'
                    }`}
                  >
                    <span className="font-mono text-[10px] mr-2">[{f.ruleId}]</span>
                    {f.message}
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-emerald-300/90 text-xs">
                {l('✅ 静态安全扫描未发现风险项，符合 NebulaLoom 沙箱隔离规范。', '✅ No security findings detected.')}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
