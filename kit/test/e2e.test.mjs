// End to end: the real `herdr-kit` command in a child process, in a real terminal (`script`), with
// `env -i`, a throwaway HOME, a fake Herdr home and a PATH whose `claude` is a stub.
//   --dry-run, then the real install (orch without launchd), doctor, status, update, uninstall.
//
// The repo pieces use the contract stubs in fake/stack/. HERDR_KIT_E2E_REAL=cc-memory,claude-config
// (a list of repos) clones those sibling worktrees (~/Documents/personal/<repo>-kit, branch kit-public)
// into the throwaway folder and runs their real install.sh instead; the clone keeps the worktree
// untouched.
//
// HERDR_KIT_TRANSCRIPTS=<dir> saves each run's terminal output there: <name>.txt (plain) and
// <name>.ansi (with colors). Paths are written as ~ and <herdr-kit>.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FAKE_PATCH, assertThrowaway, readJson, snapshot, srcEnv, world } from "./helpers.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(here, "..", "..");
const CLI = path.join(PKG, "kit", "cli.mjs");
const SCRIPT = "/usr/bin/script";
const REAL = (process.env.HERDR_KIT_E2E_REAL ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const OUT = process.env.HERDR_KIT_TRANSCRIPTS?.trim() || null;

/** Real tools the real sibling scripts need, linked one by one (never a whole folder, so no real `claude`). */
const REAL_TOOLS = ["git", "bun", "jq", "node", "npm", "curl", "shasum", "envsubst"];

function realWorld() {
  const w = world();
  const src = {};
  for (const repo of REAL) {
    const from = path.join(os.userInfo().homedir, "Documents", "personal", `${repo}-kit`);
    const to = path.join(w.root, "src", repo);
    const r = spawnSync("git", ["clone", "-q", "--branch", "kit-public", from, to], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    src[repo] = to;
  }
  if (REAL.length) {
    for (const t of REAL_TOOLS) {
      const p = spawnSync("/usr/bin/which", [t], { encoding: "utf8" }).stdout.trim();
      if (!p) continue;
      fs.rmSync(path.join(w.bin, t), { force: true }); // the harness's do-nothing shim
      fs.symlinkSync(p, path.join(w.bin, t));
    }
    for (const d of ["/usr/bin", "/bin"]) assert.ok(!fs.existsSync(path.join(d, "claude")), `${d}/claude would be the real Claude Code`);
    Object.assign(w.env, srcEnv(src), { PATH: `${w.bin}:/usr/bin:/bin` });
  }
  return w;
}

const clean = (w, s) => s
  .split(w.root).join("~")
  .split(PKG).join("<herdr-kit>")
  .split(os.userInfo().homedir).join("<home>");

/** The text a person sees: colors removed, and of each \r-rewritten line only its last state. */
export function plain(s) {
  return s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split(/\r?\n/).map((l) => l.split("\r").filter(Boolean).at(-1) ?? "").join("\n");
}

/** Runs herdr-kit in a terminal. Returns { code, raw, text }. */
function run(w, name, args, extraEnv = {}) {
  const env = { ...w.env, TERM: "xterm-256color", HERDR_KIT_PATCH_SCRIPT: FAKE_PATCH, ...extraEnv };
  assertThrowaway(env);
  const dirs = ["--home", w.home, "--state-dir", w.state, "--bin-dir", w.links, "--claude-dir", w.claude];
  const envArgs = Object.entries(env).map(([k, v]) => `${k}=${v}`);
  const r = spawnSync("/usr/bin/env", ["-i", ...envArgs, SCRIPT, "-q", "/dev/null", process.execPath, CLI, ...args, ...dirs], {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10 * 60 * 1000,
  });
  // `script` echoes the end of its (empty) input first: ^D and two backspaces.
  const raw = clean(w, (r.stdout ?? "").replace(/^\^D\x08\x08/, ""));
  const text = plain(raw);
  if (OUT) {
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, `${name}.ansi`), raw);
    fs.writeFileSync(path.join(OUT, `${name}.txt`), `$ npx herdr-kit ${args.join(" ")}\n${text.trimEnd()}\n`);
  }
  return { code: r.status, raw, text };
}

const skip = !fs.existsSync(SCRIPT) && "needs /usr/bin/script";

