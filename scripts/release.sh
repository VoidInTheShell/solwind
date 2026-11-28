#!/usr/bin/env bash
# Promote a tested dev build to a stable release.
#
#   scripts/release.sh <dev-tag|latest> [X.Y.Z] [-y]
#
#   scripts/release.sh v0.1.0-dev.12          -> releases 0.1.0 from that build
#   scripts/release.sh latest 0.2.0           -> newest dev build, released as 0.2.0
#
# Steps: check the dev prerelease exists, fast-forward main to its commit,
# push tag vX.Y.Z. The tag push runs .github/workflows/release.yml, which
# retests, packages and publishes the GitHub Release. Uses your local gh/git
# credentials, so main can move even when the commit touches workflow files
# (the Actions token cannot do that).
set -euo pipefail
cd "$(dirname "$0")/.."

from="${1:-}"; version="${2:-}"; yes=""
for a in "$@"; do [ "$a" = "-y" ] && yes=1; done
[ "$version" = "-y" ] && version=""
[ -n "$from" ] || { sed -n '2,13p' "$0"; exit 2; }

git fetch --quiet origin --tags --prune --prune-tags
git fetch --quiet origin main dev 2>/dev/null || git fetch --quiet origin dev

if [ "$from" = "latest" ]; then
  from=$(gh release list --limit 50 --json tagName,isPrerelease \
    --jq '[.[] | select(.isPrerelease)][0].tagName // empty')
  [ -n "$from" ] || { echo "no dev prerelease found" >&2; exit 1; }
fi

pre=$(gh release view "$from" --json isPrerelease --jq .isPrerelease 2>/dev/null || true)
[ "$pre" = "true" ] || { echo "$from is not a published dev prerelease" >&2; exit 1; }
sha=$(git rev-list -n1 "$from")

if [ -z "$version" ]; then
  version="${from#v}"; version="${version%%-*}"
fi
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "bad version: $version" >&2; exit 1; }
tag="v$version"
if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
  echo "$tag already exists" >&2; exit 1
fi

latest=$(git tag --list 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -1 | sed 's/^v//' || true)
if [ -n "$latest" ] && [ "$(node scripts/version.mjs --compare "$version" "$latest")" != "1" ]; then
  echo "$version must be greater than the latest release $latest" >&2; exit 1
fi

if git rev-parse -q --verify refs/remotes/origin/main >/dev/null; then
  git merge-base --is-ancestor origin/main "$sha" \
    || { echo "main is not an ancestor of $from ($sha); cannot fast-forward" >&2; exit 1; }
fi
git merge-base --is-ancestor "$sha" origin/dev \
  || { echo "$from ($sha) is not on dev" >&2; exit 1; }

echo "Release $tag from $from (${sha:0:7}); latest stable: ${latest:-none}"
git log --no-merges --format='  %h %s' "${latest:+v$latest..}$sha" | head -30
if [ -z "$yes" ]; then
  read -r -p "Fast-forward main and push $tag? [y/N] " ok
  [ "$ok" = "y" ] || { echo "aborted"; exit 1; }
fi

git push origin "$sha:refs/heads/main"
git tag -a "$tag" "$sha" -m "SolWind $version"
git push origin "$tag"
echo "Pushed $tag. Follow the release run: gh run watch \$(gh run list --workflow release.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
