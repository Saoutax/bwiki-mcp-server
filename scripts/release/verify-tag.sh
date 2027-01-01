#!/usr/bin/env bash
set -euo pipefail

tag=${RELEASE_TAG:?RELEASE_TAG must be the existing release tag}
version=$(node -p 'require("./package.json").version')
if [[ "$tag" != "v$version" || $(git rev-parse HEAD) != "$(git rev-parse "refs/tags/$tag^{commit}")" ]]; then
    printf 'Expected v%s at HEAD, got %s\n' "$version" "$tag" >&2
    exit 1
fi
