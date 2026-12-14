#!/usr/bin/env bash
set -euo pipefail
umask 077

# Daily backup for NebulaLoom Official Cloud HA stack:
# - Concurrency-guarded via flock (cron & manual runs never collide)
# - Strict OBJECT_BACKUP_MODE enum: seaweedfs-local | external
# - TRUE physical atomic batch commit on the same filesystem:
#   All artifacts (pg dump, SeaweedFS tar, batch.json) are staged & verified inside
#   ${BACKUP_DIR}/.staging-${STAMP}.$$, synced off-site if configured, and then committed
#   by ONE single atomic directory rename -> ${BACKUP_DIR}/batch-${STAMP}.
#   On any error before rename, trap cleanup removes the entire staging directory cleanly!
# - Retention prunes strictly by committed batch-* directory (zero orphan partial batches).

LOCK_FILE="${BACKUP_LOCK_FILE:-/tmp/nebulaloom-cloud-backup.lock}"
if command -v flock >/dev/null 2>&1; then
  exec 9>"${LOCK_FILE}"
  if ! flock -n 9; then
    echo "ERROR: Another backup-cloud.sh run is already in progress (${LOCK_FILE})." >&2
    exit 1
  fi
fi

STACK_DIR="${STACK_DIR:-/opt/nebulaloom-cloud}"
# shellcheck disable=SC1091
source "${STACK_DIR}/.env"

DATA_ROOT_DIR="${DATA_ROOT:-/data/nebulaloom-cloud}"
BACKUP_DIR="${DATA_ROOT_DIR}/backups"
OBJECT_BACKUP_MODE="${OBJECT_BACKUP_MODE:-seaweedfs-local}"
PAUSE_FOR_CONSISTENT_SNAPSHOT="${PAUSE_FOR_CONSISTENT_SNAPSHOT:-false}"
KEEP_BATCHES="${BACKUP_KEEP_BATCHES:-14}"
STAMP=$(date -u +"%Y%m%d-%H%M%S")
mkdir -p "${BACKUP_DIR}"

if [[ "${OBJECT_BACKUP_MODE}" != "seaweedfs-local" && "${OBJECT_BACKUP_MODE}" != "external" ]]; then
  echo "ERROR: Invalid OBJECT_BACKUP_MODE='${OBJECT_BACKUP_MODE}' (expected 'seaweedfs-local' or 'external')." >&2
  exit 2
fi

S3_DIR="${DATA_ROOT_DIR}/seaweedfs"
STAGING_DIR="${BACKUP_DIR}/.staging-${STAMP}.$$"
FINAL_BATCH_DIR="${BACKUP_DIR}/batch-${STAMP}"
PG_BASENAME="pg-${POSTGRES_DB:-nebulaloom_cloud}-${STAMP}.dump"
S3_BASENAME="s3-seaweedfs-${STAMP}.tar.gz"
APP_PAUSED="false"
WAS_PAUSED="false"

