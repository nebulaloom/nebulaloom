#!/usr/bin/env bash
# NebulaLoom Self-Host Lite Standalone Bootstrap Installer (Zero Source Checkout Required)
#
# Recommended verifiable usage (download, inspect, then execute):
#   curl -fsSL https://nebulaloom.com/install.sh -o install-nebulaloom.sh
#   less install-nebulaloom.sh
#   sudo bash install-nebulaloom.sh --version v2.10.1
#
# All remaining arguments (e.g. --dir, --port, --bind, --auth-mode, --domain, --offline-tar, --dry-run)
# are forwarded verbatim to the verified release bundle's install-selfhost.sh.
set -euo pipefail
umask 077

REPO="${NEBULALOOM_RELEASE_REPO:-nebulaloom/nebulaloom}"
VERSION_TAG="${NEBULALOOM_RELEASE_TAG:-v2.10.1}"
RELEASE_BASE_URL="${NEBULALOOM_RELEASE_BASE_URL:-}"
LOCAL_BUNDLE=""
LOCAL_BUNDLE_SHA256=""
CHECKSUMS_FILE=""
FORWARD_ARGS=()

usage() {
  cat <<'EOF'
Usage: install.sh [bootstrap options] [install-selfhost.sh options]

Bootstrap options:
  --version <vX.Y.Z>             Release tag to install (default: v2.10.1)
  --bundle <path.tar.gz>         Use a pre-downloaded Lite installer bundle (Compose + scripts only;
                                 does NOT include Docker image — combine with --offline-tar for air-gapped install)
  --bundle-sha256 <64-hex>       Trusted SHA-256 digest (required with --bundle; also optional pin for mirrors)
  --checksums <path>             Local SHA256SUMS-selfhost.txt file (alternative to --bundle-sha256 with --bundle)
  --release-base-url <url>       Override release download base URL (optional mirror; pass --bundle-sha256 from
                                 official GitHub Release to pin publisher digest independently)
  -h, --help                     Show this help message

Forwarded install-selfhost.sh options:
  --dir <path>                   Target stack directory (default: /opt/nebulaloom)
  --auth-mode <team|personal>    team (multi-user org, default) or personal (loopback single-user)
  --domain <hostname>            Public domain metadata (TLS terminated via Caddy/Nginx)
  --bind <ip>                    Host bind IP (default: 127.0.0.1)
  --port <port>                  Host HTTP port (default: 3100)
  --image <image:tag>            Override container image tag (default: ghcr.io/nebulaloom/nebulaloom:<tag>)
  --offline-tar <file.tar>       Load a local Docker image tarball without registry pulls
  --force-reconfigure            Allow updating compose/upgrade scripts in an existing install dir (preserves .env)
  --dry-run                      Stage config & check host prerequisites without starting containers
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version) VERSION_TAG="${2:-}"; shift 2 ;;
    --bundle) LOCAL_BUNDLE="${2:-}"; shift 2 ;;
    --bundle-sha256) LOCAL_BUNDLE_SHA256="${2:-}"; shift 2 ;;
    --checksums) CHECKSUMS_FILE="${2:-}"; shift 2 ;;
    --release-base-url) RELEASE_BASE_URL="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) FORWARD_ARGS+=("$1"); shift ;;
  esac
done

