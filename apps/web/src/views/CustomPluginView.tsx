import { useEffect, useState } from 'react';
import { Plus, Sparkles } from 'lucide-react';
import { invokePluginAction } from '../api';
import { A2UiPageRenderer, type A2UiPageDocument } from '../components/A2UiPageRenderer';
import { useI18n } from '../i18n';

interface LegacyRecord {
  id: string;
  title: string;
  details: string;
  status: string;
  created_by: string;
  created_at: string;
}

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
    void loadPage('all', '');
    void loadReferenceData();
  }, [pluginId, locale]);

  useEffect(() => {
    if (realtimeTick > 0) {
      void loadPage();
    }
  }, [realtimeTick]);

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

  if (!legacyMode && pageDoc) {
    return (
      <A2UiPageRenderer
        pageDoc={pageDoc}
        pluginId={pluginId}
        activeTab={activeTab}
        searchQuery={searchQuery}
        directoryUsers={directoryUsers}
        imChannels={imChannels}
        onTabChange={(tab) => {
          setActiveTab(tab);
          void loadPage(tab, searchQuery);
        }}
        onSearchChange={(q) => {
          setSearchQuery(q);
          void loadPage(activeTab, q);
        }}
        onRefresh={() => void loadPage()}
        onOpenCreateForm={() => void loadReferenceData()}
        onInvokeAction={async (action, payload, label) => {
          await invokePluginAction(pluginId, action, payload);
          await loadPage();
          onToast(
            label
              ? l(`操作「${label}」已完成`, `Action "${localizeText(label)}" completed`)
              : l('已保存到插件独立 PostgreSQL Schema', "Saved to this plugin's isolated PostgreSQL schema")
          );
        }}
        onToast={onToast}
      />
    );
  }

  // Legacy Sandbox Fallback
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
