#!/usr/bin/env bash
# Installs IntraCode on a clean machine and proves the whole life of a
# release: install, Run, upgrade, broken upgrade, rollback and reboot.
#
#   tools/release/smoke/run.sh        needs Docker and about three minutes
#
# Run it alone: with a busy CPU IntraCode refuses the Run, as it should.
#
# Behind a proxy that signs TLS again, set SMOKE_CA to its certificate.
# Only the Harness is a fixture, because a real one needs provider credentials.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source=$(git -C "$here" rev-parse --show-toplevel)
name="factory-smoke-$$"
context=$(mktemp -d)
trap 'docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf "$context"' EXIT

cp "$(command -v bun)" "$context/bun"
docker build -q -f "$here/Dockerfile" -t factory-smoke \
  --network host --build-arg http_proxy --build-arg https_proxy "$context" >/dev/null
docker run -d --name "$name" --privileged --cgroupns private \
  --tmpfs /run --tmpfs /run/lock \
  -v "$source:/source:ro" ${SMOKE_CA:+-v "$SMOKE_CA:/etc/smoke-ca.crt:ro"} factory-smoke >/dev/null

in_machine() {
  docker exec -u ana -e USER=ana -e HOME=/home/ana -e XDG_RUNTIME_DIR=/run/user/2000 \
    ${SMOKE_CA:+-e NODE_EXTRA_CA_CERTS=/etc/smoke-ca.crt} \
    -w /home/ana "$name" bash /source/tools/release/smoke/machine.sh "$1"
}
wait_for() {
  for _ in $(seq 60); do
    docker exec "$name" bash -c "$1" >/dev/null 2>&1 && return
    sleep 1
  done
  echo "the machine did not get ready: $1" >&2
  exit 1
}

postgres="su postgres -c 'psql -c \"select 1\"'"
wait_for "$postgres"
docker exec "$name" loginctl enable-linger ana
docker exec "$name" su postgres -c 'createuser --createdb ana'
wait_for 'test -S /run/user/2000/bus'
in_machine install
docker restart "$name" >/dev/null
in_machine reboot
echo "smoke ok"
