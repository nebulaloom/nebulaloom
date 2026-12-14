import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  CheckCircle2,
  CheckSquare,
  Circle,
  Clock,
  Kanban,
  Link2,
  List,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { invokePluginAction, type BootstrapData } from '../api';
import { readHotCache, writeHotCache } from '../lib/client-cache';
import { useI18n } from '../i18n';

interface TaskSubtask {
  id: string;
  title: string;
  done: boolean;
}

interface TaskItem {
  id: string;
  title: string;
  description: string;
  priority: 'p0' | 'p1' | 'p2' | 'p3';
  status: 'todo' | 'in_progress' | 'done';
  assigneeId: string | null;
  assigneeName: string | null;
  dueDate: string | null;
  listName: string;
  subtasks: TaskSubtask[];
  createdBy: string;
  createdByName: string;
  updatedAt: string;
}

interface LinkedEntity {
  id: string;
  relation: string;
  preview?: { title: string; subtitle?: string; route?: string };
}

const PRIORITY_CLS: Record<string, string> = {
  p0: 'bg-rose-500/20 text-rose-300 border-rose-500/35',
  p1: 'bg-amber-500/20 text-amber-300 border-amber-500/35',
  p2: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/35',
  p3: 'bg-slate-600/25 text-slate-300 border-slate-600/40',
};

