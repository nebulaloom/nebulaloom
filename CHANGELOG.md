# NebulaLoom Changelog

All notable user-facing changes for Desktop (macOS / Windows / Linux), Mobile (Android / iOS), and Web releases are documented here.
The release pipeline (`scripts/generate-updater-manifest.mjs`) automatically extracts the matching version section into `latest.json`, `mobile-latest.json`, and GitHub Release notes so every in-app update prompt shows clear release highlights.

## [v0.1.11] - 2026-12-11

- 左侧导航栏全面升级：包含「工作台」及「AI Studio / 插件 / 设置」在内全部支持移出、固定、直接拖拽排序与右键菜单，「更多」弹窗内置编辑排序模式，移动端抽屉与底部栏同步生效
- Free P2P 免费音视频新增公开 Web 分享链接与本地二维码，支持外部访客用 Chrome 免登录直接连麦、视频与共享屏幕，主持人可一键开关与重置链接
- 客户端自动更新全面升级：启动、切回前台与定时自动检测新版本并主动弹出含「更新摘要」的更新卡片，支持顶栏随时唤起、点击一键应用内下载校验安装
- 修复刷新工作台时因热缓存作用域导致的闪现登录页问题，工作台刷新即 0ms 直达
- 修复历史聊天视频/图片/文件超过 24 小时后因签名过期无法播放或下载的问题：已登录同工作空间成员可永久播放与下载，聊天记录自动刷新附件签名并完善视频拖动 Range 支持
- 全面升级跨成员隐私与权限隔离：TyTalk 与 Free P2P 会议记录仅展示本人发起、参会、受邀或所属群聊的会议并默认折叠历史记录；OpenClaw 桥接日志不再落库或展示任何聊天正文、仅所有者/管理员可展开查看本人所在会话的脱敏状态耗时；同步隔离私密会议纪要、非审批人 OA 审批单、个人上传文件列表与集成投递日志
- OpenClaw 多主体个人接入、共享与单聊权限控制：每位成员均可接入多个属于自己的 OpenClaw 机器人，支持「仅自己私有 / 共享给指定同事 / 共享给全组织」三级可见范围，并可独立配置 5 档单聊权限策略（仅创建者 / 创建者与管理员 / 指定白名单 / 可见成员 / 禁止单聊仅群内 @），拉入群聊后群成员仍可正常 @机器人 协作对话
- 修复服务端滚动更新后旧标签页懒加载模块报 `Failed to fetch dynamically imported module` 的问题：`index.html` 禁用缓存、缺失旧 `/assets/*` 返回 404，前端内置 `lazyWithRetry` 与 `vite:preloadError` 自动静默刷新恢复

## [v0.1.10] - 2026-12-11

- 性能与首屏提速 23 倍：解决 11 MB 表格模块误入首屏预加载问题，首屏 JS 降至 533 KB，20+ 视图按需懒加载 + 核心页面 0ms 热缓存秒开
- 新增全局 ⌘K 命令面板、顶栏「+」快捷新建菜单与 Android 系统返回键层级退出体验
- TyTalk 成为默认推荐会议引擎，新增外部分享链接、本地二维码弹窗与 `/meet/:token` Chrome 免登录访客直连入会
- 修复移动端离线状态假阴性死锁，点击离线胶囊可诊断重连；全面优化竖屏移动端排版避免挤压换行
- 统一桌面端侧边栏展开/收起入口至顶栏左侧，修复 React #310 钩子顺序异常

## [v0.1.9] - 2026-12-11

- 落地 RFC-005 服务端-客户端兼容握手、插件命名空间治理、原子升级回滚、多源仓库与 CLI 锁文件同步
- 支持企业私有更新源配置与移动端应用内 APK 校验安装
