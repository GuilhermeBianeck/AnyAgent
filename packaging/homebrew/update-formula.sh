#!/usr/bin/env bash
# Idempotently update packaging/homebrew/anyagent.rb with version & SHA-256 checksums.
# Prefers compressed .tar.gz.sha256 sidecars (~40 MB), falling back to raw binary .sha256.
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
  local triple="$1"
  local f_tgz="$DIST_DIR/anyagent-${triple}.tar.gz.sha256"
  local f_raw="$DIST_DIR/anyagent-${triple}.sha256"
  if [ -f "$f_tgz" ]; then
    awk '{print $1}' "$f_tgz" | head -n 1
    return 0
  fi
  if [ -f "$f_raw" ]; then
    awk '{print $1}' "$f_raw" | head -n 1
    return 0
  fi
  echo "Missing checksum file: $f_tgz (or $f_raw)" >&2
  exit 1
}

USE_TGZ=0
if [ -f "$DIST_DIR/anyagent-darwin-arm64.tar.gz.sha256" ]; then
  USE_TGZ=1
fi

SHA_DARWIN_ARM64="$(read_sha darwin-arm64)"
SHA_DARWIN_X64="$(read_sha darwin-x64)"
SHA_LINUX_ARM64="$(read_sha linux-arm64)"
SHA_LINUX_X64="$(read_sha linux-x64)"

python3 - "$TEMPLATE" "$OUT_FILE" "$VERSION" "$USE_TGZ" \
  "$SHA_DARWIN_ARM64" "$SHA_DARWIN_X64" "$SHA_LINUX_ARM64" "$SHA_LINUX_X64" <<'PY'
import re, sys

template_path, out_path, version, use_tgz, s_da, s_dx, s_la, s_lx = sys.argv[1:]
ext = ".tar.gz" if use_tgz == "1" else ""
shas = {
    "darwin-arm64": s_da,
    "darwin-x64": s_dx,
    "linux-arm64": s_la,
    "linux-x64": s_lx,
}

text = open(template_path, "r", encoding="utf-8").read()
text = re.sub(r'version\s+"[^"]*"', f'version "{version}"', text, count=1)

for triple, digest in shas.items():
    pattern = (
        rf'(url\s+"https://github\.com/GuilhermeBianeck/AnyAgent/releases/download/v#\{{version\}}/anyagent-{re.escape(triple)})(?:\.tar\.gz)?("\s*\n\s*sha256\s+")([^"]+)(")'
    )
    text, n = re.subn(pattern, rf'\g<1>{ext}\g<2>{digest}\g<4>', text, count=1)
    if n != 1:
        raise SystemExit(f"Failed to update sha256 block for {triple} in {template_path}")

with open(out_path, "w", encoding="utf-8") as fh:
    fh.write(text)
PY

echo "Updated Homebrew formula $OUT_FILE for v$VERSION (tar.gz=$USE_TGZ)"
