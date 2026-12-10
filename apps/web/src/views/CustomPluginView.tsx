import { useEffect, useState } from 'react';
import {
  Kanban,
  LayoutList,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Table2,
  X,
} from 'lucide-react';
import { invokePluginAction } from '../api';
import { useI18n } from '../i18n';

type CardTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

interface A2UiStatCard {
  label: string;
  value: string | number;
  hint?: string;
  tone?: CardTone;
}

interface A2UiPageTab {
  id: string;
  label: string;
  count?: number;
}

interface A2UiFormField {
  name: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'select' | 'date' | 'user' | 'channel';
  required?: boolean;
  placeholder?: string;
  defaultValue?: string;
  options?: Array<{ label: string; value: string }>;
}

interface A2UiPageForm {
  title: string;
  submitLabel: string;
  action: string;
  fields: A2UiFormField[];
}

interface A2UiPageItemAction {
  id: string;
  label: string;
  action: string;
  payload?: Record<string, unknown>;
  style?: 'primary' | 'secondary' | 'danger';
  confirmText?: string;
}

interface A2UiPageItem {
  id: string;
  title: string;
  subtitle?: string;
  description?: string;
  status?: string;
  statusLabel?: string;
  statusTone?: CardTone;
  progress?: number;
  meta?: Array<{ label: string; value: string }>;
  tags?: Array<{ label: string; tone?: CardTone }>;
  actions?: A2UiPageItemAction[];
}

interface A2UiPageDocument {
  schemaVersion: 'a2ui/page-v1';
  pluginId: string;
  title: string;
  subtitle?: string;
  badge?: string;
  stats?: A2UiStatCard[];
  tabs?: A2UiPageTab[];
  activeTab?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  viewModes?: Array<'list' | 'kanban' | 'table'>;
  defaultViewMode?: 'list' | 'kanban' | 'table';
  kanbanColumns?: Array<{ key: string; label: string; tone?: CardTone }>;
  createForm?: A2UiPageForm;
  items: A2UiPageItem[];
  emptyText?: string;
}

interface LegacyRecord {
  id: string;
  title: string;
  details: string;
  status: string;
  created_by: string;
  created_at: string;
}

const TONE_BADGE: Record<CardTone, string> = {
  neutral: 'bg-slate-800 text-slate-300 border-slate-700',
  info: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/40',
  success: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  warning: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  danger: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
};

const TONE_STAT_ACCENT: Record<CardTone, string> = {
  neutral: 'text-slate-100',
  info: 'text-indigo-300',
  success: 'text-emerald-300',
  warning: 'text-amber-300',
  danger: 'text-rose-300',
};

const TONE_COL_BORDER: Record<CardTone, string> = {
  neutral: 'border-slate-700/80',
  info: 'border-indigo-500/40',
  success: 'border-emerald-500/40',
  warning: 'border-amber-500/40',
  danger: 'border-rose-500/40',
};

