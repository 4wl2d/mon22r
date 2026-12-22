#!/usr/bin/env bash
# Fast deployment contract tests. No Docker daemon, network, credentials, or real ledger.
set -euo pipefail

# lib.sh probes Docker once to decide whether sudo is needed.
docker() { return 0; }
# shellcheck source=deploy/server/lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")/../server" && pwd)/lib.sh"

sha=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
other=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
good="{\"ok\":true,\"version\":\"$sha\",\"polling\":\"ok\"}"

reject() {
  if "$@"; then
    printf 'FAIL: accepted what has to be refused: %s\n' "$*" >&2
    exit 1
  fi
}

healthy_response "$good" "$sha"
healthy_response '<!doctype html><title>preserved legacy</title>' legacy
reject healthy_response "$good" legacy
reject healthy_response '<!doctype html><title>old application</title>' "$sha"
reject healthy_response "$good" "$other"
reject healthy_response "{\"ok\":false,\"version\":\"$sha\",\"polling\":\"ok\"}" "$sha"
reject healthy_response "{\"ok\":true,\"version\":\"$sha\",\"polling\":\"starting\"}" "$sha"
reject healthy_response "{\"ok\":true,\"version\":\"$sha\",\"polling\":\"stale\"}" "$sha"

# Failed waits advance virtual time instead of sleeping.
sleep() { SECONDS=$((SECONDS + 61)); }
health_json() { printf '%s\n' "$answer"; }
setting() { printf 'ledger.test\n'; }
curl() { printf '%s\n' "$answer"; }
HEALTH_TIMEOUT=3
MON22R_PUBLIC_CHECK=on

answer="$good"
wait_healthy "$sha"
wait_public "$sha"
answer='<!doctype html><title>old application</title>'
reject wait_healthy "$sha"
reject wait_public "$sha"
answer="{\"ok\":true,\"version\":\"$other\",\"polling\":\"ok\"}"
reject wait_healthy "$sha"
reject wait_public "$sha"
answer="{\"ok\":true,\"version\":\"$sha\",\"polling\":\"starting\"}"
reject wait_healthy "$sha"
reject wait_public "$sha"

# Configuration errors must return to the recovery path, not exit its caller.
setting() { return 0; }
reject wait_public "$sha"

printf 'Deployment health contracts passed\n'

# restore.sh as a whole, against a stand-in for Docker. Release $sha has raised the compatibility floor, so $other
# starts only on a database from before it, and $sha migrates whatever it finds.
scripts="$(cd "$(dirname "${BASH_SOURCE[0]}")/../server" && pwd)"
world="$(mktemp -d)"
trap 'rm -rf "$world"' EXIT
daily=mon22r-daily-20261112T090000Z.sqlite.gz
before=mon22r-pre-deploy-20261112T080000Z.sqlite.gz

mkdir "$world/bin"
# `docker info` fails, so every call goes through sudo: old versions of bash cannot expand the empty prefix.
printf '#!/bin/sh\nshift\nexec "$@"\n' >"$world/bin/sudo"
printf '#!/bin/sh\nexit 0\n' >"$world/bin/flock"
cat >"$world/bin/docker" <<'DOCKER'
#!/bin/sh
root="$MON22R_ROOT"
current="$(cat "$root/current")"
case "$*" in
info) exit 1 ;;
*"--entrypoint ls"*) ls "$root/backups" ;;
*"--entrypoint id"*) echo 1000 ;;
*"tools.js restore"*)
  echo restore >>"$root/calls"
  [ ! -f "$root/broken" ] || exit 1
  echo old >"$root/schema"
  ;;
"compose "*" stop app") echo stop >>"$root/calls" ;;
"compose "*" start app" | "compose "*" up "*)
  echo "start $MON22R_IMAGE" >>"$root/calls"
  [ "$current" != "$NEW" ] || echo new >"$root/schema"
  ;;
"compose "*" ps "*) echo container ;;
"exec "*" node "*)
  [ "$current" = "$NEW" ] || [ "$(cat "$root/schema")" = old ] || exit 1
  printf '{"ok":true,"version":"%s","polling":"ok"}\n' "$current"
  ;;
esac
DOCKER
chmod +x "$world"/bin/*

# A server where $sha is live and $other was before it.
install_world() {
  rm -rf "$world/root"
  mkdir -p "$world/root/backups" "$world/root/releases"
  local name
  for name in "$sha" "$other"; do
    mkdir "$world/root/releases/$name"
    printf 'mon22r:%s\n' "$name" >"$world/root/releases/$name/image"
    printf 'compose of %s\n' "$name" >"$world/root/releases/$name/compose.yml"
    : >"$world/root/releases/$name/Caddyfile"
  done
  printf '%s\n' "$sha" >"$world/root/current"
  printf '%s\n' "$other" >"$world/root/previous"
  printf 'new\n' >"$world/root/schema"
  : >"$world/root/backups/$daily"
  : >"$world/root/backups/$before"
  : >"$world/root/calls"
}

restore() {
  PATH="$world/bin:$PATH" NEW="$sha" MON22R_ROOT="$world/root" MON22R_HEALTH_TIMEOUT=1 \
    bash "$scripts/restore.sh" "$@" >"$world/output" 2>&1
}

expect() {
  if [[ "$2" != "$3" ]]; then
    printf 'FAIL: %s: expected "%s", got "%s"\n' "$1" "$3" "$2" >&2
    cat "$world/output" >&2
    exit 1
  fi
}

state() {
  printf '%s %s %s' "$(cat "$world/root/current")" "$(cat "$world/root/previous")" "$(cat "$world/root/schema")"
}

install_world
restore --previous "$before" || expect 'restore --previous' failed ok
expect 'the previous release runs on the restored database' "$(state)" "$other $sha old"
expect 'its stack definition is active' "$(cat "$world/root/compose.yml")" "compose of $other"
expect 'it is started once, after the restore' "$(tail -n 1 "$world/root/calls")" "start mon22r:$other"

install_world
restore --previous latest || expect 'restore --previous latest' failed ok
expect 'latest is the backup made before a release' "$(grep -c "restored=$before" "$world/root/releases.log")" 1

install_world
restore latest || expect 'restore latest' failed ok
expect 'a plain restore keeps the release' "$(state)" "$sha $other new"
expect 'latest is the newest backup' "$(grep -c "restored=$daily" "$world/root/releases.log")" 1

install_world
rm "$world/root/previous"
reject restore --previous "$before"
expect 'nothing is stopped without a previous release' "$(cat "$world/root/calls")" ''

install_world
: >"$world/root/broken"
reject restore --previous "$before"
expect 'a failed restore leaves the release running' "$(state)" "$sha $other new"

printf 'Restore contracts passed\n'
