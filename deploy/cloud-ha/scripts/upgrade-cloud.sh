#!/usr/bin/env bash
# Run locally on the operator host with a reviewed, preloaded versioned image.
set -euo pipefail
umask 077
STACK_DIR="${STACK_DIR:-/opt/nebulaloom-cloud}"
NEW_IMAGE=${1:?Specify a reviewed image:version}
[[ "$NEW_IMAGE" =~ ^[a-z0-9][a-z0-9./:-]*:[A-Za-z0-9_.-]+$ && "$NEW_IMAGE" != *:latest ]] || exit 2
cd "$STACK_DIR"
test -f .env && test ! -L .env || exit 2
mkdir .upgrade-lock || exit 3
trap 'rm -f .upgrade-lock/next; rmdir .upgrade-lock' EXIT
previous=$(docker inspect -f '{{.Image}}' nebulaloom-cloud)
test -n "$previous"
docker image inspect "$NEW_IMAGE" >/dev/null
bash ./scripts/backup-cloud.sh
awk -v image="$NEW_IMAGE" '/^NEBULALOOM_IMAGE=/{if(!seen++) print "NEBULALOOM_IMAGE="image;next} {print} END{if(!seen) print "NEBULALOOM_IMAGE="image}' .env > .upgrade-lock/next
apply(){ NEBULALOOM_IMAGE="$1" docker compose up -d --no-deps --no-build --pull never nebulaloom-cloud; }
rollback(){ trap - ERR; echo 'Restoring previous app image' >&2; apply "$previous"; exit 1; }
trap rollback ERR
apply "$NEW_IMAGE"
for i in {1..40};do
  if docker exec -e EXPECTED_VERSION="${EXPECTED_VERSION:-}" nebulaloom-cloud node -e "fetch('http://127.0.0.1:3100/api/health').then(r=>r.json()).then(d=>process.exit(d.ok&&d.dbDriver==='postgres'&&(!process.env.EXPECTED_VERSION||d.version===process.env.EXPECTED_VERSION)?0:1))" 2>/dev/null;then
    mv .upgrade-lock/next .env
    trap - ERR
    echo 'Application healthy. Database, storage and hub containers unchanged.'
    exit 0
  fi
  sleep 1
done
rollback
