#!/usr/bin/env bash
# One-shot operator approval. The app cannot select a registry, command or image.
set -euo pipefail
umask 077
export STACK_DIR=${STACK_DIR:-/opt/nebulaloom-cloud}
queue=${QUEUE_DIR:-$STACK_DIR/upgrade-queue}
image=${1:?reviewed local image:tag required}; target=${2:?target version required}
[[ $image =~ ^[a-z0-9][a-z0-9./:-]*:[A-Za-z0-9_.-]+$ && $image != *:latest && $target =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 2
cd "$STACK_DIR"
test -d "$queue" && test ! -L "$queue" || exit 2
mkdir .arm-lock || exit 3
nonce=$(openssl rand -hex 16)
cleanup(){ rm -f "$queue/approved.json" "$queue/request-$nonce"; rmdir .arm-lock; }
trap cleanup EXIT
from=$(docker exec nebulaloom-cloud node -p "require('./package.json').version")
[[ $from =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && ${from%%.*} == "${target%%.*}" && $from != "$target" && $(printf '%s\n' "$from" "$target" | sort -V | head -1) == "$from" ]] || exit 2
pinned=$(docker image inspect -f '{{.Id}}' "$image")
test -n "$pinned"
bash scripts/backup-cloud.sh
python3 - "$queue" "$from" "$target" "$nonce" <<'PY'
import datetime,json,os,sys,tempfile
path,old,new,nonce=sys.argv[1:]
expiry=datetime.datetime.now(datetime.timezone.utc)+datetime.timedelta(minutes=10)
with tempfile.NamedTemporaryFile(mode='w',dir=path,delete=False) as f:
 json.dump(dict(nonce=nonce,fromVersion=old,target=new,expiresAt=expiry.isoformat(),**{'from':old}),f)
 os.fchmod(f.fileno(),0o644)
os.replace(f.name,os.path.join(path,'approved.json'))
PY
echo "Waiting up to 10 minutes for site administrator confirmation: $from -> $target"
for i in {1..300};do
 if [[ -f "$queue/request-$nonce" && ! -L "$queue/request-$nonce" ]];then
   test "$pinned" = "$(docker image inspect -f '{{.Id}}' "$image")"
   test "$from" = "$(docker exec nebulaloom-cloud node -p "require('./package.json').version")"
   rm -f "$queue/approved.json"
   EXPECTED_VERSION="$target" bash scripts/upgrade-cloud.sh "$image"
   exit 0
 fi
 sleep 2
done
exit 4