cleanup() {
  rm -rf "${STAGING_DIR}" 2>/dev/null || true
  if [[ "${APP_PAUSED}" == "true" ]]; then
    docker unpause nebulaloom-cloud >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [[ -n "${RCLONE_BACKUP_REMOTE:-}" ]]; then
  command -v rclone >/dev/null 2>&1 || {
    echo "ERROR: RCLONE_BACKUP_REMOTE is configured (${RCLONE_BACKUP_REMOTE}) but rclone is not installed." >&2
    exit 1
  }
fi

if [[ "${OBJECT_BACKUP_MODE}" == "seaweedfs-local" && ! -d "${S3_DIR}" ]]; then
  echo "ERROR: OBJECT_BACKUP_MODE=seaweedfs-local requires existing SeaweedFS directory: ${S3_DIR}" >&2
  exit 1
fi

mkdir -p "${STAGING_DIR}"
chmod 700 "${STAGING_DIR}"

if [[ "${PAUSE_FOR_CONSISTENT_SNAPSHOT}" == "true" ]]; then
  echo "[${STAMP}] Briefly pausing nebulaloom-cloud for coordinated PG + SeaweedFS backup..."
  docker pause nebulaloom-cloud >/dev/null
  APP_PAUSED="true"
  WAS_PAUSED="true"
fi

echo "[${STAMP}] Dumping PostgreSQL database (${POSTGRES_DB:-nebulaloom_cloud})..."
docker exec nebulaloom-cloud-pg pg_dump -U "${POSTGRES_USER:-nebulaloom}" -d "${POSTGRES_DB:-nebulaloom_cloud}" -Fc > "${STAGING_DIR}/${PG_BASENAME}"
chmod 600 "${STAGING_DIR}/${PG_BASENAME}"
docker exec -i nebulaloom-cloud-pg pg_restore -l < "${STAGING_DIR}/${PG_BASENAME}" >/dev/null
PG_BYTES="$(wc -c < "${STAGING_DIR}/${PG_BASENAME}" | tr -d '[:space:]')"

S3_BYTES=0
S3_ARCHIVE_VERIFIED="false"
if [[ "${OBJECT_BACKUP_MODE}" == "seaweedfs-local" ]]; then
  echo "[${STAMP}] Archiving SeaweedFS S3 data (${S3_DIR})..."
  # Strict tar exit=0 check: never treat mutating mid-read archives (exit 1) as verified!
  if ! tar -czf "${STAGING_DIR}/${S3_BASENAME}" -C "${DATA_ROOT_DIR}" seaweedfs; then
    echo "ERROR: SeaweedFS archive failed or mutated during read; staging directory will be discarded." >&2
    exit 1
  fi
  chmod 600 "${STAGING_DIR}/${S3_BASENAME}"
  tar -tzf "${STAGING_DIR}/${S3_BASENAME}" >/dev/null
  S3_BYTES="$(wc -c < "${STAGING_DIR}/${S3_BASENAME}" | tr -d '[:space:]')"
  S3_ARCHIVE_VERIFIED="true"
fi

if [[ "${APP_PAUSED}" == "true" ]]; then
  docker unpause nebulaloom-cloud >/dev/null
  APP_PAUSED="false"
fi

# Off-site sync BEFORE atomic batch commit (failure discards staging dir cleanly)
OFFSITE_CONFIGURED="false"
OFFSITE_VERIFIED="false"
if [[ -n "${RCLONE_BACKUP_REMOTE:-}" ]]; then
  OFFSITE_CONFIGURED="true"
  echo "[${STAMP}] Syncing batch ${STAMP} to ${RCLONE_BACKUP_REMOTE}..."
  rclone copy "${STAGING_DIR}/${PG_BASENAME}" "${RCLONE_BACKUP_REMOTE}/batch-${STAMP}/"
  if [[ "${OBJECT_BACKUP_MODE}" == "seaweedfs-local" ]]; then
    rclone copy "${STAGING_DIR}/${S3_BASENAME}" "${RCLONE_BACKUP_REMOTE}/batch-${STAMP}/"
  fi
  OFFSITE_VERIFIED="true"
fi

COORDINATED_APP_PAUSE="false"
if [[ "${WAS_PAUSED}" == "true" ]]; then
  COORDINATED_APP_PAUSE="true"
fi

# Write batch manifest inside staging dir, then commit ENTIRE batch with ONE atomic rename (refusing collision/nesting!)
printf '{"backupId":"%s","verifiedAt":"%s","pgFile":"%s","pgBytes":%s,"s3File":"%s","s3Bytes":%s,"objectBackupMode":"%s","s3ArchiveVerified":%s,"coordinatedAppPause":%s,"offsiteConfigured":%s,"offsiteVerified":%s}\n' \
  "${STAMP}" "$(date -u +%FT%TZ)" "${PG_BASENAME}" "${PG_BYTES}" \
  "$([[ "${OBJECT_BACKUP_MODE}" == "seaweedfs-local" ]] && echo "${S3_BASENAME}" || echo "")" \
  "${S3_BYTES}" "${OBJECT_BACKUP_MODE}" "${S3_ARCHIVE_VERIFIED}" "${COORDINATED_APP_PAUSE}" \
  "${OFFSITE_CONFIGURED}" "${OFFSITE_VERIFIED}" > "${STAGING_DIR}/batch.json"
chmod 600 "${STAGING_DIR}/batch.json"

# Kernel-atomic RENAME_NOREPLACE commit via Linux libc.renameat2 (zero TOCTOU, refuses existing file/empty-dir/nesting; no mv fallback!)
python3 - "${STAGING_DIR}" "${FINAL_BATCH_DIR}" <<'PY'
import ctypes, errno, os, sys
AT_FDCWD = -100
RENAME_NOREPLACE = 1
src = os.fsencode(sys.argv[1])
dst = os.fsencode(sys.argv[2])
libc = ctypes.CDLL(None, use_errno=True)
if not hasattr(libc, "renameat2"):
    print("ERROR: libc.renameat2 unavailable on this host; refusing non-atomic fallback.", file=sys.stderr)
    sys.exit(1)
libc.renameat2.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
libc.renameat2.restype = ctypes.c_int
rc = libc.renameat2(AT_FDCWD, src, AT_FDCWD, dst, RENAME_NOREPLACE)
if rc != 0:
    err = ctypes.get_errno()
    print(f"ERROR: atomic renameat2(RENAME_NOREPLACE) failed ({errno.errorcode.get(err, err)}: {os.strerror(err)})", file=sys.stderr)
    sys.exit(1)
PY
ls -lh "${FINAL_BATCH_DIR}"

# Keep kind="pg_dump" and bytes for strict backward compatibility with maintenance.ts
UPDATES="${DATA_ROOT_DIR}/updates"
if [[ -d "${UPDATES}" ]]; then
  receipt=$(mktemp "${UPDATES}/.receipt.XXXXXX")
  printf '{"backupId":"%s","batchDir":"batch-%s","verifiedAt":"%s","kind":"pg_dump","bytes":%s,"pgArchiveVerified":true,"objectBackupMode":"%s","s3Bytes":%s,"s3ArchiveVerified":%s,"coordinatedAppPause":%s,"localBackupVerified":true,"offsiteConfigured":%s,"offsiteVerified":%s}\n' \
    "${STAMP}" "${STAMP}" "$(date -u +%FT%TZ)" "${PG_BYTES}" "${OBJECT_BACKUP_MODE}" "${S3_BYTES}" "${S3_ARCHIVE_VERIFIED}" "${COORDINATED_APP_PAUSE}" "${OFFSITE_CONFIGURED}" "${OFFSITE_VERIFIED}" > "${receipt}"
  chmod 644 "${receipt}"
  mv -f "${receipt}" "${UPDATES}/.backup-receipt.json"
fi

# Atomic directory-level retention (strictly keeps latest N committed batch-* directories!)
shopt -s nullglob
BATCH_DIRS=( "${BACKUP_DIR}"/batch-* )
shopt -u nullglob
COMMITTED_DIRS=()
for d in "${BATCH_DIRS[@]}"; do
  [[ -d "$d" && -f "${d}/batch.json" ]] && COMMITTED_DIRS+=("$d")
done
if [[ ${#COMMITTED_DIRS[@]} -gt "${KEEP_BATCHES}" ]]; then
  mapfile -t OLD_DIRS < <(ls -1dt "${COMMITTED_DIRS[@]}" | tail -n +"$((KEEP_BATCHES + 1))")
  for od in "${OLD_DIRS[@]}"; do
    rm -rf "$od"
  done
fi

echo "[${STAMP}] Atomic batch backup committed: ${FINAL_BATCH_DIR} (pgBytes=${PG_BYTES}, s3Bytes=${S3_BYTES}, s3ArchiveVerified=${S3_ARCHIVE_VERIFIED}, coordinatedAppPause=${COORDINATED_APP_PAUSE}, offsiteVerified=${OFFSITE_VERIFIED})."
