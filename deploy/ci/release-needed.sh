#!/usr/bin/env bash
# Decides whether a push to main changed anything that runs in production. Prints one line for $GITHUB_OUTPUT,
# `release=true` or `release=false`, and the reason on stderr.
#
# Every commit since the last one that went live counts, and the pipeline marks that one with a release tag. That way a
# failed release is picked up by the next push. The commits are looked at one by one, because one that went live
# but could not be tagged and then was reverted leaves no difference between the tag and HEAD. Only paths that are known to stay out of the image and off the
# server are ignored: a new kind of file, a missing tag, or any doubt means a release.
set -euo pipefail

RELEASE_TAG='v[0-9][0-9][0-9][0-9].[0-9][0-9].[0-9][0-9]-*'
# Everything here is excluded by .dockerignore or never copied by the Dockerfile, and is not sent by the release job.
IGNORED='^(docs|\.github|deploy/ci)/|^(apps|packages)/[^/]+/(test|scripts)/|^[^/]+\.md$'
IGNORED+='|^(biome\.json|vitest\.config\.ts|tsconfig\.test\.json|\.(editorconfig|gitattributes|gitignore|nvmrc|env\.example))$'

decide() {
  printf 'release=%s\n' "$1"
  printf '%s\n' "$2" >&2
  exit 0
}

last="$(git describe --tags --abbrev=0 --match "$RELEASE_TAG" HEAD 2>/dev/null)" ||
  decide true "No earlier release is tagged in this history, so this one goes out."
# Without rename detection a file that moved away from the application counts as a change of the application.
changed="$(git -c core.quotePath=false log -m --format= --name-only --no-renames "$last..HEAD")" ||
  decide true "Could not compare with $last, so this one goes out."
# grep answers 1 when every path is ignored. Anything above that means it could not tell.
relevant="$(grep -vE "$IGNORED" <<<"$changed")" || (($? == 1)) ||
  decide true "Could not read the list of changes since $last, so this one goes out."

[[ -n "$relevant" ]] || decide false "Nothing that runs in production changed since $last."
decide true "Changed since $last: $(sort -u <<<"$relevant" | head -n 5 | paste -sd ' ' -)"
