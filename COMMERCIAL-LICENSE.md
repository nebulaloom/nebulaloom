# NebulaLoom Commercial Licensing Guide / 商业授权说明

[English](#english) | [简体中文](#简体中文)

---

<a name="english"></a>
## English

NebulaLoom's full source code is publicly available on GitHub under a **Dual-License Model**:

| Usage Scenario | License Required | Cost |
| :--- | :--- | :--- |
| Personal self-hosting, study, research, hobby projects | **PolyForm Noncommercial 1.0.0** | **Free** |
| Non-profit / public education / academic non-commercial use | **PolyForm Noncommercial 1.0.0** | **Free** |
| Building & publishing 3rd-party plugins with `@nebulaloom/sdk` & `@nebulaloom/protocol` | **MIT License** (SDK & Protocol) | **Free** |
| Commercial / Enterprise evaluation (up to 30 days) | **Evaluation** | **Free** |
| **Company / Enterprise production deployment (internal DingTalk/Feishu replacement)** | **NebulaLoom Commercial License** | **Paid** |
| **Hosted SaaS / Multi-Tenant offering / OEM White-Labeling / Reselling** | **NebulaLoom Commercial / OEM License** | **Paid** |

### Commercial License Tiers

1. **Team / Startup Edition**
   - Self-hosted commercial production rights for organizations up to 50 seats
   - Commercial Ed25519 offline license key (works 100% air-gapped / intranet)
   - Priority issue response & upgrade guidance

2. **Enterprise Edition**
   - Unlimited or custom seat tiers with external PostgreSQL Role Isolation & Redis HA clustering
   - Private Organization Plugin Registry (Hub federation) + SSO/OIDC/LDAP integration guidance
   - Custom branding & copyright footer customization rights
   - Commercial SLA & formal invoice / contract

3. **OEM / White-Label & SaaS Partner Edition**
   - Full white-label rebranding and redistribution rights
   - Multi-tenant SaaS hosting rights & dedicated architectural support

### How to Purchase / Contact the Author

- **Author**: `daxing`
- **Email**: `contact@nebulascale.ai`
- **GitHub**: https://github.com/nebulaloom/nebulaloom
- Please include: your organization name, expected seat count, deployment mode (intranet/cloud/SaaS), and whether white-labeling is needed.
- Upon licensing, you will receive a signed **Ed25519 Offline License Token (`OL1.*`)** bound to your instance fingerprint (found in `/api/health` or the Plugins & Security Center).

---

<a name="简体中文"></a>
## 简体中文

NebulaLoom 全部源码公开托管在 GitHub 上，采用业界清晰透明的 **双许可（Dual-License）模式**：

| 使用场景 | 适用协议 | 费用 |
| :--- | :--- | :--- |
| 个人自部署、学习研究、技术验证、个人兴趣项目 | **PolyForm Noncommercial 1.0.0** | **完全免费** |
| 公益组织 / 高校科研 / 教育机构非盈利使用 | **PolyForm Noncommercial 1.0.0** | **完全免费** |
| 基于 `@nebulaloom/sdk` 与 `@nebulaloom/protocol` 开发免费或商业插件 | **MIT 开源协议**（SDK 与协议层） | **完全免费** |
| 企业内部功能评估与测试（30 天内） | **评估授权** | **免费** |
| **企业/组织正式生产使用（如作为公司内部钉钉/飞书平替平台）** | **NebulaLoom 商业授权** | **需联系作者付费** |
| **二次封装对外提供 SaaS / 贴牌白标（OEM）/ 商业项目交付** | **NebulaLoom 商业 / OEM 授权** | **需联系作者付费** |

### 为什么 SDK 与协议层单独采用 MIT 协议？
为了打造开放繁荣的 NebulaLoom 插件生态，`packages/protocol` 与 `packages/sdk` 单独采用 **MIT 协议**。任何个人或团队都可以无顾虑地开发开源或商业插件并在 NebulaLoom Hub 市场发布变现。

### 商业授权版本

1. **团队 / 创业版（Team Edition）**
   - 50 人以内企业自部署商用授权
   - 签发 **Ed25519 离线商业许可证**（支持纯内网无外网环境校验）
   - 优先工单响应与版本升级支持

2. **企业版（Enterprise Edition）**
   - 自定义人数规模授权，支持高可用外置 PostgreSQL Role 强隔离与 Redis 集群部署
   - 组织私有插件库联邦托管、定制 Logo/品牌名与企业合规支持
   - 提供正式商业授权合同与对公票据

3. **OEM 白标 / SaaS 合作版**
   - 完整品牌去标、二次开发商业交付与多租户 SaaS 运营授权
   - 架构师一对一集成与定制插件研发支持

### 联系作者获取商业授权

- **作者**：`daxing`
- **联系邮箱**：`contact@nebulascale.ai`
- **GitHub 主页**：https://github.com/nebulaloom/nebulaloom
- **邮件建议注明**：组织名称、预计使用人数、部署形态（纯内网 / 云服务器 / 对外 SaaS）及是否需要品牌定制。
- 授权生效后，你将获得绑定实例指纹的 **Ed25519 离线授权码（`OL1.*`）**，在系统内即可离线生效，无需联网上报任何企业隐私数据。
