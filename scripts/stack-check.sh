#!/usr/bin/env bash
# Dry run of the pinned stack (kit/stack.json): every piece, with each repo's install.sh downloaded at
# its pinned tag and run with --dry-run. Runs in a throwaway HOME with a fake Herdr home and a stub
# `claude`, so it changes nothing outside a temporary folder. Exits 1 when a tag has no install.sh
# or a repo's dry run fails. Used by .github/workflows/stack.yml before a release.
#
# HERDR_KIT_SRC_<REPO>=<checkout> and HERDR_KIT_RAW_BASE=<url> are passed through (local testing).
set -euo pipefail
cd "$(dirname "$0")/.."
root="$(mktemp -d)"; trap 'rm -rf "$root"' EXIT
home="$root/home" bin="$root/bin" fake="$root/fake"
herdr="$home/.config/herdr-app"
mkdir -p "$herdr/mods/spaces" "$herdr/layouts" "$bin" "$fake"
echo '{"spaces": {}, "layout:main": {}}' > "$herdr/installed.json"
echo '{}' > "$herdr/keys.json"
echo 'export default class Spaces {}' > "$herdr/mods/spaces/main.js"
echo '{ "root": { "id": "root", "type": "row", "children": [] } }' > "$herdr/layouts/main.json"

node="$(command -v node)"
printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$node" "$PWD/kit/test/fake/herdr-app.mjs" > "$bin/herdr-app"
printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$node" "$PWD/kit/test/fake/claude.mjs" > "$bin/claude"
chmod +x "$bin/herdr-app" "$bin/claude"
# The real tools, one by one: never a whole folder, so `claude` stays the stub.
for t in git node npm bun jq curl python3 bash gh shasum; do
  p="$(command -v "$t" || true)"; [ -n "$p" ] && ln -s "$p" "$bin/$t"
done
for d in /usr/bin /bin; do [ ! -e "$d/claude" ] || { echo "✗ $d/claude would be the real Claude Code" >&2; exit 1; }; done

pieces="$("$node" --input-type=module -e 'import { PIECES } from "./kit/pieces.mjs"; console.log(PIECES.map((p) => p.id).join(","))')"
pass=()
while IFS= read -r v; do pass+=("$v=${!v}"); done < <(compgen -e | grep -E '^(HERDR_KIT_SRC_[A-Z0-9_]+|HERDR_KIT_RAW_BASE)$' || true)

env -i HOME="$home" PATH="$bin:/usr/bin:/bin" TERM="${TERM:-dumb}" FAKE_STATE="$fake" HERDR_KIT_TEST=1 ${pass[@]+"${pass[@]}"} \
  "$node" kit/cli.mjs --yes --dry-run --no-launchd --name ci --pieces "$pieces" --home "$herdr"
