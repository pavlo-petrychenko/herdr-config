#!/usr/bin/env node
// herdr-kit: the whole Herdr stack in one command, and one command to update it.
//
//   npx herdr-kit [setup]     check the machine, pick pieces, show every change, ask once, install
//   npx herdr-kit update      update the pieces whose pinned version moved; roll a piece back when
//                             its health check fails
//   npx herdr-kit status      installed vs pinned vs latest, one line per piece
//   npx herdr-kit doctor      health checks, and "is every installed file still the kit's"
//   npx herdr-kit uninstall   take out what the kit installed (--purge: the mods' data too)
//
// Two kinds of pieces (pieces.mjs): the Herdr mods in this package (herdr.mjs, tools.mjs,
// claude.mjs, versioned by the package) and the repo pieces (repos.mjs: agent-plan-review, orch,
// cc-memory, claude-config, each run through its own install.sh at the tag pinned in stack.json).
// What is installed at which version: ~/.herdr-kit/state.json (state.mjs).
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import * as claude from "./claude.mjs";
import * as herdr from "./herdr.mjs";
import { checkPrograms, findHerdr, herdrApp, resolveBinDir, resolveClaudeDir, resolveHome, resolveStateDir, windowStatus } from "./home.mjs";
import { formatAction } from "./keys.mjs";
import { FLAT_LAYOUT } from "./layout.mjs";
import { loadManifest, newManifest, removeManifest, saveManifest } from "./manifest.mjs";
import { PIECES, byId, choosePieces } from "./pieces.mjs";
import * as repos from "./repos.mjs";
import * as st from "./state.mjs";
import * as tools from "./tools.mjs";
import { makeUi } from "./ui.mjs";
import { expand, hashFile, onPath, readJson, tilde } from "./util.mjs";

const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ISSUES = "https://github.com/pavlo-petrychenko/herdr-config/issues";
const SWITCH_KEY = process.platform === "darwin" ? "cmd-shift-l" : "ctrl-shift-l";
const COMMANDS = ["setup", "update", "status", "doctor", "uninstall"];

const HELP = `herdr-kit: Herdr, plan review, the orchestrator and memory, in one command.

  npx herdr-kit [setup]          pick pieces and install them (asks once before it changes anything)
  npx herdr-kit@latest update    update the pieces whose version moved (a failed piece goes back)
  npx herdr-kit status           installed, pinned and latest version of every piece
  npx herdr-kit doctor           health checks and the installed files
  npx herdr-kit uninstall        take out everything the kit installed

  --yes, -y             no questions: every piece that can work (not the optional ones)
  --pieces a,b          only these pieces (${PIECES.map((p) => p.id).join(", ")})
  --dry-run             show every change (and each repo's own dry run); write nothing
  --name <name>         orch: your name, as orch says it ("ask <name>")
  --telegram-chat-id <id>  orch: Telegram chat id (the bot token: $HERDR_KIT_TELEGRAM_TOKEN)
  --no-launchd          orch: do not install the orchd launchd service
  --vault <dir>         memory: the knowledge base folder of the first workspace
  --workspace <name>    memory: the first workspace's name
  --code <dir>          memory: the code folder that workspace covers
  --force               update: run every installed piece again, moved or not
  --home <dir>          the Herdr home (default: $HERDR_APP_HOME, else ~/.config/herdr-app)
  --kit-dir <dir>       the kit's state.json and prev/ (default: ~/.herdr-kit)
  --state-dir <dir>     the Herdr mods' manifest.json and tools (default: ~/.local/share/herdr-kit)
  --bin-dir <dir>       where the tool links go (default: ~/.local/bin)
  --claude-dir <dir>    Claude Code's folder (default: $CLAUDE_CONFIG_DIR, else ~/.claude)
  --purge               uninstall: also delete the data the mods wrote

  NO_COLOR=1 turns colors off. HERDR_KIT_SRC_<REPO>=<checkout> runs that checkout's install.sh.
`;

const VALUE_FLAGS = {
  "--pieces": "pieces", "--home": "home", "--state-dir": "stateDir", "--bin-dir": "binDir", "--claude-dir": "claudeDir",
  "--kit-dir": "kitDir", "--name": "name", "--telegram-chat-id": "telegramChat", "--vault": "vault", "--workspace": "workspace", "--code": "code",
};
const BOOL_FLAGS = { "--yes": "yes", "-y": "yes", "--purge": "purge", "--help": "help", "-h": "help", "--dry-run": "dryRun", "--no-launchd": "noLaunchd", "--force": "force" };

export function parseArgs(argv) {
  const flags = { command: null, yes: false, purge: false, help: false, dryRun: false, noLaunchd: false, force: false, pieces: null };
  for (const k of Object.values(VALUE_FLAGS)) flags[k] ??= null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const name = a.includes("=") ? a.slice(0, a.indexOf("=")) : a;
    if (BOOL_FLAGS[a]) flags[BOOL_FLAGS[a]] = true;
    else if (VALUE_FLAGS[name]) {
      const v = a.includes("=") ? a.slice(a.indexOf("=") + 1) : argv[++i];
      if (v === undefined) throw new Error(`${name} needs a value`);
      flags[VALUE_FLAGS[name]] = v;
    } else if (a.startsWith("-")) throw new Error(`unknown flag ${a}`);
    else if (!flags.command) flags.command = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  flags.command ??= "setup";
  if (!COMMANDS.includes(flags.command)) throw new Error(`unknown command ${flags.command}`);
  if (flags.pieces !== null) flags.pieces = flags.pieces.split(",").map((s) => s.trim()).filter(Boolean);
  for (const id of flags.pieces ?? []) if (!byId(id)) throw new Error(`unknown piece ${id} (pieces: ${PIECES.map((p) => p.id).join(", ")})`);
  return flags;
}

/**
 * Runs the kit. io: { env, out (line printer), ask (question -> answer), askSecret, tty, patchScript,
 * version, stack, latest } (tests set them). Returns the exit code.
 */
