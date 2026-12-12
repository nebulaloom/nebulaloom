import { useState, type ReactNode } from 'react';
import { filterInbox, type InboxFilter } from '../lib/inbox';
import { Bell, CheckCheck, Trash2, X } from 'lucide-react';
import { useI18n } from '../i18n';

export interface NotificationItem {
  id: string;
  topic: string;
  title: string;
  body: string;
  route: string;
  read: boolean;
  mentioned?: boolean;
  timestamp: string;
}

export function NotificationDrawer({
  open,
  items,
  teamInbox,
  onClose,
  onMarkAllRead,
  onClear,
  onClickItem,
}: {
  open: boolean;
  items: NotificationItem[];
  teamInbox?: ReactNode;
  onClose: () => void;
  onMarkAllRead: () => void;
  onClear: () => void;
  onClickItem: (item: NotificationItem) => void;
}) {
  const { l } = useI18n();
  const [filter, setFilter] = useState<InboxFilter>('all');
  if (!open) return null;
  const visible = filterInbox(items, filter);
  const tabs: [InboxFilter, string][] = [
    ['all', l('全部', 'All')], ['unread', l('未读', 'Unread')],
    ['mentions', l('@我', 'Mentions')], ['apps', l('应用', 'Apps')],
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[2px] flex justify-end"
      onClick={onClose}
    >
      <aside
        className="w-full max-w-sm h-full border-l border-slate-800 bg-slate-900 shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-14 px-4 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <Bell className="w-4 h-4 text-indigo-400" />
            {l('消息中心', 'Inbox')}
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={onMarkAllRead}
              title={l('标记当前团队通知已读', 'Mark current team notifications read')}
              className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
            >
              <CheckCheck className="w-4 h-4" />
            </button>
            <button
              onClick={onClear}
              title={l('清空当前团队通知', 'Clear current team notifications')}
              className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1 px-3 py-2 border-b border-slate-800">
          {tabs.map(([id, label]) => <button key={id} type="button" aria-pressed={id === filter}
            onClick={() => setFilter(id)} className={`rounded-lg px-3 py-2 text-xs ${filter === id ? 'bg-indigo-600 text-white' : 'text-slate-300 hover:bg-slate-800'}`}>
            {label} {id === 'unread' && filterInbox(items, id).length}
          </button>)}
        </div>
        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {(filter === 'all' || filter === 'unread') && teamInbox}
          <p className="text-xs font-medium text-slate-400">{l('当前团队动态','Activity in this team')}</p>
          {visible.length === 0 ? (
            <div className="text-center py-12 text-xs text-slate-500">
              {l(
                '暂无新通知。群消息、审批动态、任务变更、文档批注与会议邀请会在此实时汇聚。',
                'No notifications yet. Live messages, approvals, tasks, doc comments, and meeting invites appear here.'
              )}
            </div>
          ) : (
            visible.map((item) => (
              <button
                key={item.id}
                onClick={() => onClickItem(item)}
                className={`w-full text-left rounded-xl border p-3 transition cursor-pointer space-y-1 ${
                  item.read
                    ? 'border-slate-800 bg-slate-950/40 opacity-75'
                    : 'border-indigo-500/40 bg-indigo-950/25'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white truncate">{item.title}</span>
                  {!item.read && <span className="w-2 h-2 rounded-full bg-indigo-500 shrink-0" />}
                </div>
                <div className="text-[11px] text-slate-400 line-clamp-2">{item.body}</div>
                <div className="text-[10px] font-mono text-slate-500">
                  {new Date(item.timestamp).toLocaleTimeString()}{item.mentioned && l(' · 提到了你', ' · Mentioned you')}
                </div>
              </button>
            ))
          )}
        </div>
      </aside>
    </div>
  );
}
