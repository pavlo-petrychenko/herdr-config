// Removing checkouts in the background. Pure: it builds the job's shell script, so plain node
// tests it. The dialog closes the checkouts' spaces first, then runs the job in a new space.
//
// The job works in four stages, so many checkouts go at once:
//   1. one at a time: unlock each checkout (git skips a locked one)
//   2. in parallel:   remove Docker containers bound into it (option), delete its agent-plan-review
//                     plans (option), move the folder into the trash
//   3. one at a time: `git worktree prune`, delete the branches (option)
//   4. start the reaper, which deletes the trash in the background
// Git runs one at a time because parallel git commands on one repo race for lock files.
//
// The trash: a checkout is not deleted in place. It is renamed into `.worktree-trash` next to it
// (`wt-<name>.<time>.<n>`), which is instant on one volume, so the job ends in seconds. A checkout
// of this monorepo has ~270k files (mostly node_modules), and 140 `rm -rf` at once took hours and
// stalled every other agent's disk work. The reaper deletes the trash instead: detached (setsid,
// so closing the job's space does not stop it), at background priority (taskpolicy -b, nice 19),
// at most REAPER_PARALLEL folders at a time. One reaper per trash folder (a lock dir with its
// pid); a reaper that finds a live one exits, and the live one picks up what is new. A folder on
// another volume than its trash, or one that cannot be renamed, is deleted in place as before.
// The reaper writes its log to `.worktree-trash/.reaper.log`.
// It reports to Herdr like an agent (OSC 7501): working, then done (Herdr's "finished" toast;
// the job's space then closes itself) or blocked (the space stays, with the output).
//
// A removal is full by default: containers, folder and branch all go.
// Options, in a repo's entry: "remove": { "deleteBranch": true, "docker": true, "plans": true }
//   deleteBranch  delete each checkout's local branch too (Herdr's own Remove keeps it)
//   docker        first stop and remove the checkout's Docker containers (and their anonymous
//                 volumes): those with a bind mount inside it, or a compose project folder
//                 inside it. Named volumes and other checkouts' containers stay.
//   plans         delete the checkout's agent-plan-review plans: `agent-plan-review forget
//                 --worktree <path>`. Best-effort: skipped quietly when agent-plan-review is not
//                 installed or is too old to have `forget`; a real error is shown in the output
//                 but does not make the removal count as failed. Finds `agent-plan-review` on
//                 PATH or in the fnm default alias, Volta and Homebrew bin folders (Herdr gives
//                 the job a bare PATH).

import { shellQuote } from "./template.js";

export const REMOVE_DEFAULTS = { deleteBranch: true, docker: true, plans: true };
export const TRASH = ".worktree-trash";
export const REAPER_PARALLEL = 8;

// The reaper: /bin/sh -c REAPER reaper <trash folder>.
export const REAPER = [
  `t=$1; lock="$t/.reaper"; log="$t/.reaper.log"`,
  `left() { find "$t" -mindepth 1 -maxdepth 1 -name 'wt-*' 2>/dev/null | head -n 1; }`,
  `stamp() { date '+%Y-%m-%d %H:%M:%S'; }`,
  `pass=0`,
  `while :; do`,
  `  if mkdir "$lock" 2>/dev/null; then echo $$ > "$lock/pid"`,
  `  else`,
  `    p=$(cat "$lock/pid" 2>/dev/null)`,
  // A live reaper, or one that is just starting (no pid yet, a fresh lock), does the work.
  `    if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then exit 0; fi`,
  `    if [ -z "$p" ] && [ -z "$(find "$lock" -maxdepth 0 -mmin +1 2>/dev/null)" ]; then exit 0; fi`,
  `    rm -rf "$lock"; continue`,
  `  fi`,
  `  while [ -n "$(left)" ] && [ "$pass" -lt 3 ]; do`,
  `    pass=$((pass + 1)); echo "$(stamp) pass $pass: $(find "$t" -mindepth 1 -maxdepth 1 -name 'wt-*' | wc -l | tr -d ' ') folders" >> "$log"`,
  `    find "$t" -mindepth 1 -maxdepth 1 -name 'wt-*' -print0 | xargs -0 -n 1 -P ${REAPER_PARALLEL} /bin/sh -c 'rm -rf "$1" 2>/dev/null || { chmod -R u+w "$1" 2>/dev/null; rm -rf "$1"; } || echo "could not delete $1"' _ >> "$log" 2>&1`,
  `  done`,
  `  rm -rf "$lock"`,
  // Checked after the lock is gone: a folder that came in meanwhile is not left behind.
  `  if [ -z "$(left)" ]; then echo "$(stamp) empty" >> "$log"; exit 0; fi`,
  `  if [ "$pass" -ge 3 ]; then echo "$(stamp) gave up: some folders could not be deleted" >> "$log"; exit 1; fi`,
  `done`,
].join("\n");

