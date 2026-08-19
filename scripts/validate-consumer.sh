#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "==> packing core"
pnpm --filter "@abcd/archiver-core" pack --pack-destination "$TMP_DIR" > /dev/null

echo "==> installing packed core into a consumer app"
mkdir -p "$TMP_DIR/app"
cd "$TMP_DIR/app"
npm init -y > /dev/null 2>&1
npm install --silent "$TMP_DIR"/abcd-archiver-core-0.0.0.tgz

echo "==> running consumer smoke"
cp "$ROOT/scripts/consumer.mjs" "$TMP_DIR/app/consumer.mjs"
node consumer.mjs

echo "==> consumer install validated"
