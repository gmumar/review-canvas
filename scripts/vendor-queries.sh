#!/usr/bin/env bash
# Vendors tags.scm from the pinned upstream tree-sitter grammar packages.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
PKGS=(
  "python:tree-sitter-python@0.21.0"
  "javascript:tree-sitter-javascript@0.20.3"
  "typescript:tree-sitter-typescript@0.20.5"
  "go:tree-sitter-go@0.20.0"
  "rust:tree-sitter-rust@0.20.4"
  "java:tree-sitter-java@0.20.2"
  "c:tree-sitter-c@0.20.7"
)
for entry in "${PKGS[@]}"; do
  lang="${entry%%:*}"; pkg="${entry#*:}"
  dir="$TMP/$lang"; mkdir -p "$dir"
  (cd "$dir" && tarball="$(npm pack "$pkg" --ignore-scripts --silent | tail -n1)" && tar -xzf "$tarball")
  mkdir -p "$ROOT/queries/$lang"
  cp "$dir/package/queries/tags.scm" "$ROOT/queries/$lang/tags.scm"
  echo "vendored $pkg"
done