test("e2e: dry run, install, doctor, status, update and uninstall in a real terminal", { skip, timeout: 15 * 60 * 1000 }, () => {
  const w = realWorld();
  const flags = ["--yes", "--no-launchd", "--name", "Ann"];

  const before = snapshot(w.root);
  const dry = run(w, "1-dry-run", [...flags, "--dry-run"]);
  assert.equal(dry.code, 0, dry.text);
  assert.match(dry.raw, /\x1b\[32m✓/, "colors on a terminal");
  assert.match(dry.text, /What would change \(dry run\)/);
  assert.match(dry.text, /Dry run: nothing was changed/);
  const after = snapshot(w.root);
  // A real cc-memory dry run builds in its clone (src/) and fills bun's package cache; neither is config.
  for (const f of Object.keys(after)) if (f.startsWith("fake/") || f === ".stub-calls.log" || f.startsWith("src/") || f.startsWith(".bun/install/cache/")) delete after[f];
  for (const f of Object.keys(before)) if (f.startsWith("fake/") || f.startsWith("src/")) delete before[f];
  assert.deepEqual(after, before, "the dry run wrote nothing");

  const setup = run(w, "2-install", flags);
  assert.equal(setup.code, 0, setup.text);
  for (const t of ["Plan review: agent-plan-review v0.1.0", "Orchestrator: orch v0.1.0", "Memory: cc-memory v0.1.0", "Herdr mods, tools and hooks", "╭─ Done"]) assert.ok(setup.text.includes(t), t);
  const state = readJson(path.join(w.root, ".herdr-kit", "state.json"));
  assert.deepEqual(Object.keys(state.pieces).sort(), ["core", "file-viewer", "memory", "orch", "plan", "prs", "repo-worktree", "statuses", "viewbar"]);
  if (!REAL.includes("orch")) assert.equal(readJson(path.join(w.root, ".local/share/orch/args.json")).launchd, false);

  // The optional piece, picked by name.
  const opt = run(w, "2b-claude-config", ["--yes", "--pieces", "claude-config"]);
  assert.equal(opt.code, 0, opt.text);
  assert.match(opt.text, /✓ Owner's Claude config: claude-config v0.1.0/);

  const noColor = run(w, "3-doctor", ["doctor"], { NO_COLOR: "1" });
  assert.equal(noColor.code, 0, noColor.text);
  assert.ok(!/\x1b\[3\dm/.test(noColor.raw), "NO_COLOR: no colors");
  assert.match(noColor.text, /orchd not checked: installed with --no-launchd/);

  const status = run(w, "4-status", ["status"]);
  assert.equal(status.code, 0, status.text);
  assert.match(status.text, /✓ orch +v0.1.0 +v0.1.0/);

  // A new herdr-kit release pins orch v0.2.0; the next one pins a broken v0.3.0.
  const stackFile = (name, orch) => {
    const f = path.join(w.root, `stack-${name}.json`);
    fs.writeFileSync(f, JSON.stringify({ repos: { "agent-plan-review": "v0.1.0", orch, "cc-memory": "v0.1.0", "claude-config": "v0.1.0" } }));
    return f;
  };
  const next = stackFile("next", "v0.2.0");
  if (!REAL.includes("orch")) {
    const up = run(w, "5-update", ["update", "--yes"], { HERDR_KIT_STACK_FILE: next });
    assert.equal(up.code, 0, up.text);
    assert.match(up.text, /Orchestrator: orch v0.1.0 → v0.2.0/);

    const back = run(w, "6-update-rollback", ["update", "--yes"], { HERDR_KIT_STACK_FILE: stackFile("bad", "v0.3.0"), STUB_BAD_REFS: "orch@v0.3.0" });
    assert.equal(back.code, 1, back.text);
    assert.match(back.text, /Orchestrator \(orch\): back on v0.2.0/);
  }

  const un = run(w, "7-uninstall", ["uninstall", "--yes"], { HERDR_KIT_STACK_FILE: next });
  assert.equal(un.code, 0, un.text);
  assert.ok(!fs.existsSync(path.join(w.root, ".herdr-kit")));
  assert.deepEqual(fs.readdirSync(path.join(w.home, "mods")), ["spaces"]);
});
