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
import { useI18n } from '../i18n';

export type A2UiCardTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface A2UiStatCard {
  label: string;
  value: string | number;
  hint?: string;
  tone?: A2UiCardTone;
}

export interface A2UiPageTab {
  id: string;
  label: string;
  count?: number;
}

export interface A2UiFormField {
  name: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'select' | 'date' | 'user' | 'channel';
  required?: boolean;
  placeholder?: string;
  defaultValue?: string;
  options?: Array<{ label: string; value: string }>;
}

export interface A2UiPageForm {
  title: string;
  submitLabel: string;
  action: string;
  fields: A2UiFormField[];
}

export interface A2UiPageItemAction {
  id: string;
  label: string;
  action: string;
  payload?: Record<string, unknown>;
  style?: 'primary' | 'secondary' | 'danger';
  confirmText?: string;
}

export interface A2UiPageItem {
  id: string;
  title: string;
  subtitle?: string;
  description?: string;
  status?: string;
  statusLabel?: string;
  statusTone?: A2UiCardTone;
  progress?: number;
  meta?: Array<{ label: string; value: string }>;
  tags?: Array<{ label: string; tone?: A2UiCardTone }>;
  actions?: A2UiPageItemAction[];
}

export interface A2UiPageDocument {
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
  kanbanColumns?: Array<{ key: string; label: string; tone?: A2UiCardTone }>;
  createForm?: A2UiPageForm;
  items: A2UiPageItem[];
  emptyText?: string;
}

const TONE_BADGE: Record<A2UiCardTone, string> = {
  neutral: 'bg-slate-800 text-slate-300 border-slate-700',
  info: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/40',
  success: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
  warning: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  danger: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
};

const TONE_STAT_ACCENT: Record<A2UiCardTone, string> = {
  neutral: 'text-slate-100',
  info: 'text-indigo-300',
  success: 'text-emerald-300',
  warning: 'text-amber-300',
  danger: 'text-rose-300',
};

const TONE_COL_BORDER: Record<A2UiCardTone, string> = {
  neutral: 'border-slate-700/80',
  info: 'border-indigo-500/40',
  success: 'border-emerald-500/40',
  warning: 'border-amber-500/40',
  danger: 'border-rose-500/40',
};