const parentOf = (path) => path.replace(/\/+$/, "").replace(/\/[^/]*$/, "") || "/";

export function validateRemove(remove) {
  if (remove == null) return [];
  if (typeof remove !== "object" || Array.isArray(remove)) return ['"remove" must be an object: { "deleteBranch": true, "docker": false }.'];
  const errors = [];
  for (const [k, v] of Object.entries(remove)) {
    if (!(k in REMOVE_DEFAULTS)) errors.push(`"remove" has an unknown option "${k}" (known: ${Object.keys(REMOVE_DEFAULTS).join(", ")}).`);
    else if (typeof v !== "boolean") errors.push(`"remove.${k}" must be true or false.`);
  }
  return errors;
}

const appName = (s) => s.replace(/[^A-Za-z0-9_.+-]/g, "-").slice(0, 64);

/**
 * items: [{ path, name, branch }] (linked checkouts only), main: the main checkout folder.
 * → { space, folder, argv }
 */
export function removePlan(items, main, options = {}) {
  const o = { ...REMOVE_DEFAULTS, ...options };
  if (!items.length) return { error: "Nothing to remove." };
  if (items.some((c) => !c.path || c.path === main || !c.path.startsWith("/"))) return { error: "Only linked checkouts can be removed." };
  const n = items.length;
  const what = n === 1 ? items[0].name : `${n} worktrees`;
  const space = `removing ${what}`;
  const q = shellQuote;
  const lines = [
    `main=${q(main)}`,
    `stay() { exec "\${SHELL:-/bin/sh}" -li; }`,
    `report() { printf '\\033]7501;state=%s:app=%s:msg=%s\\007' "$1" ${q(appName(`remove-${what}`))} "$(printf %s "$2" | base64 | tr -d '\\n')"; }`,
    // Read-only files (module caches) block rm: make them writable once.
    `delete_dir() { [ -e "$1" ] || return 0; rm -rf "$1" 2>/dev/null || { chmod -R u+w "$1" 2>/dev/null; rm -rf "$1"; }; }`,
    `devof() { stat -f %d "$1" 2>/dev/null || stat -c %d "$1" 2>/dev/null; }`,
    `stamp=$(date +%s)`,
    // $1 the checkout, $2 its number. A rename only on the same volume: across volumes mv copies.
    `trash_dir() {`,
    `  [ -e "$1" ] || return 0`,
    `  t="$(dirname "$1")/${TRASH}"; mkdir -p "$t" 2>/dev/null && : > "$t/.metadata_never_index"`,
    `  if [ -d "$t" ] && [ "$(devof "$1")" = "$(devof "$t")" ] && mv "$1" "$t/wt-$(basename "$1").$stamp.$2" 2>/dev/null; then return 0; fi`,
    `  echo "Could not move it to $t; deleting it in place."; delete_dir "$1"`,
    `}`,
    `reaper_script=${q(REAPER)}`,
    `start_reaper() {`,
    `  [ -d "$1" ] || return 0`,
    `  bg=""; [ -x /usr/sbin/taskpolicy ] && bg="/usr/sbin/taskpolicy -b"`,
    `  if command -v perl >/dev/null 2>&1; then`,
    `    nohup perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' $bg nice -n 19 /bin/sh -c "$reaper_script" reaper "$1" >/dev/null 2>&1 </dev/null &`,
    `  else`,
    `    nohup $bg nice -n 19 /bin/sh -c "$reaper_script" reaper "$1" >/dev/null 2>&1 </dev/null &`,
    `  fi`,
    `}`,
    ...(o.docker
      ? [
          // The checkout's containers: a bind mount inside it (it would bring the folder back
          // after the delete), or a compose project started from inside it.
          `remove_containers() {`,
          `  command -v docker >/dev/null 2>&1 || return 0`,
          `  docker info >/dev/null 2>&1 || { echo "Docker is not running: no containers to remove."; return 0; }`,
          `  for cid in $(docker ps -a -q --no-trunc 2>/dev/null); do`,
          `    if docker inspect "$cid" --format '{{range .Mounts}}{{.Source}}{{"\\n"}}{{end}}{{index .Config.Labels "com.docker.compose.project.working_dir"}}' 2>/dev/null | awk -v p="$1/" 'index($0"/", p)==1 {f=1} END {exit !f}'; then`,
          `      echo "Removing container $(docker inspect -f '{{.Name}}' "$cid" 2>/dev/null | tr -d /) (uses $1)"; docker rm -f -v "$cid" >/dev/null || true`,
          `    fi`,
          `  done`,
          `}`,
        ]
      : [`remove_containers() { :; }`]),
    ...(o.plans
      ? [
          `forget_plans() {`,
          // Herdr starts this job with a bare PATH (/usr/bin:/bin:…), so a CLI installed with
          // npm under a Node version manager is not found. Look in the usual places too; the
          // directory also holds the node binary the CLI needs.
          `  PATH="$PATH:$HOME/.local/share/fnm/aliases/default/bin:$HOME/.volta/bin:/opt/homebrew/bin:/usr/local/bin"`,
          `  command -v agent-plan-review >/dev/null 2>&1 || return 0`,
          `  out=$(agent-plan-review forget --worktree "$1" 2>&1); rc=$?`,
          `  if [ "$rc" -ne 0 ] && { printf %s "$out" | grep -qiE 'unknown (sub)?command|unrecognized (sub)?command|invalid command|no such command|not a known command' || { printf %s "$out" | grep -q 'Usage:' && ! printf %s "$out" | grep -q '^  forget'; }; }; then`,
          `    echo "plans: agent-plan-review has no forget command; skipped"; return 0`,
          `  fi`,
          `  [ -z "$out" ] || printf '%s\\n' "$out"`,
          `  [ "$rc" -eq 0 ] || echo "plans: agent-plan-review forget failed (exit $rc); the removal goes on"`,
          `  return 0`,
          `}`,
        ]
      : [`forget_plans() { :; }`]),
    `report working ${q(`Removing ${what}`)}`,
    `logs=$(mktemp -d "\${TMPDIR:-/tmp}/repo-worktree.XXXXXX")`,
    `failed=0`,
    `printf 'Removing %s\\n\\n' ${q(what)}`,
    // Stage 1.
    ...items.map((c) => `git -C "$main" worktree unlock ${q(c.path)} >/dev/null 2>&1 || true`),
    // Stage 2.
    ...items.map((c, i) => `( remove_containers ${q(c.path)}; forget_plans ${q(c.path)}; trash_dir ${q(c.path)} ${i} ) >"$logs/${i}.log" 2>&1 & pid${i}=$!`),
    // Stage 3.
    ...items.flatMap((c, i) => [
      `if wait "$pid${i}"; then`,
      `  printf '✓ %s\\n' ${q(c.name)}; cat "$logs/${i}.log"`,
      `else`,
      `  failed=$((failed + 1)); printf '✗ %s\\n' ${q(c.name)} >&2; cat "$logs/${i}.log" >&2`,
      `fi`,
    ]),
    `git -C "$main" worktree prune`,
    ...(o.deleteBranch
      ? items.filter((c) => c.branch).map((c) => `[ -e ${q(c.path)} ] || ! git -C "$main" show-ref --verify --quiet ${q(`refs/heads/${c.branch}`)} || git -C "$main" branch -D ${q(c.branch)} || failed=$((failed + 1))`)
      : []),
    `rm -rf "$logs"`,
    // Stage 4.
    ...[...new Set(items.map((c) => `${parentOf(c.path)}/${TRASH}`))].map((t) => `start_reaper ${q(t)}`),
    `if [ "$failed" -gt 0 ]; then printf '\\n✗ %s of %s failed. The output is above.\\n' "$failed" ${n} >&2; report blocked "$failed of ${n} failed"; stay; fi`,
    `report done ${q(n === 1 ? `${what} is removed` : `${what} are removed`)}`,
    `printf '\\nDone. The disk space comes back in the background (log: %s).\\nThis space closes itself.\\n' ${q([...new Set(items.map((c) => `${parentOf(c.path)}/${TRASH}/.reaper.log`))].join(", "))}`,
    // Close this job's own space, a moment after the "finished" toast.
    `sid=$(hc get "\${HC_TERMINAL_ID:-}" --json 2>/dev/null | grep -o '"herdr.space":"[^"]*"' | cut -d'"' -f4)`,
    `[ -n "$sid" ] && sleep 3 && herdr-app do space.close --id "$sid" --confirmed true >/dev/null 2>&1`,
    `stay`,
  ];
  return { space, folder: main, argv: ["/bin/sh", "-c", lines.join("\n")] };
}
