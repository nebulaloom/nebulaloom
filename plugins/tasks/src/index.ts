import { createHash, randomUUID } from 'node:crypto';
import {
  buildResourceUri,
  type A2UiPageDocument,
  type A2UiPageItemAction,
  type CalendarCapabilityV1,
  type CardAction,
  type CardTone,
  type InteractiveCard,
  type MessagingCapabilityV1,
  type Principal,
  type TasksCapabilityV1,
} from '@nebulaloom/protocol';
import { definePlugin } from '@nebulaloom/sdk';

type TaskStatus = 'todo' | 'in_progress' | 'done';
type TaskPriority = 'p0' | 'p1' | 'p2' | 'p3';

interface TaskSubtask {
  id: string;
  title: string;
  done: boolean;
}

interface TaskRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  title: string;
  description: string;
  priority: TaskPriority;
  status: TaskStatus;
  assignee_id: string | null;
  assignee_name: string | null;
  due_date: string | null;
  list_name?: string | null;
  subtasks_json?: string | null;
  version?: number | string | null;
  channel_id: string | null;
  card_id: string | null;
  created_by: string;
  created_by_name: string;
  created_at: Date | string;
  updated_at: Date | string;
}

function parseSubtasks(raw: unknown): TaskSubtask[] {
  if (typeof raw !== 'string') return Array.isArray(raw) ? (raw as TaskSubtask[]) : [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TaskSubtask[]) : [];
  } catch {
    return [];
  }
}

const PRIORITY_META: Record<TaskPriority, { label: string; tone: CardTone }> = {
  p0: { label: 'P0 紧急', tone: 'danger' },
  p1: { label: 'P1 高优', tone: 'warning' },
  p2: { label: 'P2 常规', tone: 'info' },
  p3: { label: 'P3 低优', tone: 'neutral' },
};

const STATUS_META: Record<TaskStatus, { label: string; tone: CardTone; progress: number }> = {
  todo: { label: '待处理', tone: 'neutral', progress: 10 },
  in_progress: { label: '进行中', tone: 'info', progress: 55 },
  done: { label: '已完成', tone: 'success', progress: 100 },
};

function normalizePriority(raw: unknown): TaskPriority {
  const s = String(raw ?? 'p2').toLowerCase();
  if (s === 'p0' || s === 'p1' || s === 'p2' || s === 'p3') return s;
  return 'p2';
}

function normalizeStatus(raw: unknown): TaskStatus {
  const s = String(raw ?? 'todo').toLowerCase();
  if (s === 'todo' || s === 'in_progress' || s === 'done') return s;
  return 'todo';
}

function buildTaskCard(task: TaskRow): InteractiveCard {
  const statusInfo = STATUS_META[task.status] ?? STATUS_META.todo;
  const priInfo = PRIORITY_META[task.priority] ?? PRIORITY_META.p2;

  const actions: CardAction[] = [];
  if (task.status === 'todo') {
    actions.push(
      {
        id: 'start',
        label: '开始处理',
        style: 'primary',
        pluginId: 'official.tasks',
        action: 'update_status',
        payload: { taskId: task.id, status: 'in_progress' },
      },
      {
        id: 'done',
        label: '标记完成',
        style: 'secondary',
        pluginId: 'official.tasks',
        action: 'update_status',
        payload: { taskId: task.id, status: 'done' },
      }
    );
  } else if (task.status === 'in_progress') {
    actions.push(
      {
        id: 'done',
        label: '标记完成',
        style: 'primary',
        pluginId: 'official.tasks',
        action: 'update_status',
        payload: { taskId: task.id, status: 'done' },
      },
      {
        id: 'reopen',
        label: '退回待处理',
        style: 'secondary',
        pluginId: 'official.tasks',
        action: 'update_status',
        payload: { taskId: task.id, status: 'todo' },
      }
    );
  } else {
    actions.push({
      id: 'reopen',
      label: '重新打开',
      style: 'secondary',
      pluginId: 'official.tasks',
      action: 'update_status',
      payload: { taskId: task.id, status: 'in_progress' },
    });
  }

  return {
    schemaVersion: 'a2ui/v1',
    cardId: task.card_id ?? `card_tsk_${task.id}`,
    sourcePluginId: 'official.tasks',
    header: {
      title: `✅ 协同待办：${task.title}`,
      subtitle: `发起人：${task.created_by_name} · 单号 ${task.id}`,
      badge: `${priInfo.label} · ${statusInfo.label}`,
      tone: statusInfo.tone,
    },
    blocks: [
      {
        type: 'fields',
        items: [
          { label: '负责人', value: task.assignee_name || '未指派' },
          { label: '优先级', value: priInfo.label },
          { label: '截止日期', value: task.due_date || '无限制' },
          { label: '当前状态', value: statusInfo.label },
        ],
      },
      ...(task.description ? [{ type: 'text' as const, content: task.description }] : []),
      { type: 'divider' },
      { type: 'status', label: `任务进度：${statusInfo.label} (${statusInfo.progress}%)`, tone: statusInfo.tone },
      { type: 'actions', actions },
    ],
  };
}

