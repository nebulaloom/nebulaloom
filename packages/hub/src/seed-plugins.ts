export const SEED_ANNOUNCEMENTS_PLUGIN_SOURCE = `// NebulaLoom Hub Public Free Showcase Plugin: Enterprise Announcements
module.exports = definePlugin({
  manifest: {
    id: 'hub.announcements',
    name: '企业全员公告栏',
    version: '1.0.0',
    description: '发布公司重要公告与制度通知，自动向全员群发送置顶卡片，并支持 AI 助手查询最新公告。',
    author: 'NebulaLoom Hub Official',
    category: 'business',
    runtime: 'sandbox-worker',
    pricing: { model: 'free', licenseCheck: 'none', priceLabel: '免费开源' },
    consumes: [{ capability: 'cap:messaging/v1', required: false }],
    permissions: {
      declare: [
        { key: 'announcements.read', name: '查看企业公告', defaultRoles: ['owner', 'admin', 'manager', 'member', 'intern'], riskLevel: 'read' },
        { key: 'announcements.write', name: '发布企业公告', defaultRoles: ['owner', 'admin', 'manager'], riskLevel: 'write' }
      ],
      request: ['im.message.send']
    },
    network: { allowedHosts: [], allowPrivateNetwork: false },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        { id: 'hub_announcements_nav', label: '企业公告', icon: 'sparkles', route: '/custom/hub.announcements', order: 40 }
      ],
      exposeSlots: [],
      injectSlots: [
        { targetSlot: 'im.composer.tools', id: 'hub_ann_quick', label: '发全员公告', icon: 'sparkles', action: 'create_record', description: '发布一条全员公告卡片到当前群' }
      ]
    },
    ai: {
      tools: [
        {
          name: 'list_records',
          description: '查询公司最新发布的企业公告列表',
          riskLevel: 'read',
          requiredPermission: 'announcements.read',
          inputSchema: { type: 'object', properties: {} }
        }
      ]
    }
  },
  async setup(ctx) {
    await ctx.db.exec(\`
      CREATE TABLE IF NOT EXISTS records (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        details TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'published',
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    \`);

    ctx.actions.register('get_schema', async () => ({
      pluginId: ctx.pluginId,
      name: ctx.manifest.name,
      description: ctx.manifest.description,
    }));

    ctx.actions.register('list_records', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'announcements.read');
      const records = await ctx.db.query(
        'SELECT * FROM records WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 50',
        [principal.workspaceId]
      );
      return { records };
    });

    ctx.actions.register('create_record', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'announcements.write');
      const id = 'ann_' + crypto.randomUUID().slice(0, 8);
      const title = String(payload.title || '重要全员公告').trim();
      const details = String(payload.details || '');
      await ctx.db.query(
        'INSERT INTO records (id, workspace_id, title, details, created_by) VALUES ($1,$2,$3,$4,$5)',
        [id, principal.workspaceId, title, details, principal.id]
      );
      const messaging = ctx.capabilities.get('cap:messaging/v1');
      if (messaging && payload.channelId) {
        await messaging.sendInteractiveCard({
          channelId: String(payload.channelId),
          senderId: principal.id,
          card: {
            schemaVersion: 'a2ui/v1',
            cardId: 'card_' + id,
            sourcePluginId: ctx.pluginId,
            header: { title: '📢 企业公告：' + title, subtitle: '发布人：' + principal.displayName, badge: '置顶公告', tone: 'info' },
            blocks: [{ type: 'text', content: details || title }]
          }
        });
      }
      return { id, title, details };
    });

    ctx.actions.register('render_page', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'announcements.read');
      const q = String(payload.search || '').trim().toLowerCase();
      const rows = await ctx.db.query(
        'SELECT * FROM records WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 50',
        [principal.workspaceId]
      );
      const filtered = q
        ? rows.filter((r) => String(r.title).toLowerCase().includes(q) || String(r.details).toLowerCase().includes(q))
        : rows;
      const canWrite = ctx.security.checkPermission(principal, 'announcements.write').allowed;
      return {
        schemaVersion: 'a2ui/page-v1',
        pluginId: ctx.pluginId,
        title: '企业全员公告栏',
        subtitle: '来自 NebulaLoom Hub 的官方开源插件（由 A2UI Page 协议驱动），支持全员公告发布与群聊置顶通知。',
        badge: 'Hub Free · A2UI Page',
        stats: [
          { label: '已发布公告', value: rows.length, tone: 'info' },
          { label: '权限策略', value: canWrite ? '可发布' : '只读', tone: canWrite ? 'success' : 'neutral' }
        ],
        searchable: true,
        searchPlaceholder: '搜索公告标题或正文...',
        viewModes: ['list', 'table'],
        defaultViewMode: 'list',
        createForm: canWrite ? {
          title: '发布新企业公告',
          submitLabel: '发布公告',
          action: 'create_record',
          fields: [
            { name: 'title', label: '公告标题', type: 'text', required: true, placeholder: '如：2026 年 Q4 休假与值班安排通知' },
            { name: 'channelId', label: '同步群通知', type: 'channel', placeholder: '可选：同步置顶到群聊' },
            { name: 'details', label: '公告正文', type: 'textarea', placeholder: '输入完整公告正文...' }
          ]
        } : undefined,
        items: filtered.map((r) => ({
          id: r.id,
          title: '📢 ' + r.title,
          subtitle: '编号 ' + r.id,
          description: r.details || undefined,
          status: r.status,
          statusLabel: '已发布',
          statusTone: 'info'
        })),
        emptyText: '暂无企业公告，管理员可点击上方发布第一条全员公告。'
      };
    });

    ctx.tools.register('list_records', async (_args, { principal }) =>
      ctx.actions.invoke(ctx.pluginId, 'list_records', {}, principal)
    );
  },
  async exportData(ctx) {
    return { records: await ctx.db.query('SELECT * FROM records ORDER BY created_at ASC') };
  }
});
`;

