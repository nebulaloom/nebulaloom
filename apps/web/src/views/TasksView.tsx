import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  Check,
  CheckCircle2,
  CheckSquare,
  Circle,
  Clock,
  GripVertical,
  Kanban,
  Link2,
  List,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { invokePluginAction, type BootstrapData } from '../api';
import { readHotCache, writeHotCache } from '../lib/client-cache';
import { useI18n } from '../i18n';
import { ConfirmDialog } from '../components/ConfirmDialog';

interface TaskSubtask {
  id: string;
  title: string;
  done: boolean;
}

interface TaskComment {
  id: string;
  taskId: string;
  authorId: string;
  authorName: string;
  content: string;
  createdAt: string;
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

function getTodayDateStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isTaskOverdue(t: TaskItem, todayStr: string): boolean {
  return Boolean(t.dueDate && t.status !== 'done' && t.dueDate < todayStr);
}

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
  const todayStr = getTodayDateStr();

  const priorityLabel = (priority: string) => {
    if (priority === 'p0') return l('P0 紧急', 'P0 Urgent');
    if (priority === 'p1') return l('P1 高优', 'P1 High');
    if (priority === 'p3') return l('P3 低优', 'P3 Low');
    return l('P2 常规', 'P2 Normal');
  };

  const columns: Array<{ key: TaskItem['status']; label: string; dot: string; ring: string }> = [
    { key: 'todo', label: l('待处理', 'To Do'), dot: 'bg-slate-400', ring: 'border-slate-500/60 bg-slate-800/30' },
    { key: 'in_progress', label: l('进行中', 'In Progress'), dot: 'bg-sky-400', ring: 'border-sky-500/60 bg-sky-500/10' },
    { key: 'done', label: l('已完成', 'Done'), dot: 'bg-emerald-400', ring: 'border-emerald-500/60 bg-emerald-500/10' },
  ];

  const [tasks, setTasks] = useState<TaskItem[]>(() => cachedTasks ?? []);
  const [members, setMembers] = useState<Array<{ id: string; displayName: string }>>([]);
  const [channels, setChannels] = useState<Array<{ id: string; name: string }>>([]);
  const [viewMode, setViewMode] = useState<'kanban' | 'list'>('kanban');
  const [scope, setScope] = useState<'all' | 'mine'>('all');
  const [priorityFilter, setPriorityFilter] = useState<'all' | TaskItem['priority']>('all');
  const [assigneeFilter, setAssigneeFilter] = useState<string>('all');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(!cachedTasks);

  // Drag-and-drop state
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<TaskItem['status'] | null>(null);

  // Inline column quick-add
  const [quickAddDraft, setQuickAddDraft] = useState<Record<TaskItem['status'], string>>({
    todo: '',
    in_progress: '',
    done: '',
  });
  const [quickAddBusyCol, setQuickAddBusyCol] = useState<TaskItem['status'] | null>(null);