export const tasksPlugin = definePlugin({
  manifest: {
    id: 'official.tasks',
    name: '协同待办与任务看板',
    version: '1.0.0',
    description:
      '企业级协同待办与 Kanban 看板插件（100% 由 A2UI 动态页面协议驱动渲染），支持群聊一键指派任务卡片、双向状态同步、全局检索与 AI 助手自动建单。',
    author: 'NebulaLoom Official',
    category: 'oa',
    runtime: 'in-process-trusted',
    pricing: { model: 'free', licenseCheck: 'none', priceLabel: '官方开源免费' },
    provides: [
      { capability: 'cap:tasks/v1', description: '组织任务看板、待办指派与状态流转能力' },
    ],
    consumes: [
      { capability: 'cap:messaging/v1', required: false },
      { capability: 'cap:calendar/v1', required: false },
    ],
    permissions: {
      declare: [
        {
          key: 'tasks.read',
          name: '查看协同待办与任务看板',
          defaultRoles: ['owner', 'admin', 'manager', 'member', 'intern'],
          riskLevel: 'read',
        },
        {
          key: 'tasks.write',
          name: '创建、指派与推进任务状态',
          defaultRoles: ['owner', 'admin', 'manager', 'member', 'intern'],
          riskLevel: 'write',
        },
        {
          key: 'tasks.delete',
          name: '删除组织任务记录',
          defaultRoles: ['owner', 'admin', 'manager'],
          riskLevel: 'critical',
        },
      ],
      request: ['im.message.send'],
    },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        {
          id: 'tasks-board',
          label: '待办与看板',
          icon: 'check-square',
          route: '/tasks',
          order: 21,
          requiredPermission: 'tasks.read',
        },
      ],
      exposeSlots: ['tasks.item.actions'],
      injectSlots: [
        {
          targetSlot: 'im.composer.tools',
          id: 'tasks_quick_assign',
          label: '指派待办',
          icon: 'check-square',
          action: 'quick_task_dialog',
          description: '在当前会话快捷创建协同待办并发送可交互任务卡片',
          requiredPermission: 'tasks.write',
        },
      ],
      intents: [
        {
          id: 'create_task_from_resource',
          label: '转为团队待办',
          description: '将聊天消息、文档段落或邮件转为可跟踪的团队待办任务并自动建立关联',
          icon: 'check-square',
          acceptsTypes: ['im.message', 'docs.document', 'mail.message', 'rtc.meeting', 'text/plain'],
          action: 'create_task',
          requiredPermission: 'tasks.write',
        },
      ],
    },
    hooks: {
      expose: ['tasks.beforeCreate', 'tasks.afterStatusChange'],
      subscribe: [],
    },
    ai: {
      tools: [
        {
          name: 'list_tasks',
          description: '列出当前组织的协同待办与任务看板记录，可按状态或关键字筛选',
          riskLevel: 'read',
          requiredPermission: 'tasks.read',
          inputSchema: {
            type: 'object',
            properties: {
              status: { type: 'string', enum: ['todo', 'in_progress', 'done'], description: '可选状态过滤' },
              search: { type: 'string', description: '可选关键字搜索' },
            },
          },
        },
        {
          name: 'create_task',
          description: '新建一条组织协同待办，可指派负责人、优先级、截止日期并自动推送交互卡片到指定群聊',
          riskLevel: 'write',
          requiredPermission: 'tasks.write',
          inputSchema: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '任务标题' },
              description: { type: 'string', description: '任务详细说明' },
              priority: { type: 'string', enum: ['p0', 'p1', 'p2', 'p3'], description: '优先级（默认 p2）' },
              assigneeId: { type: 'string', description: '可选负责人 userId 或用户名' },
              dueDate: { type: 'string', description: '可选截止日期 YYYY-MM-DD' },
              channelId: { type: 'string', description: '可选推送通知卡片的群聊 ID（如 chn_general）' },
            },
            required: ['title'],
          },
        },
        {
          name: 'update_task_status',
          description: '推进或更新任务状态（todo / in_progress / done），同步刷新群内交互卡片',
          riskLevel: 'write',
          requiredPermission: 'tasks.write',
          inputSchema: {
            type: 'object',
            properties: {
              taskId: { type: 'string', description: '任务 ID（如 tsk_xxx）' },
              status: { type: 'string', enum: ['todo', 'in_progress', 'done'], description: '目标状态' },
            },
            required: ['taskId', 'status'],
          },
        },
      ],
    },
  },

  async setup(ctx) {
    await ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        priority TEXT NOT NULL DEFAULT 'p2',
        status TEXT NOT NULL DEFAULT 'todo',
        assignee_id TEXT,
        assignee_name TEXT,
        due_date TEXT,
        channel_id TEXT,
        card_id TEXT,
        created_by TEXT NOT NULL,
        created_by_name TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE tasks ADD COLUMN IF NOT EXISTS list_name TEXT NOT NULL DEFAULT '默认清单';
      ALTER TABLE tasks ADD COLUMN IF NOT EXISTS subtasks_json TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE tasks ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

      CREATE TABLE IF NOT EXISTS task_fence_epochs (
        fence_key TEXT PRIMARY KEY,
        min_epoch BIGINT NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS task_comments (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        author_id TEXT NOT NULL,
        author_name TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_task_comments_ws_task
        ON task_comments(workspace_id, task_id, created_at ASC);
    `);

    const countRows = await ctx.db.query<{ c: string }>('SELECT COUNT(*)::text AS c FROM tasks');
    if (Number(countRows[0]?.c ?? 0) === 0) {
      await ctx.db.query(
        `INSERT INTO tasks (id, workspace_id, title, description, priority, status, assignee_id, assignee_name, due_date, created_by, created_by_name)
         VALUES
           ('tsk_welcome_1', 'ws_default', '梳理各部门高频协同场景与插件清单', '整理考勤、审批、知识库、会议与业务插件的接入优先级。', 'p1', 'in_progress', NULL, '全体研发与行政', '2026-12-20', 'system', 'NebulaLoom 系统'),
           ('tsk_welcome_2', 'ws_default', '在群聊中测试 TyTalk 音视频会议与屏幕共享', '从全员群顶栏点击 TyTalk 音视频发起会议并验证多人入会连麦。', 'p2', 'todo', NULL, '待认领', '2026-12-18', 'system', 'NebulaLoom 系统')
         ON CONFLICT DO NOTHING`
      );
    }

    const formatTask = (r: TaskRow) => ({
      id: r.id,
      workspaceId: r.workspace_id,
      title: r.title,
      description: r.description,
      priority: r.priority,
      status: r.status,
      assigneeId: r.assignee_id,
      assigneeName: r.assignee_name,
      dueDate: r.due_date,
      listName: r.list_name || '默认清单',
      subtasks: parseSubtasks(r.subtasks_json),
      version: Number(r.version ?? 1) || 1,
      channelId: r.channel_id,
      cardId: r.card_id,
      createdBy: r.created_by,
      createdByName: r.created_by_name,
      createdAt: typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
      updatedAt: typeof r.updated_at === 'string' ? r.updated_at : r.updated_at.toISOString(),
    });

    const resolveAssignee = async (
      workspaceId: string,
      rawAssigneeId: unknown
    ): Promise<{ id: string | null; name: string | null }> => {
      const val = String(rawAssigneeId ?? '').trim();
      if (!val) return { id: null, name: null };
      const dir = ctx.identity.getDirectoryProvider();
      const byId = await dir.getUserById(val);
      if (byId) return { id: byId.id, name: byId.displayName };
      const allUsers = await dir.listUsers(workspaceId);
      const matched = allUsers.find(
        (u) => u.username.toLowerCase() === val.toLowerCase() || u.displayName === val
      );
      if (matched) return { id: matched.id, name: matched.displayName };
      return { id: val, name: val };
    };

    const createTaskCore = async (
      payload: Record<string, unknown>,
      principal: Principal,
      idempotencyKey?: string,
      fence?: { fenceKey: string; fenceEpoch: number; fenceLeaseExpiresAt?: string }
    ): Promise<{ task: ReturnType<typeof formatTask>; reused?: boolean }> => {
      ctx.security.assertPermission(principal, 'tasks.write');
      const title = String(payload.title ?? '').trim();
      if (!title) throw new Error('任务标题不能为空');
      const description = String(payload.description ?? payload.details ?? '').trim();
      const priority = normalizePriority(payload.priority);
      const dueDate = payload.dueDate ? String(payload.dueDate).trim() : null;
      const channelId = payload.channelId ? String(payload.channelId).trim() : null;
      const assignee = await resolveAssignee(principal.workspaceId, payload.assigneeId);

      const id = idempotencyKey
        ? 'tsk_' + createHash('sha256').update(JSON.stringify([principal.workspaceId,idempotencyKey])).digest('hex').slice(0,32)
        : `tsk_${randomUUID().slice(0, 8)}`;
      const cardId = channelId ? `card_${id}` : null;

      const hookOut = await ctx.hooks.emit(
        'tasks.beforeCreate',
        { id, title, description, priority, assigneeId: assignee.id, dueDate, channelId },
        principal
      );

      let row: TaskRow | undefined;
      if (fence && fence.fenceKey && Number.isFinite(fence.fenceEpoch) && fence.fenceEpoch > 0) {
        // Zero-window atomic fencing inside PostgreSQL/PGlite write boundary:
        // 1. Lease expiry guard (`$15::timestamptz > NOW()`) uses the SAME DB clock as lease takeover,
        //    so an expired runner is atomically blocked even BEFORE a successor calls `advance_fence_epoch`!
        // 2. Monotonic epoch guard (`min_epoch <= $14`) permanently fences stale epochs once superseded!
        const hasLeaseDeadline = Boolean(fence.fenceLeaseExpiresAt);
        const leaseDeadlineIso = fence.fenceLeaseExpiresAt || new Date(Date.now() + 86_400_000).toISOString();
        const fencedRows = await ctx.db.query<TaskRow & { fence_ok: number | string }>(
          `WITH fence AS (
             INSERT INTO task_fence_epochs (fence_key, min_epoch, updated_at)
             SELECT $13, $14, clock_timestamp()
             WHERE ($16::boolean = FALSE OR $15::timestamptz > clock_timestamp())
             ON CONFLICT (fence_key) DO UPDATE
               SET min_epoch = GREATEST(task_fence_epochs.min_epoch, EXCLUDED.min_epoch),
                   updated_at = clock_timestamp()
             WHERE task_fence_epochs.min_epoch <= $14
               AND ($16::boolean = FALSE OR $15::timestamptz > clock_timestamp())
             RETURNING min_epoch
           ),
           ins AS (
             INSERT INTO tasks
               (id, workspace_id, title, description, priority, status, assignee_id, assignee_name, due_date, channel_id, card_id, created_by, created_by_name)
             SELECT $1, $2, $3, $4, $5, 'todo', $6, $7, $8, $9, $10, $11, $12
             FROM fence
             ${idempotencyKey ? 'ON CONFLICT (id) DO NOTHING' : ''}
             RETURNING *
           )
           SELECT (SELECT COUNT(*)::int FROM fence) AS fence_ok, ins.*
           FROM (SELECT 1) AS _probe
           LEFT JOIN ins ON TRUE`,
          [
            id,
            principal.workspaceId,
            hookOut.title,
            hookOut.description,
            normalizePriority(hookOut.priority),
            assignee.id,
            assignee.name,
            hookOut.dueDate ?? null,
            hookOut.channelId ?? null,
            cardId,
            principal.id,
            principal.displayName,
            fence.fenceKey,
            Math.trunc(fence.fenceEpoch),
            leaseDeadlineIso,
            hasLeaseDeadline,
          ]
        );
        const probe = fencedRows[0];
        if (!probe || Number(probe.fence_ok ?? 0) === 0) {
          const err = new Error(
            `任务写入被原子围栏拦截（fenceEpoch=${fence.fenceEpoch} 或租约已过期）`
          );
          err.name = 'ConflictError';
          (err as Error & { code?: string }).code = 'fence_epoch_stale';
          throw err;
        }
        row = probe.id ? probe : undefined;
      } else {
        const inserted = await ctx.db.query<TaskRow>(
          `INSERT INTO tasks
            (id, workspace_id, title, description, priority, status, assignee_id, assignee_name, due_date, channel_id, card_id, created_by, created_by_name)
           VALUES ($1,$2,$3,$4,$5,'todo',$6,$7,$8,$9,$10,$11,$12) ${idempotencyKey ? 'ON CONFLICT (id) DO NOTHING' : ''} RETURNING *`,
          [
            id,
            principal.workspaceId,
            hookOut.title,
            hookOut.description,
            normalizePriority(hookOut.priority),
            assignee.id,
            assignee.name,
            hookOut.dueDate ?? null,
            hookOut.channelId ?? null,
            cardId,
            principal.id,
            principal.displayName,
          ]
        );
        row = inserted[0];
      }

      if (!row) {
        const [existing] = await ctx.db.query<TaskRow>('SELECT * FROM tasks WHERE id=$1 AND workspace_id=$2',[id,principal.workspaceId]);
        if (!existing) throw new Error('任务已被移除，请刷新后重试');
        return {task:formatTask(existing),reused:true};
      }

      if (row && channelId && cardId) {
        const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        if (messaging && ctx.security.checkPermission(principal, 'im.message.send').allowed) {
          await messaging.sendInteractiveCard({
            channelId,
            senderId: principal.id,
            card: buildTaskCard(row),
          });
        }
      }

      await ctx.security.audit({
        principal,
        action: 'tasks.create',
        resource: id,
        decision: 'allow',
        metadata: { title: hookOut.title, priority, assigneeId: assignee.id, channelId },
      });

      ctx.events.publish('tasks.updated', { action: 'create', taskId: id, actorId: principal.id });
      const taskUri = buildResourceUri({
        workspaceId: principal.workspaceId,
        pluginId: 'official.tasks',
        entityType: 'task',
        entityId: id,
      });
      if (typeof payload.sourceUri === 'string' && payload.sourceUri.startsWith('nl://')) {
        await ctx.links
          .link({
            fromUri: taskUri,
            toUri: payload.sourceUri,
            relation: 'generated_from',
            label: hookOut.title,
            principal,
          })
          .catch(() => {});
      } else if (channelId) {
        const chUri = buildResourceUri({
          workspaceId: principal.workspaceId,
          pluginId: 'official.im',
          entityType: 'channel',
          entityId: channelId,
        });
        await ctx.links
          .link({
            fromUri: taskUri,
            toUri: chUri,
            relation: 'generated_from',
            label: hookOut.title,
            principal,
          })
          .catch(() => {});
      }
      void ctx.domainEvents
        .emit({
          type: 'tasks.task.created',
          resourceUri: taskUri,
          principal,
          data: { taskId: id, title: hookOut.title, priority, assigneeId: assignee.id, channelId },
        })
        .catch(() => {});
      return { task: formatTask(row!) };
    };

    const updateStatusCore = async (
      taskId: string,
      status: TaskStatus,
      principal: Principal
    ): Promise<{ task: ReturnType<typeof formatTask> }> => {
      ctx.security.assertPermission(principal, 'tasks.write');
      const [existing] = await ctx.db.query<TaskRow>(
        'SELECT * FROM tasks WHERE id = $1 AND workspace_id = $2',
        [taskId, principal.workspaceId]
      );
      if (!existing) throw new Error(`任务 "${taskId}" 不存在`);

      await ctx.db.query(
        `UPDATE tasks SET status = $1, version = COALESCE(version, 1) + 1, updated_at = NOW() WHERE id = $2 AND workspace_id = $3`,
        [status, taskId, principal.workspaceId]
      );
      const [updated] = await ctx.db.query<TaskRow>('SELECT * FROM tasks WHERE id = $1', [taskId]);

      if (updated && updated.card_id && updated.channel_id) {
        const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
        if (messaging) {
          await messaging.updateInteractiveCard({
            cardId: updated.card_id,
            card: buildTaskCard(updated),
          });
        }
      }

      await ctx.hooks.emit(
        'tasks.afterStatusChange',
        { taskId, from: existing.status, to: status },
        principal
      );

      await ctx.security.audit({
        principal,
        action: 'tasks.update_status',
        resource: taskId,
        decision: 'allow',
        metadata: { from: existing.status, to: status },
      });

      ctx.events.publish('tasks.updated', { action: 'status', taskId, status, actorId: principal.id });
      void ctx.domainEvents
        .emit({
          type: 'tasks.task.status_changed',
          resourceUri: buildResourceUri({
            workspaceId: principal.workspaceId,
            pluginId: 'official.tasks',
            entityType: 'task',
            entityId: taskId,
          }),
          principal,
          data: { taskId, from: existing.status, to: status },
        })
        .catch(() => {});
      return { task: formatTask(updated!) };
    };

    // Provide standard cap:tasks/v1 capability for other plugins
    const tasksCapability: TasksCapabilityV1 & {
      updateStatus: typeof updateStatusCore;
    } = {
      updateStatus: updateStatusCore,
      createTask: async (input) => {
        const syntheticPrincipal: Principal = {
          id: input.creatorId,
          workspaceId: input.workspaceId,
          type: 'user',
          username: input.creatorId,
          displayName: input.creatorName || input.creatorId,
          roles: ['member'],
          permissions: ['tasks.read', 'tasks.write', 'im.message.send'],
        };
        const res = await createTaskCore(
          {
            title: input.title,
            description: input.description,
            assigneeId: input.assigneeId,
            priority: ({urgent:'p0',high:'p1',medium:'p2',low:'p3'} as const)[input.priority ?? 'medium'],
            dueDate: input.dueDate,
            channelId: input.channelId,
            sourceUri: input.sourceUri,
          },
          syntheticPrincipal, input.idempotencyKey
        );
        return {
          reused: res.reused,
          id: res.task.id,
          title: res.task.title,
          status: res.task.status,
          uri: buildResourceUri({
            workspaceId: input.workspaceId,
            pluginId: 'official.tasks',
            entityType: 'task',
            entityId: res.task.id,
          }),
          route: '/custom/official.tasks',
        };
      },
      listTasks: async ({ workspaceId, status, assigneeId, limit }) => {
        const rows = await ctx.db.query<TaskRow>(
          'SELECT * FROM tasks WHERE workspace_id = $1 ORDER BY updated_at DESC LIMIT 200',
          [workspaceId]
        );
        return rows
          .filter((r) => (!status || r.status === status) && (!assigneeId || r.assignee_id === assigneeId))
          .slice(0, Math.min(100, limit ?? 50))
          .map((r) => ({
            id: r.id,
            title: r.title,
            status: r.status,
            priority: r.priority,
            assigneeId: r.assignee_id,
            dueDate: r.due_date,
            uri: buildResourceUri({
              workspaceId,
              pluginId: 'official.tasks',
              entityType: 'task',
              entityId: r.id,
            }),
          }));
      },
      updateTaskStatus: async ({ workspaceId, taskId, status, actorId }) => {
        const syntheticPrincipal: Principal = {
          id: actorId,
          workspaceId,
          type: 'user',
          username: actorId,
          displayName: actorId,
          roles: ['member'],
          permissions: ['tasks.read', 'tasks.write', 'im.message.send'],
        };
        const res = await updateStatusCore(taskId, status, syntheticPrincipal);
        return { id: res.task.id, status: res.task.status };
      },
    };
    ctx.capabilities.register('cap:tasks/v1', tasksCapability, {
      priority: 100,
      providerKey: 'official.tasks',
    });

    ctx.entities.registerPreviewResolver('task', async (taskId, { workspaceId, principal }) => {
      if (!ctx.security.checkPermission(principal, 'tasks.read').allowed) return null;
      const [r] = await ctx.db.query<TaskRow>(
        'SELECT * FROM tasks WHERE id = $1 AND workspace_id = $2',
        [taskId, workspaceId]
      );
      if (!r) return null;
      return {
        title: r.title,
        subtitle: `负责人：${r.assignee_name || '未指派'}${r.due_date ? ` · 截止 ${r.due_date}` : ''}`,
        badge: `${PRIORITY_META[r.priority]?.label ?? r.priority} · ${STATUS_META[r.status]?.label ?? r.status}`,
        icon: '✅',
        route: '/custom/official.tasks',
        updatedAt: typeof r.updated_at === 'string' ? r.updated_at : r.updated_at.toISOString(),
        metadata: { status: r.status, priority: r.priority, assigneeId: r.assignee_id },
      };
    });

    // Register Cmd+K Global Search live provider
    ctx.search.registerProvider(async (q, principal) => {
      if (!ctx.security.checkPermission(principal, 'tasks.read').allowed) return [];
      const rows = await ctx.db.query<TaskRow>(
        'SELECT * FROM tasks WHERE workspace_id = $1 ORDER BY updated_at DESC LIMIT 80',
        [principal.workspaceId]
      );
      return rows
        .filter(
          (r) =>
            !q ||
            r.title.toLowerCase().includes(q) ||
            r.description.toLowerCase().includes(q) ||
            (r.assignee_name ?? '').toLowerCase().includes(q)
        )
        .map((r) => ({
          id: `task:${r.id}`,
          pluginId: 'official.tasks',
          entityType: 'task',
          title: `${r.title} [${STATUS_META[r.status]?.label ?? r.status}]`,
          snippet: `${PRIORITY_META[r.priority]?.label ?? r.priority} · 负责人：${r.assignee_name || '未指派'}${r.description ? ` · ${r.description}` : ''}`,
          route: '/custom/official.tasks',
          requiredPermission: 'tasks.read',
        }));
    });

    // ==================== Actions ====================

    ctx.actions.register('list_tasks', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'tasks.read');
      const rows = await ctx.db.query<TaskRow>(
        'SELECT * FROM tasks WHERE workspace_id = $1 ORDER BY updated_at DESC LIMIT 200',
        [principal.workspaceId]
      );
      const statusFilter = payload.status ? String(payload.status) : '';
      const q = String(payload.search ?? '').trim().toLowerCase();
      const filtered = rows.filter((r) => {
        if (statusFilter && statusFilter !== 'all' && r.status !== statusFilter) return false;
        if (
          q &&
          !r.title.toLowerCase().includes(q) &&
          !r.description.toLowerCase().includes(q) &&
          !(r.assignee_name ?? '').toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      });
      return { tasks: filtered.map(formatTask) };
    });

    ctx.actions.register('get_tasks_by_ids', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'tasks.read');
      const rawIds = Array.isArray(payload.taskIds) ? payload.taskIds : [];
      const ids = Array.from(
        new Set(rawIds.map((x) => String(x ?? '').trim()).filter(Boolean))
      ).slice(0, 500);
      if (ids.length === 0) return { tasks: [] };
      const placeholders = ids.map((_, idx) => `$${idx + 2}`).join(', ');
      const rows = await ctx.db.query<TaskRow>(
        `SELECT * FROM tasks WHERE workspace_id = $1 AND id IN (${placeholders})`,
        [principal.workspaceId, ...ids]
      );
      return { tasks: rows.map(formatTask) };
    });

    ctx.actions.register('advance_fence_epoch', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'tasks.write');
      const fenceKey = String(payload.fenceKey ?? '').trim();
      const epoch = Math.trunc(Number(payload.epoch));
      if (!fenceKey || !Number.isFinite(epoch) || epoch < 1) {
        throw new Error('advance_fence_epoch requires valid fenceKey and epoch >= 1');
      }
      const [row] = await ctx.db.query<{ min_epoch: number | string }>(
        `INSERT INTO task_fence_epochs (fence_key, min_epoch, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (fence_key) DO UPDATE
           SET min_epoch = GREATEST(task_fence_epochs.min_epoch, EXCLUDED.min_epoch),
               updated_at = NOW()
         RETURNING min_epoch`,
        [fenceKey, epoch]
      );
      return { ok: true, fenceKey, minEpoch: Number(row?.min_epoch ?? epoch) };
    });

    ctx.actions.register('create_task', async (payload, { principal }) => {
      const idemKey =
        typeof payload.idempotencyKey === 'string' && payload.idempotencyKey.trim()
          ? payload.idempotencyKey.trim()
          : undefined;
      const fenceKey = typeof payload.fenceKey === 'string' && payload.fenceKey.trim() ? payload.fenceKey.trim() : '';
      const fenceEpoch = Number(payload.fenceEpoch);
      const fenceLeaseExpiresAt =
        typeof payload.fenceLeaseExpiresAt === 'string' && payload.fenceLeaseExpiresAt.trim()
          ? payload.fenceLeaseExpiresAt.trim()
          : undefined;
      const fence =
        fenceKey && Number.isFinite(fenceEpoch) && fenceEpoch > 0
          ? { fenceKey, fenceEpoch, fenceLeaseExpiresAt }
          : undefined;
      return createTaskCore(payload, principal, idemKey, fence);
    });

    ctx.actions.register('update_status', async (payload, { principal }) => {
      const taskId = String(payload.taskId ?? '').trim();
      const status = normalizeStatus(payload.status);
      return updateStatusCore(taskId, status, principal);
    });

    ctx.actions.register('get_task', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'tasks.read');
      const taskId = String(payload.taskId ?? '').trim();
      const [row] = await ctx.db.query<TaskRow>(
        'SELECT * FROM tasks WHERE id = $1 AND workspace_id = $2',
        [taskId, principal.workspaceId]
      );
      if (!row) throw new Error(`任务 "${taskId}" 不存在`);
      const uri = buildResourceUri({
        workspaceId: principal.workspaceId,
        pluginId: 'official.tasks',
        entityType: 'task',
        entityId: row.id,
      });
      const rawLinks = await ctx.links
        .listFor(uri, principal, { direction: 'both', includePreviews: true })
        .catch(() => []);
      const linkedEntities = rawLinks.map((lk) => ({
        ...lk,
        preview: lk.fromUri === uri ? lk.toPreview : lk.fromPreview,
      }));
      return { task: formatTask(row), uri, linkedEntities };
    });

    ctx.actions.register('update_task', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'tasks.write');
      const taskId = String(payload.taskId ?? '').trim();
      const [existing] = await ctx.db.query<TaskRow>(
        'SELECT * FROM tasks WHERE id = $1 AND workspace_id = $2',
        [taskId, principal.workspaceId]
      );
      if (!existing) throw new Error(`任务 "${taskId}" 不存在`);

      const title = payload.title !== undefined ? String(payload.title).trim() || existing.title : existing.title;
      const description =
        payload.description !== undefined ? String(payload.description).trim() : existing.description;
      const priority = payload.priority !== undefined ? normalizePriority(payload.priority) : existing.priority;
      const status = payload.status !== undefined ? normalizeStatus(payload.status) : existing.status;
      const dueDate =
        payload.dueDate !== undefined ? (payload.dueDate ? String(payload.dueDate).trim() : null) : existing.due_date;
      const listName =
        payload.listName !== undefined
          ? String(payload.listName).trim() || '默认清单'
          : existing.list_name || '默认清单';
      const subtasks =
        Array.isArray(payload.subtasks)
          ? (payload.subtasks as TaskSubtask[])
          : parseSubtasks(existing.subtasks_json);
      let assigneeId = existing.assignee_id;
      let assigneeName = existing.assignee_name;
      if (payload.assigneeId !== undefined) {
        const resolved = await resolveAssignee(principal.workspaceId, payload.assigneeId);
        assigneeId = resolved.id;
        assigneeName = resolved.name;
      }

      await ctx.db.query(
        `UPDATE tasks
         SET title = $1, description = $2, priority = $3, status = $4, assignee_id = $5, assignee_name = $6,
             due_date = $7, list_name = $8, subtasks_json = $9, version = COALESCE(version, 1) + 1, updated_at = NOW()
         WHERE id = $10 AND workspace_id = $11`,
        [
          title,
          description,
          priority,
          status,
          assigneeId,
          assigneeName,
          dueDate,
          listName,
          JSON.stringify(subtasks),
          taskId,
          principal.workspaceId,
        ]
      );
      ctx.events.publish('tasks.updated', { action: 'update', taskId, actorId: principal.id });
      const [updated] = await ctx.db.query<TaskRow>('SELECT * FROM tasks WHERE id = $1', [taskId]);
      return { task: formatTask(updated!) };
    });

    ctx.actions.register('add_subtask', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'tasks.write');
      const taskId = String(payload.taskId ?? '').trim();
      const title = String(payload.title ?? '').trim();
      if (!title) throw new Error('子任务标题不能为空');
      const [existing] = await ctx.db.query<TaskRow>(
        'SELECT * FROM tasks WHERE id = $1 AND workspace_id = $2',
        [taskId, principal.workspaceId]
      );
      if (!existing) throw new Error(`任务 "${taskId}" 不存在`);
      const next: TaskSubtask[] = [
        ...parseSubtasks(existing.subtasks_json),
        { id: `sub_${randomUUID().slice(0, 6)}`, title, done: false },
      ];
      await ctx.db.query(
        'UPDATE tasks SET subtasks_json = $1, version = COALESCE(version, 1) + 1, updated_at = NOW() WHERE id = $2 AND workspace_id = $3',
        [JSON.stringify(next), taskId, principal.workspaceId]
      );
      ctx.events.publish('tasks.updated', { action: 'subtask_added', taskId, actorId: principal.id });
      const [updated] = await ctx.db.query<TaskRow>('SELECT * FROM tasks WHERE id = $1', [taskId]);
      return { task: formatTask(updated!) };
    });

    ctx.actions.register('toggle_subtask', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'tasks.write');
      const taskId = String(payload.taskId ?? '').trim();
      const subtaskId = String(payload.subtaskId ?? '').trim();
      const [existing] = await ctx.db.query<TaskRow>(
        'SELECT * FROM tasks WHERE id = $1 AND workspace_id = $2',
        [taskId, principal.workspaceId]
      );
      if (!existing) throw new Error(`任务 "${taskId}" 不存在`);
      const next = parseSubtasks(existing.subtasks_json).map((s) =>
        s.id === subtaskId ? { ...s, done: payload.done !== undefined ? Boolean(payload.done) : !s.done } : s
      );
      await ctx.db.query(
        'UPDATE tasks SET subtasks_json = $1, version = COALESCE(version, 1) + 1, updated_at = NOW() WHERE id = $2 AND workspace_id = $3',
        [JSON.stringify(next), taskId, principal.workspaceId]
      );
      ctx.events.publish('tasks.updated', { action: 'subtask_toggled', taskId, actorId: principal.id });
      const [updated] = await ctx.db.query<TaskRow>('SELECT * FROM tasks WHERE id = $1', [taskId]);
      return { task: formatTask(updated!) };
    });

    ctx.actions.register('delete_subtask', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'tasks.write');
      const taskId = String(payload.taskId ?? '').trim();
      const subtaskId = String(payload.subtaskId ?? '').trim();
      if (!subtaskId) throw new Error('缺少子任务 ID');
      const [existing] = await ctx.db.query<TaskRow>(
        'SELECT * FROM tasks WHERE id = $1 AND workspace_id = $2',
        [taskId, principal.workspaceId]
      );
      if (!existing) throw new Error(`任务 "${taskId}" 不存在`);
      const next = parseSubtasks(existing.subtasks_json).filter((s) => s.id !== subtaskId);
      await ctx.db.query(
        'UPDATE tasks SET subtasks_json = $1, version = COALESCE(version, 1) + 1, updated_at = NOW() WHERE id = $2 AND workspace_id = $3',
        [JSON.stringify(next), taskId, principal.workspaceId]
      );
      ctx.events.publish('tasks.updated', { action: 'subtask_deleted', taskId, actorId: principal.id });
      const [updated] = await ctx.db.query<TaskRow>('SELECT * FROM tasks WHERE id = $1', [taskId]);
      return { task: formatTask(updated!) };
    });

    ctx.actions.register('list_comments', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'tasks.read');
      const taskId = String(payload.taskId ?? '').trim();
      if (!taskId) throw new Error('缺少任务 ID');
      const [existing] = await ctx.db.query<TaskRow>(
        'SELECT id FROM tasks WHERE id = $1 AND workspace_id = $2',
        [taskId, principal.workspaceId]
      );
      if (!existing) throw new Error(`任务 "${taskId}" 不存在`);
      const rows = await ctx.db.query<{
        id: string;
        task_id: string;
        author_id: string;
        author_name: string;
        content: string;
        created_at: Date | string;
      }>(
        'SELECT id, task_id, author_id, author_name, content, created_at FROM task_comments WHERE workspace_id = $1 AND task_id = $2 ORDER BY created_at ASC LIMIT 100',
        [principal.workspaceId, taskId]
      );
      return {
        comments: rows.map((r) => ({
          id: r.id,
          taskId: r.task_id,
          authorId: r.author_id,
          authorName: r.author_name,
          content: r.content,
          createdAt: typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
        })),
      };
    });

    ctx.actions.register('add_comment', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'tasks.write');
      const taskId = String(payload.taskId ?? '').trim();
      const content = String(payload.content ?? '').trim();
      if (!taskId) throw new Error('缺少任务 ID');
      if (!content) throw new Error('评论内容不能为空');
      if (content.length > 2000) throw new Error('评论内容不能超过 2000 字');
      const [existing] = await ctx.db.query<TaskRow>(
        'SELECT id FROM tasks WHERE id = $1 AND workspace_id = $2',
        [taskId, principal.workspaceId]
      );
      if (!existing) throw new Error(`任务 "${taskId}" 不存在`);
      const id = `tcm_${randomUUID().slice(0, 8)}`;
      const [inserted] = await ctx.db.query<{
        id: string;
        task_id: string;
        author_id: string;
        author_name: string;
        content: string;
        created_at: Date | string;
      }>(
        `INSERT INTO task_comments (id, workspace_id, task_id, author_id, author_name, content)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, task_id, author_id, author_name, content, created_at`,
        [id, principal.workspaceId, taskId, principal.id, principal.displayName, content]
      );
      ctx.events.publish('tasks.updated', { action: 'comment_added', taskId, actorId: principal.id });
      return {
        comment: {
          id: inserted!.id,
          taskId: inserted!.task_id,
          authorId: inserted!.author_id,
          authorName: inserted!.author_name,
          content: inserted!.content,
          createdAt:
            typeof inserted!.created_at === 'string'
              ? inserted!.created_at
              : inserted!.created_at.toISOString(),
        },
      };
    });

    ctx.actions.register('sync_to_calendar', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'tasks.write');
      const taskId = String(payload.taskId ?? '').trim();
      const [existing] = await ctx.db.query<TaskRow>(
        'SELECT * FROM tasks WHERE id = $1 AND workspace_id = $2',
        [taskId, principal.workspaceId]
      );
      if (!existing) throw new Error(`任务 "${taskId}" 不存在`);
      const cal = ctx.capabilities.get<CalendarCapabilityV1>('cap:calendar/v1');
      if (!cal) throw new Error('团队日历插件尚未启用');
      const baseDate = existing.due_date ? new Date(`${existing.due_date}T10:00:00`) : new Date(Date.now() + 86_400_000);
      const startAt = Number.isNaN(baseDate.getTime()) ? new Date(Date.now() + 86_400_000) : baseDate;
      const endAt = new Date(startAt.getTime() + 3600_000);
      const taskUri = buildResourceUri({
        workspaceId: principal.workspaceId,
        pluginId: 'official.tasks',
        entityType: 'task',
        entityId: existing.id,
      });
      const event = await cal.createEvent({
        workspaceId: principal.workspaceId,
        title: `待办截止：${existing.title}`,
        description: existing.description || `关联待办任务 ${existing.id}`,
        startAt: startAt.toISOString(),
        endAt: endAt.toISOString(),
        organizerId: principal.id,
        attendeeIds: existing.assignee_id ? [existing.assignee_id] : [],
        sourceUri: taskUri,
      });
      await ctx.links
        .link({
          fromUri: taskUri,
          toUri: event.uri,
          relation: 'related',
          label: event.title,
          principal,
        })
        .catch(() => {});
      return { event };
    });

    ctx.actions.register('delete_task', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'tasks.delete');
      const taskId = String(payload.taskId ?? '').trim();
      const [existing] = await ctx.db.query<TaskRow>(
        'SELECT * FROM tasks WHERE id = $1 AND workspace_id = $2',
        [taskId, principal.workspaceId]
      );
      if (!existing) throw new Error(`任务 "${taskId}" 不存在`);
      await ctx.db.query('DELETE FROM task_comments WHERE task_id = $1 AND workspace_id = $2', [taskId, principal.workspaceId]);
      await ctx.db.query('DELETE FROM tasks WHERE id = $1 AND workspace_id = $2', [taskId, principal.workspaceId]);
      await ctx.security.audit({
        principal,
        action: 'tasks.delete',
        resource: taskId,
        decision: 'allow',
        metadata: { title: existing.title },
      });
      ctx.events.publish('tasks.updated', { action: 'delete', taskId });
      return { deleted: true, taskId };
    });

    /**
     * Atomic CAS conditional delete: deletes a task ONLY if its live version & core fields still match
     * the expected initial snapshot (eliminates TOCTOU race between human-edit check and DELETE!).
     */
    ctx.actions.register('delete_task_if_unmodified', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'tasks.delete');
      const taskId = String(payload.taskId ?? '').trim();
      const expectedVersion = Number(payload.expectedVersion);
      const expectedTitle = typeof payload.expectedTitle === 'string' ? payload.expectedTitle : '';
      const expectedStatus = typeof payload.expectedStatus === 'string' ? payload.expectedStatus : '';
      const expectedPriority = typeof payload.expectedPriority === 'string' ? payload.expectedPriority : '';
      const expectedAssigneeId = payload.expectedAssigneeId ? String(payload.expectedAssigneeId) : '';
      const expectedDueDate = payload.expectedDueDate ? String(payload.expectedDueDate) : '';
      if (!taskId || !Number.isFinite(expectedVersion) || expectedVersion < 1 || !expectedTitle || !expectedStatus) {
        throw new Error('delete_task_if_unmodified requires valid taskId, expectedVersion, expectedTitle, and expectedStatus');
      }

      const deletedRows = await ctx.db.query<Pick<TaskRow, 'id' | 'title'>>(
        `DELETE FROM tasks
         WHERE id = $1
           AND workspace_id = $2
           AND COALESCE(version, 1) = $3
           AND title = $4
           AND status = $5
           AND priority = $6
           AND COALESCE(assignee_id, '') = $7
           AND COALESCE(due_date, '') = $8
         RETURNING id, title`,
        [
          taskId,
          principal.workspaceId,
          expectedVersion,
          expectedTitle,
          expectedStatus,
          expectedPriority,
          expectedAssigneeId,
          expectedDueDate,
        ]
      );

      if (deletedRows.length > 0) {
        await ctx.security.audit({
          principal,
          action: 'tasks.delete_if_unmodified',
          resource: taskId,
          decision: 'allow',
          metadata: { title: deletedRows[0]!.title, expectedVersion },
        });
        ctx.events.publish('tasks.updated', { action: 'delete', taskId });
        return { deleted: true, outcome: 'deleted' as const, taskId };
      }

      // Atomic DELETE matched 0 rows -> re-read exact task to distinguish already_absent vs modified!
      const [live] = await ctx.db.query<TaskRow>(
        'SELECT * FROM tasks WHERE id = $1 AND workspace_id = $2 LIMIT 1',
        [taskId, principal.workspaceId]
      );
      if (live) {
        return { deleted: false, outcome: 'modified' as const, taskId, task: formatTask(live) };
      }
      return { deleted: false, outcome: 'already_absent' as const, taskId };
    });

    /**
     * A2UI Dynamic Page Protocol (`a2ui/page-v1`):
     * Renders full interactive Kanban / List / Table workspace directly inside the unified client.
     */
    ctx.actions.register('render_page', async (payload, { principal }): Promise<A2UiPageDocument> => {
      ctx.security.assertPermission(principal, 'tasks.read');
      const tab = String(payload.tab ?? 'all');
      const q = String(payload.search ?? '').trim().toLowerCase();
      const isEn = String(payload.locale ?? '').toLowerCase().startsWith('en');
      const t = (zh: string, en: string) => (isEn ? en : zh);

      const allRows = await ctx.db.query<TaskRow>(
        'SELECT * FROM tasks WHERE workspace_id = $1 ORDER BY updated_at DESC LIMIT 200',
        [principal.workspaceId]
      );

      const todoCount = allRows.filter((r) => r.status === 'todo').length;
      const inProgressCount = allRows.filter((r) => r.status === 'in_progress').length;
      const doneCount = allRows.filter((r) => r.status === 'done').length;
      const mineCount = allRows.filter(
        (r) => r.assignee_id === principal.id || r.created_by === principal.id
      ).length;

      const filtered = allRows.filter((r) => {
        if (tab === 'mine' && r.assignee_id !== principal.id && r.created_by !== principal.id) {
          return false;
        }
        if ((tab === 'todo' || tab === 'in_progress' || tab === 'done') && r.status !== tab) {
          return false;
        }
        if (
          q &&
          !r.title.toLowerCase().includes(q) &&
          !r.description.toLowerCase().includes(q) &&
          !(r.assignee_name ?? '').toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      });

      const canWrite = ctx.security.checkPermission(principal, 'tasks.write').allowed;
      const canDelete = ctx.security.checkPermission(principal, 'tasks.delete').allowed;

      const statusLabelOf = (s: TaskStatus) =>
        s === 'done' ? t('已完成', 'Done') : s === 'in_progress' ? t('进行中', 'In Progress') : t('待处理', 'To Do');
      const priLabelOf = (p: TaskPriority) =>
        p === 'p0'
          ? t('P0 紧急', 'P0 Urgent')
          : p === 'p1'
            ? t('P1 高优', 'P1 High')
            : p === 'p3'
              ? t('P3 低优', 'P3 Low')
              : t('P2 常规', 'P2 Normal');

      return {
        schemaVersion: 'a2ui/page-v1',
        pluginId: ctx.pluginId,
        title: t('协同待办与任务看板', 'Collaborative Tasks & Kanban'),
        subtitle: t(
          '基于 A2UI 动态页面协议（a2ui/page-v1）声明式驱动：无需硬编码前端页面，支持 Kanban 看板、人员指派、群聊双向卡片同步与 AI 助手自动建单。',
          'Declaratively rendered by the A2UI Page protocol (a2ui/page-v1): zero hardcoded frontend views, with Kanban/List/Table switching, directory assignees, live IM cards, and AI tools.'
        ),
        badge: 'cap:tasks/v1 · A2UI Page',
        stats: [
          { label: t('待处理', 'To Do'), value: todoCount, tone: 'neutral', hint: t('等待启动', 'Queued') },
          { label: t('进行中', 'In Progress'), value: inProgressCount, tone: 'info', hint: t('正在推进', 'Active') },
          { label: t('已完成', 'Done'), value: doneCount, tone: 'success', hint: t('已闭环归档', 'Completed') },
          { label: t('与我相关', 'My Tasks'), value: mineCount, tone: 'warning', hint: t('我负责或发起', 'Assigned or created') },
        ],
        tabs: [
          { id: 'all', label: t('全部任务', 'All'), count: allRows.length },
          { id: 'mine', label: t('与我相关', 'Mine'), count: mineCount },
          { id: 'todo', label: t('待处理', 'To Do'), count: todoCount },
          { id: 'in_progress', label: t('进行中', 'In Progress'), count: inProgressCount },
          { id: 'done', label: t('已完成', 'Done'), count: doneCount },
        ],
        activeTab: tab,
        searchable: true,
        searchPlaceholder: t('搜索任务标题、说明或负责人...', 'Search title, description, or assignee...'),
        viewModes: ['kanban', 'list', 'table'],
        defaultViewMode: 'kanban',
        kanbanColumns: [
          { key: 'todo', label: t('待处理', 'To Do'), tone: 'neutral' },
          { key: 'in_progress', label: t('进行中', 'In Progress'), tone: 'info' },
          { key: 'done', label: t('已完成', 'Done'), tone: 'success' },
        ],
        createForm: canWrite
          ? {
              title: t('新建协同待办', 'New Task'),
              submitLabel: t('创建任务', 'Create Task'),
              action: 'create_task',
              fields: [
                {
                  name: 'title',
                  label: t('任务标题', 'Title'),
                  type: 'text',
                  required: true,
                  placeholder: t('如：联调 TyTalk 多人屏幕共享压测', 'e.g. Load test TyTalk screen sharing'),
                },
                {
                  name: 'assigneeId',
                  label: t('负责人', 'Assignee'),
                  type: 'user',
                  placeholder: t('选择组织成员（可选）', 'Select member (optional)'),
                },
                {
                  name: 'priority',
                  label: t('优先级', 'Priority'),
                  type: 'select',
                  defaultValue: 'p2',
                  options: [
                    { label: t('P0 紧急', 'P0 Urgent'), value: 'p0' },
                    { label: t('P1 高优', 'P1 High'), value: 'p1' },
                    { label: t('P2 常规', 'P2 Normal'), value: 'p2' },
                    { label: t('P3 低优', 'P3 Low'), value: 'p3' },
                  ],
                },
                {
                  name: 'dueDate',
                  label: t('截止日期', 'Due Date'),
                  type: 'date',
                },
                {
                  name: 'channelId',
                  label: t('同步发送群卡片', 'Notify IM Channel'),
                  type: 'channel',
                  placeholder: t('可选：选择要通知的群聊', 'Optional: pick a channel'),
                },
                {
                  name: 'description',
                  label: t('详细说明', 'Description'),
                  type: 'textarea',
                  placeholder: t('补充验收标准、关联背景或交付物要求...', 'Add acceptance criteria or context...'),
                },
              ],
            }
          : undefined,
        items: filtered.map((r) => {
          const st = STATUS_META[r.status] ?? STATUS_META.todo;
          const pri = PRIORITY_META[r.priority] ?? PRIORITY_META.p2;
          const actions: A2UiPageItemAction[] = [];
          if (canWrite) {
            if (r.status === 'todo') {
              actions.push({
                id: 'start',
                label: t('开始处理', 'Start'),
                action: 'update_status',
                payload: { taskId: r.id, status: 'in_progress' },
                style: 'primary',
              });
              actions.push({
                id: 'finish',
                label: t('完成', 'Done'),
                action: 'update_status',
                payload: { taskId: r.id, status: 'done' },
                style: 'secondary',
              });
            } else if (r.status === 'in_progress') {
              actions.push({
                id: 'finish',
                label: t('标记完成', 'Complete'),
                action: 'update_status',
                payload: { taskId: r.id, status: 'done' },
                style: 'primary',
              });
              actions.push({
                id: 'back',
                label: t('退回', 'Move Back'),
                action: 'update_status',
                payload: { taskId: r.id, status: 'todo' },
                style: 'secondary',
              });
            } else {
              actions.push({
                id: 'reopen',
                label: t('重新打开', 'Reopen'),
                action: 'update_status',
                payload: { taskId: r.id, status: 'in_progress' },
                style: 'secondary',
              });
            }
          }
          if (canDelete) {
            actions.push({
              id: 'delete',
              label: t('删除', 'Delete'),
              action: 'delete_task',
              payload: { taskId: r.id },
              style: 'danger',
              confirmText: t(`确认删除任务「${r.title}」吗？`, `Delete task "${r.title}"?`),
            });
          }

          return {
            id: r.id,
            title: r.title,
            subtitle: `${t('发起人', 'By')}: ${r.created_by_name} · ${r.id}`,
            description: r.description || undefined,
            status: r.status,
            statusLabel: statusLabelOf(r.status),
            statusTone: st.tone,
            progress: st.progress,
            tags: [{ label: priLabelOf(r.priority), tone: pri.tone }],
            meta: [
              { label: t('负责人', 'Assignee'), value: r.assignee_name || t('未指派', 'Unassigned') },
              ...(r.due_date ? [{ label: t('截止', 'Due'), value: r.due_date }] : []),
              ...(r.channel_id ? [{ label: t('群卡片', 'IM Card'), value: t('已联动', 'Synced') }] : []),
            ],
            actions,
          };
        }),
        emptyText: t(
          '当前筛选条件下暂无任务，点击上方「新建协同待办」或通过 AI 助手创建第一条任务。',
          'No tasks match this filter yet. Click "New Task" above or ask AI Harness to create one.'
        ),
      };
    });

    // ==================== AI Harness Tools ====================

    ctx.tools.register('list_tasks', async (args, { principal }) =>
      ctx.actions.invoke(ctx.pluginId, 'list_tasks', args, principal)
    );

    ctx.tools.register('create_task', async (args, { principal }) =>
      ctx.actions.invoke(ctx.pluginId, 'create_task', args, principal)
    );

    ctx.tools.register('update_task_status', async (args, { principal }) =>
      ctx.actions.invoke(
        ctx.pluginId,
        'update_status',
        { taskId: args.taskId, status: args.status },
        principal
      )
    );
  },

  async exportData(ctx) {
    const tasks = await ctx.db.query('SELECT * FROM tasks ORDER BY created_at ASC');
    return { tasks };
  },
});