export async function main(argv, io = {}) {
  const env = io.env ?? process.env;
  const out = io.out ?? ((s = "") => process.stdout.write(s + "\n"));
  let flags;
  try { flags = parseArgs(argv); } catch (e) { out(`herdr-kit: ${e.message}\n\n${HELP}`); return 2; }
  if (flags.help) { out(HELP); return 0; }
  try { repos.guardHome(env); } catch (e) { out(`herdr-kit: ${e.message}`); return 2; }

  const tty = io.tty ?? (!io.out && Boolean(process.stdout.isTTY));
  const ui = makeUi({ out, tty, env });
  let rl = null;
  const ask = io.ask ?? (async (q) => {
    rl ??= readline.createInterface({ input: process.stdin, output: process.stdout });
    return (await rl.question(q)).trim();
  });
  const askSecret = io.askSecret ?? (io.ask ? io.ask : async (q) => {
    // The answer is not shown while it is typed.
    rl ??= readline.createInterface({ input: process.stdin, output: process.stdout });
    const write = rl._writeToOutput;
    rl._writeToOutput = (s) => { if (s.startsWith(q)) process.stdout.write(s); };
    try { return (await rl.question(q)).trim(); } finally { rl._writeToOutput = write; process.stdout.write("\n"); }
  });
  let ctx;
  try {
    ctx = {
      home: resolveHome(flags.home, env),
      stateDir: resolveStateDir(flags.stateDir, env),
      binDir: resolveBinDir(flags.binDir),
      claudeDir: resolveClaudeDir(flags.claudeDir, env),
      kitDir: st.resolveKitDir(flags.kitDir, env),
      stack: io.stack ?? st.loadStack(env),
      pkgDir: PKG_DIR,
      // HERDR_KIT_PATCH_SCRIPT: the kit's end-to-end test runs a fake patch on its fake Herdr.
      patchScript: io.patchScript ?? ((env.HERDR_KIT_TEST === "1" && env.HERDR_KIT_PATCH_SCRIPT) || path.join(PKG_DIR, "spaces-flat-patch.py")),
      env, out, ui, ask, askSecret, yes: flags.yes, flags,
      latest: io.latest ?? { repo: (r) => repos.latestTag(env, r), kit: () => repos.latestKit(env) },
      version: io.version ?? readJson(path.join(PKG_DIR, "package.json"), {}).version ?? "0.0.0",
    };
  } catch (e) { out(`herdr-kit: ${e.message}`); return 2; }
  try {
    if (flags.command === "status") return status(ctx);
    if (flags.command === "doctor") return await doctor(ctx);
    if (flags.command === "uninstall") return await uninstall(ctx);
    if (flags.command === "update") return await update(ctx);
    return await setup(ctx);
  } finally {
    rl?.close();
  }
}

// --yes answers every question with yes; the clash questions are never asked then.
const yesNo = async (ctx, q, dflt) => {
  if (ctx.yes) return true;
  const a = (await ctx.ask(`  ${q} ${dflt ? "[Y/n]" : "[y/N]"} `)).toLowerCase();
  return a === "" ? dflt : a.startsWith("y");
};

/** The version a piece is pinned at: its repo's tag, or this package's version for the mods. */
const pinned = (ctx, id) => (repos.isRepoPiece(id) ? ctx.stack[repos.repoOf(id)] : ctx.version);

/** The state, with pieces an older kit installed (manifest.json only) counted at their version. */
function loadStateFor(ctx, manifest) {
  const s = st.loadState(ctx.kitDir);
  if (manifest) for (const id of manifest.pieces) if (!s.pieces[id] && !repos.isRepoPiece(id)) st.setPiece(s, id, manifest.version);
  return s;
}

/** The status line question. Returns "add", "replace" or "keep". --yes adds one only when there is none. */
async function askStatusLine(ctx, jq) {
  const { ui } = ctx;
  const { state, current } = claude.statusLineState(ctx);
  if (state === "ours") return "keep";
  if (!jq.ok) {
    if (state === "none") ui.warn(`No Herdr status line: ${jq.why} (the status line script needs it).`);
    return "keep";
  }
  if (state === "none") return (await yesNo(ctx, "Add the Herdr status line?", true)) ? "add" : "keep";
  if (ctx.yes) return "keep";
  ui.info(`You already have a status line: ${current.command ?? JSON.stringify(current)}`);
  return (await yesNo(ctx, "Replace your Claude Code status line?", false)) ? "replace" : "keep";
}

const PROGRAMS = [["Node 20+", "node20"], ["git", "git"], ["Python 3", "python3"], ["GitHub CLI, logged in", "gh"], ["Claude Code", "claude"], ["npm", "npm"], ["bun", "bun"], ["jq", "jq"], ["curl", "curl"]];

/** Steps 1 and 2. Returns { found, checks } or null (stopped). */
function checks(ctx) {
  const { ui } = ctx;
  ui.section(1, "Herdr");
  const found = findHerdr(ctx);
  if (found.stop) { ui.fail(`Stopped: ${found.stop}`); return null; }
  ui.ok(`Herdr ${found.version}, home ${tilde(ctx.home, ctx.env.HOME)}, window ${found.window ? "open" : "not open"}`);
  ui.section(2, "Programs");
  const c = checkPrograms(ctx, found);
  for (const [name, need] of PROGRAMS) {
    if (c[need].ok) ui.ok(name);
    else ui.warn(`${name}: ${c[need].why}`);
  }
  return { found, checks: c };
}

