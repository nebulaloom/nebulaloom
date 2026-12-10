# RFC-003: 中心开发者平台、私有源联邦与商业授权规范

## 1. 中心平台架构（NebulaLoom Hub）

中心网站（`hub.nebulaloom.dev`）为开发者与企业提供完整的插件全生命周期服务，同时保持**协议开放与私有源可联邦**：
1. **开发者账号与组织**：支持个人开发者与认证企业账号，支持多成员协作管理插件。
2. **三类发布可见性**：
   - `public-free`：开源免费插件（Apache-2.0 / MIT），全社区一键安装。
   - `public-commercial`：商业付费插件（订阅/买断/按组织席位），支持自动结算与分账。
   - `private`：组织私有插件，仅绑定该组织私钥/令牌的自部署实例可拉取，且大企业可部署完全内网独立的 Private Registry 镜像。
3. **安全信任流水线**：上传自动校验 Manifest Schema、依赖漏洞（SBOM/CVE）、危险调用静态分析，并由 Hub 签发 Ed25519 签名证书。

---

## 2. 离线可验证的商业授权协议（Ed25519 Offline License）

为同时解决**“企业内网离线自部署”**与**“付费插件版权保护”**的矛盾，NebulaLoom 采用密码学离线许可证：
- 许可证载荷（JSON）包含：
  - `licenseId`, `pluginId`, `orgId`, `instanceFingerprint`（可选绑定实例指纹）
  - `plan`（`pro` / `enterprise`）、`maxSeats`（最大席位数）
  - `issuedAt`, `expiresAt`、`features[]`
- Hub 使用私钥对规范化 JSON 载荷执行 **Ed25519 签名**，生成可离线粘贴或自动同步的 License Token。
- 自部署内核内置 Hub 公钥（或企业自定义签发公钥），**无需连接外网即可完成 100% 可信的防篡改、有效期与席位数核验**。
- 对高知识产权壁垒插件，还支持编译为 **Wasm 沙箱包** 或 **Remote SaaS Bridge** 模式分发。

---

## 3. 统一客户端与重型能力 Sidecar 规范

- **统一客户端（One Client per Organization）**：
  - Web PWA + **Tauri v2 桌面端** + **移动端薄壳（原生推送 APNs/FCM + CallKit + WebView 容器）**。
  - 员工只需输入企业服务器地址，客户端动态拉取本组织已启用的插件菜单、插槽与 A2UI 声明式视图，**新增插件无需重新发版客户端**。
- **音视频等重型能力（Tier-3 Sidecar）**：
  - 如 `official.rtc-livekit` 插件，在 Manifest 中声明配套的 LiveKit SFU 容器规范；控制面（建房、鉴权 Token、群聊振铃按钮插槽）由插件提供，音视频媒体流由客户端直连 SFU，兼顾轻量内核与企业级音视频体验。
