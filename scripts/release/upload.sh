#!/usr/bin/env bash
set -euo pipefail

tag=${RELEASE_TAG:?RELEASE_TAG must be the verified release tag}
artifact="dist/bwiki-mcp-server-$tag"
node dist/bundle.cjs --help
cp dist/bundle.cjs "$artifact.cjs"
git archive --format=tar.gz --prefix="bwiki-mcp-server-$tag/" -o "$artifact-source.tar.gz" HEAD
pnpm exec changelogen gh release "$tag"
gh release upload "$tag" "$artifact.cjs" "$artifact-source.tar.gz" config.example.json --clobber
