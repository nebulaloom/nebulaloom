#!/usr/bin/env bash
set -euo pipefail

# One-shot bootstrap for a fresh Hong Kong 2C4G Ubuntu/Debian/TencentOS server.
# - Adds 2GB swap safety net for 4GB RAM hosts
# - Formats & mounts an attached Tencent Cloud CBS data disk at /data (if present & unmounted)
# - Generates isolated strong random secrets (.env & seaweedfs-s3.json)
# - Registers daily PostgreSQL + metadata backup cron

STACK_DIR="${STACK_DIR:-/opt/nebulaloom-cloud}"
DATA_ROOT="${DATA_ROOT:-/data/nebulaloom-cloud}"

echo "==> [1/6] Ensuring 2GB swap safeguard..."
if ! swapon --show | grep -q '/swapfile'; then
  fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "==> [2/6] Checking and mounting attached CBS data disk at /data..."
mkdir -p /data
if ! mountpoint -q /data; then
  DATA_DISK=""
  for cand in /dev/vdb /dev/sdb /dev/nvme1n1; do
    if [ -b "$cand" ] && ! lsblk -no MOUNTPOINT "$cand" | grep -q '/'; then
      DATA_DISK="$cand"
      break
    fi
  done
  if [ -n "$DATA_DISK" ]; then
    echo "    Found attached data disk: ${DATA_DISK}"
    if ! blkid "$DATA_DISK" >/dev/null 2>&1; then
      echo "    Formatting ${DATA_DISK} as ext4 (1% reserved for data volume)..."
      mkfs.ext4 -F -m 1 "$DATA_DISK"
    fi
    UUID=$(blkid -s UUID -o value "$DATA_DISK")
    grep -q "${UUID}" /etc/fstab || echo "UUID=${UUID} /data ext4 defaults,noatime,nofail 0 2" >> /etc/fstab
    mount /data
    echo "    Mounted ${DATA_DISK} (UUID=${UUID}) on /data:"
    df -h /data
  else
    echo "    No separate unmounted data disk detected; using root filesystem /data."
  fi
else
  echo "    /data is already mounted:"
  df -h /data
fi

echo "==> [3/6] Preparing data directories under ${DATA_ROOT}..."
mkdir -p "${STACK_DIR}" "${DATA_ROOT}/postgres" "${DATA_ROOT}/redis" \
  "${DATA_ROOT}/seaweedfs" "${DATA_ROOT}/hub-pgdata" "${DATA_ROOT}/portal" \
  "${DATA_ROOT}/updates" "${DATA_ROOT}/caddy-data" "${DATA_ROOT}/caddy-config" \
  "${DATA_ROOT}/backups"
chown -R 1000:1000 "${DATA_ROOT}/hub-pgdata" "${DATA_ROOT}/updates" || true

echo "==> [4/6] Installing Docker Engine & Compose plugin if missing..."
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
  systemctl enable --now docker
fi

echo "==> [5/6] Generating .env and SeaweedFS S3 IAM credentials if missing..."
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
  chown 1000:1000 seaweedfs-s3.json
  chmod 600 seaweedfs-s3.json
fi

echo "==> [6/6] Installing daily automated backup cron (03:15 UTC)..."
chmod +x "${STACK_DIR}/scripts/backup-cloud.sh" "${STACK_DIR}/scripts/upgrade-cloud.sh"
CRON_LINE="15 3 * * * ${STACK_DIR}/scripts/backup-cloud.sh >> /var/log/nebulaloom-backup.log 2>&1"
(crontab -l 2>/dev/null | grep -v 'backup-cloud.sh'; echo "${CRON_LINE}") | crontab -

echo "✅ Host bootstrap complete! Next:"
echo "   cd ${STACK_DIR} && docker compose up -d"
