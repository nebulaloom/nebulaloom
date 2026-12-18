#!/usr/bin/env bash
# NebulaLoom v2.9.0 Lite Maintenance-Window Cold-Backup Upgrader with Real Data Restoration Rollback
#
# Honest Guarantees (Lite Single-Node Maintenance Window):
# 1. Stops the running service BEFORE taking a cold backup of `data/` (clean PGlite flush, zero hot-tar).
# 2. Verifies archive readability (`tar -tzf`) and SHA-256 checksum BEFORE touching the target image.
# 3. Supports strict air-gapped `--offline-tar` mode (zero network pulls).
# 4. Verifies new version passes `/api/ready` (live DB + blob + core plugins) AND optional `--expected-version`.
# 5. On ANY failure, stops the failed new container, WIPES mutated/migrated `data/`, RESTORES `data/`
#    byte-for-byte from the verified cold backup, restarts the previous image, and verifies `/api/ready`.
# 6. Writes honest granular status in backups/last-upgrade-receipt.json:
#      upgraded | rollback_verified | rollback_failed | manual_recovery_required
set -euo pipefail
umask 077

STACK_DIR="${STACK_DIR:-/opt/nebulaloom}"
SERVICE_NAME="${SERVICE_NAME:-nebulaloom}"
CONTAINER_NAME="${CONTAINER_NAME:-nebulaloom-lite}"
READY_URL="${READY_URL:-}"
EXPECTED_VERSION="${EXPECTED_VERSION:-}"
OFFLINE_TAR=""
HEALTH_TIMEOUT_SEC="${HEALTH_TIMEOUT_SEC:-45}"
TARGET_IMAGE=""

# Injectable lifecycle hooks for automated clean-room verification
STOP_HOOK="${NEBULALOOM_UPGRADE_STOP_HOOK:-}"
APPLY_HOOK="${NEBULALOOM_UPGRADE_APPLY_HOOK:-}"
HEALTH_HOOK="${NEBULALOOM_UPGRADE_HEALTH_HOOK:-}"
CURRENT_IMAGE_OVERRIDE="${NEBULALOOM_UPGRADE_CURRENT_IMAGE:-}"

usage() {
  cat <<'EOF'
Usage: upgrade-selfhost.sh <image:tag> [options]
  --dir <path>             Lite stack directory (default: /opt/nebulaloom)
  --service <name>         Compose service name (default: nebulaloom)
  --container <name>       Container name (default: nebulaloom-lite)
  --ready-url <url>        Readiness endpoint URL (default: http://127.0.0.1:3100/api/ready)
  --expected-version <v>   Verify /api/ready reports this exact version (optional)
  --offline-tar <file>     Strict offline upgrade from local image tarball (zero network pulls)
  --timeout <sec>          Readiness wait timeout seconds (default: 45)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) STACK_DIR="${2:-/opt/nebulaloom}"; shift 2 ;;
    --service) SERVICE_NAME="${2:-nebulaloom}"; shift 2 ;;
    --container) CONTAINER_NAME="${2:-nebulaloom-lite}"; shift 2 ;;
    --ready-url|--health-url) READY_URL="${2:-http://127.0.0.1:3100/api/ready}"; shift 2 ;;
    --expected-version) EXPECTED_VERSION="${2:-}"; shift 2 ;;
    --offline-tar) OFFLINE_TAR="${2:-}"; shift 2 ;;
    --timeout) HEALTH_TIMEOUT_SEC="${2:-45}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "Unknown option: $1" >&2; usage; exit 2 ;;
    *)
      if [[ -z "$TARGET_IMAGE" ]]; then TARGET_IMAGE="$1"; shift; else echo "Unexpected arg: $1" >&2; exit 2; fi
      ;;
  esac
done

if [[ -z "$TARGET_IMAGE" ]] || [[ ! "$TARGET_IMAGE" =~ ^[a-zA-Z0-9][a-zA-Z0-9./:-]*:[A-Za-z0-9_.-]+$ ]] || [[ "$TARGET_IMAGE" == *:latest ]]; then
  echo "ERROR: Specify a concrete versioned image tag (e.g. nebulaloom-app:2.9.0, never :latest)." >&2
  exit 2
