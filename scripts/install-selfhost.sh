#!/usr/bin/env bash
# NebulaLoom v2.9.0 Self-Host Lite One-Command Installer (Offline/Air-Gapped Ready)
# Officially supports the Lite single-node profile (PGlite + local-fs + Worker Sandbox + Zero Telemetry).
# For Enterprise HA (PostgreSQL + Redis + SeaweedFS + Caddy), use deploy/cloud-ha/docker-compose.yml.
set -euo pipefail
umask 077

MODE="lite"
AUTH_MODE="team"
INSTALL_DIR="${INSTALL_DIR:-/opt/nebulaloom}"
DOMAIN=""
BIND_HOST="127.0.0.1"
PORT="3100"
IMAGE="nebulaloom-app:2.9.0"
EXPECTED_VERSION=""
OFFLINE_TAR=""
DRY_RUN="false"

usage() {
  cat <<'EOF'
Usage: install-selfhost.sh [options]
  --dir <path>                 Target stack directory (default: /opt/nebulaloom)
  --auth-mode <team|personal>  Initial auth profile: team (multi-user org, default) or personal (loopback single-user)
  --domain <hostname>          Public domain metadata for federation/reverse-proxy (optional; TLS via Caddy/Nginx)
  --bind <ip>                  Host bind IP (default: 127.0.0.1; use 0.0.0.0 only with --auth-mode team + firewall/TLS)
  --port <port>                HTTP port (default: 3100)
  --image <image:tag>          Concrete versioned image tag (default: nebulaloom-app:2.9.0, never :latest)
  --expected-version <semver>  Verify /api/ready reports this exact version (optional)
  --offline-tar <file>         Strict air-gapped install from local image tarball (ZERO network pulls)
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
    --image) IMAGE="${2:-nebulaloom-app:2.9.0}"; shift 2 ;;
    --expected-version) EXPECTED_VERSION="${2:-}"; shift 2 ;;
    --offline-tar) OFFLINE_TAR="${2:-}"; shift 2 ;;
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

cp "${REPO_ROOT}/deploy/lite/docker-compose.yml" "${INSTALL_DIR}/docker-compose.yml"
cp "${SCRIPT_DIR}/upgrade-selfhost.sh" "${INSTALL_DIR}/scripts/upgrade-selfhost.sh"
chmod +x "${INSTALL_DIR}/scripts/upgrade-selfhost.sh"

echo "==> [2/5] Initializing zero-telemetry .env (preserving existing .env if present)..."
ENV_FILE="${INSTALL_DIR}/.env"
AUTO_ENABLE_PLUGINS=""
if [[ "$AUTH_MODE" == "team" ]]; then
  AUTO_ENABLE_PLUGINS="official.auth-org,official.im,official.docs,official.tasks,official.calendar,official.rtc-tytalk,official.openclaw,official.automation"
fi

if [[ ! -f "${ENV_FILE}" ]]; then
  VAULT_KEY="$(gen_hex)"
  SESSION_SECRET="$(gen_hex)"
  BOOTSTRAP_TOKEN=""
  if [[ "$AUTH_MODE" == "personal" ]]; then
    # Required for Layer 1 Secure-by-Default Guard when container binds internal 0.0.0.0 behind host 127.0.0.1 mapping
    BOOTSTRAP_TOKEN="$(gen_hex)"
  fi
  cat > "${ENV_FILE}" <<EOF
NEBULALOOM_IMAGE=${IMAGE}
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
  [[ -n "$ENV_IMG" ]] && IMAGE="$ENV_IMG"
  [[ -n "$ENV_PORT" ]] && PORT="$ENV_PORT"
  [[ -n "$ENV_BIND" ]] && BIND_HOST="$ENV_BIND"
  [[ -n "$ENV_AUTH" ]] && AUTH_MODE="$ENV_AUTH"
  [[ -n "$ENV_DOM" ]] && DOMAIN="$ENV_DOM"
fi

# Prerequisite probe (run in BOTH dry-run and live modes for honest diagnostics)
HAS_DOCKER="no"
HAS_COMPOSE="no"
HAS_CURL="no"
command -v docker >/dev/null 2>&1 && HAS_DOCKER="yes"
if [[ "$HAS_DOCKER" == "yes" ]] && docker compose version >/dev/null 2>&1; then HAS_COMPOSE="yes"; fi
command -v curl >/dev/null 2>&1 && HAS_CURL="yes"

if [[ "${DRY_RUN}" == "true" ]]; then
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

echo "==> [4/5] Starting NebulaLoom Lite via docker compose..."
cd "${INSTALL_DIR}"
docker compose config >/dev/null
docker compose up -d --no-build --pull never

echo "==> [5/5] Verifying /api/ready (DB + Blob + Core Plugins)..."
PROBE_HOST="${BIND_HOST}"
if [[ "$PROBE_HOST" == "0.0.0.0" || "$PROBE_HOST" == "::" ]]; then
  PROBE_HOST="127.0.0.1"
fi
READY_URL="http://${PROBE_HOST}:${PORT}/api/ready"
for _ in $(seq 1 45); do
  BODY="$(curl -sf --connect-timeout 3 --max-time 5 "${READY_URL}" 2>/dev/null || true)"
  if [[ -n "$BODY" ]] && printf '%s' "$BODY" | grep -qF '"ready":true'; then
    if [[ -n "$EXPECTED_VERSION" ]] && ! printf '%s' "$BODY" | grep -qF "\"version\":\"${EXPECTED_VERSION}\""; then
      echo "ERROR: /api/ready responded, but version did not match expected '${EXPECTED_VERSION}': ${BODY}" >&2
      exit 1
    fi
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
