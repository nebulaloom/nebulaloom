import type { NebulaLoomKernel } from '@nebulaloom/kernel';

export interface StudioBlueprintMeta {
  id: string;
  name: string;
  nameEn: string;
  tagline: string;
  taglineEn: string;
  category: 'live-data' | 'crm' | 'ops' | 'finance' | 'blank';
  icon: string;
  accent: string;
  highlights: string[];
  highlightsEn?: string[];
  usesRealWorkspaceData?: boolean;
}

export const STUDIO_BLUEPRINTS: StudioBlueprintMeta[] = [
  {
    id: 'team-weekly-digest',
    name: '真实数据周报与群播报助手',
    nameEn: 'Live Workspace Digest & IM Bot',
    tagline: '直连本机真实待办任务与知识库文档，一键汇总并发送互动卡片到指定群聊',
    taglineEn: 'Reads your real local Tasks & Docs, summarizes progress, and posts an interactive IM card',
    category: 'live-data',
    icon: 'sparkles',
    accent: 'indigo',
    highlights: ['读取本机真实任务', '读取真实文档', '群聊互动卡片', '一键生成汇总'],
    highlightsEn: ['Live Local Tasks', 'Live Workspace Docs', 'Interactive IM Cards', '1-Click Digest'],
    usesRealWorkspaceData: true,
  },
  {
    id: 'crm-pipeline',
    name: '客户线索与商机跟进 CRM',
    nameEn: 'CRM Sales Pipeline',
    tagline: '含看板/表格/列表三视图、预计金额统计、同事负责人选择与成单群播报',
    taglineEn: 'Board/Table/List views, revenue stats, teammate assignment, and deal-won IM alerts',
    category: 'crm',
    icon: 'users',
    accent: 'emerald',
    highlights: ['看板阶段流转', '金额自动统计', '选真实同事负责', '成单发群卡片'],
    highlightsEn: ['Stage Board Flow', 'Auto Revenue Stats', 'Teammate Picker', 'Deal-Won IM Card'],
  },
  {
    id: 'it-helpdesk',
    name: 'IT 报修与服务工单中心',
    nameEn: 'IT Helpdesk & Tickets',
    tagline: '按 P0/P1/P2 优先级分流，支持指派处理人、进度条推进与群聊实时通知',
    taglineEn: 'Priority triage, assignee picker, progress bars, and real-time IM notifications',
    category: 'ops',
    icon: 'check-square',
    accent: 'amber',
    highlights: ['优先级分流', '进度条可视化', '一键接单/结单', 'AI 工单汇总'],
    highlightsEn: ['Priority Triage', 'Progress Bars', '1-Click Resolve', 'AI Ticket Summary'],
  },
  {
    id: 'expense-tracker',
    name: '团队费用报销与台账',
    nameEn: 'Expense & Reimbursement Ledger',
    tagline: '报销金额自动汇总、类目筛选、待审核/已批准/已驳回流转与权限管控',
    taglineEn: 'Auto-totaled expenses, category filters, approval transitions, and role-based access',
    category: 'finance',
    icon: 'stamp',
    accent: 'rose',
    highlights: ['金额实时统计', '状态审批流转', '仅管理员审批', '支持表格导出'],
    highlightsEn: ['Live Expense Totals', 'Approval Workflow', 'Admin-Only Signoff', 'CSV/Table Export'],
  },
  {
    id: 'asset-inventory',
    name: '固定资产与物资领用',
    nameEn: 'Asset & Equipment Inventory',
    tagline: '记录电脑/设备编号、库存数量、领用同事与一键归还状态切换',
    taglineEn: 'Track devices, inventory counts, assignees, and one-click checkout/return',
    category: 'ops',
    icon: 'table-2',
    accent: 'sky',
    highlights: ['借出/在库看板', '数量库存追踪', '真实同事领用', '数据主权导出'],
    highlightsEn: ['Checkout Board', 'Stock Tracking', 'Teammate Assignment', 'Data Export'],
  },
  {
    id: 'custom-blank',
    name: '空白自定义业务台账',
    nameEn: 'Blank Business App Starter',
    tagline: '极简开箱底座，适合边和 AI 对话边自由加字段、视图与本机联动能力',
    taglineEn: 'Clean starter app ready for conversational customization',
    category: 'blank',
    icon: 'sparkles',
    accent: 'slate',
    highlights: ['极简结构', '自带 CRUD 表单', '随时对话扩展', '100% 沙箱安全'],
    highlightsEn: ['Clean Starter', 'Built-in Forms', 'Refine via Chat', '100% Sandboxed'],
  },
];

export const STUDIO_QUICK_ENHANCEMENTS: Array<{ id: string; label: string; labelEn: string; prompt: string }> = [
  {
    id: 'add-kanban',
    label: '+ 看板视图',
    labelEn: '+ Board View',
    prompt: '为当前插件增加看板（kanban）和表格（table）视图切换，并配置清晰的 kanbanColumns 状态列与快捷状态流转按钮。',
  },
  {
    id: 'add-im-card',
    label: '+ 群聊卡片通知',
    labelEn: '+ IM Card Alert',
    prompt: '在新建表单增加「通知群聊（type: "channel"）」字段；提交或状态更新时，通过 cap:messaging/v1 的 sendInteractiveCard 向所选群聊发送一张结构化 A2UI 互动卡片。',
  },
  {
    id: 'connect-local-data',
    label: '+ 联动本机任务与文档',
    labelEn: '+ Connect Local Tasks & Docs',
    prompt: '增加一个「同步本机真实数据」功能：调用 official.tasks 的 list_tasks 和 official.docs 的 list_documents 读取当前工作空间的真实待办与文档，并在页面统计卡片或列表中直观展示。',
  },
  {
    id: 'add-stats',
    label: '+ 顶部统计看板',
    labelEn: '+ Summary Metrics',
    prompt: '优化顶部 stats 统计指标卡片（总数、进行中、已完成、关键金额或占比）并增加更实用的搜索与状态 Tab 筛选。',
  },
  {
    id: 'add-ai-summary',
    label: '+ AI 一键汇总工具',
    labelEn: '+ AI Summary Tool',
    prompt: '注册一个 AI 分析汇总工具 summarize_insights，并在页面增加一键触发总结分析的能力（若 cap:ai-gateway/v1 可用则调用大模型总结，否则返回结构化统计摘要）。',
  },
  {
    id: 'add-owner-picker',
    label: '+ 同事负责人选择',
    labelEn: '+ Teammate Picker',
    prompt: '在表单中增加「负责人（type: "user"）」和「截止日期（type: "date"）」字段，并在列表卡片 meta 中清晰展示。',
  },
];

function safePrefix(pluginId: string): string {
  return pluginId.replace(/[^a-z0-9]/gi, '_');
}

