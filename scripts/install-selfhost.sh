#!/usr/bin/env bash
# NebulaLoom v2.9.0 Self-Host Lite One-Command Installer (Offline/Air-Gapped Ready)
# Officially supports the Lite single-node profile (PGlite + local-fs + Worker Sandbox + Zero Telemetry).
# For Enterprise HA (PostgreSQL + Redis + SeaweedFS + Caddy), use deploy/cloud-ha/docker-compose.yml.
set -euo pipefail
umask 077
# Never let ambient shell env vars silently hijack or override this installation's .env identity
unset COMPOSE_PROJECT_NAME NEBULALOOM_CONTAINER_NAME

MODE="lite"
AUTH_MODE="team"
INSTALL_DIR="${INSTALL_DIR:-/opt/nebulaloom}"
DOMAIN=""
BIND_HOST="127.0.0.1"
PORT="3100"
CONTAINER_NAME=""
IMAGE="ghcr.io/nebulaloom/nebulaloom:v2.10.1"
EXPECTED_VERSION=""
OFFLINE_TAR=""
DRY_RUN="false"
FORCE_RECONFIGURE="false"

usage() {
  cat <<'EOF'
Usage: install-selfhost.sh [options]
  --dir <path>                 Target stack directory (default: /opt/nebulaloom)
  --auth-mode <team|personal>  Initial auth profile: team (multi-user org, default) or personal (loopback single-user)
  --domain <hostname>          Public domain metadata for federation/reverse-proxy (optional; TLS via Caddy/Nginx)
  --bind <ip>                  Host bind IP (default: 127.0.0.1; use 0.0.0.0 only with --auth-mode team + firewall/TLS)
  --port <port>                HTTP port (default: 3100)
  --name <container>           Custom Docker container name (optional; auto-disambiguates if nebulaloom-lite is in use)
  --image <image:tag>          Concrete versioned image tag (default: ghcr.io/nebulaloom/nebulaloom:v2.10.1, never :latest)
  --expected-version <semver>  Verify /api/ready reports this exact version (optional)
  --offline-tar <file>         Strict air-gapped install from local image tarball (ZERO network pulls)
  --force-reconfigure          Allow updating docker-compose.yml & upgrade script in an existing install dir (preserves .env)
  --dry-run                    Generate config & check host prerequisites without starting containers
  -h, --help                   Show this help message

Note: This installer supports the Lite single-node profile only.
      For Enterprise HA deployments, follow deploy/cloud-ha/docker-compose.yml.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode) MODE="${2:-lite}"; shift 2 ;;
    --auth-mode) AUTH_MODE="${2:-personal}"; shift 2 ;;
    --dir) INSTALL_DIR="${2:-/opt/nebulaloom}"; shift 2 ;;
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --bind) BIND_HOST="${2:-127.0.0.1}"; shift 2 ;;
    --port) PORT="${2:-3100}"; shift 2 ;;
    --name) CONTAINER_NAME="${2:-}"; shift 2 ;;
    --image) IMAGE="${2:-ghcr.io/nebulaloom/nebulaloom:v2.10.1}"; shift 2 ;;
    --expected-version) EXPECTED_VERSION="${2:-}"; shift 2 ;;
    --offline-tar) OFFLINE_TAR="${2:-}"; shift 2 ;;
    --force-reconfigure) FORCE_RECONFIGURE="true"; shift ;;
    --dry-run) DRY_RUN="true"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage; exit 2 ;;
  esac
done

if [[ "$MODE" != "lite" ]]; then
  echo "ERROR: One-command installer officially supports Lite single-node mode only (got --mode '$MODE')." >&2
  echo "       For Enterprise HA (PostgreSQL + Redis + SeaweedFS + Caddy), use deploy/cloud-ha/docker-compose.yml." >&2
  exit 2
fi

if [[ "$AUTH_MODE" != "personal" && "$AUTH_MODE" != "team" ]]; then
  echo "ERROR: Invalid --auth-mode '$AUTH_MODE' (expected team or personal)." >&2
  exit 2
fi

if [[ "$AUTH_MODE" == "personal" && "$BIND_HOST" != "127.0.0.1" && "$BIND_HOST" != "localhost" && "$BIND_HOST" != "::1" ]]; then
  echo "ERROR: --auth-mode personal only permits loopback host binding (127.0.0.1). Use --auth-mode team for LAN/public binding." >&2
  exit 2
fi

if [[ "$IMAGE" == *:latest ]] || [[ ! "$IMAGE" =~ ^[a-zA-Z0-9][a-zA-Z0-9./:-]*:[A-Za-z0-9_.-]+$ ]]; then
  echo "ERROR: --image must specify a concrete versioned tag (e.g. nebulaloom-app:2.9.0, never :latest)." >&2
  exit 2