/** Step 3: pick pieces. Returns the ids to install (may be empty). */
async function pickPieces(ctx, c, have) {
  const { ui } = ctx;
  ui.section(3, "Pieces");
  let { on, off, optional } = choosePieces(c, ctx.flags.pieces, have);
  const offWhy = new Map(off.map((o) => [o.id, o.why]));
  const shown = PIECES.filter((p) => !ctx.flags.pieces || ctx.flags.pieces.includes(p.id));
  const print = () => shown.forEach((p, i) => {
    const state = have.includes(p.id) ? "installed" : on.includes(p.id) ? "on" : "off";
    const why = offWhy.has(p.id) ? ui.c.yellow(`. Off: ${offWhy.get(p.id)}`) : optional.includes(p.id) && !on.includes(p.id) ? ui.c.dim(". Optional: off unless you pick it") : "";
    ui.line(`  ${String(i + 1).padStart(2)}. ${ui.box(state)} ${ui.c.bold(p.title)} (${p.id}): ${ui.c.dim(p.about)}${why}`);
  });
  print();
  if (!ctx.yes) {
    for (;;) {
      const a = await ctx.ask("  Type a number to switch a piece on or off, Enter when done: ");
      if (a === "") break;
      const p = shown[Number(a) - 1];
      if (!p || have.includes(p.id)) { ui.warn("No such piece to switch."); continue; }
      if (on.includes(p.id)) on = on.filter((id) => id !== p.id);
      else if (offWhy.has(p.id) && !(p.requires ?? []).some((r) => offWhy.get(p.id).includes(`(${r})`))) ui.warn(`${p.title} cannot be on: ${offWhy.get(p.id)}`);
      else {
        const base = (p.requires ?? []).find((r) => !on.includes(r) && !have.includes(r));
        if (base) ui.warn(`${p.title} needs the ${byId(base).title} piece: switch that on first.`);
        else { on.push(p.id); offWhy.delete(p.id); }
      }
      // A piece whose base was switched off goes off too.
      on = on.filter((id) => (byId(id).requires ?? []).every((r) => on.includes(r) || have.includes(r)));
      print();
    }
  }
  return PIECES.map((p) => p.id).filter((id) => on.includes(id) && !have.includes(id));
}

/** Step 4: the questions of the repo pieces. Flags answer them; --yes takes the defaults. */
async function repoQuestions(ctx, ids) {
  const { flags, env, ui } = ctx;
  const a = {};
  const q = async (text, dflt) => (ctx.yes ? dflt : (await ctx.ask(`  ${text}${dflt ? ` [${dflt}]` : ""}: `)) || dflt);
  if (ids.includes("orch")) {
    a.name = flags.name ?? (await q("orch: your name, as orch says it (\"ask <name>\")", env.USER || "you"));
    a.telegramChat = flags.telegramChat ?? (ctx.yes ? "" : await q("orch: Telegram chat id for alerts (Enter: no Telegram)", ""));
    a.telegramToken = env.HERDR_KIT_TELEGRAM_TOKEN ?? "";
    if (a.telegramChat && !a.telegramToken && !ctx.yes) a.telegramToken = await ctx.askSecret("  orch: Telegram bot token (not shown): ");
    if (a.telegramChat && !a.telegramToken) { ui.warn("orch: no Telegram bot token, so no Telegram (set HERDR_KIT_TELEGRAM_TOKEN)."); a.telegramChat = ""; }
  }
  if (ids.includes("memory")) {
    const home = env.HOME;
    a.workspace = flags.workspace ?? (ctx.yes ? "" : await q("memory: name of your first workspace (Enter: none now)", ""));
    if (a.workspace) {
      a.code = flags.code ?? (await q(`memory: code folder of "${a.workspace}" (e.g. ~/code/acme)`, ""));
      a.vault = flags.vault ?? (await q(`memory: vault folder for its knowledge base`, `~/Documents/${a.workspace} Vault`));
      a.code = a.code && expand(a.code, home);
      a.vault = a.vault && expand(a.vault, home);
      if (!a.code) { ui.warn("memory: no code folder, so no workspace now (add one later: memory workspace add)."); a.workspace = ""; }
    }
  }
  return a;
}

/** Step 5: what will change, grouped by piece. Returns how many repo dry runs failed (--dry-run). */
async function describe(ctx, ids, p, found, tp, cp, answers, newRepos) {
  const { ui } = ctx;
  ui.section(5, ctx.flags.dryRun ? "What would change (dry run)" : "What will change");
  let failures = 0;
  const home = tilde(ctx.home, ctx.env.HOME);
  const t = (x) => tilde(x, ctx.env.HOME);
  const modsOf = (id) => byId(id)?.herdr?.mods ?? [];
  const keyOf = (id) => new Set((byId(id)?.herdr?.keys ?? []).map(([s, k]) => `${s} ${k}`));
  let any = false;
  for (const id of ids) {
    const piece = byId(id);
    const lines = [];
    const byMod = new Map();
    for (const rel of p.writes) { const mod = rel.split("/")[1]; if (modsOf(id).includes(mod)) byMod.set(mod, (byMod.get(mod) ?? 0) + 1); }
    for (const [mod, n] of byMod) lines.push(`write ${home}/mods/${mod}/ (${n} file${n === 1 ? "" : "s"})`);
    for (const rel of p.remove) if (modsOf(id).includes(rel.split("/")[1])) lines.push(`remove ${home}/${rel} (no longer in the kit)`);
    for (const rel of p.keep) if (modsOf(id).includes(rel.split("/")[1])) lines.push(`keep ${home}/${rel} (you changed it)`);
    if (id === "core" && p.build) lines.push(`build ${home}/mods/spaces-flat/ and ${home}/layouts/main-flat.json from your Herdr ${found.version}`);
    for (const c of p.config) if ((piece.herdr?.config ?? []).includes(c)) lines.push(`write ${home}/${c} (starter config)`);
    if (id === "prs") for (const g of p.generated) lines.push(`write ${home}/${g.rel} (the path of herdr-prs)`);
    if (tp && piece.tools) {
      lines.push(`copy ${piece.tools.files.join(", ")} to ${t(path.join(ctx.stateDir, ctx.version))}/`);
      for (const l of tp.links.filter((x) => piece.tools.links.includes(x.name))) lines.push(`link ${t(l.link)} -> ${t(l.target)}`);
    }
    if (id === "statuses" && cp) {
      if (cp.hooks.length) lines.push(`${t(cp.file)}: add ${cp.hooks.length} hooks (${[...new Set(cp.hooks.map((h) => h.event))].join(", ")}); your other hooks stay; a backup first`);
      if (answers.statusLine === "add") lines.push("set the Herdr status line (your plan's limits; feeds the usage bar)");
      if (answers.statusLine === "replace") lines.push("replace your status line with the Herdr status line (uninstall puts yours back)");
    }
    const keys = keyOf(id);
    for (const k of p.keys.add) if (keys.has(`${k.section} ${k.key}`)) lines.push(`keys.json: add ${k.key} -> ${formatAction(k.action)} (in "${k.section}")`);
    for (const k of p.keys.clashes) if (keys.has(`${k.section} ${k.key}`)) lines.push(`keys.json: clash: ${k.key} in "${k.section}" is yours (${formatAction(k.theirs)}); the kit wants ${formatAction(k.action)}. Default: keep yours.`);
    if (piece.repo && newRepos.includes(id)) {
      const tag = pinned(ctx, id);
      const src = repos.sourceOf(ctx.env, piece.repo, tag);
      lines.push(`run ${piece.repo} install.sh --yes --ref ${tag}${repos.pieceFlags(ctx, id, answers).map((f) => ` ${f && f === answers.telegramToken ? "<token>" : f}`).join("")}`);
      lines.push({ note: `from ${repos.describeSource(src)}` });
    }
    if (!lines.some((l) => typeof l === "string")) continue;
    any = true;
    ui.line(`  ${ui.c.bold(piece.title)} ${ui.c.dim(`(${id})`)}`);
    for (const l of lines) ui.line(typeof l === "string" ? `    ${ui.c.cyan("+")} ${l}` : `      ${ui.c.dim(l.note)}`);
    if (piece.repo && newRepos.includes(id) && ctx.flags.dryRun) {
      let r;
      try { r = await repos.runInstall(ctx, id, { ref: pinned(ctx, id), dryRun: true, answers }); } catch (e) { r = { code: 1, out: "", err: e.message }; }
      for (const l of repos.scriptLines(r)) ui.line(`      ${ui.c.dim("│")} ${l}`);
      if (r.code !== 0) { ui.fail(`${piece.repo} dry run failed: ${repos.lastLine(r)}`, 3); failures++; }
    }
  }
  if (p.keys.add.length || p.keys.clashes.length) {
    ui.info("keys.json gets a backup first (keys.json.herdr-kit-<time>.bak).");
    ui.info("Herdr adds its new default shortcuts only to a keys.json nobody edited. After this,");
    ui.info("new Herdr shortcuts must be added to keys.json by hand.");
  }
  if (tp?.links.length && !tp.onPath) ui.warn(`${tilde(tp.binDir, ctx.env.HOME)} is not on your PATH (the end of this run says what to add).`);
  if (!any) ui.info("Nothing to change.");
  return failures;
}

