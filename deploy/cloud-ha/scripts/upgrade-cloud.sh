#!/usr/bin/env bash
set -euo pipefail

# Zero-pain versioned upgrade & rollback helper for NebulaLoom Cloud HA stack.
# Usage: ./scripts/upgrade-cloud.sh <image-tag-or-tarball-dir>
# Because nebulaloom-cloud is 100% stateless (PG + Redis + SeaweedFS S3), upgrading or
# rolling back NEVER touches database/object-storage containers.

STACK_DIR="${STACK_DIR:-/opt/nebulaloom-cloud}"
NEW_IMAGE="${1:-nebulaloom-app:latest}"

cd "${STACK_DIR}"
echo "==> Backing up PostgreSQL before upgrade..."
./scripts/backup-cloud.sh

echo "==> Upgrading stateless app & hub to ${NEW_IMAGE}..."
sed -i "s|^NEBULALOOM_IMAGE=.*|NEBULALOOM_IMAGE=${NEW_IMAGE}|" .env
docker compose up -d --no-deps nebulaloom-hub nebulaloom-cloud

echo "==> Waiting for nebulaloom-cloud health check..."
for i in $(seq 1 30); do
  if docker exec nebulaloom-cloud node -e "fetch('http://127.0.0.1:3100/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
    echo "✅ Upgrade healthy!"
    docker compose ps
    exit 0
  fi
  sleep 1
done

echo "❌ Health check timed out! Inspect: docker logs --tail 80 nebulaloom-cloud"
exit 1
