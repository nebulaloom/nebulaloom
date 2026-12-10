# RFC-004: NebulaLoom Plugin Collaboration Protocol v2

> **Status**: Implemented (`v0.1.2`)
> **Packages**: `@nebulaloom/protocol` (MIT), `@nebulaloom/sdk` (MIT), `@nebulaloom/kernel`, `@nebulaloom/server`

## 1. 设计目标（Design Philosophy）

在 NebulaLoom 中，聊天、知识库、会议、待办、审批、日历、云盘、邮件、自动化流与第三方业务插件都是平等的微内核插件。为了让任意两个彼此不认识的插件能够**零硬编码、高安全、低心智负担**地联合工作，Protocol v2 抽象出 **5 个正交原语**：

1. **统一资源标识（Canonical Resource URI）**：万物皆有标准地址 `nl://<workspaceId>/<pluginId>/<entityType>/<entityId>`。
2. **跨插件双向关联图谱（Entity Link Graph · `ctx.links`）** + **统一对象预览卡片（`EntityPreview`）**：任何实体可互相关联并跨插件渲染摘要卡片与跳转链接。
3. **面向接口的标准能力契约（Capability SPI v1 + Multi-Provider Routing）**：按接口名调用能力而非硬编码插件 ID，支持同一能力多套引擎共存与优先级路由（如免费 WebRTC P2P 与商业 TyTalk / LiveKit 共存）。
4. **结构化领域事件总线（Durable Domain Events · `ctx.domainEvents`）**：持久化事件信封 + 精确/通配符（`docs.*`、`*`）跨插件异步订阅。
5. **持久化工作区定时调度器（Persistent Scheduler · `ctx.scheduler`）** + **跨插件 UI Intents（`manifest.ui.intents`）**：支持一次性延迟、固定间隔与 5 段 Cron 表达式（重启不丢），以及统一的右键/「发送到…」跨插件动作发现。

同时，所有 5 大原语均通过 **Worker-Thread JSON-RPC Bridge** 暴露给第三方/Plugin Studio 沙箱插件，并由内核强制执行 **`User ∩ Plugin` 权限交集**与 **`workspace_id` 严格租户隔离**。

---

## 2. 五大原语速查手册

### 2.1 Resource URI 与跨插件双向关联（`ctx.links` + `ctx.entities`）

```ts
import { buildResourceUri } from '@nebulaloom/protocol';

const meetingUri = buildResourceUri({
  workspaceId: principal.workspaceId,
  pluginId: 'official.rtc-p2p',
  entityType: 'meeting',
  entityId: meetingId,
});
const docUri = buildResourceUri({
  workspaceId: principal.workspaceId,
  pluginId: 'official.docs',
  entityType: 'document',
  entityId: docId,
});

// 建立关联（内核强制校验双方均属于当前 workspaceId 并写入审计链）
await ctx.links.link({
  fromUri: docUri,
  toUri: meetingUri,
  relation: 'minutes_of',
  label: '项目周会纪要',
  principal,
});

// 双向查询关联并自动附带各插件返回的统一预览卡片（自动遵守各插件 ACL！）
const linked = await ctx.links.listFor(meetingUri, principal, {
  direction: 'both',
  includePreviews: true,
});
```

标准关系动词（开放可扩展）：`related`、`references`、`generated_from`、`minutes_of`、`attachment_of`、`blocks`、`parent_of`、`triggered_by`、`reply_to`。

每个插件只需注册一行预览解析器，即可让全平台任何位置展示自己的精美摘要卡片：

```ts
ctx.entities.registerPreviewResolver('document', async (docId, { workspaceId, principal }) => {
  if (!ctx.security.checkPermission(principal, 'docs.read').allowed) return null;
  const doc = await loadDoc(workspaceId, docId);
  return doc ? { title: doc.title, badge: '协同文档', icon: '📘', route: `/docs?doc=${doc.id}` } : null;
});
```

### 2.2 标准能力契约与多实现路由（`Capability SPI v1`）

