# NebulaLoom Changelog

All notable user-facing changes for Desktop (macOS / Windows / Linux), Mobile (Android / iOS), and Web releases are documented here.
The release pipeline (`scripts/generate-updater-manifest.mjs`) automatically extracts the matching version section into `latest.json`, `mobile-latest.json`, and GitHub Release notes so every in-app update prompt shows clear release highlights.

## [v2.10.3] - 2026-12-18

- **会议与通话**：使用统一的 TyTalk 官方 SDK，切换网络后优先恢复原有通话，保留麦克风静音状态。会中可以查看网络中断提示并主动重连。
- **屏幕共享**：支持桌面和 Android 的独立共享音轨。系统未提供声音或伴音被占用时，保留画面并提示当前未共享声音，停止共享不会误停已有的伴音。
- **音视频状态**：修复远端画面重新出现时的订阅状态、撤销发布权限后的采集清理，以及离会等待网络响应的问题。
- **移动端**：修复旧版 Android WebView 的登录、选服布局和配色，完善 iOS 场景启动与登录回跳。原生客户端首次启动默认英文，保留已选语言；设置中可查看隐私政策和申请删除账号。
- **更新渠道**：直装 APK 继续支持局域网、原生后台服务和校验更新。Google Play 构建独立使用 HTTPS 与 Firebase 唤醒，由商店更新；请沿用原安装渠道。旧客户端无需强制升级。

## [v2.10.2] - 2026-12-17

- **通话与会议防打扰**：正在通话或开会时，新来电不抢占当前会话。主叫会看到忙线提示，被叫可以在消息中心查看未接来电。群呼仍会通知空闲成员。
- **重拨与断线恢复**：修复接听和心跳交错时可能误挂断的问题，避免旧通话的结束消息关闭新通话，改进会议卡片和结束消息的失败重试。
- **音频体验**：优化弱网下的语音缓冲和就近接入，改进音频统计，区分缺少采样和实测零丢包。建议通话双方均更新客户端或刷新网页版。

## [v2.10.1] - 2026-12-15

- 桌面端与移动端 Google / GitHub 第三方登录自动回跳客户端修复（[auth-oauth-mail.ts](packages/server/src/auth-oauth-mail.ts)、[native-oauth.ts](apps/web/src/lib/native-oauth.ts)、[AuthGate.tsx](apps/web/src/views/AuthGate.tsx)、[App.tsx](apps/web/src/App.tsx)）：彻底解决桌面 App 与移动 App 首次连接官方云或自建站时，点击 Google / GitHub 登录跳入系统浏览器完成后停留在网页端、无法回到客户端的问题；网页端 OAuth 流程与现有 Google / GitHub 回调地址配置保持 100% 兼容无需改动。
  - **全平台原生回跳与置顶激活**：桌面端（[lib.rs](apps/desktop/src-tauri/src/lib.rs)、[macos_screen_capture.m](apps/desktop/src-tauri/src/macos_screen_capture.m)）新增 RFC 8252 `127.0.0.1` 临时环回回调接收器（严格 `Host` / 精确源 CORS + PNA 校验）与 macOS / Windows / Linux 窗口自动激活置顶；Android（[AndroidManifest.xml](apps/mobile/android/app/src/main/AndroidManifest.xml)、[MobileAuthPlugin.java](apps/mobile/android/app/src/main/java/com/nebulaloom/mobile/MobileAuthPlugin.java)、[MainActivity.java](apps/mobile/android/app/src/main/java/com/nebulaloom/mobile/MainActivity.java)）与 iOS（[AppDelegate.swift](apps/mobile/ios/App/App/AppDelegate.swift)、[Info.plist](apps/mobile/ios/App/App/Info.plist)）新增 `nebulaloom://oauth/callback` 深链与 `ASWebAuthenticationSession` 原生桥接及冷热启动回调持久化缓存。
  - **PKCE 原子单次换票与跨副本安全加固**（[vault.ts](packages/security/src/vault.ts)、[db.ts](packages/kernel/src/db.ts)）：引入 `core_oauth_native_handoffs` 状态机（`pending -> processing -> ready -> consumed`）、每尝试隔离 CSRF Cookie、严格 nonce-CSP 过渡页、延迟至 PKCE 原子 `DELETE ... RETURNING` 验票成功后再签发会话（杜绝孤儿账号/会话）、原子 `Vault.getOrCreateSecret` / `NEBULALOOM_OAUTH_SECRET` Fail-Closed 根密钥与三态换票结果恢复；同时提供浏览器过渡页一键复制一次性登录码的人工兜底入口，并开放 `Access-Control-Expose-Headers: Retry-After` 供原生 WebView 准确执行限流退避。

## [v2.10.0] - 2026-12-14

