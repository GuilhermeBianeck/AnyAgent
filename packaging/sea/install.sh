#!/usr/bin/env bash
#
# AnyAgent one-line installer.
#
#   curl -fsSL https://raw.githubusercontent.com/GuilhermeBianeck/AnyAgent/main/packaging/sea/install.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/GuilhermeBianeck/AnyAgent/main/packaging/sea/install.sh | bash -s -- --with-lite
#
# Detects OS + arch, downloads the matching compressed `.tar.gz` release archive
# (automatically falling back to uncompressed `anyagent-<triple>` for v1.0.1),
# verifies its SHA-256 digest fail-closed, and installs to:
#
#   ~/.local/bin/anyagent   (default; falls back to /usr/local/bin if writable)
#
# Passing `--with-lite` or `ANYAGENT_INSTALL_LITE=1` ALSO downloads, SHA-256
# verifies, and installs `anyagent-worker-lite` (< 3 MB native Rust worker) into
# `$INSTALL_DIR/anyagent-worker-lite`.
#
# Optional environment variables:
#   ANYAGENT_VERSION=v1.1.0        Install a specific release tag (default: latest)
#   ANYAGENT_BIN_DIR=/opt/bin      Install directory override
#   ANYAGENT_REPO=user/fork        Use a different source repo (default: upstream)
#   ANYAGENT_INSTALL_LITE=1        Also install `anyagent-worker-lite`
#   ANYAGENT_RELEASE_BASE_URL=...  Override release asset base URL (for offline mirrors/tests)

set -euo pipefail

BOLD='\033[1m'; GREEN='\033[0;32m'; YELLOW='\033[0;33m'; CYAN='\033[0;36m'; RED='\033[0;31m'; DIM='\033[2m'; NC='\033[0m'

REPO="${ANYAGENT_REPO:-GuilhermeBianeck/AnyAgent}"
VERSION="${ANYAGENT_VERSION:-latest}"
INSTALL_LITE="${ANYAGENT_INSTALL_LITE:-0}"

for arg in "$@"; do
  case "$arg" in
    --with-lite)
      INSTALL_LITE="1"
      ;;
    --help|-h)
      grep -E '^#( |$)' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $arg (use --with-lite or --help)" >&2
      exit 1
      ;;
  esac
done

die() { echo -e "${RED}✗${NC} $*" >&2; exit 1; }

compute_sha256() {
  local file="$1"
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  else
    die "Neither shasum nor sha256sum found; cannot verify download integrity."
  fi
}

verify_sha256_from_url() {
  local file_path="$1"
  local sum_url="$2"
  local sum_file="${file_path}.sha256"

  echo -en "  verifying checksum... "
  if ! curl -fsSL "$sum_url" -o "$sum_file" 2>/dev/null; then
    die "Failed to download SHA256 checksum ($sum_url). Refusing to install unverified binary."
  fi
  local expected
  expected="$(awk '{print $1}' "$sum_file" | head -1)"
  if ! [[ "$expected" =~ ^[a-fA-F0-9]{64}$ ]]; then
    die "Malformed SHA256 checksum file ($sum_url). Refusing to install."
  fi
  local actual
  actual="$(compute_sha256 "$file_path")"
  if [ "$(printf '%s' "$actual" | tr 'A-Z' 'a-z')" != "$(printf '%s' "$expected" | tr 'A-Z' 'a-z')" ]; then
    die "SHA256 mismatch! expected $expected, got $actual"
  fi
  echo -e "${GREEN}ok${NC}"
}

download_and_extract_asset() {
  local base_url="$1"
  local asset_stem="$2"
  local expected_bin_name="$3"
  local out_file="$4"
  local work_subdir="$5"

  mkdir -p "$work_subdir"
  local tar_name="${asset_stem}.tar.gz"
  local tar_url="${base_url}/${tar_name}"
  local raw_url="${base_url}/${asset_stem}"

  echo -e "  checking compressed archive ${DIM}${tar_url}${NC}"
  if curl -fsSL --progress-bar "$tar_url" -o "$work_subdir/$tar_name" 2>/dev/null; then
    verify_sha256_from_url "$work_subdir/$tar_name" "${tar_url}.sha256"
    mkdir -p "$work_subdir/unpack"
    tar -xzf "$work_subdir/$tar_name" -C "$work_subdir/unpack" || die "Failed to extract ${tar_name}"
    local extracted=""
    if [ -f "$work_subdir/unpack/$asset_stem" ]; then
      extracted="$work_subdir/unpack/$asset_stem"
    elif [ -f "$work_subdir/unpack/$expected_bin_name" ]; then
      extracted="$work_subdir/unpack/$expected_bin_name"
    else
      extracted="$(find "$work_subdir/unpack" -maxdepth 2 -type f \( -name "$asset_stem" -o -name "$expected_bin_name" \) | head -1)"
    fi
    [ -n "$extracted" ] && [ -f "$extracted" ] || die "Archive ${tar_name} did not contain ${expected_bin_name}."
    mv "$extracted" "$out_file"
  else
    echo -e "  ${DIM}.tar.gz not present in release; falling back to ${raw_url}${NC}"
    curl -fsSL --progress-bar "$raw_url" -o "$out_file" || die "Download failed ($raw_url)."
    verify_sha256_from_url "$out_file" "${raw_url}.sha256"
  fi
}

