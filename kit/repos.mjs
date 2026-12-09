// The repo pieces: plan (agent-plan-review), orch, memory (cc-memory), claude-config.
// Each repo has an install.sh that follows the stack contract:
//   install.sh --yes --ref <tag> [--dry-run] [--uninstall] [piece flags]
// and writes ~/.local/share/<repo>/.installed ({ "ref", "commit" }).
//
// Where the script comes from:
//   default        https://raw.githubusercontent.com/pavlo-petrychenko/<repo>/<tag>/install.sh, downloaded
//                  to a temporary folder and run from there (the script then clones the repo at the tag)
//   HERDR_KIT_SRC_<REPO>=<checkout>   that checkout's install.sh (local testing; <REPO>: upper case, - is _)
//   HERDR_KIT_RAW_BASE=<url>          another base for the download (a fork, a mirror)
//
// health() is the doctor check of a piece; update rolls a piece back when it fails.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { byId } from "./pieces.mjs";
import { readJson, run, which } from "./util.mjs";

export const RAW_BASE = "https://raw.githubusercontent.com/pavlo-petrychenko";
export const GITHUB = "https://github.com/pavlo-petrychenko";
export const PLAN_PORT = 4620;

export const repoOf = (id) => byId(id)?.repo ?? null;
export const isRepoPiece = (id) => Boolean(repoOf(id));
export const srcVar = (repo) => `HERDR_KIT_SRC_${repo.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;

/**
 * Refuses to run when the kit's tests would reach the real home. HERDR_KIT_TEST=1 is set by the
 * test harness; the real home comes from the user database, not from $HOME.
 */
export function guardHome(env) {
  if (env.HERDR_KIT_TEST !== "1") return;
  const real = os.userInfo().homedir;
  if (!env.HOME || path.resolve(env.HOME) === path.resolve(real)) {
    throw new Error(`test run with HOME=${env.HOME ?? "(unset)"}: the kit's tests must use a throwaway HOME`);
  }
}

/** Where a repo's install.sh comes from: { kind: "local", script } or { kind: "remote", url }. */
export function sourceOf(env, repo, ref) {
  const local = env[srcVar(repo)]?.trim();
  if (local) return { kind: "local", script: path.join(local, "install.sh"), dir: local };
  const base = (env.HERDR_KIT_RAW_BASE?.trim() || RAW_BASE).replace(/\/+$/, "");
  return { kind: "remote", url: `${base}/${repo}/${ref}/install.sh` };
}

export const describeSource = (src) => (src.kind === "local" ? `local checkout ${src.dir}` : src.url);

/** The env a repo's install.sh runs with: the kit's env, Herdr's home, and the piece's secrets. */
function scriptEnv(ctx, id, answers) {
  const env = { ...ctx.env, HERDR_APP_HOME: ctx.home };
  // claude-config reads CLAUDE_CONFIG_DIR as its own clone folder; Claude Code's variable must not reach it.
  if (id === "claude-config") delete env.CLAUDE_CONFIG_DIR;
  return env;
}

/** The piece flags for a repo's install.sh. answers: what the wizard asked (or the CLI flags). */
export function pieceFlags(ctx, id, answers = {}) {
  if (id === "orch") {
    // orch's install.sh takes the bot token only as a flag. The kit never prints it (see describe).
    return [
      ...(answers.name ? ["--name", answers.name] : []),
      ...(answers.telegramChat && answers.telegramToken ? ["--telegram-token", answers.telegramToken, "--telegram-chat-id", answers.telegramChat] : []),
      ...(ctx.flags?.noLaunchd ? ["--no-launchd"] : []),
      // A local checkout is code under test: orch builds it instead of downloading the release binary.
      ...(ctx.env?.[srcVar("orch")]?.trim() ? ["--from-source"] : []),
    ];
  }
  if (id === "memory" && answers.workspace && answers.code && answers.vault) {
    return ["--workspace", answers.workspace, "--match", answers.code, "--kb", answers.vault];
  }
  return [];
}