- 9 大核心办公插件深度功能与体验打磨（[ImView.tsx](apps/web/src/views/ImView.tsx)、[TasksView.tsx](apps/web/src/views/TasksView.tsx)、[CalendarView.tsx](apps/web/src/views/CalendarView.tsx)、[OaView.tsx](apps/web/src/views/OaView.tsx)、[BaseView.tsx](apps/web/src/views/BaseView.tsx)、[DocsView.tsx](apps/web/src/views/DocsView.tsx)、[MailView.tsx](apps/web/src/views/MailView.tsx)、[MinutesView.tsx](apps/web/src/views/MinutesView.tsx)、[HomeDashboardView.tsx](apps/web/src/views/HomeDashboardView.tsx)）：
  - **即时通讯（IM）**：新增 `Cmd/Ctrl+F` 频道内消息搜索抽屉（支持跳定位、自动排除已撤回消息）、群公告消息置顶与会话置顶、未读/@我筛选、群聊改名（群主/管理员鉴权）及移动端操作收纳；全面加固单聊私密边界（禁止管理员越权读取成员单聊，被移出成员即刻失效）。
  - **待办任务与团队日历**：任务详情抽屉新增全字段内联编辑、子任务删除与协作评论流；日历新增 0px 精准对齐 7 日周视图、日程编辑/取消、全天事件与会前提醒。
  - **OA 审批与私有附件隔离**：重构动态请假/报销表单与中英文本地化类型标签，新增申请人撤回能力（与审批决策共用 `WHERE status = 'pending'` 原子条件锁零竞态）；存储内核新增 `core_storage_blobs.access_scope = 'private'` 私有隔离机制，OA 附件严格校验真实归属与工作空间并升级为私有存储，同工作空间非审批人无签名直读返回 403，授权审批人按短时 HMAC 签名安全访问。
  - **多维表、知识库、企业邮箱、会议纪要与工作台**：多维表补齐记录侧滑编辑抽屉、字段编辑删除、多条件排序/筛选、RFC-4180 CSV 导入及防公式注入安全导出（全面覆盖表头与单元格 ASCII/Unicode 负号及控制字符）；知识库新增 `/` 10 类块级斜杠菜单（兼容中文 IME）、纯文本安全版本 Diff、文档收藏筛选与快切防乱序竞态保护；企业邮箱全面切换至零 `dangerouslySetInnerHTML` 的 React AST 清洗渲染，默认拦截远程追踪图片（按单封独立授权且严格 `no-referrer`），补齐回复全部/转发/标为未读/彻底删除与显式群聊分享隐私提示；会议纪要新增章节时间轴与内联编辑；工作台新增今日日程卡片、`⌘K` 快捷检索入口并补齐 `/base` 深链路由。
- 官网 1080p 亚像素局部聚光放大演示视频与交互式章节播放器（[scripts/render-zoom-demo.py](scripts/render-zoom-demo.py)、[scripts/generate-portal-media.mjs](scripts/generate-portal-media.mjs)、[portal/index.html](portal/index.html)、[portal/i18n-packs.js](portal/i18n-packs.js)）：全新打造 64 位浮点仿射亚像素局部缩放渲染引擎（由 2× Retina 原图驱动，零抖动平滑推镜 + 柔边聚光暗幕 + 像素级同步高光框 + 透明标注胶囊），完成 8 大展示语种 × 6 大核心业务场景的真实 DOM 焦点校准与 15 语种同步 `.vtt` 字幕；官网播放器新增同步 `timeline.json` 的 6 章节高亮直跳条与 `prefers-reduced-motion` 自动适配，桌面与 375px 窄屏均 0px 溢出。

## [v2.9.2] - 2026-12-14

- 组织目录与项目/任务指派修复（[plugins/auth-org/src/index.ts](plugins/auth-org/src/index.ts)、[TasksView.tsx](apps/web/src/views/TasksView.tsx)）：补齐 `official.auth-org:list_users` 工作空间目录查询动作（严格隔离工作空间、默认过滤停用成员、剥离敏感字段），彻底打通 `/projects` 添加本团队同事、`/tasks` 新建与详情页随时指派负责人及 `/calendar` 成员拉取。
- 首用引导、登出稳定与自发通知静音（[AuthGate.tsx](apps/web/src/views/AuthGate.tsx)、[App.tsx](apps/web/src/App.tsx)、[api.ts](apps/web/src/api.ts)、[OrgView.tsx](apps/web/src/views/OrgView.tsx)、[WorkspaceSwitcherModal.tsx](apps/web/src/components/WorkspaceSwitcherModal.tsx)）：Day 0 管理员初始化新增「团队 / 组织名称」输入；组织成员增删停用及打开团队切换器时实时刷新成员计数；主动退出登录同步置位登出保护窗口、重置地址栏与上次用户名，消除并发 401 误弹「登录已过期」；本人操作不再推高右上角未读铃铛；Toast 移至非遮挡右下角。
- 数据主权导出、跨站联邦诊断与项目分享优化（[EnterpriseGovernancePanel.tsx](apps/web/src/components/EnterpriseGovernancePanel.tsx)、[federation-connect.ts](packages/server/src/federation-connect.ts)、[OrgFederationPanel.tsx](apps/web/src/components/OrgFederationPanel.tsx)、[ProjectsView.tsx](apps/web/src/views/ProjectsView.tsx)、[project-spaces.ts](packages/server/src/project-spaces.ts)）：核心业务 JSON 与合规审计 CSV 改为鉴权 Blob 下载（不再劫持 SPA 页面），并在 `/org` 与 `/settings` 增加统一「数据备份与导出」直达入口；跨站一键握手改为先验通对端再开启本地联邦且透出完整 SSRF 诊断文案、补齐三态状态徽标与组织二维码；自建站项目分享弹窗始终展示完整可点击 URL、未启用联邦插件时明确提醒，移动端 375px 子标签 0px 溢出且群聊预览完整展示卡片摘要。
- OA 审批体验与多实例自托管打磨（[OaView.tsx](apps/web/src/views/OaView.tsx)、[CalendarView.tsx](apps/web/src/views/CalendarView.tsx)、[OpenClawView.tsx](apps/web/src/views/OpenClawView.tsx)、[PluginsAndSecurityView.tsx](apps/web/src/views/PluginsAndSecurityView.tsx)、[scripts/install-selfhost.sh](scripts/install-selfhost.sh)）：OA 审批移除内部演示文案与硬编码默认金额、增加通知群聊选择并按审批权限隐藏普通成员的自批按钮；清理日历英文关联键名、补齐 OpenClaw 字段标签并修复 849px 中屏插件页标题挤压；`install-selfhost.sh` 新增 `--name` 且同机多实例自动避让 `nebulaloom-lite` 容器名冲突。

