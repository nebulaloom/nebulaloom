import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Calendar,
  CheckSquare,
  Download,
  Edit3,
  ExternalLink,
  FileSpreadsheet,
  Filter,
  FormInput,
  GanttChart,
  GripVertical,
  Kanban,
  Link2,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings2,
  Sparkles,
  Star,
  Table2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { invokePluginAction, type BootstrapData } from '../api';
import { useI18n } from '../i18n';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useDebouncedValue } from '../hooks/useDebouncedValue';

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

const OPTION_COLORS = ['blue', 'emerald', 'amber', 'rose', 'indigo', 'slate'];

function isSafeHttpUrl(raw: unknown): raw is string {
  return typeof raw === 'string' && /^https?:\/\//i.test(raw.trim());
}

function resolveOptionLabel(field: BaseFieldDef, rawVal: unknown): string {
  const s = String(rawVal ?? '');
  if (!s) return '—';
  if ((field.type === 'select' || field.type === 'status') && field.options?.length) {
    return field.options.find((o) => o.value === s)?.label ?? s;
  }
  return s;
}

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
  const { l, localizeText } = useI18n();
  const [tables, setTables] = useState<BaseTable[]>([]);
  const [templates, setTemplates] = useState<BaseTemplate[]>([]);
  const [members, setMembers] = useState<Array<{ id: string; displayName: string }>>([]);
  const [activeTableId, setActiveTableId] = useState<string>('');
  const [table, setTable] = useState<BaseTable | null>(null);
  const [records, setRecords] = useState<BaseRecord[]>([]);
  const [stats, setStats] = useState<BaseStats | null>(null);
  const [activeViewType, setActiveViewType] = useState<'grid' | 'kanban' | 'timeline' | 'form'>('grid');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 220);
  const [loading, setLoading] = useState(true);
  const loadSeqRef = useRef(0);

  // Sorting & structured field filter
  const [sortState, setSortState] = useState<{ fieldId: string; dir: 'asc' | 'desc' } | null>(null);
  const [filterFieldId, setFilterFieldId] = useState('');
  const [filterValue, setFilterValue] = useState('');
  const [kanbanGroupFieldId, setKanbanGroupFieldId] = useState('');
  const [draggingRecId, setDraggingRecId] = useState<string | null>(null);
  const [dragOverColVal, setDragOverColVal] = useState<string | null>(null);

  // Modals & drawers
  const [createTableOpen, setCreateTableOpen] = useState(false);
  const [newTableName, setNewTableName] = useState('');
  const [newTableTemplate, setNewTableTemplate] = useState<string>('project_tracker');

  // Rename / Delete table
  const [renameTableOpen, setRenameTableOpen] = useState(false);
  const [renameTableName, setRenameTableName] = useState('');
  const [confirmDeleteTable, setConfirmDeleteTable] = useState<BaseTable | null>(null);
  const [deletingTable, setDeletingTable] = useState(false);

  // Add / Edit Field modal with custom select options editor
  const [fieldModalOpen, setFieldModalOpen] = useState(false);
  const [editingFieldId, setEditingFieldId] = useState<string | null>(null);
  const [fieldName, setFieldName] = useState('');
  const [fieldType, setFieldType] = useState<BaseFieldDef['type']>('text');
  const [fieldFormula, setFieldFormula] = useState('');
  const [fieldOptions, setFieldOptions] = useState<BaseSelectOption[]>([
    { value: 'opt_1', label: '待处理', color: 'blue' },
    { value: 'opt_2', label: '进行中', color: 'amber' },
    { value: 'opt_3', label: '已完成', color: 'emerald' },
  ]);
  const [confirmDeleteField, setConfirmDeleteField] = useState<BaseFieldDef | null>(null);

  // CSV Import
  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const [importingCsv, setImportingCsv] = useState(false);

  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [selectedLinks, setSelectedLinks] = useState<LinkedEntity[]>([]);
  const [confirmDeleteRec, setConfirmDeleteRec] = useState<BaseRecord | null>(null);
  const [deletingRec, setDeletingRec] = useState(false);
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
      if (!nextId) {
        setTable(null);
        setRecords([]);
        setLoading(false);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('加载多维表格失败', 'Failed to load Base tables'), 'error');
      setLoading(false);
    }
  };

  const loadActiveTable = async (tableId: string, q?: string, silent = false) => {
    if (!tableId) return;
    const seq = ++loadSeqRef.current;
    if (!silent) setLoading(true);
    try {
      const res = await invokePluginAction<{ table: BaseTable; records: BaseRecord[]; stats: BaseStats }>(
        'official.base',
        'get_table',
        { tableId, search: q !== undefined ? q : debouncedSearch }
      );
      if (loadSeqRef.current !== seq) return;
      const nextRecords = res.result.records ?? [];
      setTable(res.result.table);
      setRecords(nextRecords);
      setStats(res.result.stats ?? null);
      if (!(q ?? '').trim()) {
        setTables((prev) =>
          prev.map((t) => (t.id === tableId ? { ...t, recordCount: nextRecords.length } : t))
        );
      }
    } catch (err) {
      if (loadSeqRef.current !== seq) return;
      onToast(err instanceof Error ? err.message : l('加载数据表失败', 'Failed to load table'), 'error');
    } finally {
      if (loadSeqRef.current === seq) setLoading(false);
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
    void invokePluginAction<{ users: Array<{ id: string; displayName: string }> }>('official.auth-org', 'list_users', {})
      .then((res) => setMembers(res.result.users ?? []))
      .catch(() => {});
  }, [bootstrap.principal?.workspaceId]);

  useEffect(() => {
    if (activeTableId) {
      // Never unmount/spinner the table when searching or updating on realtime ticks
      void loadActiveTable(activeTableId, debouncedSearch, table?.id === activeTableId);
    }
  }, [activeTableId, debouncedSearch, realtimeTick]);

  // Reset per-table sort/filter when switching tables
  useEffect(() => {
    setSortState(null);
    setFilterFieldId('');
    setFilterValue('');
    setKanbanGroupFieldId('');
  }, [activeTableId]);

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

  // Client-side structured field filter + column sort
  const displayedRecords = useMemo(() => {
    let list = [...records];
    if (filterFieldId && filterValue.trim()) {
      const f = table?.fields.find((x) => x.id === filterFieldId);
      const q = filterValue.trim().toLowerCase();
      list = list.filter((rec) => {
        const raw = f?.type === 'formula' ? rec.computed[filterFieldId] : rec.values[filterFieldId];
        const s = String(raw ?? '').toLowerCase();
        const label = f ? resolveOptionLabel(f, raw).toLowerCase() : s;
        return s.includes(q) || label.includes(q);
      });
    }
    if (sortState && table) {
      const f = table.fields.find((x) => x.id === sortState.fieldId);
      const dir = sortState.dir === 'asc' ? 1 : -1;
      list.sort((a, b) => {
        const va = f?.type === 'formula' ? a.computed[sortState.fieldId] : a.values[sortState.fieldId];
        const vb = f?.type === 'formula' ? b.computed[sortState.fieldId] : b.values[sortState.fieldId];
        if (va === vb) return 0;
        if (va === null || va === undefined || va === '') return 1;
        if (vb === null || vb === undefined || vb === '') return -1;
        if (f?.type === 'number' || f?.type === 'rating' || (typeof va === 'number' && typeof vb === 'number')) {
          return (Number(va) - Number(vb)) * dir;
        }
        return String(va).localeCompare(String(vb)) * dir;
      });
    }
    return list;
  }, [records, filterFieldId, filterValue, sortState, table]);

  const toggleSort = (fieldId: string) => {
    setSortState((prev) => {
      if (!prev || prev.fieldId !== fieldId) return { fieldId, dir: 'asc' };
      if (prev.dir === 'asc') return { fieldId, dir: 'desc' };
      return null;
    });
  };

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

  const handleRenameTable = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!table || !renameTableName.trim()) return;
    try {
      await invokePluginAction('official.base', 'update_table', {
        tableId: table.id,
        name: renameTableName.trim(),
      });
      setRenameTableOpen(false);
      await Promise.all([loadTables(table.id), loadActiveTable(table.id, debouncedSearch, true)]);
      onToast(l('表格名称已更新', 'Table renamed'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('重命名失败', 'Rename failed'), 'error');
    }
  };

  const handleConfirmDeleteTable = async () => {
    if (!confirmDeleteTable) return;
    setDeletingTable(true);
    try {
      const delId = confirmDeleteTable.id;
      await invokePluginAction('official.base', 'delete_table', { tableId: delId });
      setConfirmDeleteTable(null);
      setSelectedRecordId(null);
      const remaining = tables.filter((t) => t.id !== delId);
      setActiveTableId(remaining[0]?.id ?? '');
      await loadTables(remaining[0]?.id);
      onToast(l('多维表格已删除', 'Table deleted'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('删除表格失败', 'Delete table failed'), 'error');
    } finally {
      setDeletingTable(false);
    }
  };

  const openAddFieldModal = () => {
    setEditingFieldId(null);
    setFieldName('');
    setFieldType('text');
    setFieldFormula('');
    setFieldOptions([
      { value: 'opt_1', label: l('待处理', 'Pending'), color: 'blue' },
      { value: 'opt_2', label: l('进行中', 'In Progress'), color: 'amber' },
      { value: 'opt_3', label: l('已完成', 'Done'), color: 'emerald' },
    ]);
    setFieldModalOpen(true);
  };

  const openEditFieldModal = (f: BaseFieldDef) => {
    setEditingFieldId(f.id);
    setFieldName(f.name);
    setFieldType(f.type);
    setFieldFormula(f.formula || '');
    setFieldOptions(
      f.options && f.options.length > 0
        ? f.options.map((o) => ({ ...o }))
        : [
            { value: 'opt_1', label: l('选项 1', 'Option 1'), color: 'blue' },
            { value: 'opt_2', label: l('选项 2', 'Option 2'), color: 'emerald' },
          ]
    );
    setFieldModalOpen(true);
  };

  const handleSaveField = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!table || !fieldName.trim()) return;
    const isSelectLike = fieldType === 'select' || fieldType === 'status' || fieldType === 'multi_select';
    const cleanOptions = isSelectLike
      ? fieldOptions
          .map((o, idx) => ({
            value: o.value.trim() || `opt_${idx + 1}`,
            label: o.label.trim(),
            color: o.color || 'blue',
          }))
          .filter((o) => o.label.length > 0)
      : undefined;
    try {
      if (editingFieldId) {
        await invokePluginAction('official.base', 'update_field', {
          tableId: table.id,
          fieldId: editingFieldId,
          name: fieldName.trim(),
          options: cleanOptions,
          formula: fieldType === 'formula' ? fieldFormula.trim() : undefined,
        });
        onToast(l('字段配置已更新', 'Field updated'));
      } else {
        await invokePluginAction('official.base', 'add_field', {
          tableId: table.id,
          name: fieldName.trim(),
          type: fieldType,
          options: cleanOptions,
          formula: fieldType === 'formula' ? fieldFormula.trim() : undefined,
        });
        onToast(l('已添加新字段', 'Field added'));
      }
      setFieldModalOpen(false);
      await loadActiveTable(table.id, debouncedSearch, true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('保存字段失败', 'Failed to save field'), 'error');
    }
  };

  const handleConfirmDeleteField = async () => {
    if (!table || !confirmDeleteField) return;
    try {
      await invokePluginAction('official.base', 'delete_field', {
        tableId: table.id,
        fieldId: confirmDeleteField.id,
      });
      setConfirmDeleteField(null);
      setFieldModalOpen(false);
      await loadActiveTable(table.id, debouncedSearch, true);
      onToast(l('字段已删除', 'Field deleted'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('删除字段失败', 'Delete field failed'), 'error');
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
      await loadActiveTable(table.id, debouncedSearch, true);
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

  const handleConfirmDeleteRecord = async () => {
    if (!table || !confirmDeleteRec) return;
    setDeletingRec(true);
    try {
      await invokePluginAction('official.base', 'delete_record', { recordId: confirmDeleteRec.id });
      if (selectedRecordId === confirmDeleteRec.id) setSelectedRecordId(null);
      setConfirmDeleteRec(null);
      await loadActiveTable(table.id, debouncedSearch, true);
      onToast(l('记录已删除', 'Record deleted'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('删除失败', 'Delete failed'), 'error');
    } finally {
      setDeletingRec(false);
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
      await loadActiveTable(table.id, debouncedSearch, true);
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

  const handleImportCsv = async (file: File) => {
    if (!table) return;
    if (file.size > 1_000_000) {
      onToast(l('CSV 文件不能超过 1MB', 'CSV file must be under 1MB'), 'error');
      return;
    }
    setImportingCsv(true);
    try {
      const csv = await file.text();
      const res = await invokePluginAction<{ importedCount: number }>('official.base', 'import_csv', {
        tableId: table.id,
        csv,
      });
      await loadActiveTable(table.id, debouncedSearch, true);
      onToast(l(`成功导入 ${res.result.importedCount} 条记录`, `Imported ${res.result.importedCount} rows`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('导入 CSV 失败', 'CSV import failed'), 'error');
    } finally {
      setImportingCsv(false);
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

  const selectFields = useMemo(
    () => (table ? table.fields.filter((f) => f.type === 'status' || f.type === 'select') : []),
    [table]
  );

  const kanbanField = useMemo(() => {
    if (!table) return null;
    if (kanbanGroupFieldId) {
      const picked = table.fields.find((f) => f.id === kanbanGroupFieldId);
      if (picked) return picked;
    }
    const explicit = table.views.find((v) => v.type === 'kanban')?.groupByFieldId;
    return (
      table.fields.find((f) => f.id === explicit) ??
      selectFields[0] ??
      null
    );
  }, [table, kanbanGroupFieldId, selectFields]);

  const timelineFields = useMemo(() => {
    if (!table) return { start: null as BaseFieldDef | null, end: null as BaseFieldDef | null };
    const dateFields = table.fields.filter((f) => f.type === 'date');
    return {
      start: dateFields[0] ?? null,
      end: dateFields[1] ?? dateFields[0] ?? null,
    };
  }, [table]);

  const renderEditableFieldInput = (rec: BaseRecord, f: BaseFieldDef, compact = false) => {
    const val = f.type === 'formula' ? rec.computed[f.id] : rec.values[f.id];
    const cellKey = `${rec.id}:${f.id}:${String(val ?? '')}`;
    if (f.type === 'formula') {
      return (
        <span className="inline-flex items-center rounded-md bg-violet-500/15 border border-violet-500/30 px-2 py-0.5 font-mono text-violet-200">
          {val !== null && val !== undefined ? String(val) : '—'}
          {f.unit ? ` ${f.unit}` : ''}
        </span>
      );
    }
    if (f.type === 'status' || f.type === 'select') {
      return (
        <select
          value={String(val ?? '')}
          onChange={(e) => void handleCellUpdate(rec.id, f.id, e.target.value)}
          className={`${compact ? '' : 'w-full '}rounded-md border px-2 py-1 text-xs focus:outline-none ${
            OPTION_COLOR_CLASS[f.options?.find((o) => o.value === String(val))?.color ?? 'slate'] ??
            'bg-slate-800 border-slate-700 text-slate-200'
          }`}
        >
          <option value="" className="bg-slate-900 text-slate-100">—</option>
          {(f.options ?? []).map((o) => (
            <option key={o.value} value={o.value} className="bg-slate-900 text-slate-100">
              {o.label}
            </option>
          ))}
        </select>
      );
    }
    if (f.type === 'person') {
      return (
        <select
          value={String(val ?? '')}
          onChange={(e) => void handleCellUpdate(rec.id, f.id, e.target.value)}
          className="w-full rounded-md border border-slate-800 bg-slate-950/70 px-2 py-1 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
        >
          <option value="">{l('未指派', 'Unassigned')}</option>
          {members.map((m) => (
            <option key={m.id} value={m.displayName}>
              {localizeText(m.displayName)}
            </option>
          ))}
          {val && !members.some((m) => m.displayName === String(val)) ? (
            <option value={String(val)}>{String(val)}</option>
          ) : null}
        </select>
      );
    }
    if (f.type === 'checkbox') {
      return (
        <input
          type="checkbox"
          checked={Boolean(val)}
          onChange={(e) => void handleCellUpdate(rec.id, f.id, e.target.checked)}
          className="h-4 w-4 rounded accent-indigo-500 cursor-pointer"
        />
      );
    }
    if (f.type === 'rating') {
      return (
        <div className="flex items-center gap-0.5">
          {[1, 2, 3, 4, 5].map((star) => (
            <button
              key={star}
              type="button"
              onClick={() => void handleCellUpdate(rec.id, f.id, star)}
              className="p-0.5 cursor-pointer"
            >
              <Star
                className={`h-3.5 w-3.5 ${
                  Number(val ?? 0) >= star ? 'fill-amber-400 text-amber-400' : 'text-slate-600'
                }`}
              />
            </button>
          ))}
        </div>
      );
    }
    if (f.type === 'url') {
      return (
        <div className="flex items-center gap-1 min-w-0">
          <input
            key={cellKey}
            type="url"
            defaultValue={String(val ?? '')}
            placeholder="https://..."
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
            onBlur={(e) => {
              const next = e.target.value.trim();
              if (next && !isSafeHttpUrl(next)) {
                onToast(l('链接仅支持 http:// 或 https:// 协议', 'URL must start with http:// or https://'), 'error');
                e.target.value = String(val ?? '');
                return;
              }
              if (next !== String(val ?? '')) {
                void handleCellUpdate(rec.id, f.id, next);
              }
            }}
            className="flex-1 min-w-0 bg-transparent text-sky-300 placeholder-slate-600 focus:bg-slate-900 focus:outline-none rounded px-1.5 py-1 border border-transparent focus:border-indigo-500"
          />
          {isSafeHttpUrl(val) && (
            <a
              href={val.trim()}
              target="_blank"
              rel="noopener noreferrer"
              title={val.trim()}
              onClick={(e) => e.stopPropagation()}
              className="p-1 rounded text-sky-400 hover:bg-sky-500/15 shrink-0"
            >
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      );
    }
    if (f.type === 'date') {
      return (
        <input
          key={cellKey}
          type="date"
          defaultValue={String(val ?? '')}
          onChange={(e) => void handleCellUpdate(rec.id, f.id, e.target.value)}
          className="w-full bg-transparent text-slate-200 focus:bg-slate-900 focus:outline-none rounded px-1 py-0.5"
        />
      );
    }
    if (f.type === 'number') {
      return (
        <input
          key={cellKey}
          type="number"
          defaultValue={val !== null && val !== undefined ? String(val) : ''}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
          onBlur={(e) => {
            const next = e.target.value === '' ? null : Number(e.target.value);
            if (next !== val) void handleCellUpdate(rec.id, f.id, next);
          }}
          className="w-full bg-transparent font-mono text-slate-100 focus:bg-slate-900 focus:outline-none rounded px-1.5 py-1 border border-transparent focus:border-indigo-500"
        />
      );
    }
    return (
      <input
        key={cellKey}
        type="text"
        defaultValue={String(val ?? '')}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
        onBlur={(e) => {
          if (e.target.value !== String(val ?? '')) {
            void handleCellUpdate(rec.id, f.id, e.target.value);
          }
        }}
        className="w-full bg-transparent text-slate-100 focus:bg-slate-900 focus:outline-none rounded px-1.5 py-1 border border-transparent focus:border-indigo-500"
      />
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row bg-slate-950 text-slate-100">
      {/* Left table switcher */}
      <aside className="w-full md:w-60 shrink-0 border-b md:border-b-0 md:border-r border-slate-800/80 bg-slate-900/50 flex flex-col">
        <div className="flex items-center justify-between px-3.5 py-3 border-b border-slate-800/70">
          <div className="flex items-center gap-2 font-semibold text-sm">
            <Table2 className="h-4 w-4 text-indigo-400" />
            <span>{l('多维表格', 'Tables')}</span>
          </div>
          <button
            type="button"
            onClick={() => setCreateTableOpen(true)}
            className="keep-white inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-500 transition cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            {l('新建', 'New')}
          </button>
        </div>
        <div className="flex md:flex-col gap-1 p-2 overflow-x-auto md:overflow-y-auto">
          {tables.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setActiveTableId(t.id);
                setSelectedRecordId(null);
                setAiSummary(null);
              }}
              className={`flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs transition shrink-0 md:shrink cursor-pointer ${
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
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-lg">{table?.icon ?? '📊'}</span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h1 className="text-sm font-semibold truncate">{table?.name ?? l('多维表格', 'Tables')}</h1>
                {table && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setRenameTableName(table.name);
                        setRenameTableOpen(true);
                      }}
                      title={l('重命名表格', 'Rename table')}
                      className="p-1 rounded text-slate-500 hover:text-indigo-300 hover:bg-slate-800 cursor-pointer"
                    >
                      <Edit3 className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteTable(table)}
                      title={l('删除表格', 'Delete table')}
                      className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </>
                )}
              </div>
              {table?.description && (
                <p className="text-[11px] text-slate-400 truncate max-w-md">{table.description}</p>
              )}
            </div>
          </div>

          {/* 4-View Switcher */}
          <div className="flex items-center gap-1 rounded-xl bg-slate-900/90 p-1 border border-slate-800">
            {[
              { id: 'grid', label: l('表格', 'Grid'), icon: FileSpreadsheet },
              { id: 'kanban', label: l('看板', 'Board'), icon: Kanban },
              { id: 'timeline', label: l('甘特', 'Timeline'), icon: GanttChart },
              { id: 'form', label: l('表单', 'Form'), icon: FormInput },
            ].map((v) => {
              const Icon = v.icon;
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setActiveViewType(v.id as typeof activeViewType)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                    activeViewType === v.id
                      ? 'bg-indigo-600 text-white keep-white shadow-sm'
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
                onChange={(e) => setSearch(e.target.value)}
                placeholder={l('搜索记录...', 'Search records...')}
                className="w-36 sm:w-44 rounded-lg border border-slate-800 bg-slate-900 pl-8 pr-6 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-indigo-500 focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={openAddFieldModal}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              {l('加字段', 'Field')}
            </button>
            <input
              ref={csvInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportCsv(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              disabled={importingCsv}
              onClick={() => csvInputRef.current?.click()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              title={l('导入 CSV（按列名匹配，上限 500 行）', 'Import CSV')}
            >
              <Upload className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{importingCsv ? l('导入中...', 'Importing...') : l('导入', 'Import')}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
              title={l('导出 CSV', 'Export CSV')}
            >
              <Download className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => void handleAiSummarize()}
              disabled={aiLoading}
              className="inline-flex items-center gap-1 rounded-lg border border-violet-500/40 bg-violet-600/20 px-2.5 py-1.5 text-xs text-violet-200 hover:bg-violet-600/30 cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {aiLoading ? l('分析中...', 'Analyzing...') : l('AI 洞察', 'AI Insights')}
            </button>
            <button
              type="button"
              onClick={() => void handleAddQuickRecord()}
              className="keep-white inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              {l('新增记录', 'Add Row')}
            </button>
          </div>
        </div>

        {/* Structured Field Filter & View Controls Bar */}
        {table && activeViewType !== 'form' && (
          <div className="flex flex-wrap items-center gap-2 px-4 py-2 border-b border-slate-800/60 bg-slate-950/75 text-[11px]">
            <span className="inline-flex items-center gap-1 text-slate-400">
              <Filter className="h-3 w-3" /> {l('筛选', 'Filter')}:
            </span>
            <select
              value={filterFieldId}
              onChange={(e) => {
                setFilterFieldId(e.target.value);
                setFilterValue('');
              }}
              className="rounded-md bg-slate-900 border border-slate-800 px-2 py-0.5 text-[11px] text-slate-200"
            >
              <option value="">{l('选择字段...', 'Pick field...')}</option>
              {table.fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
            {filterFieldId && (() => {
              const ff = table.fields.find((x) => x.id === filterFieldId);
              if (ff && (ff.type === 'select' || ff.type === 'status') && ff.options?.length) {
                return (
                  <select
                    value={filterValue}
                    onChange={(e) => setFilterValue(e.target.value)}
                    className="rounded-md bg-slate-900 border border-slate-800 px-2 py-0.5 text-[11px] text-slate-200"
                  >
                    <option value="">{l('全部选项', 'All values')}</option>
                    {ff.options.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                );
              }
              return (
                <input
                  value={filterValue}
                  onChange={(e) => setFilterValue(e.target.value)}
                  placeholder={l('输入匹配关键词...', 'Contains...')}
                  className="rounded-md bg-slate-900 border border-slate-800 px-2 py-0.5 text-[11px] text-slate-100 w-36 focus:outline-none focus:border-indigo-500"
                />
              );
            })()}
            {(filterFieldId || sortState) && (
              <button
                type="button"
                onClick={() => {
                  setFilterFieldId('');
                  setFilterValue('');
                  setSortState(null);
                }}
                className="text-slate-400 hover:text-white underline cursor-pointer"
              >
                {l('清除排序/筛选', 'Clear')}
              </button>
            )}

            {activeViewType === 'kanban' && selectFields.length > 1 && (
              <div className="ml-auto flex items-center gap-1.5">
                <span className="text-slate-400">{l('分组字段', 'Group by')}:</span>
                <select
                  value={kanbanField?.id || ''}
                  onChange={(e) => setKanbanGroupFieldId(e.target.value)}
                  className="rounded-md bg-slate-900 border border-slate-800 px-2 py-0.5 text-[11px] text-slate-200"
                >
                  {selectFields.map((sf) => (
                    <option key={sf.id} value={sf.id}>
                      {sf.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        )}

        {/* AI Insights banner */}
        {aiSummary && (
          <div className="mx-4 mt-3 rounded-xl border border-violet-500/35 bg-violet-950/35 p-3.5 text-xs text-slate-200 relative">
            <button
              type="button"
              onClick={() => setAiSummary(null)}
              className="absolute right-2.5 top-2.5 rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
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
              {l('尚未创建多维表格，点击左上角新建一个吧', 'No tables yet. Click New to create one.')}
            </div>
          ) : activeViewType === 'grid' ? (
            /* ─── GRID VIEW ─── */
            <div className="rounded-xl border border-slate-800 bg-slate-900/50 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-900/90 text-slate-400">
                      <th className="w-10 px-2.5 py-2.5 text-center font-medium">#</th>
                      {table.fields.map((f) => {
                        const isSorted = sortState?.fieldId === f.id;
                        return (
                          <th
                            key={f.id}
                            style={{ minWidth: f.width ?? 140 }}
                            className="px-3 py-2.5 text-left font-medium border-l border-slate-800/70"
                          >
                            <div className="flex items-center justify-between gap-1">
                              <button
                                type="button"
                                onClick={() => toggleSort(f.id)}
                                className="inline-flex items-center gap-1 hover:text-white cursor-pointer truncate"
                                title={l('点击按该列排序', 'Click to sort')}
                              >
                                <span className="truncate">{f.name}</span>
                                {f.type === 'formula' && (
                                  <span className="rounded bg-violet-500/20 px-1 py-0.5 text-[10px] text-violet-300">
                                    fx
                                  </span>
                                )}
                                {isSorted ? (
                                  sortState.dir === 'asc' ? (
                                    <ArrowUp className="h-3 w-3 text-indigo-400 shrink-0" />
                                  ) : (
                                    <ArrowDown className="h-3 w-3 text-indigo-400 shrink-0" />
                                  )
                                ) : (
                                  <ArrowUpDown className="h-3 w-3 opacity-35 shrink-0" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditFieldModal(f)}
                                title={l('配置/编辑字段', 'Configure field')}
                                className="p-0.5 rounded text-slate-500 hover:text-indigo-300 hover:bg-slate-800 cursor-pointer shrink-0"
                              >
                                <Settings2 className="h-3 w-3" />
                              </button>
                            </div>
                          </th>
                        );
                      })}
                      <th className="w-20 px-2 py-2.5 text-center border-l border-slate-800/70">
                        {l('详情', 'Open')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {displayedRecords.length === 0 ? (
                      <tr>
                        <td
                          colSpan={table.fields.length + 2}
                          className="py-12 px-4 text-center text-xs text-slate-500"
                        >
                          {l('暂无匹配记录，点击右上角「新增记录」或调整筛选条件', 'No matching rows. Click "Add Row" or adjust filters.')}
                        </td>
                      </tr>
                    ) : (
                      displayedRecords.map((rec, idx) => (
                        <tr
                          key={rec.id}
                          className={`border-b border-slate-800/60 hover:bg-slate-800/35 transition ${
                            selectedRecordId === rec.id ? 'bg-indigo-950/35' : ''
                          }`}
                        >
                          <td className="px-2.5 py-2 text-center text-slate-500">{idx + 1}</td>
                          {table.fields.map((f) => (
                            <td key={f.id} className="px-2.5 py-1.5 border-l border-slate-800/50">
                              {renderEditableFieldInput(rec, f, true)}
                            </td>
                          ))}
                          <td className="px-2 py-1.5 text-center border-l border-slate-800/50">
                            <button
                              type="button"
                              onClick={() => setSelectedRecordId(rec.id)}
                              className="rounded-md bg-slate-800 px-2 py-1 text-[11px] text-indigo-300 hover:bg-indigo-600 hover:text-white transition cursor-pointer"
                            >
                              {l('展开', 'Open')}
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                  {stats && stats.numericSummaries.length > 0 && displayedRecords.length > 0 && (
                    <tfoot>
                      <tr className="bg-slate-900/90 border-t border-slate-800 text-[11px] text-slate-400">
                        <td className="px-2.5 py-2 text-center font-semibold">{displayedRecords.length}</td>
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
            /* ─── KANBAN VIEW (Drag-and-Drop + Select Fallback) ─── */
            kanbanField ? (
              <div className="flex gap-3 overflow-x-auto pb-4 h-full">
                {(kanbanField.options ?? []).map((col) => {
                  const colRecs = displayedRecords.filter((r) => String(r.values[kanbanField.id] ?? '') === col.value);
                  const isDropOver = dragOverColVal === col.value && Boolean(draggingRecId);
                  return (
                    <div
                      key={col.value}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (dragOverColVal !== col.value) setDragOverColVal(col.value);
                      }}
                      onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOverColVal(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const recId = e.dataTransfer.getData('text/plain') || draggingRecId;
                        setDraggingRecId(null);
                        setDragOverColVal(null);
                        if (recId) {
                          void handleCellUpdate(recId, kanbanField.id, col.value);
                        }
                      }}
                      className={`w-72 shrink-0 flex flex-col rounded-xl border transition-colors ${
                        isDropOver ? 'border-indigo-500 bg-indigo-500/10' : 'border-slate-800 bg-slate-900/55'
                      }`}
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
                              draggable
                              onDragStart={(e) => {
                                setDraggingRecId(rec.id);
                                e.dataTransfer.setData('text/plain', rec.id);
                                e.dataTransfer.effectAllowed = 'move';
                              }}
                              onDragEnd={() => {
                                setDraggingRecId(null);
                                setDragOverColVal(null);
                              }}
                              onClick={() => setSelectedRecordId(rec.id)}
                              className={`group cursor-pointer rounded-xl border p-3 transition space-y-2 ${
                                draggingRecId === rec.id ? 'opacity-50' : ''
                              } ${
                                selectedRecordId === rec.id
                                  ? 'border-indigo-500 bg-indigo-950/35'
                                  : 'border-slate-800 bg-slate-950/90 hover:border-indigo-500/50'
                              }`}
                            >
                              <div className="flex items-start gap-1.5">
                                <GripVertical className="h-3.5 w-3.5 text-slate-600 group-hover:text-slate-400 shrink-0 mt-0.5 cursor-grab" />
                                <div className="font-medium text-xs text-slate-100 leading-snug">{title}</div>
                              </div>
                              <div className="flex flex-wrap gap-1.5 text-[11px] text-slate-400 pl-5">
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
                                        {f.name}: {resolveOptionLabel(f, v)}
                                      </span>
                                    );
                                  })}
                              </div>
                              <div
                                className="pt-1 flex items-center justify-between pl-5"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <select
                                  aria-label={l('移动到列', 'Move to column')}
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
                          type="button"
                          onClick={() => void handleAddQuickRecord({ [kanbanField.id]: col.value })}
                          className="w-full rounded-lg border border-dashed border-slate-700 py-1.5 text-xs text-slate-400 hover:border-indigo-500 hover:text-indigo-300 transition cursor-pointer"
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
                {l('当前表缺少状态或单选字段，请先添加一个单选/状态字段以启用看板视图。', 'Add a status or single-select field to enable Board view.')}
              </div>
            )
          ) : activeViewType === 'timeline' ? (
            /* ─── TIMELINE / GANTT VIEW WITH DATE AXIS & TODAY LINE ─── */
            timelineFields.start ? (
              <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-3">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>
                    {l('甘特排期依据', 'Timeline Fields')}: {timelineFields.start.name} → {timelineFields.end?.name}
                  </span>
                  <span>{displayedRecords.length} {l('条记录', 'rows')}</span>
                </div>
                {(() => {
                  const allMapped = displayedRecords.map((r) => {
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
                  });
                  const items = allMapped.filter((x) => Number.isFinite(x.sMs));
                  const undatedCount = allMapped.length - items.length;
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
                  const todayMs = Date.now();
                  const todayPct = ((todayMs - minMs) / span) * 100;
                  const showToday = todayPct >= 0 && todayPct <= 100;
                  const tickLabels = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
                    const d = new Date(minMs + span * ratio);
                    return `${d.getMonth() + 1}/${d.getDate()}`;
                  });
                  return (
                    <div className="space-y-2">
                      {/* Date scale header */}
                      <div className="grid grid-cols-12 items-center gap-3 px-2 pb-1 border-b border-slate-800/80 text-[10px] text-slate-500">
                        <div className="col-span-4 font-medium">{l('任务/记录', 'Record')}</div>
                        <div className="col-span-8 flex items-center justify-between font-mono">
                          {tickLabels.map((lbl, idx) => (
                            <span key={idx}>{lbl}</span>
                          ))}
                        </div>
                      </div>
                      <div className="space-y-2 relative">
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
                                {showToday && (
                                  <div
                                    style={{ left: `${todayPct}%` }}
                                    title={l('今日', 'Today')}
                                    className="absolute top-0 bottom-0 w-[1.5px] bg-rose-500/80 z-10 pointer-events-none"
                                  />
                                )}
                                <div
                                  style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                                  className="absolute top-1 bottom-1 rounded-md bg-gradient-to-r from-indigo-600 to-sky-500 px-2 flex items-center text-[10px] font-medium text-white keep-white truncate shadow"
                                  title={`${it.sStr} ~ ${it.eStr}`}
                                >
                                  {it.sStr} → {it.eStr}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      {undatedCount > 0 && (
                        <div className="text-[11px] text-slate-500 pt-1">
                          {l(`另有 ${undatedCount} 条记录未填写日期，请在表格视图中补齐。`, `${undatedCount} additional row(s) have no date set.`)}
                        </div>
                      )}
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
                      ) : f.type === 'person' ? (
                        <select
                          value={String(formValues[f.id] ?? '')}
                          onChange={(e) => setFormValues((p) => ({ ...p, [f.id]: e.target.value }))}
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                        >
                          <option value="">{l('选择成员...', 'Select member...')}</option>
                          {members.map((m) => (
                            <option key={m.id} value={m.displayName}>
                              {localizeText(m.displayName)}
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
                          type={f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : f.type === 'url' ? 'url' : 'text'}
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
                          #{localizeText(c.name)}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => void handleSubmitForm()}
                disabled={submittingForm}
                className="keep-white w-full rounded-xl bg-indigo-600 py-2.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 cursor-pointer"
              >
                {submittingForm ? l('提交中...', 'Submitting...') : table.formConfig?.submitLabel || l('提交记录', 'Submit')}
              </button>
            </div>
          )}
        </div>
      </main>

      {/* Right Editable Record Detail & Protocol v2 Cross-Plugin Drawer */}
      {selectedRecord && table && (
        <aside className="w-full md:w-88 shrink-0 border-t md:border-t-0 md:border-l border-slate-800 bg-slate-900/95 flex flex-col overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
            <span className="text-xs font-semibold text-slate-100">{l('编辑记录与跨插件联动', 'Edit Record & Links')}</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setConfirmDeleteRec(selectedRecord)}
                className="rounded p-1.5 text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                title={l('删除记录', 'Delete record')}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setSelectedRecordId(null)}
                className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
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
                  type="button"
                  onClick={() => void handleConvert('task')}
                  className="inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1.5 text-[11px] text-slate-200 hover:border-indigo-400 cursor-pointer"
                >
                  <CheckSquare className="h-3 w-3 text-emerald-400" />
                  {l('转为待办', 'To Task')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleConvert('event')}
                  className="inline-flex items-center justify-center gap-1 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1.5 text-[11px] text-slate-200 hover:border-indigo-400 cursor-pointer"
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
                        #{localizeText(c.name)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleConvert('chat')}
                    className="keep-white inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] text-white hover:bg-indigo-500 shrink-0 cursor-pointer"
                  >
                    <Send className="h-3 w-3" />
                    {l('发群卡片', 'Share')}
                  </button>
                </div>
              )}
            </div>

            {/* Editable Fields */}
            <div className="space-y-3">
              {table.fields.map((f) => (
                <div key={f.id} className="space-y-1">
                  <div className="text-[11px] text-slate-400 flex items-center justify-between">
                    <span>{f.name}</span>
                    {f.type === 'formula' && <span className="text-[10px] text-violet-400 font-mono">{f.formula}</span>}
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950/80 px-2 py-1.5 text-xs">
                    {renderEditableFieldInput(selectedRecord, f, false)}
                  </div>
                </div>
              ))}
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
                    type="button"
                    onClick={() => lk.preview?.route && onNavigate(lk.preview.route)}
                    className="w-full text-left rounded-lg border border-slate-800 bg-slate-950/80 p-2 hover:border-indigo-500/40 transition cursor-pointer"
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
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => setCreateTableOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{l('新建多维表格', 'New Table')}</h3>
              <button type="button" onClick={() => setCreateTableOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs text-slate-300">{l('表格名称（留空则使用模板名称）', 'Table Name (optional)')}</label>
              <input
                autoFocus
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
                    type="button"
                    onClick={() => setNewTableTemplate(t.key)}
                    className={`rounded-xl border p-3 text-left transition cursor-pointer ${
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
                  type="button"
                  onClick={() => setNewTableTemplate('')}
                  className={`rounded-xl border p-3 text-left transition cursor-pointer ${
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
                type="button"
                onClick={() => setCreateTableOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 cursor-pointer"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={() => void handleCreateTable()}
                className="keep-white rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 cursor-pointer"
              >
                {l('立即创建', 'Create')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rename Table Modal */}
      {renameTableOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => setRenameTableOpen(false)}
        >
          <form
            onSubmit={handleRenameTable}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4 shadow-2xl"
          >
            <h3 className="text-sm font-semibold">{l('重命名多维表格', 'Rename Table')}</h3>
            <input
              autoFocus
              required
              value={renameTableName}
              onChange={(e) => setRenameTableName(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTableOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 cursor-pointer"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                className="keep-white rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 cursor-pointer"
              >
                {l('保存', 'Save')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add / Edit Field Modal with Custom Option Editor */}
      {fieldModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          onClick={() => setFieldModalOpen(false)}
        >
          <form
            onSubmit={handleSaveField}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-4 shadow-2xl max-h-[88vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {editingFieldId ? l('编辑字段配置', 'Edit Field') : l('添加字段', 'Add Field')}
              </h3>
              <button type="button" onClick={() => setFieldModalOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <input
                autoFocus
                required
                value={fieldName}
                onChange={(e) => setFieldName(e.target.value)}
                placeholder={l('字段名称', 'Field Name')}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
              />
              <select
                disabled={Boolean(editingFieldId)}
                value={fieldType}
                onChange={(e) => setFieldType(e.target.value as BaseFieldDef['type'])}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 disabled:opacity-60"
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

              {(fieldType === 'select' || fieldType === 'status' || fieldType === 'multi_select') && (
                <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>{l('自定义选项列表', 'Custom Options')}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setFieldOptions((prev) => [
                          ...prev,
                          {
                            value: `opt_${Date.now().toString(36).slice(-4)}`,
                            label: '',
                            color: OPTION_COLORS[prev.length % OPTION_COLORS.length]!,
                          },
                        ])
                      }
                      className="text-indigo-300 hover:text-indigo-200 cursor-pointer"
                    >
                      + {l('新增选项', 'Add Option')}
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    {fieldOptions.map((opt, idx) => (
                      <div key={opt.value + idx} className="flex items-center gap-1.5">
                        <select
                          value={opt.color}
                          onChange={(e) =>
                            setFieldOptions((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, color: e.target.value } : x))
                            )
                          }
                          className="rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[11px] text-slate-200"
                        >
                          {OPTION_COLORS.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                        <input
                          value={opt.label}
                          onChange={(e) =>
                            setFieldOptions((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x))
                            )
                          }
                          placeholder={l('选项显示名称', 'Option label')}
                          className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                        />
                        {fieldOptions.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setFieldOptions((prev) => prev.filter((_, i) => i !== idx))}
                            className="text-slate-500 hover:text-rose-400 p-1 cursor-pointer"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {fieldType === 'formula' && (
                <input
                  value={fieldFormula}
                  onChange={(e) => setFieldFormula(e.target.value)}
                  placeholder={l('公式例如：{预算(万)} - {已用(万)}', 'e.g. {budget} - {spent}')}
                  className="w-full rounded-lg border border-violet-500/40 bg-slate-950 px-3 py-2 text-xs font-mono text-violet-200"
                />
              )}
            </div>
            <div className="flex items-center justify-between gap-2 pt-1">
              {editingFieldId && table && table.fields.length > 1 ? (
                <button
                  type="button"
                  onClick={() => {
                    const target = table.fields.find((f) => f.id === editingFieldId);
                    if (target) setConfirmDeleteField(target);
                  }}
                  className="rounded-lg border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 px-3 py-1.5 text-xs text-rose-300 cursor-pointer"
                >
                  {l('删除字段', 'Delete Field')}
                </button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setFieldModalOpen(false)}
                  className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 cursor-pointer"
                >
                  {l('取消', 'Cancel')}
                </button>
                <button
                  type="submit"
                  className="keep-white rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 cursor-pointer"
                >
                  {editingFieldId ? l('保存', 'Save') : l('添加', 'Add')}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmDeleteRec)}
        title={l('确认删除该条记录？', 'Delete this record?')}
        description={l('删除后无法恢复该行数据。', 'This action cannot be undone.')}
        confirmLabel={l('确认删除', 'Delete')}
        tone="danger"
        busy={deletingRec}
        onConfirm={handleConfirmDeleteRecord}
        onCancel={() => setConfirmDeleteRec(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteTable)}
        title={l('确认删除整张多维表格？', 'Delete entire table?')}
        description={
          confirmDeleteTable
            ? l(`将永久删除「${confirmDeleteTable.name}」及其全部记录。`, `Permanently deletes "${confirmDeleteTable.name}" and all its rows.`)
            : ''
        }
        confirmLabel={l('永久删除', 'Delete Table')}
        tone="danger"
        busy={deletingTable}
        onConfirm={handleConfirmDeleteTable}
        onCancel={() => setConfirmDeleteTable(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteField)}
        title={l('确认删除该字段？', 'Delete this field?')}
        description={
          confirmDeleteField
            ? l(`删除字段「${confirmDeleteField.name}」后将从表格视图中移除该列。`, `Field "${confirmDeleteField.name}" will be removed from table views.`)
            : ''
        }
        confirmLabel={l('确认删除', 'Delete Field')}
        tone="danger"
        onConfirm={handleConfirmDeleteField}
        onCancel={() => setConfirmDeleteField(null)}
      />
    </div>
  );
}