/** Installs the repo pieces in order. Returns the ids that failed. A piece whose base failed is skipped. */
async function installRepos(ctx, ids, state, answers) {
  const { ui } = ctx;
  const failed = [];
  for (const id of ids.filter(repos.isRepoPiece)) {
    const piece = byId(id);
    const base = (piece.requires ?? []).find((r) => failed.includes(r));
    if (base) { ui.fail(`${piece.title}: skipped, because ${byId(base).title} failed`); failed.push(id); continue; }
    const tag = pinned(ctx, id);
    const s = ui.spin(`${piece.title}: ${piece.repo} ${tag}`);
    let r;
    try { r = await repos.runInstall(ctx, id, { ref: tag, answers }); } catch (e) { r = { code: 1, out: "", err: e.message }; }
    if (r.code !== 0) { s.fail(`${piece.title}: ${piece.repo} ${tag} failed: ${repos.lastLine(r)}`); failed.push(id); continue; }
    const inst = repos.readInstalled(ctx, piece.repo);
    st.setPiece(state, id, tag, { ref: inst?.ref ?? tag, commit: inst?.commit ?? null, ...(id === "orch" && ctx.flags.noLaunchd ? { noLaunchd: true } : {}) });
    st.saveState(ctx.kitDir, state);
    s.done(`${piece.title}: ${piece.repo} ${tag}${inst?.commit ? ui.c.dim(` (${String(inst.commit).slice(0, 7)})`) : ""}`);
  }
  return failed;
}

/** The Herdr side (mods, tools, hooks). Returns { res, notes }; fills the manifest and saves it. */
function installMods(ctx, ids, manifest, have, p, tp, cp, answers) {
  const toolNotes = [];
  let res;
  try {
    if (tp) toolNotes.push(...tools.apply(ctx, tp, manifest));
    res = herdr.apply(ctx, p, manifest, answers);
    if (cp) res.notes.push(...claude.apply(ctx, cp, manifest, answers));
  } finally {
    manifest.version = ctx.version;
    manifest.pieces = [...new Set([...have, ...ids])];
    saveManifest(ctx.stateDir, manifest);
  }
  return { res, notes: [...res.notes, ...toolNotes] };
}

function nextSteps(ctx, ids, { flat, failed }) {
  const { c } = ctx.ui;
  const lines = [];
  if (flat) lines.push(`Herdr shows the main-flat layout. ${c.bold(SWITCH_KEY)} switches layouts.`);
  else lines.push("Open Herdr (herdr.dev).");
  if (ids.includes("orch")) lines.push(`The orch layout: ${c.bold(SWITCH_KEY)}, then pick ${c.bold("orch")}.`);
  if (ids.includes("plan")) lines.push(`Plans: ask an agent for a plan; it opens for review.`);
  if (ids.includes("statuses") || ids.some(repos.isRepoPiece)) lines.push("Restart running Claude Code sessions (new hooks).");
  if (ids.includes("memory")) lines.push("Memory: memory workspace add <name> --match <dir> --kb <vault>");
  const [local, orchBin] = repos.programDirs(ctx);
  const missing = [...(ids.some(repos.isRepoPiece) ? [local] : []), ...(ids.includes("orch") ? [orchBin] : [])].filter((d) => !onPath(d, ctx.env));
  if (missing.length) lines.push(`Add to your shell profile: export PATH="${missing.map((d) => tilde(d, ctx.env.HOME)).join(":")}:$PATH"`);
  lines.push(`Check: ${c.bold("npx herdr-kit status")}, ${c.bold("npx herdr-kit doctor")}`);
  lines.push(`Update: ${c.bold("npx herdr-kit@latest update")}`);
  lines.push(`Undo: ${c.bold("npx herdr-kit uninstall")}`);
  if (failed.length) lines.unshift(c.red(`Failed: ${failed.join(", ")} (see the ✗ lines above). Run again to retry.`));
  return lines;
}

