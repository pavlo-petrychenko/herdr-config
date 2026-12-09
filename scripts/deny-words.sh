#!/usr/bin/env bash
# Fails when a tracked file holds a denied word. Patterns: $DENY_WORDS, else ~/.config/deny-words.txt.
set -euo pipefail
patterns="${DENY_WORDS:-}"
if [ -z "$patterns" ] && [ -f "$HOME/.config/deny-words.txt" ]; then patterns="$(cat "$HOME/.config/deny-words.txt")"; fi
if [ -z "$patterns" ]; then echo "deny-words: no patterns given; skipped" >&2; exit 0; fi
pf="$(mktemp)"; trap 'rm -f "$pf"' EXIT
printf '%s\n' "$patterns" | sed '/^[[:space:]]*$/d' > "$pf"
cd "$(git rev-parse --show-toplevel)"
if git ls-files -z -- . ':!:LICENSE' | xargs -0 grep -InEi -f "$pf" --; then echo "deny-words: denied words found" >&2; exit 1; fi
echo "deny-words: clean"
