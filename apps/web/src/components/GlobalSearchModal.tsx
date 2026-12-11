import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Building2,
  CheckSquare,
  CornerDownLeft,
  Globe,
  Palette,
  Search,
  Sparkles,
  Video,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import { apiRequest, type NavItem } from '../api';
import { useI18n } from '../i18n';

interface SearchResult {
  id: string;
  pluginId: string;
  entityType: string;
  title: string;
  snippet: string;
  route: string;
}

interface PaletteEntry {
  key: string;
  group: 'action' | 'app' | 'search';
  title: string;
  subtitle?: string;
  badge?: string;
  icon: 'video' | 'task' | 'doc' | 'wifi' | 'theme' | 'locale' | 'team' | 'app' | 'search';
  keywords?: string;
  onSelect: () => void;
}

export function GlobalSearchModal({
  open,
  navItems = [],
  onClose,
  onNavigate,
  onQuickStartMeeting,
  onOpenDiagnostics,
  onCycleTheme,
  onToggleLocale,
  onOpenWorkspaces,
}: {
  open: boolean;
  navItems?: NavItem[];
  onClose: () => void;
  onNavigate: (route: string) => void;
  onQuickStartMeeting?: () => void;
  onOpenDiagnostics?: () => void;
  onCycleTheme?: () => void;
  onToggleLocale?: () => void;
  onOpenWorkspaces?: () => void;
}) {
  const { l, localizeNavLabel } = useI18n();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setActiveIndex(0);
      return;
    }
    if (!query.trim()) {
      setResults([]);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    const timer = setTimeout(() => {
      void apiRequest<{ results: SearchResult[] }>(
        `/api/search?q=${encodeURIComponent(query)}&limit=15`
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

  const quickActions = useMemo<PaletteEntry[]>(() => {
    const items: PaletteEntry[] = [];
    if (onQuickStartMeeting) {
      items.push({
        key: 'act:meeting',
        group: 'action',
        title: l('立即发起 TyTalk 视频会议', 'Start Instant TyTalk Meeting'),
        subtitle: l('一键建房并支持二维码 / Chrome 免登录入会', 'Create room with QR & Chrome guest link'),
        badge: 'TyTalk',
        icon: 'video',
        keywords: 'meeting tytalk video call 会议 音视频 通话 二维码',
        onSelect: () => {
          onClose();
          onQuickStartMeeting();
        },
      });
    }
    items.push(
      {
        key: 'act:new-task',
        group: 'action',
        title: l('新建待办任务', 'Create New Task'),
        subtitle: l('前往待办看板并打开新建弹窗', 'Open Tasks & Kanban create modal'),
        badge: l('快捷', 'Quick'),
        icon: 'task',
        keywords: 'task todo 新建 待办 任务',
        onSelect: () => {
          onNavigate('/tasks?new=1');
          onClose();
        },
      },
      {
        key: 'act:docs',
        group: 'action',
        title: l('打开知识库文档', 'Open Knowledge Docs'),
        subtitle: l('富文本、在线表格与 PDF 协作', 'Rich docs, sheets & PDFs'),
        icon: 'doc',
        keywords: 'doc wiki sheet excel 知识库 文档 表格',
        onSelect: () => {
          onNavigate('/docs');
          onClose();
        },
      }
    );
    if (onOpenDiagnostics) {
      items.push({
        key: 'act:diag',
        group: 'action',
        title: l('网络与实时连接诊断', 'Connection & Sync Diagnostics'),
        subtitle: l('实测服务器延迟、查看断线原因并一键重连', 'Probe server latency, inspect status & reconnect'),
        icon: 'wifi',
        keywords: 'network offline reconnect ping 网络 离线 重连 诊断',
        onSelect: () => {
          onClose();
          onOpenDiagnostics();
        },
      });
    }
    if (onOpenWorkspaces) {
      items.push({
        key: 'act:ws',
        group: 'action',
        title: l('切换团队 / 邀请成员', 'Switch Workspace / Invite'),
        subtitle: l('管理多团队空间或通过邀请码加入', 'Switch teams or join via invite code'),
        icon: 'team',
        keywords: 'workspace team invite 团队 空间 切换 邀请',
        onSelect: () => {
          onClose();
          onOpenWorkspaces();
        },
      });
    }
    if (onCycleTheme) {
      items.push({
        key: 'act:theme',
        group: 'action',
        title: l('切换页面主题（深色 / 浅色 / 暖纸）', 'Cycle Theme (Dark / Light / Warm)'),
        icon: 'theme',
        keywords: 'theme dark light appearance 主题 深色 浅色 外观',
        onSelect: () => {
          onCycleTheme();
          onClose();
        },
      });
    }
    if (onToggleLocale) {
      items.push({
        key: 'act:locale',
        group: 'action',
        title: l('切换界面语言 (中文 / English)', 'Switch Language (EN / 中文)'),
        icon: 'locale',
        keywords: 'language locale english chinese 语言 英文 中文',
        onSelect: () => {
          onToggleLocale();
          onClose();
        },
      });
    }
    return items;
  }, [l, onClose, onCycleTheme, onNavigate, onOpenDiagnostics, onOpenWorkspaces, onQuickStartMeeting, onToggleLocale]);

  const appEntries = useMemo<PaletteEntry[]>(() => {
    const builtIns: Array<{ route: string; title: string; keywords: string }> = [
      { route: '/home', title: l('工作台首页', 'Workbench Home'), keywords: 'home workbench 工作台 首页' },
      { route: '/harness', title: 'AI Studio', keywords: 'ai studio model agent 模型 助手' },
      { route: '/plugins', title: l('插件与安全中心', 'Plugins & Security'), keywords: 'plugin market security 插件 市场 安全' },
      { route: '/settings', title: l('外观与偏好设置', 'Settings & Preferences'), keywords: 'settings config 设置 偏好' },
    ];
    const fromNav: PaletteEntry[] = navItems.map((n) => {
      const label = localizeNavLabel(n.id, n.label);
      return {
        key: `app:${n.route}`,
        group: 'app',
        title: label,
        subtitle: n.route,
        badge: l('应用', 'App'),
        icon: 'app',
        keywords: `${label} ${n.label} ${n.route} ${n.id}`,
        onSelect: () => {
          onNavigate(n.route);
          onClose();
        },
      };
    });
    const extra: PaletteEntry[] = builtIns.map((b) => ({
      key: `app:${b.route}`,
      group: 'app',
      title: b.title,
      subtitle: b.route,
      badge: l('页面', 'View'),
      icon: 'app',
      keywords: b.keywords,
      onSelect: () => {
        onNavigate(b.route);
        onClose();
      },
    }));
    return [...fromNav, ...extra];
  }, [navItems, l, localizeNavLabel, onNavigate, onClose]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const q = query.trim().toLowerCase();
    const match = (e: PaletteEntry) =>
      !q ||
      e.title.toLowerCase().includes(q) ||
      (e.subtitle ?? '').toLowerCase().includes(q) ||
      (e.keywords ?? '').toLowerCase().includes(q);

    const matchedActions = quickActions.filter(match).slice(0, q ? 4 : 5);
    const matchedApps = q ? appEntries.filter(match).slice(0, 6) : appEntries.slice(0, 5);
    const searchEntries: PaletteEntry[] = results.map((item) => ({
      key: `sr:${item.pluginId}:${item.id}`,
      group: 'search',
      title: item.title,
      subtitle: item.snippet,
      badge: item.entityType,
      icon: 'search',
      onSelect: () => {
        onNavigate(item.route);
        onClose();
      },
    }));
    return q ? [...searchEntries, ...matchedApps, ...matchedActions] : [...matchedActions, ...matchedApps];
  }, [query, quickActions, appEntries, results, onNavigate, onClose]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, results.length]);

  if (!open) return null;

  const renderIcon = (kind: PaletteEntry['icon']) => {
    switch (kind) {
      case 'video':
        return <Video className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
      case 'task':
        return <CheckSquare className="w-3.5 h-3.5 text-amber-400 shrink-0" />;
      case 'doc':
        return <BookOpen className="w-3.5 h-3.5 text-sky-400 shrink-0" />;
      case 'wifi':
        return <Wifi className="w-3.5 h-3.5 text-indigo-400 shrink-0" />;
      case 'theme':
        return <Palette className="w-3.5 h-3.5 text-violet-400 shrink-0" />;
      case 'locale':
        return <Globe className="w-3.5 h-3.5 text-cyan-400 shrink-0" />;
      case 'team':
        return <Building2 className="w-3.5 h-3.5 text-indigo-400 shrink-0" />;
      case 'app':
        return <Zap className="w-3.5 h-3.5 text-indigo-400 shrink-0" />;
      default:
        return <Sparkles className="w-3.5 h-3.5 text-emerald-400 shrink-0" />;
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-start justify-center pt-14 sm:pt-20 p-3 sm:p-4"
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
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((i) => (entries.length > 0 ? (i + 1) % entries.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((i) =>
                  entries.length > 0 ? (i - 1 + entries.length) % entries.length : 0
                );
              } else if (e.key === 'Enter' && entries[activeIndex]) {
                e.preventDefault();
                entries[activeIndex].onSelect();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder={l(
              '搜索消息、文档、任务、同事，或直接输入命令（如 会议 / 主题 / 诊断）...',
              'Search messages, docs, tasks, people, or run a command...'
            )}
            className="flex-1 min-w-0 bg-transparent text-sm text-white focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 hover:text-white cursor-pointer shrink-0"
            >
              {l('清空', 'Clear')}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[60vh] sm:max-h-96 overflow-y-auto p-2 space-y-1">
          {loading && (
            <div className="text-xs text-slate-500 px-3 py-2">
              {l('跨插件检索中...', 'Searching across plugins...')}
            </div>
          )}
          {!loading && entries.length === 0 && (
            <div className="text-xs text-slate-500 p-6 text-center">
              {l(
                '未找到匹配项（已按当前角色权限自动执行 ACL 过滤）',
                'No matching results (automatically ACL-filtered by your permissions)'
              )}
            </div>
          )}
          {entries.map((item, idx) => {
            const active = idx === activeIndex;
            const prevGroup = idx > 0 ? entries[idx - 1]?.group : null;
            const showGroupHeader = item.group !== prevGroup;
            const groupLabel =
              item.group === 'action'
                ? l('快捷操作', 'Quick Commands')
                : item.group === 'app'
                  ? l('直达应用', 'Jump to App')
                  : l('搜索结果', 'Search Results');
            return (
              <div key={item.key}>
                {showGroupHeader && (
                  <div className="px-2.5 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    {groupLabel}
                  </div>
                )}
                <button
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={item.onSelect}
                  className={`w-full text-left rounded-xl px-3 py-2 transition cursor-pointer flex items-center justify-between gap-3 ${
                    active ? 'bg-indigo-600/20 ring-1 ring-indigo-500/40' : 'hover:bg-slate-800/80'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-7 h-7 rounded-lg bg-slate-950/80 border border-slate-800 flex items-center justify-center shrink-0">
                      {renderIcon(item.icon)}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white truncate">{item.title}</div>
                      {item.subtitle && (
                        <div className="text-[11px] text-slate-400 truncate mt-0.5">{item.subtitle}</div>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {item.badge && (
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-indigo-300 whitespace-nowrap">
                        {item.badge}
                      </span>
                    )}
                    {active && <ArrowRight className="w-3.5 h-3.5 text-indigo-400" />}
                  </div>
                </button>
              </div>
            );
          })}
        </div>

        <div className="px-4 py-2 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between gap-2 text-[10px] text-slate-500">
          <span className="inline-flex items-center gap-2 truncate">
            <span className="hidden sm:inline-flex items-center gap-1">
              <kbd className="px-1 py-0.2 rounded bg-slate-800 text-slate-300 font-mono">↑↓</kbd>
              {l('选择', 'Navigate')}
            </span>
            <span className="hidden sm:inline-flex items-center gap-1">
              <CornerDownLeft className="w-2.5 h-2.5" />
              {l('执行', 'Run')}
            </span>
            <span className="truncate">
              {l('跨插件检索 + 快捷命令 · RBAC/ACL', 'Unified Search & Commands · RBAC/ACL')}
            </span>
          </span>
          <span className="whitespace-nowrap shrink-0">{l('ESC 关闭', 'ESC')}</span>
        </div>
      </div>
    </div>
  );
}