## [v2.9.1] - 2026-12-14

- 零源码多架构公开分发与独立可验证安装器（[.github/workflows/release-docker.yml](.github/workflows/release-docker.yml)、[scripts/install.sh](scripts/install.sh)、[scripts/install-selfhost.sh](scripts/install-selfhost.sh)、[.dockerignore](.dockerignore)、[Dockerfile](Dockerfile)）：新增原生 `linux/amd64` + `linux/arm64` 多架构 GHCR 公开镜像发行流水线（不可变 Git Tag/Commit 强绑定、推送前镜像卫生与非 root/密码恢复 CLI 审计、真实容器 `--force-recreate` 持久化及离线包契约冒烟、双架构 Manifest Digest 精确断言与匿名公开拉取门禁）；新增无需克隆源码的独立引导脚本 `install.sh`（严格唯一 SHA-256 校验、防路径穿越/软链检测、包内 `VERSION` 校验、`--bundle` 强制摘要校验与退出清理）并加固 `install-selfhost.sh` 已有安装防覆盖保护与结构化 `/api/ready` 校验。
- 诚实自部署文档与官网一页式指南（[docs/SELF_HOSTING.md](docs/SELF_HOSTING.md)、[portal/self-host/index.html](portal/self-host/index.html)、[portal/index.html](portal/index.html)、[portal/i18n-packs.js](portal/i18n-packs.js)、[deploy/cloud-ha/portal.conf](deploy/cloud-ha/portal.conf)）：重写自部署文档与官网全 8 套语言包，移除过时的源码克隆、`--profile ha` 与“1 分钟 / 无痛扩容”夸大表述；上线 `/self-host/` 双语一页式指南（在线可验证安装、严格离线内网包、拆分在线/离线升级回滚、Caddy HTTPS、无障碍 Tab 导航及 360px 窄屏适配）与 `text/plain` 可审阅 `/install.sh`，清晰披露 Lite 单机边界、企业 HA 运维分工与 `PolyForm-Noncommercial-1.0.0` 许可边界。
- Cloud-HA 灾备一致性备份与 PostgreSQL 角色隔离恢复修复（[packages/kernel/src/db-backend.ts](packages/kernel/src/db-backend.ts)、[deploy/cloud-ha/scripts/backup-cloud.sh](deploy/cloud-ha/scripts/backup-cloud.sh)）：在实机隔离恢复演练中发现并根治了 `NEBULALOOM_PG_ROLE_ISOLATION=true` 下 `pg_restore --no-owner` 恢复后插件表属主不匹配导致无法启动的隐患（启动阶段幂等自动归还插件 Schema 内表/序列/视图属主）；升级 `backup-cloud.sh`（`flock` 防并发、原子写入、严格 `tar` 退出码校验、可选短暂暂停一致性 PG+SeaweedFS 快照、严格 `rclone` 异地检查与按批计数保留），完成 HK 隔离端到端恢复验证（PG16 + SeaweedFS S3 + 隔离应用 15 插件全绿 + 真实 S3 附件 SHA-256 一致 + Vault 4/4 解密通过）。
- 首次使用与跨组织邀请体验打磨（[ProjectsView.tsx](apps/web/src/views/ProjectsView.tsx)、[scripts/sync-client-version.mjs](scripts/sync-client-version.mjs)）：项目邀请弹窗清晰区分本组织同事（管理员一键跳转成员页）、外部/自建站扫码免注册与新协作者链接注册三条路径；项目 AI 标签明确区分免 API Key 内置规则引擎与自定义大模型深度问答能力；重写版本同步脚本严格边界正则确保跨版本同步与文件扩展名 100% 幂等无损。

## [v2.9.0] - 2026-12-14