| Capability ID | 接口定义 | 典型实现插件 |
| --- | --- | --- |
| `cap:identity/v1` | `IdentityProviderContract` | 内置单人 / `official.auth-org` / SSO 插件 |
| `cap:directory/v1` | `DirectoryProviderContract` | `official.auth-org` |
| `cap:messaging/v1` | `MessagingCapabilityV1` | `official.im` |
| `cap:docs/v1` | `DocsCapabilityV1` | `official.docs` |
| `cap:tasks/v1` | `TasksCapabilityV1` | `official.tasks` |
| `cap:rtc/v1` | `RtcCapabilityV1` | `official.rtc-p2p`（免费）/ `official.rtc-tytalk` / `official.rtc-livekit` |
| `cap:calendar/v1` | `CalendarCapabilityV1` | `official.calendar`（规划中） |
| `cap:mail/v1` | `MailCapabilityV1` | `official.mail`（规划中） |
| `cap:notify/v1` | `NotificationCapabilityV1` | 统一通知中心（规划中） |
| `cap:storage/v1` | `BlobStorageService` | `local-fs` / S3 / MinIO / OSS / COS |

```ts
// 注册能力（支持 priority 优先级与 providerKey）
ctx.capabilities.register('cap:rtc/v1', myP2pEngine, { priority: 100, providerKey: 'webrtc-p2p' });

// 消费端（进程内与 Worker 沙箱插件通用！）
const doc = await ctx.capabilities.call(
  'cap:docs/v1',
  'createDocument',
  [{ workspaceId: principal.workspaceId, title: '会议纪要', contentMarkdown: '# 结论', authorId: principal.id }],
  principal
);

// 获取全部可用引擎（例如同时展示免费 P2P 和企业 SFU 供用户切换）
const allRtcEngines = ctx.capabilities.getAll('cap:rtc/v1');
```

### 2.3 结构化领域事件（`ctx.domainEvents`）

```ts
// 发射事件（持久化至 core_domain_events，并按 workspaceId 隔离广播）
await ctx.domainEvents.emit({
  type: 'rtc.meeting.ended',
  resourceUri: meetingUri,
  principal,
  data: { meetingId, durationSec: 1820, participants: ['u1', 'u2'] },
});

// 订阅精确事件或通配符（插件禁用时自动解绑）
ctx.domainEvents.on('rtc.meeting.*', async (ev) => {
  if (ev.type === 'rtc.meeting.ended') {
    // 例如自动生成会议纪要文档或汇总待办
  }
});
```

### 2.4 持久化工作区调度器（`ctx.scheduler`）

```ts
// 支持一次延迟（delayMs / runAt）、固定间隔（intervalMs）或 5 段 UTC Cron 表达式
await ctx.scheduler.schedule({
  jobKey: 'daily_digest',
  cron: '0 1 * * 1-5', // 工作日每天 UTC 01:00 (北京时间 09:00)
  payload: { channelId: 'chn_general' },
  handler: async (job) => {
    // 自动在 job.workspaceId 上下文中执行
  },
});
```

### 2.5 跨插件 UI Intents（`manifest.ui.intents`）与 REST API

插件在 `manifest.ui.intents` 声明可接收的实体类型（如 `['im.message', 'docs.document', 'mail.message']`），客户端通过 `GET /api/interop/intents?acceptsType=im.message` 自动发现并渲染「转为团队待办」「保存到知识库」等统一快捷入口。

配套 HTTP REST 端点（全部受认证与 `workspace_id` 严格隔离保护）：
- `GET /api/interop/capabilities` — 查看已注册能力与多引擎列表
- `GET /api/interop/intents?acceptsType=...` — 发现当前用户可用的跨插件 Intent
- `GET /api/interop/preview?uri=nl://...` — 解析任意 Resource URI 的统一摘要卡片
- `GET /api/interop/links?uri=nl://...&includePreviews=true` — 查询双向关联资源与预览卡片
- `POST /api/interop/links` / `DELETE /api/interop/links/:id` — 创建或解除资源关联
- `GET /api/interop/events?typePrefix=...&resourceUri=...` — 查询工作区领域事件流
- `GET /api/interop/jobs` — 查看当前工作区的持久化定时任务列表