async function setup(ctx) {
  const { ui } = ctx;
  ui.header(`herdr-kit ${ctx.version}`, "Herdr, plan review, orchestrator and memory, in one command");
  const old = loadManifest(ctx.stateDir);
  if (old && old.home !== ctx.home) {
    ui.fail(`Stopped: the kit is installed in ${old.home} (state folder ${tilde(ctx.stateDir, ctx.env.HOME)}). Uninstall it there first, or use another --state-dir.`);
    return 1;
  }
  const r = checks(ctx);
  if (!r) return 1;
  const manifest = old ?? newManifest(ctx.version, ctx.home);
  const state = loadStateFor(ctx, old);
  const have = [...new Set([...manifest.pieces, ...Object.keys(state.pieces)])];

  const added = await pickPieces(ctx, r.checks, have);
  if (!added.length && !have.length) { ui.info("Nothing picked; nothing changed."); return 0; }
  // Already installed mod pieces are updated too, when their programs are there.
  const ids = PIECES.map((p) => p.id).filter((id) => added.includes(id) || (manifest.pieces.includes(id) && choosePieces(r.checks, manifest.pieces, have).on.includes(id)));

  const answers = { workFolders: [], takeKeys: [], statusLine: "keep" };
  ctx.ui.section(4, "Questions");
  let asked = false;
  if (ids.includes("core") && !fs.existsSync(path.join(ctx.home, "space-groups.json")) && !ctx.yes) {
    const a = await ctx.ask("  Work folders for the sidebar groups, separated by commas (Enter: none, all spaces go to Other): ");
    answers.workFolders = a.split(",").map((s) => s.trim()).filter(Boolean);
    asked = true;
  }
  if (ids.includes("statuses") && !have.includes("statuses")) { answers.statusLine = await askStatusLine(ctx, r.checks.jq); asked = true; }
  Object.assign(answers, await repoQuestions(ctx, added));
  if (added.some((id) => ["orch", "memory"].includes(id))) asked = true;
  if (!asked || ctx.yes) ui.info(ctx.yes ? "None (--yes: defaults and flags)." : "None.");

  const p = herdr.plan(ctx, ids, manifest);
  const tp = tools.plan(ctx, ids, manifest);
  const cp = claude.plan(ctx, ids);
  p.conflicts.push(...(tp?.conflicts ?? []), ...(cp?.conflicts ?? []));
  if (p.conflicts.length) {
    ui.fail("Stopped, nothing was changed:");
    for (const c of p.conflicts) ui.sub(`${tilde(ctx.home, ctx.env.HOME)}/${c}`);
    ui.sub("Rename or remove it, then run herdr-kit again.");
    return 1;
  }
  const newRepos = added.filter(repos.isRepoPiece);
  const modIds = ids.filter((id) => !repos.isRepoPiece(id) || byId(id).herdr);
  const dryFailures = await describe(ctx, PIECES.map((x) => x.id).filter((id) => modIds.includes(id) || newRepos.includes(id)), p, r.found, tp, cp, answers, newRepos);
  if (ctx.flags.dryRun) {
    ui.line("");
    if (dryFailures) { ui.fail(`Dry run: ${dryFailures} repo dry run${dryFailures === 1 ? "" : "s"} failed; nothing was changed.`); return 1; }
    ui.ok("Dry run: nothing was changed.");
    return 0;
  }
  if (!ctx.yes) {
    for (const k of p.keys.clashes) {
      if (await yesNo(ctx, `Use the kit's ${k.key} (${formatAction(k.action)}) instead of yours?`, false)) answers.takeKeys.push(`${k.section} ${k.key}`);
    }
  }
  if (!(await yesNo(ctx, "Go ahead?", true))) { ui.info("Nothing changed."); return 0; }

  ui.section(6, "Installing");
  const before = r.found.window?.layout ?? null;
  // Repo pieces first: plan review puts its Herdr mod in, and the flat sidebar keeps a block for it.
  const failed = await installRepos(ctx, newRepos, state, answers);
  const okIds = ids.filter((id) => !failed.includes(id));
  const s = ui.spin("Herdr mods, tools and hooks");
  const { res, notes } = installMods(ctx, okIds, manifest, have, p, tp, cp, answers);
  if (res.flat && !res.flat.ok) s.warn("Herdr mods, tools and hooks (the flat sidebar could not be built)");
  else s.done(`Herdr mods, tools and hooks ${ui.c.dim(`(${okIds.filter((id) => !repos.isRepoPiece(id)).join(", ") || "none"})`)}`);
  for (const n of notes) ui.sub(n);
  if (res.flat && !res.flat.ok) {
    ui.fail("The flat sidebar could not be built on this Herdr. Your layout is kept; the other pieces are in.");
    ui.sub(`Herdr: ${res.flat.version}`);
    ui.sub(`Error: ${res.flat.error}`);
    ui.sub(`Please open an issue with these lines: ${ISSUES}`);
  }
  for (const id of okIds) if (!repos.isRepoPiece(id)) st.setPiece(state, id, ctx.version);
  state.herdr = r.found.version;
  st.saveState(ctx.kitDir, state);
  ui.info(`State: ${tilde(st.statePath(ctx.kitDir), ctx.env.HOME)}`);

  const flatThere = manifest.herdr.layouts.includes(FLAT_LAYOUT) && fs.existsSync(path.join(ctx.home, "layouts", `${FLAT_LAYOUT}.json`));
  let flat = false;
  if (flatThere && windowStatus(ctx) && before !== FLAT_LAYOUT && ids.includes("core") && !have.includes("core")) {
    herdrApp(ctx, ["do", "layout.switch", JSON.stringify({ name: FLAT_LAYOUT })]);
    flat = true;
  }
  if (flat) ui.ok(`Herdr now shows the main-flat layout. ${SWITCH_KEY} switches back to your layout.`);
  ui.summary(failed.length ? "Done, with errors" : "Done", nextSteps(ctx, ids, { flat, failed }));
  return failed.length || (res.flat && !res.flat.ok) ? 1 : 0;
}