- 自部署 Lite 单机一键安装与维护窗口冷备回滚（[deploy/lite/docker-compose.yml](deploy/lite/docker-compose.yml)、[scripts/install-selfhost.sh](scripts/install-selfhost.sh)、[scripts/upgrade-selfhost.sh](scripts/upgrade-selfhost.sh)）：正式交付面向单机团队/个人自托管的 Lite 一键安装器（默认多账号 `team` 模式、零遥测、默认开启 Worker Threads 沙箱、宿主机默认 `127.0.0.1` 绑定、拒绝 `:latest`、支持严格断网 `--offline-tar`）；升级器先停服再对 `data/` 冷备并做 `tar -tzf` 与 SHA-256 校验，升级异常时确认停止故障容器、字节级还原冷备、核验恢复哈希一致并兼容回退 `v2.8.1` 等旧版健康探针，按 `upgraded / rollback_verified / rollback_failed / manual_recovery_required` 诚实落盘回执。
- 真实就绪探针、默认 Worker 隔离与插件安全退出（[app.ts](packages/server/src/app.ts)、[storage.ts](packages/kernel/src/storage.ts)、[kernel.ts](packages/kernel/src/kernel.ts)、[db.ts](packages/kernel/src/db.ts)）：新增 `/api/live` 与 `/api/ready`（实测数据库连接、存储目录真实写读删 `rw_verified`、必需核心插件与多用户认证提供者，任一异常返回 503）；Worker Threads 沙箱改为 CLI 默认开启并统一贯穿安装、重启恢复、升级与回滚全生命周期；新增 `DELETE /api/plugins/:id` 安全卸载（官方插件禁止卸载，第三方插件默认停止运行、清理注册/状态/定时任务确保重启不复活且保留业务 Schema；显式二次 `?purgeData=true` 需经 `core_plugin_schemas` 原子唯一归属核验）；插件停用或卸载后通过单连接只读 `REPEATABLE READ` 一致性快照分页导出业务表并如实报告 `tableStats/truncated`。
- 数据主权导出与全路径私聊隐私边界（[enterprise-governance.ts](packages/server/src/enterprise-governance.ts)、[EnterpriseGovernancePanel.tsx](apps/web/src/components/EnterpriseGovernancePanel.tsx)）：新增 `GET /api/enterprise/data/export` 工作空间核心业务数据导出，即便商业授权过期或离线也永不锁死核心办公与核心业务数据导出；全路径统一排除成员 1 对 1 私密单聊正文及关联元数据（`message_reads`、`channel_user_prefs`），表探测或计数异常直接返回 500 绝不静默伪装空数据，并在返回体与 UI 中诚实列明 `coverage.included / failed / truncated / excluded`。
- 单用户因果首用引导闭环与诚实跨组织指标（[HomeDashboardView.tsx](apps/web/src/views/HomeDashboardView.tsx)、[ProjectsView.tsx](apps/web/src/views/ProjectsView.tsx)）：`/api/onboarding/first-value-loop` 升级为严格按用户+项目+提案时间因果与真实 `verified_at` 复算，工作台引导条按缺失步骤直达新建项目弹窗或项目 AI 标签并按 `workspaceId:userId` 隔离隐藏；北极星指标 `crossOrgMetrics7d` 联合项目资源、AI 提案与群聊消息，要求 7 天内同一非示例项目存在双方不同域名人类真实协作，工作空间与站点级统计分离且无数据时诚实显示「尚无足够数据」。
- **已知边界说明（Lite-Only 诚实披露）**：
  1. 一键安装与冷备升级脚本当前仅正式支持 **Lite 单机版**（PGlite + 本地文件系统）；HA 集群请独立参考 `deploy/cloud-ha/docker-compose.yml`，TLS/反向代理与公网防火墙由部署方配置。
  2. 已在单台 Linux Docker 环境完成真实 Lite 安装、重启持久化、`v2.8.1` 故障回滚及升级实测，尚未完成三台全新云主机重复交付或完全断网物理机实测。
  3. 升级回滚仅覆盖单机维护窗口内的 `data/` 冷备，不支持零停机升级或 PITR/异地容灾，部署方需另行妥善备份 `.env` 与密钥材料。
  4. 核心业务 JSON 导出不含成员私密单聊、会话密钥与二进制附件（Lite 附件随 `data/blobs` 冷备），暂不承诺 JSON 一键整站无损还原。
  5. 10 分钟引导闭环已完成真实 Chromium 端到端验证，尚未开展 10 名外部新人独立盲测，亦不对外宣称具体激活率。
  6. Worker Threads 沙箱用于插件故障隔离与资源治理，不等价于独立操作系统容器或虚拟机级安全边界。

## [v2.8.1] - 2026-12-14

- AI 项目经理执行一致性与零窗口原子围栏（[project-ai-pm-executor.ts](packages/server/src/project-ai-pm-executor.ts)）：引入逐项持久化账本 `core_project_ai_proposal_items` 与 `executing / partial / failed` 状态机，审批抢占时持久化不可变执行计划与 `execution_epoch` 租约；新增 `/resume` 断点恢复与 `/approve` 共享同一执行/逐项实时授权/精确核验引擎；在任务插件隔离 Schema 内实现基于 PostgreSQL 实时壁钟 `clock_timestamp()` 与单调代际 `task_fence_epochs` 的单语句原子写入围栏，彻底消除失租/锁等待跨期重复写入。
- AI 补偿安全加固与大工作区精确回查：任务表新增 `version` 乐观计数与单语句原子条件删除 `delete_task_if_unmodified`，在检查与删除之间毫秒级并发发生的人工编辑以及缺失初始快照的历史任务一律转入 `manual_review_required` 完整保留人工成果；新增精确 ID 集合查询 `get_tasks_by_ids` 替换原 `LIMIT 200` 列表回查，超过 200 条任务的工作区也能准确核验与补偿；群聊提案补齐独立 `list_messages` 本站落库回查并明确区分远端送达状态。
- AI Harness 诚实核验与 Fail-Closed 加固：拆分 `accepted / executed / verified / failed / unknown` 五态（无独立业务回查器的写工具如实标记 `executed`，不再伪标 `verified`）；取消影响预览按工具名前缀猜测可撤销性；审批票据持久化/消费与多用户企业治理表缺失均遵循 Fail-Closed，写配额落库原子预留且不再被落败并发方误扣。
- 知识库统一原子 CAS、修订一致性与多消费端 ACL：`update_doc` 与 `cap:docs/v1.appendContent` 统一升级为单语句可写 CTE 同步更新正文与 `doc_revisions`，即便旧调用未传 `expectedVersion` 也默认按当前版本 CAS 杜绝并发静默覆盖；`forceOverwrite` 仅限文档管理权限并审计真实被覆盖版本；`cap:docs/v1`（含自动化消费者）与 `restore_revision` 全面补齐工作空间绑定与文档级 ACL 校验，并完成真实 PostgreSQL 17.11 双实例 32 路并发与跨实例撤权实测。

