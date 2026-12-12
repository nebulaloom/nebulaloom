#!/usr/bin/env bash
set -euo pipefail

# Daily backup for NebulaLoom Official Cloud HA stack:
# - PostgreSQL custom-format compressed dump (fast parallel pg_restore on any cloud PG)
# - Retains 14 daily snapshots locally
# - Optional: off-site sync to Tencent COS / Cloudflare R2 via rclone when RCLONE_BACKUP_REMOTE is set

STACK_DIR="${STACK_DIR:-/opt/nebulaloom-cloud}"
# shellcheck disable=SC1091
source "${STACK_DIR}/.env"

BACKUP_DIR="${DATA_ROOT:-/data/nebulaloom-cloud}/backups"
STAMP=$(date -u +"%Y%m%d-%H%M%S")
mkdir -p "${BACKUP_DIR}"

PG_FILE="${BACKUP_DIR}/pg-${POSTGRES_DB:-nebulaloom_cloud}-${STAMP}.dump"
echo "[${STAMP}] Dumping PostgreSQL database..."
docker exec nebulaloom-cloud-pg pg_dump -U "${POSTGRES_USER:-nebulaloom}" -d "${POSTGRES_DB:-nebulaloom_cloud}" -Fc > "${PG_FILE}"
chmod 600 "${PG_FILE}"
ls -lh "${PG_FILE}"

# Prune local PG dumps older than 14 days
find "${BACKUP_DIR}" -name 'pg-*.dump' -mtime +14 -delete

# Optional off-site sync (e.g. RCLONE_BACKUP_REMOTE="cos:nebulaloom-backups/hk-cloud")
if [ -n "${RCLONE_BACKUP_REMOTE:-}" ] && command -v rclone >/dev/null 2>&1; then
  echo "[${STAMP}] Syncing backups to ${RCLONE_BACKUP_REMOTE}..."
  rclone copy "${PG_FILE}" "${RCLONE_BACKUP_REMOTE}/postgres/"
fi

echo "[${STAMP}] Backup completed."
