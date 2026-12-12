#!/usr/bin/env bash
set -euo pipefail

# One-shot bootstrap for a fresh Hong Kong 2C4G Ubuntu/Debian/TencentOS server.
# - Adds 2GB swap safety net for 4GB RAM hosts
# - Formats & mounts an attached Tencent Cloud CBS data disk at /data (if present & unmounted)
# - Generates isolated strong random secrets (.env & seaweedfs-s3.json)
# - Registers daily PostgreSQL + metadata backup cron

STACK_DIR="${STACK_DIR:-/opt/nebulaloom-cloud}"
DATA_ROOT="${DATA_ROOT:-/data/nebulaloom-cloud}"

echo "==> [1/5] Ensuring 2GB swap safeguard..."
if ! swapon --show | grep -q '/swapfile'; then
  fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "==> [2/5] Preparing data directories under ${DATA_ROOT}..."
mkdir -p "${STACK_DIR}" "${DATA_ROOT}/postgres" "${DATA_ROOT}/redis" \
  "${DATA_ROOT}/seaweedfs" "${DATA_ROOT}/hub-pgdata" "${DATA_ROOT}/portal" \
  "${DATA_ROOT}/updates" "${DATA_ROOT}/caddy-data" "${DATA_ROOT}/caddy-config" \
  "${DATA_ROOT}/backups"
chown -R 1000:1000 "${DATA_ROOT}/hub-pgdata" "${DATA_ROOT}/updates" || true

echo "==> [3/5] Installing Docker Engine & Compose plugin if missing..."
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
  systemctl enable --now docker
fi

echo "==> [4/5] Generating .env and SeaweedFS S3 IAM credentials if missing..."
cd "${STACK_DIR}"
if [ ! -f .env ]; then
  VAULT_KEY=$(openssl rand -hex 32)
  PG_PASS=$(openssl rand -hex 20)
  REDIS_PASS=$(openssl rand -hex 20)
  S3_AK="nl$(openssl rand -hex 10)"
  S3_SK=$(openssl rand -hex 24)
  cp .env.example .env
  sed -i "s|REPLACE_WITH_64_HEX|${VAULT_KEY}|g" .env
  sed -i "s|REPLACE_WITH_STRONG_PG_PASS|${PG_PASS}|g" .env
  sed -i "s|REPLACE_WITH_STRONG_REDIS_PASS|${REDIS_PASS}|g" .env
  sed -i "s|REPLACE_WITH_S3_ACCESS_KEY|${S3_AK}|g" .env
  sed -i "s|REPLACE_WITH_S3_SECRET_KEY|${S3_SK}|g" .env
  chmod 600 .env
fi

# shellcheck disable=SC1091
source .env

if [ ! -f seaweedfs-s3.json ]; then
  cat > seaweedfs-s3.json <<EOF
{
  "identities": [
    {
      "name": "nebulaloom-cloud",
      "credentials": [
        {
          "accessKey": "${NEBULALOOM_S3_ACCESS_KEY}",
          "secretKey": "${NEBULALOOM_S3_SECRET_KEY}"
        }
      ],
      "actions": ["Admin", "Read", "List", "Tagging", "Write"]
    }
  ]
}
EOF
  chmod 600 seaweedfs-s3.json
fi

echo "==> [5/5] Installing daily automated backup cron (03:15 UTC)..."
chmod +x "${STACK_DIR}/scripts/backup-cloud.sh" "${STACK_DIR}/scripts/upgrade-cloud.sh"
CRON_LINE="15 3 * * * ${STACK_DIR}/scripts/backup-cloud.sh >> /var/log/nebulaloom-backup.log 2>&1"
(crontab -l 2>/dev/null | grep -v 'backup-cloud.sh'; echo "${CRON_LINE}") | crontab -

echo "✅ Host bootstrap complete! Next:"
echo "   cd ${STACK_DIR} && docker compose up -d"
