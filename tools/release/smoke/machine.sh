#!/usr/bin/env bash
# Runs inside the clean machine, as an ordinary user. See run.sh.
set -euo pipefail
export PATH="$HOME/bin:$PATH"
home="$HOME/.software-factory"
checkout="$HOME/software-factory"

step() { echo "== $*"; }
fail() { echo "FAIL: $*" >&2; journalctl --user -n 40 --no-pager >&2 || true; exit 1; }
serving() { curl -fsS http://127.0.0.1:4310/health | jq -r .release; }
release() { bun run --silent --cwd "$checkout" release "$@"; }
sf() { bun run --silent --cwd "$home/orchestrator" sf -- "$@"; }
runner_is_ready() {
  for _ in $(seq 60); do
    [ "$(curl -fsS http://127.0.0.1:4310/api/runners | jq '[.[] | select(.health.status == "healthy")] | length')" = 1 ] && return
    sleep 1
  done
  fail "the Runner did not register"
}
commit() {
  git -C "$checkout" -c user.name=ana -c user.email=ana@example.test commit -qam "$1"
  git -C "$checkout" rev-parse HEAD
}
deliver() {
  local id result
  result=$(sf run create --project shop --task explore --ticket "$1" --model-tier economy \
    --prompt "Descreva o projeto") || fail "Run not created: $result"
  [[ "$result" =~ [0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12} ]] || fail "no Run id: $result"
  id=${BASH_REMATCH[0]}
  sf run wait "$id" >/dev/null || true # the reason is in the check below
  result=$(sf run show "$id" --json)
  [ "$(jq -r .run.status <<<"$result")" = succeeded ] || fail "Run: $(jq -c '{run: (.run | {status, error}), events: [.events[] | [.type, .data.reason]]}' <<<"$result")"
  [ "$(jq -r .run.result.cleanup.worktreeRemoved <<<"$result")" = true ] || fail "worktree kept"
  [ -z "$(git -C "$HOME/shop" status --porcelain)" ] || fail "the project's checkout changed"
  [ "$(git -C "$HOME/shop" worktree list | wc -l)" = 1 ] || fail "a worktree is still registered"
}

if [ "$1" = reboot ]; then
  step "services come back after a reboot"
  for _ in $(seq 60); do serving >/dev/null 2>&1 && break; sleep 1; done
  runner_is_ready
  deliver AFTER-REBOOT
  exit
fi

step "fixtures: a Harness and a project"
mkdir -p "$HOME/bin"
cat > "$HOME/bin/opencode" <<'SH'
#!/bin/sh
case "$1" in
  --version) echo 2.5.0 ;;
  models) echo fixture/model ;;
  *) echo '{"type":"text","part":{"type":"text","text":"Uma loja."}}'
     echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}' ;;
esac
SH
chmod +x "$HOME/bin/opencode"
git init -q --bare "$HOME/shop.git"
git init -qb dev "$HOME/shop"
echo loja > "$HOME/shop/README.md"
git -C "$HOME/shop" add .
git -C "$HOME/shop" -c user.name=ana -c user.email=ana@example.test commit -qm loja
git -C "$HOME/shop" remote add origin "$HOME/shop.git"
git -C "$HOME/shop" push -q origin dev
git -C "$HOME/shop" fetch -q origin
git config --global --add safe.directory /source/.git
git config --global --add safe.directory /source
git clone -q /source "$checkout"
createdb software_factory

step "install"
first=$(git -C "$checkout" rev-parse HEAD)
release install --role orchestrator
[ "$(serving)" = "$first" ] || fail "wrong release"
release install --role runner
runner_is_ready
[ "$(stat -c %a "$home/orchestrator.env")" = 600 ] || fail "env file is readable by others"
sf project add --id shop --name Shop --repo-path "$HOME/shop" --remote "$HOME/shop.git" \
  --base-branch dev --autonomy 1 --allowed-models 'fixture/model#low' >/dev/null
deliver FIRST

step "upgrade, with the database saved first"
echo '// second' >> "$checkout/apps/orchestrator/src/release.ts"
second=$(commit second)
release install --role orchestrator
[ "$(serving)" = "$second" ] || fail "not upgraded"
[ "$(find "$home/backups" -name '*.dump' -size +0 | wc -l)" = 1 ] || fail "no backup"
[[ "$(pg_restore --list "$home"/backups/*.dump)" == *'TABLE DATA public runs'* ]] || fail "backup without Runs"

step "a release that does not start is undone"
echo 'throw new Error("quebrado");' >> "$checkout/apps/orchestrator/src/release.ts"
commit broken >/dev/null
if release install --role orchestrator; then fail "a broken release was accepted"; fi
[ "$(serving)" = "$second" ] || fail "the working release did not come back"

step "rollback"
release rollback --role orchestrator
[ "$(serving)" = "$first" ] || fail "not rolled back"
runner_is_ready
deliver AFTER-ROLLBACK
release status