/** Updates one repo piece; on a failed install or health check the previous version goes back. */
async function updateRepo(ctx, state, id, from, to) {
  const { ui } = ctx;
  const piece = byId(id);
  const kept = state.pieces[id];
  // An update keeps the choice of the install: orch without launchd stays without launchd.
  if (kept?.noLaunchd) ctx = { ...ctx, flags: { ...ctx.flags, noLaunchd: true } };
  st.keepPrevious(ctx.kitDir, id, state.pieces[id], repos.previousFiles(ctx, id));
  const s = ui.spin(`${piece.title}: ${piece.repo} ${from} → ${to}`);
  let r;
  try { r = await repos.runInstall(ctx, id, { ref: to, answers: {} }); } catch (e) { r = { code: 1, out: "", err: e.message }; }
  const checks = r.code === 0 ? await repos.health(ctx, id, kept) : [];
  const bad = r.code !== 0 ? repos.lastLine(r) : checks.filter((c) => !c.ok && !c.soft).map((c) => `${c.label}: ${c.why}`).join("; ");
  if (!bad) {
    const inst = repos.readInstalled(ctx, piece.repo);
    st.setPiece(state, id, to, { ref: inst?.ref ?? to, commit: inst?.commit ?? null, ...(kept?.noLaunchd ? { noLaunchd: true } : {}) });
    s.done(`${piece.title}: ${piece.repo} ${from} → ${to}`);
    return true;
  }
  s.fail(`${piece.title} (${id}): ${to} failed: ${bad}`);
  const back = ui.spin(`${piece.title}: putting ${from} back`);
  st.restorePrevious(ctx.kitDir, id);
  let rb;
  try { rb = await repos.runInstall(ctx, id, { ref: from, answers: {} }); } catch (e) { rb = { code: 1, out: "", err: e.message }; }
  // The kept files go back again: the old install.sh may have written over them.
  st.restorePrevious(ctx.kitDir, id);
  const ok = rb.code === 0 && repos.healthy(await repos.health(ctx, id, kept));
  if (ok) back.warn(`${piece.title} (${id}): back on ${from} (the previous version is in ${tilde(st.prevDir(ctx.kitDir, id), ctx.env.HOME)})`);
  else back.fail(`${piece.title} (${id}): could not put ${from} back: ${rb.code === 0 ? "health check failed" : repos.lastLine(rb)}. Run: npx herdr-kit doctor`);
  return false;
}

/** Copies the kit's mod folders to prev/herdr-mods/ (to put a mod back whose check fails). */
function keepMods(ctx, manifest) {
  const dir = path.join(ctx.kitDir, "prev", "herdr-mods");
  fs.rmSync(dir, { recursive: true, force: true });
  for (const name of manifest.herdr.mods) {
    const from = path.join(ctx.home, "mods", name);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(dir, name), { recursive: true });
  }
  return dir;
}

function restoreMods(ctx, manifest, dir, names) {
  for (const name of names) {
    const kept = path.join(dir, name);
    if (!fs.existsSync(kept)) continue;
    const to = path.join(ctx.home, "mods", name);
    fs.rmSync(to, { recursive: true, force: true });
    fs.cpSync(kept, to, { recursive: true });
    for (const rel of Object.keys(manifest.herdr.files)) {
      if (!rel.startsWith(`mods/${name}/`)) continue;
      const now = hashFile(path.join(ctx.home, rel));
      if (now) manifest.herdr.files[rel] = now; else delete manifest.herdr.files[rel];
    }
  }
}