## [v2.8.0] - 2026-12-14

- 统一可信 AI 执行生命周期与动态权限重验（[ai-lifecycle.ts](packages/harness/src/ai-lifecycle.ts)）：AI Harness 全面联动企业治理 `require_hitl_for_ai_actions` 策略拦截 `write`/`critical` 变更操作；审批票据持久化落库并绑定 `correlationId`、`argsHash`（防「批 A 执行 B」参数篡改）、影响范围预览与权限交集快照；人工确认执行前强制重验账号活跃状态、当前角色权限、插件状态及关联项目有效期与策略版本，彻底阻断离职/降权/策略漂移后旧票据继续执行，并配备单轮/单会话防自激写操作配额上限。
- AI 项目经理结果回查与白名单幂等补偿：提案生成与审批全链路绑定 `correlationId`、`policyRevisionSnapshot` 与 `argsHash`，项目归档或负责人移交时自动批量作废全部待审批提案；执行后自动回查真实业务数据并落库三态结果（`verified` / `failed` / `unknown`），为已核验的任务创建提案提供幂等「撤销补偿」按钮，对 `unknown` 状态与不可撤回消息严格禁止自动补偿。
- 知识库并发编辑防覆盖（HTTP 409 乐观锁）与撤权即刻失效（Fail-Closed）：`update_doc` 引入基于数据库原子条件更新的 `expectedVersion` 乐观并发锁，多人并发保存零静默覆盖并返回结构化 409 冲突提示（支持「复制我的修改 / 加载最新版本 / 强制覆盖保存」）；文档撤权与全局/AI 检索遵循 Fail-Closed 实时权限校验，修复下划线标识符检索摘要截断与 `private` 权限范围安全映射，通过复杂 GFM/表格/任务清单/Callout/Mermaid/KaTeX 三轮双向往返 100% 不动点保真与百页大文档渲染性能验收。

## [v2.7.0] - 2026-12-13

- 跨站项目资源统一归属与生命周期模型：项目空间及关联资源全面补齐 `originSiteId`（主办站点指纹）、`ownerWorkspaceId`、`projectId`、`policyRevision`（成员/文档/策略变更自动递增并事件广播）、`expiresAt`（协作到期自动阻断新成员加入与非管理访问）与 `retentionPolicy`（`standard` / `retain_audit` / `purge_external_cache`），并在项目页头清晰展示策略版本与来源站点指纹。
- 组织离职/停用全链路级联撤权：在组织管理中停用或删除成员（含批量停用）时，系统自动级联收回该成员在所有活跃跨站项目空间中的成员身份、项目群聊访问、文档协同授权及外部会话，同时递增 `policyRevision` 并写入防篡改审计链。
- 站点密钥无损轮换与域名过户防劫持（Pinning）：创世 `instanceFingerprint` 绑定首次生成的 Ed25519 公钥（老站点升级无缝保留原指纹）；新增「轮换本机签名密钥」能力（保留站点指纹、无感跨站轮换），同时在检测到已有合作域名指纹突变时自动冻结信任继承（`fingerprint_conflict`），须由站点超管在联邦控制台人工复核后方可重新信任。
- v2.1 离线个人关系恢复包安全加固与诚实边界：恢复声明新增唯一 `statementId` 与有效期防重放校验（重放/过期直接返回 `409`）；投递与响应前强制检查接收方当前拉黑状态（已拉黑联系人绝不弹出迁移通知且不可绕过）；界面清晰区分「个人联系人索引恢复」与「好友重连须对方同意」及「已下载本地离线副本无法远程销毁」的真实技术边界。

## [v2.6.0] - 2026-12-13

- 诚实分层消息状态机与持久幂等防重：服务端 `messages` 表新增 `client_msg_id` 唯一索引与 `delivery_state` 状态字段，跨服务重启/断网重发零重复；跨站消息严格区分「服务端已接收 / 对方站点暂离线·等待补投 / 对方站点已接收 / 已读 / 发送失败（细分原因）」，绝不把本地落库伪装为对方已收到。
- 客户端持久化离线 Outbox 队列（按站点 + 工作区 + 账号严格隔离）：断网或网络抖动发送的消息自动入队暂存并在联网/WS 恢复后按序自动补发；支持消息气泡内一键「重试 / 移除」，对权限撤销或对方拒收类永久失败绝不盲目重试。
- 跨站 24 小时离线补投与撤权拦截：联邦 Outbox 补投窗口延长至 24 小时并在每次补投前强制重验发送方成员资格与联系人拉黑/撤权状态；若对端离线期间关系已解除或被移出会话，立即拦截停止补投并实时回传发送方状态；对端入站按信封 ID 幂等去重。
- 多端已读实时同步与会话免打扰（DND）：新增跨设备同步的会话免打扰开关（免打扰会话不计入全局红点未读数），且在任一设备已读后即时清除其余登录设备的未读角标。
- 历史附件签名自动刷新与体验修复：新增工作区鉴权的历史附件签名续期接口（`/api/storage/files/:id/refresh-url`），聊天图片/视频签名过期自动无感刷新；修复跨站项目邀请弹窗未取消时切页回弹问题及 Cloudflare Insights CSP 告警。