export function A2UiPageRenderer({
  pageDoc,
  pluginId,
  activeTab,
  searchQuery,
  directoryUsers = [],
  imChannels = [],
  compact = false,
  onTabChange,
  onSearchChange,
  onRefresh,
  onInvokeAction,
  onOpenCreateForm,
  onToast,
}: {
  pageDoc: A2UiPageDocument;
  pluginId: string;
  activeTab: string;
  searchQuery: string;
  directoryUsers?: Array<{ id: string; username: string; displayName: string }>;
  imChannels?: Array<{ id: string; name: string; type: string }>;
  compact?: boolean;
  onTabChange: (tab: string) => void;
  onSearchChange: (q: string) => void;
  onRefresh: () => void;
  onInvokeAction: (action: string, payload: Record<string, unknown>, label?: string) => Promise<void>;
  onOpenCreateForm?: () => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
}) {
  const { l, localizeText } = useI18n();
  const [viewMode, setViewMode] = useState<'list' | 'kanban' | 'table'>(
    pageDoc.defaultViewMode ?? pageDoc.viewModes?.[0] ?? 'list'
  );
  const [viewModeInitializedFor, setViewModeInitializedFor] = useState<string>(pluginId);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => {
    if (viewModeInitializedFor !== pluginId) {
      setViewMode(pageDoc.defaultViewMode ?? pageDoc.viewModes?.[0] ?? 'list');
      setViewModeInitializedFor(pluginId);
      setShowCreateForm(false);
      setFormValues({});
    }
  }, [pluginId, pageDoc.defaultViewMode, pageDoc.viewModes, viewModeInitializedFor]);

  const allowedModes = pageDoc.viewModes ?? ['list'];

  const openCreateForm = () => {
    if (!pageDoc.createForm) return;
    const defaults: Record<string, string> = {};
    for (const f of pageDoc.createForm.fields) {
      defaults[f.name] = f.defaultValue ?? (f.type === 'select' ? f.options?.[0]?.value ?? '' : '');
    }
    setFormValues(defaults);
    setShowCreateForm(true);
    onOpenCreateForm?.();
  };

  const handleSubmitDynamicForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pageDoc.createForm) return;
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
      await onInvokeAction(pageDoc.createForm.action, payload, pageDoc.createForm.submitLabel);
      setShowCreateForm(false);
      setFormValues({});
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
      await onInvokeAction(act.action, act.payload ?? {}, act.label);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const renderActionButtons = (item: A2UiPageItem, isCompact = false) => {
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
              type="button"
              disabled={busyKey === k}
              onClick={() => void handleItemAction(item.id, act)}
              className={`${
                isCompact ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1 text-xs'
              } rounded-md font-medium transition cursor-pointer disabled:opacity-50 ${cls}`}
            >
              {busyKey === k ? '...' : localizeText(act.label)}
            </button>
          );
        })}
      </div>
    );
  };

  const renderItemCard = (item: A2UiPageItem, isCompact = false) => (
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
        <p className="text-xs text-slate-300 leading-relaxed whitespace-pre-line line-clamp-4">
          {localizeText(item.description)}
        </p>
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
        <div className="pt-1 border-t border-slate-800/80">{renderActionButtons(item, isCompact)}</div>
      )}
    </div>
  );

  return (
    <div className={`${compact ? 'p-3.5 space-y-3.5' : 'p-6 max-w-7xl mx-auto space-y-5'} overflow-y-auto h-full`}>
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-1.5 text-xs text-indigo-400 font-mono mb-1">
            <Sparkles className="w-3.5 h-3.5 shrink-0" />{' '}
            {pageDoc.badge ? localizeText(pageDoc.badge) : `A2UI Page · ${pluginId}`}
          </div>
          <h2 className={`${compact ? 'text-base' : 'text-xl'} font-bold text-white leading-tight`}>
            {localizeText(pageDoc.title)}
          </h2>
          {pageDoc.subtitle && (
            <p className="text-xs text-slate-400 mt-1 max-w-3xl">{localizeText(pageDoc.subtitle)}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {allowedModes.length > 1 && (
            <div className="flex items-center rounded-lg border border-slate-800 bg-slate-900 p-0.5">
              {allowedModes.includes('kanban') && (
                <button
                  type="button"
                  onClick={() => setViewMode('kanban')}
                  title={l('看板视图', 'Kanban View')}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs cursor-pointer ${
                    viewMode === 'kanban' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Kanban className="w-3.5 h-3.5" /> {!compact && l('看板', 'Kanban')}
                </button>
              )}
              {allowedModes.includes('list') && (
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  title={l('卡片列表', 'Card List')}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs cursor-pointer ${
                    viewMode === 'list' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <LayoutList className="w-3.5 h-3.5" /> {!compact && l('列表', 'List')}
                </button>
              )}
              {allowedModes.includes('table') && (
                <button
                  type="button"
                  onClick={() => setViewMode('table')}
                  title={l('表格视图', 'Table View')}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs cursor-pointer ${
                    viewMode === 'table' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Table2 className="w-3.5 h-3.5" /> {!compact && l('表格', 'Table')}
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={onRefresh}
            title={l('刷新数据', 'Refresh')}
            className="p-2 rounded-lg border border-slate-800 bg-slate-900 hover:bg-slate-800 text-slate-300 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>

          {pageDoc.createForm && (
            <button
              type="button"
              onClick={openCreateForm}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white cursor-pointer shadow"
            >
              <Plus className="w-3.5 h-3.5" /> {localizeText(pageDoc.createForm.title)}
            </button>
          )}
        </div>
      </div>

      {/* KPI Stats */}
      {pageDoc.stats && pageDoc.stats.length > 0 && (
        <div className={`grid ${compact ? 'grid-cols-2 gap-2' : 'grid-cols-2 md:grid-cols-4 gap-3'}`}>
          {pageDoc.stats.map((st, idx) => (
            <div key={idx} className="rounded-xl border border-slate-800 bg-slate-900/70 px-3.5 py-2.5">
              <div className="text-[11px] text-slate-400">{localizeText(st.label)}</div>
              <div className={`${compact ? 'text-lg' : 'text-2xl'} font-bold mt-0.5 ${TONE_STAT_ACCENT[st.tone ?? 'neutral']}`}>
                {st.value}
              </div>
              {st.hint && <div className="text-[10px] text-slate-500 mt-0.5">{localizeText(st.hint)}</div>}
            </div>
          ))}
        </div>
      )}

      {/* Dynamic Create Form */}
      {showCreateForm && pageDoc.createForm && (
        <form
          onSubmit={handleSubmitDynamicForm}
          className="rounded-xl border border-indigo-500/40 bg-slate-900/95 p-4 space-y-3.5 shadow-xl"
        >
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold text-white">{localizeText(pageDoc.createForm.title)}</div>
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="p-1 rounded-md text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className={`grid grid-cols-1 ${compact ? '' : 'md:grid-cols-2'} gap-3`}>
            {pageDoc.createForm.fields.map((field) => {
              const val = formValues[field.name] ?? '';
              const onChange = (next: string) =>
                setFormValues((prev) => ({ ...prev, [field.name]: next }));
              const isWide = field.type === 'textarea';
              return (
                <div key={field.name} className={isWide && !compact ? 'md:col-span-2 space-y-1' : 'space-y-1'}>
                  <label className="text-[11px] font-medium text-slate-300">
                    {localizeText(field.label)}
                    {field.required && <span className="text-rose-400 ml-0.5">*</span>}
                  </label>
                  {field.type === 'textarea' ? (
                    <textarea
                      rows={3}
                      required={field.required}
                      value={val}
                      onChange={(e) => onChange(e.target.value)}
                      placeholder={field.placeholder ? localizeText(field.placeholder) : undefined}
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
                          {localizeText(opt.label)}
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
                      placeholder={field.placeholder ? localizeText(field.placeholder) : undefined}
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

      {/* Tabs & Search */}
      {(pageDoc.tabs?.length || pageDoc.searchable) && (
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {pageDoc.tabs && pageDoc.tabs.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {pageDoc.tabs.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onTabChange(t.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition ${
                    activeTab === t.id
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-900 border border-slate-800 text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <span>{localizeText(t.label)}</span>
                  {typeof t.count === 'number' && (
                    <span
                      className={`px-1.5 rounded-full text-[10px] font-mono ${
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
                onSearchChange(searchQuery);
              }}
              className={`relative ${compact ? 'w-full' : 'w-full sm:w-60'}`}
            >
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder={
                  pageDoc.searchPlaceholder ? localizeText(pageDoc.searchPlaceholder) : l('关键字筛选...', 'Filter by keyword...')
                }
                className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs text-white focus:outline-none focus:border-indigo-500"
              />
            </form>
          )}
        </div>
      )}

      {/* Content Views */}
      {viewMode === 'kanban' && pageDoc.kanbanColumns && pageDoc.kanbanColumns.length > 0 ? (
        <div className={`grid ${compact ? 'grid-cols-1 gap-3' : 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5'}`}>
          {pageDoc.kanbanColumns.map((col) => {
            const colItems = pageDoc.items.filter((i) => i.status === col.key);
            return (
              <div
                key={col.key}
                className={`rounded-xl border ${TONE_COL_BORDER[col.tone ?? 'neutral']} bg-slate-900/40 p-3 flex flex-col gap-2.5 min-h-[200px]`}
              >
                <div className="flex items-center justify-between px-1">
                  <span className="text-xs font-semibold text-slate-200">{localizeText(col.label)}</span>
                  <span className="px-2 py-0.5 rounded-full bg-slate-800 text-[10px] font-mono text-slate-400">
                    {colItems.length}
                  </span>
                </div>
                <div className="space-y-2 flex-1">
                  {colItems.length === 0 ? (
                    <div className="text-center py-6 text-[11px] text-slate-600 border border-dashed border-slate-800 rounded-lg">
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
                <th className="px-3.5 py-2.5 font-medium">{l('标题与说明', 'Title & Description')}</th>
                <th className="px-3.5 py-2.5 font-medium">{l('状态', 'Status')}</th>
                <th className="px-3.5 py-2.5 font-medium">{l('标签与属性', 'Tags & Properties')}</th>
                <th className="px-3.5 py-2.5 font-medium text-right">{l('操作', 'Actions')}</th>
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
                  <td className="px-3.5 py-2.5 max-w-md">
                    <div className="font-semibold text-white">{localizeText(item.title)}</div>
                    {item.description && (
                      <div className="text-slate-400 text-[11px] mt-0.5 truncate">{localizeText(item.description)}</div>
                    )}
                  </td>
                  <td className="px-3.5 py-2.5 whitespace-nowrap">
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
                  <td className="px-3.5 py-2.5">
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
                  <td className="px-3.5 py-2.5 text-right">
                    <div className="inline-flex justify-end">{renderActionButtons(item, true)}</div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className={`grid grid-cols-1 ${compact ? '' : 'md:grid-cols-2'} gap-3`}>
          {pageDoc.items.length === 0 && (
            <div className={`${compact ? '' : 'md:col-span-2'} text-center py-10 text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl`}>
              {pageDoc.emptyText ? localizeText(pageDoc.emptyText) : l('暂无数据', 'No data')}
            </div>
          )}
          {pageDoc.items.map((item) => renderItemCard(item, compact))}
        </div>
      )}
    </div>
  );
}
