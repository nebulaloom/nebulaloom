# NebulaLoom 插件开发与分发指南 (Plugin Development Guide)

NebulaLoom 的插件 SDK（`@nebulaloom/sdk`）与协议包（`@nebulaloom/protocol`）均以 **MIT 开源协议** 发布——你可以自由开发开源插件、企业内部私有插件，或在中心平台发布商业收费插件。

---

## 1. 获取与安装插件的 3 种方式

1. **浏览器内 AI Plugin Studio（30 秒零代码）**：在 NebulaLoom 左侧进入「AI Harness / Studio」→ 切换至「Plugin Studio」，用自然语言描述业务（如「资产领用台账」「客户工单系统」），自动生成带独立数据库表、A2UI 界面与 AI 工具的插件并一键热安装。
2. **本地一键导入 `.js / .mjs` 插件包**：在「插件与安全中心 → 本地已装插件」点击 **「导入本地插件 (.js / .mjs)」**，内核自动完成静态安全扫描、沙箱加载、独立 PostgreSQL Schema 隔离并持久化生效。
3. **中心插件市场（NebulaLoom Hub）**：连接官方市场 `https://hub.nebulaloom.com` 或企业自建私有 Hub，支持 Ed25519 数字签名校验一键下载安装，以及离线 Ed25519 商业许可证验证。

---

## 2. 使用 CLI 脚手架开发插件

```bash
# 1. 初始化一个标准插件工程
npx @nebulaloom/cli plugin init ./my-asset-plugin \
  --id acme.asset-tracker \
  --name "固定资产台账"

# 2. 本地沙箱编译 + 静态安全扫描验证
npx @nebulaloom/cli plugin validate ./my-asset-plugin/plugin.js

# 3. 方式 A：直接在 WebUI「插件与安全中心」上传 ./my-asset-plugin/plugin.js 即可使用
# 4. 方式 B：发布到 NebulaLoom Hub（开源免费 / 组织私有 / 商业付费）
npx @nebulaloom/cli plugin publish ./my-asset-plugin/plugin.js \
  --hub https://hub.nebulaloom.com \
  --token "<你的开发者 API Token>" \
  --visibility public-free
```

---

## 3. 最小完整单文件插件示例（含独立库 + A2UI 页面 + AI 工具）

单文件沙箱插件直接运行于 NebulaLoom 沙箱环境，全局已注入 `definePlugin`，无需任何打包工具即可通过 WebUI 导入或发布至 Hub：

