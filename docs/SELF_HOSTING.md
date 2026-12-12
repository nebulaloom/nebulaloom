# NebulaLoom 自部署与扩容运维指南 (Self-Hosting Guide)

NebulaLoom 的设计原则是 **「小团队 1 分钟零依赖跑起来，大企业改环境变量无痛扩容到多节点高可用」**，全程无需修改一行源码。

---

## 1. 部署模式选型

| 规模 | 推荐模式 | 数据库 | 对象存储 | 实时总线与在线态 | 推荐配置 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 个人 / 试用 | 本机 Node.js (`pnpm start`) | 内置 PGlite | `local-fs` 磁盘直存 | 内存 | 1 vCPU / 1 GB RAM |
| 1–100 人团队 | Docker Compose **Lite（默认）** | 内置 PGlite | `local-fs` 磁盘直存 | 内存 | 2 vCPU / 2 GB RAM |
| 100–10,000+ 人企业 | Docker Compose **HA (`--profile ha`)** | PostgreSQL 16 集群 | MinIO / AWS S3 / R2 / 阿里云 OSS / 腾讯云 COS | Redis 7（Pub/Sub + Ephemeral TTL） | 4+ vCPU / 8+ GB RAM（支持多节点横向扩展） |

---

## 2. 一分钟极速部署（Lite 单机版）

适合个人与中小团队，一条命令即可启动全部核心工作台（组织认证、团队消息、OA 审批、看板、知识库文档/表格/PDF、音视频会议、机器人集成与 AI Harness）：

```bash
git clone https://github.com/nebulaloom/nebulaloom.git
cd nebulaloom

# 1. 生成生产环境配置与加密主密钥
cp .env.example .env
sed -i.bak "s/replace-with-64-char-hex-secret-in-production/$(openssl rand -hex 32)/" .env

# 2. 启动 NebulaLoom（首次构建约 1-2 分钟）
docker compose up -d --build

# 3. 检查健康状态（应返回 ok: true 且 storageDriver: "local-fs"）
curl http://127.0.0.1:3100/api/health
```

首次访问 `http://你的域名`（或本地 `http://127.0.0.1:3100`）时，页面会引导创建第一位 **超级管理员（Owner）** 账号。

> **同时自建企业私有插件市场 Hub**：
> ```bash
> docker compose --profile hub up -d --build
> ```
> 私有 Hub 将运行在 `3200` 端口，可在 `.env` 中将 `NEBULALOOM_HUB_URL=http://nebulaloom-hub:3200`（或你的公网 Hub 域名）。

---

## 3. 企业高可用与横向扩容（HA 模式）

当人数增长、需要多副本无状态部署或大附件海量存储时，只需取消 `.env` 中 **Enterprise HA Mode** 段的注释并启用 `--profile ha`：

```env
NEBULALOOM_DB_URL=postgres://nebulaloom:your_strong_password@postgres:5432/nebulaloom
NEBULALOOM_REDIS_URL=redis://redis:6379
NEBULALOOM_STORAGE_DRIVER=s3
NEBULALOOM_S3_ENDPOINT=http://minio:9000
NEBULALOOM_S3_BUCKET=nebulaloom
NEBULALOOM_S3_REGION=us-east-1
NEBULALOOM_S3_ACCESS_KEY=nebulaloom
NEBULALOOM_S3_SECRET_KEY=your_minio_secret
```

```bash
docker compose --profile ha up -d --build
```

启动后访问 `/api/health` 可确认全部后端驱动已自动切换：
```json
{
  "ok": true,
  "dbDriver": "postgres",
  "eventBusDriver": "redis",
  "ephemeralDriver": "redis",
  "storageDriver": "s3"
}
```

### 对象存储驱动说明（`cap:storage/v1`）

- **`local-fs`（默认）**：二进制文件按工作空间与哈希分片直接落盘到 `/data/blobs`（零 Base64 数据库膨胀），原生支持 O(chunk) 磁盘区间读取与 HTTP `206 Partial Content` 音视频拖动播放。
- **`s3`（SigV4 原生协议）**：零额外 SDK 依赖，直接兼容 **AWS S3、MinIO、SeaweedFS、Cloudflare R2、阿里云 OSS、腾讯云 COS**（Path-Style Endpoint）。
- **`db`（兼容历史）**：内联存储在 `core_storage_blobs` 表中。即使从 `db` 升级到 `local-fs` 或 `s3`，历史已上传文件依然自动透明兼容读取，无需迁移停机。

---

## 4. 公网 HTTPS 反向代理配置

NebulaLoom 容器默认绑定 `127.0.0.1:3100`，生产环境强烈建议前置 Nginx 或 Caddy 终结 TLS/HTTPS。

### 方式 A：Caddy（自动申请续期 Let's Encrypt 证书，3 行配置）

```caddyfile
nebulaloom.example.com {
    reverse_proxy 127.0.0.1:3100
}
```

### 方式 B：Nginx（含 WebSocket `/ws` 与大文件上传）

```nginx
server {
    listen 443 ssl http2;
    server_name nebulaloom.example.com;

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

## 5. 备份、升级与安全模式排障

- **数据目录**：单机版所有数据位于容器 `/data` 卷（`pgdata/` 数据库 + `blobs/` 文件存储）。升级镜像时请务必保留该持久化卷与 `.env` 中的 `NEBULALOOM_VAULT_MASTER_KEY`（丢失主密钥将导致 Vault 中已加密保存的模型/会议密钥无法解密）。
- **安全模式恢复**：如果安装了异常第三方插件导致启动异常，可通过 `NEBULALOOM_SAFE_MODE=true`（或命令行 `--safe-mode`）启动，内核将仅启用官方核心插件，便于管理员在「插件与安全中心」中停用或隔离问题插件。
- **零数据锁定**：每个已启用插件均支持在「插件与安全中心」一键导出标准 JSON 业务数据。

## v1.8 · Managed upgrade confirmation (opt-in)

Only for reviewed Linux cloud-ha Compose installations using PostgreSQL. Other installations remain read-only. Never expose a Docker socket to the server. Keep the deployment scripts, `.env`, Docker credentials, backups and image selection on the operator host. The web service must not have write access to those paths.

1. Compare and merge the three `deploy/cloud-ha/scripts` files with host customizations. Make a separate copy of the configuration, keys, database and object store and rehearse a restore. The script verifies a PostgreSQL archive listing, not a full restore.
2. Bind only a dedicated empty directory (`/opt/nebulaloom-cloud/upgrade-queue`, writable by the container's node user) to `/run/nl-upgrade` on `nebulaloom-cloud`. Set `NEBULALOOM_UPGRADE_QUEUE_DIR=/run/nl-upgrade` in that container. Keep the updates mount read-only and separate. Never mount the host stack directory or use a public web directory as the queue. Restart the application at a maintenance window.
3. Verify and preload a version-specific image. The operator must trust it and the writable queue's application container; the queue is a trigger, not an authentication boundary against a compromised container. Run `bash scripts/arm-upgrade.sh nebulaloom-app:1.9.0 1.9.0` (example only) on the host for a single 10-minute window. This authorizes exactly the chosen local image, not a client-supplied command. Make sure no other deployment is running.
4. A signed-in site administrator opens Settings → Site maintenance, enters the target, checks plugin compatibility and backup age, then types the target version again. Refresh after reconnection. HTTP 202 means queued **only**. Verify `/api/health`, logs and the actual version. The host attempts image rollback on failed health checks. Do not downgrade through incompatible database migrations. Nothing runs permanently; an expired window needs fresh operator approval.