export function buildBlueprintPluginSource(input: {
  blueprintId: string;
  pluginId: string;
  name?: string;
  description?: string;
}): string {
  const bp = STUDIO_BLUEPRINTS.find((b) => b.id === input.blueprintId) ?? STUDIO_BLUEPRINTS[5]!;
  const pluginId = input.pluginId;
  const name = input.name?.trim() || bp.name;
  const description = input.description?.trim() || bp.tagline;
  const p = safePrefix(pluginId);

  if (bp.id === 'team-weekly-digest') {
    return `// NebulaLoom Blueprint: Live Local Workspace Digest & IM Card Bot
module.exports = definePlugin({
  manifest: {
    id: ${JSON.stringify(pluginId)},
    name: ${JSON.stringify(name)},
    version: '1.0.0',
    description: ${JSON.stringify(description)},
    author: 'Plugin Studio',
    category: 'custom',
    runtime: 'sandbox-worker',
    pricing: { model: 'private', licenseCheck: 'none' },
    consumes: [{ capability: 'cap:messaging/v1', required: false }],
    permissions: {
      declare: [
        { key: '${p}.read', name: '查看周报与本机数据摘要', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'read' },
        { key: '${p}.write', name: '生成周报与发送群播报', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'write' },
        { key: '${p}.delete', name: '删除历史周报', defaultRoles: ['owner', 'admin'], riskLevel: 'critical' }
      ],
      request: ['tasks.read', 'docs.read', 'im.chat.read', 'im.message.send']
    },
    network: { allowedHosts: [], allowPrivateNetwork: false },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        { id: '${p}_nav', label: ${JSON.stringify(name)}, icon: 'sparkles', route: '/custom/${pluginId}', order: 60 }
      ],
      exposeSlots: ['${p}.detail.extra'],
      injectSlots: []
    },
    hooks: { expose: [], subscribe: [] },
    ai: {
      tools: [
        {
          name: 'list_digests',
          description: '查询已生成的团队周报与本机数据汇总历史',
          riskLevel: 'read',
          requiredPermission: '${p}.read',
          inputSchema: { type: 'object', properties: {} }
        },
        {
          name: 'generate_live_digest',
          description: '读取本机真实待办任务与文档，自动生成一份汇总简报',
          riskLevel: 'write',
          requiredPermission: '${p}.write',
          inputSchema: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              channelId: { type: 'string' },
              notes: { type: 'string' }
            }
          }
        }
      ]
    }
  },

  async setup(ctx) {
    await ctx.db.exec(\`
      CREATE TABLE IF NOT EXISTS digests (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        open_tasks_count INTEGER NOT NULL DEFAULT 0,
        done_tasks_count INTEGER NOT NULL DEFAULT 0,
        docs_count INTEGER NOT NULL DEFAULT 0,
        channel_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'draft',
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    \`);

    async function collectLiveSnapshot(principal) {
      let tasks = [];
      let docs = [];
      try {
        const tRes = await ctx.actions.invoke('official.tasks', 'list_tasks', {}, principal);
        if (tRes && Array.isArray(tRes.tasks)) tasks = tRes.tasks;
      } catch (_e) {}
      try {
        const dRes = await ctx.actions.invoke('official.docs', 'list_documents', {}, principal);
        if (dRes && Array.isArray(dRes.documents)) docs = dRes.documents;
      } catch (_e) {}
      const openTasks = tasks.filter((t) => String(t.status || '').toLowerCase() !== 'done');
      const doneTasks = tasks.filter((t) => String(t.status || '').toLowerCase() === 'done');
      return { tasks, openTasks, doneTasks, docs };
    }

    ctx.actions.register('generate_digest', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.write');
      const snap = await collectLiveSnapshot(principal);
      const id = 'dig_' + crypto.randomUUID().slice(0, 8);
      const title = String(payload.title || '').trim() || ('团队进展汇总 · ' + new Date().toISOString().slice(0, 10));
      const notes = String(payload.notes || '').trim();
      const channelId = String(payload.channelId || '').trim();

      const topOpen = snap.openTasks.slice(0, 5).map((t) => '• ' + (t.title || t.id)).join('\\n');
      const topDocs = snap.docs.slice(0, 3).map((d) => '• ' + (d.title || d.id)).join('\\n');
      const summaryLines = [
        '待办任务：进行中 ' + snap.openTasks.length + ' 项 / 已完成 ' + snap.doneTasks.length + ' 项；知识库文档 ' + snap.docs.length + ' 篇。',
        topOpen ? '重点待办：\\n' + topOpen : '当前未检测到进行中待办（切换至“本机真实环境联调”即可抓取真实任务）。',
        topDocs ? '近期文档：\\n' + topDocs : '',
        notes ? '补充说明：' + notes : ''
      ].filter(Boolean);
      const summary = summaryLines.join('\\n');

      await ctx.db.query(
        \`INSERT INTO digests (id, title, summary, open_tasks_count, done_tasks_count, docs_count, channel_id, status, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)\`,
        [id, title, summary, snap.openTasks.length, snap.doneTasks.length, snap.docs.length, channelId, channelId ? 'sent' : 'draft', principal.displayName || principal.username]
      );

      let cardDelivered = false;
      if (channelId) {
        const messaging = ctx.capabilities.get('cap:messaging/v1');
        if (messaging && typeof messaging.sendInteractiveCard === 'function') {
          await messaging.sendInteractiveCard({
            channelId,
            card: {
              schemaVersion: 'a2ui/card-v1',
              title: '📊 ' + title,
              subtitle: '由 ' + (principal.displayName || principal.username) + ' 生成',
              tone: 'info',
              fields: [
                { label: '进行中待办', value: String(snap.openTasks.length) + ' 项' },
                { label: '已完成待办', value: String(snap.doneTasks.length) + ' 项' },
                { label: '知识库文档', value: String(snap.docs.length) + ' 篇' }
              ],
              body: summary.slice(0, 320),
              actions: [
                { id: 'ack', label: '收到并确认', action: 'mark_reviewed', pluginId: ctx.pluginId, payload: { id }, style: 'primary' }
              ]
            }
          });
          cardDelivered = true;
        }
      }

      ctx.logger.info('生成真实数据汇总', { id, openTasks: snap.openTasks.length, docs: snap.docs.length, cardDelivered });
      return { id, title, summary, openTasks: snap.openTasks.length, doneTasks: snap.doneTasks.length, docs: snap.docs.length, cardDelivered };
    });

    ctx.actions.register('mark_reviewed', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.write');
      const id = String(payload.id || '');
      await ctx.db.query(\`UPDATE digests SET status = 'reviewed' WHERE id = $1\`, [id]);
      return { ok: true, id, status: 'reviewed' };
    });

    ctx.actions.register('send_to_channel', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.write');
      const id = String(payload.id || '');
      const row = await ctx.db.queryOne('SELECT * FROM digests WHERE id = $1', [id]);
      if (!row) throw new Error('未找到该汇总记录');
      const channelId = String(payload.channelId || row.channel_id || 'chn_general');
      const messaging = ctx.capabilities.get('cap:messaging/v1');
      if (messaging && typeof messaging.sendInteractiveCard === 'function') {
        await messaging.sendInteractiveCard({
          channelId,
          card: {
            schemaVersion: 'a2ui/card-v1',
            title: '📊 ' + row.title,
            subtitle: '来自本机实时汇总插件',
            tone: 'success',
            fields: [
              { label: '待办进展', value: row.open_tasks_count + ' 进行中 / ' + row.done_tasks_count + ' 完成' },
              { label: '文档数', value: String(row.docs_count) }
            ],
            body: String(row.summary || '').slice(0, 320),
            actions: [
              { id: 'ack', label: '标记已阅', action: 'mark_reviewed', pluginId: ctx.pluginId, payload: { id: row.id }, style: 'primary' }
            ]
          }
        });
      }
      await ctx.db.query(\`UPDATE digests SET status = 'sent', channel_id = $2 WHERE id = $1\`, [id, channelId]);
      return { ok: true, id, channelId };
    });

    ctx.actions.register('delete_digest', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.delete');
      await ctx.db.query('DELETE FROM digests WHERE id = $1', [String(payload.id || '')]);
      return { ok: true };
    });

    ctx.actions.register('render_page', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.read');
      const tab = String(payload.tab || 'all');
      const search = String(payload.search || '').trim().toLowerCase();
      const [rows, liveSnap] = await Promise.all([
        ctx.db.query('SELECT * FROM digests ORDER BY created_at DESC LIMIT 60'),
        collectLiveSnapshot(principal)
      ]);
      const filtered = rows.filter((r) => {
        if (tab !== 'all' && r.status !== tab) return false;
        if (search && !String(r.title + ' ' + r.summary).toLowerCase().includes(search)) return false;
        return true;
      });
      return {
        schemaVersion: 'a2ui/page-v1',
        pluginId: ctx.pluginId,
        title: ${JSON.stringify(name)},
        subtitle: '自动抓取当前工作空间真实待办任务与文档，一键生成汇总并推送互动卡片到群聊',
        badge: '本机真实数据联动',
        stats: [
          { label: '当前进行中待办', value: liveSnap.openTasks.length, hint: '实时读取自待办插件', tone: 'info' },
          { label: '当前已完成待办', value: liveSnap.doneTasks.length, tone: 'success' },
          { label: '知识库文档', value: liveSnap.docs.length, hint: '实时读取自文档插件', tone: 'neutral' },
          { label: '已生成周报', value: rows.length, tone: 'warning' }
        ],
        tabs: [
          { id: 'all', label: '全部汇总', count: rows.length },
          { id: 'draft', label: '草稿', count: rows.filter((r) => r.status === 'draft').length },
          { id: 'sent', label: '已发群', count: rows.filter((r) => r.status === 'sent').length },
          { id: 'reviewed', label: '已确认', count: rows.filter((r) => r.status === 'reviewed').length }
        ],
        activeTab: tab,
        searchable: true,
        searchPlaceholder: '搜索周报标题或内容...',
        viewModes: ['list', 'table'],
        defaultViewMode: 'list',
        createForm: {
          title: '立即采集本机数据并生成周报',
          submitLabel: '一键抓取并生成',
          action: 'generate_digest',
          fields: [
            { name: 'title', label: '汇总标题', type: 'text', required: true, placeholder: '例如：本周研发进度同步' },
            { name: 'channelId', label: '同时发送卡片到群聊（可选）', type: 'channel', required: false },
            { name: 'notes', label: '额外人工备注（可选）', type: 'textarea', placeholder: '下周重点风险与里程碑...' }
          ]
        },
        items: filtered.map((r) => ({
          id: r.id,
          title: r.title,
          subtitle: '生成人：' + r.created_by,
          description: r.summary,
          status: r.status,
          statusLabel: r.status === 'reviewed' ? '已确认' : r.status === 'sent' ? '已播报' : '草稿',
          statusTone: r.status === 'reviewed' ? 'success' : r.status === 'sent' ? 'info' : 'neutral',
          meta: [
            { label: '进行中待办', value: String(r.open_tasks_count) },
            { label: '已完成', value: String(r.done_tasks_count) },
            { label: '文档数', value: String(r.docs_count) }
          ],
          actions: [
            { id: 'send_' + r.id, label: '发送到群聊卡片', action: 'send_to_channel', payload: { id: r.id, channelId: r.channel_id || 'chn_general' }, style: 'primary' },
            ...(r.status !== 'reviewed' ? [{ id: 'rev_' + r.id, label: '标记已阅', action: 'mark_reviewed', payload: { id: r.id }, style: 'secondary' }] : []),
            { id: 'del_' + r.id, label: '删除', action: 'delete_digest', payload: { id: r.id }, style: 'danger', confirmText: '确认删除该周报记录？' }
          ]
        })),
        emptyText: '点击右上角「新建」即可立即抓取本机真实待办和文档生成第一份汇总报告'
      };
    });

    ctx.tools.register('list_digests', async (_args, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.read');
      const rows = await ctx.db.query('SELECT * FROM digests ORDER BY created_at DESC LIMIT 20');
      return { total: rows.length, digests: rows };
    });

    ctx.tools.register('generate_live_digest', async (args, { principal }) => {
      return ctx.actions.invoke(ctx.pluginId, 'generate_digest', args || {}, principal);
    });
  },

  async exportData(ctx) {
    const digests = await ctx.db.query('SELECT * FROM digests ORDER BY created_at ASC');
    return { digests };
  }
});
`;
  }

  if (bp.id === 'crm-pipeline') {
    return `// NebulaLoom Blueprint: CRM Sales Pipeline
module.exports = definePlugin({
  manifest: {
    id: ${JSON.stringify(pluginId)},
    name: ${JSON.stringify(name)},
    version: '1.0.0',
    description: ${JSON.stringify(description)},
    author: 'Plugin Studio',
    category: 'custom',
    runtime: 'sandbox-worker',
    pricing: { model: 'private', licenseCheck: 'none' },
    consumes: [{ capability: 'cap:messaging/v1', required: false }],
    permissions: {
      declare: [
        { key: '${p}.read', name: '查看客户与商机', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'read' },
        { key: '${p}.write', name: '新建与推进商机', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'write' },
        { key: '${p}.delete', name: '删除商机', defaultRoles: ['owner', 'admin'], riskLevel: 'critical' }
      ],
      request: ['im.message.send']
    },
    network: { allowedHosts: [], allowPrivateNetwork: false },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        { id: '${p}_nav', label: ${JSON.stringify(name)}, icon: 'users', route: '/custom/${pluginId}', order: 60 }
      ],
      exposeSlots: ['${p}.detail.extra'],
      injectSlots: [
        { targetSlot: 'im.composer.tools', id: '${p}_quick', label: '记录客户线索', icon: 'users', action: 'create_deal', description: '从聊天快速录入新商机' }
      ]
    },
    hooks: { expose: ['${p}.dealWon'], subscribe: [] },
    ai: {
      tools: [
        {
          name: 'list_deals',
          description: '查询客户线索与各阶段商机总额',
          riskLevel: 'read',
          requiredPermission: '${p}.read',
          inputSchema: { type: 'object', properties: { stage: { type: 'string' } } }
        },
        {
          name: 'create_deal',
          description: '新增一条客户商机记录',
          riskLevel: 'write',
          requiredPermission: '${p}.write',
          inputSchema: {
            type: 'object',
            properties: {
              customer: { type: 'string' },
              amount: { type: 'number' },
              stage: { type: 'string' },
              notes: { type: 'string' }
            },
            required: ['customer']
          }
        }
      ]
    }
  },

  async setup(ctx) {
    await ctx.db.exec(\`
      CREATE TABLE IF NOT EXISTS deals (
        id TEXT PRIMARY KEY,
        customer TEXT NOT NULL,
        contact TEXT NOT NULL DEFAULT '',
        amount NUMERIC NOT NULL DEFAULT 0,
        stage TEXT NOT NULL DEFAULT 'lead',
        owner_id TEXT NOT NULL DEFAULT '',
        channel_id TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    \`);

    const STAGE_LABELS = { lead: '新线索', contacted: '已建联', proposal: '报价中', won: '已签约' };
    const STAGE_TONES = { lead: 'neutral', contacted: 'info', proposal: 'warning', won: 'success' };
    const STAGE_PROGRESS = { lead: 25, contacted: 50, proposal: 80, won: 100 };
    const NEXT_STAGE = { lead: 'contacted', contacted: 'proposal', proposal: 'won' };

    ctx.actions.register('create_deal', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.write');
      const customer = String(payload.customer || payload.title || '').trim();
      if (!customer) throw new Error('请填写客户名称');
      const id = 'deal_' + crypto.randomUUID().slice(0, 8);
      const amount = Number(payload.amount || 0) || 0;
      const stage = STAGE_LABELS[payload.stage] ? String(payload.stage) : 'lead';
      const contact = String(payload.contact || '').trim();
      const ownerId = String(payload.ownerId || principal.displayName || principal.username);
      const channelId = String(payload.channelId || '').trim();
      const notes = String(payload.notes || '').trim();
      await ctx.db.query(
        \`INSERT INTO deals (id, customer, contact, amount, stage, owner_id, channel_id, notes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)\`,
        [id, customer, contact, amount, stage, ownerId, channelId, notes, principal.displayName || principal.username]
      );
      return { id, customer, amount, stage };
    });

    ctx.actions.register('advance_stage', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.write');
      const id = String(payload.id || '');
      const row = await ctx.db.queryOne('SELECT * FROM deals WHERE id = $1', [id]);
      if (!row) throw new Error('商机不存在');
      const next = String(payload.stage || NEXT_STAGE[row.stage] || 'won');
      await ctx.db.query('UPDATE deals SET stage = $2 WHERE id = $1', [id, next]);

      if (next === 'won') {
        await ctx.domainEvents.emit({ type: '${p}.deal.won', data: { id, customer: row.customer, amount: Number(row.amount || 0) }, principal });
        const messaging = ctx.capabilities.get('cap:messaging/v1');
        if (messaging && typeof messaging.sendInteractiveCard === 'function') {
          await messaging.sendInteractiveCard({
            channelId: row.channel_id || 'chn_general',
            card: {
              schemaVersion: 'a2ui/card-v1',
              title: '🎉 喜报：客户「' + row.customer + '」已签约！',
              subtitle: '负责人：' + (row.owner_id || principal.displayName),
              tone: 'success',
              fields: [
                { label: '签约金额', value: '¥' + Number(row.amount || 0).toLocaleString() },
                { label: '联系人', value: row.contact || '-' }
              ],
              body: row.notes || '恭喜团队拿下新订单！'
            }
          });
        }
      }
      return { ok: true, id, stage: next };
    });

    ctx.actions.register('delete_deal', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.delete');
      await ctx.db.query('DELETE FROM deals WHERE id = $1', [String(payload.id || '')]);
      return { ok: true };
    });

    ctx.actions.register('render_page', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.read');
      const tab = String(payload.tab || 'all');
      const search = String(payload.search || '').trim().toLowerCase();
      const rows = await ctx.db.query('SELECT * FROM deals ORDER BY created_at DESC LIMIT 100');
      const filtered = rows.filter((r) => {
        if (tab !== 'all' && r.stage !== tab) return false;
        if (search && !String(r.customer + ' ' + r.contact + ' ' + r.notes).toLowerCase().includes(search)) return false;
        return true;
      });
      const pipelineAmt = rows.filter((r) => r.stage !== 'won').reduce((s, r) => s + (Number(r.amount) || 0), 0);
      const wonAmt = rows.filter((r) => r.stage === 'won').reduce((s, r) => s + (Number(r.amount) || 0), 0);

      return {
        schemaVersion: 'a2ui/page-v1',
        pluginId: ctx.pluginId,
        title: ${JSON.stringify(name)},
        subtitle: '跟进客户商机全周期，成单自动播报喜报卡片到群聊',
        badge: 'CRM',
        stats: [
          { label: '全部商机', value: rows.length, tone: 'neutral' },
          { label: '跟进中金额', value: '¥' + pipelineAmt.toLocaleString(), tone: 'info' },
          { label: '已签约金额', value: '¥' + wonAmt.toLocaleString(), tone: 'success' },
          { label: '成单数', value: rows.filter((r) => r.stage === 'won').length, tone: 'warning' }
        ],
        tabs: [
          { id: 'all', label: '全部', count: rows.length },
          { id: 'lead', label: '新线索', count: rows.filter((r) => r.stage === 'lead').length },
          { id: 'contacted', label: '已建联', count: rows.filter((r) => r.stage === 'contacted').length },
          { id: 'proposal', label: '报价中', count: rows.filter((r) => r.stage === 'proposal').length },
          { id: 'won', label: '已签约', count: rows.filter((r) => r.stage === 'won').length }
        ],
        activeTab: tab,
        searchable: true,
        searchPlaceholder: '搜索客户名、联系人或跟进备注...',
        viewModes: ['kanban', 'list', 'table'],
        defaultViewMode: 'kanban',
        kanbanColumns: [
          { key: 'lead', label: '新线索', tone: 'neutral' },
          { key: 'contacted', label: '已建联', tone: 'info' },
          { key: 'proposal', label: '报价中', tone: 'warning' },
          { key: 'won', label: '已签约', tone: 'success' }
        ],
        createForm: {
          title: '录入新客户商机',
          submitLabel: '保存商机',
          action: 'create_deal',
          fields: [
            { name: 'customer', label: '客户/公司名称', type: 'text', required: true, placeholder: '例如：星云科技有限公司' },
            { name: 'contact', label: '联系人与电话', type: 'text', placeholder: '张经理 · 138xxxx' },
            { name: 'amount', label: '预计签约金额 (元)', type: 'number', placeholder: '50000' },
            {
              name: 'stage',
              label: '当前阶段',
              type: 'select',
              defaultValue: 'lead',
              options: [
                { label: '新线索', value: 'lead' },
                { label: '已建联', value: 'contacted' },
                { label: '报价中', value: 'proposal' },
                { label: '已签约', value: 'won' }
              ]
            },
            { name: 'ownerId', label: '负责同事', type: 'user' },
            { name: 'channelId', label: '成单播报群聊', type: 'channel' },
            { name: 'notes', label: '跟进需求备注', type: 'textarea', placeholder: '客户核心诉求、预算周期...' }
          ]
        },
        items: filtered.map((r) => ({
          id: r.id,
          title: r.customer,
          subtitle: r.contact ? '联系人：' + r.contact : '创建人：' + r.created_by,
          description: r.notes || undefined,
          status: r.stage,
          statusLabel: STAGE_LABELS[r.stage] || r.stage,
          statusTone: STAGE_TONES[r.stage] || 'neutral',
          progress: STAGE_PROGRESS[r.stage] || 25,
          meta: [
            { label: '金额', value: '¥' + Number(r.amount || 0).toLocaleString() },
            { label: '负责人', value: r.owner_id || r.created_by }
          ],
          actions: [
            ...(NEXT_STAGE[r.stage]
              ? [{ id: 'adv_' + r.id, label: '推进至「' + STAGE_LABELS[NEXT_STAGE[r.stage]] + '」', action: 'advance_stage', payload: { id: r.id, stage: NEXT_STAGE[r.stage] }, style: 'primary' }]
              : []),
            { id: 'del_' + r.id, label: '删除', action: 'delete_deal', payload: { id: r.id }, style: 'danger', confirmText: '确定删除该客户商机？' }
          ]
        })),
        emptyText: '还没有客户商机，点击「新建」录入第一条线索'
      };
    });

    ctx.tools.register('list_deals', async (args, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.read');
      const rows = await ctx.db.query('SELECT * FROM deals ORDER BY created_at DESC LIMIT 50');
      const filtered = args && args.stage ? rows.filter((r) => r.stage === args.stage) : rows;
      return {
        count: filtered.length,
        totalAmount: filtered.reduce((s, r) => s + (Number(r.amount) || 0), 0),
        deals: filtered
      };
    });

    ctx.tools.register('create_deal', async (args, { principal }) => {
      return ctx.actions.invoke(ctx.pluginId, 'create_deal', args || {}, principal);
    });
  },

  async exportData(ctx) {
    const deals = await ctx.db.query('SELECT * FROM deals ORDER BY created_at ASC');
    return { deals };
  }
});
`;
  }

  if (bp.id === 'expense-tracker') {
    return `// NebulaLoom Blueprint: Team Expense & Reimbursement Ledger
module.exports = definePlugin({
  manifest: {
    id: ${JSON.stringify(pluginId)},
    name: ${JSON.stringify(name)},
    version: '1.0.0',
    description: ${JSON.stringify(description)},
    author: 'Plugin Studio',
    category: 'custom',
    runtime: 'sandbox-worker',
    pricing: { model: 'private', licenseCheck: 'none' },
    consumes: [{ capability: 'cap:messaging/v1', required: false }],
    permissions: {
      declare: [
        { key: '${p}.read', name: '查看报销台账', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'read' },
        { key: '${p}.write', name: '提交报销单', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'write' },
        { key: '${p}.approve', name: '审核批准/驳回报销', defaultRoles: ['owner', 'admin', 'manager'], riskLevel: 'critical' }
      ],
      request: ['im.message.send']
    },
    network: { allowedHosts: [], allowPrivateNetwork: false },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        { id: '${p}_nav', label: ${JSON.stringify(name)}, icon: 'stamp', route: '/custom/${pluginId}', order: 60 }
      ],
      exposeSlots: [],
      injectSlots: []
    },
    hooks: { expose: [], subscribe: [] },
    ai: {
      tools: [
        {
          name: 'summarize_expenses',
          description: '汇总各费用类目与待审核/已通过报销总额',
          riskLevel: 'read',
          requiredPermission: '${p}.read',
          inputSchema: { type: 'object', properties: {} }
        }
      ]
    }
  },

  async setup(ctx) {
    await ctx.db.exec(\`
      CREATE TABLE IF NOT EXISTS expenses (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'travel',
        amount NUMERIC NOT NULL DEFAULT 0,
        expense_date TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        applicant TEXT NOT NULL,
        reviewer TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    \`);

    const CAT = { travel: '差旅交通', meal: '团建餐饮', software: '软件订阅', office: '办公采购', other: '其他费用' };
    const ST = { pending: '待审核', approved: '已通过', rejected: '已驳回' };
    const TONE = { pending: 'warning', approved: 'success', rejected: 'danger' };

    ctx.actions.register('submit_expense', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.write');
      const title = String(payload.title || '').trim();
      if (!title) throw new Error('请填写报销事由');
      const amount = Number(payload.amount || 0);
      if (!(amount > 0)) throw new Error('报销金额需大于 0');
      const id = 'exp_' + crypto.randomUUID().slice(0, 8);
      await ctx.db.query(
        \`INSERT INTO expenses (id, title, category, amount, expense_date, notes, status, applicant)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7)\`,
        [id, title, String(payload.category || 'travel'), amount, String(payload.expenseDate || new Date().toISOString().slice(0, 10)), String(payload.notes || ''), principal.displayName || principal.username]
      );
      return { id, title, amount, status: 'pending' };
    });

    ctx.actions.register('decide_expense', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.approve');
      const id = String(payload.id || '');
      const status = payload.decision === 'rejected' ? 'rejected' : 'approved';
      await ctx.db.query('UPDATE expenses SET status = $2, reviewer = $3 WHERE id = $1', [id, status, principal.displayName || principal.username]);
      return { ok: true, id, status };
    });

    ctx.actions.register('render_page', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.read');
      const tab = String(payload.tab || 'all');
      const search = String(payload.search || '').trim().toLowerCase();
      const rows = await ctx.db.query('SELECT * FROM expenses ORDER BY created_at DESC LIMIT 100');
      const filtered = rows.filter((r) => {
        if (tab !== 'all' && r.status !== tab) return false;
        if (search && !String(r.title + ' ' + r.applicant + ' ' + r.notes).toLowerCase().includes(search)) return false;
        return true;
      });
      const canApprove = ctx.security.checkPermission(principal, '${p}.approve').allowed;
      const pendingTotal = rows.filter((r) => r.status === 'pending').reduce((s, r) => s + Number(r.amount || 0), 0);
      const approvedTotal = rows.filter((r) => r.status === 'approved').reduce((s, r) => s + Number(r.amount || 0), 0);

      return {
        schemaVersion: 'a2ui/page-v1',
        pluginId: ctx.pluginId,
        title: ${JSON.stringify(name)},
        subtitle: '透明的团队报销申请、分角色审核与费用统计台账',
        badge: '财务台账',
        stats: [
          { label: '报销总笔数', value: rows.length, tone: 'neutral' },
          { label: '待审核金额', value: '¥' + pendingTotal.toLocaleString(), tone: 'warning' },
          { label: '已批准总额', value: '¥' + approvedTotal.toLocaleString(), tone: 'success' }
        ],
        tabs: [
          { id: 'all', label: '全部', count: rows.length },
          { id: 'pending', label: '待审核', count: rows.filter((r) => r.status === 'pending').length },
          { id: 'approved', label: '已通过', count: rows.filter((r) => r.status === 'approved').length },
          { id: 'rejected', label: '已驳回', count: rows.filter((r) => r.status === 'rejected').length }
        ],
        activeTab: tab,
        searchable: true,
        searchPlaceholder: '搜索报销事由或申请人...',
        viewModes: ['list', 'table', 'kanban'],
        defaultViewMode: 'table',
        kanbanColumns: [
          { key: 'pending', label: '待审核', tone: 'warning' },
          { key: 'approved', label: '已通过', tone: 'success' },
          { key: 'rejected', label: '已驳回', tone: 'danger' }
        ],
        createForm: {
          title: '提交新报销申请',
          submitLabel: '提交报销',
          action: 'submit_expense',
          fields: [
            { name: 'title', label: '报销事由', type: 'text', required: true, placeholder: '例如：上海客户拜访高铁票' },
            {
              name: 'category',
              label: '费用类目',
              type: 'select',
              defaultValue: 'travel',
              options: Object.entries(CAT).map(([value, label]) => ({ value, label }))
            },
            { name: 'amount', label: '金额 (元)', type: 'number', required: true, placeholder: '380' },
            { name: 'expenseDate', label: '发生日期', type: 'date' },
            { name: 'notes', label: '发票说明/备注', type: 'textarea', placeholder: '附电子发票号或说明' }
          ]
        },
        items: filtered.map((r) => ({
          id: r.id,
          title: r.title,
          subtitle: '申请人：' + r.applicant + (r.expense_date ? ' · ' + r.expense_date : ''),
          description: r.notes || undefined,
          status: r.status,
          statusLabel: ST[r.status] || r.status,
          statusTone: TONE[r.status] || 'neutral',
          tags: [{ label: CAT[r.category] || r.category, tone: 'info' }],
          meta: [
            { label: '报销金额', value: '¥' + Number(r.amount || 0).toLocaleString() },
            ...(r.reviewer ? [{ label: '审核人', value: r.reviewer }] : [])
          ],
          actions: canApprove && r.status === 'pending'
            ? [
                { id: 'ok_' + r.id, label: '批准通过', action: 'decide_expense', payload: { id: r.id, decision: 'approved' }, style: 'primary' },
                { id: 'no_' + r.id, label: '驳回', action: 'decide_expense', payload: { id: r.id, decision: 'rejected' }, style: 'danger', confirmText: '确定驳回该报销单？' }
              ]
            : []
        })),
        emptyText: '暂无报销记录，点击「新建」发起第一笔费用报销'
      };
    });

    ctx.tools.register('summarize_expenses', async (_args, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.read');
      const rows = await ctx.db.query('SELECT * FROM expenses');
      return {
        totalCount: rows.length,
        totalAmount: rows.reduce((s, r) => s + Number(r.amount || 0), 0),
        pendingAmount: rows.filter((r) => r.status === 'pending').reduce((s, r) => s + Number(r.amount || 0), 0),
        approvedAmount: rows.filter((r) => r.status === 'approved').reduce((s, r) => s + Number(r.amount || 0), 0)
      };
    });
  },

  async exportData(ctx) {
    const expenses = await ctx.db.query('SELECT * FROM expenses ORDER BY created_at ASC');
    return { expenses };
  }
});
`;
  }

  if (bp.id === 'it-helpdesk') {
    return `// NebulaLoom Blueprint: IT Helpdesk & Service Tickets
module.exports = definePlugin({
  manifest: {
    id: ${JSON.stringify(pluginId)},
    name: ${JSON.stringify(name)},
    version: '1.0.0',
    description: ${JSON.stringify(description)},
    author: 'Plugin Studio',
    category: 'custom',
    runtime: 'sandbox-worker',
    pricing: { model: 'private', licenseCheck: 'none' },
    consumes: [{ capability: 'cap:messaging/v1', required: false }],
    permissions: {
      declare: [
        { key: '${p}.read', name: '查看工单', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'read' },
        { key: '${p}.write', name: '提交与处理工单', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'write' },
        { key: '${p}.delete', name: '删除工单', defaultRoles: ['owner', 'admin'], riskLevel: 'critical' }
      ],
      request: ['im.message.send']
    },
    network: { allowedHosts: [], allowPrivateNetwork: false },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        { id: '${p}_nav', label: ${JSON.stringify(name)}, icon: 'check-square', route: '/custom/${pluginId}', order: 60 }
      ],
      exposeSlots: [],
      injectSlots: []
    },
    hooks: { expose: [], subscribe: [] },
    ai: {
      tools: [
        {
          name: 'list_tickets',
          description: '查看当前 IT 工单列表与紧急故障统计',
          riskLevel: 'read',
          requiredPermission: '${p}.read',
          inputSchema: { type: 'object', properties: {} }
        }
      ]
    }
  },

  async setup(ctx) {
    await ctx.db.exec(\`
      CREATE TABLE IF NOT EXISTS tickets (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        priority TEXT NOT NULL DEFAULT 'P1',
        assignee TEXT NOT NULL DEFAULT '',
        channel_id TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open',
        reporter TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    \`);

    ctx.actions.register('create_ticket', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.write');
      const title = String(payload.title || '').trim();
      if (!title) throw new Error('请填写问题标题');
      const id = 'tkt_' + crypto.randomUUID().slice(0, 8);
      const priority = ['P0', 'P1', 'P2'].includes(String(payload.priority)) ? String(payload.priority) : 'P1';
      const channelId = String(payload.channelId || '').trim();
      await ctx.db.query(
        \`INSERT INTO tickets (id, title, priority, assignee, channel_id, description, status, reporter)
         VALUES ($1, $2, $3, $4, $5, $6, 'open', $7)\`,
        [id, title, priority, String(payload.assignee || ''), channelId, String(payload.description || ''), principal.displayName || principal.username]
      );
      if (channelId) {
        const messaging = ctx.capabilities.get('cap:messaging/v1');
        if (messaging && typeof messaging.sendInteractiveCard === 'function') {
          await messaging.sendInteractiveCard({
            channelId,
            card: {
              schemaVersion: 'a2ui/card-v1',
              title: '🛠️ 新 IT 工单 [' + priority + '] ' + title,
              subtitle: '提交人：' + (principal.displayName || principal.username),
              tone: priority === 'P0' ? 'danger' : 'warning',
              fields: [
                { label: '优先级', value: priority },
                { label: '指派处理人', value: String(payload.assignee || '待认领') }
              ],
              body: String(payload.description || '请相关同事尽快响应处理'),
              actions: [
                { id: 'take', label: '立即接单', action: 'transition_ticket', pluginId: ctx.pluginId, payload: { id, status: 'in_progress' }, style: 'primary' }
              ]
            }
          });
        }
      }
      return { id, title, priority, status: 'open' };
    });

    ctx.actions.register('transition_ticket', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.write');
      const id = String(payload.id || '');
      const status = String(payload.status || 'in_progress');
      await ctx.db.query('UPDATE tickets SET status = $2 WHERE id = $1', [id, status]);
      return { ok: true, id, status };
    });

    ctx.actions.register('render_page', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.read');
      const tab = String(payload.tab || 'all');
      const search = String(payload.search || '').trim().toLowerCase();
      const rows = await ctx.db.query('SELECT * FROM tickets ORDER BY created_at DESC LIMIT 100');
      const filtered = rows.filter((r) => {
        if (tab !== 'all' && r.status !== tab) return false;
        if (search && !String(r.title + ' ' + r.description + ' ' + r.reporter).toLowerCase().includes(search)) return false;
        return true;
      });
      return {
        schemaVersion: 'a2ui/page-v1',
        pluginId: ctx.pluginId,
        title: ${JSON.stringify(name)},
        subtitle: '内部 IT 报修、账号权限申请与故障排障流转中心',
        badge: '工单系统',
        stats: [
          { label: '待处理', value: rows.filter((r) => r.status === 'open').length, tone: 'warning' },
          { label: '处理中', value: rows.filter((r) => r.status === 'in_progress').length, tone: 'info' },
          { label: '已解决', value: rows.filter((r) => r.status === 'resolved').length, tone: 'success' },
          { label: 'P0 紧急', value: rows.filter((r) => r.priority === 'P0' && r.status !== 'resolved').length, tone: 'danger' }
        ],
        tabs: [
          { id: 'all', label: '全部', count: rows.length },
          { id: 'open', label: '待处理', count: rows.filter((r) => r.status === 'open').length },
          { id: 'in_progress', label: '处理中', count: rows.filter((r) => r.status === 'in_progress').length },
          { id: 'resolved', label: '已解决', count: rows.filter((r) => r.status === 'resolved').length }
        ],
        activeTab: tab,
        searchable: true,
        searchPlaceholder: '搜索故障描述或提报人...',
        viewModes: ['kanban', 'list', 'table'],
        defaultViewMode: 'kanban',
        kanbanColumns: [
          { key: 'open', label: '待处理', tone: 'warning' },
          { key: 'in_progress', label: '处理中', tone: 'info' },
          { key: 'resolved', label: '已解决', tone: 'success' }
        ],
        createForm: {
          title: '提交新工单',
          submitLabel: '提交工单',
          action: 'create_ticket',
          fields: [
            { name: 'title', label: '故障/需求标题', type: 'text', required: true, placeholder: '例如：会议室投影仪无法连接' },
            {
              name: 'priority',
              label: '紧急程度',
              type: 'select',
              defaultValue: 'P1',
              options: [
                { label: 'P0 紧急阻断', value: 'P0' },
                { label: 'P1 重要优先', value: 'P1' },
                { label: 'P2 常规支持', value: 'P2' }
              ]
            },
            { name: 'assignee', label: '指派工程师', type: 'user' },
            { name: 'channelId', label: '同步提醒群聊', type: 'channel' },
            { name: 'description', label: '现象与位置说明', type: 'textarea', placeholder: '请描述报错信息或设备位置' }
          ]
        },
        items: filtered.map((r) => ({
          id: r.id,
          title: r.title,
          subtitle: '提报人：' + r.reporter,
          description: r.description || undefined,
          status: r.status,
          statusLabel: r.status === 'resolved' ? '已解决' : r.status === 'in_progress' ? '处理中' : '待处理',
          statusTone: r.status === 'resolved' ? 'success' : r.status === 'in_progress' ? 'info' : 'warning',
          progress: r.status === 'resolved' ? 100 : r.status === 'in_progress' ? 55 : 10,
          tags: [{ label: r.priority, tone: r.priority === 'P0' ? 'danger' : r.priority === 'P1' ? 'warning' : 'neutral' }],
          meta: [{ label: '处理人', value: r.assignee || '待认领' }],
          actions: [
            ...(r.status === 'open' ? [{ id: 'start_' + r.id, label: '开始处理', action: 'transition_ticket', payload: { id: r.id, status: 'in_progress' }, style: 'primary' }] : []),
            ...(r.status !== 'resolved' ? [{ id: 'done_' + r.id, label: '标记解决', action: 'transition_ticket', payload: { id: r.id, status: 'resolved' }, style: 'secondary' }] : [])
          ]
        })),
        emptyText: '目前一切运行顺畅，点击「新建」提交报修或 IT 支持工单'
      };
    });

    ctx.tools.register('list_tickets', async (_args, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.read');
      const rows = await ctx.db.query('SELECT * FROM tickets ORDER BY created_at DESC LIMIT 50');
      return { total: rows.length, open: rows.filter((r) => r.status !== 'resolved').length, tickets: rows };
    });
  },

  async exportData(ctx) {
    const tickets = await ctx.db.query('SELECT * FROM tickets ORDER BY created_at ASC');
    return { tickets };
  }
});
`;
  }

  if (bp.id === 'asset-inventory') {
    return `// NebulaLoom Blueprint: Asset & Equipment Inventory
module.exports = definePlugin({
  manifest: {
    id: ${JSON.stringify(pluginId)},
    name: ${JSON.stringify(name)},
    version: '1.0.0',
    description: ${JSON.stringify(description)},
    author: 'Plugin Studio',
    category: 'custom',
    runtime: 'sandbox-worker',
    pricing: { model: 'private', licenseCheck: 'none' },
    consumes: [],
    permissions: {
      declare: [
        { key: '${p}.read', name: '查看资产列表', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'read' },
        { key: '${p}.write', name: '登记与借还资产', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'write' }
      ],
      request: []
    },
    network: { allowedHosts: [], allowPrivateNetwork: false },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        { id: '${p}_nav', label: ${JSON.stringify(name)}, icon: 'table-2', route: '/custom/${pluginId}', order: 60 }
      ],
      exposeSlots: [],
      injectSlots: []
    },
    hooks: { expose: [], subscribe: [] },
    ai: {
      tools: [
        {
          name: 'list_assets',
          description: '查询资产台账、在库与借出数量',
          riskLevel: 'read',
          requiredPermission: '${p}.read',
          inputSchema: { type: 'object', properties: {} }
        }
      ]
    }
  },

  async setup(ctx) {
    await ctx.db.exec(\`
      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY,
        asset_name TEXT NOT NULL,
        sku TEXT NOT NULL DEFAULT '',
        quantity INTEGER NOT NULL DEFAULT 1,
        holder TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'available',
        notes TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    \`);

    ctx.actions.register('add_asset', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.write');
      const assetName = String(payload.assetName || payload.title || '').trim();
      if (!assetName) throw new Error('请填写资产名称');
      const id = 'ast_' + crypto.randomUUID().slice(0, 8);
      const holder = String(payload.holder || '').trim();
      const status = holder ? 'checked_out' : 'available';
      await ctx.db.query(
        \`INSERT INTO assets (id, asset_name, sku, quantity, holder, status, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7)\`,
        [id, assetName, String(payload.sku || 'SN-' + id.slice(-4).toUpperCase()), Number(payload.quantity || 1) || 1, holder, status, String(payload.notes || '')]
      );
      return { id, assetName, status };
    });

    ctx.actions.register('toggle_checkout', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.write');
      const id = String(payload.id || '');
      const row = await ctx.db.queryOne('SELECT * FROM assets WHERE id = $1', [id]);
      if (!row) throw new Error('资产不存在');
      const nextStatus = row.status === 'available' ? 'checked_out' : 'available';
      const nextHolder = nextStatus === 'checked_out' ? (principal.displayName || principal.username) : '';
      await ctx.db.query('UPDATE assets SET status = $2, holder = $3 WHERE id = $1', [id, nextStatus, nextHolder]);
      return { ok: true, id, status: nextStatus, holder: nextHolder };
    });

    ctx.actions.register('render_page', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.read');
      const tab = String(payload.tab || 'all');
      const search = String(payload.search || '').trim().toLowerCase();
      const rows = await ctx.db.query('SELECT * FROM assets ORDER BY created_at DESC LIMIT 100');
      const filtered = rows.filter((r) => {
        if (tab !== 'all' && r.status !== tab) return false;
        if (search && !String(r.asset_name + ' ' + r.sku + ' ' + r.holder).toLowerCase().includes(search)) return false;
        return true;
      });
      return {
        schemaVersion: 'a2ui/page-v1',
        pluginId: ctx.pluginId,
        title: ${JSON.stringify(name)},
        subtitle: '资产编号登记、实时在库状态与一键领用/归还',
        badge: '资产台账',
        stats: [
          { label: '资产总数', value: rows.length, tone: 'neutral' },
          { label: '当前在库', value: rows.filter((r) => r.status === 'available').length, tone: 'success' },
          { label: '已借出/领用', value: rows.filter((r) => r.status === 'checked_out').length, tone: 'info' }
        ],
        tabs: [
          { id: 'all', label: '全部', count: rows.length },
          { id: 'available', label: '在库可借', count: rows.filter((r) => r.status === 'available').length },
          { id: 'checked_out', label: '已领用', count: rows.filter((r) => r.status === 'checked_out').length }
        ],
        activeTab: tab,
        searchable: true,
        searchPlaceholder: '搜索设备名称、资产编号或领用人...',
        viewModes: ['table', 'list', 'kanban'],
        defaultViewMode: 'table',
        kanbanColumns: [
          { key: 'available', label: '在库可借', tone: 'success' },
          { key: 'checked_out', label: '已领用', tone: 'info' }
        ],
        createForm: {
          title: '登记新资产',
          submitLabel: '入库保存',
          action: 'add_asset',
          fields: [
            { name: 'assetName', label: '设备/物资名称', type: 'text', required: true, placeholder: '例如：MacBook Pro 14 M4' },
            { name: 'sku', label: '资产编号', type: 'text', placeholder: 'IT-2026-001' },
            { name: 'quantity', label: '数量', type: 'number', defaultValue: '1' },
            { name: 'holder', label: '领用同事（留空则在库）', type: 'user' },
            { name: 'notes', label: '配置/存放位置', type: 'textarea' }
          ]
        },
        items: filtered.map((r) => ({
          id: r.id,
          title: r.asset_name,
          subtitle: '编号：' + r.sku,
          description: r.notes || undefined,
          status: r.status,
          statusLabel: r.status === 'available' ? '在库可借' : '已领用',
          statusTone: r.status === 'available' ? 'success' : 'info',
          meta: [
            { label: '数量', value: String(r.quantity) },
            { label: '当前保管人', value: r.holder || '仓库' }
          ],
          actions: [
            { id: 'tog_' + r.id, label: r.status === 'available' ? '我来领用' : '归还入库', action: 'toggle_checkout', payload: { id: r.id }, style: 'primary' }
          ]
        })),
        emptyText: '点击「新建」录入第一项固定资产或办公物资'
      };
    });

    ctx.tools.register('list_assets', async (_args, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.read');
      const rows = await ctx.db.query('SELECT * FROM assets ORDER BY created_at DESC LIMIT 50');
      return { total: rows.length, assets: rows };
    });
  },

  async exportData(ctx) {
    const assets = await ctx.db.query('SELECT * FROM assets ORDER BY created_at ASC');
    return { assets };
  }
});
`;
  }

  // Default: custom-blank
  return `// NebulaLoom Blueprint: Custom Business App Starter
module.exports = definePlugin({
  manifest: {
    id: ${JSON.stringify(pluginId)},
    name: ${JSON.stringify(name)},
    version: '1.0.0',
    description: ${JSON.stringify(description)},
    author: 'Plugin Studio',
    category: 'custom',
    runtime: 'sandbox-worker',
    pricing: { model: 'private', licenseCheck: 'none' },
    consumes: [{ capability: 'cap:messaging/v1', required: false }],
    permissions: {
      declare: [
        { key: '${p}.read', name: '查看业务记录', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'read' },
        { key: '${p}.write', name: '新增与修改记录', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'write' },
        { key: '${p}.delete', name: '删除记录', defaultRoles: ['owner', 'admin'], riskLevel: 'critical' }
      ],
      request: []
    },
    network: { allowedHosts: [], allowPrivateNetwork: false },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        { id: '${p}_nav', label: ${JSON.stringify(name)}, icon: 'sparkles', route: '/custom/${pluginId}', order: 60 }
      ],
      exposeSlots: [],
      injectSlots: []
    },
    hooks: { expose: [], subscribe: [] },
    ai: {
      tools: [
        {
          name: 'list_records',
          description: '列出当前插件中的业务记录',
          riskLevel: 'read',
          requiredPermission: '${p}.read',
          inputSchema: { type: 'object', properties: {} }
        }
      ]
    }
  },

  async setup(ctx) {
    await ctx.db.exec(\`
      CREATE TABLE IF NOT EXISTS records (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        details TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'open',
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    \`);

    ctx.actions.register('create_record', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.write');
      const title = String(payload.title || '').trim();
      if (!title) throw new Error('请填写标题');
      const id = 'rec_' + crypto.randomUUID().slice(0, 8);
      await ctx.db.query(
        'INSERT INTO records (id, title, details, status, created_by) VALUES ($1, $2, $3, $4, $5)',
        [id, title, String(payload.details || ''), 'open', principal.displayName || principal.username]
      );
      return { id, title, status: 'open' };
    });

    ctx.actions.register('toggle_done', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.write');
      const id = String(payload.id || '');
      const row = await ctx.db.queryOne('SELECT * FROM records WHERE id = $1', [id]);
      if (!row) throw new Error('记录不存在');
      const next = row.status === 'done' ? 'open' : 'done';
      await ctx.db.query('UPDATE records SET status = $2 WHERE id = $1', [id, next]);
      return { ok: true, id, status: next };
    });

    ctx.actions.register('render_page', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.read');
      const tab = String(payload.tab || 'all');
      const search = String(payload.search || '').trim().toLowerCase();
      const rows = await ctx.db.query('SELECT * FROM records ORDER BY created_at DESC LIMIT 100');
      const filtered = rows.filter((r) => {
        if (tab !== 'all' && r.status !== tab) return false;
        if (search && !String(r.title + ' ' + r.details).toLowerCase().includes(search)) return false;
        return true;
      });
      return {
        schemaVersion: 'a2ui/page-v1',
        pluginId: ctx.pluginId,
        title: ${JSON.stringify(name)},
        subtitle: ${JSON.stringify(description)},
        stats: [
          { label: '全部记录', value: rows.length, tone: 'neutral' },
          { label: '进行中', value: rows.filter((r) => r.status === 'open').length, tone: 'info' },
          { label: '已完成', value: rows.filter((r) => r.status === 'done').length, tone: 'success' }
        ],
        tabs: [
          { id: 'all', label: '全部', count: rows.length },
          { id: 'open', label: '进行中', count: rows.filter((r) => r.status === 'open').length },
          { id: 'done', label: '已完成', count: rows.filter((r) => r.status === 'done').length }
        ],
        activeTab: tab,
        searchable: true,
        searchPlaceholder: '搜索记录...',
        viewModes: ['list', 'table', 'kanban'],
        defaultViewMode: 'list',
        kanbanColumns: [
          { key: 'open', label: '进行中', tone: 'info' },
          { key: 'done', label: '已完成', tone: 'success' }
        ],
        createForm: {
          title: '新建记录',
          submitLabel: '保存',
          action: 'create_record',
          fields: [
            { name: 'title', label: '标题', type: 'text', required: true, placeholder: '输入事项标题' },
            { name: 'details', label: '详细内容', type: 'textarea', placeholder: '输入补充说明' }
          ]
        },
        items: filtered.map((r) => ({
          id: r.id,
          title: r.title,
          subtitle: '创建人：' + r.created_by,
          description: r.details || undefined,
          status: r.status,
          statusLabel: r.status === 'done' ? '已完成' : '进行中',
          statusTone: r.status === 'done' ? 'success' : 'info',
          actions: [
            { id: 'tog_' + r.id, label: r.status === 'done' ? '重新打开' : '标记完成', action: 'toggle_done', payload: { id: r.id }, style: 'primary' }
          ]
        })),
        emptyText: '点击右上角「新建」体验交互，或在左侧继续用中文告诉 AI 添加更多字段和功能'
      };
    });

    ctx.tools.register('list_records', async (_args, { principal }) => {
      ctx.security.assertPermission(principal, '${p}.read');
      const rows = await ctx.db.query('SELECT * FROM records ORDER BY created_at DESC LIMIT 50');
      return { total: rows.length, records: rows };
    });
  },

  async exportData(ctx) {
    const records = await ctx.db.query('SELECT * FROM records ORDER BY created_at ASC');
    return { records };
  }
});
`;
}

