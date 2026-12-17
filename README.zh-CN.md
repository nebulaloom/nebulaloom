<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-wordmark-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-wordmark-light.svg" />
  <img alt="NebulaLoom — 模块化自部署组织操作系统" src="./docs/assets/logo-wordmark-light.svg" width="420" />
</picture>

<br />

**AI 原生、安全优先、可无限演进的自部署组织操作系统**

*一个客户端承载聊天、音视频、知识库、待办、审批、AI 机器人与自动化流程 — 新业务随时以插件扩展，永不过时。*

<p>
  <a href="https://github.com/nebulaloom/nebulaloom/releases"><img alt="最新版本" src="https://img.shields.io/badge/release-v2.4.0-4F46E5?style=flat-square" /></a>
  <a href="https://app.nebulaloom.com"><img alt="官方云端" src="https://img.shields.io/badge/%E5%AE%98%E6%96%B9%E4%BA%91%E7%AB%AF-app.nebulaloom.com-059669?style=flat-square" /></a>
  <a href="./docs/CLIENTS.md"><img alt="支持平台" src="https://img.shields.io/badge/%E5%85%A8%E5%B9%B3%E5%8F%B0-macOS%20%7C%20Win%20%7C%20Linux%20%7C%20Android%20%7C%20iOS%20%7C%20PWA-0284C7?style=flat-square" /></a>
  <a href="./LICENSE"><img alt="授权协议" src="https://img.shields.io/badge/%E6%8E%88%E6%9D%83-PolyForm_NC_%2B_MIT_SDK-7C3AED?style=flat-square" /></a>
</p>

