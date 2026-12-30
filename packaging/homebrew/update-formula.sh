#!/usr/bin/env bash
# Idempotently update Homebrew formulas (`anyagent.rb` and/or `anyagent-worker-lite.rb`)
# with version & SHA-256 checksums. Prefers compressed `.tar.gz.sha256` sidecars.
#
# Usage:
#   ./packaging/homebrew/update-formula.sh <version> [dist-dir] [out-file] [lite-out-file]
#   ./packaging/homebrew/update-formula.sh --formula lite <version> [dist-dir] [out-file]
set -euo pipefail

FORMULA_MODE="main"
if [[ "${1:-}" == "--formula" ]]; then
  FORMULA_MODE="${2:-main}"
  shift 2
fi

VERSION="${1:-}"
DIST_DIR="${2:-dist}"
if [[ "$FORMULA_MODE" == "lite" ]]; then
  OUT_FILE="${3:-packaging/homebrew/anyagent-worker-lite.rb}"
  LITE_OUT_FILE=""
else
  OUT_FILE="${3:-packaging/homebrew/anyagent.rb}"
  LITE_OUT_FILE="${4:-}"
fi

if [ -z "$VERSION" ]; then
  echo "Usage: $0 [--formula main|lite] <version> [dist-dir] [out-file] [lite-out-file]" >&2
  exit 1
fi
VERSION="${VERSION#v}"

update_one() {
  local prefix="$1"
  local template_path="$2"
  local out_path="$3"

  read_sha() {
    local triple="$1"
    local f_tgz="$DIST_DIR/${prefix}-${triple}.tar.gz.sha256"
    local f_raw="$DIST_DIR/${prefix}-${triple}.sha256"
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

  local use_tgz=0
  if [ -f "$DIST_DIR/${prefix}-darwin-arm64.tar.gz.sha256" ]; then
    use_tgz=1
  fi

  local s_da s_dx s_la s_lx
  s_da="$(read_sha darwin-arm64)"
  s_dx="$(read_sha darwin-x64)"
  s_la="$(read_sha linux-arm64)"
  s_lx="$(read_sha linux-x64)"

  python3 - "$prefix" "$template_path" "$out_path" "$VERSION" "$use_tgz" \
    "$s_da" "$s_dx" "$s_la" "$s_lx" <<'PY'
import re, sys

prefix, template_path, out_path, version, use_tgz, s_da, s_dx, s_la, s_lx = sys.argv[1:]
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
        rf'(url\s+"https://github\.com/GuilhermeBianeck/AnyAgent/releases/download/v#\{{version\}}/{re.escape(prefix)}-{re.escape(triple)})(?:\.tar\.gz)?("\s*\n\s*sha256\s+")([^"]+)(")'
    )
    text, n = re.subn(pattern, rf'\g<1>{ext}\g<2>{digest}\g<4>', text, count=1)
    if n != 1:
        raise SystemExit(f"Failed to update sha256 block for {prefix}-{triple} in {template_path}")

with open(out_path, "w", encoding="utf-8") as fh:
    fh.write(text)
PY

  echo "Updated Homebrew formula $out_path for v$VERSION (prefix=$prefix, tar.gz=$use_tgz)"
}

if [[ "$FORMULA_MODE" == "lite" ]]; then
  update_one "anyagent-worker-lite" "packaging/homebrew/anyagent-worker-lite.rb" "$OUT_FILE"
else
  update_one "anyagent" "packaging/homebrew/anyagent.rb" "$OUT_FILE"
  if [[ -n "$LITE_OUT_FILE" ]]; then
    update_one "anyagent-worker-lite" "packaging/homebrew/anyagent-worker-lite.rb" "$LITE_OUT_FILE"
  fi
fi
