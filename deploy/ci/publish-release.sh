#!/usr/bin/env bash
# Tags the commit that has just gone live and publishes a GitHub release with what changed since the one before it.
# Prints one line about the result. Needs `gh` with its settings, and a checkout with the history and the tags.
#
# It can be run again days later, when newer releases are already out. So the release before this one is looked up
# in the history of the commit, and this one is marked as the latest only when it is.
set -euo pipefail

RELEASE_TAG='v[0-9][0-9][0-9][0-9].[0-9][0-9].[0-9][0-9]-*'

# These tags can never be moved or deleted, so a commit released again keeps its first one.
tag="$(git tag --points-at HEAD --list "$RELEASE_TAG" | head -n 1)"
if [[ -n "$tag" ]]; then
  echo "This commit was already published as $tag."
  exit 0
fi

commit="$(git rev-parse HEAD)"
tag="v$(date -u +%Y.%m.%d)-${commit:0:7}"
options=(--target "$commit" --title "$tag" --generate-notes)
previous="$(git describe --tags --abbrev=0 --match "$RELEASE_TAG" HEAD 2>/dev/null)" || previous=""
[[ -z "$previous" ]] || options+=(--notes-start-tag "$previous")
[[ -z "$(git tag --contains HEAD --list "$RELEASE_TAG")" ]] || options+=(--latest=false)
gh release create "$tag" "${options[@]}"