  // Detail drawer state
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  useEffect(() => {
    if (initialTaskId) setSelectedTaskId(initialTaskId);
  }, [initialTaskId]);
  const [selectedLinks, setSelectedLinks] = useState<LinkedEntity[]>([]);
  const [comments, setComments] = useState<TaskComment[]>([]);
  const [newComment, setNewComment] = useState('');
  const [postingComment, setPostingComment] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftDesc, setDraftDesc] = useState('');
  const [savingDetail, setSavingDetail] = useState(false);
  const updateReqSeqRef = useRef<Record<string, number>>({});
  const detailReqSeqRef = useRef(0);
  const [newSubtaskTitle, setNewSubtaskTitle] = useState('');
  const [pendingDeleteTask, setPendingDeleteTask] = useState<TaskItem | null>(null);
  const [deletingTask, setDeletingTask] = useState(false);

  // Create modal
  const [createOpen, setCreateOpen] = useState(autoOpenCreate);
  const [formTitle, setFormTitle] = useState('');
  const [formDesc, setFormDesc] = useState('');
  const [formPriority, setFormPriority] = useState<TaskItem['priority']>('p2');
  const [formAssignee, setFormAssignee] = useState('');
  const [formDue, setFormDue] = useState('');
  const [formChannel, setFormChannel] = useState('');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (autoOpenCreate) setCreateOpen(true);
  }, [autoOpenCreate]);

  useEffect(() => {
    if (!createOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCreateOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [createOpen]);

  // Always load full workspace task list (filter locally to avoid realtimeTick + search overwrites)
  const loadTasks = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await invokePluginAction<{ tasks: TaskItem[] }>('official.tasks', 'list_tasks', {});
      const list = res.result.tasks ?? [];
      setTasks(list);
      writeHotCache('tasks:list', list, meId);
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

  // Sync drawer inline editor drafts when switching selected task
  useEffect(() => {
    if (selectedTask) {
      setDraftTitle(selectedTask.title);
      setDraftDesc(selectedTask.description || '');
    } else {
      setDraftTitle('');
      setDraftDesc('');
    }
  }, [selectedTask?.id, selectedTask?.updatedAt]);

  useEffect(() => {
    if (!selectedTaskId) {
      setSelectedLinks([]);
      setComments([]);
      return;
    }
    const reqId = ++detailReqSeqRef.current;
    void Promise.all([
      invokePluginAction<{ linkedEntities?: LinkedEntity[] }>('official.tasks', 'get_task', {
        taskId: selectedTaskId,
      }).catch(() => null),
      invokePluginAction<{ comments?: TaskComment[] }>('official.tasks', 'list_comments', {
        taskId: selectedTaskId,
      }).catch(() => null),
    ]).then(([detailRes, commentsRes]) => {
      if (detailReqSeqRef.current !== reqId) return;
      setSelectedLinks(detailRes?.result?.linkedEntities ?? []);
      setComments(commentsRes?.result?.comments ?? []);
    });
  }, [selectedTaskId, realtimeTick]);

  const overdueCount = useMemo(
    () => tasks.filter((t) => isTaskOverdue(t, todayStr)).length,
    [tasks, todayStr]
  );

  const visibleTasks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tasks.filter((t) => {
      if (scope === 'mine' && t.assigneeId !== meId && t.createdBy !== meId) return false;
      if (priorityFilter !== 'all' && t.priority !== priorityFilter) return false;
      if (assigneeFilter === '__unassigned__' && t.assigneeId) return false;
      if (assigneeFilter !== 'all' && assigneeFilter !== '__unassigned__' && t.assigneeId !== assigneeFilter) return false;
      if (overdueOnly && !isTaskOverdue(t, todayStr)) return false;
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
  }, [tasks, scope, priorityFilter, assigneeFilter, overdueOnly, search, meId, todayStr, localizeText]);

  const patchTaskField = async (
    taskId: string,
    patch: Record<string, unknown>,
    successMsg?: string
  ) => {
    const reqSeq = (updateReqSeqRef.current[taskId] ?? 0) + 1;
    updateReqSeqRef.current[taskId] = reqSeq;
    setSavingDetail(true);
    try {
      const res = await invokePluginAction<{ task: TaskItem }>('official.tasks', 'update_task', {
        taskId,
        ...patch,
      });
      if (updateReqSeqRef.current[taskId] !== reqSeq) return;
      setTasks((prev) => prev.map((t) => (t.id === taskId ? res.result.task : t)));
      if (successMsg) onToast(successMsg);
    } catch (err) {
      if (updateReqSeqRef.current[taskId] !== reqSeq) return;
      onToast(err instanceof Error ? err.message : l('更新任务失败', 'Failed to update task'), 'error');
    } finally {
      if (updateReqSeqRef.current[taskId] === reqSeq) setSavingDetail(false);
    }
  };

  const handleCreate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!formTitle.trim() || creating) return;
    setCreating(true);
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
      setFormChannel('');
      await loadTasks(true);
      setSelectedTaskId(res.result.task.id);
      onToast(l('已创建协同待办', 'Task created'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('创建任务失败', 'Create task failed'), 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleQuickAdd = async (status: TaskItem['status']) => {
    const title = (quickAddDraft[status] || '').trim();
    if (!title || quickAddBusyCol) return;
    setQuickAddBusyCol(status);
    try {
      const res = await invokePluginAction<{ task: TaskItem }>('official.tasks', 'create_task', {
        title,
        priority: priorityFilter !== 'all' ? priorityFilter : 'p2',
        status,
        assigneeId: scope === 'mine' ? meId : undefined,
      });
      setQuickAddDraft((prev) => ({ ...prev, [status]: '' }));
      setTasks((prev) => [res.result.task, ...prev]);
      onToast(l('已快速添加任务', 'Task added'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('添加失败', 'Failed to add task'), 'error');
    } finally {
      setQuickAddBusyCol(null);
    }
  };

  const handleStatusChange = async (taskId: string, status: TaskItem['status']) => {
    const prevTasks = tasks;
    setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, status } : t)));
    try {
      await invokePluginAction('official.tasks', 'update_status', { taskId, status });
    } catch (err) {
      setTasks(prevTasks);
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

  const handleDeleteSubtask = async (taskId: string, subtaskId: string) => {
    try {
      const res = await invokePluginAction<{ task: TaskItem }>('official.tasks', 'delete_subtask', {
        taskId,
        subtaskId,
      });
      setTasks((prev) => prev.map((t) => (t.id === taskId ? res.result.task : t)));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('删除子任务失败', 'Delete subtask failed'), 'error');
    }
  };

  const handlePostComment = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!selectedTask || !newComment.trim() || postingComment) return;
    setPostingComment(true);
    try {
      const res = await invokePluginAction<{ comment: TaskComment }>('official.tasks', 'add_comment', {
        taskId: selectedTask.id,
        content: newComment.trim(),
      });
      setComments((prev) => [...prev, res.result.comment]);
      setNewComment('');
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('发送评论失败', 'Failed to post comment'), 'error');
    } finally {
      setPostingComment(false);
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

  const confirmDeleteTask = async () => {
    if (!pendingDeleteTask) return;
    setDeletingTask(true);
    try {
      const taskId = pendingDeleteTask.id;
      await invokePluginAction('official.tasks', 'delete_task', { taskId });
      if (selectedTaskId === taskId) setSelectedTaskId(null);
      setTasks((prev) => prev.filter((t) => t.id !== taskId));
      setPendingDeleteTask(null);
      onToast(l('任务已删除', 'Task deleted'));
    } catch (err) {
      onToast(err instanceof Error ? err.message : l('删除失败', 'Delete failed'), 'error');
    } finally {
      setDeletingTask(false);
    }
  };

  const hasActiveFilters =
    priorityFilter !== 'all' || assigneeFilter !== 'all' || overdueOnly || search.trim().length > 0;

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
                  scope === 'all' ? 'bg-indigo-600 text-white keep-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {l('全部团队', 'Team')} ({tasks.length})
              </button>
              <button
                onClick={() => setScope('mine')}
                className={`rounded-md px-2.5 py-1 whitespace-nowrap cursor-pointer ${
                  scope === 'mine' ? 'bg-indigo-600 text-white keep-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {l('我负责/创建', 'Mine')}
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap w-full sm:w-auto">
            <div className="relative flex-1 sm:flex-none min-w-[140px]">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={l('搜索任务或负责人...', 'Search tasks...')}
                className="w-full sm:w-44 rounded-lg border border-slate-800 bg-slate-900 pl-8 pr-6 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-indigo-500"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label={l('清空搜索', 'Clear search')}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-slate-900 p-0.5 border border-slate-800 shrink-0">
              <button
                onClick={() => setViewMode('kanban')}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs whitespace-nowrap cursor-pointer ${
                  viewMode === 'kanban' ? 'bg-indigo-600 text-white keep-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Kanban className="h-3.5 w-3.5 shrink-0" />
                {l('看板', 'Board')}
              </button>
              <button
                onClick={() => setViewMode('list')}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs whitespace-nowrap cursor-pointer ${
                  viewMode === 'list' ? 'bg-indigo-600 text-white keep-white' : 'text-slate-400 hover:text-slate-200'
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

        {/* Filter strip: Priority + Assignee + Overdue */}
        <div className="flex flex-wrap items-center gap-2 px-3 sm:px-4 py-2 border-b border-slate-800/60 bg-slate-950/80 text-[11px]">
          <div className="flex items-center gap-1 flex-wrap">
            {(['all', 'p0', 'p1', 'p2', 'p3'] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPriorityFilter(p)}
                className={`px-2 py-0.5 rounded-md border transition cursor-pointer ${
                  priorityFilter === p
                    ? 'bg-indigo-600/25 border-indigo-500 text-indigo-200 font-medium'
                    : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {p === 'all' ? l('全部优先级', 'All Priorities') : p.toUpperCase()}
              </button>
            ))}
          </div>

          <select
            aria-label={l('按负责人筛选', 'Filter by Assignee')}
            value={assigneeFilter}
            onChange={(e) => setAssigneeFilter(e.target.value)}
            className="rounded-md border border-slate-800 bg-slate-900 px-2 py-0.5 text-[11px] text-slate-200 focus:outline-none focus:border-indigo-500"
          >
            <option value="all">{l('全部负责人', 'All Assignees')}</option>
            <option value="__unassigned__">{l('未指派', 'Unassigned')}</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {localizeText(m.displayName)}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setOverdueOnly((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border transition cursor-pointer ${
              overdueOnly
                ? 'bg-rose-500/20 border-rose-500/60 text-rose-200 font-medium'
                : overdueCount > 0
                  ? 'bg-rose-500/10 border-rose-500/25 text-rose-300 hover:bg-rose-500/20'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            <AlertCircle className="h-3 w-3" />
            {l('仅看逾期', 'Overdue')}
            {overdueCount > 0 && <span className="font-mono">({overdueCount})</span>}
          </button>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => {
                setPriorityFilter('all');
                setAssigneeFilter('all');
                setOverdueOnly(false);
                setSearch('');
              }}
              className="text-slate-400 hover:text-white underline ml-auto cursor-pointer"
            >
              {l('重置筛选', 'Reset filters')}
            </button>
          )}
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
                const isDropActive = dragOverCol === col.key && Boolean(draggingTaskId);
                return (
                  <div
                    key={col.key}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (dragOverCol !== col.key) setDragOverCol(col.key);
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        setDragOverCol(null);
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const droppedId = e.dataTransfer.getData('text/plain') || draggingTaskId;
                      setDragOverCol(null);
                      setDraggingTaskId(null);
                      if (droppedId) {
                        const existing = tasks.find((x) => x.id === droppedId);
                        if (existing && existing.status !== col.key) {
                          void handleStatusChange(droppedId, col.key);
                        }
                      }
                    }}
                    className={`flex flex-col rounded-2xl border overflow-hidden transition-colors ${
                      isDropActive ? col.ring : 'border-slate-800 bg-slate-900/50'
                    }`}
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
                      {colTasks.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-slate-800/80 py-8 px-3 text-center text-[11px] text-slate-500">
                          {l('拖放卡片到此处，或在下方快速添加', 'Drop a task here or quick-add below')}
                        </div>
                      ) : (
                        colTasks.map((t) => {
                          const priCls = PRIORITY_CLS[t.priority] ?? PRIORITY_CLS.p2;
                          const subDone = t.subtasks.filter((s) => s.done).length;
                          const overdue = isTaskOverdue(t, todayStr);
                          return (
                            <div
                              key={t.id}
                              draggable
                              onDragStart={(e) => {
                                setDraggingTaskId(t.id);
                                e.dataTransfer.setData('text/plain', t.id);
                                e.dataTransfer.effectAllowed = 'move';
                              }}
                              onDragEnd={() => {
                                setDraggingTaskId(null);
                                setDragOverCol(null);
                              }}
                              onClick={() => setSelectedTaskId(t.id)}
                              className={`group cursor-pointer rounded-xl border p-3 transition space-y-2 ${
                                draggingTaskId === t.id ? 'opacity-50' : ''
                              } ${
                                selectedTaskId === t.id
                                  ? 'border-indigo-500 bg-indigo-950/30 shadow-sm shadow-indigo-500/10'
                                  : 'border-slate-800 bg-slate-950/85 hover:border-slate-700'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex items-start gap-1.5 min-w-0">
                                  <GripVertical className="h-3.5 w-3.5 text-slate-600 group-hover:text-slate-400 shrink-0 mt-0.5 cursor-grab" />
                                  <span
                                    className={`text-xs font-medium leading-snug ${
                                      t.status === 'done' ? 'line-through text-slate-400' : 'text-slate-100'
                                    }`}
                                  >
                                    {localizeText(t.title)}
                                  </span>
                                </div>
                                <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] ${priCls}`}>
                                  {priorityLabel(t.priority)}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400 pl-5">
                                <span className="inline-flex items-center gap-1">
                                  <User className="h-3 w-3" />
                                  {t.assigneeName ? localizeText(t.assigneeName) : l('待认领', 'Unassigned')}
                                </span>
                                {t.dueDate && (
                                  <span
                                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 ${
                                      overdue
                                        ? 'bg-rose-500/20 text-rose-300 border border-rose-500/35 font-medium'
                                        : ''
                                    }`}
                                  >
                                    <Clock className="h-3 w-3" />
                                    {t.dueDate}
                                    {overdue ? ` · ${l('已逾期', 'Overdue')}` : ''}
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
                                {t.status === 'in_progress' && (
                                  <button
                                    type="button"
                                    onClick={() => void handleStatusChange(t.id, 'todo')}
                                    className="rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700 cursor-pointer"
                                  >
                                    {l('退回待办', 'To Do')}
                                  </button>
                                )}
                                {t.status !== 'in_progress' && (
                                  <button
                                    type="button"
                                    onClick={() => void handleStatusChange(t.id, 'in_progress')}
                                    className="rounded bg-sky-500/15 px-2 py-0.5 text-[10px] text-sky-300 hover:bg-sky-500/25 cursor-pointer"
                                  >
                                    {l('开始', 'Start')}
                                  </button>
                                )}
                                {t.status !== 'done' ? (
                                  <button
                                    type="button"
                                    onClick={() => void handleStatusChange(t.id, 'done')}
                                    className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] text-emerald-300 hover:bg-emerald-500/25 cursor-pointer"
                                  >
                                    {l('完成', 'Done')}
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => void handleStatusChange(t.id, 'todo')}
                                    className="rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700 cursor-pointer"
                                  >
                                    {l('重开', 'Reopen')}
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                    {/* Inline Quick-Add per column */}
                    <div className="p-2.5 border-t border-slate-800/70 bg-slate-950/60 flex items-center gap-1.5">
                      <input
                        value={quickAddDraft[col.key]}
                        onChange={(e) =>
                          setQuickAddDraft((prev) => ({ ...prev, [col.key]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleQuickAdd(col.key);
                        }}
                        placeholder={l('+ 快速添加任务，回车保存...', '+ Quick add task...')}
                        className="flex-1 min-w-0 rounded-lg bg-slate-900 border border-slate-800 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                      />
                      {quickAddDraft[col.key].trim() && (
                        <button
                          type="button"
                          disabled={quickAddBusyCol === col.key}
                          onClick={() => void handleQuickAdd(col.key)}
                          className="rounded-lg bg-indigo-600 hover:bg-indigo-500 px-2.5 py-1.5 text-xs text-white keep-white shrink-0 cursor-pointer disabled:opacity-50"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : visibleTasks.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 py-14 px-6 text-center space-y-2">
              <CheckSquare className="h-8 w-8 text-slate-600 mx-auto" />
              <div className="text-xs font-medium text-slate-300">
                {hasActiveFilters
                  ? l('当前筛选条件下没有匹配的任务', 'No tasks match current filters')
                  : l('还没有待办任务', 'No tasks yet')}
              </div>
              <div className="text-[11px] text-slate-500">
                {l('点击右上角「新建任务」或重置筛选条件查看全部任务', 'Click "New Task" above or reset filters to view all tasks')}
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-800 bg-slate-900/50 divide-y divide-slate-800/70">
              {visibleTasks.map((t) => {
                const priCls = PRIORITY_CLS[t.priority] ?? PRIORITY_CLS.p2;
                const overdue = isTaskOverdue(t, todayStr);
                return (
                  <div
                    key={t.id}
                    onClick={() => setSelectedTaskId(t.id)}
                    className={`flex items-center justify-between gap-3 px-4 py-3 hover:bg-slate-800/40 cursor-pointer ${
                      selectedTaskId === t.id ? 'bg-indigo-950/25' : ''
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleStatusChange(t.id, t.status === 'done' ? 'todo' : 'done');
                        }}
                        aria-label={l('切换完成状态', 'Toggle done')}
                        className="text-slate-400 hover:text-emerald-400 cursor-pointer"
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
                        <div className="text-[11px] text-slate-400 flex items-center gap-1.5 flex-wrap">
                          <span>{t.assigneeName ? localizeText(t.assigneeName) : l('未指派', 'Unassigned')}</span>
                          {t.dueDate && (
                            <span className={overdue ? 'text-rose-300 font-medium' : ''}>
                              · {t.dueDate} {overdue ? `(${l('已逾期', 'Overdue')})` : ''}
                            </span>
                          )}
                          {t.subtasks.length > 0 && (
                            <span>
                              · {l('子任务', 'Subtasks')} {t.subtasks.filter((s) => s.done).length}/{t.subtasks.length}
                            </span>
                          )}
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

      {/* Right Editable Task Detail Drawer with Subtasks, Comments & Calendar Sync */}
      {selectedTask && (
        <aside className="w-full md:w-96 shrink-0 border-t md:border-t-0 md:border-l border-slate-800 bg-slate-900/95 flex flex-col overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold">{l('任务详情与协作', 'Task Details')}</span>
              {savingDetail && <RefreshCw className="h-3 w-3 animate-spin text-indigo-400" />}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label={l('删除任务', 'Delete task')}
                title={l('删除任务', 'Delete task')}
                onClick={() => setPendingDeleteTask(selectedTask)}
                className="rounded p-1.5 text-rose-400 hover:bg-rose-500/15 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label={l('关闭详情', 'Close detail')}
                onClick={() => setSelectedTaskId(null)}
                className="rounded p-1.5 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* Inline Editable Title & Description */}
            <div className="space-y-2">
              <input
                aria-label={l('编辑任务标题', 'Edit task title')}
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                onBlur={() => {
                  const trimmed = draftTitle.trim();
                  if (trimmed && trimmed !== selectedTask.title) {
                    void patchTaskField(selectedTask.id, { title: trimmed }, l('任务标题已更新', 'Title updated'));
                  } else {
                    setDraftTitle(selectedTask.title);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                }}
                className="w-full rounded-lg bg-slate-950/60 border border-transparent hover:border-slate-700 focus:border-indigo-500 px-2.5 py-1.5 text-sm font-semibold text-white focus:outline-none"
              />
              <textarea
                aria-label={l('编辑任务描述', 'Edit task description')}
                rows={3}
                value={draftDesc}
                onChange={(e) => setDraftDesc(e.target.value)}
                onBlur={() => {
                  if (draftDesc.trim() !== (selectedTask.description || '').trim()) {
                    void patchTaskField(selectedTask.id, { description: draftDesc.trim() });
                  }
                }}
                placeholder={l('补充任务背景、验收标准或交付说明...', 'Add description or acceptance criteria...')}
                className="w-full rounded-lg bg-slate-950/60 border border-slate-800 hover:border-slate-700 focus:border-indigo-500 px-2.5 py-2 text-xs text-slate-200 placeholder-slate-500 focus:outline-none resize-none leading-relaxed"
              />
            </div>

            {/* Editable Status & Priority */}
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5">
                <div className="text-[10px] text-slate-500 mb-1">{l('状态', 'Status')}</div>
                <select
                  aria-label={l('任务状态', 'Task Status')}
                  value={selectedTask.status}
                  onChange={(e) =>
                    void handleStatusChange(selectedTask.id, e.target.value as TaskItem['status'])
                  }
                  className="w-full rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs text-slate-100 focus:outline-none focus:border-indigo-500"
                >
                  <option value="todo">{l('待处理', 'To Do')}</option>
                  <option value="in_progress">{l('进行中', 'In Progress')}</option>
                  <option value="done">{l('已完成', 'Done')}</option>
                </select>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5">
                <div className="text-[10px] text-slate-500 mb-1">{l('优先级', 'Priority')}</div>
                <select
                  aria-label={l('任务优先级', 'Task Priority')}
                  value={selectedTask.priority}
                  onChange={(e) =>
                    void patchTaskField(
                      selectedTask.id,
                      { priority: e.target.value },
                      l('优先级已更新', 'Priority updated')
                    )
                  }
                  className="w-full rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs text-slate-100 focus:outline-none focus:border-indigo-500"
                >
                  <option value="p0">{l('P0 紧急', 'P0 Urgent')}</option>
                  <option value="p1">{l('P1 高优', 'P1 High')}</option>
                  <option value="p2">{l('P2 常规', 'P2 Normal')}</option>
                  <option value="p3">{l('P3 低优', 'P3 Low')}</option>
                </select>
              </div>
            </div>

            {/* Editable Assignee & Due Date */}
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5">
                <div className="text-[10px] text-slate-500 mb-1">{l('负责人', 'Assignee')}</div>
                <select
                  aria-label={l('任务负责人', 'Task Assignee')}
                  value={selectedTask.assigneeId || ''}
                  onChange={(e) => {
                    const nextAssigneeId = e.target.value || null;
                    void patchTaskField(
                      selectedTask.id,
                      { assigneeId: nextAssigneeId },
                      nextAssigneeId
                        ? l('已更新任务负责人', 'Task assignee updated')
                        : l('已取消任务指派', 'Task unassigned')
                    );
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
                <div className="text-[10px] text-slate-500 mb-1 flex items-center justify-between">
                  <span>{l('截止日期', 'Due Date')}</span>
                  {isTaskOverdue(selectedTask, todayStr) && (
                    <span className="text-rose-400 font-semibold">{l('已逾期', 'Overdue')}</span>
                  )}
                </div>
                <input
                  type="date"
                  aria-label={l('截止日期', 'Due Date')}
                  value={selectedTask.dueDate || ''}
                  onChange={(e) =>
                    void patchTaskField(
                      selectedTask.id,
                      { dueDate: e.target.value || null },
                      l('截止日期已更新', 'Due date updated')
                    )
                  }
                  className="w-full rounded bg-slate-900 border border-slate-700 px-2 py-1 text-xs text-slate-100 focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleSyncCalendar(selectedTask.id)}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-sky-500/35 bg-sky-500/15 py-2 text-xs font-medium text-sky-200 hover:bg-sky-500/25 cursor-pointer"
            >
              <Calendar className="h-3.5 w-3.5" />
              {l('一键同步截止日到团队日历', 'Sync Due Date to Calendar')}
            </button>

            {/* Subtasks checklist with delete */}
            <div className="space-y-2 pt-2 border-t border-slate-800">
              <div className="text-xs font-semibold text-slate-200">
                {l('子任务清单', 'Subtasks')} ({selectedTask.subtasks.filter((s) => s.done).length}/
                {selectedTask.subtasks.length})
              </div>
              <div className="space-y-1.5">
                {selectedTask.subtasks.map((sub) => (
                  <div
                    key={sub.id}
                    className="group flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/80 px-2.5 py-2 text-xs hover:border-slate-700"
                  >
                    <button
                      type="button"
                      onClick={() => void handleToggleSubtask(selectedTask.id, sub.id)}
                      className="flex-1 flex items-center gap-2 text-left min-w-0 cursor-pointer"
                    >
                      <span
                        className={`h-4 w-4 rounded shrink-0 flex items-center justify-center border ${
                          sub.done
                            ? 'bg-emerald-600 border-emerald-500 text-white'
                            : 'border-slate-600 text-transparent'
                        }`}
                      >
                        <Check className="h-3 w-3" />
                      </span>
                      <span className={`truncate ${sub.done ? 'line-through text-slate-500' : 'text-slate-200'}`}>
                        {localizeText(sub.title)}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={l('删除子任务', 'Delete subtask')}
                      onClick={() => void handleDeleteSubtask(selectedTask.id, sub.id)}
                      className="opacity-60 group-hover:opacity-100 text-slate-500 hover:text-rose-400 p-0.5 cursor-pointer"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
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
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-indigo-500"
                />
                <button
                  type="button"
                  onClick={() => void handleAddSubtask()}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs text-white keep-white hover:bg-indigo-500 cursor-pointer"
                >
                  +
                </button>
              </div>
            </div>

            {/* Task Comments */}
            <div className="space-y-2 pt-2 border-t border-slate-800">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <MessageSquare className="h-3.5 w-3.5 text-sky-400" />
                {l('进度讨论', 'Comments')} ({comments.length})
              </div>
              {comments.length > 0 && (
                <div className="space-y-1.5 max-h-44 overflow-y-auto">
                  {comments.map((cm) => (
                    <div
                      key={cm.id}
                      className="rounded-lg border border-slate-800/90 bg-slate-950/70 px-2.5 py-2 space-y-1"
                    >
                      <div className="flex items-center justify-between text-[10px] text-slate-400">
                        <span className="font-medium text-slate-300">{localizeText(cm.authorName)}</span>
                        <span>{new Date(cm.createdAt).toLocaleString()}</span>
                      </div>
                      <div className="text-xs text-slate-200 whitespace-pre-wrap break-words">{cm.content}</div>
                    </div>
                  ))}
                </div>
              )}
              <form onSubmit={handlePostComment} className="flex gap-1.5">
                <input
                  value={newComment}
                  onChange={(e) => setNewComment(e.target.value)}
                  placeholder={l('记录进展或 @ 协同说明...', 'Write a progress update...')}
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100 focus:outline-none focus:border-indigo-500"
                />
                <button
                  type="submit"
                  disabled={postingComment || !newComment.trim()}
                  aria-label={l('发送评论', 'Post comment')}
                  className="rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs text-white keep-white hover:bg-indigo-500 disabled:opacity-40 cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" />
                </button>
              </form>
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
                    type="button"
                    onClick={() => lk.preview?.route && onNavigate(lk.preview.route)}
                    className="w-full text-left rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-2 hover:border-indigo-500/40 cursor-pointer"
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
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
          onClick={() => setCreateOpen(false)}
        >
          <form
            onSubmit={handleCreate}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-5 space-y-3.5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">{l('新建协同待办', 'Create Task')}</h3>
              <button type="button" onClick={() => setCreateOpen(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="h-4 w-4" />
              </button>
            </div>
            <input
              autoFocus
              required
              value={formTitle}
              onChange={(e) => setFormTitle(e.target.value)}
              placeholder={l('任务标题', 'Task title')}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-indigo-500"
            />
            <textarea
              rows={3}
              value={formDesc}
              onChange={(e) => setFormDesc(e.target.value)}
              placeholder={l('任务描述与验收标准（可选）', 'Description (optional)')}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:outline-none focus:border-indigo-500"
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
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 cursor-pointer"
              >
                {l('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={creating || !formTitle.trim()}
                className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white keep-white hover:bg-indigo-500 disabled:opacity-50 cursor-pointer"
              >
                {creating ? l('创建中...', 'Creating...') : l('创建任务', 'Create')}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingDeleteTask)}
        title={l('确认删除该任务？', 'Delete this task?')}
        description={
          pendingDeleteTask
            ? l(
                `删除「${localizeText(pendingDeleteTask.title)}」后将同时移除其子任务与评论，此操作不可撤销。`,
                `Deleting "${localizeText(pendingDeleteTask.title)}" will permanently remove its subtasks and comments.`
              )
            : ''
        }
        confirmLabel={l('确认删除', 'Delete')}
        tone="danger"
        busy={deletingTask}
        onConfirm={confirmDeleteTask}
        onCancel={() => setPendingDeleteTask(null)}
      />
    </div>
  );
}
