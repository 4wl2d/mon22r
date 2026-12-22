#!/usr/bin/env bash
# Replaces the database with a backup:  /opt/mon22r/bin/restore.sh [--previous] <file in backups/ | latest>
#
# The application is stopped, the backup is verified, the database files that were there are moved aside
# (mon22r.sqlite.before-restore-<time> in the data volume), and the application is started again.
# Everything written after the backup was taken is no longer in the active database.
#
# With --previous the release before the current one is started on the backup. This is the way back from a release
# whose migration the previous release cannot live with: rollback.sh alone cannot start it, and restoring without
# --previous would only let the current release migrate the backup again. `latest` is then the newest backup made
# before a release.

# shellcheck source=deploy/server/lib.sh
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

kind=""
if [[ "${1:-}" == "--previous" ]]; then
  kind="pre-deploy-"
  shift
fi
target="${1:-}"
[[ -n "$target" ]] || die "usage: restore.sh [--previous] <backup file name | latest>"

lock
current="$(release_name current)" || die "no current release"
image="$(release_image "$current")"
next="$current"
if [[ -n "$kind" ]]; then
  next="$(release_name previous)" || die "no previous release is installed"
  [[ "$next" != "$current" ]] || die "the previous release is already current"
  [[ -f "$ROOT/releases/$next/image" ]] || die "release $next is not installed"
fi

if [[ "$target" == "latest" ]]; then
  target="$(backups_by_time "$image" | grep "^mon22r-$kind" | tail -n 1 || true)"
  [[ -n "$target" ]] || die "no backups in $ROOT/backups"
fi
target="$(basename "$target")"
backups_by_time "$image" | grep -qxF "$target" || die "$ROOT/backups/$target is not a backup file"

log "verifying $target"
tool "$image" verify "/backups/$target" || die "the backup failed verification; nothing was changed"

log "stopping the application"
compose stop app
log "restoring $target"
if ! tool "$image" restore "/backups/$target"; then
  compose start app || true
  die "restore failed; the application was started again on the database it had"
fi
own_data "$(release_image "$next")"
if [[ "$next" != "$current" ]]; then
  activate "$next"
  printf '%s\n' "$current" >"$ROOT/previous"
fi
compose up -d
if [[ "$next" != "$current" ]]; then reload_proxy; fi
wait_healthy "$next" || die "the application did not become healthy after the restore"
printf '%s %s restored=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$next" "$target" >>"$ROOT/releases.log"
log "restored $target; release $next is healthy"
health_json || true
