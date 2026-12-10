import { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CheckSquare,
  Download,
  FileSpreadsheet,
  FormInput,
  GanttChart,
  Kanban,
  Link2,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Star,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { invokePluginAction, type BootstrapData } from '../api';
import { useI18n } from '../i18n';

interface BaseSelectOption {
  value: string;
  label: string;
  color: string;
}

interface BaseFieldDef {
  id: string;
  name: string;
  type:
    | 'text'
    | 'number'
    | 'select'
    | 'multi_select'
    | 'person'
    | 'date'
    | 'checkbox'
    | 'url'
    | 'status'
    | 'rating'
    | 'formula';
  width?: number;
  required?: boolean;
  options?: BaseSelectOption[];
  formula?: string;
  unit?: string;
}

interface BaseViewDef {
  id: string;
  name: string;
  type: 'grid' | 'kanban' | 'timeline' | 'form';
  groupByFieldId?: string;
  startDateFieldId?: string;
  endDateFieldId?: string;
}

interface BaseTable {
  id: string;
  name: string;
  icon: string;
  description: string;
  fields: BaseFieldDef[];
  views: BaseViewDef[];
  formConfig: {
    enabled: boolean;
    headline: string;
    description: string;
    submitLabel: string;
    notifyChannelId?: string | null;
  };
  recordCount?: number;
}

interface BaseRecord {
  id: string;
  tableId: string;
  values: Record<string, unknown>;
  computed: Record<string, unknown>;
  createdByName: string;
  updatedAt: string;
}

interface BaseStats {
  totalRecords: number;
  numericSummaries: Array<{ fieldId: string; fieldName: string; sum: number; avg: number; count: number }>;
  statusBreakdowns: Array<{ fieldId: string; fieldName: string; counts: Record<string, number> }>;
}

interface BaseTemplate {
  key: string;
  name: string;
  icon: string;
  description: string;
  fieldCount: number;
}

interface LinkedEntity {
  id: string;
  relation: string;
  preview?: { title: string; subtitle?: string; route?: string; badge?: { text: string } };
}

const OPTION_COLOR_CLASS: Record<string, string> = {
  slate: 'bg-slate-500/20 text-slate-200 border-slate-500/35',
  blue: 'bg-sky-500/20 text-sky-200 border-sky-500/35',
  indigo: 'bg-indigo-500/20 text-indigo-200 border-indigo-500/35',
  amber: 'bg-amber-500/20 text-amber-200 border-amber-500/35',
  emerald: 'bg-emerald-500/20 text-emerald-200 border-emerald-500/35',
  rose: 'bg-rose-500/20 text-rose-200 border-rose-500/35',
};

export function BaseView({
  bootstrap,
  realtimeTick,
  onNavigate,
  onToast,
}: {
  bootstrap: BootstrapData;
  realtimeTick: number;
  onNavigate: (route: string) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l } = useI18n();
  const [tables, setTables] = useState<BaseTable[]>([]);
  const [templates, setTemplates] = useState<BaseTemplate[]>([]);
  const [activeTableId, setActiveTableId] = useState<string>('');
  const [table, setTable] = useState<BaseTable | null>(null);
  const [records, setRecords] = useState<BaseRecord[]>([]);
  const [stats, setStats] = useState<BaseStats | null>(null);
  const [activeViewType, setActiveViewType] = useState<'grid' | 'kanban' | 'timeline' | 'form'>('grid');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  // Modals & drawers
  const [createTableOpen, setCreateTableOpen] = useState(false);
  const [newTableName, setNewTableName] = useState('');
  const [newTableTemplate, setNewTableTemplate] = useState<string>('project_tracker');

  const [addFieldOpen, setAddFieldOpen] = useState(false);
  const [newFieldName, setNewFieldName] = useState('');
  const [newFieldType, setNewFieldType] = useState<BaseFieldDef['type']>('text');
  const [newFieldFormula, setNewFieldFormula] = useState('');

  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [selectedLinks, setSelectedLinks] = useState<LinkedEntity[]>([]);
  const [channels, setChannels] = useState<Array<{ id: string; name: string }>>([]);
  const [shareChannelId, setShareChannelId] = useState('');

  const [aiSummary, setAiSummary] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);

  // Form submission state
  const [formValues, setFormValues] = useState<Record<string, unknown>>({});
  const [formNotifyChannel, setFormNotifyChannel] = useState('');
  const [submittingForm, setSubmittingForm] = useState(false);

  const loadTables = async (preferId?: string) => {
    try {
      const [listRes, tplRes] = await Promise.all([
        invokePluginAction<{ tables: BaseTable[] }>('official.base', 'list_tables', {}),
        invokePluginAction<{ templates: BaseTemplate[] }>('official.base', 'list_templates', {}),
      ]);
      setTables(listRes.result.tables ?? []);
      setTemplates(tplRes.result.templates ?? []);
      const nextId = preferId || activeTableId || listRes.result.tables?.[0]?.id || '';
      if (nextId && nextId !== activeTableId) {
        setActiveTableId(nextId);
      }
      if (!nextId) setLoading(false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('加载多维表格失败', 'Failed to load Base tables'), 'error');
      setLoading(false);
    }
  };

  const loadActiveTable = async (tableId: string, q?: string) => {
    if (!tableId) return;
    setLoading(true);
    try {
      const res = await invokePluginAction<{ table: BaseTable; records: BaseRecord[]; stats: BaseStats }>(
        'official.base',
        'get_table',
        { tableId, search: q ?? search }
      );
      setTable(res.result.table);
      setRecords(res.result.records ?? []);
      setStats(res.result.stats ?? null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('加载数据表失败', 'Failed to load table'), 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadTables();
    void invokePluginAction<{ channels: Array<{ id: string; name: string }> }>('official.im', 'list_channels', {})
      .then((res) => {
        setChannels(res.result.channels ?? []);
        if (res.result.channels?.[0]) setShareChannelId(res.result.channels[0].id);
      })
      .catch(() => {});
  }, [bootstrap.principal?.workspaceId]);

  useEffect(() => {
    if (activeTableId) {
      void loadActiveTable(activeTableId);
    }
  }, [activeTableId, realtimeTick]);

  const selectedRecord = useMemo(
    () => records.find((r) => r.id === selectedRecordId) ?? null,
    [records, selectedRecordId]
  );

  useEffect(() => {
    if (!selectedRecordId) {
      setSelectedLinks([]);
      return;
    }
    void invokePluginAction<{ linkedEntities?: LinkedEntity[] }>('official.base', 'get_record', {
      recordId: selectedRecordId,
    })
      .then((res) => setSelectedLinks(res.result.linkedEntities ?? []))
      .catch(() => setSelectedLinks([]));
  }, [selectedRecordId, realtimeTick]);

  const handleCreateTable = async () => {
    try {
      const res = await invokePluginAction<{ table: BaseTable }>('official.base', 'create_table', {
        name: newTableName.trim() || undefined,
        templateKey: newTableTemplate || undefined,
        includeSampleRows: true,
      });
      setCreateTableOpen(false);
      setNewTableName('');
      await loadTables(res.result.table.id);
      setActiveTableId(res.result.table.id);
      onToast(l(`已创建多维表「${res.result.table.name}」`, `Created Base "${res.result.table.name}"`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('创建失败', 'Create failed'), 'error');
    }
  };

  const handleAddField = async () => {
    if (!table || !newFieldName.trim()) return;
    try {
      await invokePluginAction('official.base', 'add_field', {
        tableId: table.id,
        name: newFieldName.trim(),
        type: newFieldType,
        formula: newFieldType === 'formula' ? newFieldFormula.trim() : undefined,
      });
      setAddFieldOpen(false);
      setNewFieldName('');
      setNewFieldFormula('');
      await loadActiveTable(table.id);
      onToast(l('已添加新字段', 'Field added'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('添加字段失败', 'Failed to add field'), 'error');
    }
  };

  const handleAddQuickRecord = async (initialValues: Record<string, unknown> = {}) => {
    if (!table) return;
    const primary = table.fields.find((f) => f.type === 'text') ?? table.fields[0];
    const defaults: Record<string, unknown> = { ...initialValues };
    if (primary && !defaults[primary.id]) {
      defaults[primary.id] = l('新记录', 'New Record');
    }
    const statusField = table.fields.find((f) => f.type === 'status' || f.type === 'select');
    if (statusField && !defaults[statusField.id] && statusField.options?.[0]) {
      defaults[statusField.id] = statusField.options[0].value;
    }
    try {
      const res = await invokePluginAction<{ record: BaseRecord }>('official.base', 'create_record', {
        tableId: table.id,
        values: defaults,
      });
      await loadActiveTable(table.id);
      setSelectedRecordId(res.result.record.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('新建记录失败', 'Failed to create record'), 'error');
    }
  };

  const handleCellUpdate = async (recordId: string, fieldId: string, value: unknown) => {
    if (!table) return;
    try {
      const res = await invokePluginAction<{ record: BaseRecord }>('official.base', 'update_record', {
        recordId,
        values: { [fieldId]: value },
      });
      setRecords((prev) => prev.map((r) => (r.id === recordId ? res.result.record : r)));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('保存单元格失败', 'Failed to update cell'), 'error');
    }
  };

  const handleDeleteRecord = async (recordId: string) => {
    if (!table) return;
    try {
      await invokePluginAction('official.base', 'delete_record', { recordId });
      if (selectedRecordId === recordId) setSelectedRecordId(null);
      await loadActiveTable(table.id);
      onToast(l('记录已删除', 'Record deleted'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('删除失败', 'Delete failed'), 'error');
    }
  };

  const handleSubmitForm = async () => {
    if (!table) return;
    setSubmittingForm(true);
    try {
      await invokePluginAction('official.base', 'submit_form', {
        tableId: table.id,
        values: formValues,
        notifyChannelId: formNotifyChannel || undefined,
      });
      setFormValues({});
      await loadActiveTable(table.id);
      onToast(l('表单提交成功，已自动写入多维表格', 'Form submitted and saved to table'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('提交失败', 'Submission failed'), 'error');
    } finally {
      setSubmittingForm(false);
    }
  };

  const handleExportCsv = async () => {
    if (!table) return;
    try {
      const res = await invokePluginAction<{ filename: string; csv: string }>('official.base', 'export_csv', {
        tableId: table.id,
      });
      const blob = new Blob([res.result.csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.result.filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('导出 CSV 失败', 'CSV export failed'), 'error');
    }
  };

  const handleAiSummarize = async () => {
    if (!table) return;
    setAiLoading(true);
    try {
      const res = await invokePluginAction<{ summary: string }>('official.base', 'ai_summarize_table', {
        tableId: table.id,
      });
      setAiSummary(res.result.summary);
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('AI 洞察生成失败', 'AI summary failed'), 'error');
    } finally {
      setAiLoading(false);
    }
  };

  const handleConvert = async (kind: 'task' | 'event' | 'chat') => {
    if (!selectedRecord) return;
    try {
      if (kind === 'task') {
        await invokePluginAction('official.base', 'convert_to_task', { recordId: selectedRecord.id });
        onToast(l('已转为团队待办并建立双向关联', 'Converted to team task & linked'));
      } else if (kind === 'event') {
        await invokePluginAction('official.base', 'convert_to_event', { recordId: selectedRecord.id });
        onToast(l('已预约评审日程并建立双向关联', 'Scheduled calendar event & linked'));
      } else {
        if (!shareChannelId) {
          onToast(l('请先选择目标群聊', 'Select a target channel first'), 'error');
          return;
        }
        await invokePluginAction('official.base', 'share_to_chat', {
          recordId: selectedRecord.id,
          channelId: shareChannelId,
        });
        onToast(l('已作为结构化卡片分享至群聊', 'Shared record card to chat'));
      }
      const detail = await invokePluginAction<{ linkedEntities?: LinkedEntity[] }>('official.base', 'get_record', {
        recordId: selectedRecord.id,
      });
      setSelectedLinks(detail.result.linkedEntities ?? []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('跨插件联动失败', 'Cross-plugin action failed'), 'error');
    }
  };

  const kanbanField = useMemo(() => {
    if (!table) return null;
    const explicit = table.views.find((v) => v.type === 'kanban')?.groupByFieldId;
    return (
      table.fields.find((f) => f.id === explicit) ??
      table.fields.find((f) => f.type === 'status' || f.type === 'select') ??
      null
    );
  }, [table]);

  const timelineFields = useMemo(() => {
    if (!table) return { start: null as BaseFieldDef | null, end: null as BaseFieldDef | null };
    const dateFields = table.fields.filter((f) => f.type === 'date');
    return {
      start: dateFields[0] ?? null,
      end: dateFields[1] ?? dateFields[0] ?? null,
    };
  }, [table]);

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row bg-slate-950 text-slate-100">
      {/* Left table switcher */}
      <aside className="w-full md:w-60 shrink-0 border-b md:border-b-0 md:border-r border-slate-800/80 bg-slate-900/50 flex flex-col">
        <div className="flex items-center justify-between px-3.5 py-3 border-b border-slate-800/70">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <Table2 className="h-4 w-4 text-indigo-400" />
            <span>{l('多维表格', 'Multi-Base')}</span>
          </div>
          <button
            onClick={() => setCreateTableOpen(true)}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-500 transition"
          >
            <Plus className="h-3.5 w-3.5" />
            {l('新建', 'New')}
          </button>
        </div>
        <div className="flex md:flex-col gap-1 p-2 overflow-x-auto md:overflow-y-auto">
          {tables.map((t) => (
            <button
              key={t.id}
              onClick={() => {
                setActiveTableId(t.id);
                setSelectedRecordId(null);
                setAiSummary(null);
              }}
              className={`flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs transition shrink-0 md:shrink ${
                activeTableId === t.id
                  ? 'bg-indigo-600/20 text-indigo-200 border border-indigo-500/40'
                  : 'text-slate-300 hover:bg-slate-800/70 border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2 truncate">
                <span>{t.icon}</span>
                <span className="truncate font-medium">{t.name}</span>
              </span>
              <span className="rounded-full bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                {t.recordCount ?? 0}
              </span>
            </button>
          ))}
        </div>
      </aside>

      {/* Main workspace */}
      <main className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-800/80 bg-slate-900/30">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="text-lg">{table?.icon ?? '📊'}</span>
            <div className="min-w-0">
              <h1 className="text-sm font-semibold truncate">{table?.name ?? l('多维表格', 'Base')}</h1>
              {table?.description && (
                <p className="text-[11px] text-slate-400 truncate max-w-md">{table.description}</p>
              )}
            </div>
          </div>

          {/* 4-View Switcher */}
          <div className="flex items-center gap-1 rounded-xl bg-slate-900/90 p-1 border border-slate-800">
            {[
              { id: 'grid', label: l('表格', 'Grid'), icon: FileSpreadsheet },
              { id: 'kanban', label: l('看板', 'Kanban'), icon: Kanban },
              { id: 'timeline', label: l('甘特', 'Timeline'), icon: GanttChart },
              { id: 'form', label: l('表单', 'Form'), icon: FormInput },
            ].map((v) => {
              const Icon = v.icon;
              return (
                <button
                  key={v.id}
                  onClick={() => setActiveViewType(v.id as typeof activeViewType)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                    activeViewType === v.id
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/70'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{v.label}</span>
                </button>
              );
            })}
          </div>

          {/* Actions */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  if (activeTableId) void loadActiveTable(activeTableId, e.target.value);
                }}
                placeholder={l('筛选记录...', 'Filter records...')}
                className="w-36 sm:w-44 rounded-lg border border-slate-800 bg-slate-900 pl-8 pr-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
              />
            </div>
            <button
              onClick={() => setAddFieldOpen(true)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" />
              {l('加字段', 'Field')}
            </button>
            <button
              onClick={() => void handleAiSummarize()}
              disabled={aiLoading}
              className="inline-flex items-center gap-1 rounded-lg border border-violet-500/40 bg-violet-600/20 px-2.5 py-1.5 text-xs text-violet-200 hover:bg-violet-600/30"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {aiLoading ? l('分析中...', 'Analyzing...') : l('AI 洞察', 'AI Insights')}
            </button>
            <button
              onClick={() => void handleExportCsv()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              title={l('导出 CSV', 'Export CSV')}
            >
              <Download className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => void handleAddQuickRecord()}
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
            >
              <Plus className="h-3.5 w-3.5" />
              {l('新增记录', 'Add Row')}
            </button>
          </div>
        </div>

        {/* AI Insights banner */}
        {aiSummary && (
          <div className="mx-4 mt-3 rounded-xl border border-violet-500/35 bg-violet-950/35 p-3.5 text-xs text-slate-200 relative">
            <button
              onClick={() => setAiSummary(null)}
              className="absolute right-2.5 top-2.5 rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
            <div className="flex items-center gap-1.5 font-semibold text-violet-300 mb-1.5">
              <Sparkles className="h-3.5 w-3.5" />
              {l('AI 多维表数据洞察', 'AI Base Insights')}
            </div>
            <pre className="whitespace-pre-wrap font-sans leading-relaxed text-slate-200">{aiSummary}</pre>
          </div>
        )}

        {/* Content body */}
        <div className="flex-1 min-h-0 overflow-auto p-4">
          {loading ? (
            <div className="flex items-center justify-center h-48 text-slate-400 text-xs gap-2">
              <RefreshCw className="h-4 w-4 animate-spin" />
              {l('正在加载多维数据...', 'Loading multi-dimensional records...')}
            </div>
          ) : !table ? (
            <div className="text-center py-16 text-slate-400 text-sm">
              {l('尚未创建多维表格，点击左上角新建一个吧', 'No Base tables yet. Click New to start.')}
            </div>
          ) : activeViewType === 'grid' ? (
            /* ─── GRID VIEW ─── */
            <div className="rounded-xl border border-slate-800 bg-slate-900/50 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-900/90 text-slate-400">
                      <th className="w-10 px-2.5 py-2.5 text-center font-medium">#</th>
                      {table.fields.map((f) => (
                        <th
                          key={f.id}
                          style={{ minWidth: f.width ?? 130 }}
                          className="px-3 py-2.5 text-left font-medium border-l border-slate-800/70"
                        >
                          <div className="flex items-center gap-1.5">
                            <span>{f.name}</span>
                            {f.type === 'formula' && (
                              <span className="rounded bg-violet-500/20 px-1 py-0.5 text-[10px] text-violet-300">
                                fx
                              </span>
                            )}
                          </div>
                        </th>
                      ))}
                      <th className="w-20 px-2 py-2.5 text-center border-l border-slate-800/70">
                        {l('详情', 'Open')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {records.map((rec, idx) => (
                      <tr
                        key={rec.id}
                        className={`border-b border-slate-800/60 hover:bg-slate-800/35 transition ${
                          selectedRecordId === rec.id ? 'bg-indigo-950/35' : ''
                        }`}
                      >
                        <td className="px-2.5 py-2 text-center text-slate-500">{idx + 1}</td>
                        {table.fields.map((f) => {
                          const val = f.type === 'formula' ? rec.computed[f.id] : rec.values[f.id];
                          return (
                            <td key={f.id} className="px-2.5 py-1.5 border-l border-slate-800/50">
                              {f.type === 'formula' ? (
                                <span className="inline-flex items-center rounded-md bg-violet-500/15 border border-violet-500/30 px-2 py-0.5 font-mono text-violet-200">
                                  {val !== null && val !== undefined ? String(val) : '—'}
                                  {f.unit ? ` ${f.unit}` : ''}
                                </span>
                              ) : f.type === 'status' || f.type === 'select' ? (
                                <select
                                  value={String(val ?? '')}
                                  onChange={(e) => void handleCellUpdate(rec.id, f.id, e.target.value)}
                                  className={`rounded-md border px-2 py-1 text-xs focus:outline-none ${
                                    OPTION_COLOR_CLASS[
                                      f.options?.find((o) => o.value === String(val))?.color ?? 'slate'
                                    ] ?? 'bg-slate-800 border-slate-700 text-slate-200'
                                  }`}
                                >
                                  <option value="">—</option>
                                  {(f.options ?? []).map((o) => (
                                    <option key={o.value} value={o.value} className="bg-slate-900 text-slate-100">
                                      {o.label}
                                    </option>
                                  ))}
                                </select>
                              ) : f.type === 'checkbox' ? (
                                <input
                                  type="checkbox"
                                  checked={Boolean(val)}
                                  onChange={(e) => void handleCellUpdate(rec.id, f.id, e.target.checked)}
                                  className="h-4 w-4 rounded accent-indigo-500"
                                />
                              ) : f.type === 'rating' ? (
                                <div className="flex items-center gap-0.5">
                                  {[1, 2, 3, 4, 5].map((star) => (
                                    <button
                                      key={star}
                                      onClick={() => void handleCellUpdate(rec.id, f.id, star)}
                                      className="p-0.5"
                                    >
                                      <Star
                                        className={`h-3.5 w-3.5 ${
                                          Number(val ?? 0) >= star
                                            ? 'fill-amber-400 text-amber-400'
                                            : 'text-slate-600'
                                        }`}
                                      />
                                    </button>
                                  ))}
                                </div>
                              ) : f.type === 'date' ? (
                                <input
                                  type="date"
                                  defaultValue={String(val ?? '')}
                                  onBlur={(e) => {
                                    if (e.target.value !== String(val ?? '')) {
                                      void handleCellUpdate(rec.id, f.id, e.target.value);
                                    }
                                  }}
                                  className="w-full bg-transparent text-slate-200 focus:bg-slate-900 focus:outline-none rounded px-1 py-0.5"
                                />
                              ) : f.type === 'number' ? (
                                <input
                                  type="number"
                                  defaultValue={val !== null && val !== undefined ? String(val) : ''}
                                  onBlur={(e) => {
                                    const next = e.target.value === '' ? null : Number(e.target.value);
                                    if (next !== val) void handleCellUpdate(rec.id, f.id, next);
                                  }}
                                  className="w-full bg-transparent font-mono text-slate-100 focus:bg-slate-900 focus:outline-none rounded px-1 py-0.5"
                                />
                              ) : (
                                <input
                                  type="text"
                                  defaultValue={String(val ?? '')}
                                  onBlur={(e) => {
                                    if (e.target.value !== String(val ?? '')) {
                                      void handleCellUpdate(rec.id, f.id, e.target.value);
                                    }
                                  }}
                                  className="w-full bg-transparent text-slate-100 focus:bg-slate-900 focus:outline-none rounded px-1 py-0.5"
                                />
                              )}
                            </td>
                          );
                        })}
                        <td className="px-2 py-1.5 text-center border-l border-slate-800/50">
                          <button
                            onClick={() => setSelectedRecordId(rec.id)}
                            className="rounded-md bg-slate-800 px-2 py-1 text-[11px] text-indigo-300 hover:bg-indigo-600 hover:text-white transition"
                          >
                            {l('展开', 'Open')}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  {stats && stats.numericSummaries.length > 0 && (
                    <tfoot>
                      <tr className="bg-slate-900/90 border-t border-slate-800 text-[11px] text-slate-400">
                        <td className="px-2.5 py-2 text-center font-semibold">{stats.totalRecords}</td>
                        {table.fields.map((f) => {
                          const ns = stats.numericSummaries.find((x) => x.fieldId === f.id);
                          return (
                            <td key={f.id} className="px-2.5 py-2 border-l border-slate-800/60 font-mono">
                              {ns ? `Σ ${ns.sum} · μ ${ns.avg}` : ''}
                            </td>
                          );
                        })}
                        <td className="border-l border-slate-800/60" />
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </div>
          ) : activeViewType === 'kanban' ? (
            /* ─── KANBAN VIEW ─── */
            kanbanField ? (
              <div className="flex gap-3 overflow-x-auto pb-4 h-full">
                {(kanbanField.options ?? []).map((col) => {
                  const colRecs = records.filter((r) => String(r.values[kanbanField.id] ?? '') === col.value);
                  return (
                    <div
                      key={col.value}
                      className="w-72 shrink-0 flex flex-col rounded-xl border border-slate-800 bg-slate-900/55"
                    >
                      <div className="flex items-center justify-between px-3 py-2.5 border-b border-slate-800/80">
                        <span
                          className={`rounded-md border px-2 py-0.5 text-xs font-medium ${
                            OPTION_COLOR_CLASS[col.color] ?? OPTION_COLOR_CLASS.slate
                          }`}
                        >
                          {col.label}
                        </span>
                        <span className="text-xs text-slate-400">{colRecs.length}</span>
                      </div>
                      <div className="flex-1 overflow-y-auto p-2.5 space-y-2.5">
                        {colRecs.map((rec) => {
                          const primary = table.fields.find((f) => f.type === 'text') ?? table.fields[0];
                          const title = String(rec.values[primary?.id ?? ''] ?? l('未命名记录', 'Untitled'));
                          return (
                            <div
                              key={rec.id}
                              onClick={() => setSelectedRecordId(rec.id)}
                              className="cursor-pointer rounded-xl border border-slate-800 bg-slate-950/90 p-3 hover:border-indigo-500/50 transition space-y-2"
                            >
                              <div className="font-medium text-xs text-slate-100 leading-snug">{title}</div>
                              <div className="flex flex-wrap gap-1.5 text-[11px] text-slate-400">
                                {table.fields
                                  .filter((f) => f.id !== primary?.id && f.id !== kanbanField.id)
                                  .slice(0, 3)
                                  .map((f) => {
                                    const v = f.type === 'formula' ? rec.computed[f.id] : rec.values[f.id];
                                    if (v === undefined || v === null || v === '') return null;
                                    return (
                                      <span
                                        key={f.id}
                                        className="rounded bg-slate-900 border border-slate-800 px-1.5 py-0.5"
                                      >
                                        {f.name}: {String(v)}
                                      </span>
                                    );
                                  })}
                              </div>
                              <div
                                className="pt-1 flex items-center justify-between"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <select
                                  value={col.value}
                                  onChange={(e) => void handleCellUpdate(rec.id, kanbanField.id, e.target.value)}
                                  className="rounded border border-slate-800 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300"
                                >
                                  {(kanbanField.options ?? []).map((opt) => (
                                    <option key={opt.value} value={opt.value}>
                                      → {opt.label}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>
                          );
                        })}
                        <button
                          onClick={() => void handleAddQuickRecord({ [kanbanField.id]: col.value })}
                          className="w-full rounded-lg border border-dashed border-slate-700 py-1.5 text-xs text-slate-400 hover:border-indigo-500 hover:text-indigo-300 transition"
                        >
                          + {l('添加卡片', 'Add Card')}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-center py-16 text-slate-400 text-xs">
                {l('当前表缺少状态或单选字段，请先添加一个单选/状态字段以启用看板视图。', 'Add a status or select field to enable Kanban view.')}
              </div>
            )
          ) : activeViewType === 'timeline' ? (
            /* ─── TIMELINE / GANTT VIEW ─── */
            timelineFields.start ? (
              <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-3">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>
                    {l('甘特排期依据', 'Timeline Fields')}: {timelineFields.start.name} → {timelineFields.end?.name}
                  </span>
                  <span>{records.length} {l('条排期', 'items')}</span>
                </div>
                {(() => {
                  const items = records
                    .map((r) => {
                      const sStr = String(r.values[timelineFields.start!.id] ?? '');
                      const eStr = String(r.values[timelineFields.end!.id] ?? sStr);
                      const sMs = sStr ? Date.parse(sStr) : NaN;
                      const eMs = eStr ? Date.parse(eStr) : sMs;
                      const primary = table.fields.find((f) => f.type === 'text') ?? table.fields[0];
                      return {
                        rec: r,
                        title: String(r.values[primary?.id ?? ''] ?? 'Untitled'),
                        sStr,
                        eStr,
                        sMs,
                        eMs: Number.isFinite(eMs) ? Math.max(sMs, eMs) : sMs,
                      };
                    })
                    .filter((x) => Number.isFinite(x.sMs));
                  if (items.length === 0) {
                    return (
                      <div className="text-center py-10 text-xs text-slate-500">
                        {l('请先在记录中填写日期字段以渲染甘特时间线', 'Fill date fields on records to render the Gantt timeline')}
                      </div>
                    );
                  }
                  const minMs = Math.min(...items.map((i) => i.sMs)) - 86_400_000;
                  const maxMs = Math.max(...items.map((i) => i.eMs)) + 2 * 86_400_000;
                  const span = Math.max(86_400_000, maxMs - minMs);
                  return (
                    <div className="space-y-2.5">
                      {items.map((it) => {
                        const leftPct = Math.max(0, Math.min(92, ((it.sMs - minMs) / span) * 100));
                        const widthPct = Math.max(6, Math.min(100 - leftPct, ((it.eMs - it.sMs + 86_400_000) / span) * 100));
                        return (
                          <div
                            key={it.rec.id}
                            onClick={() => setSelectedRecordId(it.rec.id)}
                            className="grid grid-cols-12 items-center gap-3 cursor-pointer hover:bg-slate-800/40 rounded-lg px-2 py-1.5"
                          >
                            <div className="col-span-4 truncate text-xs font-medium text-slate-200">{it.title}</div>
                            <div className="col-span-8 relative h-7 rounded-lg bg-slate-950/80 border border-slate-800/80">
                              <div
                                style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                                className="absolute top-1 bottom-1 rounded-md bg-gradient-to-r from-indigo-600 to-sky-500 px-2 flex items-center text-[10px] font-medium text-white truncate shadow"
                                title={`${it.sStr} ~ ${it.eStr}`}
                              >
                                {it.sStr} → {it.eStr}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>
            ) : (
              <div className="text-center py-16 text-slate-400 text-xs">
                {l('当前表缺少日期字段，添加日期字段后即可使用甘特时间线视图。', 'Add a Date field to enable Timeline view.')}
              </div>
            )
          ) : (
            /* ─── FORM COLLECTION VIEW ─── */
            <div className="max-w-xl mx-auto rounded-2xl border border-slate-800 bg-slate-900/70 p-6 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-white">
                  {table.formConfig?.headline || table.name}
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  {table.formConfig?.description || l('提交后自动写入当前多维表格', 'Submissions automatically create rows in this table')}
                </p>
              </div>
              <div className="space-y-3">
                {table.fields
                  .filter((f) => f.type !== 'formula')
                  .map((f) => (
                    <div key={f.id} className="space-y-1">
                      <label className="text-xs font-medium text-slate-300">
                        {f.name} {f.required && <span className="text-rose-400">*</span>}
                      </label>
                      {f.type === 'status' || f.type === 'select' ? (
                        <select
                          value={String(formValues[f.id] ?? '')}
                          onChange={(e) => setFormValues((p) => ({ ...p, [f.id]: e.target.value }))}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                        >
                          <option value="">{l('请选择...', 'Select...')}</option>
                          {(f.options ?? []).map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      ) : f.type === 'checkbox' ? (
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={Boolean(formValues[f.id])}
                            onChange={(e) => setFormValues((p) => ({ ...p, [f.id]: e.target.checked }))}
                          />
                          <span className="text-xs text-slate-400">{l('是', 'Yes')}</span>
                        </div>
                      ) : (
                        <input
                          type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'}
                          value={String(formValues[f.id] ?? '')}
                          onChange={(e) => setFormValues((p) => ({ ...p, [f.id]: e.target.value }))}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                        />
                      )}
                    </div>
                  ))}
                {channels.length > 0 && (
                  <div className="space-y-1 pt-2 border-t border-slate-800">
                    <label className="text-xs text-slate-400">
                      {l('提交后可选通知群聊（推送结构化卡片）', 'Optional: notify chat channel on submit')}
                    </label>
                    <select
                      value={formNotifyChannel}
                      onChange={(e) => setFormNotifyChannel(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200"
                    >
                      <option value="">{l('不通知群聊', 'Do not notify')}</option>
                      {channels.map((c) => (
                        <option key={c.id} value={c.id}>
                          #{c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
              <button
                onClick={() => void handleSubmitForm()}
                disabled={submittingForm}
                className="w-full rounded-xl bg-indigo-600 py-2.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                {submittingForm ? l('提交中...', 'Submitting...') : table.formConfig?.submitLabel || l('提交记录', 'Submit')}
              </button>
            </div>
          )}
        </div>
      </main>

      {/* Right Record Detail & Protocol v2 Cross-Plugin Drawer */}
      {selectedRecord && table && (
        <aside className="w-full md:w-80 shrink-0 border-t md:border-t-0 md:border-l border-slate-800 bg-slate-900/90 flex flex-col overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
            <span className="text-xs font-semibold text-slate-100">{l('记录详情与跨插件联动', 'Record & Links')}</span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => void handleDeleteRecord(selectedRecord.id)}
                className="rounded p-1 text-rose-400 hover:bg-rose-500/15"
                title={l('删除记录', 'Delete record')}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => setSelectedRecordId(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* Cross-plugin actions */}
            <div className="space-y-2 rounded-xl border border-indigo-500/30 bg-indigo-950/25 p-3">
              <div className="text-[11px] font-semibold text-indigo-300">
                {l('一键跨插件流转 (Protocol v2)', 'Cross-Plugin Actions')}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  onClick={() => void handleConvert('task')}
                  className="inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1.5 text-[11px] text-slate-200 hover:border-indigo-400"
                >
                  <CheckSquare className="h-3 w-3 text-emerald-400" />
                  {l('转为待办', 'To Task')}
                </button>
                <button
                  onClick={() => void handleConvert('event')}
                  className="inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1.5 text-[11px] text-slate-200 hover:border-indigo-400"
                >
                  <Calendar className="h-3 w-3 text-sky-400" />
                  {l('预约评审', 'Schedule')}
                </button>
              </div>
              {channels.length > 0 && (
                <div className="flex items-center gap-1.5 pt-1">
                  <select
                    value={shareChannelId}
                    onChange={(e) => setShareChannelId(e.target.value)}
                    className="flex-1 min-w-0 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200"
                  >
                    {channels.map((c) => (
                      <option key={c.id} value={c.id}>
                        #{c.name}
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={() => void handleConvert('chat')}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] text-white hover:bg-indigo-500 shrink-0"
                  >
                    <Send className="h-3 w-3" />
                    {l('发群卡片', 'Share')}
                  </button>
                </div>
              )}
            </div>

            {/* Fields */}
            <div className="space-y-2.5">
              {table.fields.map((f) => {
                const v = f.type === 'formula' ? selectedRecord.computed[f.id] : selectedRecord.values[f.id];
                return (
                  <div key={f.id} className="space-y-1">
                    <div className="text-[11px] text-slate-400">{f.name}</div>
                    {f.type === 'formula' ? (
                      <div className="rounded-lg border border-violet-500/30 bg-violet-950/30 px-2.5 py-1.5 text-xs font-mono text-violet-200">
                        {String(v ?? '—')} <span className="text-[10px] text-violet-400">({f.formula})</span>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-slate-800 bg-slate-950/80 px-2.5 py-1.5 text-xs text-slate-200">
                        {typeof v === 'boolean' ? (v ? '✅' : '—') : String(v ?? '—')}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Linked Entities */}
            <div className="space-y-2 pt-3 border-t border-slate-800">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                <Link2 className="h-3.5 w-3.5 text-indigo-400" />
                {l('关联资产', 'Linked Entities')} ({selectedLinks.length})
              </div>
              {selectedLinks.length === 0 ? (
                <div className="text-[11px] text-slate-500">{l('暂无跨插件关联对象', 'No linked entities yet')}</div>
              ) : (
                selectedLinks.map((lk) => (
                  <button
                    key={lk.id}
                    onClick={() => lk.preview?.route && onNavigate(lk.preview.route)}
                    className="w-full text-left rounded-lg border border-slate-800 bg-slate-950/80 p-2 hover:border-indigo-500/40 transition"
                  >
                    <div className="text-xs font-medium text-indigo-200 truncate">
                      {lk.preview?.title || lk.relation}
                    </div>
                    {lk.preview?.subtitle && (
                      <div className="text-[10px] text-slate-400 truncate mt-0.5">{lk.preview.subtitle}</div>
                    )}
                  </button>
                ))
              )}
            </div>
          </div>
        </aside>
      )}

      {/* Create Table Modal */}
      {createTableOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{l('新建多维表格', 'Create Multi-Base Table')}</h3>
              <button onClick={() => setCreateTableOpen(false)} className="text-slate-400 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs text-slate-300">{l('表格名称（留空则使用模板名称）', 'Table Name (optional)')}</label>
              <input
                value={newTableName}
                onChange={(e) => setNewTableName(e.target.value)}
                placeholder={l('例如：Q4 客户上线追踪', 'e.g. Q4 Launch Tracker')}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
              />
            </div>
            <div className="space-y-2">
              <div className="text-xs text-slate-300">{l('选择模板', 'Choose Template')}</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {templates.map((t) => (
                  <button
                    key={t.key}
                    onClick={() => setNewTableTemplate(t.key)}
                    className={`rounded-xl border p-3 text-left transition ${
                      newTableTemplate === t.key
                        ? 'border-indigo-500 bg-indigo-600/20'
                        : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                    }`}
                  >
                    <div className="text-xs font-semibold text-slate-100">
                      {t.icon} {t.name}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1 line-clamp-2">{t.description}</div>
                  </button>
                ))}
                <button
                  onClick={() => setNewTableTemplate('')}
                  className={`rounded-xl border p-3 text-left transition ${
                    newTableTemplate === ''
                      ? 'border-indigo-500 bg-indigo-600/20'
                      : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-100">📄 {l('空白多维表', 'Blank Base')}</div>
                  <div className="text-[11px] text-slate-400 mt-1">{l('从零自定义字段与视图', 'Start from scratch')}</div>
                </button>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setCreateTableOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                onClick={() => void handleCreateTable()}
                className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
              >
                {l('立即创建', 'Create')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Field Modal */}
      {addFieldOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{l('添加字段', 'Add Field')}</h3>
              <button onClick={() => setAddFieldOpen(false)} className="text-slate-400 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <input
                value={newFieldName}
                onChange={(e) => setNewFieldName(e.target.value)}
                placeholder={l('字段名称', 'Field Name')}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
              />
              <select
                value={newFieldType}
                onChange={(e) => setNewFieldType(e.target.value as BaseFieldDef['type'])}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
              >
                <option value="text">{l('文本 (Text)', 'Text')}</option>
                <option value="number">{l('数值 (Number)', 'Number')}</option>
                <option value="status">{l('状态 (Status)', 'Status')}</option>
                <option value="select">{l('单选 (Select)', 'Select')}</option>
                <option value="person">{l('人员 (Person)', 'Person')}</option>
                <option value="date">{l('日期 (Date)', 'Date')}</option>
                <option value="checkbox">{l('复选框 (Checkbox)', 'Checkbox')}</option>
                <option value="rating">{l('评分 (1-5 星)', 'Rating (1-5)')}</option>
                <option value="url">{l('链接 (URL)', 'URL')}</option>
                <option value="formula">{l('公式 (Formula)', 'Formula')}</option>
              </select>
              {newFieldType === 'formula' && (
                <input
                  value={newFieldFormula}
                  onChange={(e) => setNewFieldFormula(e.target.value)}
                  placeholder={l('公式例如：{预算(万)} - {已用(万)} 或 ROUND({当前值}*100/{目标值}, 1)', 'e.g. {budget} - {spent}')}
                  className="w-full rounded-lg border border-violet-500/40 bg-slate-950 px-3 py-2 text-xs font-mono text-violet-200"
                />
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setAddFieldOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                onClick={() => void handleAddField()}
                className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
              >
                {l('添加', 'Add')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
