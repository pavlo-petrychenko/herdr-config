#!/usr/bin/env bash
# A stand-in for a repo's install.sh that follows the stack contract (tests only):
#   install.sh --yes --ref <tag> [--dry-run] [--uninstall] [piece flags]
# It writes what the real script would, in small: ~/.local/share/<repo>/.installed, a program in
# ~/.local/bin, an MCP server through `claude mcp add`, the Herdr mod (plan, orch), ~/.orch/orch.db.
#   STUB_FAIL_INSTALL="orch@v0.2.0 ..."  that install exits 1
#   STUB_BAD_REFS="orch@v0.2.0 ..."      that install succeeds, but its program fails every check
set -euo pipefail
export PATH="/usr/bin:/bin:$PATH"
REPO="${STUB_REPO:?}"
[ "${HERDR_KIT_TEST:-}" = 1 ] || { echo "✗ stub install.sh runs only in the kit's tests" >&2; exit 1; }
REAL_HOME="$(eval echo "~$(id -un)")"
[ "$HOME" != "$REAL_HOME" ] || { echo "✗ stub install.sh refuses the real HOME" >&2; exit 1; }

DRY=0 UNINSTALL=0 REF="" NAME="" CHAT="" TOKEN="" NO_LAUNCHD=0
ARGS="$(printf '%s\n' "$*" | sed 's/--telegram-token [^ ]*/--telegram-token <token>/')"
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --yes|-y) ;;
    --uninstall) UNINSTALL=1 ;;
    --ref) REF="$2"; shift ;;
    --name) NAME="$2"; shift ;;
    --telegram-chat-id) CHAT="$2"; shift ;;
    --telegram-token) TOKEN="$2"; shift ;;
    --from-source) ;;
    --no-launchd) NO_LAUNCHD=1 ;;
    --workspace|--match|--kb) shift ;;
    --help|-h) echo "stub install.sh for $REPO"; exit 0 ;;
    *) echo "✗ unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done
echo "$REPO $ARGS" >> "$HOME/.stub-calls.log"

STATE="$HOME/.local/share/$REPO"
BIN_DIR="$HOME/.local/bin"
HERDR="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
case "$REPO" in agent-plan-review) BIN=agent-plan-review MCP=agent-plan-review ;; orch) BIN=orch MCP=orch BIN_DIR="$HOME/.orch/bin" ;; cc-memory) BIN=memory MCP="" ;; *) BIN="" MCP="" ;; esac

if [ "$DRY" = 1 ]; then
  if [ "$UNINSTALL" = 1 ]; then echo "· would remove $REPO"; exit 0; fi
  echo "· would clone $REPO at $REF to ~/.local/share/$REPO"
  [ -n "$BIN" ] && echo "· would install $BIN_DIR/$BIN"
  [ -n "$MCP" ] && echo "· would run claude mcp add --scope user $MCP"
  exit 0
fi

if [ "$UNINSTALL" = 1 ]; then
  [ -n "$BIN" ] && rm -f "$BIN_DIR/$BIN"
  [ -n "$MCP" ] && command -v claude >/dev/null && claude mcp remove --scope user "$MCP" >/dev/null 2>&1 || true
  [ "$REPO" = agent-plan-review ] && rm -rf "$HERDR/mods/plan-review"
  [ "$REPO" = orch ] && rm -rf "$HERDR/mods/orch" "$HERDR/layouts/orch.json"
  rm -rf "$STATE"
  echo "✓ removed $REPO"
  exit 0
fi

for x in ${STUB_FAIL_INSTALL:-}; do [ "$x" = "$REPO@$REF" ] && { echo "✗ $REPO $REF: the release has no binary for this CPU" >&2; exit 1; }; done
BAD=0
for x in ${STUB_BAD_REFS:-}; do [ "$x" = "$REPO@$REF" ] && BAD=1; done

mkdir -p "$STATE" "$BIN_DIR"
if [ -n "$BIN" ]; then
  if [ "$BAD" = 1 ]; then printf '#!/bin/sh\necho "%s %s is broken" >&2\nexit 1\n' "$BIN" "$REF" > "$BIN_DIR/$BIN"
  else printf '#!/bin/sh\n[ "$1" = --version ] && echo "%s %s"\nexit 0\n' "$BIN" "$REF" > "$BIN_DIR/$BIN"; fi
  chmod +x "$BIN_DIR/$BIN"
  echo "✓ installed $BIN_DIR/$BIN"
fi
if [ -n "$MCP" ] && command -v claude >/dev/null; then claude mcp add --scope user "$MCP" -- "$BIN_DIR/$BIN" mcp >/dev/null; echo "✓ registered the MCP server $MCP"; fi
if [ "$REPO" = agent-plan-review ] && [ -d "$HERDR" ]; then
  mkdir -p "$HERDR/mods/plan-review"; echo "export default class PlanReview {}" > "$HERDR/mods/plan-review/main.js"
  echo "✓ installed the Herdr mod"
fi
if [ "$REPO" = orch ]; then
  mkdir -p "$HOME/.orch" "$HERDR/mods/orch" "$HERDR/layouts"
  echo "written by $REF" >> "$HOME/.orch/orch.db"
  echo "export default class Orch {}" > "$HERDR/mods/orch/main.js"
  echo '{ "root": { "id": "root", "type": "row", "children": [] } }' > "$HERDR/layouts/orch.json"
  printf '{"name": "%s", "chat": "%s", "token": %s, "launchd": %s}\n' "$NAME" "$CHAT" "$([ -n "$TOKEN" ] && echo true || echo false)" "$([ "$NO_LAUNCHD" = 1 ] && echo false || echo true)" > "$STATE/args.json"
  if [ "$NO_LAUNCHD" = 1 ]; then echo "! launchd skipped (--no-launchd)"; else echo "✓ launchd service (stub: nothing loaded)"; fi
fi
printf '{"ref": "%s", "commit": "stub-%s-%s"}\n' "$REF" "$REPO" "$REF" > "$STATE/.installed"
echo "✓ $REPO $REF installed"