/**
 * Generates a live-environment reference cheat sheet injected into the Studio Agent
 * system prompt so generated plugins can directly read/coordinate with real plugins
 * installed on this local NebulaLoom instance.
 */
export function buildWorkspaceEnvironmentPromptContext(kernel: NebulaLoomKernel): string {
  const enabled = new Set(
    kernel
      .listPlugins()
      .filter((p) => p.status === 'enabled')
      .map((p) => p.manifest.id)
  );
  const lines: string[] = [
    '## 当前本机 NebulaLoom 已启用的真实插件与跨插件联动接口（可直接调用）',
    '用户可在「本机真实环境联调」与安装后直接读取以下真实数据（调用时务必用 try/catch 兜底以兼容隔离沙箱）：',
  ];
  if (enabled.has('official.tasks')) {
    lines.push("- `await ctx.actions.invoke('official.tasks', 'list_tasks', {}, principal)` -> `{ tasks: [{ id, title, status, priority, assigneeId, dueDate }] }`（需在 permissions.request 中申请 `'tasks.read'`）");
    lines.push("- `await ctx.actions.invoke('official.tasks', 'create_task', { title, description, priority }, principal)`（需申请 `'tasks.write'`）");
  }
  if (enabled.has('official.docs')) {
    lines.push("- `await ctx.actions.invoke('official.docs', 'list_documents', {}, principal)` -> `{ documents: [{ id, title, updatedAt, folderId }] }`（需申请 `'docs.read'`）");
    lines.push("- `await ctx.actions.invoke('official.docs', 'create_document', { title, content }, principal)`（需申请 `'docs.write'`）");
  }
  if (enabled.has('official.im')) {
    lines.push("- `await ctx.actions.invoke('official.im', 'list_channels', {}, principal)` -> `{ channels: [{ id, name, type }] }`（需申请 `'im.chat.read'`）");
    lines.push("- `const messaging = ctx.capabilities.get('cap:messaging/v1')` -> `await messaging.sendInteractiveCard({ channelId, card: { schemaVersion: 'a2ui/card-v1', title, subtitle, tone, fields: [{ label, value }], body, actions } })`（需申请 `'im.message.send'`）");
  }
  if (enabled.has('official.calendar')) {
    lines.push("- `await ctx.actions.invoke('official.calendar', 'list_events', {}, principal)` -> `{ events: [...] }`");
  }
  if (enabled.has('official.oa-approval')) {
    lines.push("- `await ctx.actions.invoke('official.oa-approval', 'list_requests', {}, principal)` -> `{ requests: [...] }`");
  }
  if (enabled.has('official.base')) {
    lines.push("- `await ctx.actions.invoke('official.base', 'list_bases', {}, principal)` -> `{ bases: [...] }`");
  }
  if (enabled.has('official.mail')) {
    lines.push("- `await ctx.actions.invoke('official.mail', 'list_messages', { folder: 'inbox' }, principal)`");
  }
  lines.push("- `const ai = ctx.capabilities.get('cap:ai-gateway/v1')` -> 若存在 `ai && typeof ai.complete === 'function'`，可调用 `await ai.complete({ prompt, system })` 获得本机大模型文本总结。");
  return lines.join('\n');
}