/** The full argument list for install.sh. */
export function scriptArgs(ctx, id, { ref, dryRun = false, uninstall = false, answers } = {}) {
  if (uninstall) return ["--yes", ...(dryRun ? ["--dry-run"] : []), "--uninstall"];
  return ["--yes", "--ref", ref, ...(dryRun ? ["--dry-run"] : []), ...pieceFlags(ctx, id, answers)];
}

/** Downloads a script into a new temporary folder. Returns its path. */
async function download(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`download ${url}: HTTP ${res.status}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-kit-"));
  const file = path.join(dir, "install.sh");
  fs.writeFileSync(file, await res.text(), { mode: 0o755 });
  return file;
}

/** Runs a program without blocking (a spinner can turn). Resolves { code, out, err }. */
export function runAsync(cmd, args, { env, timeout = 15 * 60 * 1000, cwd } = {}) {
  return new Promise((resolve) => {
    let out = "", err = "";
    const child = spawn(cmd, args, { env, cwd, stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => child.kill("SIGTERM"), timeout);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: 127, out, err: err + String(e.message ?? e) }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? 1, out, err }); });
  });
}

/**
 * Runs a repo piece's install.sh. opts: { ref, dryRun, uninstall, answers }.
 * Resolves { code, out, err, source }. Never throws for a failed script; throws for a failed download.
 */
export async function runInstall(ctx, id, opts) {
  guardHome(ctx.env);
  const repo = repoOf(id);
  const src = sourceOf(ctx.env, repo, opts.ref);
  let script = src.script;
  let tmp = null;
  if (src.kind === "remote") { script = await download(src.url); tmp = path.dirname(script); }
  else if (!fs.existsSync(script)) return { code: 1, out: "", err: `no install.sh in ${src.dir}`, source: src };
  try {
    const r = await runAsync("bash", [script, ...scriptArgs(ctx, id, opts)], { env: scriptEnv(ctx, id, opts.answers) });
    return { ...r, source: src };
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** The last meaningful line of a script's output (for a one-line error). */
export function lastLine(r) {
  const lines = `${r.err}\n${r.out}`.split("\n").map((l) => l.replace(/\x1b\[[0-9;]*m/g, "").trim()).filter(Boolean);
  const bad = lines.filter((l) => l.startsWith("✗"));
  return (bad.at(-1) ?? lines.at(-1) ?? `exit code ${r.code}`).replace(/^✗\s*/, "");
}

/** The lines a script printed, colors removed (for --dry-run previews). */
export const scriptLines = (r) => `${r.out}`.split("\n").map((l) => l.replace(/\x1b\[[0-9;]*m/g, "").trimEnd()).filter((l) => l.trim());

const homeOf = (ctx) => ctx.env.HOME;
export const installedFile = (ctx, repo) => path.join(homeOf(ctx), ".local", "share", repo, ".installed");
/** { ref, commit } that the repo's install.sh recorded, or null. */
export const readInstalled = (ctx, repo) => readJson(installedFile(ctx, repo), null);

/** Where the repo pieces put their programs: ~/.local/bin, and orch's own ~/.orch/bin. */
export const programDirs = (ctx) => [path.join(homeOf(ctx), ".local", "bin"), path.join(homeOf(ctx), ".orch", "bin")];

/** The env health checks run with: the program folders first on PATH. */
function checkEnv(ctx) {
  return { ...ctx.env, PATH: [...programDirs(ctx), ctx.env.PATH ?? ""].filter(Boolean).join(path.delimiter) };
}

/** Whether Claude Code knows an MCP server (user scope): ~/.claude.json, else `claude mcp get`. */
export function mcpRegistered(ctx, name) {
  const cj = readJson(path.join(homeOf(ctx), ".claude.json"), null);
  if (cj?.mcpServers?.[name]) return true;
  const env = checkEnv(ctx);
  if (!which("claude", env)) return false;
  return run("claude", ["mcp", "get", name], { env, timeout: 20000 }).code === 0;
}

async function reachable(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) });
    return true;
  } catch { return false; }
}

/** The files to keep in prev/<id>/ before a piece is updated. */
export function previousFiles(ctx, id) {
  const repo = repoOf(id);
  const files = [{ from: installedFile(ctx, repo), name: "installed.json" }];
  if (id === "orch") files.push({ from: path.join(homeOf(ctx), ".orch", "orch.db"), name: "orch.db" });
  return files;
}

/**
 * The health checks of a repo piece: [{ ok, label, why? }]. A check with soft: true is a warning,
 * not a failure.
 */
export async function health(ctx, id, entry = null) {
  const repo = repoOf(id);
  const env = checkEnv(ctx);
  const checks = [];
  const add = (ok, label, why, soft = false) => checks.push({ ok, label, why, soft });
  const runs = (bin, args, label) => {
    if (!which(bin, env)) { add(false, label, `${bin} was not found on PATH, in ~/.local/bin or in ~/.orch/bin`); return false; }
    const r = run(bin, args, { env, timeout: 20000 });
    add(r.code === 0, label, r.code === 0 ? undefined : (r.err || r.out).trim().split("\n").at(-1) || `exit code ${r.code}`);
    return r.code === 0;
  };
  const mcp = (name) => {
    if (mcpRegistered(ctx, name)) add(true, `MCP server ${name} registered`);
    else if (!which("claude", env)) add(false, `MCP server ${name} not checked`, "Claude Code (claude) was not found", true);
    else add(false, `MCP server ${name} registered`, "not in ~/.claude.json (run: npx herdr-kit update --force)");
  };
  const inst = readInstalled(ctx, repo);
  add(Boolean(inst), `${repo} recorded its install`, inst ? undefined : `no ${installedFile(ctx, repo)}`);

  if (id === "plan") {
    const ok = runs("agent-plan-review", ["herdr", "status"], "agent-plan-review runs");
    mcp("agent-plan-review");
    const port = Number(ctx.env.AGENT_PLAN_REVIEW_PORT) || PLAN_PORT;
    if (await reachable(port)) add(true, `plan-review server answers on port ${port}`);
    else add(ok, `plan-review server can start (not running now; it starts with the first plan)`, "agent-plan-review does not run", true);
  } else if (id === "orch") {
    runs("orch", ["--version"], "orch runs");
    mcp("orch");
    if (entry?.noLaunchd) add(false, "orchd not checked", "installed with --no-launchd: start orchd yourself (orch ping checks it)", true);
    else runs("orch", ["ping"], "orchd answers orch ping");
  } else if (id === "memory") {
    runs("memory", ["workspace", "ls"], "memory runs");
  }
  return checks;
}

export const healthy = (checks) => checks.every((c) => c.ok || c.soft);

/** The newest v* tag of a repo on GitHub, or null (offline, no tags). */
export function latestTag(env, repo) {
  if (env.HERDR_KIT_OFFLINE === "1") return null;
  const r = run("git", ["ls-remote", "--tags", "--refs", `${GITHUB}/${repo}`, "v*"], { env, timeout: 15000 });
  if (r.code !== 0) return null;
  const tags = r.out.split("\n").map((l) => l.split("refs/tags/")[1]).filter(Boolean);
  return tags.sort(compareVersions).at(-1) ?? null;
}

/** The newest herdr-kit on npm, or null. */
export function latestKit(env) {
  if (env.HERDR_KIT_OFFLINE === "1") return null;
  const r = run("npm", ["view", "herdr-kit", "version"], { env, timeout: 15000 });
  return r.code === 0 ? r.out.trim() || null : null;
}

/** Compares "v1.2.10" and "1.2.9" as versions. */
export function compareVersions(a, b) {
  const p = (v) => String(v).replace(/^v/, "").split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  const x = p(a), y = p(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    if (typeof x[i] === "number" && typeof y[i] === "number") return x[i] - y[i];
    return String(x[i]) < String(y[i]) ? -1 : 1;
  }
  return 0;
}
