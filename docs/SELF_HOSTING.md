# NebulaLoom 部署与自托管指南（Self-Hosting Guide）

NebulaLoom 坚持**真实可验证、不夸大运维边界**的交付原则：提供 **官方云站（零运维直接开用）** 与 **Self-Host Lite（单机 Docker / 离线内网包）** 两种开箱方案；均无需克隆源码或本机编译。

> **源代码与许可边界**：NebulaLoom 源代码公开可审计；个人自部署、学术科研与非商业用途遵循 `PolyForm-Noncommercial-1.0.0` 协议，企业内部正式办公与商业运营请查阅 [`COMMERCIAL-LICENSE.md`](../COMMERCIAL-LICENSE.md) 获取商业授权。

---

## 1. 部署方式选型

| 方式 | 建议适用场景 | 核心栈 | 运维门槛 | 入口 |
| :--- | :--- | :--- | :--- | :--- |
| **官方云站（推荐起步）** | 个人、小团队、跨组织项目协作 | PostgreSQL 16 + Redis 7 + SeaweedFS S3（官方托管、每日定时备份） | **零运维**，快速注册创建隔离组织 | [app.nebulaloom.com](https://app.nebulaloom.com) |
| **Self-Host Lite（单机自部署）** | 建议 1–50 人小团队、数据留在自有主机、纯内网离线环境 | 公开多架构镜像 `ghcr.io/nebulaloom/nebulaloom:v2.10.3`（`linux/amd64` + `linux/arm64`）+ 内置 PGlite + `local-fs` | **低**：无需源码，可验证安装脚本部署，支持冷备份可回滚升级 | [nebulaloom.com/self-host](https://nebulaloom.com/self-host/) |
| **企业运维参考（Cloud-HA）** | 中大型团队、需要独立外置 PG / Redis / S3 | `deploy/cloud-ha/docker-compose.yml`（PostgreSQL 16 + Redis 7 + S3 兼容存储） | **中–高**：由专业运维团队自行托管配置、TLS、监控与灾备 | [`deploy/cloud-ha/`](../deploy/cloud-ha/docker-compose.yml) |

> **诚实说明**：Lite 安装与升级脚本（`install.sh` / `install-selfhost.sh` / `upgrade-selfhost.sh`）**仅覆盖单机 Lite 模式**，不负责部署多节点 HA 集群，也不承诺“修改一行环境变量即可无停机自动迁移到多节点高可用”。如需外置 PostgreSQL + Redis + S3，请直接参考 `deploy/cloud-ha/docker-compose.yml` 并由专业运维评估落地。

---

## 2. Self-Host Lite 快速部署（零源码 · 可验证安装）

**最低建议配置**：Linux（`x86_64/amd64` 或 `arm64`），2 vCPU / 2 GB RAM（参考起步配置，实际负载视团队规模与文档量而定），10 GB+ 可用磁盘，已安装 Docker 24+ 与 Docker Compose v2。

### 推荐方式：下载、审阅后再执行（安全可验证）

```bash
# 1. 下载独立引导脚本（无源码依赖）
curl -fsSL https://nebulaloom.com/install.sh -o install-nebulaloom.sh

# 2. 审阅脚本内容（强烈建议生产主机先看再跑）
less install-nebulaloom.sh

# 3. 安装固定版本（自动下载 Lite 包并校验唯一 SHA-256，绝不使用 :latest）
sudo bash install-nebulaloom.sh --version v2.10.3 --domain work.example.com
```

`install.sh` 会按以下确定性流程执行：
1. 从 GitHub Releases（或 `--release-base-url` 指定的镜像站）下载 `nebulaloom-lite-v2.10.3.tar.gz` 与 `SHA256SUMS-selfhost.txt`（注意：SHA-256 校验下载完整性；如使用第三方镜像站，请从官方 Release 页面独立核对预期摘要）。
2. 校验发布包在 `SHA256SUMS-selfhost.txt` 中的唯一 SHA-256 哈希，检查归档内无非法路径或符号链接，并核验包内 `VERSION` 与 `--version` 精确一致；任何异常立即中止并清理临时目录。
3. 在 `/opt/nebulaloom`（可通过 `--dir` 自定义；若检测到已有安装则默认拒绝覆盖，引导改用 `upgrade-selfhost.sh`）生成 `chmod 600` 的 `.env`：
   - 自动生成 64 位十六进制 `NEBULALOOM_VAULT_MASTER_KEY`；
   - 默认开启 **`NEBULALOOM_WORKER_SANDBOX=true`**（第三方插件运行于独立 Worker 线程隔离，非操作系统级容器隔离）；
   - 默认关闭遥测 **`NEBULALOOM_TELEMETRY_ENABLED=false`**；
   - 默认团队多账号模式 **`NEBULALOOM_AUTH_MODE=team`**（启用 `official.auth-org`）；
   - 默认仅监听本机回环 **`127.0.0.1:3100`**，供前置 HTTPS 反向代理转发。
4. 拉取固定多架构镜像 `ghcr.io/nebulaloom/nebulaloom:v2.10.3`，启动容器并轮询 **`/api/ready`** 确认 `ready: true`（数据库、本地文件读写探针、Worker 沙箱与核心插件就绪，且版本号与 `2.10.3` 精确一致）。

### 常用参数与模式

- **仅生成配置与预检主机环境（不启动容器；对已有安装保持只读不覆盖）**：
  ```bash
  sudo bash install-nebulaloom.sh --version v2.10.3 --dir /opt/nebulaloom --dry-run
  ```
- **个人单机本机模式（仅限 `127.0.0.1` 回环）**：
  ```bash
  bash install-nebulaloom.sh --version v2.10.3 --auth-mode personal --bind 127.0.0.1 --dir ~/nebulaloom-lite
  ```
- **使用预下载的 Lite 安装包（必须提供官方 SHA-256 摘要或校验清单；注意 `--bundle` 仅含 Compose 与脚本，不含 Docker 镜像，如需断网安装请同时搭配 `--offline-tar` 或直接使用第 3 节完整离线包）**：
  ```bash
  sudo bash install-nebulaloom.sh \
    --version v2.10.3 \
    --bundle ./nebulaloom-lite-v2.10.3.tar.gz \
    --checksums ./SHA256SUMS-selfhost.txt
  # 或指定镜像基准 URL（建议同时独立核对官方 SHA256SUMS）
  sudo bash install-nebulaloom.sh --version v2.10.3 --release-base-url https://mirror.example.com/nebulaloom/v2.10.3
  ```

> **首次 Owner 初始化安全建议**：在将站点接入公网 HTTPS 反向代理前，建议先通过 SSH 隧道或本机 `http://127.0.0.1:3100` 完成第一位 **超级管理员（Owner）** 账号注册，避免公网未初始化窗口被抢注。

---

## 3. 严格离线 / 纯内网部署（Air-Gapped Offline Bundle）

适用于完全断网的政企内网、隔离实验室或受限机房环境，目标主机**零公网请求**即可完成安装（通过 `docker load` + `docker compose up -d --no-build --pull never`）：

1. **在可联网主机下载对应架构的完整离线包与校验清单**：
   - `x86_64 (amd64)`：`nebulaloom-offline-v2.10.3-linux-amd64.tar.gz`
   - `ARM64 (arm64)`：`nebulaloom-offline-v2.10.3-linux-arm64.tar.gz`
   - 校验清单：`SHA256SUMS-selfhost.txt`
   - 均可在 [GitHub Releases](https://github.com/nebulaloom/nebulaloom/releases/tag/v2.10.3) 获取。

2. **精确核验目标架构离线包的唯一 SHA-256（拒绝缺失或重复条目）**：
   ```bash
   set -euo pipefail
   FILE="nebulaloom-offline-v2.10.3-linux-amd64.tar.gz"
   test -f "$FILE"
   awk -v f="$FILE" '$2 == f || $2 == "*" f { print; n++ } END { if (n != 1) exit 1 }' SHA256SUMS-selfhost.txt | sha256sum -c -
   ```

3. **拷贝到离线主机后解压并零联网安装（ARM64 请将 `amd64` 替换为 `arm64`）**：
   ```bash
   mkdir -p nebulaloom-offline && tar -xzf nebulaloom-offline-v2.10.3-linux-amd64.tar.gz -C nebulaloom-offline
   cd nebulaloom-offline
   sudo bash install-selfhost.sh \
     --offline-tar ./nebulaloom-image-v2.10.3-linux-amd64.tar \
     --image ghcr.io/nebulaloom/nebulaloom:v2.10.3 \
     --expected-version 2.10.3 \
     --dir /opt/nebulaloom \
     --domain work.intranet.local
   ```

---

## 4. 公网 HTTPS 反向代理配置

Lite 容器默认绑定 `127.0.0.1:3100`。公网部署或启用跨站联邦协作时，必须在前端配置 TLS/HTTPS 反向代理。

### 方式 A：Caddy（自动申请续期 Let's Encrypt 证书，3 行配置）

```caddyfile
work.example.com {
    reverse_proxy 127.0.0.1:3100
}
```

### 方式 B：Nginx（含 WebSocket `/ws` 与大附件上传）

```nginx
server {
    listen 443 ssl http2;
    server_name work.example.com;

    ssl_certificate     /etc/ssl/nebulaloom.crt;
    ssl_certificate_key /etc/ssl/nebulaloom.key;
    client_max_body_size 64m;

    location /ws {
        proxy_pass http://127.0.0.1:3100;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 3600s;
    }

    location / {
        proxy_pass http://127.0.0.1:3100;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
    }
}
```

---

## 5. 维护窗口冷备份升级与真实数据回滚

Lite 版内置停机一致性升级脚本 `/opt/nebulaloom/scripts/upgrade-selfhost.sh`（小规模实例参考维护窗口约 15–60 秒，视数据体积与磁盘速度而定）。以下 `v2.9.X` 是占位符，请替换为实际目标标签，`--expected-version` 填不带 `v` 的版本。先单独安全备份 `.env` 与 `docker-compose.yml`。

### 在线镜像升级

```bash
sudo docker pull ghcr.io/nebulaloom/nebulaloom:v2.9.X && \
sudo bash /opt/nebulaloom/scripts/upgrade-selfhost.sh \
  ghcr.io/nebulaloom/nebulaloom:v2.9.X \
  --expected-version 2.9.X \
  --dir /opt/nebulaloom
```

### 严格离线包升级

```bash
sudo bash /opt/nebulaloom/scripts/upgrade-selfhost.sh \
  ghcr.io/nebulaloom/nebulaloom:v2.9.X \
  --expected-version 2.9.X \
  --offline-tar "$PWD/nebulaloom-image-v2.9.X-linux-amd64.tar" \
  --dir /opt/nebulaloom
```

**升级与回滚机制保证**：
1. 校验目标镜像为显式版本号（拒绝 `:latest`），升级前先**完整停服**，对 `data/`（含 PGlite `pgdata/` 与 `blobs/`）生成一致性冷备份归档与 `.sha256` 校验文件。`.env` 的脚本内副本仅为本次回滚临时保留，不在数据归档中。
2. 切换目标镜像启动，等待 `/api/ready` 返回 `ready: true` 且版本匹配。
3. **真实字节级数据回滚**：若新版本启动失败、迁移异常或健康检查超时，脚本会先确认失败容器已完整停止，**清空已被修改的 `data/` 并按字节原样恢复升级前冷备份**，切回旧版镜像并复检健康状态。
4. 无论成功、已回滚（`rollback_verified`）、回滚仍异常（`rollback_failed`）还是停服失败需人工介入（`manual_recovery_required`），均会如实写入 `/opt/nebulaloom/backups/last-upgrade-receipt.json`。

---

## 6. 日常备份、密钥保护、密码找回与安全模式

- **必须同时备份的数据与密钥**：
  1. `/opt/nebulaloom/data/`（包含 `pgdata/` 数据库与 `blobs/` 上传文件）；建议停服或定时冷备归档并同步异地。
  2. `/opt/nebulaloom/.env` 中的 **`NEBULALOOM_VAULT_MASTER_KEY`**。丢失该主密钥将导致 Vault 中加密保存的 AI Key、会议凭证与私聊加密数据无法解密，请务必单独安全保存。
- **核心数据导出（零锁定 + 隐私边界）**：
  站点管理员可通过 `GET /api/enterprise/data/export` 导出一致性（`REPEATABLE READ`）核心工作区 JSON 数据（严格排除成员私人单聊正文与私聊元数据），也可在「插件与安全中心」导出单插件数据。
- **管理员忘记密码找回（仅限本机容器运维，直接在精简生产镜像内运行）**：
  ```bash
  docker exec -it nebulaloom-lite node packages/server/dist/reset-password.js --username admin
  ```
  执行后会重置密码、使该账号旧会话全部失效并写入防篡改审计链。
- **安全模式排障**：
  若安装了异常第三方插件导致无法启动，在 `/opt/nebulaloom/.env` 中添加 `NEBULALOOM_SAFE_MODE=true` 后，**必须重建容器以重新载入 `.env`**（普通 `docker compose restart` 不会重载 `.env`）：
  ```bash
  cd /opt/nebulaloom && sudo docker compose up -d --force-recreate --pull never
  ```
  内核将仅加载官方核心插件，便于管理员登录后台停用或卸载问题插件；恢复正常后移除该环境变量并再次 `--force-recreate`。

---

## 7. 企业运维参考（PostgreSQL 16 + Redis 7 + S3）

对于需要独立外置数据库、Redis 实时总线与 S3 兼容对象存储（SeaweedFS / MinIO / AWS S3 / Cloudflare R2 / 腾讯云 COS / 阿里云 OSS）的团队，请参考仓库中的完整栈配置与运维脚本：

- 编排文件：[`deploy/cloud-ha/docker-compose.yml`](../deploy/cloud-ha/docker-compose.yml)
- 每日备份脚本（`flock` 防并发 + 原子写入 PostgreSQL `pg_dump -Fc` + `pg_restore -l` + SeaweedFS S3 归档校验 + 可选短暂暂停一致性快照 + 严格 `rclone` 异地同步）：[`deploy/cloud-ha/scripts/backup-cloud.sh`](../deploy/cloud-ha/scripts/backup-cloud.sh)
- 启动后通过 `/api/ready` 可验证 `dbDriver: "postgres"`、`eventBusDriver: "redis"`、`storageDriver: "s3"` 及 S3 实时探针状态。

### 宿主机托管升级队列（可选，仅限经过评审的 Linux Cloud-HA 站点）

仅适用于使用外置 PostgreSQL 的受控 Linux Cloud-HA 部署；严禁将 Docker Socket 挂载进应用容器。所有部署脚本、`.env`、镜像选择与备份必须保留在宿主机侧：

1. 对比并合入 `deploy/cloud-ha/scripts/` 中的三个脚本，提前在隔离环境演练 PostgreSQL + 对象存储 + 应用端到端恢复。
2. 仅将宿主机专用空目录（如 `/opt/nebulaloom-cloud/upgrade-queue`，容器 `node` 用户可写）挂载到应用容器 `/run/nl-upgrade`，并配置 `NEBULALOOM_UPGRADE_QUEUE_DIR=/run/nl-upgrade`。
3. 运维人员先在宿主机核验目标镜像，再执行 `bash scripts/arm-upgrade.sh <image:tag> <version>` 开启单次 10 分钟授权窗口。
4. 站点管理员在「设置 → 站点维护」输入目标版本二次确认触发升级，升级完成后核对 `/api/ready` 与实际版本号。

---

## 8. 诚实已知边界（Known Boundaries）

在投入生产前，请明确了解当前 `v2.9.x` 的真实能力边界：

1. **Lite 仅支持单机部署**：内置 PGlite 建议面向个人与约 1–50 人小团队（取决于具体负载），不支持多节点横向扩缩容；升级期间存在短暂维护窗口（小规模参考 15–60 秒）。
2. **PGlite → 外置 PostgreSQL 非零停机自动切换**：若后期团队增长需要切至 Cloud-HA（PG16 + Redis + S3），需安排维护窗口通过数据导出/迁移完成，不能仅改 `.env` 无缝热切换。
3. **数据流向边界**：默认情况下核心业务数据与 Vault 主密钥保存在自有基础设施；若主动启用外部 LLM API、跨站联邦协作或第三方插件，相关外部调用数据流向取决于你的具体配置。
4. **跨站联邦需要有效公网 HTTPS**：纯内网站点可独立运行全部核心内部协作功能（依赖公网的联邦、外部 OAuth/LLM 等除外），但与其他自建站或官方云互通跨站项目空间时，双方均需可验证的公网 HTTPS 域名。
5. **主密钥不可恢复**：`NEBULALOOM_VAULT_MASTER_KEY` 仅存于你的主机 `.env`，官方无权也无法代为找回。
6. **社区桌面端未公证说明**：当前社区构建的 macOS `.dmg` 尚未附加 Apple 付费公证签名；请务必从官方 GitHub Releases 核验 SHA-256 校验和后，在 macOS「系统设置 → 隐私与安全性」中确认放行安装。
7. **许可边界**：服务端与主体应用采用 `PolyForm-Noncommercial-1.0.0`（个人与非商用免费、源码公开可审计），插件 SDK（`@nebulaloom/protocol` / `@nebulaloom/sdk`）采用 MIT 协议；企业商业使用请另行获取商业授权。