## [v2.5.0] - 2026-12-13

- 统一意图路由（Intent Router）与零迷路跨态流转：将扫码、粘贴邀请、外链跳转统一收敛为单一入口，全面支持添加好友、加入团队、加入项目空间、加入会议、打开文档与连接站点 6 类高频意图；未登录访问时自动记住来意并在登录页展示清晰的目标提示条，登录/注册/OAuth/邮箱激活完成后自动恢复直达并配备 60 秒防重复执行保护，彻底消除中途丢状态与重复弹窗。
- 角色分层导航与日常减噪：普通成员与外部协作者默认隐藏插件工坊、AI Studio、开放平台与组织管理等后台建设工具（仅保留个人外观与偏好设置）；管理员入口在侧边栏、更多应用弹窗与工作台默认折叠收起，工作台首屏新增「我的项目」状态与「扫一扫」快捷入口，聚焦核心日常协作。
- 去技术黑话与新手体验打磨：全面清理登录页、卡片来源、更新提示及个人设置中的内部协议与加密术语（如 `official.auth-org`、`scrypt`、`A2UI/v1`、`微内核`、`Ed25519`），改用面向普通用户的自然语言提示；收到项目邀请、好友名片或文档链接注册时默认不强迫新建组织。
- 360px 窄屏移动端适配优化：优化移动端顶栏、登录卡片与工作台按钮换行及间距，消除窄屏横向溢出与主按钮裁切。

## [v2.4.1] - 2026-12-13

- 知识库 Markdown 与富文本引擎全面重构：原生支持 Mermaid 流程图/架构图交互式 SVG 渲染（含图表/源码切换与明暗主题适配）、LaTeX 数学公式 KaTeX 渲染（块级 `$$...$$` / `\[...\]` 与行内 `$...$` / `\(...\)`，自动保护下标与货币符号），以及完整 GFM 语法（H1–H6、对齐表格、可交互任务清单、嵌套有序/无序列表、Callout 提示块、`[TOC]` 自动目录、折叠块 `<details>` 与脚注）。
- 全新「富文本 / 分栏预览 / Markdown」三模式与文档目录大纲：实时双向无损同步，根治 Markdown 模式保存被旧 HTML 覆盖的问题；已有历史文档打开时自动无感升级渲染，无需重新导入。
- 多格式办公文档全面修复：Word (`.docx`) 支持 H1–H6、有序/任务列表、代码块换行、Callout、公式与表格导出；Excel/CSV/TSV 修复 `.tsv` 制表符与分号 CSV 解析、补齐冻结窗格/删除线/换行及只读模式拦截；PDF 支持 `/FlateDecode` 压缩流与中文 `TJ` 检索提取及原生端预览地址解析；新增 `.html` 独立网页与 `.tsv` 导出。
- 更新镜像版本一致性加固：`/api/health` 的 `recommendedClientVersion` 自动与本地 `/updates` 镜像清单对齐，彻底消除「提示可升级却报已是最新」的错位体验。

## [v2.4.0] - 2026-12-13

- 企业治理基线与合规中心（`/plugins` →「企业治理与生态」）：支持组织级外部协作策略、AI 写操作强制人工授权（HITL）、出站 DLP 脱敏与审计保留策略，提供 SHA-256 哈希链实时完整性校验及零明文合规审计 CSV/JSON 导出。
- 商业化与开源双许可清晰化：展示个人/非商用免费（PolyForm NC）与插件 SDK（MIT）授权边界，支持站点超管离线激活 Ed25519 签名的企业商业授权令牌（`OL1.xxx`）。
- 插件生态兼容矩阵与开发者体验：一屏核对所有已装插件的核心版本兼容状态、沙箱模式与权限声明，支持一键导出标准 `@nebulaloom/sdk`（MIT）插件工程脚手架，并提供零 PII、零正文的跨站协作采纳统计。

## [v2.3.0] - 2026-12-13

- 站点生命周期与可视化升级中心（`/settings`，仅站点维护管理员可见）：以五步状态卡片呈现标准发行版/自定义分支保护、备份与恢复演练、插件兼容矩阵、主机维护者双人预授权及秒级回滚能力。
- 非破坏性隔离恢复演练：在独立内存沙箱中对核心元数据快照执行真实恢复与 SHA-256 校验，留存可审计演练记录，不触碰线上生产库且不泄露宿主机路径。
- 自部署安装与高可用扩容向导：按 Lite 单机版或 Enterprise HA（PostgreSQL 16 + Redis 7 + S3）一键生成含全新随机密钥的 `.env`、Caddy/Nginx 反向代理配置与平滑迁移清单。

## [v2.2.0] - 2026-12-13

