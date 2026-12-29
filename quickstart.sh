#!/usr/bin/env bash
set -euo pipefail

# AnyAgent — Quickstart
#
# Zero-prompt single-machine setup:
#   - auto-probes Node 22+ (Homebrew node@22 & NVM)
#   - builds sdk, hub, worker, and unified CLI (`cli/dist/main.js`)
#   - validates Ollama daemon vs model availability cleanly
#   - delegates to modern YAML-based `cli/dist/main.js quickstart` (`~/.anyagent`)
#
# Usage:
#   ./quickstart.sh                     Run everything, zero prompts (Ctrl+C to stop)
#   ./quickstart.sh --no-wire           Don't touch MCP client configs
#   ./quickstart.sh --config PATH       Write the MCP entry to this file
#   ./quickstart.sh --binary BIN        Force this binary instead of auto-detect
#   ./quickstart.sh --allow-shell       Allow bash fallback if no AI CLI is found
#   ./quickstart.sh --dir PATH          Override ~/.anyagent state directory
#   ./quickstart.sh --stop              Stop any background quickstart hub + worker

BOLD='\033[1m'; GREEN='\033[0;32m'; YELLOW='\033[0;33m'; CYAN='\033[0;36m'; RED='\033[0;31m'; DIM='\033[2m'; NC='\033[0m'

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

HUB_PID_FILE="$SCRIPT_DIR/hub/data/quickstart-hub.pid"
WORKER_PID_FILE="$SCRIPT_DIR/worker/logs/quickstart-worker.pid"

FORCED_BINARY=""
DO_STOP=0
FORWARD_ARGS=()

for ((i=1; i<=$#; i++)); do
  arg="${!i}"
  case "$arg" in
    --binary)
      FORWARD_ARGS+=("$arg")
      i=$((i+1))
      FORCED_BINARY="${!i}"
      FORWARD_ARGS+=("$FORCED_BINARY")
      ;;
    --stop)
      DO_STOP=1
      ;;
    --help|-h)
      grep -E '^#( |$)' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      FORWARD_ARGS+=("$arg")
      ;;
  esac
done

# --- Stop-mode: kill prior quickstart processes and exit ---------------------
if [ "$DO_STOP" = "1" ]; then
  for f in "$WORKER_PID_FILE" "$HUB_PID_FILE"; do
    if [ -f "$f" ]; then
      PID="$(cat "$f" 2>/dev/null || true)"
      if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
        kill "$PID" 2>/dev/null || true
        echo -e "${GREEN}✓${NC} stopped pid $PID ($(basename "$f" .pid))"
      fi
      rm -f "$f"
    fi
  done
  exit 0
fi

die() {
  echo -e "${RED}✗${NC} $1" >&2
  [ -n "${2:-}" ] && echo -e "  ${DIM}See docs/TROUBLESHOOTING.md#${2}${NC}" >&2
  exit 1
}

ensure_node22() {
  local ver=0
  if command -v node >/dev/null 2>&1; then
    ver="$(node -v 2>/dev/null | sed 's/^v//' | cut -d. -f1 || echo 0)"
  fi
  if [ "${ver:-0}" -ge 22 ] 2>/dev/null; then
    return 0
  fi

  local nvm_root="${NVM_DIR:-$HOME/.nvm}"
  local best_dir=""
  local best_ver=0
  for d in \
    "/opt/homebrew/opt/node@22/bin" \
    "/usr/local/opt/node@22/bin" \
    "$nvm_root"/versions/node/v*/bin; do
    if [ -x "$d/node" ]; then
      local cver
      cver="$("$d/node" -v 2>/dev/null | sed 's/^v//' | cut -d. -f1 || echo 0)"
      if [ "${cver:-0}" -ge 22 ] 2>/dev/null && [ "${cver:-0}" -ge "$best_ver" ] 2>/dev/null; then
        best_ver="$cver"
        best_dir="$d"
      fi
    fi
  done
  if [ -n "$best_dir" ]; then
    export PATH="$best_dir:$PATH"
  fi
}