export function TasksView({
  bootstrap,
  realtimeTick,
  onNavigate,
  onToast,
  initialTaskId,
  autoOpenCreate = false,
}: {
  bootstrap: BootstrapData;
  realtimeTick: number;
  onNavigate: (route: string) => void;
  onToast: (msg: string, tone?: 'info' | 'error') => void;
  initialTaskId?: string;
  autoOpenCreate?: boolean;
}) {
  const { l, localizeText } = useI18n();
  const meId = bootstrap.principal?.id ?? '';
  const cachedTasks = readHotCache<TaskItem[]>('tasks:list', meId);

  const priorityLabel = (priority: string) => {
    if (priority === 'p0') return l('P0 紧急', 'P0 Urgent');
    if (priority === 'p1') return l('P1 高优', 'P1 High');
    if (priority === 'p3') return l('P3 低优', 'P3 Low');
    return l('P2 常规', 'P2 Normal');
  };

  const columns: Array<{ key: TaskItem['status']; label: string; dot: string }> = [
    { key: 'todo', label: l('待处理', 'To Do'), dot: 'bg-slate-400' },
    { key: 'in_progress', label: l('进行中', 'In Progress'), dot: 'bg-sky-400' },
    { key: 'done', label: l('已完成', 'Done'), dot: 'bg-emerald-400' },
  ];

  const [tasks, setTasks] = useState<TaskItem[]>(() => cachedTasks ?? []);
  const [members, setMembers] = useState<Array<{ id: string; displayName: string }>>([]);
  const [channels, setChannels] = useState<Array<{ id: string; name: string }>>([]);
  const [viewMode, setViewMode] = useState<'kanban' | 'list'>('kanban');
  const [scope, setScope] = useState<'all' | 'mine'>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(!cachedTasks);

  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  useEffect(() => {
    if(initialTaskId) setSelectedTaskId(initialTaskId);
  },[initialTaskId]);
  const [selectedLinks, setSelectedLinks] = useState<LinkedEntity[]>([]);
  const assigneeReqSeqRef = useRef<Record<string, number>>({});
  const [newSubtaskTitle, setNewSubtaskTitle] = useState('');

  // Create modal
  const [createOpen, setCreateOpen] = useState(autoOpenCreate);
  const [formTitle, setFormTitle] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formPriority, setFormPriority] = useState<TaskItem['priority']>('p2');
  const [formAssignee, setFormAssignee] = useState('');
  const [formDue, setFormDue] = useState('');
  const [formChannel, setFormChannel] = useState('');

  useEffect(() => {
    if (autoOpenCreate) setCreateOpen(true);
  }, [autoOpenCreate]);

  const loadTasks = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await invokePluginAction<{ tasks: TaskItem[] }>('official.tasks', 'list_tasks', { search });
      const list = res.result.tasks ?? [];
      setTasks(list);
      if (!search.trim()) {
        writeHotCache('tasks:list', list, meId);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('加载任务失败', 'Failed to load tasks'), 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void invokePluginAction<{ users: Array<{ id: string; displayName: string }> }>('official.auth-org', 'list_users', {})
      .then((r) => setMembers(r.result.users ?? []))
      .catch(() => {});
    void invokePluginAction<{ channels: Array<{ id: string; name: string }> }>('official.im', 'list_channels', {})
      .then((r) => setChannels(r.result.channels ?? []))
      .catch(() => {});
  }, [bootstrap.principal?.workspaceId]);

  useEffect(() => {
    void loadTasks(tasks.length > 0);
  }, [bootstrap.principal?.workspaceId, realtimeTick]);

  const selectedTask = useMemo(
    () => tasks.find((t) => t.id === selectedTaskId) ?? null,
    [tasks, selectedTaskId]
  );

  useEffect(() => {
    if (!selectedTaskId) {
      setSelectedLinks([]);
      return;
    }
    void invokePluginAction<{ linkedEntities?: LinkedEntity[] }>('official.tasks', 'get_task', {
      taskId: selectedTaskId,
    })
      .then((r) => setSelectedLinks(r.result.linkedEntities ?? []))
      .catch(() => setSelectedLinks([]));
  }, [selectedTaskId, realtimeTick]);

  const visibleTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tasks.filter((t) => {
      if (scope === 'mine' && t.assigneeId !== meId && t.createdBy !== meId) return false;
      if (
        q &&
        !t.title.toLowerCase().includes(q) &&
        !localizeText(t.title).toLowerCase().includes(q) &&
        !t.description.toLowerCase().includes(q) &&
        !localizeText(t.description).toLowerCase().includes(q) &&
        !(t.assigneeName ?? '').toLowerCase().includes(q) &&
        !localizeText(t.assigneeName).toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [tasks, scope, search, meId]);

  const handleCreate = async () => {
    if (!formTitle.trim()) return;
    try {
      const res = await invokePluginAction<{ task: TaskItem }>('official.tasks', 'create_task', {
        title: formTitle.trim(),
        description: formDesc.trim(),
        priority: formPriority,
        assigneeId: formAssignee || undefined,
        dueDate: formDue || undefined,
        channelId: formChannel || undefined,
      });
      setCreateOpen(false);
      setFormTitle('');
      setFormDesc('');
      setFormDue('');
      await loadTasks();
      setSelectedTaskId(res.result.task.id);
      onToast(l('已创建协同待办', 'Task created'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('创建任务失败', 'Create task failed'), 'error');
    }
  };

  const handleStatusChange = async (taskId: string, status: TaskItem['status']) => {
    try {
      await invokePluginAction('official.tasks', 'update_status', { taskId, status });
      setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, status } : t)));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('状态更新失败', 'Status update failed'), 'error');
    }
  };

  const handleAddSubtask = async () => {
    if (!selectedTask || !newSubtaskTitle.trim()) return;
    try {
      const res = await invokePluginAction<{ task: TaskItem }>('official.tasks', 'add_subtask', {
        taskId: selectedTask.id,
        title: newSubtaskTitle.trim(),
      });
      setTasks((prev) => prev.map((t) => (t.id === selectedTask.id ? res.result.task : t)));
      setNewSubtaskTitle('');
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('添加子任务失败', 'Add subtask failed'), 'error');
    }
  };

  const handleToggleSubtask = async (taskId: string, subtaskId: string) => {
    try {
      const res = await invokePluginAction<{ task: TaskItem }>('official.tasks', 'toggle_subtask', {
        taskId,
        subtaskId,
      });
      setTasks((prev) => prev.map((t) => (t.id === taskId ? res.result.task : t)));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('更新子任务失败', 'Toggle subtask failed'), 'error');
    }
  };

  const handleSyncCalendar = async (taskId: string) => {
    try {
      await invokePluginAction('official.tasks', 'sync_to_calendar', { taskId });
      onToast(l('已将任务截止日同步到团队日历并建立关联', 'Synced due date to Team Calendar'));
      const detail = await invokePluginAction<{ linkedEntities?: LinkedEntity[] }>('official.tasks', 'get_task', {
        taskId,
      });
      setSelectedLinks(detail.result.linkedEntities ?? []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('同步日历失败', 'Sync to calendar failed'), 'error');
    }
  };

  const handleDelete = async (taskId: string) => {
    try {
      await invokePluginAction('official.tasks', 'delete_task', { taskId });
      if (selectedTaskId === taskId) setSelectedTaskId(null);
      setTasks((prev) => prev.filter((t) => t.id !== taskId));
      onToast(l('任务已删除', 'Task deleted'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('删除失败', 'Delete failed'), 'error');
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row bg-slate-950 text-slate-100">
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2.5 sm:py-3 border-b border-slate-800/80 bg-slate-900/40">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <div className="inline-flex items-center gap-2 shrink-0">
              <CheckSquare className="h-4 w-4 text-emerald-400 shrink-0" />
              <h1 className="text-sm font-semibold whitespace-nowrap">{l('待办与任务看板', 'Tasks & Boards')}</h1>
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-slate-900 p-0.5 border border-slate-800 text-xs shrink-0">
              <button
                onClick={() => setScope('all')}
                className={`rounded-md px-2.5 py-1 whitespace-nowrap cursor-pointer ${
                  scope === 'all' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {l('全部团队', 'Team')} ({tasks.length})
              </button>
              <button
                onClick={() => setScope('mine')}
                className={`rounded-md px-2.5 py-1 whitespace-nowrap cursor-pointer ${
                  scope === 'mine' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {l('我负责/创建', 'Mine')}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap w-full sm:w-auto">
            <div className="relative flex-1 sm:flex-none min-w-[130px]">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={l('搜索任务或负责人...', 'Search tasks...')}
                className="w-full sm:w-40 rounded-lg border border-slate-800 bg-slate-900 pl-8 pr-2.5 py-1.5 text-xs text-slate-100"
              />
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-slate-900 p-0.5 border border-slate-800 shrink-0">
              <button
                onClick={() => setViewMode('kanban')}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs whitespace-nowrap cursor-pointer ${
                  viewMode === 'kanban' ? 'bg-indigo-600 text-white' : 'text-slate-400'
                }`}
              >
                <Kanban className="h-3.5 w-3.5 shrink-0" />
                {l('看板', 'Board')}
              </button>
              <button
                onClick={() => setViewMode('list')}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs whitespace-nowrap cursor-pointer ${
                  viewMode === 'list' ? 'bg-indigo-600 text-white' : 'text-slate-400'
                }`}
              >
                <List className="h-3.5 w-3.5 shrink-0" />
                {l('列表', 'List')}
              </button>
            </div>
            <button
              onClick={() => setCreateOpen(true)}
              className="keep-white inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              {l('新建任务', 'New Task')}
            </button>
          </div>
        </div>

        {/* Main body */}
        <div className="flex-1 min-h-0 overflow-auto p-4">
          {loading ? (
            <div className="flex items-center justify-center h-40 text-xs text-slate-400 gap-2">
              <RefreshCw className="h-4 w-4 animate-spin" />
              {l('正在加载任务...', 'Loading tasks...')}
            </div>
          ) : viewMode === 'kanban' ? (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 h-full">
              {columns.map((col) => {
                const colTasks = visibleTasks.filter((t) => t.status === col.key);
                return (
                  <div
                    key={col.key}
                    className="flex flex-col rounded-2xl border border-slate-800 bg-slate-900/50 overflow-hidden"
                  >
                    <div className="flex items-center justify-between px-3.5 py-3 border-b border-slate-800/80">
                      <div className="flex items-center gap-2 text-xs font-semibold">
                        <span className={`h-2 w-2 rounded-full ${col.dot}`} />
                        <span>{col.label}</span>
                      </div>
                      <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] text-slate-400">
                        {colTasks.length}
                      </span>
                    </div>
                    <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
                      {colTasks.map((t) => {
                        const priCls = PRIORITY_CLS[t.priority] ?? PRIORITY_CLS.p2;
                        const subDone = t.subtasks.filter((s) => s.done).length;
                        return (
                          <div
                            key={t.id}
                            onClick={() => setSelectedTaskId(t.id)}
                            className={`cursor-pointer rounded-xl border p-3 transition space-y-2 ${
                              selectedTaskId === t.id
                                ? 'border-indigo-500 bg-indigo-950/30'
                                : 'border-slate-800 bg-slate-950/85 hover:border-slate-700'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <span
                                className={`text-xs font-medium leading-snug ${
                                  t.status === 'done' ? 'line-through text-slate-400' : 'text-slate-100'
                                }`}
                              >
                                {localizeText(t.title)}
                              </span>
                              <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] ${priCls}`}>
                                {priorityLabel(t.priority)}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                              <span className="inline-flex items-center gap-1">
                                <User className="h-3 w-3" />
                                {t.assigneeName ? localizeText(t.assigneeName) : l('待认领', 'Unassigned')}
                              </span>
                              {t.dueDate && (
                                <span className="inline-flex items-center gap-1">
                                  <Clock className="h-3 w-3" />
                                  {t.dueDate}
                                </span>
                              )}
                              {t.subtasks.length > 0 && (
                                <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] text-emerald-300">
                                  ✓ {subDone}/{t.subtasks.length}
                                </span>
                              )}
                            </div>
                            <div
                              className="flex items-center justify-end gap-1 pt-1"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {t.status !== 'in_progress' && (
                                <button
                                  onClick={() => void handleStatusChange(t.id, 'in_progress')}
                                  className="rounded bg-sky-500/15 px-2 py-0.5 text-[10px] text-sky-300 hover:bg-sky-500/25"
                                >
                                  {l('开始', 'Start')}
                                </button>
                              )}
                              {t.status !== 'done' ? (
                                <button
                                  onClick={() => void handleStatusChange(t.id, 'done')}
                                  className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/25"
                                >
                                  {l('完成', 'Done')}
                                </button>
                              ) : (
                                <button
                                  onClick={() => void handleStatusChange(t.id, 'todo')}
                                  className="rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300"
                                >
                                  {l('重开', 'Reopen')}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-800 bg-slate-900/50 divide-y divide-slate-800/70">
              {visibleTasks.map((t) => {
                const priCls = PRIORITY_CLS[t.priority] ?? PRIORITY_CLS.p2;
                return (
                  <div
                    key={t.id}
                    onClick={() => setSelectedTaskId(t.id)}
                    className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-slate-800/40 cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleStatusChange(t.id, t.status === 'done' ? 'todo' : 'done');
                        }}
                        className="text-slate-400 hover:text-emerald-400"
                      >
                        {t.status === 'done' ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                        ) : (
                          <Circle className="h-4 w-4" />
                        )}
                      </button>
                      <div className="min-w-0">
                        <div className={`text-xs font-medium truncate ${t.status === 'done' ? 'line-through text-slate-500' : ''}`}>
                          {localizeText(t.title)}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {t.assigneeName ? localizeText(t.assigneeName) : l('未指派', 'Unassigned')}
                          {t.dueDate ? ` · ${t.dueDate}` : ''}
                          {t.subtasks.length > 0
                            ? ` · ${l('子任务', 'Subtasks')} ${t.subtasks.filter((s) => s.done).length}/${t.subtasks.length}`
                            : ''}
                        </div>
                      </div>
                    </div>
                    <span className={`rounded border px-2 py-0.5 text-[10px] shrink-0 ${priCls}`}>{priorityLabel(t.priority)}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Right Task Detail Drawer with Subtasks & Calendar Sync */}
      {selectedTask && (
        <aside className="w-full md:w-88 shrink-0 border-t md:border-t-0 md:border-l border-slate-800 bg-slate-900/90 flex flex-col overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
            <span className="text-xs font-semibold">{l('任务详情与子任务', 'Task Detail')}</span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => void handleDelete(selectedTask.id)}
                className="rounded p-1 text-rose-400 hover:bg-rose-500/15"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
              <button onClick={() => setSelectedTaskId(null)} className="rounded p-1 text-slate-400 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-white">{localizeText(selectedTask.title)}</h2>
              {selectedTask.description && (
                <p className="mt-1.5 text-xs text-slate-300 whitespace-pre-wrap leading-relaxed">
                  {localizeText(selectedTask.description)}
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5">
                <div className="text-[10px] text-slate-500 mb-1">{l('负责人', 'Assignee')}</div>
                <select
                  aria-label={l('任务负责人', 'Task Assignee')}
                  value={selectedTask.assigneeId || ''}
                  onChange={async (e) => {
                    const taskId = selectedTask.id;
                    const nextAssigneeId = e.target.value || null;
                    const reqSeq = (assigneeReqSeqRef.current[taskId] ?? 0) + 1;
                    assigneeReqSeqRef.current[taskId] = reqSeq;
                    try {
                      const res = await invokePluginAction<{ task: TaskItem }>('official.tasks', 'update_task', {
                        taskId,
                        assigneeId: nextAssigneeId,
                      });
                      if (assigneeReqSeqRef.current[taskId] !== reqSeq) return;
                      setTasks((prev) =>
                        prev.map((t) => (t.id === taskId ? res.result.task : t))
                      );
                      onToast(
                        nextAssigneeId
                          ? l('已更新任务负责人', 'Task assignee updated')
                          : l('已取消任务指派', 'Task unassigned')
                      );
                    } catch (err) {
                      if (assigneeReqSeqRef.current[taskId] !== reqSeq) return;
                      onToast(
                        err instanceof Error ? err.message : l('更新负责人失败', 'Failed to update assignee'),
                        'error'
                      );
                    }
                  }}
                  className="w-full rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs text-slate-100 focus:outline-none focus:border-indigo-500"
                >
                  <option value="">{l('未指派', 'Unassigned')}</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {localizeText(m.displayName)}
                    </option>
                  ))}
                  {selectedTask.assigneeId && !members.some((m) => m.id === selectedTask.assigneeId) && (
                    <option value={selectedTask.assigneeId}>
                      {selectedTask.assigneeName ? localizeText(selectedTask.assigneeName) : selectedTask.assigneeId}
                    </option>
                  )}
                </select>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5">
                <div className="text-[10px] text-slate-500 mb-1">{l('截止日期', 'Due Date')}</div>
                <div className="mt-0.5 text-slate-200">{selectedTask.dueDate || '—'}</div>
              </div>
            </div>

            <button
              onClick={() => void handleSyncCalendar(selectedTask.id)}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-sky-500/35 bg-sky-500/15 py-2 text-xs font-medium text-sky-200 hover:bg-sky-500/25"
            >
              <Calendar className="h-3.5 w-3.5" />
              {l('一键同步截止日到团队日历', 'Sync Due Date to Calendar')}
            </button>

            {/* Subtasks checklist */}
            <div className="space-y-2 pt-2 border-t border-slate-800">
              <div className="text-xs font-semibold text-slate-200">
                {l('子任务清单', 'Subtasks')} ({selectedTask.subtasks.filter((s) => s.done).length}/
                {selectedTask.subtasks.length})
              </div>
              <div className="space-y-1.5">
                {selectedTask.subtasks.map((sub) => (
                  <button
                    key={sub.id}
                    onClick={() => void handleToggleSubtask(selectedTask.id, sub.id)}
                    className="w-full flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/80 px-2.5 py-2 text-left text-xs hover:border-slate-700"
                  >
                    <span
                      className={`h-4 w-4 rounded flex items-center justify-center border ${
                        sub.done
                          ? 'bg-emerald-600 border-emerald-500 text-white'
                          : 'border-slate-600 text-transparent'
                      }`}
                    >
                      <Check className="h-3 w-3" />
                    </span>
                    <span className={sub.done ? 'line-through text-slate-500' : 'text-slate-200'}>{localizeText(sub.title)}</span>
                  </button>
                ))}
              </div>
              <div className="flex gap-1.5">
                <input
                  value={newSubtaskTitle}
                  onChange={(e) => setNewSubtaskTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleAddSubtask();
                  }}
                  placeholder={l('添加子任务项，回车确认...', 'Add subtask...')}
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                />
                <button
                  onClick={() => void handleAddSubtask()}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs text-white hover:bg-indigo-500"
                >
                  +
                </button>
              </div>
            </div>

            {/* Linked Entities */}
            <div className="space-y-2 pt-2 border-t border-slate-800">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                <Link2 className="h-3.5 w-3.5 text-indigo-400" />
                {l('跨插件溯源关联', 'Linked Entities')} ({selectedLinks.length})
              </div>
              {selectedLinks.length === 0 ? (
                <div className="text-[11px] text-slate-500">{l('暂无关联对象', 'No linked items')}</div>
              ) : (
                selectedLinks.map((lk) => (
                  <button
                    key={lk.id}
                    onClick={() => lk.preview?.route && onNavigate(lk.preview.route)}
                    className="w-full text-left rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-2 hover:border-indigo-500/40"
                  >
                    <div className="text-xs font-medium text-indigo-200 truncate">
                      {lk.preview?.title ? localizeText(lk.preview.title) : lk.relation}
                    </div>
                    {lk.preview?.subtitle && (
                      <div className="text-[10px] text-slate-400 truncate">{localizeText(lk.preview.subtitle)}</div>
                    )}
                  </button>
                ))
              )}
            </div>
          </div>
        </aside>
      )}

      {/* Create Task Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-3.5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{l('新建协同待办', 'Create Task')}</h3>
              <button onClick={() => setCreateOpen(false)} className="text-slate-400 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
            <input
              value={formTitle}
              onChange={(e) => setFormTitle(e.target.value)}
              placeholder={l('任务标题', 'Task title')}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            />
            <textarea
              rows={3}
              value={formDesc}
              onChange={(e) => setFormDesc(e.target.value)}
              placeholder={l('任务描述与验收标准（可选）', 'Description (optional)')}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={formPriority}
                onChange={(e) => setFormPriority(e.target.value as TaskItem['priority'])}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-100"
              >
                <option value="p0">{l('P0 紧急', 'P0 Urgent')}</option>
                <option value="p1">{l('P1 高优', 'P1 High')}</option>
                <option value="p2">{l('P2 常规', 'P2 Normal')}</option>
                <option value="p3">{l('P3 低优', 'P3 Low')}</option>
              </select>
              <input
                type="date"
                value={formDue}
                onChange={(e) => setFormDue(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-100"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={formAssignee}
                onChange={(e) => setFormAssignee(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-100"
              >
                <option value="">{l('指派负责人（可选）', 'Assignee (optional)')}</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {localizeText(m.displayName)}
                  </option>
                ))}
              </select>
              <select
                value={formChannel}
                onChange={(e) => setFormChannel(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-slate-100"
              >
                <option value="">{l('同步群卡片（可选）', 'Notify channel')}</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{localizeText(c.name)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                onClick={() => setCreateOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                onClick={() => void handleCreate()}
                className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
              >
                {l('创建任务', 'Create')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