- 项目专属 AI 项目经理与人工授权执行（HITL）：在跨站项目空间内支持一键提炼待办草案、生成项目进度简报及风险阻塞跟进建议，所有写操作须经授权成员人工确认后原子执行，防并发重复建单并校验负责人为当前项目活跃成员。
- 周期性项目跟进调度：支持配置每 6 小时 / 每日 / 每周巡检节奏，提供「仅生成人工审批草案（HITL）」与「自动发送只读进度简报至项目群」两种模式，严格受项目 `aiPolicy` 边界约束。

## [v2.1.0] - 2026-12-13

- 个人身份双向关联（拒绝仅凭邮箱自动合并）：支持生成 10 分钟一次性关联凭证，经双向控制权证明（本地或跨站 Ed25519 S2S 回调）建立个人账号关联，绝不跨站继承企业内部权限。
- 个人迁移包与离职/停服后关系恢复：支持导出 Ed25519 签名的个人联系人与离线恢复密钥包（严格排除企业通讯录、组织文档、群聊正文与密钥）；即使离职或原公司服务器永久停服，仍可在新站点离线验签并向原个人好友发出可验证迁移重连通知，由好友核实确认后恢复联系。

## [v2.0.0] - 2026-12-13

- 全新「跨站项目空间（Cross-Site Project Spaces）」（`/projects`）：无需把外部客户、供应商或合作伙伴拉入公司组织，即可基于统一项目邀请链接与二维码快速共建独立项目空间，支持先核实预览再确认加入与一键免密直达项目。
- 严格外部隔离与原子撤权：外部项目协作者仅能访问明确关联给本项目的群聊、文档、待办与会议，绝不继承主办组织内部全员群（`*`）或组织公开文档；成员移出、自主退项或项目归档时，自动原子收回项目群聊、项目文档授权与孤立外部会话，同时完整保留原有独立文档授权。
- 项目专属 AI 助手与明确权限边界：支持按项目配置 AI 开关、是否允许外部伙伴调用及可读取的资源范围（群聊 / 资料 / 待办 / 会议），所有推理严格锁定在当前项目已授权上下文内，绝不越权读取主办方其他内部数据。
- 全站互联与扫描协议升级：扫一扫新增项目空间二维码（`PRJ-XXXX-XXXX` / `nl-proj://` / `?projectInvite=`）识别，`/.well-known/nebulaloom-federation.json` 增量公布跨站项目协议端点，保持与 v1.x 站点及客户端平滑兼容。

## [v1.9.0] - 2026-12-13

- 消息中心支持按站点选择关闭、仅角标或角标加应用内提醒。开启后，即使关闭面板，也会在客户端运行期间更新其他站点未读数。
- 独立站点分别认证，按事件刷新，旧站降级为定时刷新；重载、退出或切换站点重置提醒。

## [v1.8.0] - 2026-12-13

- 站点管理员可在设置中确认主机维护者预先批准的升级。默认只读，要求近期备份、插件兼容、同主版本以及人工输入目标版本。
- 仅适用于已配置的 Linux cloud-ha 主机。升级请求与升级成功分开显示；健康检查会验证实际版本，失败尝试回退。

## [v1.7.0] - 2026-12-13

- 知识空间管理员可为本站跨组织好友建立限时项目资料授权，明确勾选最多 100 份文档，默认只读，支持整组撤销。
- 项目授权独立于单文档授权，不自动开放子文档或后续新增资料。

## [v1.6.0] - 2026-12-13

- 消息中心可按需并行查看其他已登录 HTTPS 站点的未读会话；站点身份分开，切换前确认。仅在打开面板并勾选时刷新。
- 会议行动项可逐条选择当前团队负责人；不会按 AI 推测的姓名自动派发，服务端会先验证整批负责人。

## [v1.5.0] - 2026-12-13

- 会议行动项支持勾选和确认后派发，提示团队可见范围；派发前验证任务写权限。任务优先级随行动项同步。
- 相同行动项并发派发只创建一个任务，AI 重新提炼保留已派发事项。纪要显示任务进度，可直接跳到对应待办。

## [v1.4.0] - 2026-12-13

- 设置新增站点管理员升级前检查：核对本地更新镜像、目标版本、插件约束和备份记录。检查不会修改服务器。
- 官方云部署脚本验证数据库备份归档，应用健康检查未通过时尝试回退上一镜像，保留自定义配置。

## [v1.3.0] - 2026-12-12

- 支持按文档授予限时项目协作权限，访客链接默认 1 天，外部协作者默认 7 天，可调整或撤销。
- 到期后停止访客浏览及外部协作者的读写访问；外部协作者不再收到内部修订、评论及公开链接令牌。

## [v1.2.0] - 2026-12-12

- 消息中心汇总本站各团队的未读会话，支持按团队筛选并直接进入会话。仅返回会话名称和未读统计，不拉取其他团队消息正文。
- 支持全部、未读、@我、应用分类。通话期间不会因点击外部团队未读中断通话。

## [v1.1.0] - 2026-12-12

- 新增扫一扫与个人、团队名片，支持摄像头、图片和粘贴，核实后再申请或加入。
- 外部联系人支持搜索、私人备注、已发申请、单向删除、拉黑与解除。共同群不受私聊拉黑影响。
- 新增 OpenClaw 接入助手：内含插件、站点核对、机器人验证与配置合并，无需克隆源码；旧通道在线无需重复安装。

## [v1.0.0] - 2026-12-12

