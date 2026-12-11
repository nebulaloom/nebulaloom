import { randomUUID } from 'node:crypto';
import {
  buildResourceUri,
  type InteractiveCard,
  type MessagingCapabilityV1,
} from '@nebulaloom/protocol';
import { definePlugin } from '@nebulaloom/sdk';

interface ApprovalRow extends Record<string, unknown> {
  id: string;
  workspace_id: string;
  type: string;
  title: string;
  amount: number;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  applicant_id: string;
  applicant_name: string;
  decided_by: string | null;
  decision_comment: string | null;
  channel_id: string | null;
  card_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function buildApprovalCard(row: ApprovalRow): InteractiveCard {
  const statusMap = {
    pending: { label: '待审批', tone: 'warning' as const, badge: '审批中' },
    approved: { label: `已同意（审批人：${row.decided_by ?? '-'}）`, tone: 'success' as const, badge: '已通过' },
    rejected: { label: `已驳回（审批人：${row.decided_by ?? '-'}）`, tone: 'danger' as const, badge: '已驳回' },
  };
  const meta = statusMap[row.status];

  const blocks: InteractiveCard['blocks'] = [
    {
      type: 'fields',
      items: [
        { label: '单号', value: row.id },
        { label: '类型', value: row.type === 'expense' ? '报销 / 采购' : row.type === 'leave' ? '请假' : row.type },
        { label: '申请人', value: row.applicant_name },
        { label: '涉及金额', value: row.amount > 0 ? `¥ ${row.amount.toLocaleString()}` : '无金额' },
      ],
    },
    { type: 'text', content: `申请事由：${row.reason || '无'}`, muted: true },
    { type: 'divider' },
    { type: 'status', label: meta.label, tone: meta.tone },
  ];

  if (row.decision_comment) {
    blocks.push({ type: 'text', content: `审批意见：${row.decision_comment}`, muted: true });
  }

  if (row.status === 'pending') {
    blocks.push({
      type: 'actions',
      actions: [
        {
          id: `btn_approve_${row.id}`,
          label: '同意审批',
          style: 'primary',
          pluginId: 'official.oa-approval',
          action: 'decide_approval',
          payload: { approvalId: row.id, decision: 'approved', comment: '群聊卡片内快捷同意' },
        },
        {
          id: `btn_reject_${row.id}`,
          label: '驳回',
          style: 'danger',
          pluginId: 'official.oa-approval',
          action: 'decide_approval',
          payload: { approvalId: row.id, decision: 'rejected', comment: '群聊卡片内快捷驳回' },
        },
      ],
    });
  }

  return {
    schemaVersion: 'a2ui/v1',
    cardId: row.card_id ?? `card_${row.id}`,
    sourcePluginId: 'official.oa-approval',
    header: {
      title: `OA 审批：${row.title}`,
      subtitle: `${row.applicant_name} 发起的审批流程`,
      badge: meta.badge,
      tone: meta.tone,
    },
    blocks,
  };
}

export const oaApprovalPlugin = definePlugin({
  manifest: {
    id: 'official.oa-approval',
    name: 'OA 行政审批流',
    version: '1.0.0',
    description:
      '轻量企业审批流插件，示范“插件扩展插件”：可选消费 cap:messaging/v1 能力，自动往 IM 聊天输入框注入快捷审批插槽并发送可点击的群内审批卡片；同时暴露 beforeApprove 钩子与高危 AI 工具。',
    author: 'NebulaLoom Official',
    category: 'oa',
    runtime: 'sandbox-worker',
    pricing: { model: 'free', licenseCheck: 'none' },
    consumes: [{ capability: 'cap:messaging/v1', required: false }],
    permissions: {
      declare: [
        {
          key: 'oa.approval.read',
          name: '查看审批单',
          defaultRoles: ['admin', 'manager', 'member', 'intern'],
          riskLevel: 'read',
        },
        {
          key: 'oa.approval.create',
          name: '发起审批申请',
          defaultRoles: ['admin', 'manager', 'member', 'intern'],
          riskLevel: 'write',
        },
        {
          key: 'oa.approval.approve',
          name: '审批同意或驳回',
          defaultRoles: ['admin', 'manager'],
          riskLevel: 'critical',
        },
      ],
      request: ['im.message.send'],
    },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        {
          id: 'oa-approvals',
          label: 'OA 审批',
          icon: 'stamp',
          route: '/oa',
          order: 20,
          requiredPermission: 'oa.approval.read',
        },
      ],
      exposeSlots: ['oa.approval.detail.extra'],
      injectSlots: [
        {
          targetSlot: 'im.composer.tools',
          id: 'oa_quick_approval_in_chat',
          label: '发审批卡片',
          icon: 'stamp',
          action: 'quick_approval_dialog',
          description: '在当前聊天群发起一条可交互审批卡片',
          requiredPermission: 'oa.approval.create',
        },
      ],
    },
    hooks: {
      expose: ['oa.approval.beforeApprove'],
      subscribe: [],
    },
    entityExtensions: [
      {
        targetEntity: 'user',
        namespace: 'oa_profile',
        fields: [
          { key: 'employeeCode', label: '员工工号', type: 'string', required: false },
          { key: 'costCenter', label: '成本中心', type: 'string', required: false },
          { key: 'approvalLimit', label: '单笔审批额度', type: 'number', required: false },
        ],
      },
    ],
    ai: {
      tools: [
        {
          name: 'list_approvals',
          description: '查询当前工作区的 OA 审批单列表',
          riskLevel: 'read',
          requiredPermission: 'oa.approval.read',
          inputSchema: { type: 'object', properties: {} },
        },
        {
          name: 'create_approval',
          description: '代用户发起一条请假/报销/采购审批单，并可选推送审批卡片到聊天群',
          riskLevel: 'write',
          requiredPermission: 'oa.approval.create',
          inputSchema: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['expense', 'leave', 'general'] },
              title: { type: 'string' },
              amount: { type: 'number' },
              reason: { type: 'string' },
              channelId: { type: 'string' },
            },
            required: ['title'],
          },
        },
        {
          name: 'decide_approval',
          description: '【高危】同意或驳回一条 OA 审批单（将触发内核人工确认弹窗）',
          riskLevel: 'critical',
          requiredPermission: 'oa.approval.approve',
          inputSchema: {
            type: 'object',
            properties: {
              approvalId: { type: 'string', description: '审批单ID，或填 latest 表示最新待审单' },
              decision: { type: 'string', enum: ['approved', 'rejected'] },
              comment: { type: 'string' },
            },
            required: ['approvalId', 'decision'],
          },
        },
      ],
    },
  },

  async setup(ctx) {
    await ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        amount DOUBLE PRECISION NOT NULL DEFAULT 0,
        reason TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        applicant_id TEXT NOT NULL,
        applicant_name TEXT NOT NULL,
        decided_by TEXT,
        decision_comment TEXT,
        channel_id TEXT,
        card_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const serializeRow = (r: ApprovalRow) => ({
      id: r.id,
      type: r.type,
      title: r.title,
      amount: Number(r.amount),
      reason: r.reason,
      status: r.status,
      applicantId: r.applicant_id,
      applicantName: r.applicant_name,
      decidedBy: r.decided_by ?? undefined,
      decisionComment: r.decision_comment ?? undefined,
      channelId: r.channel_id ?? undefined,
      cardId: r.card_id ?? undefined,
      createdAt: typeof r.created_at === 'string' ? r.created_at : r.created_at.toISOString(),
    });

    ctx.actions.register('list_approvals', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'oa.approval.read');
      const canApprove =
        principal.permissions.includes('*') ||
        ctx.security.checkPermission(principal, 'oa.approval.approve').allowed;
      const rows = canApprove
        ? await ctx.db.query<ApprovalRow>(
            'SELECT * FROM approvals WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 100',
            [principal.workspaceId]
          )
        : await ctx.db.query<ApprovalRow>(
            'SELECT * FROM approvals WHERE workspace_id = $1 AND applicant_id = $2 ORDER BY created_at DESC LIMIT 100',
            [principal.workspaceId, principal.id]
          );
      return { approvals: rows.map(serializeRow) };
    });

    ctx.actions.register('create_approval', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'oa.approval.create');
      const id = `apr_${randomUUID().slice(0, 8)}`;
      const type = String(payload.type ?? 'expense');
      const title = String(payload.title ?? '常规审批申请').trim();
      const amount = Number(payload.amount ?? 0);
      const reason = String(payload.reason ?? '').trim();
      const defaultChannel =
        principal.workspaceId === 'ws_default'
          ? 'chn_general'
          : `chn_general_${principal.workspaceId}`;
      const channelId =
        payload.channelId === null || payload.channelId === ''
          ? null
          : payload.channelId
            ? String(payload.channelId)
            : defaultChannel;
      const cardId = `card_${id}`;

      const rows = await ctx.db.query<ApprovalRow>(
        `INSERT INTO approvals
         (id, workspace_id, type, title, amount, reason, status, applicant_id, applicant_name, channel_id, card_id)
         VALUES ($1,$2,$3,$4,$5,$6,'pending',$7,$8,$9,$10)
         RETURNING *`,
        [
          id,
          principal.workspaceId,
          type,
          title,
          Number.isFinite(amount) ? amount : 0,
          reason,
          principal.id,
          principal.displayName,
          channelId,
          cardId,
        ]
      );
      const created = rows[0]!;

      // Cross-plugin integration via cap:messaging/v1 (works automatically if IM plugin is enabled!)
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      let cardSentToChannel = false;
      if (messaging && channelId) {
        const canSend = ctx.security.checkPermission(principal, 'im.message.send');
        if (canSend.allowed) {
          await messaging.sendInteractiveCard({
            channelId,
            senderId: principal.id,
            card: buildApprovalCard(created),
          });
          cardSentToChannel = true;
        }
      }

      await ctx.security.audit({
        principal,
        action: 'oa.approval.create',
        resource: id,
        decision: 'allow',
        metadata: { type, title, amount, cardSentToChannel },
      });

      ctx.events.publish('oa.approval.created', serializeRow(created));
      const approvalUri = buildResourceUri({
        workspaceId: principal.workspaceId,
        pluginId: 'official.oa-approval',
        entityType: 'approval',
        entityId: id,
      });
      if (typeof payload.sourceUri === 'string' && payload.sourceUri.startsWith('nl://')) {
        await ctx.links
          .link({
            fromUri: approvalUri,
            toUri: payload.sourceUri,
            relation: 'triggered_by',
            label: title,
            principal,
          })
          .catch(() => {});
      }
      void ctx.domainEvents
        .emit({
          type: 'oa.approval.created',
          resourceUri: approvalUri,
          principal,
          data: { approvalId: id, type, title, amount },
        })
        .catch(() => {});
      return { approval: serializeRow(created), cardSentToChannel };
    });

    ctx.entities.registerPreviewResolver('approval', async (approvalId, { workspaceId, principal }) => {
      if (!ctx.security.checkPermission(principal, 'oa.approval.read').allowed) return null;
      const rows = await ctx.db.query<ApprovalRow>(
        'SELECT * FROM approvals WHERE id = $1 AND workspace_id = $2',
        [approvalId, workspaceId]
      );
      const ap = rows[0];
      if (!ap) return null;
      const canApprove =
        principal.permissions.includes('*') ||
        ctx.security.checkPermission(principal, 'oa.approval.approve').allowed;
      if (!canApprove && ap.applicant_id !== principal.id) return null;
      return {
        title: `审批：${ap.title}`,
        subtitle: `申请人：${ap.applicant_name} · ¥${ap.amount}`,
        badge: ap.status === 'approved' ? '已通过' : ap.status === 'rejected' ? '已驳回' : '待审批',
        icon: '📋',
        route: '/oa',
      };
    });

    ctx.actions.register('decide_approval', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'oa.approval.approve');
      let approvalId = String(payload.approvalId ?? '').trim();
      const decision = payload.decision === 'rejected' ? 'rejected' : 'approved';
      const comment = String(payload.comment ?? '').trim();

      if (approvalId === 'latest') {
        const latest = await ctx.db.query<ApprovalRow>(
          `SELECT * FROM approvals WHERE workspace_id = $1 AND status = 'pending' ORDER BY created_at DESC LIMIT 1`,
          [principal.workspaceId]
        );
        if (!latest[0]) {
          throw new Error('当前没有待处理的审批单');
        }
        approvalId = latest[0].id;
      }

      const existing = await ctx.db.query<ApprovalRow>(
        'SELECT * FROM approvals WHERE id = $1 AND workspace_id = $2',
        [approvalId, principal.workspaceId]
      );
      const current = existing[0];
      if (!current) throw new Error(`未找到审批单 "${approvalId}"`);
      if (current.status !== 'pending') {
        throw new Error(`审批单 "${approvalId}" 已经处理完成（当前状态：${current.status}）`);
      }

      // Plugin-to-Plugin Extensibility Hook: downstream finance/budget plugins can inspect or veto!
      const hookResult = await ctx.hooks.emit(
        'oa.approval.beforeApprove',
        {
          approvalId,
          amount: Number(current.amount),
          type: current.type,
          decision,
          comment,
          vetoed: false,
          vetoReason: '',
        },
        principal
      );

      if (hookResult.vetoed) {
        await ctx.security.audit({
          principal,
          action: 'oa.approval.decide',
          resource: approvalId,
          decision: 'deny',
          reason: hookResult.vetoReason || 'Vetoed by beforeApprove hook extension',
        });
        throw new Error(`审批被扩展插件拦截：${hookResult.vetoReason || '未通过规则校验'}`);
      }

      const updatedRows = await ctx.db.query<ApprovalRow>(
        `UPDATE approvals
         SET status = $1, decided_by = $2, decision_comment = $3, updated_at = NOW()
         WHERE id = $4
         RETURNING *`,
        [decision, principal.displayName, hookResult.comment || comment, approvalId]
      );
      const updated = updatedRows[0]!;

      // Live-update the A2UI Interactive Card in the IM chat group!
      const messaging = ctx.capabilities.get<MessagingCapabilityV1>('cap:messaging/v1');
      if (messaging && updated.card_id) {
        await messaging.updateInteractiveCard({
          cardId: updated.card_id,
          card: buildApprovalCard(updated),
        });
      }

      await ctx.security.audit({
        principal,
        action: 'oa.approval.decide',
        resource: approvalId,
        decision: 'allow',
        metadata: { decision, amount: updated.amount },
      });

      ctx.events.publish('oa.approval.updated', serializeRow(updated));
      return { approval: serializeRow(updated) };
    });

    // ==================== AI Tools ====================

    ctx.tools.register('list_approvals', async (_args, { principal }) =>
      ctx.actions.invoke(ctx.pluginId, 'list_approvals', {}, principal)
    );

    ctx.tools.register('create_approval', async (args, { principal }) =>
      ctx.actions.invoke(ctx.pluginId, 'create_approval', args, principal)
    );

    ctx.tools.register('decide_approval', async (args, { principal }) =>
      ctx.actions.invoke(ctx.pluginId, 'decide_approval', args, principal)
    );
  },

  async exportData(ctx) {
    const approvals = await ctx.db.query('SELECT * FROM approvals ORDER BY created_at ASC');
    return { approvals };
  },
});
