<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/logo-wordmark-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/logo-wordmark-light.svg" />
  <img alt="NebulaLoom — 模块化自部署组织操作系统" src="./docs/assets/logo-wordmark-light.svg" width="440" />
</picture>

<br />

**AI 原生、安全优先、可无限演进的自部署组织操作系统**

*一个组织只需一个客户端，承载全部所需业务工具；新业务随时新增或扩展插件，永远不会过时。*

[English](./README.md) | **简体中文** | [官方网站](https://nebulaloom.com) | [在线体验](https://test.nebulaloom.com) | [插件市场 Hub](https://hub.nebulaloom.com) | [客户端指南](./docs/CLIENTS.md) | [自部署指南](./docs/SELF_HOSTING.md) | [商业授权](./COMMERCIAL-LICENSE.md)

</div>

---

## 核心特性

NebulaLoom 是一个面向个人与企业的源码开放微内核协同与业务底座：

- **零配置起步，无痛扩容至企业高可用**：单机部署一条命令开箱即用（内置 PGlite + `local-fs` 磁盘直存附件）；启用 `official.auth-org` 插件瞬间升级为多账号组织与动态 RBAC 权限矩阵；人数增长时仅通过 `.env` 即可无痛切换至 **PostgreSQL 16 + Redis 7（事件总线 + 共享在线态）+ S3/MinIO/OSS/COS 对象存储**。
- **永不过时的递归可扩展架构**：面向版本化能力契约（`cap:messaging/v1`、`cap:identity/v1`、`cap:tasks/v1`、`cap:docs/v1`、`cap:rtc/v1`、`cap:integrations/v1`、`cap:storage/v1`）编程，支持 **插件扩展插件**（Hook 管道、UI 扩展插槽、A2UI 交互卡片 `a2ui/v1`、**通用 A2UI 动态页面引擎 `a2ui/page-v1`**、Entity Extension 实体字段扩展）、WebUI 一键导入本地 `.js/.mjs` 插件、跨插件 ACL 全局检索（`Cmd+K`）与零数据锁定导出。
- **内置国际化（English / 简体中文）与多套外观主题**：自动识别浏览器语言，支持一键无刷新切换中英文界面与多种明暗主题。
- **开箱即用的官方协同插件套件**：
  - `official.auth-org`：账号认证、部门树与动态 RBAC 权限矩阵；
  - `official.im`：1 对 1 单聊/群聊、通讯录、图片灯箱、Range 206 音视频播放、语音录制、PDF 在线预览、引用回复、表情回应、消息撤回、`@提醒`、交互卡片与扩展插槽；
  - `official.oa-approval`：行政审批（群内一键审批 + Hook 规则扩展 + AI 高危动作拦截）；
  - `official.tasks`：协同待办与 Kanban 看板（100% 由 `a2ui/page-v1` 驱动，支持群聊一键派单与双向卡片同步）；
  - `official.docs`：多格式协同知识库（文档即目录多级树与拖拽重组、富文本与 **Word `.docx` 双向导入导出**、**Univer Sheets 在线 Excel `.xlsx/.csv` 真公式引擎**、**PDF 原生阅读与页码批注**、WebSocket 实时多人在线协同、不可变历史版本一键回滚）；
  - `official.rtc-p2p`：**零外部依赖、零服务费的 WebRTC P2P 直连音视频与屏幕共享**（复用本机实时信令总线、Perfect Negotiation 抗冲突协商、支持 1v1 与 8 人内小型团队直连、内置公网 STUN 与可选加密自建 TURN、自带 NAT 探测，并与 TyTalk 通过 `cap:rtc/v1` 一键切换共存）；
  - `official.rtc-tytalk`：原生对接 TyTalk 实时音视频引擎的在线会议室（默认静音头像宫格、按需视频/1080p 屏幕共享大屏、创建者结束 + 全员离会自动结束、右下角小窗悬浮）；
  - `official.integrations`：开放自定义群机器人（`/api/webhooks/in/:token` + HMAC-SHA256 验签 + 推送 A2UI 卡片）与出站事件签名 Webhook 引擎（内置 SSRF 防火墙与投递日志）。
  - `official.openclaw`：原生 **OpenClaw 频道与对话机器人桥接**（提供 `/ws/openclaw` 长连接流 + `/api/openclaw/v1/*` 协议及开箱即用的 [OpenClaw Channel 插件](./extensions/openclaw-channel-nebulaloom/)，支持单聊 OpenClaw 机器人与拉入任意群聊协同，详见 [接入指南](./docs/OPENCLAW_CHANNEL.md)）。
  - `official.automation`：**可编程自动化与自定义业务/数据处理中枢**（支持定时 Cron、跨插件领域事件、HMAC Webhook `/api/automation/hooks/:token` 与手动/AI 触发，内置安全 `node:vm` 自定义 JS 脚本沙箱与持久化状态 KV、AI 智能节点、SSRF 防护 HTTP、人工确认门禁、6 套官方模板与自然语言一键生成）。
- **七层纵深安全与企业高可用底座**：默认仅绑定 `127.0.0.1`、User ∩ Plugin 权限交集、出站 SSRF 防火墙、每插件独立 PostgreSQL Schema 与真 DB Role 隔离、`worker_threads` 独立线程沙箱与看门狗强杀、Redis 多节点实时事件总线、AES-256-GCM Secret Vault、Ed25519 插件签名与离线商业 License 验签、AI 高危动作人工确认拦截、SHA-256 哈希链防篡改审计与 Safe Mode 安全模式。
- **内置 AI Harness & Plugin Studio + 中心开发者平台 Hub**：模型中立（DeepSeek V4 Pro / Flash、OpenAI 兼容、Anthropic、Ollama、内置演示模式），自动发现所有已授权插件工具，并支持在沙箱中用自然语言生成输出 `a2ui/page-v1` 完整界面的新插件、一键热安装或发布至独立部署的 Central Hub 开源/私有/商业市场。

---

## 快速启动

```bash
# 1. 安装依赖（Node.js >= 22, pnpm >= 9）
pnpm install

# 2. 构建 17 个工作区包与统一 Web 客户端
pnpm build

# 3. 运行 24 个安全、多团队隔离与全链路集成测试套件（66+ 项测试）
pnpm test

# 4. 启动本地组织服务器（默认绑定 127.0.0.1:3100，内置 PGlite 零外部依赖）
pnpm start

# 5. （可选）另开终端启动中心开发者平台与插件市场 Hub（http://127.0.0.1:3200）
pnpm run hub
```

## 生产容器化部署（Docker Compose）

```bash
# Lite 单机版（默认：内置 PGlite + local-fs 磁盘附件，1 分钟部署）
cp .env.example .env
docker compose up -d --build

# 企业高可用 HA 版（PostgreSQL 16 + Redis 7 + MinIO/S3 对象存储）
# 取消 .env 中 HA 配置段注释后执行：
docker compose --profile ha up -d --build
```

完整部署与 Nginx/Caddy HTTPS 配置见 [自部署与扩容指南](./docs/SELF_HOSTING.md)，插件开发与本地上传/Hub 分发见 [插件开发指南](./docs/PLUGIN_DEVELOPMENT.md)。

## 全平台桌面与移动客户端（macOS / Windows / Linux / Android / iOS / PWA）

前往 **[GitHub Releases](https://github.com/nebulaloom/nebulaloom/releases)** 直接下载各平台原生客户端，一个客户端即可连接并切换任意自部署 NebulaLoom 组织服务器：

- **桌面端（Tauri v2）**：macOS Apple Silicon & Intel（`.dmg`）、Windows x64（`.exe` / `.msi`）、Linux x64（`.deb` / `.AppImage`）— 见 [apps/desktop/README.md](./apps/desktop/README.md)；
- **移动端（Capacitor 7 + PWA）**：可直接安装的签名 Android `.apk`、iOS `.ipa` / 模拟器包，并支持手机浏览器一键添加到主屏幕 PWA — 见 [apps/mobile/README.md](./apps/mobile/README.md)；
- 完整下载、服务器连接、Apple 公证配置与本地编译说明见 **[docs/CLIENTS.md](./docs/CLIENTS.md)**。

> **macOS 首次安装提示**：开源社区版 `.dmg` 尚未进行 Apple 公证，浏览器下载安装后若提示「“NebulaLoom”已损坏，无法打开」，请先将 `NebulaLoom.app` 拖入「应用程序」文件夹，再在终端执行 `xattr -dr com.apple.quarantine /Applications/NebulaLoom.app`（详见 [docs/CLIENTS.md](./docs/CLIENTS.md)）。

---

## 架构文档（RFC）

- [RFC-001: 微内核协议与永不过时演进规范](./docs/rfc/001-microkernel-and-protocol.md)
- [RFC-002: 七层纵深安全架构规范](./docs/rfc/002-security-baseline.md)
- [RFC-003: 中心开发者平台、私有源联邦与商业授权规范](./docs/rfc/003-hub-and-commercial-license.md)
- [RFC-004: 插件协同底层协议 v2（Resource URI、双向关联图、领域事件、持久化调度与多实现能力路由）](./docs/rfc/004-plugin-collaboration-protocol-v2.md)

---

## 授权协议（双许可）

NebulaLoom 全部源码公开托管于 GitHub，采用 **双许可模式**（详见 [LICENSE](./LICENSE) 与 [COMMERCIAL-LICENSE.md](./COMMERCIAL-LICENSE.md)）：

- **个人自部署、学习研究、公益/科研非商用**：在 **PolyForm Noncommercial License 1.0.0** 下**完全免费**；
- **插件开发 SDK（`packages/sdk`、`packages/protocol`）**：采用 **MIT 协议**，欢迎全球开发者自由开发开源或商业插件；
- **企业商用 / 生产部署 / SaaS 运营 / OEM 白标**：**需联系作者获取付费商业授权**（邮箱：`stephen@orangelab.cn`）。