# --- 1. detect OS / arch ------------------------------------------------------
case "$(uname -s)" in
  Darwin)  OS="darwin" ;;
  Linux)   OS="linux" ;;
  *) die "Unsupported OS: $(uname -s). Windows users: see docs/OPERATIONS.md." ;;
esac

case "$(uname -m)" in
  x86_64|amd64)  ARCH="x64" ;;
  arm64|aarch64) ARCH="arm64" ;;
  *) die "Unsupported arch: $(uname -m)." ;;
esac

TRIPLE="${OS}-${ARCH}"
BIN_NAME="anyagent-${TRIPLE}"
LITE_NAME="anyagent-worker-lite-${TRIPLE}"
echo -e "${BOLD}AnyAgent installer${NC}  (target: ${TRIPLE})"

# --- 2. pick install directory ------------------------------------------------
if [ -n "${ANYAGENT_BIN_DIR:-}" ]; then
  INSTALL_DIR="$ANYAGENT_BIN_DIR"
elif [ -d "$HOME/.local/bin" ] || mkdir -p "$HOME/.local/bin" 2>/dev/null; then
  INSTALL_DIR="$HOME/.local/bin"
elif [ -w "/usr/local/bin" ]; then
  INSTALL_DIR="/usr/local/bin"
else
  die "No writable install directory. Set ANYAGENT_BIN_DIR=/path/you/can/write."
fi
BIN_DIR="$INSTALL_DIR"
echo -e "  install dir: ${CYAN}${INSTALL_DIR}${NC}"

# --- 3. resolve latest version via GitHub API (if "latest") ------------------
if [ -z "${ANYAGENT_RELEASE_BASE_URL:-}" ] && [ "$VERSION" = "latest" ]; then
  echo -en "  resolving latest release... "
  API_URL="https://api.github.com/repos/${REPO}/releases/latest"
  VERSION_JSON="$(curl -fsSL "$API_URL" 2>/dev/null || true)"
  if [ -z "$VERSION_JSON" ]; then
    die "Couldn't reach GitHub API. Set ANYAGENT_VERSION=v1.1.0 to pin a version."
  fi
  VERSION="$(echo "$VERSION_JSON" | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -1)"
  if [ -z "$VERSION" ]; then
    die "Couldn't parse latest release tag. Set ANYAGENT_VERSION=v1.1.0 explicitly."
  fi
  echo -e "${GREEN}${VERSION}${NC}"
fi

RELEASE_BASE_URL="${ANYAGENT_RELEASE_BASE_URL:-https://github.com/${REPO}/releases/download/${VERSION}}"

# --- 4. download + verify + install main `anyagent` binary --------------------
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

download_and_extract_asset "$RELEASE_BASE_URL" "$BIN_NAME" "anyagent" "$TMP_DIR/$BIN_NAME" "$TMP_DIR/main"

mkdir -p "$INSTALL_DIR"
DEST="$INSTALL_DIR/anyagent"
chmod +x "$TMP_DIR/$BIN_NAME"
mv "$TMP_DIR/$BIN_NAME" "$DEST"

# --- 5. optional `--with-lite` / `ANYAGENT_INSTALL_LITE=1` --------------------
LITE_DEST=""
if [ "$INSTALL_LITE" = "1" ] || [ "$INSTALL_LITE" = "true" ]; then
  echo ""
  echo -e "${BOLD}Installing anyagent-worker-lite${NC} (< 3 MB Rust worker)..."
  download_and_extract_asset "$RELEASE_BASE_URL" "$LITE_NAME" "anyagent-worker-lite" "$TMP_DIR/$LITE_NAME" "$TMP_DIR/lite"
  LITE_DEST="$INSTALL_DIR/anyagent-worker-lite"
  chmod +x "$TMP_DIR/$LITE_NAME"
  mv "$TMP_DIR/$LITE_NAME" "$LITE_DEST"
fi

echo ""
echo -e "${BOLD}${GREEN}Installed:${NC} $DEST"
if [ -n "$LITE_DEST" ]; then
  echo -e "${BOLD}${GREEN}Installed:${NC} $LITE_DEST"
fi
case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *)
    echo ""
    echo -e "  ${YELLOW}note:${NC} $INSTALL_DIR is not on your \$PATH. Add this to your shell rc:"
    echo -e "         ${DIM}export PATH=\"$INSTALL_DIR:\$PATH\"${NC}"
    ;;
esac
echo ""
"$DEST" --version || true
echo ""
echo -e "Next step:"
echo -e "  ${CYAN}anyagent quickstart${NC}       # hub + local worker + wire MCP config"
echo -e "  ${CYAN}anyagent --help${NC}"
