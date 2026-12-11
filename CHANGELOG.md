# NebulaLoom Changelog

All notable user-facing changes for Desktop (macOS / Windows / Linux), Mobile (Android / iOS), and Web releases are documented here.
The release pipeline (`scripts/generate-updater-manifest.mjs`) automatically extracts the matching version section into `latest.json`, `mobile-latest.json`, and GitHub Release notes so every in-app update prompt shows clear release highlights.

## [v0.1.11] - 2026-12-11

- 左侧导航栏全面升级：包含「工作台」及「AI Studio / 插件 / 设置」在内全部支持移出、固定、直接拖拽排序与右键菜单，「更多」弹窗内置编辑排序模式，移动端抽屉与底部栏同步生效
- Free P2P 免费音视频新增公开 Web 分享链接与本地二维码，支持外部访客用 Chrome 免登录直接连麦、视频与共享屏幕，主持人可一键开关与重置链接
- 客户端自动更新全面升级：启动、切回前台与定时自动检测新版本并主动弹出含「更新摘要」的更新卡片，支持顶栏随时唤起、点击一键应用内下载校验安装
- 修复刷新工作台时因热缓存作用域导致的闪现登录页问题，工作台刷新即 0ms 直达
- 修复历史聊天视频/图片/文件超过 24 小时后因签名过期无法播放或下载的问题：已登录同工作空间成员可永久播放与下载，聊天记录自动刷新附件签名并完善视频拖动 Range 支持

## [v0.1.10] - 2026-12-11

- 性能与首屏提速 23 倍：解决 11 MB 表格模块误入首屏预加载问题，首屏 JS 降至 533 KB，20+ 视图按需懒加载 + 核心页面 0ms 热缓存秒开
- 新增全局 ⌘K 命令面板、顶栏「+」快捷新建菜单与 Android 系统返回键层级退出体验
- TyTalk 成为默认推荐会议引擎，新增外部分享链接、本地二维码弹窗与 `/meet/:token` Chrome 免登录访客直连入会
- 修复移动端离线状态假阴性死锁，点击离线胶囊可诊断重连；全面优化竖屏移动端排版避免挤压换行
- 统一桌面端侧边栏展开/收起入口至顶栏左侧，修复 React #310 钩子顺序异常

## [v0.1.9] - 2026-12-11

- 落地 RFC-005 服务端-客户端兼容握手、插件命名空间治理、原子升级回滚、多源仓库与 CLI 锁文件同步
- 支持企业私有更新源配置与移动端应用内 APK 校验安装