if [[ ! "$VERSION_TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$ ]]; then
  echo "ERROR: Invalid --version '${VERSION_TAG}' (expected concrete release tag like v2.10.1)." >&2
  exit 2
fi

PLAIN_VERSION="${VERSION_TAG#v}"
DEFAULT_IMAGE="ghcr.io/nebulaloom/nebulaloom:${VERSION_TAG}"
BUNDLE_NAME="nebulaloom-lite-${VERSION_TAG}.tar.gz"
SUMS_NAME="SHA256SUMS-selfhost.txt"

if [[ -z "$RELEASE_BASE_URL" ]]; then
  RELEASE_BASE_URL="https://github.com/${REPO}/releases/download/${VERSION_TAG}"
fi
RELEASE_BASE_URL="${RELEASE_BASE_URL%/}"

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    echo "ERROR: Neither sha256sum nor shasum is installed; cannot verify bundle integrity." >&2
    return 1
  fi
}

lookup_unique_sha256() {
  local sums_path="$1"
  local target_name="$2"
  awk -v f="$target_name" '
    $2 == f || $2 == ("*" f) {
      sha = tolower($1)
      n++
    }
    END {
      if (n != 1) exit 1
      print sha
    }
  ' "$sums_path"
}

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/nebulaloom-bootstrap.XXXXXX")"
cleanup() { rm -rf "$WORK_DIR"; }
trap cleanup EXIT

BUNDLE_PATH="${WORK_DIR}/${BUNDLE_NAME}"
EXPECTED_SHA=""

if [[ -n "$LOCAL_BUNDLE" ]]; then
  if [[ ! -f "$LOCAL_BUNDLE" ]]; then
    echo "ERROR: Local bundle not found: ${LOCAL_BUNDLE}" >&2
    exit 1
  fi
  if [[ -n "$LOCAL_BUNDLE_SHA256" ]]; then
    EXPECTED_SHA="$(printf '%s' "$LOCAL_BUNDLE_SHA256" | tr '[:upper:]' '[:lower:]')"
  elif [[ -n "$CHECKSUMS_FILE" ]]; then
    if [[ ! -f "$CHECKSUMS_FILE" ]]; then
      echo "ERROR: Checksums file not found: ${CHECKSUMS_FILE}" >&2
      exit 1
    fi
    EXPECTED_SHA="$(lookup_unique_sha256 "$CHECKSUMS_FILE" "$BUNDLE_NAME" || true)"
  else
    echo "ERROR: --bundle requires --bundle-sha256 <64-hex> or --checksums <SHA256SUMS-selfhost.txt>." >&2
    echo "       Refusing to execute an unverified local installer bundle." >&2
    exit 2
  fi
  if [[ -z "$EXPECTED_SHA" || ! "$EXPECTED_SHA" =~ ^[a-f0-9]{64}$ ]]; then
    echo "ERROR: Invalid or missing expected SHA-256 digest for ${BUNDLE_NAME}." >&2
    exit 2
  fi
  cp -- "$LOCAL_BUNDLE" "$BUNDLE_PATH"
  ACTUAL_SHA="$(sha256_file "$BUNDLE_PATH" | tr '[:upper:]' '[:lower:]')"
  if [[ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]]; then
    echo "ERROR: Local bundle SHA-256 checksum mismatch for ${BUNDLE_NAME}!" >&2
    echo "       Expected: ${EXPECTED_SHA}" >&2
    echo "       Actual  : ${ACTUAL_SHA}" >&2
    exit 1
  fi
  echo "==> Local Lite bundle SHA-256 verified: ${ACTUAL_SHA}"
else
  if ! command -v curl >/dev/null 2>&1; then
    echo "ERROR: curl is required to download release bundle ${BUNDLE_NAME}." >&2
    exit 1
  fi
  echo "==> Downloading ${BUNDLE_NAME} (${VERSION_TAG})..."
  curl -fsSL --connect-timeout 10 --max-time 120 "${RELEASE_BASE_URL}/${BUNDLE_NAME}" -o "$BUNDLE_PATH"

  if [[ -n "$LOCAL_BUNDLE_SHA256" ]]; then
    EXPECTED_SHA="$(printf '%s' "$LOCAL_BUNDLE_SHA256" | tr '[:upper:]' '[:lower:]')"
    if [[ ! "$EXPECTED_SHA" =~ ^[a-f0-9]{64}$ ]]; then
      echo "ERROR: Invalid --bundle-sha256 '${LOCAL_BUNDLE_SHA256}'." >&2
      exit 2
    fi
  else
    curl -fsSL --connect-timeout 10 --max-time 30 "${RELEASE_BASE_URL}/${SUMS_NAME}" -o "${WORK_DIR}/${SUMS_NAME}"
    EXPECTED_SHA="$(lookup_unique_sha256 "${WORK_DIR}/${SUMS_NAME}" "$BUNDLE_NAME" || true)"
  fi
  if [[ -z "$EXPECTED_SHA" || ! "$EXPECTED_SHA" =~ ^[a-f0-9]{64}$ ]]; then
    echo "ERROR: Could not find unique valid SHA-256 checksum for ${BUNDLE_NAME} in ${SUMS_NAME}." >&2
    exit 1
  fi
  ACTUAL_SHA="$(sha256_file "$BUNDLE_PATH" | tr '[:upper:]' '[:lower:]')"
  if [[ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]]; then
    echo "ERROR: SHA-256 checksum mismatch for ${BUNDLE_NAME}!" >&2
    echo "       Expected: ${EXPECTED_SHA}" >&2
    echo "       Actual  : ${ACTUAL_SHA}" >&2
    exit 1
  fi
  echo "    SHA-256 verified: ${ACTUAL_SHA}"
fi

# Strictly validate BOTH exact full archive member names (via tar -tzf, zero space splitting!)
# AND regular-file types (via tar -tzvf, blocking symlinks/hardlinks/dirs/devices) BEFORE extraction!
ARCHIVE_NAMES="$(tar -tzf "$BUNDLE_PATH")"
ARCHIVE_LONG="$(tar -tzvf "$BUNDLE_PATH")"
CNT_VERSION=0
CNT_COMPOSE=0
CNT_INSTALL=0
CNT_UPGRADE=0
TOTAL_NAMES=0
while IFS= read -r member; do
  [[ -z "$member" ]] && continue
  TOTAL_NAMES=$((TOTAL_NAMES + 1))
  clean="${member#./}"
  case "$clean" in
    VERSION) CNT_VERSION=$((CNT_VERSION + 1)) ;;
    docker-compose.yml) CNT_COMPOSE=$((CNT_COMPOSE + 1)) ;;
    install-selfhost.sh) CNT_INSTALL=$((CNT_INSTALL + 1)) ;;
    upgrade-selfhost.sh) CNT_UPGRADE=$((CNT_UPGRADE + 1)) ;;
    *)
      echo "ERROR: Unexpected or unsafe archive member in release bundle: ${member}" >&2
      exit 1
      ;;
  esac
