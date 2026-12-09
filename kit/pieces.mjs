// The pieces a person can pick (plan page "what-it-installs").
//
// A piece holds one block of actions per kind. Each kind is handled by its own module:
//   herdr  -> herdr.mjs   files in the Herdr home
//   tools  -> tools.mjs   programs kept in <state-dir>/<version>/, linked from <bin-dir>
//   claude -> claude.mjs  hooks (and the status line) in <claude-dir>/settings.json
//
//   needs:    programs (see checkPrograms in home.mjs); a missing one switches the piece off
//   requires: other pieces it builds on
//   herdr.mods:   mod folders copied from this package's mods/
//   herdr.build:  build spaces-flat and main-flat from the person's own Herdr (layout.mjs)
//   herdr.config: starter files from kit/defaults/, written only when absent
//   herdr.keys:   [section, key] pairs from kit/keys.json
//   herdr.data:   folders under <home>/data/ the mods write (removed only by `uninstall --purge`)
//   herdr.planView: run `agent-plan-review herdr enable` and `herdr install` (older kits; uninstall only)
//   repo:     a repo whose install.sh installs the piece (repos.mjs); its version is pinned in stack.json
//   optional: off unless picked (by number, or with --pieces)
//   tools.files:  paths under extras/ copied to <state-dir>/<version>/ (a folder is copied whole)
//   tools.links:  program names linked in <bin-dir> to <state-dir>/current/bin/<name>
//   claude.hooks: add the Herdr status hooks to settings.json (the status line is a wizard question)

export const PIECES = [
  {
    id: "core",
    title: "Flat sidebar",
    about: "spaces-flat sidebar with groups, the agent queue, the usage bar, the main-flat layout",
    needs: ["window", "python3"],
    herdr: {
      mods: ["space-groups", "agent-queue", "agent-usage"],
      build: true,
      config: ["space-groups.json"],
      data: ["agent-status", "agent-usage"],
    },
  },
  {
    id: "viewbar",
    title: "View bar",
    about: "Agent / Plan / PRs bar under the tabs, and the hotkeys map",
    requires: ["core"],
    herdr: {
      mods: ["viewbar"],
      keys: [["global", "cmd-shift-r"], ["global", "cmd-shift-g"], ["layout:main-flat", "cmd-w"]],
    },
  },
  {
    id: "prs",
    title: "PRs view",
    about: "the pull requests of the agent in the focused tab, and the herdr-prs tool (opened from the view bar)",
    needs: ["node20", "gh"],
    requires: ["viewbar"],
    herdr: { mods: ["prs"], data: ["prs"] },
    tools: { files: ["bin/herdr-prs", "prs"], links: ["herdr-prs"] },
  },
  {
    id: "repo-worktree",
    title: "Worktrees popup",
    about: "make, open and remove git worktrees (cmd-shift-n)",
    needs: ["git"],
    herdr: { mods: ["repo-worktree"], config: ["repo-worktree.json"], keys: [["global", "cmd-shift-n"]] },
  },
  {
    id: "file-viewer",
    title: "File viewer",
    about: "a read-only viewer pane for files an agent shows you",
    herdr: { mods: ["file-viewer"], data: ["file-viewer"] },
    tools: { files: ["bin/herdr-show"], links: ["herdr-show"] },
  },
  {
    id: "statuses",
    title: "Agent statuses",
    about: "Claude Code hooks and the herdr-status tool, so the queue and the PRs view know what each agent needs",
    needs: ["claude"],
    herdr: { data: ["agent-status", "agent-sessions"] },
    tools: {
      files: ["bin/herdr-status", "claude/hooks/herdr-status.mjs", "claude/statusline-herdr.sh"],
      links: ["herdr-status"],
    },
    claude: { hooks: true },
  },
  {
    id: "plan",
    title: "Plan review",
    about: "agent-plan-review: plans reviewed in your browser and inside Herdr, its MCP server and hooks",
    needs: ["node20", "git", "npm"],
    repo: "agent-plan-review",
    herdr: { keys: [["mod:plan-review", "cmd-w"]] },
  },
  {
    id: "orch",
    title: "Orchestrator",
    about: "orch: runs agents for you, its Herdr mod and layout, MCP server, hooks and the orchd service",
    needs: ["git", "curl"],
    requires: ["plan"],
    repo: "orch",
  },
  {
    id: "memory",
    title: "Memory",
    about: "cc-memory: a knowledge base vault and worklogs for your agents, per workspace",
    needs: ["git", "bun"],
    repo: "cc-memory",
  },
  {
    id: "claude-config",
    title: "Owner's Claude config",
    about: "the herdr-kit author's own agents, skills and settings, merged into ~/.claude (optional)",
    needs: ["git", "jq"],
    repo: "claude-config",
    optional: true,
  },
];

export const byId = (id) => PIECES.find((p) => p.id === id);

/**
 * Which pieces can be installed. checks: { <need>: { ok, why } }.
 * Returns { on: [id], off: [{ id, why }], optional: [id] }; `wanted` (ids) limits the result, else
 * every piece. An optional piece that is not wanted by name goes to `optional` (it can be switched on).
 * `have`: pieces already installed (they count as a base for `requires`).
 */
export function choosePieces(checks, wanted = null, have = []) {
  const on = [];
  const off = [];
  const optional = [];
  for (const p of PIECES) {
    if (wanted && !wanted.includes(p.id)) continue;
    if (p.optional && !wanted && !have.includes(p.id)) { optional.push(p.id); continue; }
    const missing = (p.needs ?? []).find((n) => !checks[n]?.ok);
    if (missing) { off.push({ id: p.id, why: checks[missing]?.why ?? `needs ${missing}` }); continue; }
    on.push(p.id);
  }
  // A piece whose base piece is off is off too.
  for (const p of PIECES) {
    if (!on.includes(p.id)) continue;
    const base = (p.requires ?? []).find((r) => !on.includes(r) && !have.includes(r));
    if (base) {
      on.splice(on.indexOf(p.id), 1);
      off.push({ id: p.id, why: `needs the ${byId(base).title} piece (${base})` });
    }
  }
  return { on, off, optional };
}