export const SEED_OKR_PRO_PLUGIN_SOURCE = `// NebulaLoom Hub Commercial Plugin: OKR & Performance Pro (Ed25519 Offline Licensed)
module.exports = definePlugin({
  manifest: {
    id: 'hub.okr-pro',
    name: 'OKR 目标管理与绩效（商业版）',
    version: '1.0.0',
    description: '支持季度 OKR 目标拆解、关键结果进度追踪与群内周报卡片同步，支持内网离线 Ed25519 许可证验签。',
    author: 'NebulaLoom Hub Official',
    category: 'business',
    runtime: 'sandbox-worker',
    pricing: { model: 'commercial', licenseCheck: 'ed25519-offline', priceLabel: '¥199 / 年 · 企业离线授权' },
    consumes: [{ capability: 'cap:messaging/v1', required: false }],
    permissions: {
      declare: [
        { key: 'okr.read', name: '查看团队 OKR', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'read' },
        { key: 'okr.write', name: '创建与更新 OKR', defaultRoles: ['owner', 'admin', 'manager', 'member'], riskLevel: 'write' }
      ],
      request: ['im.message.send']
    },
    network: { allowedHosts: [], allowPrivateNetwork: false },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        { id: 'hub_okr_nav', label: 'OKR 目标', icon: 'sparkles', route: '/custom/hub.okr-pro', order: 45 }
      ],
      exposeSlots: [],
      injectSlots: []
    },
    ai: {
      tools: [
        {
          name: 'list_records',
          description: '查看当前工作区的季度 OKR 目标列表',
          riskLevel: 'read',
          requiredPermission: 'okr.read',
          inputSchema: { type: 'object', properties: {} }
        }
      ]
    }
  },
  async setup(ctx) {
    await ctx.db.exec(\`
      CREATE TABLE IF NOT EXISTS records (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        details TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'in_progress',
        created_by TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    \`);

    ctx.actions.register('get_schema', async () => ({
      pluginId: ctx.pluginId,
      name: ctx.manifest.name,
      description: ctx.manifest.description,
    }));

    ctx.actions.register('list_records', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'okr.read');
      const records = await ctx.db.query(
        'SELECT * FROM records WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 50',
        [principal.workspaceId]
      );
      return { records };
    });

    ctx.actions.register('create_record', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'okr.write');
      const id = 'okr_' + crypto.randomUUID().slice(0, 8);
      const title = String(payload.title || 'Q1 核心业务目标').trim();
      const details = String(payload.details || '');
      await ctx.db.query(
        'INSERT INTO records (id, workspace_id, title, details, created_by) VALUES ($1,$2,$3,$4,$5)',
        [id, principal.workspaceId, title, details, principal.id]
      );
      return { id, title, details };
    });

    ctx.actions.register('advance_okr', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'okr.write');
      const id = String(payload.id || '').trim();
      const status = String(payload.status || 'done');
      await ctx.db.query('UPDATE records SET status = $1 WHERE id = $2 AND workspace_id = $3', [status, id, principal.workspaceId]);
      return { id, status };
    });

    ctx.actions.register('render_page', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'okr.read');
      const tab = String(payload.tab || 'all');
      const rows = await ctx.db.query(
        'SELECT * FROM records WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 50',
        [principal.workspaceId]
      );
      const activeCount = rows.filter((r) => r.status !== 'done').length;
      const doneCount = rows.filter((r) => r.status === 'done').length;
      const filtered = rows.filter((r) => (tab === 'all' ? true : r.status === tab));
      const canWrite = ctx.security.checkPermission(principal, 'okr.write').allowed;
      return {
        schemaVersion: 'a2ui/page-v1',
        pluginId: ctx.pluginId,
        title: 'OKR 目标管理与绩效（商业版）',
        subtitle: '基于 Ed25519 离线商业授权与 A2UI Page 协议构建，支持季度目标追踪与完成率看板。',
        badge: 'Hub Commercial · Ed25519 Licensed',
        stats: [
          { label: '推进中 OKR', value: activeCount, tone: 'info' },
          { label: '已达成目标', value: doneCount, tone: 'success' },
          { label: '达成率', value: rows.length ? Math.round((doneCount / rows.length) * 100) + '%' : '0%', tone: 'warning' }
        ],
        tabs: [
          { id: 'all', label: '全部目标', count: rows.length },
          { id: 'in_progress', label: '推进中', count: activeCount },
          { id: 'done', label: '已达成', count: doneCount }
        ],
        activeTab: tab,
        searchable: true,
        viewModes: ['kanban', 'list'],
        defaultViewMode: 'kanban',
        kanbanColumns: [
          { key: 'in_progress', label: '推进中', tone: 'info' },
          { key: 'done', label: '已达成', tone: 'success' }
        ],
        createForm: canWrite ? {
          title: '新增季度 OKR 目标',
          submitLabel: '创建目标',
          action: 'create_record',
          fields: [
            { name: 'title', label: 'Objective 目标', type: 'text', required: true, placeholder: '如：Q4 客户留存率提升至 95%' },
            { name: 'details', label: 'Key Results 关键结果拆解', type: 'textarea', placeholder: 'KR1 / KR2 / KR3...' }
          ]
        } : undefined,
        items: filtered.map((r) => ({
          id: r.id,
          title: r.title,
          subtitle: r.id,
          description: r.details || undefined,
          status: r.status,
          statusLabel: r.status === 'done' ? '已达成' : '推进中',
          statusTone: r.status === 'done' ? 'success' : 'info',
          progress: r.status === 'done' ? 100 : 60,
          actions: canWrite ? [
            r.status === 'done'
              ? { id: 'reopen', label: '重新推进', action: 'advance_okr', payload: { id: r.id, status: 'in_progress' }, style: 'secondary' }
              : { id: 'done', label: '标记达成', action: 'advance_okr', payload: { id: r.id, status: 'done' }, style: 'primary' }
          ] : []
        })),
        emptyText: '暂无季度 OKR 目标，点击上方新增。'
      };
    });

    ctx.tools.register('list_records', async (_args, { principal }) =>
      ctx.actions.invoke(ctx.pluginId, 'list_records', {}, principal)
    );
  },
  async exportData(ctx) {
    return { records: await ctx.db.query('SELECT * FROM records ORDER BY created_at ASC') };
  }
});
`;
