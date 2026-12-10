import { useEffect, useState } from 'react';
import { Search, X } from 'lucide-react';
import { apiRequest } from '../api';
import { useI18n } from '../i18n';

interface SearchResult {
  id: string;
  pluginId: string;
  entityType: string;
  title: string;
  snippet: string;
  route: string;
}

export function GlobalSearchModal({
  open,
  onClose,
  onNavigate,
}: {
  open: boolean;
  onClose: () => void;
  onNavigate: (route: string) => void;
}) {
  const { l } = useI18n();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    const timer = setTimeout(() => {
      void apiRequest<{ results: SearchResult[] }>(
        `/api/search?q=${encodeURIComponent(query)}&limit=20`
      )
        .then((res) => {
          if (active) setResults(res.results);
        })
        .catch(() => {
          if (active) setResults([]);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 120);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, query]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-start justify-center pt-20 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-slate-800">
          <Search className="w-4 h-4 text-indigo-400 shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={l(
              '跨插件全局搜索：人、群聊、消息、任务、知识库(Word/Excel/PDF)、审批...',
              'Search across all plugins: people, channels, messages, tasks, docs/sheets/PDFs, approvals...'
            )}
            className="flex-1 bg-transparent text-sm text-white focus:outline-none"
          />
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-96 overflow-y-auto p-2 space-y-1">
          {loading && (
            <div className="text-xs text-slate-500 p-4 text-center">
              {l('检索中...', 'Searching...')}
            </div>
          )}
          {!loading && results.length === 0 && (
            <div className="text-xs text-slate-500 p-6 text-center">
              {l(
                '未找到匹配项（已按你的当前角色权限自动执行 ACL 过滤）',
                'No matching results (automatically ACL-filtered by your role permissions)'
              )}
            </div>
          )}
          {results.map((item) => (
            <button
              key={`${item.pluginId}:${item.id}`}
              onClick={() => {
                onNavigate(item.route);
                onClose();
              }}
              className="w-full text-left rounded-lg px-3 py-2.5 hover:bg-slate-800/80 transition cursor-pointer flex items-start justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white truncate">{item.title}</div>
                <div className="text-[11px] text-slate-400 truncate mt-0.5">{item.snippet}</div>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-indigo-300 shrink-0">
                {item.entityType}
              </span>
            </button>
          ))}
        </div>

        <div className="px-4 py-2 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between text-[10px] text-slate-500">
          <span>
            {l(
              'RFC-001 统一全局检索 SPI · 严格遵循 RBAC + ACL',
              'RFC-001 Unified Search SPI · Strict RBAC + ACL Enforcement'
            )}
          </span>
          <span>{l('ESC 关闭', 'ESC to close')}</span>
        </div>
      </div>
    </div>
  );
}