- 团队邀请支持先预览再确认：核对团队、目标站点和当前账号，取消不会创建成员关系。
- 加入本站团队后保持在新团队；外部团队进入失败可单独重试，不重复提交加入申请。
- 跨站预览不传个人用户名和显示名。使用新邀请流程前，请将来源和目标服务端均升级至 1.0.0；旧站不支持预览时不会自动加入。

## [v0.1.12] - 2026-12-11

- 屏幕共享音画同步与流畅度全面升级：新增基于 WebRTC 实时 `getStats()` 的共享音轨（`music`）动态播放延迟对齐（人声 `mic` 保持 `0ms` 超低延迟），视频接收缓冲由 `220ms` 优化至 `100ms`，彻底解决共享屏幕声音快于画面的不同步问题
- 屏幕共享编码与采集卡顿根治：透传 `screen_mode`（文档清晰 / 视频流畅）至 TyTalk SFU 智能择优（移动端优先轻量 `VP8`、桌面视频优先硬件 `H.264`、桌面文档保持 `VP9` 锐利文字），Android / macOS 原生共享改用离线线程 `createImageBitmap` 异步帧解码并收紧 PCM 音频环形缓冲防漂移
- 客户端自动更新体验升级：接入国内自建 `/updates` 镜像优先与 3 级源容灾、清晰区分「已是最新 / 有新版本 / 网络暂不可达」状态，并支持自动化版本留存清理
- 服务端新增本机管理员密码应急重置 CLI（`0600` Unix Socket + 离线库回退）、一次性重置开关与强制改密安全门控
- OpenClaw 双向图片与附件媒体链路打通、共享机器人默认支持私聊，并修复移动端群聊/私聊气泡右侧裁切问题

## [v0.1.11] - 2026-12-11

- 修复桌面端（macOS / Windows）与移动端连接自部署服务端时因跨源预检漏放行 `X-NebulaLoom-Locale` 导致的 `Failed to fetch` 问题，并移除客户端冗余非标请求头保持向后兼容
- 登录会话升级为 30 天滑动续期（磁盘 PGlite 持久化，重启服务端不掉线），兼容旧 `openloom_session` 与跨源 `SameSite=None; Secure` Cookie；新增全局 401 统一拦截与「登录已过期」一键重新登录弹窗，彻底消除报错刷屏
- 「退出登录」全面改为 100% 本地优先执行：0ms 清空本地凭证与热缓存、立刻断开长连接并回到登录页，即使服务端返回 401、断网或宕机也绝不报错、绝不卡死
- 全新「零代码插件工坊（Plugin Studio）」(`/studio`)：一句话或 6 套场景蓝图 1 秒生成插件，支持真实内存 PostgreSQL 预览、直连本机真实待办/文档/群聊/AI 数据联调、8 项全链路自动验收自愈，以及全工作空间/个人专属一键安装即用
- 屏幕共享画质升级：优先 VP9 编码并支持最高 2560×1600 / 3Mbps 清晰度，新增弱网订阅 5xx 自动重试与参会人显示名透传
- 左侧导航栏全面升级：包含「工作台」及「插件工坊 / AI Studio / 插件 / 设置」在内全部支持移出、固定、直接拖拽排序与右键菜单，「更多」弹窗内置编辑排序模式，移动端抽屉与底部栏同步生效
- Free P2P 免费音视频新增公开 Web 分享链接与本地二维码，支持外部访客用 Chrome 免登录直接连麦、视频与共享屏幕，主持人可一键开关与重置链接
- 客户端自动更新全面升级：启动、切回前台与定时自动检测新版本并主动弹出含「更新摘要」的更新卡片，支持顶栏随时唤起、点击一键应用内下载校验安装
- 修复刷新工作台时因热缓存作用域导致的闪现登录页问题，以及历史聊天视频/图片/文件超过 24 小时后签名过期无法播放下载的问题
- 全面升级跨成员隐私与权限隔离（会议历史、OpenClaw 脱敏桥接日志、私密纪要、OA 审批、个人文件与 Webhook 日志），支持每位成员独立接入多个 OpenClaw 机器人及三级共享/五档单聊权限策略
- 修复服务端滚动更新后旧标签页懒加载模块报 `Failed to fetch dynamically imported module` 的问题，`index.html` 严格禁缓存并自动静默刷新恢复

## [v0.1.10] - 2026-12-11

- 性能与首屏提速 23 倍：解决 11 MB 表格模块误入首屏预加载问题，首屏 JS 降至 533 KB，20+ 视图按需懒加载 + 核心页面 0ms 热缓存秒开
- 新增全局 ⌘K 命令面板、顶栏「+」快捷新建菜单与 Android 系统返回键层级退出体验
- TyTalk 成为默认推荐会议引擎，新增外部分享链接、本地二维码弹窗与 `/meet/:token` Chrome 免登录访客直连入会
- 修复移动端离线状态假阴性死锁，点击离线胶囊可诊断重连；全面优化竖屏移动端排版避免挤压换行
- 统一桌面端侧边栏展开/收起入口至顶栏左侧，修复 React #310 钩子顺序异常

## [v0.1.9] - 2026-12-11

- 落地 RFC-005 服务端-客户端兼容握手、插件命名空间治理、原子升级回滚、多源仓库与 CLI 锁文件同步
- 支持企业私有更新源配置与移动端应用内 APK 校验安装