```js
module.exports = definePlugin({
  manifest: {
    id: 'acme.asset-tracker',
    name: '固定资产台账',
    version: '1.0.0',
    description: '团队设备领用、归还与维保登记插件',
    author: 'Acme Team',
    category: 'custom',
    runtime: 'sandbox-worker',
    pricing: { model: 'free', licenseCheck: 'none' },
    permissions: {
      declare: [
        {
          key: 'acme_asset.read',
          name: '查看固定资产',
          defaultRoles: ['owner', 'admin', 'manager', 'member'],
          riskLevel: 'read',
        },
        {
          key: 'acme_asset.write',
          name: '登记/修改资产',
          defaultRoles: ['owner', 'admin', 'manager'],
          riskLevel: 'write',
        },
      ],
      request: [],
    },
    network: { allowedHosts: [], allowPrivateNetwork: false },
    database: { isolatedSchema: true },
    ui: {
      navItems: [
        {
          id: 'acme_asset_nav',
          label: '固定资产',
          icon: 'sparkles',
          route: '/custom/acme.asset-tracker',
          requiredPermission: 'acme_asset.read',
          order: 65,
        },
      ],
      exposeSlots: [],
      injectSlots: [],
    },
    hooks: { expose: [], subscribe: [] },
    ai: {
      tools: [
        {
          name: 'list_assets',
          description: '列出当前组织的固定资产台账',
          riskLevel: 'read',
          requiredPermission: 'acme_asset.read',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
    },
  },

  async setup(ctx) {
    // 1. 内核已为本插件分配专属 PostgreSQL Schema，放心建表即可
    await ctx.db.exec(`
      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        owner_name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'in_use',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    // 2. 注册 A2UI 动态页面（NebulaLoom 客户端将自动原生渲染，无需写前端构建！）
    ctx.actions.register('get_page_schema', async (_payload, { principal }) => {
      ctx.security.assertPermission(principal, 'acme_asset.read');
      const rows = await ctx.db.query('SELECT * FROM assets ORDER BY created_at DESC LIMIT 100');
      return {
        page: {
          version: 'a2ui/page-v1',
          title: '固定资产台账',
          subtitle: '由 acme.asset-tracker 插件驱动',
          blocks: [
            {
              type: 'form',
              id: 'create_asset_form',
              title: '新增资产登记',
              submitLabel: '登记入库',
              action: 'create_asset',
              fields: [
                { key: 'name', label: '资产名称', type: 'text', required: true, placeholder: '如 MacBook Pro 16"' },
                { key: 'ownerName', label: '领用人', type: 'text', required: true, placeholder: '姓名' },
              ],
            },
            {
              type: 'table',
              id: 'assets_table',
              title: `资产列表 (${rows.length})`,
              columns: [
                { key: 'name', label: '资产名称' },
                { key: 'owner_name', label: '领用人' },
                { key: 'status', label: '状态' },
              ],
              rows,
            },
          ],
        },
      };
    });

    // 3. 注册业务 Action
    ctx.actions.register('create_asset', async (payload, { principal }) => {
      ctx.security.assertPermission(principal, 'acme_asset.write');
      const id = 'ast_' + Math.random().toString(36).slice(2, 10);
      await ctx.db.query(
        'INSERT INTO assets (id, name, owner_name) VALUES ($1, $2, $3)',
        [id, String(payload.name || '').trim(), String(payload.ownerName || principal.displayName)]
      );
      return { ok: true, id };
    });

    // 4. 注册 AI 工具（AI Harness 自动按当前用户权限发现并调用）
    ctx.tools.register('list_assets', async (_args, { principal }) => {
      ctx.security.assertPermission(principal, 'acme_asset.read');
      return ctx.db.query('SELECT id, name, owner_name, status FROM assets ORDER BY created_at DESC LIMIT 50');
    });
  },
});
```

---

## 4. 插件上下文核心能力（`PluginContext`）

- `ctx.db`：独立隔离的 PostgreSQL Schema，不可越权查询其他插件或内核表。
- `ctx.ephemeral`：带 TTL 的临时状态存储（单机走内存，HA 集群自动走共享 Redis），适合在线人数、心跳与短暂锁。
- `ctx.secrets`：AES-256-GCM 加密的插件专属密钥保险库。
- `ctx.network.fetch`：经过 SSRF 防火墙与 Manifest `allowedHosts` 白名单校验的安全出站请求。
- `ctx.capabilities`：消费或提供标准能力契约（如 `cap:messaging/v1` 发送群消息与交互卡片、`cap:storage/v1` 读写签名附件）。
- `ctx.events`：跨节点实时 WebSocket 推送（HA 集群自动通过 Redis Pub/Sub 广播）。

---

## 5. 安全基线与扫描规则

为了保护所有自部署组织的安全，内核与 Hub 在安装/发布前会强制运行静态安全扫描：
- 禁止调用 `child_process`、`fs`、`eval`、`new Function`、`process.env`、`require('net')` 等危险原语；
- 禁止访问内网保留 IP（`127.0.0.1`、`10.x`、`169.254.169.254` 等）或未在 `manifest.network.allowedHosts` 声明的域名；
- 所有外部动作必须通过 `ctx.security.assertPermission(principal, perm)` 鉴权，由内核强制执行 `User ∩ Plugin` 权限交集。

---

## 6. 命名空间归属、版本迁移与多源同步规范（RFC-005）

完整的版本兼容与插件治理约定详见 [RFC-005](./rfc/005-release-and-plugin-governance.md)：

- **命名空间硬规则**：`official.*` 仅保留给官方发布；第三方发布到 Hub 必须使用两段式 `<devHandle>.<slug>`（或企业私有 `org.<orgSlug>.<slug>` 绑定组织归属）。
- **核心兼容与依赖预检**：内核安装/升级/启用插件时会强制校验 `manifest.minCoreVersion`（SemVer 范围）与 `consumes[].required` 必选能力。
- **声明式数据库迁移**：在 `manifest.migrations` 中声明 `{ version, name, upSql }`，由内核在独立 Schema 内幂等按序执行并记录 `plugin_schema_migrations`。
- **原子升级与回滚**：插件升级前自动计算 `computePermissionDiff`，涉及新增权限/外网域名必须管理员显式确认；升级失败自动回滚到旧版快照，并支持一键手动回滚。
- **CLI 与锁文件同步**：支持 `nebulaloom plugin search / pull / install / export-lock / sync`，用 `nebulaloom-plugins.lock.json` 一键对齐测试服、生产服与团队开发环境。