async function update(ctx) {
  const { ui } = ctx;
  ui.header(`herdr-kit ${ctx.version}: update`, "Only the pieces whose version moved");
  const manifest = loadManifest(ctx.stateDir);
  if (manifest && manifest.home !== ctx.home) { ui.fail(`Stopped: the kit is installed in ${manifest.home}. Use --home ${manifest.home}.`); return 1; }
  const state = loadStateFor(ctx, manifest);
  const installed = PIECES.map((p) => p.id).filter((id) => state.pieces[id]);
  if (!installed.length) { ui.fail(`herdr-kit is not installed here. Run: npx herdr-kit`); return 1; }
  const r = checks(ctx);
  if (!r) return 1;

  ui.section(3, "Versions");
  const herdrMoved = Boolean(state.herdr && state.herdr !== r.found.version);
  const wanted = Object.fromEntries(installed.map((id) => [id, pinned(ctx, id)]));
  const moved = new Map(st.moved(state, wanted).map((m) => [m.id, m]));
  for (const id of installed) {
    const piece = byId(id);
    if (ctx.flags.force && !moved.has(id)) moved.set(id, { id, from: state.pieces[id].version, to: wanted[id] });
    if (!repos.isRepoPiece(id) && herdrMoved && !moved.has(id)) moved.set(id, { id, from: state.pieces[id].version, to: wanted[id], why: `Herdr ${state.herdr} → ${r.found.version}` });
    const m = moved.get(id);
    if (m) ui.info(`${piece.title} (${id}): ${m.from} → ${m.to}${m.why ? ui.c.dim(` (${m.why})`) : ""}`);
    else ui.ok(`${piece.title} (${id}): ${state.pieces[id].version}, up to date`);
  }
  if (!moved.size) { ui.summary("Up to date", [`Nothing to update.`, `Check: ${ui.c.bold("npx herdr-kit status")}`]); return 0; }

  const repoMoves = [...moved.values()].filter((m) => repos.isRepoPiece(m.id));
  const modMoves = [...moved.values()].filter((m) => !repos.isRepoPiece(m.id));
  if (ctx.flags.dryRun) {
    ui.section(4, "What would change (dry run)");
    let dryFailed = 0;
    for (const m of repoMoves) {
      ui.line(`  ${ui.c.bold(byId(m.id).title)} ${ui.c.dim(`(${m.id})`)}`);
      let res;
      try { res = await repos.runInstall(ctx, m.id, { ref: m.to, dryRun: true, answers: {} }); } catch (e) { res = { code: 1, out: "", err: e.message }; }
      for (const l of repos.scriptLines(res)) ui.line(`      ${ui.c.dim("│")} ${l}`);
      if (res.code !== 0) { ui.fail(`dry run failed: ${repos.lastLine(res)}`, 3); dryFailed++; }
    }
    if (modMoves.length) ui.line(`  ${ui.c.bold("Herdr mods")} ${ui.c.dim(`(${modMoves.map((m) => m.id).join(", ")})`)}: new mod files; your own changes stay`);
    ui.line("");
    if (dryFailed) { ui.fail("Dry run: a repo dry run failed; nothing was changed."); return 1; }
    ui.ok("Dry run: nothing was changed.");
    return 0;
  }
  if (!(await yesNo(ctx, "Go ahead?", true))) { ui.info("Nothing changed."); return 0; }

  ui.section(4, "Updating");
  const failed = [];
  for (const id of PIECES.map((p) => p.id)) {
    const m = moved.get(id);
    if (!m || !repos.isRepoPiece(id)) continue;
    const base = (byId(id).requires ?? []).find((b) => failed.includes(b));
    if (base) { ui.fail(`${byId(id).title} (${id}): not updated, because ${byId(base).title} failed`); failed.push(id); continue; }
    if (!(await updateRepo(ctx, state, id, m.from, m.to))) failed.push(id);
    st.saveState(ctx.kitDir, state);
  }
  let flatFail = null;
  if (modMoves.length && manifest) {
    const ids = installed.filter((id) => manifest.pieces.includes(id));
    const { on, off } = choosePieces(r.checks, ids, ids);
    for (const o of off) ui.warn(`${byId(o.id).title} is not updated: ${o.why}`);
    const p = herdr.plan(ctx, on, manifest);
    const tp = tools.plan(ctx, on, manifest);
    const cp = claude.plan(ctx, on);
    p.conflicts.push(...(tp?.conflicts ?? []), ...(cp?.conflicts ?? []));
    if (p.conflicts.length) {
      ui.fail("Herdr mods: not updated, because of these files:");
      for (const c of p.conflicts) ui.sub(c);
      failed.push(...modMoves.map((m) => m.id));
    } else {
      const before = r.found.window?.layout ?? null;
      const kept = keepMods(ctx, manifest);
      const s = ui.spin("Herdr mods, tools and hooks");
      const { res, notes } = installMods(ctx, on, manifest, manifest.pieces, p, tp, cp, { statusLine: "keep" });
      if (res.failedMods.length) {
        restoreMods(ctx, manifest, kept, res.failedMods);
        saveManifest(ctx.stateDir, manifest);
        const names = res.failedMods.join(", ");
        s.fail(`Herdr mods: herdr-app check failed for ${names}; the previous version of ${names} is back`);
        failed.push(...on.filter((id) => (byId(id).herdr?.mods ?? []).some((n) => res.failedMods.includes(n))));
      } else s.done(`Herdr mods, tools and hooks ${ui.c.dim(`(${on.join(", ")})`)}`);
      for (const n of notes) ui.sub(n);
      if (res.flat && !res.flat.ok) { flatFail = res.flat; ui.fail(`The flat sidebar was not rebuilt: ${res.flat.error}`); }
      // The rebuild shows main-flat; go back to what the window showed before.
      if (before && res.flat?.ok && before !== FLAT_LAYOUT) herdrApp(ctx, ["do", "layout.switch", JSON.stringify({ name: before })]);
      for (const id of on) if (!failed.includes(id)) st.setPiece(state, id, ctx.version);
    }
  }
  state.herdr = r.found.version;
  st.saveState(ctx.kitDir, state);
  ui.summary(failed.length ? "Updated, with errors" : "Updated", [
    ...(failed.length ? [ui.c.red(`Not updated: ${[...new Set(failed)].join(", ")} (see the ✗ lines above)`)] : []),
    "Restart running Claude Code sessions to load new hooks.",
    `Check: ${ui.c.bold("npx herdr-kit doctor")}`,
  ]);
  return failed.length || flatFail ? 1 : 0;
}

function status(ctx) {
  const { ui } = ctx;
  ui.header(`herdr-kit ${ctx.version}: status`);
  const manifest = loadManifest(ctx.stateDir);
  const state = loadStateFor(ctx, manifest);
  const kitLatest = ctx.latest.kit();
  const rows = PIECES.map((p) => {
    const installed = state.pieces[p.id]?.version ?? "-";
    const pin = pinned(ctx, p.id);
    const latest = (p.repo ? ctx.latest.repo(p.repo) : kitLatest) ?? "?";
    return { p, installed, pin, latest };
  });
  const w = Math.max(...PIECES.map((p) => p.id.length)) + 2;
  ui.line(ui.c.dim(`  ${"piece".padEnd(w)}${"installed".padEnd(12)}${"pinned".padEnd(10)}${"latest".padEnd(10)}`));
  let behind = false;
  for (const { p, installed, pin, latest } of rows) {
    const newer = latest !== "?" && repos.compareVersions(latest, pin) > 0;
    let mark, note = "";
    if (installed === "-") { mark = ui.c.dim("·"); note = ui.c.dim("not installed"); }
    else if (installed !== pin) { mark = ui.c.yellow("!"); note = ui.c.yellow("run: npx herdr-kit update"); behind = true; }
    else if (newer) { mark = ui.c.cyan("↑"); note = ui.c.cyan(p.repo ? "newer tag; herdr-kit pins it in a later release" : "run: npx herdr-kit@latest update"); }
    else mark = ui.c.green("✓");
    ui.line(`${mark} ${p.id.padEnd(w)}${installed.padEnd(12)}${pin.padEnd(10)}${latest.padEnd(10)}${note}`);
  }
  return behind ? 1 : 0;
}

