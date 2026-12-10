#!/usr/bin/env bash
# Update packaging/homebrew/anyagent.rb with version & SHA-256 checksums from dist/*.sha256.
# Usage: ./packaging/homebrew/update-formula.sh <version-without-v> <dist-dir> [output-file]
set -euo pipefail

VERSION="${1:-}"
DIST_DIR="${2:-dist}"
OUT_FILE="${3:-packaging/homebrew/anyagent.rb}"
TEMPLATE="packaging/homebrew/anyagent.rb"

if [ -z "$VERSION" ]; then
  echo "Usage: $0 <version> [dist-dir] [out-file]" >&2
  exit 1
fi
VERSION="${VERSION#v}"

read_sha() {
  local f="$DIST_DIR/anyagent-$1.sha256"
  if [ ! -f "$f" ]; then
    echo "Missing checksum file: $f" >&2
    exit 1
  fi
  awk '{print $1}' "$f" | head -n 1
}

SHA_DARWIN_ARM64="$(read_sha darwin-arm64)"
SHA_DARWIN_X64="$(read_sha darwin-x64)"
SHA_LINUX_ARM64="$(read_sha linux-arm64)"
SHA_LINUX_X64="$(read_sha linux-x64)"

TMP="$(mktemp)"
sed \
  -e "s|version \"[^\"]*\"|version \"$VERSION\"|" \
  -e "s|REPLACE_WITH_DARWIN_ARM64_SHA256|$SHA_DARWIN_ARM64|" \
  -e "s|REPLACE_WITH_DARWIN_X64_SHA256|$SHA_DARWIN_X64|" \
  -e "s|REPLACE_WITH_LINUX_ARM64_SHA256|$SHA_LINUX_ARM64|" \
  -e "s|REPLACE_WITH_LINUX_X64_SHA256|$SHA_LINUX_X64|" \
  "$TEMPLATE" > "$TMP"
mv "$TMP" "$OUT_FILE"
echo "Updated Homebrew formula $OUT_FILE for v$VERSION"
