#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "==> building workspace"
pnpm build

echo "==> running type checks"
pnpm typecheck

echo "==> running test suite"
pnpm test

echo "==> removing native build directories before packing"
rm -rf packages/rs/native/target

echo "==> packing all publishable packages"
for package in core node rs nestjs; do
  pnpm --filter "@abcd/archiver-$package" pack --pack-destination "$TMP_DIR" > /dev/null
done

echo "==> verifying tarball contents"
for tarball in "$TMP_DIR"/*.tgz; do
  missing=""

  case "$(basename "$tarball")" in
    abcd-archiver-core-*)
      expected_files="package/dist/index.js package/dist/index.d.ts package/dist/conformance/index.js package/dist/conformance/index.d.ts"
      ;;
    abcd-archiver-node-*)
      expected_files="package/dist/index.js package/dist/index.d.ts package/dist/executor.js package/dist/writers/zip.js"
      ;;
    abcd-archiver-rs-*)
      expected_files="package/dist/index.js package/dist/index.d.ts package/native/index.js package/native/index.d.ts package/native/Cargo.toml"
      ;;
    abcd-archiver-nestjs-*)
      expected_files="package/dist/index.js package/dist/index.d.ts package/dist/archiver.module.js package/dist/archiver.service.js"
      ;;
    *)
      expected_files="package/dist/index.js package/dist/index.d.ts"
      ;;
  esac

  for expected in $expected_files; do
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

  if tar -tzf "$tarball" | grep -E "^package/(src|tests)/" > /dev/null; then
    echo "FAILED: $(basename "$tarball") contains source or test files"
    exit 1
  fi

  if tar -tzf "$tarball" | grep "native/target" > /dev/null; then
    echo "FAILED: $(basename "$tarball") contains native build directories"
    exit 1
  fi

  echo "  ok: $(basename "$tarball")"
done

echo "==> release artifacts validated"
