#!/usr/bin/env bash
set -euo pipefail
platform=$1
tag=${GITHUB_REF_NAME:?}
[[ "$tag" =~ ^v?[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ "$platform" =~ ^(windows|macos|linux)$ ]]
test -s "artifacts/latest-$platform.json"

# Keep other platforms on their last working URLs until their jobs finish.
# A competing job may create this release while we prepare the draft.
if ! gh release view "$tag" >/dev/null 2>&1; then
  seed=$(mktemp -d)
  trap 'rm -rf "$seed"' EXIT
  previous=$(gh api "repos/$GITHUB_REPOSITORY/releases/latest" --jq .tag_name)
  if [[ "$previous" != "$tag" ]]; then
    gh release download "$previous" -p 'latest*.json' -D "$seed"
  fi
  shopt -s nullglob
  notes=(--notes "Musical $tag")
  if [[ -f "docs/releases/$tag.md" ]]; then
    notes=(--notes-file "docs/releases/$tag.md")
  fi
  gh release create "$tag" --verify-tag --latest=false --title "$tag" "${notes[@]}" "$seed"/latest*.json ||
    gh release view "$tag" >/dev/null
fi

# Installers must be downloadable before any updater can discover them.
packages=()
for file in artifacts/*; do
  [[ "$file" == *.json ]] || packages+=("$file")
done
gh release upload "$tag" "${packages[@]}" --clobber
gh release upload "$tag" artifacts/latest*.json --clobber
if [[ "$platform" != linux ]]; then
  latest=$(gh api "repos/$GITHUB_REPOSITORY/releases/latest" --jq .tag_name)
  if [[ "$latest" != "$tag" ]] && node -e '
    const [current, next] = process.argv.slice(1).map(s => s.replace(/^v/, "").split(".").map(Number));
    const i = next.findIndex((n, i) => n !== current[i]);
    process.exit(i >= 0 && next[i] > current[i] ? 0 : 1);
  ' "$latest" "$tag"; then
    gh release edit "$tag" --latest
  fi
fi
