#!/usr/bin/env bash
# The repository is public. This looks for what must never be committed to it: credentials, addresses of real
# servers and people, and files with real data. It complements GitHub's secret scanning with what is specific here.
# It names the file and the line but not the text: the pipeline's log is public too.
#
# Made-up values that are fine: bot tokens of the bot 1000000, loopback and documentation addresses (RFC 5737),
# and mail at example.com, example.org or .test.
set -euo pipefail

found=0

report() {
  printf '%s\n' "$1"
  sed 's/^/  /'
  found=1
}

# search <what it is> <pattern> [<pattern of matches that are fine>]
search() {
  local what="$1" pattern="$2" allowed="${3:-^$}" matches status=0
  matches="$(git grep --cached -nIoE -e "$pattern" -- ':!pnpm-lock.yaml')" || status=$?
  if ((status > 1)); then
    printf 'The search for "%s" did not run\n' "$what" >&2
    exit 1
  fi
  # A line is "file:line:match"; only the match is compared with what is allowed.
  matches="$(printf '%s\n' "$matches" | grep . | grep -vE "^[^:]+:[0-9]+:($allowed)" | cut -d: -f1,2 | sort -u || true)"
  [[ -z "$matches" ]] || report "$what" <<<"$matches"
}

search "Looks like a Telegram bot token" '[0-9]{6,12}:[A-Za-z0-9_-]{30,}' '1000000:'
search "Private key" '-----BEGIN [A-Z ]*PRIVATE KEY'
search "Access token" '(gh[pousr]_|github_pat_|npm_)[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}'
search "Network address of a real host" '[0-9]{1,3}(\.[0-9]{1,3}){3}' \
  '127\.|0\.0\.0\.0$|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.'
search "Host name with an address in it" '[0-9]{1,3}(-[0-9]{1,3}){3}\.(sslip|nip)\.io' '(192-0-2|198-51-100|203-0-113)-'
# Looked for where this project writes them: after one of these names or in a set, also when others come first.
person='([Ii][Dd][Ss]?|[Bb]y|OWNER|GUEST|MEMBER|OTHER|STRANGER)'
id='[0-9](_?[0-9]){7,9}([^0-9_]|$)'
search "Telegram ID of a real person" \
  "(${person}[\"']?[ ]*[:=][ ]*[\"'[]?([0-9_]+[ ]*,[ ]*)*|Set\(\[([^]]*[^0-9_])?)$id"
search "Mail address" '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}' '.*(@|\.)(example\.(com|org)|test)$'

files="$(git ls-files | grep -E '(^|/)\.env($|\.)|\.(sqlite|db|pem|key|p12|pfx|csv|xlsx?|ofx)(\.gz)?$' | grep -vE '(^|/)\.env\.example$' || true)"
[[ -z "$files" ]] || report "File that belongs outside the repository" <<<"$files"

((found == 0)) || exit 1
echo "Nothing private in the repository"