export function CustomPluginView({
  pluginId,
  realtimeTick = 0,
  onToast,
}: {
  pluginId: string;
  realtimeTick?: number;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { locale, l, localizeText } = useI18n();
  const [pageDoc, setPageDoc] = useState<A2UiPageDocument | null>(null);
  const [activeTab, setActiveTab] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [viewMode, setViewMode] = useState<'list' | 'kanban' | 'table'>('list');
  const [viewModeInitializedFor, setViewModeInitializedFor] = useState<string>('');
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Dynamic reference pickers for A2UI `user` and `channel` form fields
  const [directoryUsers, setDirectoryUsers] = useState<
    Array<{ id: string; username: string; displayName: string }>
  >([]);
  const [imChannels, setImChannels] = useState<Array<{ id: string; name: string; type: string }>>([]);

  // Legacy fallback state for older sandbox plugins without `render_page`
  const [legacyMode, setLegacyMode] = useState(false);
  const [legacySchema, setLegacySchema] = useState<{ name: string; description: string } | null>(null);
  const [legacyRecords, setLegacyRecords] = useState<LegacyRecord[]>([]);
  const [legacyTitle, setLegacyTitle] = useState('');
  const [legacyDetails, setLegacyDetails] = useState('');

  const loadReferenceData = async () => {
    try {
      const [uRes, cRes] = await Promise.all([
        invokePluginAction<{ users: Array<{ id: string; username: string; displayName: string }> }>(
          'official.im',
          'list_candidates'
        ).catch(() => null),
        invokePluginAction<{ channels: Array<{ id: string; name: string; type: string }> }>(
          'official.im',
          'list_channels'
        ).catch(() => null),
      ]);
      if (uRes?.result.users) setDirectoryUsers(uRes.result.users);
      if (cRes?.result.channels) setImChannels(cRes.result.channels);
    } catch {
      // Optional enrichment
    }
  };

  const loadPage = async (tabOverride?: string, searchOverride?: string) => {
    const tab = tabOverride ?? activeTab;
    const search = searchOverride ?? searchQuery;
    try {
      const res = await invokePluginAction<A2UiPageDocument>(pluginId, 'render_page', {
        tab,
        search,
        locale,
      });
      if (res.result && res.result.schemaVersion === 'a2ui/page-v1') {
        setLegacyMode(false);
        setPageDoc(res.result);
        if (viewModeInitializedFor !== pluginId) {
          setViewMode(res.result.defaultViewMode ?? res.result.viewModes?.[0] ?? 'list');
          setViewModeInitializedFor(pluginId);
        }
        return;
      }
    } catch {
      // Fall through to legacy schema/records protocol
    }

    try {
      setLegacyMode(true);
      setPageDoc(null);
      const [sRes, lRes] = await Promise.all([
        invokePluginAction<{ name: string; description: string }>(pluginId, 'get_schema'),
        invokePluginAction<{ records: LegacyRecord[] }>(pluginId, 'list_records'),
      ]);
      setLegacySchema(sRes.result);
      setLegacyRecords(lRes.result.records);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  useEffect(() => {
    setActiveTab('all');
    setSearchQuery('');
    setShowCreateForm(false);
    setFormValues({});
    void loadPage('all', '');
    void loadReferenceData();
  }, [pluginId, locale]);

  useEffect(() => {
    if (realtimeTick > 0) {
      void loadPage();
    }
  }, [realtimeTick]);

  const openCreateForm = () => {
    if (!pageDoc?.createForm) return;
    const defaults: Record<string, string> = {};
    for (const f of pageDoc.createForm.fields) {
      defaults[f.name] = f.defaultValue ?? '';
    }
    setFormValues(defaults);
    setShowCreateForm(true);
    void loadReferenceData();
  };

  const handleSubmitDynamicForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pageDoc?.createForm) return;
    setBusyKey('create_form');
    try {
      const payload: Record<string, unknown> = {};
      for (const f of pageDoc.createForm.fields) {
        const raw = formValues[f.name] ?? '';
        if (f.type === 'number') {
          if (raw !== '') payload[f.name] = Number(raw);
        } else if (raw.trim() !== '') {
          payload[f.name] = raw.trim();
        }
      }
      await invokePluginAction(pluginId, pageDoc.createForm.action, payload);
      setShowCreateForm(false);
      setFormValues({});
      await loadPage();
      onToast(
        l(
          '已创建并写入该插件独立 PostgreSQL Schema',
          "Created and saved to this plugin's isolated PostgreSQL schema"
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleItemAction = async (itemId: string, act: A2UiPageItemAction) => {
    if (act.confirmText && !window.confirm(localizeText(act.confirmText))) return;
    const key = `${itemId}:${act.id}`;
    setBusyKey(key);
    try {
      await invokePluginAction(pluginId, act.action, act.payload ?? {});
      await loadPage();
      onToast(l(`操作「${act.label}」已完成`, `Action "${localizeText(act.label)}" completed`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleLegacyCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!legacyTitle.trim()) return;
    try {
      await invokePluginAction(pluginId, 'create_record', {
        title: legacyTitle.trim(),
        details: legacyDetails.trim(),
        channelId: 'chn_general',
      });
      setLegacyTitle('');
      setLegacyDetails('');
      await loadPage();
      onToast(
        l(
          '已创建记录并写入该插件独立的 PostgreSQL Schema',
          "Record created and saved to this plugin's isolated PostgreSQL schema"
        )
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  // ==================== A2UI Page Engine Renderer ====================
  if (!legacyMode && pageDoc) {
    const allowedModes = pageDoc.viewModes ?? ['list'];

    const renderActionButtons = (item: A2UiPageItem, compact = false) => {
      if (!item.actions || item.actions.length === 0) return null;
      return (
        <div className="flex flex-wrap items-center gap-1.5">
          {item.actions.map((act) => {
            const cls =
              act.style === 'primary'
                ? 'bg-indigo-600 hover:bg-indigo-500 text-white'
                : act.style === 'danger'
                  ? 'bg-rose-600/20 hover:bg-rose-600/35 text-rose-300 border border-rose-500/30'
                  : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700';
            const k = `${item.id}:${act.id}`;
            return (
              <button
                key={act.id}
                disabled={busyKey === k}
                onClick={() => void handleItemAction(item.id, act)}
                className={`${
                  compact ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1 text-xs'
                } rounded-md font-medium transition cursor-pointer disabled:opacity-50 ${cls}`}
              >
                {busyKey === k ? '...' : localizeText(act.label)}
              </button>
            );
          })}
        </div>
      );
    };

    const renderItemCard = (item: A2UiPageItem, compact = false) => (
      <div
        key={item.id}
        className="rounded-xl border border-slate-800 bg-slate-900/75 hover:border-slate-700 p-3.5 space-y-2.5 transition"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-white leading-snug">{localizeText(item.title)}</div>
            {item.subtitle && (
              <div className="text-[11px] text-slate-500 font-mono mt-0.5 truncate">{localizeText(item.subtitle)}</div>
            )}
          </div>
          {item.statusLabel && (
            <span
              className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                TONE_BADGE[item.statusTone ?? 'neutral']
              }`}
            >
              {localizeText(item.statusLabel)}
            </span>
          )}
        </div>

        {item.description && (
          <p className="text-xs text-slate-300 leading-relaxed line-clamp-3">{localizeText(item.description)}</p>
        )}

        {typeof item.progress === 'number' && (
          <div className="space-y-1">
            <div className="flex justify-between text-[10px] text-slate-400">
              <span>{l('完成进度', 'Progress')}</span>
              <span className="font-mono">{item.progress}%</span>
            </div>
            <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  item.progress >= 100 ? 'bg-emerald-500' : 'bg-indigo-500'
                }`}
                style={{ width: `${Math.min(100, Math.max(0, item.progress))}%` }}
              />
            </div>
          </div>
        )}

        {(item.tags?.length || item.meta?.length) ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {item.tags?.map((t, idx) => (
              <span
                key={idx}
                className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${
                  TONE_BADGE[t.tone ?? 'neutral']
                }`}
              >
                {localizeText(t.label)}
              </span>
            ))}
            {item.meta?.map((m, idx) => (
              <span
                key={idx}
                className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-[10px] text-slate-400"
              >
                {localizeText(m.label)}: <span className="text-slate-200">{localizeText(m.value)}</span>
              </span>
            ))}
          </div>
        ) : null}

        {item.actions && item.actions.length > 0 && (
          <div className="pt-1 border-t border-slate-800/80">{renderActionButtons(item, compact)}</div>
        )}
      </div>
    );

    return (
      <div className="p-6 max-w-7xl mx-auto space-y-5 overflow-y-auto h-full">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-1.5 text-xs text-indigo-400 font-mono mb-1">
              <Sparkles className="w-3.5 h-3.5" /> {pageDoc.badge ? localizeText(pageDoc.badge) : `A2UI Page · ${pluginId}`}
            </div>
            <h2 className="text-xl font-bold text-white">{localizeText(pageDoc.title)}</h2>
            {pageDoc.subtitle && <p className="text-xs text-slate-400 mt-1 max-w-3xl">{localizeText(pageDoc.subtitle)}</p>}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {allowedModes.length > 1 && (
              <div className="flex items-center rounded-lg border border-slate-800 bg-slate-900 p-0.5">
                {allowedModes.includes('kanban') && (
                  <button
                    onClick={() => setViewMode('kanban')}
                    title={l('看板视图', 'Kanban View')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs cursor-pointer ${
                      viewMode === 'kanban'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <Kanban className="w-3.5 h-3.5" /> {l('看板', 'Kanban')}
                  </button>
                )}
                {allowedModes.includes('list') && (
                  <button
                    onClick={() => setViewMode('list')}
                    title={l('卡片列表', 'Card List')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs cursor-pointer ${
                      viewMode === 'list'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <LayoutList className="w-3.5 h-3.5" /> {l('列表', 'List')}
                  </button>
                )}
                {allowedModes.includes('table') && (
                  <button
                    onClick={() => setViewMode('table')}
                    title={l('表格视图', 'Table View')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs cursor-pointer ${
                      viewMode === 'table'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <Table2 className="w-3.5 h-3.5" /> {l('表格', 'Table')}
                  </button>
                )}
              </div>
            )}

            <button
              onClick={() => void loadPage()}
              title={l('刷新数据', 'Refresh')}
              className="p-2 rounded-lg border border-slate-800 bg-slate-900 hover:bg-slate-800 text-slate-300 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>

            {pageDoc.createForm && (
              <button
                onClick={openCreateForm}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer shadow"
              >
                <Plus className="w-3.5 h-3.5" /> {localizeText(pageDoc.createForm.title)}
              </button>
            )}
          </div>
        </div>

        {/* KPI Stats */}
        {pageDoc.stats && pageDoc.stats.length > 0 && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {pageDoc.stats.map((st, idx) => (
              <div
                key={idx}
                className="rounded-xl border border-slate-800 bg-slate-900/70 px-4 py-3"
              >
                <div className="text-[11px] text-slate-400">{localizeText(st.label)}</div>
                <div className={`text-2xl font-bold mt-1 ${TONE_STAT_ACCENT[st.tone ?? 'neutral']}`}>
                  {st.value}
                </div>
                {st.hint && <div className="text-[10px] text-slate-500 mt-0.5">{localizeText(st.hint)}</div>}
              </div>
            ))}
          </div>
        )}

        {/* Dynamic Create Form Drawer */}
        {showCreateForm && pageDoc.createForm && (
          <form
            onSubmit={handleSubmitDynamicForm}
            className="rounded-xl border border-indigo-500/40 bg-slate-900/90 p-5 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <div className="text-sm font-semibold text-white">{pageDoc.createForm.title}</div>
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="p-1 rounded-md text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {pageDoc.createForm.fields.map((field) => {
                const val = formValues[field.name] ?? '';
                const onChange = (next: string) =>
                  setFormValues((prev) => ({ ...prev, [field.name]: next }));
                const isWide = field.type === 'textarea';
                return (
                  <div key={field.name} className={isWide ? 'md:col-span-2 space-y-1' : 'space-y-1'}>
                    <label className="text-[11px] font-medium text-slate-300">
                      {field.label}
                      {field.required && <span className="text-rose-400 ml-0.5">*</span>}
                    </label>
                    {field.type === 'textarea' ? (
                      <textarea
                        rows={3}
                        required={field.required}
                        value={val}
                        onChange={(e) => onChange(e.target.value)}
                        placeholder={field.placeholder}
                        className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
                      />
                    ) : field.type === 'select' ? (
                      <select
                        required={field.required}
                        value={val}
                        onChange={(e) => onChange(e.target.value)}
                        className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
                      >
                        {(field.options ?? []).map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    ) : field.type === 'user' ? (
                      <select
                        required={field.required}
                        value={val}
                        onChange={(e) => onChange(e.target.value)}
                        className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
                      >
                        <option value="">
                          {field.placeholder ? localizeText(field.placeholder) : l('不指派 / 稍后认领', 'Unassigned / Claim later')}
                        </option>
                        {directoryUsers.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.displayName} (@{u.username})
                          </option>
                        ))}
                      </select>
                    ) : field.type === 'channel' ? (
                      <select
                        required={field.required}
                        value={val}
                        onChange={(e) => onChange(e.target.value)}
                        className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
                      >
                        <option value="">
                          {field.placeholder ? localizeText(field.placeholder) : l('不发送群聊卡片', 'Do not post chat card')}
                        </option>
                        {imChannels.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.type === 'direct' ? '💬 ' : '# '}
                            {localizeText(c.name)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type={field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text'}
                        required={field.required}
                        value={val}
                        onChange={(e) => onChange(e.target.value)}
                        placeholder={field.placeholder}
                        className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500"
                      />
                    )}
                  </div>
                );
              })}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 cursor-pointer"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={busyKey === 'create_form'}
                className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                {busyKey === 'create_form' ? l('提交中...', 'Submitting...') : localizeText(pageDoc.createForm.submitLabel)}
              </button>
            </div>
          </form>
        )}

        {/* Tabs & Search Toolbar */}
        {(pageDoc.tabs?.length || pageDoc.searchable) && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            {pageDoc.tabs && pageDoc.tabs.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {pageDoc.tabs.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => {
                      setActiveTab(t.id);
                      void loadPage(t.id, searchQuery);
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition ${
                      activeTab === t.id
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-900 border border-slate-800 text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <span>{t.label}</span>
                    {typeof t.count === 'number' && (
                      <span
                        className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                          activeTab === t.id ? 'bg-white/20 text-white' : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {t.count}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            ) : (
              <div />
            )}

            {pageDoc.searchable && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void loadPage(activeTab, searchQuery);
                }}
                className="relative w-full sm:w-64"
              >
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={searchQuery}
                  onChange={(e) => {
                    const next = e.target.value;
                    setSearchQuery(next);
                    void loadPage(activeTab, next);
                  }}
                  placeholder={pageDoc.searchPlaceholder ? localizeText(pageDoc.searchPlaceholder) : l('关键字筛选...', 'Filter by keyword...')}
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </form>
            )}
          </div>
        )}

        {/* Content Views */}
        {viewMode === 'kanban' && pageDoc.kanbanColumns && pageDoc.kanbanColumns.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {pageDoc.kanbanColumns.map((col) => {
              const colItems = pageDoc.items.filter((i) => i.status === col.key);
              return (
                <div
                  key={col.key}
                  className={`rounded-xl border ${TONE_COL_BORDER[col.tone ?? 'neutral']} bg-slate-900/40 p-3 flex flex-col gap-3 min-h-[260px]`}
                >
                  <div className="flex items-center justify-between px-1">
                    <span className="text-xs font-semibold text-slate-200">{localizeText(col.label)}</span>
                    <span className="px-2 py-0.5 rounded-full bg-slate-800 text-[10px] font-mono text-slate-400">
                      {colItems.length}
                    </span>
                  </div>
                  <div className="space-y-2.5 flex-1">
                    {colItems.length === 0 ? (
                      <div className="text-center py-8 text-[11px] text-slate-600 border border-dashed border-slate-800 rounded-lg">
                        {l('暂无记录', 'No records')}
                      </div>
                    ) : (
                      colItems.map((item) => renderItemCard(item, true))
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : viewMode === 'table' ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-medium">{l('标题与说明', 'Title & Description')}</th>
                  <th className="px-4 py-3 font-medium">{l('状态', 'Status')}</th>
                  <th className="px-4 py-3 font-medium">{l('标签与属性', 'Tags & Properties')}</th>
                  <th className="px-4 py-3 font-medium text-right">{l('操作', 'Actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {pageDoc.items.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-4 py-10 text-center text-slate-500">
                      {pageDoc.emptyText ? localizeText(pageDoc.emptyText) : l('暂无数据', 'No data')}
                    </td>
                  </tr>
                )}
                {pageDoc.items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-800/30">
                    <td className="px-4 py-3 max-w-md">
                      <div className="font-semibold text-white">{localizeText(item.title)}</div>
                      {item.description && (
                        <div className="text-slate-400 text-[11px] mt-0.5 truncate">{localizeText(item.description)}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {item.statusLabel && (
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] border ${
                            TONE_BADGE[item.statusTone ?? 'neutral']
                          }`}
                        >
                          {localizeText(item.statusLabel)}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {item.tags?.map((t, i) => (
                          <span
                            key={i}
                            className={`px-1.5 py-0.5 rounded text-[10px] border ${
                              TONE_BADGE[t.tone ?? 'neutral']
                            }`}
                          >
                            {localizeText(t.label)}
                          </span>
                        ))}
                        {item.meta?.map((m, i) => (
                          <span key={i} className="text-[11px] text-slate-400 mr-2">
                            {localizeText(m.label)}: <span className="text-slate-200">{localizeText(m.value)}</span>
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex justify-end">{renderActionButtons(item, true)}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {pageDoc.items.length === 0 && (
              <div className="md:col-span-2 text-center py-12 text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl">
                {pageDoc.emptyText ? localizeText(pageDoc.emptyText) : l('暂无数据', 'No data')}
              </div>
            )}
            {pageDoc.items.map((item) => renderItemCard(item, false))}
          </div>
        )}
      </div>
    );
  }

  // ==================== Legacy Sandbox Fallback ====================
  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6 overflow-y-auto h-full">
      <div className="flex items-start justify-between">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs text-indigo-400 font-mono mb-1">
            <Sparkles className="w-3.5 h-3.5" /> {l('Plugin Studio 动态沙箱插件', 'Plugin Studio Sandbox Plugin')} · {pluginId}
          </div>
          <h2 className="text-xl font-bold text-white">{localizeText(legacySchema?.name) || pluginId}</h2>
          <p className="text-xs text-slate-400 mt-1">{localizeText(legacySchema?.description)}</p>
        </div>
      </div>

      <form
        onSubmit={handleLegacyCreate}
        className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3"
      >
        <input
          required
          value={legacyTitle}
          onChange={(e) => setLegacyTitle(e.target.value)}
          placeholder={l('输入业务单标题...', 'Enter record title...')}
          className="w-full rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
        />
        <div className="flex gap-2">
          <input
            value={legacyDetails}
            onChange={(e) => setLegacyDetails(e.target.value)}
            placeholder={l(
              '补充详细说明（提交后会同步发卡片到全员协同群）...',
              'Add details (posts a summary card to the team lobby on submit)...'
            )}
            className="flex-1 rounded-lg bg-slate-950 border border-slate-700 px-3 py-2 text-xs text-white"
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" /> {l('新建记录', 'New Record')}
          </button>
        </div>
      </form>

      <div className="space-y-2.5">
        {legacyRecords.length === 0 && (
          <div className="text-center py-8 text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl">
            {l(
              '该插件独立 Schema 下暂无记录，试着创建第一条业务单。',
              "No records in this plugin's isolated schema yet. Create the first record above."
            )}
          </div>
        )}
        {legacyRecords.map((r) => (
          <div
            key={r.id}
            className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3 flex items-center justify-between"
          >
            <div>
              <div className="text-sm font-semibold text-white">{localizeText(r.title)}</div>
              <div className="text-xs text-slate-400 mt-0.5">
                {r.details ? localizeText(r.details) : l('无详细说明', 'No description')}
              </div>
            </div>
            <span className="text-[11px] font-mono text-slate-500">{r.id}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
