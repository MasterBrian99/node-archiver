#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "==> building workspace"
pnpm build

echo "==> packing all publishable packages"
for package in core node rs nestjs; do
  pnpm --filter "@abcd/archiver-$package" pack --pack-destination "$TMP_DIR" > /dev/null
done

echo "==> verifying tarball contents"
for tarball in "$TMP_DIR"/*.tgz; do
  missing=""

  for expected in package/dist/index.js package/dist/index.d.ts; do
    if ! tar -tzf "$tarball" | grep "^$expected$" > /dev/null; then
      missing="$missing $expected"
    fi
  done

  if [ -n "$missing" ]; then
    echo "FAILED: $(basename "$tarball") is missing:$missing"
    exit 1
  fi

  if tar -tzf "$tarball" | grep "node_modules" > /dev/null; then
    echo "FAILED: $(basename "$tarball") contains node_modules"
    exit 1
  fi

  echo "  ok: $(basename "$tarball")"
done

echo "==> release artifacts validated"
