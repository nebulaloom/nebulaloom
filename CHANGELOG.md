# NebulaLoom Changelog

All notable user-facing changes for Desktop (macOS / Windows / Linux), Mobile (Android / iOS), and Web releases are documented here.
The release pipeline (`scripts/generate-updater-manifest.mjs`) automatically extracts the matching version section into `latest.json`, `mobile-latest.json`, and GitHub Release notes so every in-app update prompt shows clear release highlights.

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