async function doctor(ctx) {
  const { ui } = ctx;
  ui.header(`herdr-kit ${ctx.version}: doctor`);
  const r = checks(ctx);
  if (!r) return 1;
  const m = loadManifest(ctx.stateDir);
  const state = loadStateFor(ctx, m);
  let problems = 0;
  ui.section(3, "Pieces");
  for (const id of PIECES.map((p) => p.id).filter((x) => state.pieces[x] && repos.isRepoPiece(x))) {
    ui.line(`  ${ui.c.bold(byId(id).title)} ${ui.c.dim(`(${id}, ${state.pieces[id].version})`)}`);
    for (const c of await repos.health(ctx, id, state.pieces[id])) {
      if (c.ok) ui.ok(c.label, 2);
      else if (c.soft) ui.warn(`${c.label}: ${c.why}`, 2);
      else { ui.fail(`${c.label}: ${c.why}`, 2); problems++; }
    }
  }
  ui.section(4, "Installed files");
  if (!m) {
    const manifestFile = tilde(path.join(ctx.stateDir, "manifest.json"), ctx.env.HOME);
    // The state says the flat sidebar is installed, and nothing says where its files are.
    if (state.pieces.core) { ui.fail(`The state lists the flat sidebar (core), but there is no ${manifestFile}.`); problems++; }
    else ui.info(`No Herdr mods installed (no ${manifestFile}).`);
    return problems ? 1 : 0;
  }
  if (m.home !== ctx.home) { ui.fail(`The manifest is for ${m.home}, not this home.`); return 1; }
  ui.info(`Version ${m.version}, pieces: ${m.pieces.join(", ")}`);
  const present = m.herdr.mods.filter((n) => fs.existsSync(path.join(ctx.home, "mods", n)));
  if (present.length) ui.ok(`Herdr mods present: ${present.join(", ")}`);
  const t = tools.doctor(ctx, m);
  const list = [...herdr.doctor(ctx, m), ...t.problems, ...claude.doctor(ctx, m)];
  for (const p of list) ui.fail(p);
  for (const w of t.warnings) ui.warn(w);
  problems += list.length;
  if (!list.length) ui.ok("All files are as the kit put them.");
  ui.line("");
  if (problems) ui.fail(`${problems} problem${problems === 1 ? "" : "s"}.`);
  else ui.ok("Healthy.");
  return problems ? 1 : 0;
}

async function uninstall(ctx) {
  const { ui } = ctx;
  ui.header(`herdr-kit ${ctx.version}: uninstall`);
  const m = loadManifest(ctx.stateDir);
  const state = loadStateFor(ctx, m);
  const repoIds = PIECES.map((p) => p.id).filter((id) => state.pieces[id] && repos.isRepoPiece(id)).reverse();
  if (!m && !repoIds.length) { ui.info(`Nothing to uninstall: no ${tilde(path.join(ctx.stateDir, "manifest.json"), ctx.env.HOME)}.`); return 0; }
  if (m && m.home !== ctx.home) { ui.fail(`Stopped: the kit is installed in ${m.home}, not ${ctx.home}. Use --home ${m.home}.`); return 1; }
  if (m) ui.info(`This takes out the pieces ${m.pieces.filter((id) => !repos.isRepoPiece(id)).join(", ")} from ${tilde(ctx.home, ctx.env.HOME)} and puts keys.json back.`);
  if (m?.claude) ui.info(`It also takes the Herdr hooks out of ${tilde(m.claude.file, ctx.env.HOME)} (your other hooks stay).`);
  for (const id of repoIds) ui.info(`${byId(id).title}: runs ${byId(id).repo} install.sh --uninstall`);
  if (!ctx.flags.purge) ui.info("The data the mods wrote (data/agent-status, data/prs, ...) stays; --purge deletes it.");
  if (ctx.flags.dryRun) {
    for (const id of repoIds) {
      const r = await repos.runInstall(ctx, id, { ref: state.pieces[id].version, uninstall: true, dryRun: true });
      for (const l of repos.scriptLines(r)) ui.line(`      ${ui.c.dim("│")} ${l}`);
    }
    ui.ok("Dry run: nothing was changed.");
    return 0;
  }
  if (!(await yesNo(ctx, "Go ahead?", false))) { ui.info("Nothing changed."); return 0; }
  let failed = 0;
  for (const id of repoIds) {
    const piece = byId(id);
    const s = ui.spin(`${piece.title}: ${piece.repo} --uninstall`);
    let r;
    try { r = await repos.runInstall(ctx, id, { ref: state.pieces[id].version, uninstall: true }); } catch (e) { r = { code: 1, out: "", err: e.message }; }
    if (r.code === 0) { delete state.pieces[id]; s.done(`${piece.title}: removed`); }
    else { failed++; s.fail(`${piece.title}: ${repos.lastLine(r)}`); }
    st.saveState(ctx.kitDir, state);
  }
  if (m) {
    const notes = [...claude.uninstall(ctx, m), ...herdr.uninstall(ctx, m, { purge: ctx.flags.purge }), ...tools.uninstall(ctx, m)];
    for (const n of notes) ui.sub(n);
    removeManifest(ctx.stateDir);
    try { fs.rmdirSync(ctx.stateDir); } catch {} // only when nothing else is in it
    for (const id of m.pieces) if (!repos.isRepoPiece(id)) delete state.pieces[id];
    ui.ok(`Herdr shows the main layout${notes.length ? "; see the lines above for what was kept" : ""}.`);
  }
  if (!Object.keys(state.pieces).length) {
    fs.rmSync(st.statePath(ctx.kitDir), { force: true });
    fs.rmSync(path.join(ctx.kitDir, "prev"), { recursive: true, force: true });
    try { fs.rmdirSync(ctx.kitDir); } catch {}
  } else st.saveState(ctx.kitDir, state);
  ui.line(failed ? "" : "Done.");
  return failed ? 1 : 0;
}

const isMain = (() => {
  try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
    process.stderr.write(`herdr-kit: ${e.stack ?? e}\n`);
    process.exitCode = 1;
  });
}
