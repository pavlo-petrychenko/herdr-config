# herdr-kit

My [Herdr](https://herdr.dev) setup and the agent tools around it, as one command. Herdr shows agents in a flat sidebar: every space is one row, with its agents under it, and under that a queue of the agents that wait for you. Around it: plan review, an orchestrator that runs agents for you, and memory for your agents.


## Screenshots

**One window: every repo is a space, every agent shows its state, and the queue lists what waits on you.**

![One window: every repo is a space, every agent shows its state, and the queue lists what waits on you.](https://raw.githubusercontent.com/pavlo-petrychenko/herdr-config/main/docs/screenshots/main-flat.png)

**Flip an agent's tab to Plan to read and comment on its plan without leaving Herdr.**

![Flip an agent's tab to Plan to read and comment on its plan without leaving Herdr.](https://raw.githubusercontent.com/pavlo-petrychenko/herdr-config/main/docs/screenshots/plan-view.png)

**The PRs view shows the agent's pull requests, stacks and CI state in the tab where it works.**

![The PRs view shows the agent's pull requests, stacks and CI state in the tab where it works.](https://raw.githubusercontent.com/pavlo-petrychenko/herdr-config/main/docs/screenshots/prs-view.png)

**Make, open and remove git worktrees from one popup.**

![Make, open and remove git worktrees from one popup.](https://raw.githubusercontent.com/pavlo-petrychenko/herdr-config/main/docs/screenshots/worktrees-popup.png)

<details>
<summary>More screenshots</summary>

**See how much of your Claude Code limits is used and when they reset.**

![See how much of your Claude Code limits is used and when they reset.](https://raw.githubusercontent.com/pavlo-petrychenko/herdr-config/main/docs/screenshots/usage-popup.png)

**An agent can open a file beside its terminal to show you exactly the lines it means.**

![An agent can open a file beside its terminal to show you exactly the lines it means.](https://raw.githubusercontent.com/pavlo-petrychenko/herdr-config/main/docs/screenshots/file-viewer.png)

**One command checks what you have and lets you pick the pieces to install.**

![One command checks what you have and lets you pick the pieces to install.](https://raw.githubusercontent.com/pavlo-petrychenko/herdr-config/main/docs/screenshots/kit-cli-pieces.png)

**At the end, herdr-kit tells you what it installed and what to do next.**

![At the end, herdr-kit tells you what it installed and what to do next.](https://raw.githubusercontent.com/pavlo-petrychenko/herdr-config/main/docs/screenshots/kit-cli-done.png)

</details>

## The stack

| Piece | What | Needs | Default |
|---|---|---|---|
| `core` | Flat sidebar (`spaces-flat`), sidebar groups, the agent queue, the usage bar, the `main-flat` layout | Herdr window open, Python 3 | on |
| `viewbar` | The Agent / Plan / PRs bar under the tabs, the hotkeys map | `core` | on |
| `prs` | The PRs view and the `herdr-prs` tool | `viewbar`, Node 20+, `gh` logged in | on |
| `repo-worktree` | The worktrees popup (`cmd-shift-n`) | git | on |
| `file-viewer` | The viewer pane and the `herdr-show` tool | nothing | on |
| `statuses` | Claude Code hooks, the `herdr-status` tool, the status line | Claude Code (`jq` for the status line) | on |
| `plan` | [agent-plan-review](https://github.com/pavlo-petrychenko/agent-plan-review): plans reviewed in your browser and in Herdr, its MCP server, hooks and Herdr mod | Node 20+, npm, git | on |
| `orch` | [orch](https://github.com/pavlo-petrychenko/orch): the orchestrator, its Herdr mod and layout, MCP server, hooks and the `orchd` service | `plan`, git, curl | on |
| `memory` | [cc-memory](https://github.com/pavlo-petrychenko/cc-memory): a knowledge base vault and worklogs per workspace | git, bun | on |
| `claude-config` | [claude-config](https://github.com/pavlo-petrychenko/claude-config): my own agents, skills and settings, merged into `~/.claude` | git, jq | **off** |

A piece whose program is missing is switched off, with one line that says why. A piece built on another one is off when that one is off.

The last four are **repo pieces**: the kit runs each repo's own `install.sh --yes --ref <tag>`, at the tag that this herdr-kit release pins in [`kit/stack.json`](kit/stack.json). The kit downloads the script from `https://raw.githubusercontent.com/pavlo-petrychenko/<repo>/<tag>/install.sh`, and the script clones the repo at that tag into `~/.local/share/<repo>`. orch's install downloads the release binary for your CPU, so you need no Bun for orch; the orch Herdr mod and layout come with orch, so they always match it. The Herdr mods of the other pieces are part of this package.

## Install

Open Herdr (the window must be open), then run this in a terminal:

```sh
npx herdr-kit
```

It checks your Herdr and your programs, lets you pick pieces, asks a few questions (orch: your name and an optional Telegram bot; memory: a first workspace), shows every change grouped by piece, and asks once. Nothing is written before you say yes.

```text
6. Installing
  ✓ Plan review: agent-plan-review v0.1.0
  ✓ Orchestrator: orch v0.1.0
  ✓ Memory: cc-memory v0.1.0
  ✓ Herdr mods, tools and hooks (core, viewbar, prs, repo-worktree, file-viewer, statuses)
  ✓ Herdr now shows the main-flat layout. cmd-shift-l switches back to your layout.

╭─ Done ──────────────────────────────────────────────────────────╮
│ Herdr shows the main-flat layout. cmd-shift-l switches layouts. │
│ The orch layout: cmd-shift-l, then pick orch.                   │
│ Restart running Claude Code sessions (new hooks).               │
│ Check: npx herdr-kit status, npx herdr-kit doctor               │
│ Update: npx herdr-kit@latest update                             │
│ Undo: npx herdr-kit uninstall                                   │
╰─────────────────────────────────────────────────────────────────╯
```

The full runs (dry run, install, doctor, status, update, a rolled-back update, uninstall), as the end-to-end test records them, are in [`kit/dev/transcripts/`](kit/dev/transcripts/).

### Without questions

```sh
npx herdr-kit --yes                                  # every piece that can work (not claude-config)
npx herdr-kit --yes --pieces core,plan,orch          # only these pieces
npx herdr-kit --yes --dry-run                        # show everything, each repo's own dry run too; write nothing
HERDR_KIT_TELEGRAM_TOKEN=<bot token> npx herdr-kit --yes --name Ann --telegram-chat-id <chat id>
npx herdr-kit --yes --workspace acme --code ~/code/acme --vault "~/Documents/Acme Vault"
```

The kit never prints the Telegram bot token. orch's `install.sh` takes it as `--telegram-token` and writes it to `~/.orch/telegram.token` (mode 600).

### Flags

| Flag | Meaning |
|---|---|
| `--yes`, `-y` | No questions. Every piece that can work, except the optional ones. A key that clashes with one of yours stays yours. A status line you already have stays. |
| `--pieces a,b` | Only these pieces (this is also how you pick `claude-config` with `--yes`). |
| `--dry-run` | Show every change, and run each repo's `install.sh --dry-run`. Write nothing. Exits 1 when a repo's dry run fails. |
| `--name <name>` | orch: your name, as orch says it. Default: `$USER`. |
| `--telegram-chat-id <id>` | orch: the Telegram chat for alerts. The bot token: `$HERDR_KIT_TELEGRAM_TOKEN` (or asked, hidden). |
| `--no-launchd` | orch: do not install the `orchd` launchd service. `doctor` then does not ping `orchd`, and `update` keeps it off. |
| `--workspace <name>`, `--code <dir>`, `--vault <dir>` | memory: the first workspace, the code folder it covers, its knowledge base folder. |
| `--force` | `update`: run every installed piece again, moved or not. |
| `--home <dir>` | The Herdr home. Default: `$HERDR_APP_HOME`, else `~/.config/herdr-app`. |
| `--kit-dir <dir>` | The kit's `state.json` and `prev/`. Default: `$HERDR_KIT_DIR`, else `~/.herdr-kit`. |
| `--state-dir <dir>` | Where the Herdr mods' tools and `manifest.json` go. Default: `~/.local/share/herdr-kit`. |
| `--bin-dir <dir>` | Where the links to the tools go. Default: `~/.local/bin`. |
| `--claude-dir <dir>` | Claude Code's folder. Default: `$CLAUDE_CONFIG_DIR`, else `~/.claude`. |
| `--purge` | With `uninstall`: also delete the data the mods wrote. |
| `--help`, `-h` | Show the help. |

Colors and spinners show only in a terminal. `NO_COLOR=1` turns colors off.

## Update

```sh
npx herdr-kit@latest update
```

A new herdr-kit release pins new tags. `update` compares `~/.herdr-kit/state.json` (what you have, at which version) with the pins and updates **only the pieces whose version moved**. The Herdr mods move with the herdr-kit version, and also when your Herdr version changed (the flat sidebar is rebuilt from it). Files that you changed in a mod stay yours.

Before a repo piece is updated, the kit keeps its previous version in `~/.herdr-kit/prev/<piece>/` (for orch also `~/.orch/orch.db`). After the update it runs the piece's health check. When the install or the check fails, the kit names the piece, puts the previous version back (`install.sh --ref <old tag>`, then the kept files), and exits 1. A mod whose `herdr-app check` fails after an update gets its previous files back the same way.

```text
4. Updating
  ✗ Orchestrator (orch): v0.3.0 failed: orch runs: orch v0.3.0 is broken
  ! Orchestrator (orch): back on v0.2.0 (the previous version is in ~/.herdr-kit/prev/orch)
```

`update --dry-run` shows what would move, with each repo's own dry run. `update --force` runs every installed piece again (it repairs a deleted hook, for example).

## Status and doctor

```sh
npx herdr-kit status    # one line per piece: installed, pinned in this herdr-kit, latest on GitHub / npm
npx herdr-kit doctor    # health checks
```

```text
  piece          installed   pinned    latest
✓ core           0.1.0       0.1.0     0.1.0
↑ plan           v0.1.0      v0.1.0    v0.3.0    newer tag; herdr-kit pins it in a later release
! orch           v0.1.0      v0.2.0    v0.2.0    run: npx herdr-kit update
· claude-config  -           v0.1.0    v0.1.0    not installed
```

`status` exits 1 when a piece is behind its pin. `doctor` checks Herdr and your programs, and per piece: the programs run (`agent-plan-review`, `orch`, `memory`), the MCP servers are registered with Claude Code, `orchd` answers `orch ping`, the plan-review server answers (or can start), the Herdr mods are there, the flat sidebar is built (a failed build leaves `core` listed but no `spaces-flat`; doctor names it), and every file the kit installed is still the kit's.

## Uninstall

```sh
npx herdr-kit uninstall
```

It runs each repo piece's `install.sh --uninstall` (orch before plan review), then removes the files the kit installed (listed in `manifest.json`), takes out its keys and hooks, puts the backups back, and shows your own layout again. A file that you changed after the install is kept and reported. The data the mods wrote (`data/agent-status`, `data/prs`, and so on) stays; add `--purge` to delete it too. Each repo's own uninstall says what it keeps (for example, memory keeps your vaults).

## What it changes

- **Herdr home** (`~/.config/herdr-app`):
  - `mods/` gets the mods of the pieces you picked: `space-groups`, `agent-queue`, `agent-usage`, `viewbar`, `prs`, `repo-worktree`, `file-viewer`.
  - `mods/spaces-flat/` and `layouts/main-flat.json` are **built from your own Herdr version**: the kit copies Herdr's `spaces` mod and `main` layout, then patches the copies. If Herdr's text changed so that the patch does not fit, the build stops, your layout stays as it is, the other pieces are installed, and the kit prints the Herdr version and the error so you can open an issue.
  - `space-groups.json` and `repo-worktree.json`: starter files, written only when you have none.
  - `mods/prs/config.json`: the path of `herdr-prs` (Herdr started from the Dock has a short `PATH`).
  - `keys.json`: these keys are added. A key that you already use for something else is not touched, unless you say so.
    - `global`: `cmd-shift-r` (flip Agent / Plan), `cmd-shift-g` (PRs view), `cmd-shift-n` (worktrees popup)
    - `layout:main-flat`: `cmd-w` (back to the agent)
    - `mod:plan-review`: `cmd-w` (back from the plan)
  - Then it shows the `main-flat` layout. `ctrl-shift-l` (`cmd-shift-l` on a Mac) switches back to your own.
- **`~/.herdr-kit/`**: `state.json` (each piece and its version) and `prev/` (the previous version of a piece during and after an update).
- **The repo pieces** change what their own `install.sh` says (each prints every step, and `--dry-run` shows it before). They write `~/.local/share/<repo>/` (the clone and `.installed`), programs in `~/.local/bin`, MCP servers through `claude mcp add --scope user`, and hooks in `~/.claude/settings.json`; they merge, keep your other hooks and servers, and back the files up first.
- **`~/.local/share/herdr-kit/`**: the tools (`herdr-status`, `herdr-show`, `herdr-prs`), the Claude Code hook script and the status line script in a folder per version, `current` pointing at the newest, and `manifest.json`. They live here because the npx folder is temporary.
- **`~/.local/bin/`**: links to `herdr-status`, `herdr-show` and `herdr-prs`. If this folder is not on your `PATH`, the kit tells you what to add.
- **`~/.claude/settings.json`** (only with the `statuses` piece): these hooks are added, and your other hooks stay.
  - `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `Stop`
  - `PreToolUse` for `AskUserQuestion` and for agent-plan-review's `plan_review_check`
  - `PostToolUse` and `PostToolUseFailure` for `plan_review_check`
  - The status line shows your plan's limits and feeds the usage bar. It is added only when you have none, or when you say you want yours replaced.
  - The `SessionStart` hook also tells the agent, inside Herdr only, to end each turn with `herdr-status <kind> "<one sentence>"`. Nothing is added to your `CLAUDE.md`.
  - Claude Code reads hooks when a session starts. Restart sessions that were already open.

Before the kit replaces a file (`keys.json`, `settings.json`), it copies it to `<file>.herdr-kit-<time>.bak`. It never overwrites a mod folder or a layout with the same name that it did not install: it stops and names it.

**A note on `keys.json`.** Herdr gives its new default shortcuts only to a `keys.json` that nobody edited. After the kit adds its keys, new Herdr shortcuts must be added by hand.

Some mods run programs (`git`, `gh`, `sqlite3`) and read files outside their folder (Claude Code's transcripts, for the PRs view). The usage bar asks OpenCode's server for your OpenCode Go limits when you use OpenCode Go. Each mod's header comment says what it does.

---

## Develop

This part is for working on the kit itself. People who only want the setup can stop here.

My own machine does not use the npm package. The git checkout of this repo **is** the Herdr home (`~/.config/herdr-app`). `.gitignore` is an allowlist: Herdr's shipped mods, layouts, themes and runtime state are not tracked. The kit refuses to run when the home is a git checkout.

New machine:

```sh
cd ~/.config/herdr-app          # start Herdr once and quit it, so this folder exists
git init -b main
git remote add origin git@github.com:pavlo-petrychenko/herdr-config.git
git fetch origin
git checkout -f -B main origin/main
./install.sh
```

`install.sh` symlinks `extras/` into place (`~/.local/bin`, `~/.claude`, `~/.hrt`). It does not edit `~/.claude/settings.json`: the hooks and the status line are registered there by hand. After a Herdr update, run `./spaces-flat-sync.sh`.

### Tests

```sh
npm test
```

It runs the kit's tests (`kit/test/`, on temporary folders), the PRs tool, the hook, and each mod's tests. `kit/test/patch.test.mjs` runs the layout half of `spaces-flat-patch.py` on trees shaped like Herdr's `main` layout for 0.1.20 and 0.1.21 (`kit/test/fake/main-*.json`); the half that edits Herdr's own `spaces` mod needs a real Herdr (see "Try a pack on a clean Herdr").

The kit's tests never touch your own home:
- Every run gets a throwaway `HOME` under the system temp folder, a fake Herdr home, a fake `herdr-app`, and a stub `claude` (it keeps MCP servers in the throwaway `~/.claude.json`). `helpers.mjs` aborts when `HOME` is your real home, and the kit itself refuses to run with `HERDR_KIT_TEST=1` and the real home.
- The repo pieces run contract stubs (`kit/test/fake/stack/<repo>/install.sh`) through `HERDR_KIT_SRC_<REPO>`. With a local checkout of orch, the kit adds `--from-source` (orch builds the checkout with bun instead of downloading the release binary). `STUB_FAIL_INSTALL` and `STUB_BAD_REFS` make a tag fail, to test the rollback.
- `kit/test/e2e.test.mjs` runs the real `herdr-kit` command in a terminal (`script`) under `env -i`: dry run, install (orch without launchd), doctor, status, update, a rolled-back update, uninstall. `HERDR_KIT_TRANSCRIPTS=<dir>` saves what the terminal showed.

Against the real install scripts of the other repos (clones of `~/Documents/personal/<repo>-kit`, branch `kit-public`, made in the throwaway folder):

```sh
HERDR_KIT_E2E_REAL=cc-memory,claude-config,agent-plan-review node --test kit/test/e2e.test.mjs
```

`scripts/stack-check.sh` is the dry run of the pinned stack that CI runs (below). `scripts/deny-words.sh` fails when a tracked file holds a denied word (patterns: `$DENY_WORDS`, else `~/.config/deny-words.txt`).

### Release

The versions are tested together, so a release pins them together:

1. Tag the piece repo that changed (`git tag v0.2.0 && git push --tags` in orch, agent-plan-review, cc-memory or claude-config). orch's tag also builds its binaries and `SHA256SUMS` into the GitHub release.
2. Change that repo's tag in `kit/stack.json`. Run `npm test` and `bash scripts/stack-check.sh` (the dry run downloads each pinned `install.sh` from GitHub).
3. Bump `version` in `package.json` (the Herdr mods move with it), commit, tag `vX.Y.Z` here, and `npm publish`.

People then run `npx herdr-kit@latest update`, and only the pieces whose pin moved are updated.

CI: `.github/workflows/stack.yml` runs on a macOS runner for every tag (and for pull requests that touch the kit): the kit's tests, then `scripts/stack-check.sh`, which installs every piece of the pinned stack with `--yes --dry-run` in a throwaway home. A pin whose tag has no `install.sh`, or a repo dry run that fails, fails the job, so publish only after it is green. `.github/workflows/deny-words.yml` runs the denied-words check with the `DENY_WORDS` secret.

### Try a pack on a clean Herdr

`kit/dev/fresh-window.sh` starts a second Herdr window with its own empty home, `~/.hk/app`. It never touches `~/.config/herdr-app`.

```sh
kit/dev/fresh-window.sh start
npm pack --pack-destination ~/.hk
mkdir -p ~/.hk/state ~/.hk/bin ~/.hk/claude
HERDR_APP_HOME=~/.hk/app npx --yes --package="$HOME/.hk/herdr-kit-<version>.tgz" herdr-kit \
  --home ~/.hk/app --state-dir ~/.hk/state --bin-dir ~/.hk/bin --claude-dir ~/.hk/claude
HERDR_APP_HOME=~/.hk/app herdr-app shot ~/.hk/shot.png
kit/dev/fresh-window.sh stop     # or: reset (also deletes ~/.hk)
```

Every `herdr-app` call for that window needs `HERDR_APP_HOME=~/.hk/app`.

### What is here

- `kit/`: the `herdr-kit` command (`cli.mjs`; `herdr.mjs`, `tools.mjs`, `claude.mjs` for the three kinds of change; `repos.mjs` for the repo pieces and their health checks; `stack.json` for the pinned tags; `state.mjs` for `~/.herdr-kit`; `ui.mjs` for the output; `pieces.mjs` for the pieces; `keys.json` for the keys it adds; `defaults/` for the starter files).
- `kit/dev/transcripts/`: what the end-to-end test showed in a terminal, one file per run.
- `scripts/`: `deny-words.sh`, `stack-check.sh`.
- `mods/`: the mods: `repo-worktree`, `agent-queue`, `viewbar`, `agent-usage`, `file-viewer`, `prs`, `space-groups`, and `spaces-flat` (a copy of Herdr's `spaces`, patched; not in the package).
- `layouts/main-flat.json`: patched copy of Herdr's `main` layout (not in the package).
- `spaces-flat-patch.py`: makes `spaces-flat` and `main-flat` from Herdr's own files. The view bar, `main-stack` and the second view column are part of the patch. `spaces-flat-sync.sh` runs it on my machine.
- `extras/`: files that run from outside the Herdr home: `bin/herdr-show`, `bin/herdr-status`, `bin/herdr-prs`, `claude/hooks/herdr-status.mjs`, `claude/statusline-herdr.sh`, `hrt/start.sh` (a second window for testing mods).
- `extras/prs/`: `herdr-prs`, a Node command without dependencies. It finds an agent's pull requests (Claude Code transcripts and GitHub through `gh`) and writes `data/prs/<terminal>.json` for the PRs view. Data format: `extras/prs/FORMAT.md`.
- `keys.json`, `settings.json`, `space-groups.json`: my own config; `repo-worktree.json`: an example config. They are not in the package.
- `RECIPE.md`, `preview.png`: the listing at herdr.dev/layouts.

### The view bar and plans

`main-flat` has a bar under the tabs. `Agent | Plan` flips the main area (the stack `main-stack`) between the agent and the `plan-review` mod. That mod is not in this repo: it comes from agent-plan-review. Plans are found through its pointer files, `data/plan-review/<terminal>.json`. `cmd-shift-r` flips; `cmd-w` goes back to the agent while the plan shows. Panels for the second view are providers in `mods/viewbar/providers.js`. `mods/agent-queue/pointers.js` is a copy of `mods/viewbar/pointers.js` (a mod imports only its own files; a test checks that they match).

## License

MIT. See `LICENSE`.
