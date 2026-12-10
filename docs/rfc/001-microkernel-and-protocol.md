# RFC-001: NebulaLoom 微内核协议与永不过时演进规范

## 1. 核心设计目标

NebulaLoom 的目标是构建一个 **AI 原生、安全优先、可无限演进的自部署组织操作系统（Organization OS）**：
- **一个组织只需一个客户端**：统一工作台承载该组织所需的全部业务工具（沟通、审批、文档、音视频、ERP、研发工具、AI 助手等）。
- **渐进式复杂度**：个人零配置即可免登录运行；安装账号与组织插件后，无缝升级为企业级多用户与细粒度权限平台。
- **永不过时（10+ 年演进能力）**：新业务可以新增插件，也可以无侵入地扩展已有插件，底层不绑死单一 UI 框架或编程语言。

---

## 2. 协议优先与递归可扩展模型

### 2.1 面向能力接口（Capability SPI）编程
内核与插件生态通过**版本化能力契约**解耦，而非硬编码依赖特定插件 ID：
- `cap:identity/v1` — 身份认证与会话签发
- `cap:directory/v1` — 用户、部门、群组、AI 数字员工组织图谱
- `cap:messaging/v1` — 单聊/群聊消息发送、交互卡片推送、会话查询
- `cap:rtc/v1` — 语音/视频会议室创建与信令控制（Tier-3 Sidecar）
- `cap:storage/v1` — 统一对象存储与签名访问

**替换保证**：只要新插件实现同一版本的 Capability 契约，组织可在不破坏上游业务插件的前提下平滑替换底层实现。

### 2.2 插件扩展插件（Plugin-to-Plugin Extensibility）
任何插件既是消费者，也可以成为被扩展的宿主：
1. **逻辑钩子管道（Hook Pipeline）**：插件通过 `ctx.hooks.emit(name, payload)` 暴露扩展点（如 `oa.approval.beforeApprove`），其他插件通过 `ctx.hooks.on(name, handler)` 无侵入介入审批校验、外部同步或通知。
2. **UI 扩展插槽（UI Slots）**：插件在界面中声明插槽（如 `im.composer.tools`、`im.header.actions`、`dashboard.widgets`），下游插件自动将入口或卡片注入对应位置。
3. **实体扩展（Entity Extensions）**：通过内核统一管理的 `entity_extensions`（强 Schema 校验 + 索引化 JSONB），行业插件可为 `user`、`group`、`approval` 等核心实体追加自定义字段，无需篡改原插件表结构。

### 2.3 双轨前端架构（防框架代际淘汰）
- **轨道 A：A2UI 声明式协议**（交互卡片、审批表单、数据看板）——通过标准 JSON Schema 描述，客户端原生渲染，天然跨 Web / Tauri 桌面 / 移动端 / AI 对话流。
- **轨道 B：沙箱化 Web 微应用**（白板、编辑器等重交互场景）——运行在独立 Origin 的 Sandboxed Iframe 中，通过版本化 `Host Bridge` 通信，与宿主框架完全解耦。

### 2.4 数据隔离与零锁定
- **双模 PostgreSQL**：个人单机模式内置 **PGlite（WASM PostgreSQL）** 做到零外部依赖启动；企业生产模式无缝切换外部 PostgreSQL 集群，SQL 方言 100% 一致。
- **每插件独立 Schema**：内核为每个插件创建独立命名空间 `plugin_<id>`，并要求插件声明数据导出接口（`exportData`），彻底消除数据锁定。