done <<< "$ARCHIVE_NAMES"

if [[ "$CNT_VERSION" -ne 1 || "$CNT_COMPOSE" -ne 1 || "$CNT_INSTALL" -ne 1 || "$CNT_UPGRADE" -ne 1 || "$TOTAL_NAMES" -ne 4 ]]; then
  echo "ERROR: Release archive must contain exactly 1 each of VERSION, docker-compose.yml, install-selfhost.sh, upgrade-selfhost.sh." >&2
  exit 1
fi

TOTAL_LONG=0
while IFS= read -r line; do
  [[ -z "$line" ]] && continue
  TOTAL_LONG=$((TOTAL_LONG + 1))
  mode_char="${line:0:1}"
  if [[ "$mode_char" != "-" ]]; then
    echo "ERROR: Non-regular archive member rejected before extraction: ${line}" >&2
    exit 1
  fi
  if [[ "$line" == *" -> "* || "$line" == *" link to "* ]]; then
    echo "ERROR: Linked archive member rejected before extraction: ${line}" >&2
    exit 1
  fi
done <<< "$ARCHIVE_LONG"

if [[ "$TOTAL_LONG" -ne "$TOTAL_NAMES" ]]; then
  echo "ERROR: Archive listing count mismatch (${TOTAL_LONG} != ${TOTAL_NAMES}); rejecting malformed archive." >&2
  exit 1
fi

BUNDLE_DIR="${WORK_DIR}/bundle"
mkdir -p "$BUNDLE_DIR"
tar -xzf "$BUNDLE_PATH" -C "$BUNDLE_DIR"

# Strictly validate required bundle entries are regular files (no symlinks) and match requested release tag
for entry in VERSION docker-compose.yml install-selfhost.sh upgrade-selfhost.sh; do
  entry_path="${BUNDLE_DIR}/${entry}"
  if [[ ! -f "$entry_path" || -L "$entry_path" ]]; then
    echo "ERROR: Release bundle missing valid regular file: ${entry}" >&2
    exit 1
  fi
done

BUNDLE_VERSION="$(tr -d '[:space:]' < "${BUNDLE_DIR}/VERSION")"
if [[ "$BUNDLE_VERSION" != "$VERSION_TAG" ]]; then
  echo "ERROR: Bundle VERSION '${BUNDLE_VERSION}' does not match requested --version '${VERSION_TAG}'." >&2
  exit 1
fi

INNER_INSTALLER="${BUNDLE_DIR}/install-selfhost.sh"
chmod +x "$INNER_INSTALLER"

# Inject default GHCR image & expected-version unless caller explicitly passed them
HAS_IMAGE="false"
HAS_EXPECTED="false"
for arg in "${FORWARD_ARGS[@]+"${FORWARD_ARGS[@]}"}"; do
  [[ "$arg" == "--image" ]] && HAS_IMAGE="true"
  [[ "$arg" == "--expected-version" ]] && HAS_EXPECTED="true"
done

FINAL_ARGS=()
[[ "$HAS_IMAGE" == "false" ]] && FINAL_ARGS+=("--image" "$DEFAULT_IMAGE")
[[ "$HAS_EXPECTED" == "false" ]] && FINAL_ARGS+=("--expected-version" "$PLAIN_VERSION")
if [[ ${#FORWARD_ARGS[@]} -gt 0 ]]; then
  FINAL_ARGS+=("${FORWARD_ARGS[@]}")
fi

# Invoke as child process (NOT exec) so trap cleanup EXIT always removes WORK_DIR cleanly
bash "$INNER_INSTALLER" "${FINAL_ARGS[@]}"