echo ""
echo -e "${BOLD}${CYAN}AnyAgent quickstart${NC} — local multi-model setup"
echo ""

# --- 1. Prereqs (with Homebrew node@22 & NVM auto-probe) ---------------------
ensure_node22
command -v node >/dev/null 2>&1 || die "Node.js not found. Install Node 22+ (brew install node@22 or nvm install 22)." "nodejs-missing"
NODE_VER="$(node -v | sed 's/v//' | cut -d. -f1)"
[ "$NODE_VER" -lt 22 ] && die "Node $NODE_VER found, 22+ required (for built-in node:sqlite). Try: brew install node@22 or nvm install 22" "nodejs-too-old"
echo -e "${GREEN}✓${NC} Node $(node -v)"

# --- 2. Validate forced binary / Ollama daemon vs empty model list -----------
if [ -n "$FORCED_BINARY" ] && ! command -v "$FORCED_BINARY" >/dev/null 2>&1; then
  die "Forced binary '$FORCED_BINARY' not on PATH." "binary-not-on-path"
fi

if command -v ollama >/dev/null 2>&1; then
  if OLLAMA_OUT="$(ollama list 2>&1)"; then
    OLLAMA_FIRST_MODEL="$(printf '%s\n' "$OLLAMA_OUT" | awk 'NR>1 && NF>0 {print $1; exit}')"
    if [ -z "$OLLAMA_FIRST_MODEL" ]; then
      if [ "$FORCED_BINARY" = "ollama" ]; then
        die "ollama server is running, but no models are downloaded yet. Run 'ollama pull llama3.2' first." "ollama-no-models"
      else
        echo -e "${YELLOW}⚠${NC}  ollama is running with 0 models — run ${CYAN}ollama pull llama3.2${NC} to add a free local model."
      fi
    fi
  else
    if printf '%s' "$OLLAMA_OUT" | grep -qiE "could not connect|connection refused|ollama serve|is the ollama app running"; then
      if [ "$FORCED_BINARY" = "ollama" ]; then
        die "Could not connect to ollama server. Start the daemon with 'ollama serve' (or open Ollama.app) and re-run." "ollama-not-running"
      else
        echo -e "${YELLOW}⚠${NC}  ollama is installed, but daemon is not running — start ${CYAN}ollama serve${NC} to expose local Ollama models."
      fi
    elif [ "$FORCED_BINARY" = "ollama" ]; then
      die "ollama list failed: ${OLLAMA_OUT}" "ollama-error"
    fi
  fi
fi

# --- 3. Build sdk + hub + worker + cli ---------------------------------------
echo -e "${DIM}Building sdk + hub + worker + cli...${NC}"
(cd sdk    && ( [ -d node_modules ] || npm ci --silent ) && npm run build --silent) > /dev/null 2>&1 || die "SDK build failed. See docs/TROUBLESHOOTING.md" "sdk-build-failed"
(cd hub    && ( [ -d node_modules ] || npm ci --silent ) && npm run build --silent) > /dev/null 2>&1 || die "Hub build failed." "hub-build-failed"
(cd worker && ( [ -d node_modules ] || npm ci --silent ) && npm run build --silent) > /dev/null 2>&1 || die "Worker build failed." "worker-build-failed"
(cd cli    && ( [ -d node_modules ] || npm ci --silent ) && npm run build --silent) > /dev/null 2>&1 || die "CLI bundle build failed." "cli-build-failed"
find worker/node_modules/node-pty/prebuilds -type f -name 'spawn-helper' -exec chmod +x {} \; 2>/dev/null || true
echo -e "${GREEN}✓${NC} Built"

# --- 4. Delegate to modern YAML-based `cli/dist/main.js quickstart` ----------
if [ ${#FORWARD_ARGS[@]} -gt 0 ]; then
  exec node "$SCRIPT_DIR/cli/dist/main.js" quickstart "${FORWARD_ARGS[@]}"
else
  exec node "$SCRIPT_DIR/cli/dist/main.js" quickstart
fi