fi

if [[ -n "$OFFLINE_TAR" && "$OFFLINE_TAR" != /* ]]; then OFFLINE_TAR="$PWD/$OFFLINE_TAR"; fi
cd "$STACK_DIR"
test -f .env && test ! -L .env || { echo "ERROR: .env missing in ${STACK_DIR}" >&2; exit 2; }
if [[ -z "$READY_URL" ]]; then
  ENV_PORT="$(awk -F= '/^NEBULALOOM_PORT=/{print $2; exit}' .env || true)"
  READY_URL="http://127.0.0.1:${ENV_PORT:-3100}/api/ready"
fi
mkdir -p backups

LOCK_DIR="${STACK_DIR}/.upgrade-lock"
mkdir "$LOCK_DIR" || { echo "ERROR: Another upgrade is already running (${LOCK_DIR})" >&2; exit 3; }
cleanup_lock() { rm -f "${LOCK_DIR}/next.env" "${LOCK_DIR}/prev.env" "${LOCK_DIR}/probe-body.json"; rmdir "${LOCK_DIR}" 2>/dev/null || true; }
trap cleanup_lock EXIT

hash_cmd() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$@"
  else
    shasum -a 256 "$@"
  fi
}

compute_data_hash() {
  if [[ -d "${STACK_DIR}/data" ]]; then
    (
      cd "${STACK_DIR}/data"
      files=$(find . -type f | sort)
      if [[ -z "$files" ]]; then
        echo "empty"
      else
        printf '%s\n' "$files" | while IFS= read -r f; do hash_cmd "$f"; done | hash_cmd | awk '{print $1}'
      fi
    )
  else
    echo "empty"
  fi
}

write_receipt() {
  local status="$1"
  local msg="$2"
  local post_hash="$3"
  local restored="$4"
  local unchanged="false"
  [[ "$PRE_DATA_HASH" == "$post_hash" ]] && unchanged="true"
  local receipt_file="${STACK_DIR}/backups/last-upgrade-receipt.json"
  cat > "${receipt_file}" <<EOF
{"status":"${status}","timestamp":"$(date -u +%FT%TZ)","previousImage":"${PREVIOUS_IMAGE}","targetImage":"${TARGET_IMAGE}","backupPath":"${BACKUP_FILE}","backupSha256":"${BACKUP_SHA256}","dataRestoredFromBackup":${restored},"preDataHash":"${PRE_DATA_HASH}","postDataHash":"${post_hash}","dataMatchesColdBackup":${unchanged},"message":"${msg}"}
EOF
  chmod 600 "${receipt_file}"
}

stop_service() {
  if [[ -n "$STOP_HOOK" ]]; then
    bash -c "$STOP_HOOK" -- "$SERVICE_NAME"
    return $?
  elif [[ -n "$APPLY_HOOK" ]]; then
    return 0
  else
    docker compose stop "$SERVICE_NAME" || return 1
    local running err_out
    if ! running="$(docker inspect -f '{{.State.Running}}' "$CONTAINER_NAME" 2>/dev/null)"; then
      # Fail-closed: only treat confirmed non-existent container as stopped; any docker error fails!
      err_out="$(docker inspect -f '{{.State.Running}}' "$CONTAINER_NAME" 2>&1 || true)"
      if printf '%s' "$err_out" | grep -qiE 'no such (object|container)'; then
        return 0
      fi
      return 1
    fi
    [[ "$running" == "false" ]]
    return $?
  fi
}

apply_image() {
  local img="$1"
  if [[ -n "$APPLY_HOOK" ]]; then
    bash -c "$APPLY_HOOK" -- "$img"
  else
    NEBULALOOM_IMAGE="$img" docker compose up -d --no-deps --no-build --pull never "$SERVICE_NAME"
  fi
}

check_ready() {
  local img="$1"
  local expected_v="$2"
  local allow_legacy_health="${3:-false}"
  if [[ -n "$HEALTH_HOOK" ]]; then
    bash -c "$HEALTH_HOOK" -- "$img" "$expected_v" "$allow_legacy_health"
    return $?
  fi
  # Verify live container actually runs the expected image identity
  local actual_img
  actual_img="$(docker inspect -f '{{.Config.Image}}' "$CONTAINER_NAME" 2>/dev/null || true)"
  [[ -n "$actual_img" && "$actual_img" == "$img" ]] || return 1

  local tmp_body="${LOCK_DIR}/probe-body.json"
  local http_code
  http_code="$(curl -sS --connect-timeout 3 --max-time 5 -o "$tmp_body" -w '%{http_code}' "$READY_URL" 2>/dev/null || echo "000")"
  local body=""
  if [[ -f "$tmp_body" ]]; then
    body="$(cat "$tmp_body" 2>/dev/null || true)"
    rm -f "$tmp_body"
  fi
  if [[ "$http_code" == "200" ]] && printf '%s' "$body" | grep -qF '"ready":true'; then
    if [[ -n "$expected_v" ]]; then
      printf '%s' "$body" | grep -qF "\"version\":\"${expected_v}\"" || return 1
    fi
    return 0
  fi

  # Backward compatibility ONLY when rolling back to pre-v2.9.0 images (e.g. v2.8.1) lacking /api/ready
  # (Pre-v2.9.0 servers return either HTTP 404 or SPA HTML 200 without JSON '"ready":'; never masks 503!)
  if [[ "$allow_legacy_health" == "true" ]]; then
    if [[ "$http_code" == "404" ]] || { [[ "$http_code" == "200" ]] && ! printf '%s' "$body" | grep -qF '"ready":'; }; then
      local legacy_url="${READY_URL%/api/ready}/api/health"
      local legacy_body
      legacy_body="$(curl -sf --connect-timeout 3 --max-time 5 "$legacy_url" 2>/dev/null || true)"
      [[ -n "$legacy_body" ]] && printf '%s' "$legacy_body" | grep -qF '"ok":true' && return 0
    fi
  fi
  return 1
}

# 1. Detect current running image & save exact previous .env
if [[ -n "$CURRENT_IMAGE_OVERRIDE" ]]; then
  PREVIOUS_IMAGE="$CURRENT_IMAGE_OVERRIDE"
else
  PREVIOUS_IMAGE="$(awk -F= '/^NEBULALOOM_IMAGE=/{print $2; exit}' .env || true)"
  if [[ -z "$PREVIOUS_IMAGE" ]]; then
    PREVIOUS_IMAGE="$(docker inspect -f '{{.Config.Image}}' "$CONTAINER_NAME" 2>/dev/null || true)"
  fi
fi
if [[ -z "$PREVIOUS_IMAGE" ]]; then
  echo "ERROR: Unable to determine previous image for rollback safety." >&2
  exit 2
fi
cp .env "${LOCK_DIR}/prev.env"

# 2. Resolve target image BEFORE entering maintenance window (so missing image causes zero downtime!)
if [[ -n "$OFFLINE_TAR" ]]; then
  test -f "$OFFLINE_TAR" || { echo "ERROR: Offline tar not found: $OFFLINE_TAR" >&2; exit 2; }
  if [[ -z "$APPLY_HOOK" ]]; then
    docker load -i "$OFFLINE_TAR"
  fi
fi
if [[ -z "$APPLY_HOOK" ]]; then
  docker image inspect "$TARGET_IMAGE" >/dev/null 2>&1 || {
    echo "ERROR: Target image '${TARGET_IMAGE}' not present locally (pull or provide --offline-tar first)." >&2
    exit 2
  }
fi

# Prepare backup paths and pre-switch abort handler BEFORE stopping the running service
# so there is ZERO unprotected gap after stop_service succeeds!
STAMP="$(date -u +%Y%m%d-%H%M%S)"
BACKUP_FILE="${STACK_DIR}/backups/cold-pre-upgrade-${STAMP}.tar.gz"
BACKUP_SHA256=""
PRE_DATA_HASH=""

abort_before_switch() {
  trap - ERR
  echo "ERROR: Pre-switch backup/preparation failed after stopping ${SERVICE_NAME}; restarting ${PREVIOUS_IMAGE} without upgrading!" >&2
  rm -f "${BACKUP_FILE}" "${BACKUP_FILE}.sha256" 2>/dev/null || true
  cp "${LOCK_DIR}/prev.env" .env 2>/dev/null || true
  chmod 600 .env 2>/dev/null || true
  apply_image "$PREVIOUS_IMAGE" || true
  local cur_hash
  cur_hash="$(compute_data_hash)"
  write_receipt "manual_recovery_required" "Pre-upgrade cold backup or config prep failed; restarted previous image without switching" "$cur_hash" "false"
  exit 1
}

# 3. Enter maintenance window: STOP running service cleanly BEFORE taking cold backup!
echo "==> [1/4] Entering maintenance window: stopping ${SERVICE_NAME} for consistent cold backup..."
stop_service || {
  echo "ERROR: Could not stop ${SERVICE_NAME} cleanly before cold backup; aborting upgrade with zero changes." >&2
  exit 1
}
# First statement immediately after stop_service succeeds: protect ALL subsequent steps
trap abort_before_switch ERR

PRE_DATA_HASH="$(compute_data_hash)"

echo "==> [2/4] Creating & verifying cold backup (${BACKUP_FILE})..."
test -d "${STACK_DIR}/data" || {
  echo "ERROR: ${STACK_DIR}/data directory missing; refusing to upgrade without a verifiable cold backup." >&2
  abort_before_switch
}
COPYFILE_DISABLE=1 tar -czf "${BACKUP_FILE}" -C "${STACK_DIR}" data
tar -tzf "${BACKUP_FILE}" >/dev/null 2>&1
BACKUP_SHA256="$(hash_cmd "${BACKUP_FILE}" | awk '{print $1}')"
[[ -n "${BACKUP_SHA256}" ]]
printf '%s  %s\n' "${BACKUP_SHA256}" "$(basename "${BACKUP_FILE}")" > "${BACKUP_FILE}.sha256"
chmod 600 "${BACKUP_FILE}" "${BACKUP_FILE}.sha256"

awk -v image="$TARGET_IMAGE" '/^NEBULALOOM_IMAGE=/{if(!seen++) print "NEBULALOOM_IMAGE="image; next} {print} END{if(!seen) print "NEBULALOOM_IMAGE="image}' .env > "${LOCK_DIR}/next.env"

restore_cold_backup() {
  # P0-02: Never report success without a real, verified cold backup archive!
  [[ -n "$BACKUP_FILE" && -f "$BACKUP_FILE" && -n "$BACKUP_SHA256" ]] || return 1
  local cur_sha
  cur_sha="$(hash_cmd "${BACKUP_FILE}" | awk '{print $1}')" || return 1
  if [[ "$cur_sha" != "$BACKUP_SHA256" ]]; then
    echo "CRITICAL: Cold backup SHA-256 mismatch! Expected ${BACKUP_SHA256}, got ${cur_sha}." >&2
    return 1
  fi
  local staging="${STACK_DIR}/backups/.restore-staging-${STAMP}"
  rm -rf "$staging" || return 1
  mkdir -p "$staging" || return 1
  if ! tar -xzf "${BACKUP_FILE}" -C "$staging"; then
    rm -rf "$staging"
    return 1
  fi
  if [[ ! -d "${staging}/data" ]]; then
    rm -rf "$staging"
    return 1
  fi

  local failed_backup="${STACK_DIR}/backups/failed-upgrade-data-${STAMP}"
  rm -rf "$failed_backup" || { rm -rf "$staging"; return 1; }
  if [[ -d "${STACK_DIR}/data" ]]; then
    if ! mv "${STACK_DIR}/data" "$failed_backup"; then
      rm -rf "$staging"
      return 1
    fi
  fi
  if ! mv "${staging}/data" "${STACK_DIR}/data"; then
    # Restore moved directory so we never leave data/ missing on partial failure
    if [[ -d "$failed_backup" && ! -d "${STACK_DIR}/data" ]]; then
      mv "$failed_backup" "${STACK_DIR}/data" || true
    fi
    rm -rf "$staging"
    return 1
  fi
  rm -rf "$staging" "$failed_backup" || true
  if [[ "$(id -u)" -eq 0 ]]; then
    chown -R 1000:1000 "${STACK_DIR}/data" || return 1
  fi
  return 0
}

rollback() {
  trap - ERR
  echo "⚠️ Upgrade to ${TARGET_IMAGE} failed readiness check — stopping failed runtime & restoring cold backup..." >&2

  # P0-02: Stopping the failed writer is MANDATORY before touching data/
  if ! stop_service; then
    local live_hash
    live_hash="$(compute_data_hash)"
    write_receipt "manual_recovery_required" "Failed to confirm stop of target container before restoring cold backup; manual recovery required from ${BACKUP_FILE}" "$live_hash" "false"
    echo "❌ CRITICAL: Could not stop failed container before restore. Refusing to overwrite live data/!" >&2
    exit 1
  fi

  local data_restored="false"
  local restored_hash=""
  if restore_cold_backup; then
    data_restored="true"
    restored_hash="$(compute_data_hash)"
  else
    local post_hash_fail
    post_hash_fail="$(compute_data_hash)"
    write_receipt "manual_recovery_required" "Cold backup restore failed; manual recovery required from ${BACKUP_FILE}" "$post_hash_fail" "false"
    echo "❌ CRITICAL: Failed to restore cold backup ${BACKUP_FILE}. Manual recovery required!" >&2
    exit 1
  fi

  # P0-02: NEVER declare rollback verified if restored data hash diverges from pre-upgrade cold backup!
  if [[ "$PRE_DATA_HASH" != "$restored_hash" ]]; then
    write_receipt "manual_recovery_required" "Restored data hash (${restored_hash}) does not match pre-upgrade cold backup (${PRE_DATA_HASH}); refusing to restart silently" "$restored_hash" "false"
    echo "❌ CRITICAL: Restored data hash mismatch! Expected ${PRE_DATA_HASH}, got ${restored_hash}." >&2
    exit 1
  fi

  cp "${LOCK_DIR}/prev.env" .env
  chmod 600 .env
  apply_image "$PREVIOUS_IMAGE" || true

  local ok_back="false"
  for _ in $(seq 1 "$HEALTH_TIMEOUT_SEC"); do
    if check_ready "$PREVIOUS_IMAGE" "" "true"; then
      ok_back="true"
      break
    fi
    sleep 1
  done

  if [[ "$ok_back" == "true" && "$data_restored" == "true" && "$PRE_DATA_HASH" == "$restored_hash" ]]; then
    write_receipt "rollback_verified" "Restored verified cold backup (hash matched) and previous image ${PREVIOUS_IMAGE} passed readiness check" "$restored_hash" "true"
    echo "↩️ Rollback VERIFIED (previous=${PREVIOUS_IMAGE}, dataRestored=true, dataMatchesColdBackup=true)." >&2
  else
    write_receipt "rollback_failed" "Cold backup restored & hash matched, but previous image ${PREVIOUS_IMAGE} failed readiness check — manual inspection required" "$restored_hash" "$data_restored"
    echo "❌ Rollback FAILED: previous image ${PREVIOUS_IMAGE} did not pass readiness check after data restore!" >&2
  fi
  exit 1
}

trap rollback ERR
echo "==> [3/4] Starting target image (${TARGET_IMAGE})..."
apply_image "$TARGET_IMAGE"

echo "==> [4/4] Waiting for /api/ready verification..."
for _ in $(seq 1 "$HEALTH_TIMEOUT_SEC"); do
  if check_ready "$TARGET_IMAGE" "$EXPECTED_VERSION" "false"; then
    mv "${LOCK_DIR}/next.env" .env
    chmod 600 .env
    trap - ERR
    POST_HASH="$(compute_data_hash)"
    write_receipt "upgraded" "Upgraded cleanly to ${TARGET_IMAGE} and passed /api/ready" "$POST_HASH" "false"
    echo "✅ Upgrade to ${TARGET_IMAGE} verified ready!"
    exit 0
  fi
  sleep 1
done

rollback