[English](./README.md) · **简体中文** · [官方网站](https://nebulaloom.com) · [官方云站](https://app.nebulaloom.com) · [插件市场 Hub](https://hub.nebulaloom.com) · [客户端指南](./docs/CLIENTS.md) · [自部署指南](./docs/SELF_HOSTING.md) · [商业授权](./COMMERCIAL-LICENSE.md)

</div>

---

## 什么是 NebulaLoom？

不再在聊天软件、会议工具、文档库、待办看板、审批系统与自动化平台之间来回切换 —— **NebulaLoom** 将全部协同与业务能力收拢进**一个可私有部署的微内核客户端**，所有功能皆为可热插拔的标准插件。

- **一个客户端覆盖全平台** — 提供 macOS / Windows / Linux 桌面端、Android / iOS 移动端及 Web/PWA，支持多组织节点一键切换、多站点实时未读提醒、15 地区语言与多套明暗主题。
- **v2.x 跨站项目空间与 AI 项目经理** — 无需把外部客户或合作伙伴拉进公司组织，扫码/发链接先预览再确认加入，一站聚合项目群聊、明确授权文档、待办、会议与受限边界的 AI 项目经理（支持人工授权建单与周期跟进），成员退项或项目归档时权限原子收回。
- **v2.1–2.4 个人身份可迁移、自部署运维中心与企业治理** — 双向控制权证明关联多站账号与离线 Ed25519 恢复包（离职或原站停服后仍可验签重连好友，零企业数据外泄），内置 Lite/HA 安装向导、隔离非破坏性恢复演练、合规审计 CSV 导出、离线商业授权与 MIT 标准插件 SDK 工程导出。
- **开箱即用 14 大官方插件** — 内置群聊/单聊、**零费用 WebRTC P2P 音视频**、TyTalk 高清会议、多格式知识库（Word/Excel/PDF + 模板库）、多维表格、**团队日历**、**智能会议纪要**、**独立邮箱（IMAP/SMTP）**、看板待办、行政审批、**可编程自动化**及 **OpenClaw 机器人桥接**。
- **零配置起步 → 企业高可用** — 本地一条命令免外部依赖启动（内置 PGlite），团队扩容时无需改代码，仅切换 `.env` 即可升级至 PostgreSQL 16 + Redis 7 + S3/MinIO。
- **AI 原生与七层纵深安全** — 内置多模型 AI 网关（DeepSeek / OpenAI / Anthropic / Ollama）、自然语言插件工坊与企业级安全沙箱隔离。

---

## 微内核全景架构

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-zh-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/architecture-zh-light.svg" />
  <img alt="NebulaLoom 微内核全景架构图" src="./docs/assets/architecture-zh-light.svg" width="100%" />
</picture>
</div>

---

## 官方插件套件一览

NebulaLoom 的所有业务能力都基于开源 **MIT 协议插件 SDK（`@nebulaloom/sdk`）** 构建。团队可以按需启停、在 WebUI 一键导入本地 `.mjs` 插件，或从中心市场 Hub 安装扩展：

| 分类 | 插件 ID | 核心功能 | 主要亮点 |
| :--- | :--- | :--- | :--- |
| **即时沟通** | `official.im` | 单聊与团队群聊 | 富媒体预览（图片灯箱、Range 206 音视频、语音录制、PDF 在线看）、引用回复、`@提醒`、A2UI 交互卡片 |
| **音视频通话** | `official.rtc-p2p` | **零费用 WebRTC P2P 直连** | 无需任何付费流媒体服务，复用内置实时信令，支持 1v1 与 8 人内直连通话及屏幕共享 |
| **音视频会议** | `official.rtc-tytalk` | TyTalk 高清在线会议 | 默认静音头像宫格、按需视频与 1080p 屏幕共享大屏、悬浮小窗，与 P2P 通过 `cap:rtc/v1` 共存切换 |
| **知识沉淀** | `official.docs` | 多格式协同知识库 | 文档即目录多级树、6 套模板库、**Word (`.docx`)**、**Univer Excel (`.xlsx`/`.csv`)**、**PDF** 批注、跨插件关联面板、实时协同与版本回滚 |
| **多维表格** | `official.base` | 多维数据表与收集表单 | 表格 / 看板 / 甘特时间线 / 表单四视图、安全公式字段自动计算、4 套业务模板、AI 数据洞察、一键转待办/约日程/发群卡片（`cap:base/v1`） |
| **日程预约** | `official.calendar` | 团队日历与闲忙探测 | 月/日程视图、多人共同空闲时段探测、一键绑定音视频会议、议程文档与会议纪要、群聊 A2UI RSVP 邀请卡与 `.ics` 导出（`cap:calendar/v1`） |
| **会议纪要** | `official.minutes` | 智能会议纪要 | 实时语音听写与发言人逐字稿时间轴、AI 自动提炼摘要/决议/风险、行动项一键批量派发待办、沉淀知识库文档与分享群聊（`cap:minutes/v1`） |
| **邮件协同** | `official.mail` | 独立邮件客户端与组织邮箱 | 加密外部 IMAP/SMTP（含 SSRF 防护）+ 零配置组织内邮、AI 辅助写信与摘要、邮件一键转待办/归档知识库/转日程/分享到群聊（`cap:mail/v1`） |
| **任务协同** | `official.tasks` | 协同待办与 Kanban 看板 | 原生看板 / 列表双视图、子任务清单、一键同步截止日到团队日历、群内一键派单与双向卡片同步（`cap:tasks/v1`） |
| **流程审批** | `official.oa-approval` | 行政与业务审批 | 群内实时审批卡片、支持 Hook 规则扩展与 AI 高危动作人工确认拦截 |
| **业务自动化** | `official.automation` | 可编程自动化中枢 | Cron 定时、跨插件领域事件、HMAC Webhook、隔离 `node:vm` JS 脚本沙箱与持久化 KV、AI 节点、人工确认门禁、6 套模板与一句话 AI 生成 |
| **AI 机器人** | `official.openclaw` | OpenClaw 频道与机器人桥接 | 提供 `/ws/openclaw` 长连接与 [OpenClaw Channel 插件](./extensions/openclaw-channel-nebulaloom/)，支持单聊与拉入群聊 |
| **外部集成** | `official.integrations` | 群机器人与签名 Webhook | 自定义入站群机器人（`/api/webhooks/in/:token` + HMAC-SHA256）与带 SSRF 防火墙的出站事件 Webhook |
| **组织治理** | `official.auth-org` | 账号、部门树与动态 RBAC | 多用户组织架构、细粒度角色权限矩阵与公开体验沙箱隔离 |

---

## 插件如何协同与自动化

插件之间互不耦合源码，统一通过 **插件协同协议 v2（`RFC-004`）** 进行跨模块联动，并可由 **`official.automation`** 自由编排自定义业务与数据处理流水线：

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/plugin-interop-zh-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/plugin-interop-zh-light.svg" />
  <img alt="NebulaLoom 插件协同协议 v2 与自动化流转图" src="./docs/assets/plugin-interop-zh-light.svg" width="100%" />
</picture>
</div>

- **统一寻址与关系图谱**：任意实体通过 `nl://plugin/type/id` 统一引用，支持双向 `ctx.links` 关联、悬浮卡片预览与跨插件权限感知的 `Cmd+K` 全局检索。
- **安全自定义数据处理**：在 `official.automation` 内置隔离 `node:vm` 沙箱（1500ms 硬超时、持久化状态 KV、SSRF 防护）中编写自定义 ETL/业务逻辑，或用自然语言一键生成流程。
- **人机协同 A2UI 闭环**：自动化流程或 AI 助手遇到敏感动作时自动暂停并向群聊推送 A2UI 确认卡片，成员点击批准后自动恢复后续步骤。

---

## 快速启动与平滑扩容

个人评估无需安装任何数据库，企业生产部署仅需切换 `.env` 环境变量即可完成架构升级：

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/deployment-scale-zh-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/deployment-scale-zh-light.svg" />
  <img alt="NebulaLoom 从零配置单机到企业高可用演进图" src="./docs/assets/deployment-scale-zh-light.svg" width="100%" />
</picture>
</div>

### 方式一 · 官方多组织云端开箱即用（免安装）

- **官方云工作台**：[https://app.nebulaloom.com](https://app.nebulaloom.com)（支持 Google / GitHub / 邮箱 10 秒建组织，持久化可用）
- **官方插件市场 Hub**：[https://hub.nebulaloom.com](https://hub.nebulaloom.com)

### 方式二 · Docker Compose 一键自部署（推荐）

```bash
# Lite 单机版（默认内置 PGlite + local-fs 磁盘附件，约 1 分钟上线）
cp .env.example .env
docker compose up -d --build

# 企业高可用 HA 版（PostgreSQL 16 + Redis 7 + MinIO / S3 对象存储）
# 取消 .env 中 HA 配置段注释后执行：
docker compose --profile ha up -d --build
```

可通过 `GET /api/health` 查看实时健康状态、版本、数据库/总线/存储驱动与已启用插件列表。Nginx / Caddy HTTPS 反向代理配置详见 [自部署与扩容指南](./docs/SELF_HOSTING.md)。

### 方式三 · 本地源码运行（`Node.js >= 22`，`pnpm >= 9`）

```bash
pnpm install        # 安装工作区依赖
pnpm build          # 构建核心包、14 个官方插件与统一 Web 客户端
pnpm test           # 运行 71 个安全、跨站项目、身份迁移、AI PM 与企业治理测试套件（214+ 项测试）
pnpm start          # 启动组织服务器（http://127.0.0.1:3100，内置 PGlite）
pnpm run hub        # （可选）启动中心开发者平台与插件市场 Hub（http://127.0.0.1:3200）
```

---

## 全平台桌面与移动客户端

前往 **[GitHub Releases](https://github.com/nebulaloom/nebulaloom/releases)** 直接下载各平台原生客户端（支持应用内自动检测更新与多服务器自由切换）：

| 平台 | 运行时底座 | 安装包格式 | 详细说明 |
| :--- | :--- | :--- | :--- |
| **macOS**（Apple Silicon / Intel） | Tauri v2 | `.dmg` | [apps/desktop/README.md](./apps/desktop/README.md) |
| **Windows x64** | Tauri v2 | `.exe` / `.msi` | [apps/desktop/README.md](./apps/desktop/README.md) |
| **Linux x64** | Tauri v2 | `.deb` / `.AppImage` | [apps/desktop/README.md](./apps/desktop/README.md) |
| **Android** | Capacitor 7 | [Google Play](https://play.google.com/store/apps/details?id=com.nebulaloom.mobile)（待上架） · 签名 `.apk` 已可下载（支持应用内更新） | [apps/mobile/README.md](./apps/mobile/README.md) |
| **iOS & PWA** | Capacitor 7 / Web | `.ipa` / 模拟器包 / 浏览器 PWA | [docs/CLIENTS.md](./docs/CLIENTS.md) |

<details>
<summary><strong>macOS 首次安装提示（开源社区未公证版本）</strong></summary>

开源社区版 `.dmg` 尚未进行 Apple 公证。浏览器下载安装后若提示「“NebulaLoom”已损坏，无法打开」，请先将 `NebulaLoom.app` 拖入「应用程序」文件夹，再在终端执行：

```bash
xattr -dr com.apple.quarantine /Applications/NebulaLoom.app
```

完整的客户端编译与 Apple 公证配置详见 [docs/CLIENTS.md](./docs/CLIENTS.md)。

</details>

---

## 安全防线、代码结构与深入文档

<details>
<summary><strong>七层纵深安全架构摘要</strong></summary>

1. **网络与访问边界** — 默认仅绑定 `127.0.0.1`，支持组织隔离与公开体验沙箱权限边界。
2. **双层权限交集（`User ∩ Plugin`）** — 任何插件接口与 AI 工具调用均同时受用户 RBAC 角色与插件 Manifest 权限范围双重约束。
3. **出站 SSRF 防火墙** — 统一拦截 Webhook、插件外连及自动化 HTTP 节点访问内网 IP、环回地址与云元数据地址。
4. **数据库与进程隔离** — 每插件独立 PostgreSQL Schema 与真 DB Role 隔离，并支持 `worker_threads` 独立线程沙箱与看门狗强杀。
5. **密钥与供应链安全** — AES-256-GCM Secret Vault、Ed25519 插件签名验签、安装前静态安全扫描与离线商业 License 校验。
6. **AI 高危动作人工确认** — 敏感操作自动挂起并通过群聊 A2UI 卡片由人工二次确认。
7. **防篡改审计与安全模式** — SHA-256 哈希链审计日志、插件隔离检疫与 Safe Mode 安全启动。

</details>

<details>
<summary><strong>Monorepo 目录结构（21 个工作区包 + OpenClaw 扩展）</strong></summary>

```text
packages/       # 核心平台底座（8 个包）
  protocol/       @nebulaloom/protocol (MIT) — Manifest、能力契约 SPI、协议 v2、A2UI 与搜索契约
  sdk/            @nebulaloom/sdk (MIT)      — 插件开发 SDK（definePlugin、强类型 PluginContext）
  security/       @nebulaloom/security       — 权限引擎、SSRF 防火墙、密钥库、Ed25519、哈希审计链
  kernel/         @nebulaloom/kernel         — 微内核（IoC、PGlite/Postgres 隔离、Worker 沙箱、Redis 总线）
  harness/        @nebulaloom/harness        — 模型中立 AI Harness、人工确认与自然语言插件工坊
  hub/            @nebulaloom/hub            — 中心开发者平台与公有/私有/商业插件市场
  cli/            @nebulaloom/cli            — 开发者 CLI（插件初始化 / 校验 / 发布）
  server/         @nebulaloom/server         — Hono HTTP + WebSocket 网关与 Webhook 入口

plugins/        # 官方办公与协同插件（10 个插件）
  auth-org/       多账号认证、部门树与动态 RBAC
  im/             单聊/群聊、富媒体消息、引用回复、A2UI 卡片与扩展插槽
  oa-approval/    行政审批与 Hook 规则扩展管道
  tasks/          协同待办与 Kanban 看板（A2UI 动态页面驱动）
  docs/           多格式协同知识库（文档目录树、Word .docx、Univer Excel .xlsx、PDF）
  rtc-p2p/        零外部依赖免费 WebRTC P2P 音视频与屏幕共享
  rtc-tytalk/     TyTalk 实时高清音视频与屏幕共享会议室
  integrations/   自定义入站群机器人与 HMAC-SHA256 出站事件 Webhook
  openclaw/       原生 OpenClaw 频道与对话机器人桥接
  automation/     定时、领域事件、Webhook、JS 沙箱 + 持久化 KV 与 AI 自动化流程

apps/           # 统一全平台客户端（3 个端）
  web/            React 19 + Tailwind v4 + 移动端适配 + 多节点切换 + PWA
  desktop/        Tauri v2 原生桌面端（macOS / Windows / Linux）
  mobile/         Capacitor 7 原生移动端（Android APK / iOS IPA）

extensions/
  openclaw-channel-nebulaloom/   开箱即用的 OpenClaw Channel 插件
```

</details>

### 开发与架构文档（RFC）

- **实践指南**：[自部署与高可用扩容](./docs/SELF_HOSTING.md) · [插件开发指南](./docs/PLUGIN_DEVELOPMENT.md) · [全平台客户端指南](./docs/CLIENTS.md) · [OpenClaw 机器人接入](./docs/OPENCLAW_CHANNEL.md)
- **RFC-001**：[微内核协议与永不过时演进规范](./docs/rfc/001-microkernel-and-protocol.md)
- **RFC-002**：[七层纵深安全架构规范](./docs/rfc/002-security-baseline.md)
- **RFC-003**：[中心开发者平台、私有源联邦与商业授权规范](./docs/rfc/003-hub-and-commercial-license.md)
- **RFC-004**：[插件协同底层协议 v2（Resource URI、双向关联图、领域事件、持久化调度与多实现能力路由）](./docs/rfc/004-plugin-collaboration-protocol-v2.md)
- **RFC-005**：[核心/客户端升级兼容规范、插件命名空间治理、原子升级回滚与多源同步（Lockfile）](./docs/rfc/005-release-and-plugin-governance.md)

---

## 授权协议（双许可）

NebulaLoom 全部源码公开托管于 GitHub，采用 **双许可模式**（详见 [LICENSE](./LICENSE) 与 [COMMERCIAL-LICENSE.md](./COMMERCIAL-LICENSE.md)）：

| 使用场景 | 适用协议 | 说明 |
| :--- | :--- | :--- |
| **个人自部署、学习研究、公益/科研非商用** | PolyForm Noncommercial 1.0.0 | **完全免费**自部署、使用与二次学习 |
| **插件开发 SDK（`packages/sdk`、`packages/protocol`）** | **MIT 协议** | 自由开发开源或商业插件，零协议负担 |
| **企业商用 / 生产部署 / SaaS / OEM 白标** | 商业授权 | 需付费授权，请联系作者：`contact@nebulascale.ai` |

官方云与应用运营主体：ORANGE LABS INFORMATION TECHNOLOGY HONGKONG LIMITED · [技术支持](https://nebulaloom.com/support/#zh) · [账号删除](https://nebulaloom.com/delete-account/#zh)