fi

if [[ -n "$DOMAIN" ]] && [[ ! "$DOMAIN" =~ ^[a-zA-Z0-9.-]+(:[0-9]+)?$ ]]; then
  echo "ERROR: Invalid --domain '$DOMAIN'." >&2
  exit 2
fi

if [[ "${DRY_RUN}" == "true" && "${FORCE_RECONFIGURE}" == "true" ]]; then
  echo "ERROR: --dry-run and --force-reconfigure cannot be combined (--dry-run is strictly read-only on existing installations)." >&2
  exit 2
fi

# Canonicalize INSTALL_DIR to an absolute path so markers remain accurate after cd "${INSTALL_DIR}"
case "${INSTALL_DIR}" in
  /*) ;;
  *) INSTALL_DIR="$(pwd)/${INSTALL_DIR#./}" ;;
esac
INSTALL_DIR="${INSTALL_DIR%/}"
[[ -z "$INSTALL_DIR" ]] && INSTALL_DIR="/"

START_TS=$(date +%s)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

gen_hex() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  elif command -v python3 >/dev/null 2>&1; then
    python3 -c 'import secrets; print(secrets.token_hex(32))'
  else
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
  fi
}

# Prerequisite probe helper (shared by read-only dry-run and live install)
HAS_DOCKER="no"
HAS_COMPOSE="no"
HAS_CURL="no"
command -v docker >/dev/null 2>&1 && HAS_DOCKER="yes"
if [[ "$HAS_DOCKER" == "yes" ]] && docker compose version >/dev/null 2>&1; then HAS_COMPOSE="yes"; fi
command -v curl >/dev/null 2>&1 && HAS_CURL="yes"

# Protect existing installations from silent overwrites AND keep --dry-run 100% read-only on existing dirs!
STAGED_MARKER="${INSTALL_DIR}/.nebulaloom-staged-dryrun"
EXISTING_INSTALL="false"
if [[ -f "${INSTALL_DIR}/.env" || -f "${INSTALL_DIR}/docker-compose.yml" ]]; then
  EXISTING_INSTALL="true"
fi

if [[ "${EXISTING_INSTALL}" == "true" && "${DRY_RUN}" == "true" ]]; then
  # Unconditionally read-only on existing installations: ZERO mkdir / chmod / chown / cp / .env writes!
  ENV_FILE="${INSTALL_DIR}/.env"
  if [[ -f "${ENV_FILE}" ]]; then
    ENV_IMG="$(awk -F= '/^NEBULALOOM_IMAGE=/{print $2; exit}' "${ENV_FILE}" || true)"
    ENV_PORT="$(awk -F= '/^NEBULALOOM_PORT=/{print $2; exit}' "${ENV_FILE}" || true)"
    ENV_BIND="$(awk -F= '/^NEBULALOOM_BIND_HOST=/{print $2; exit}' "${ENV_FILE}" || true)"
    ENV_AUTH="$(awk -F= '/^NEBULALOOM_AUTH_MODE=/{print $2; exit}' "${ENV_FILE}" || true)"
    ENV_DOM="$(awk -F= '/^NEBULALOOM_PUBLIC_DOMAIN=/{print $2; exit}' "${ENV_FILE}" || true)"
    [[ -n "$ENV_IMG" ]] && IMAGE="$ENV_IMG"
    [[ -n "$ENV_PORT" ]] && PORT="$ENV_PORT"
    [[ -n "$ENV_BIND" ]] && BIND_HOST="$ENV_BIND"
    [[ -n "$ENV_AUTH" ]] && AUTH_MODE="$ENV_AUTH"
    [[ -n "$ENV_DOM" ]] && DOMAIN="$ENV_DOM"
  fi
  ELAPSED=$(( $(date +%s) - START_TS ))
  echo "==> [DRY-RUN READ-ONLY CHECK] Existing installation detected in ${INSTALL_DIR} (${ELAPSED}s); zero files or permissions modified."
  echo "    Effective config: image=${IMAGE}, bind=${BIND_HOST}:${PORT}, auth=${AUTH_MODE}"
  echo "    Prerequisites: docker=${HAS_DOCKER}, docker_compose=${HAS_COMPOSE}, curl=${HAS_CURL}"
  if [[ -f "${STAGED_MARKER}" ]]; then
    echo "    Note: This directory was staged by a prior --dry-run and has not been booted yet; running install without --dry-run will boot it cleanly."
  else
    echo "    Upgrade: Use ${INSTALL_DIR}/scripts/upgrade-selfhost.sh for safe cold-backup upgrades."
  fi
  exit 0
fi

if [[ "${EXISTING_INSTALL}" == "true" && "${DRY_RUN}" != "true" && "${FORCE_RECONFIGURE}" != "true" && ! -f "${STAGED_MARKER}" ]]; then
  echo "ERROR: Existing installation detected in ${INSTALL_DIR}." >&2
  echo "       Use ${INSTALL_DIR}/scripts/upgrade-selfhost.sh for safe cold-backup upgrades," >&2
  echo "       or pass --force-reconfigure to refresh docker-compose.yml/scripts while preserving .env." >&2
  exit 1
fi

echo "==> [1/5] Preparing Lite self-host directory (${INSTALL_DIR}, auth=${AUTH_MODE})..."
mkdir -p "${INSTALL_DIR}/data/pgdata" "${INSTALL_DIR}/data/blobs" "${INSTALL_DIR}/updates" "${INSTALL_DIR}/backups" "${INSTALL_DIR}/scripts"
# Container runs as USER node (uid=1000, gid=1000). Ensure mounted data dirs are writable on clean Linux hosts.
chmod 755 "${INSTALL_DIR}" "${INSTALL_DIR}/data" "${INSTALL_DIR}/updates"
chmod 700 "${INSTALL_DIR}/backups" "${INSTALL_DIR}/data/pgdata" "${INSTALL_DIR}/data/blobs"
if [[ "$(id -u)" -eq 0 ]]; then
  chown -R 1000:1000 "${INSTALL_DIR}/data/pgdata" "${INSTALL_DIR}/data/blobs" "${INSTALL_DIR}/updates"
else
  # Non-root host user: if uid != 1000 on Linux, warn clearly about bind-mount ownership
  if [[ "$(uname -s)" == "Linux" && "$(id -u)" -ne 1000 ]]; then
    echo "    WARN: Running as uid=$(id -u) on Linux; container USER node uses uid=1000. Run 'sudo chown -R 1000:1000 ${INSTALL_DIR}/data' if container reports EACCES." >&2
  fi
fi

# Support BOTH standalone unpacked release bundles (docker-compose.yml alongside install-selfhost.sh)
# AND in-repo invocation (deploy/lite/docker-compose.yml) — zero source checkout required!
if [[ -f "${SCRIPT_DIR}/docker-compose.yml" ]]; then
  COMPOSE_SRC="${SCRIPT_DIR}/docker-compose.yml"
elif [[ -f "${REPO_ROOT}/deploy/lite/docker-compose.yml" ]]; then
  COMPOSE_SRC="${REPO_ROOT}/deploy/lite/docker-compose.yml"
else
  echo "ERROR: Could not locate Lite docker-compose.yml next to install-selfhost.sh or in deploy/lite/." >&2
  exit 1
fi
UPGRADE_SRC="${SCRIPT_DIR}/upgrade-selfhost.sh"
if [[ ! -f "${UPGRADE_SRC}" ]]; then
  echo "ERROR: Could not locate upgrade-selfhost.sh alongside install-selfhost.sh." >&2
  exit 1
fi
if [[ ! -f "${INSTALL_DIR}/docker-compose.yml" || "${FORCE_RECONFIGURE}" == "true" ]]; then
  cp "${COMPOSE_SRC}" "${INSTALL_DIR}/docker-compose.yml"
fi
if [[ ! -f "${INSTALL_DIR}/scripts/upgrade-selfhost.sh" || "${FORCE_RECONFIGURE}" == "true" ]]; then
  cp "${UPGRADE_SRC}" "${INSTALL_DIR}/scripts/upgrade-selfhost.sh"
  chmod +x "${INSTALL_DIR}/scripts/upgrade-selfhost.sh"
fi

echo "==> [2/5] Initializing zero-telemetry .env (preserving existing .env if present)..."
ENV_FILE="${INSTALL_DIR}/.env"
AUTO_ENABLE_PLUGINS=""
if [[ "$AUTH_MODE" == "team" ]]; then
  AUTO_ENABLE_PLUGINS="official.auth-org,official.im,official.docs,official.tasks,official.calendar,official.rtc-tytalk,official.openclaw,official.automation"
fi

dir_hash6() {
  if command -v sha256sum >/dev/null 2>&1; then
    printf '%s' "$1" | sha256sum | awk '{print substr($1,1,6)}'
  elif command -v shasum >/dev/null 2>&1; then
    printf '%s' "$1" | shasum -a 256 | awk '{print substr($1,1,6)}'
  else
    printf '%s' "$1" | cksum | awk '{printf "%06x", $1 % 16777216}'
  fi
}

sanitize_compose_project() {
  # Matches Docker Compose's own project normalization: lower-case & remove disallowed chars (e.g. foo.bar -> foobar)
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9_-]//g; s/^[^a-z0-9]+//'
}

# Fail-closed Docker inspection helper that runs directly in the calling shell (never loses exit code inside $() or if/||)
DOCKER_PS_OUT=""
docker_ps_strict() {
  local err_file rc=0
  err_file="$(mktemp)"
  DOCKER_PS_OUT=""
  if DOCKER_PS_OUT="$(docker ps -a "$@" 2>"${err_file}")"; then
    rm -f "${err_file}"
    return 0
  else
    rc=$?
    echo "ERROR: Fail-closed Docker ownership inspection failed (exit ${rc}): $(cat "${err_file}" 2>/dev/null || true)" >&2
    rm -f "${err_file}"
    return 2
  fi
}

# Sets OCCUPANCY_STATE to "occupied" | "free"; terminates main shell immediately (exit 2) if Docker query fails on live run
OCCUPANCY_STATE="free"
check_container_occupied() {
  local cname="$1"
  OCCUPANCY_STATE="free"
  if [[ "${HAS_DOCKER}" != "yes" ]]; then
    return 0
  fi
  if [[ "${DRY_RUN}" == "true" ]]; then
    local dry_rows
    dry_rows="$(docker ps -a --filter "name=^/${cname}$" --format '{{.ID}}' 2>/dev/null || true)"
    [[ -n "${dry_rows}" ]] && OCCUPANCY_STATE="occupied"
    return 0
  fi
  docker_ps_strict --filter "name=^/${cname}$" --format '{{.ID}}' || exit 2
  if [[ -n "${DOCKER_PS_OUT}" ]]; then
    OCCUPANCY_STATE="occupied"
  fi
  return 0
}

check_project_occupied_elsewhere() {
  local proj="$1"
  OCCUPANCY_STATE="free"
  if [[ "${HAS_DOCKER}" != "yes" ]]; then
    return 0
  fi
  if [[ "${DRY_RUN}" == "true" ]]; then
    local dry_rows
    dry_rows="$(docker ps -a --filter "label=com.docker.compose.project=${proj}" --format '{{.ID}}|{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null || true)"
    DOCKER_PS_OUT="${dry_rows}"
  else
    docker_ps_strict --filter "label=com.docker.compose.project=${proj}" --format '{{.ID}}|{{.Label "com.docker.compose.project.working_dir"}}' || exit 2
  fi
  [[ -z "${DOCKER_PS_OUT}" ]] && return 0
  local line wdir
  while IFS= read -r line; do
    [[ -z "${line}" ]] && continue
    wdir="${line#*|}"
    if [[ -z "${wdir}" || "${wdir}" != "${INSTALL_DIR}" ]]; then
      OCCUPANCY_STATE="occupied"
      return 0
    fi
  done <<< "${DOCKER_PS_OUT}"
  return 0
}

check_name_or_project_occupied() {
  local cname="$1"
  local proj="$2"
  check_container_occupied "${cname}"
  if [[ "${OCCUPANCY_STATE}" == "occupied" ]]; then
    return 0
  fi
  check_project_occupied_elsewhere "${proj}"
}

# Resolve exact effective project name & container_name directly from Docker Compose's own rendered config JSON
RESOLVED_PROJECT=""
RESOLVED_CONTAINER=""
resolve_compose_effective_identity() {
  local cfg_json err_file parsed
  err_file="$(mktemp)"
  if ! cfg_json="$(docker compose --env-file "${ENV_FILE}" config --format json 2>"${err_file}")"; then
    echo "ERROR: docker compose config failed: $(cat "${err_file}" 2>/dev/null || true)" >&2
    rm -f "${err_file}"
    exit 2
  fi
  rm -f "${err_file}"
  if command -v jq >/dev/null 2>&1; then
    parsed="$(printf '%s' "${cfg_json}" | jq -r '[.name // "", .services.nebulaloom.container_name // ""] | @tsv')" || exit 2
  elif command -v python3 >/dev/null 2>&1; then
    parsed="$(printf '%s' "${cfg_json}" | python3 -c 'import json,sys; d=json.load(sys.stdin); print((d.get("name") or "") + "\t" + ((d.get("services") or {}).get("nebulaloom") or {}).get("container_name", ""))')" || exit 2
  elif command -v node >/dev/null 2>&1; then
    parsed="$(printf '%s' "${cfg_json}" | node -e 'const d=JSON.parse(require("node:fs").readFileSync(0,"utf8")); console.log((d.name||"")+"\t"+(d.services?.nebulaloom?.container_name||""))')" || exit 2
  else
    echo "ERROR: Cannot resolve effective Compose identity safely (requires jq, python3, or node on host)." >&2
    exit 2
  fi
  RESOLVED_PROJECT="${parsed%%$'\t'*}"
  RESOLVED_CONTAINER="${parsed#*$'\t'}"
  if [[ -z "${RESOLVED_PROJECT}" || -z "${RESOLVED_CONTAINER}" ]]; then
    echo "ERROR: Resolved Compose identity is incomplete (project='${RESOLVED_PROJECT}', container='${RESOLVED_CONTAINER}'); aborting." >&2
    exit 2
  fi
}

# Unified fail-closed ownership gate executed BEFORE docker compose up for BOTH fresh and existing/legacy installs
assert_effective_ownership_fail_closed() {
  local proj="$1"
  local cname="$2"
  local allow_same_dir="$3"

  if [[ -z "${proj}" || -z "${cname}" ]]; then
    echo "ERROR: Fail-closed ownership check rejected empty project ('${proj}') or container name ('${cname}')." >&2
    exit 2
  fi

  local line cid wdir cproj rest
  docker_ps_strict --filter "label=com.docker.compose.project=${proj}" --format '{{.ID}}|{{.Label "com.docker.compose.project.working_dir"}}' || exit 2
  if [[ -n "${DOCKER_PS_OUT}" ]]; then
    while IFS= read -r line; do
      [[ -z "${line}" ]] && continue
      cid="${line%%|*}"
      wdir="${line#*|}"
      if [[ -z "${wdir}" ]]; then
        echo "ERROR: Compose project '${proj}' contains container '${cid}' with missing working_dir ownership metadata; refusing to touch it." >&2
        exit 2
      fi
      if [[ "${wdir}" != "${INSTALL_DIR}" ]]; then
        echo "ERROR: Compose project '${proj}' is owned by another directory ('${wdir}' != '${INSTALL_DIR}'); refusing to touch it." >&2
        exit 2
      fi
      if [[ "${allow_same_dir}" != "true" ]]; then
        echo "ERROR: Fresh install cannot reuse existing Compose project '${proj}' (container '${cid}'); refusing to touch it." >&2
        exit 2
      fi
    done <<< "${DOCKER_PS_OUT}"
  fi

  docker_ps_strict --filter "name=^/${cname}$" --format '{{.ID}}|{{.Label "com.docker.compose.project.working_dir"}}|{{.Label "com.docker.compose.project"}}' || exit 2
  if [[ -n "${DOCKER_PS_OUT}" ]]; then
    while IFS= read -r line; do
      [[ -z "${line}" ]] && continue
      cid="${line%%|*}"
      rest="${line#*|}"
      wdir="${rest%%|*}"
      cproj="${rest#*|}"
      if [[ "${allow_same_dir}" != "true" ]]; then
        echo "ERROR: Container '${cname}' (${cid}) already exists on this host; aborting fresh install without touching existing containers." >&2
        exit 2
      fi
      if [[ -z "${wdir}" || "${wdir}" != "${INSTALL_DIR}" ]]; then
        echo "ERROR: Container '${cname}' (${cid}) does not belong to '${INSTALL_DIR}' (working_dir='${wdir:-<missing>}'); refusing to touch it." >&2
        exit 2
      fi
      if [[ -z "${cproj}" || "${cproj}" != "${proj}" ]]; then
        echo "ERROR: Container '${cname}' (${cid}) belongs to Compose project '${cproj:-<missing>}' (expected '${proj}'); refusing to touch it." >&2
        exit 2
      fi
    done <<< "${DOCKER_PS_OUT}"
  fi
}

if [[ ! -f "${ENV_FILE}" ]]; then
  DIR_HASH="$(dir_hash6 "${INSTALL_DIR}")"
  EFFECTIVE_CONTAINER_NAME="${CONTAINER_NAME}"
  if [[ -n "${EFFECTIVE_CONTAINER_NAME}" ]]; then
    if [[ ! "${EFFECTIVE_CONTAINER_NAME}" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]]; then
      echo "ERROR: Invalid --name '${EFFECTIVE_CONTAINER_NAME}' (allowed: [A-Za-z0-9_.-], must start with alphanumeric)." >&2
      exit 2
    fi
    check_container_occupied "${EFFECTIVE_CONTAINER_NAME}"
    if [[ "${OCCUPANCY_STATE}" == "occupied" ]]; then
      echo "ERROR: Container '${EFFECTIVE_CONTAINER_NAME}' already exists on this host; refusing to take over or modify another instance." >&2
      exit 2
    fi
  else
    EFFECTIVE_CONTAINER_NAME="nebulaloom-lite"
    check_name_or_project_occupied "${EFFECTIVE_CONTAINER_NAME}" "${EFFECTIVE_CONTAINER_NAME}"
    if [[ "${OCCUPANCY_STATE}" == "occupied" ]]; then
      DIR_SLUG="$(sanitize_compose_project "$(basename "${INSTALL_DIR}")" | cut -c1-18)"
      if [[ -n "${DIR_SLUG}" && "${DIR_SLUG}" != "nebulaloom" && "${DIR_SLUG}" != "nebulaloom-lite" ]]; then
        EFFECTIVE_CONTAINER_NAME="nebulaloom-lite-${DIR_SLUG}-${DIR_HASH}"
      else
        EFFECTIVE_CONTAINER_NAME="nebulaloom-lite-${DIR_HASH}"
      fi
      check_name_or_project_occupied "${EFFECTIVE_CONTAINER_NAME}" "$(sanitize_compose_project "${EFFECTIVE_CONTAINER_NAME}")"
      if [[ "${OCCUPANCY_STATE}" == "occupied" ]]; then
        EFFECTIVE_CONTAINER_NAME="${EFFECTIVE_CONTAINER_NAME}-${PORT}"
      fi
      echo "    Default name/project 'nebulaloom-lite' already exists on this host -> isolated instance '${EFFECTIVE_CONTAINER_NAME}'."
    fi
  fi

  EFFECTIVE_PROJECT_NAME="$(sanitize_compose_project "${EFFECTIVE_CONTAINER_NAME}")"
  [[ -z "${EFFECTIVE_PROJECT_NAME}" ]] && EFFECTIVE_PROJECT_NAME="nebulaloom-lite-${DIR_HASH}"
  check_project_occupied_elsewhere "${EFFECTIVE_PROJECT_NAME}"
  if [[ "${OCCUPANCY_STATE}" == "occupied" ]]; then
    EFFECTIVE_PROJECT_NAME="${EFFECTIVE_PROJECT_NAME}-${DIR_HASH}"
    check_project_occupied_elsewhere "${EFFECTIVE_PROJECT_NAME}"
    if [[ "${OCCUPANCY_STATE}" == "occupied" ]]; then
      echo "ERROR: Compose project '${EFFECTIVE_PROJECT_NAME}' is already owned by another installation directory on this host." >&2
      exit 2
    fi
  fi

  VAULT_KEY="$(gen_hex)"
  SESSION_SECRET="$(gen_hex)"
  BOOTSTRAP_TOKEN=""
  if [[ "$AUTH_MODE" == "personal" ]]; then
    # Required for Layer 1 Secure-by-Default Guard when container binds internal 0.0.0.0 behind host 127.0.0.1 mapping
    BOOTSTRAP_TOKEN="$(gen_hex)"
  fi
  cat > "${ENV_FILE}" <<EOF
COMPOSE_PROJECT_NAME=${EFFECTIVE_PROJECT_NAME}
NEBULALOOM_IMAGE=${IMAGE}
NEBULALOOM_CONTAINER_NAME=${EFFECTIVE_CONTAINER_NAME}
NEBULALOOM_BIND_HOST=${BIND_HOST}
NEBULALOOM_PORT=${PORT}
NEBULALOOM_PUBLIC_DOMAIN=${DOMAIN}
NEBULALOOM_VAULT_MASTER_KEY=${VAULT_KEY}
NEBULALOOM_SESSION_SECRET=${SESSION_SECRET}
NEBULALOOM_BOOTSTRAP_TOKEN=${BOOTSTRAP_TOKEN}
NEBULALOOM_TELEMETRY_ENABLED=false
NEBULALOOM_WORKER_SANDBOX=true
NEBULALOOM_DEPLOYMENT_MODE=self-hosted-lite
NEBULALOOM_AUTH_MODE=${AUTH_MODE}
NEBULALOOM_AUTO_ENABLE_PLUGINS=${AUTO_ENABLE_PLUGINS}
EOF
  chmod 600 "${ENV_FILE}"
  echo "    Created ${ENV_FILE} (chmod 600, Worker Sandbox ON, zero telemetry)."
else
  echo "    Existing ${ENV_FILE} preserved (reading effective settings from ${ENV_FILE})."
  ENV_IMG="$(awk -F= '/^NEBULALOOM_IMAGE=/{print $2; exit}' "${ENV_FILE}" || true)"
  ENV_PORT="$(awk -F= '/^NEBULALOOM_PORT=/{print $2; exit}' "${ENV_FILE}" || true)"
  ENV_BIND="$(awk -F= '/^NEBULALOOM_BIND_HOST=/{print $2; exit}' "${ENV_FILE}" || true)"
  ENV_AUTH="$(awk -F= '/^NEBULALOOM_AUTH_MODE=/{print $2; exit}' "${ENV_FILE}" || true)"
  ENV_DOM="$(awk -F= '/^NEBULALOOM_PUBLIC_DOMAIN=/{print $2; exit}' "${ENV_FILE}" || true)"
  ENV_CNAME="$(awk -F= '/^NEBULALOOM_CONTAINER_NAME=/{print $2; exit}' "${ENV_FILE}" || true)"
  ENV_PROJ="$(awk -F= '/^COMPOSE_PROJECT_NAME=/{print $2; exit}' "${ENV_FILE}" || true)"
  [[ -n "$ENV_IMG" ]] && IMAGE="$ENV_IMG"
  [[ -n "$ENV_PORT" ]] && PORT="$ENV_PORT"
  [[ -n "$ENV_BIND" ]] && BIND_HOST="$ENV_BIND"
  [[ -n "$ENV_AUTH" ]] && AUTH_MODE="$ENV_AUTH"
  [[ -n "$ENV_DOM" ]] && DOMAIN="$ENV_DOM"
  EFFECTIVE_CONTAINER_NAME="${ENV_CNAME:-nebulaloom-lite}"
  if [[ -n "${ENV_PROJ}" ]]; then
    EFFECTIVE_PROJECT_NAME="${ENV_PROJ}"
  else
    # Legacy pre-v2.9.2 .env without COMPOSE_PROJECT_NAME -> derive Docker Compose's own basename project deterministically
    EFFECTIVE_PROJECT_NAME="$(sanitize_compose_project "$(basename "${INSTALL_DIR}")")"
  fi
fi

if [[ "${DRY_RUN}" == "true" ]]; then
  # Mark fresh staged dry-run dir so an immediate follow-up live install can boot it cleanly without hitting existing-install guard
  if [[ "${EXISTING_INSTALL}" != "true" ]]; then
    printf 'staged_at=%s\n' "$(date -u +%FT%TZ)" > "${STAGED_MARKER}"
  fi
  ELAPSED=$(( $(date +%s) - START_TS ))
  echo "==> [DRY-RUN CONFIG GENERATED] Lite directory & config files staged in ${INSTALL_DIR} (${ELAPSED}s)."
  echo "    NOTE: --dry-run creates directories and config files without starting containers; it does NOT verify Docker boot or DB persistence."
  echo "    Effective config: image=${IMAGE}, bind=${BIND_HOST}:${PORT}, auth=${AUTH_MODE}"
  echo "    Prerequisites: docker=${HAS_DOCKER}, docker_compose=${HAS_COMPOSE}, curl=${HAS_CURL}"
  if [[ -n "$DOMAIN" ]]; then
    echo "    HTTPS notice: --domain sets federation metadata only; terminate TLS via Caddy/Nginx in front of ${BIND_HOST}:${PORT}."
  fi
  exit 0
fi

if [[ "$HAS_DOCKER" != "yes" || "$HAS_COMPOSE" != "yes" || "$HAS_CURL" != "yes" ]]; then
  echo "ERROR: Missing required host dependencies (docker=${HAS_DOCKER}, docker_compose=${HAS_COMPOSE}, curl=${HAS_CURL})." >&2
  exit 1
fi

echo "==> [3/5] Resolving container image (${IMAGE})..."
if [[ -n "${OFFLINE_TAR}" ]]; then
  if [[ ! -f "${OFFLINE_TAR}" ]]; then
    echo "ERROR: Offline archive not found: ${OFFLINE_TAR}" >&2
    exit 1
  fi
  echo "    [STRICT OFFLINE MODE] Loading local image archive: ${OFFLINE_TAR} (zero network pulls allowed)"
  docker load -i "${OFFLINE_TAR}"
  if ! docker image inspect "${IMAGE}" >/dev/null 2>&1; then
    echo "ERROR: Strict offline mode failed — loaded archive does not contain image '${IMAGE}'." >&2
    exit 1
  fi
else
  if ! docker image inspect "${IMAGE}" >/dev/null 2>&1; then
    echo "    Image ${IMAGE} not present locally; pulling..."
    docker pull "${IMAGE}"
  fi
fi

echo "==> [4/5] Resolving effective Compose identity & verifying fail-closed ownership..."
cd "${INSTALL_DIR}"
resolve_compose_effective_identity
EFFECTIVE_PROJECT_NAME="${RESOLVED_PROJECT}"
EFFECTIVE_CONTAINER_NAME="${RESOLVED_CONTAINER}"
echo "    Effective Compose identity: project=${EFFECTIVE_PROJECT_NAME}, container=${EFFECTIVE_CONTAINER_NAME}"
assert_effective_ownership_fail_closed "${EFFECTIVE_PROJECT_NAME}" "${EFFECTIVE_CONTAINER_NAME}" "${EXISTING_INSTALL}"
docker compose -p "${EFFECTIVE_PROJECT_NAME}" --env-file "${ENV_FILE}" up -d --no-build --pull never
rm -f "${STAGED_MARKER}"

check_ready_json() {
  local payload="$1"
  local expected_ver="$2"
  if command -v jq >/dev/null 2>&1; then
    printf '%s' "$payload" | jq -e --arg v "$expected_ver" '
      .ready == true
      and ($v == "" or .version == $v)
      and .workerSandboxEnabled == true
      and .checks.db.ok == true
      and .checks.storage.ok == true
      and .checks.corePlugins.ok == true
    ' >/dev/null 2>&1
    return $?
  elif command -v python3 >/dev/null 2>&1; then
    printf '%s' "$payload" | python3 -c '
import json, sys
d = json.load(sys.stdin)
exp = sys.argv[1]
ok = (
    d.get("ready") is True
    and (not exp or d.get("version") == exp)
    and d.get("workerSandboxEnabled") is True
    and (d.get("checks") or {}).get("db", {}).get("ok") is True
    and (d.get("checks") or {}).get("storage", {}).get("ok") is True
    and (d.get("checks") or {}).get("corePlugins", {}).get("ok") is True
)
sys.exit(0 if ok else 1)
' "$expected_ver" >/dev/null 2>&1
    return $?
  elif command -v node >/dev/null 2>&1; then
    printf '%s' "$payload" | node -e '
const fs = require("node:fs");
const d = JSON.parse(fs.readFileSync(0, "utf8"));
const exp = process.argv[1] || "";
const ok = d.ready === true && (!exp || d.version === exp) && d.workerSandboxEnabled === true && d.checks?.db?.ok === true && d.checks?.storage?.ok === true && d.checks?.corePlugins?.ok === true;
process.exit(ok ? 0 : 1);
' "$expected_ver" >/dev/null 2>&1
    return $?
  else
    # Fallback to container's own Node.js runtime — NEVER downgrade to brittle regex/grep!
    printf '%s' "$payload" | docker compose -p "${EFFECTIVE_PROJECT_NAME}" --env-file "${ENV_FILE}" exec -T nebulaloom node -e '
const fs = require("node:fs");
const d = JSON.parse(fs.readFileSync(0, "utf8"));
const exp = process.argv[1] || "";
const ok = d.ready === true && (!exp || d.version === exp) && d.workerSandboxEnabled === true && d.checks?.db?.ok === true && d.checks?.storage?.ok === true && d.checks?.corePlugins?.ok === true;
process.exit(ok ? 0 : 1);
' "$expected_ver" >/dev/null 2>&1
    return $?
  fi
}

echo "==> [5/5] Verifying /api/ready (DB + Blob + Core Plugins)..."
PROBE_HOST="${BIND_HOST}"
if [[ "$PROBE_HOST" == "0.0.0.0" || "$PROBE_HOST" == "::" ]]; then
  PROBE_HOST="127.0.0.1"
fi
READY_URL="http://${PROBE_HOST}:${PORT}/api/ready"
for _ in $(seq 1 45); do
  BODY="$(curl -sf --connect-timeout 3 --max-time 5 "${READY_URL}" 2>/dev/null || true)"
  if [[ -n "$BODY" ]] && check_ready_json "$BODY" "$EXPECTED_VERSION"; then
    ELAPSED=$(( $(date +%s) - START_TS ))
    echo "✅ NebulaLoom Self-Host Lite is READY in ${ELAPSED}s!"
    echo "   Ready  : ${READY_URL}"
    echo "   Auth   : ${AUTH_MODE}$([[ "$AUTH_MODE" == "team" ]] && echo " (open UI to complete first admin bootstrap)" || echo " (single-user instant workspace)")"
    if [[ -n "$DOMAIN" ]]; then
      echo "   TLS    : Configure Caddy/Nginx reverse proxy for https://${DOMAIN} -> http://${BIND_HOST}:${PORT}"
    fi
    echo "   Upgrade: ${INSTALL_DIR}/scripts/upgrade-selfhost.sh <image:version> --dir ${INSTALL_DIR}"
    exit 0
  fi
  sleep 2
done

echo "❌ Readiness check timed out at ${READY_URL}. Inspect: docker compose logs --tail 80" >&2
exit 1
