# RFC-002: NebulaLoom 七层纵深安全架构规范

## 1. 安全设计哲学

NebulaLoom 同时承载**企业敏感协同数据**、**第三方开源/商业插件**与**可自主调用工具与编写代码的 AI Harness**。因此安全机制必须内置在内核最底层，遵循：
- **默认拒绝（Deny-by-Default）**
- **最小权限与权限交集（User ∩ Plugin）**
- **默认安全部署（Secure-by-Default）**
- **高危动作不可绕过的人类确认（Human-in-the-Loop）**

---

## 2. 七层防线明细

### Layer 1: 默认安全网络守卫（Secure-by-Default Guard）
- 未启用任何外部认证插件（处于单人零配置模式）时，服务默认仅绑定 `127.0.0.1`。
- 若配置监听 `0.0.0.0` 或公网地址且未启用认证插件、也未配置强制 Bootstrap Token，内核拒绝启动，防止“默认无密码暴露公网”。

### Layer 2: 零信任插件沙箱与出站防 SSRF
- **能力声明与授权**：插件必须在 `manifest.json` 声明 `permissions.request` 与 `network.allowedHosts`，经管理员显式审批后方可调用。
- **出站防火墙（Egress Guard）**：所有插件外网请求必须经过内核代理，默认封禁回环地址、RFC1918 私网段（`10/8`, `172.16/12`, `192.168/16`）、链路本地与云厂商元数据地址（`169.254.169.254`）、IPv6 本地地址（`::1`, `fc00::/7`, `fe80::/10`）。
- **运行时隔离**：
  - Tier 1（内核可信 Provider）：进程内受控代理。
  - Tier 2（第三方与 AI 生成业务插件）：独立 Worker/子进程/容器沙箱，禁止直接接触内核密钥与数据库连接池。
  - Tier 3（重型 Sidecar）：如外部音视频 SFU / 媒体转码容器，信令与媒体面彻底分离。
- **前端沙箱**：自定义插件 UI 运行于独立 Origin Sandboxed Iframe + 严格 CSP，禁止读取主壳 Cookie/Session。

### Layer 3: 数据库引擎级隔离与密钥保险库
- **独立 Schema 隔离**：内核自动为每个插件创建独立 PostgreSQL Schema（`plugin_<id>`），生产环境下每个插件绑定独立低权限 DB Role，物理阻断跨插件 SQL 越权访问。
- **Secret Vault（信封加密）**：大模型 API Key、SSO Secret 等敏感配置统一经 AES-256-GCM 加密落盘，插件仅通过受控句柄引用自身配置，且日志自动脱敏。

### Layer 4: 权限交集引擎（防 Confused Deputy 攻击）
- 内核强制执行：**`EffectivePermission = UserPermissions ∩ PluginGrantedPermissions`**。
- 后台机器人/异步任务仅允许使用声明作用域的 Scoped Bot Token，禁止赋予全能超级权限。
- 用户口令采用强抗暴力哈希（scrypt / Argon2id）+ 恒定时间比对；会话使用 `HttpOnly + SameSite=Strict` Cookie。

### Layer 5: AI Harness 专属安全护栏
- **身份继承**：AI 调用任何插件 Tool 时强制继承当前对话用户权限，杜绝 Prompt Injection 越权。
- **风险分级拦截**：所有 AI Tool 必须标注 `read` / `write` / `critical`。凡 `critical` 动作（删除、资金/审批通过、改权限、群发通知、外发数据），内核挂起执行并签发一次性 **Human Approval Ticket**，必须由用户通过原生客户端 UI 点击确认后才能放行。
- **Plugin Studio 沙箱门禁**：AI 生成的插件在隔离沙箱完成语法、Manifest、危险模式静态扫描与权限/外网 Diff 报告后，必须由管理员显式审核确认才能安装到生产环境。

### Layer 6: 插件供应链安全
- 所有上架插件均需携带 **Ed25519 数字签名 + SHA-256 校验和**；内核安装前强制验签。
- **权限升级重审**：插件版本升级若新增任何敏感权限或外网域名，禁止静默更新，强制挂起待管理员重新审批。

### Layer 7: 不可篡改审计与 Safe Mode
- Append-Only 结构化审计日志（支持哈希链防篡改校验），记录登录、插件安装/停用、权限变更、敏感调用与 AI 高危确认。
- **Safe Mode（安全模式）** 与 **一键熔断（Quarantine）**：单插件异常可秒级隔离；极端故障可通过 `--safe-mode` 跳过全部第三方插件拉起控制台恢复系统。
