// The repo pieces (plan, orch, memory, claude-config): pinned versions, state.json, update,
// rollback, status, doctor, dry run, and the guard that keeps tests off the real home.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { main } from "../cli.mjs";
import { compareVersions, guardHome, scriptArgs, sourceOf } from "../repos.mjs";
import { keepPrevious, loadState, moved, restorePrevious } from "../state.mjs";
import { makeUi } from "../ui.mjs";
import { assertThrowaway, kit, readJson, snapshot, world } from "./helpers.mjs";

const V1 = { "agent-plan-review": "v0.1.0", orch: "v0.1.0", "cc-memory": "v0.1.0", "claude-config": "v0.1.0" };
const V2 = { ...V1, orch: "v0.2.0" };
const stateOf = (w) => readJson(path.join(w.root, ".herdr-kit", "state.json"));
const calls = (w) => { try { return fs.readFileSync(path.join(w.root, ".stub-calls.log"), "utf8").trim().split("\n"); } catch { return []; } };
const db = (w) => path.join(w.root, ".orch", "orch.db");

test("moved: only installed pieces whose version differs", () => {
  const s = { pieces: { orch: { version: "v0.1.0" }, plan: { version: "v0.1.0" }, core: { version: "0.1.0" } } };
  assert.deepEqual(moved(s, { orch: "v0.2.0", plan: "v0.1.0", core: "0.1.0", memory: "v0.1.0" }), [{ id: "orch", from: "v0.1.0", to: "v0.2.0" }]);
});

test("keepPrevious and restorePrevious put a file back byte for byte", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-kit-test-"));
  const f = path.join(dir, "data", "orch.db");
  fs.mkdirSync(path.dirname(f));
  fs.writeFileSync(f, "old");
  keepPrevious(path.join(dir, "kit"), "orch", { version: "v0.1.0" }, [{ from: f, name: "orch.db" }, { from: path.join(dir, "none"), name: "x" }]);
  fs.writeFileSync(f, "new");
  assert.deepEqual(restorePrevious(path.join(dir, "kit"), "orch"), { version: "v0.1.0" });
  assert.equal(fs.readFileSync(f, "utf8"), "old");
  assert.equal(restorePrevious(path.join(dir, "kit"), "memory"), null);
  assert.deepEqual(loadState(path.join(dir, "nothing")), { version: 1, herdr: null, pieces: {} });
});

test("versions compare as numbers, with or without a v", () => {
  assert.ok(compareVersions("v0.10.0", "v0.9.1") > 0);
  assert.equal(compareVersions("1.2.0", "v1.2.0"), 0);
  assert.deepEqual(["v1.0.0", "v0.2.0", "v0.10.0"].sort(compareVersions), ["v0.2.0", "v0.10.0", "v1.0.0"]);
});

test("the script comes from GitHub at the tag, or from HERDR_KIT_SRC_<REPO>", () => {
  assert.deepEqual(sourceOf({}, "cc-memory", "v1.2.0"), { kind: "remote", url: "https://raw.githubusercontent.com/pavlo-petrychenko/cc-memory/v1.2.0/install.sh" });
  assert.equal(sourceOf({ HERDR_KIT_RAW_BASE: "https://example.com/x/" }, "orch", "v1").url, "https://example.com/x/orch/v1/install.sh");
  assert.deepEqual(sourceOf({ HERDR_KIT_SRC_CC_MEMORY: "/src/cc" }, "cc-memory", "v1"), { kind: "local", script: "/src/cc/install.sh", dir: "/src/cc" });
  const ctx = { flags: { noLaunchd: true }, env: {} };
  assert.deepEqual(scriptArgs(ctx, "orch", { ref: "v1", answers: { name: "Ann", telegramChat: "42", telegramToken: "secret" } }),
    ["--yes", "--ref", "v1", "--name", "Ann", "--telegram-token", "secret", "--telegram-chat-id", "42", "--no-launchd"]);
  assert.deepEqual(scriptArgs({ flags: {}, env: { HERDR_KIT_SRC_ORCH: "/src/orch" } }, "orch", { ref: "v1", answers: { telegramChat: "42" } }),
    ["--yes", "--ref", "v1", "--from-source"], "no chat id without a token; a local checkout builds from source");
  assert.deepEqual(scriptArgs(ctx, "memory", { ref: "v1", answers: { workspace: "acme", code: "/c", vault: "/v" } }),
    ["--yes", "--ref", "v1", "--workspace", "acme", "--match", "/c", "--kb", "/v"]);
  assert.deepEqual(scriptArgs(ctx, "orch", { uninstall: true, dryRun: true }), ["--yes", "--dry-run", "--uninstall"]);
});

test("the guard refuses the real home, in the harness and in the kit", async () => {
  const real = os.userInfo().homedir;
  assert.throws(() => assertThrowaway({ HOME: real }), /refusing to run/);
  assert.throws(() => guardHome({ HERDR_KIT_TEST: "1", HOME: real }), /throwaway HOME/);
  assert.doesNotThrow(() => guardHome({ HOME: real })); // a person's own run
  const lines = [];
  const code = await main(["status"], { env: { HERDR_KIT_TEST: "1", HOME: real, PATH: "" }, out: (s) => lines.push(s) });
  assert.equal(code, 2);
  assert.match(lines.join("\n"), /must use a throwaway HOME/);
});

test("colors only on a TTY, and never with NO_COLOR", () => {
  const run = (tty, env) => { const l = []; makeUi({ out: (s) => l.push(s), tty, env }).ok("x"); return l[0]; };
  assert.match(run(true, {}), /\x1b\[32m✓/);
  assert.equal(run(true, { NO_COLOR: "1" }), "  ✓ x");
  assert.equal(run(false, {}), "  ✓ x");
});

test("setup passes orch's name, Telegram bot and chat, and --no-launchd; the token is never printed", async () => {
  const w = world();
  const r = await kit(w, ["--yes", "--pieces", "plan,orch", "--name", "Ann", "--telegram-chat-id", "42", "--no-launchd"], { env: { HERDR_KIT_TELEGRAM_TOKEN: "s3cret" } });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(readJson(path.join(w.root, ".local/share/orch/args.json")), { name: "Ann", chat: "42", token: true, launchd: false });
  assert.ok(!r.text.includes("s3cret"), "the token is not printed");
  assert.match(r.text, /run orch install.sh --yes --ref v0.1.0 --name Ann --telegram-token <token> --telegram-chat-id 42 --no-launchd --from-source/);
  assert.deepEqual(calls(w), ["agent-plan-review --yes --ref v0.1.0", "orch --yes --ref v0.1.0 --name Ann --telegram-token <token> --telegram-chat-id 42 --no-launchd --from-source"]);
  // Without launchd no orchd runs: doctor says so as a warning, and an update keeps --no-launchd.
  const d = await kit(w, ["doctor"]);
  assert.equal(d.code, 0, d.text);
  assert.match(d.text, /! orchd not checked: installed with --no-launchd/);
  const u = await kit(w, ["update", "--yes"], { stack: { ...V1, orch: "v0.2.0" } });
  assert.equal(u.code, 0, u.text);
  assert.equal(calls(w).at(-1), "orch --yes --ref v0.2.0 --no-launchd --from-source");
});

test("memory's first workspace comes from the questions; --pieces claude-config installs the optional piece", async () => {
  const w = world();
  // Pieces: Enter. Workspace, code folder, vault. Go ahead: Enter.
  const r = await kit(w, ["--pieces", "memory"], { answers: ["", "acme", "~/code/acme", "", ""] });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(calls(w), [`cc-memory --yes --ref v0.1.0 --workspace acme --match ${w.root}/code/acme --kb ${w.root}/Documents/acme Vault`]);
  const c = await kit(w, ["--yes", "--pieces", "claude-config"]);
  assert.equal(c.code, 0, c.text);
  assert.equal(stateOf(w).pieces["claude-config"].version, "v0.1.0");
});

test("a failed plan review install skips orch, names both, and exits 1", async () => {
  const w = world();
  const r = await kit(w, ["--yes", "--pieces", "plan,orch"], { env: { STUB_FAIL_INSTALL: "agent-plan-review@v0.1.0" } });
  assert.equal(r.code, 1);
  assert.match(r.text, /✗ Plan review: agent-plan-review v0.1.0 failed: agent-plan-review v0.1.0: the release has no binary/);
  assert.match(r.text, /✗ Orchestrator: skipped, because Plan review failed/);
  assert.match(r.text, /Failed: plan, orch/);
  assert.equal(calls(w).length, 1);
});

test("--dry-run writes nothing and shows each repo's own dry run", async () => {
  const w = world();
  const before = snapshot(w.root);
  const r = await kit(w, ["--yes", "--dry-run"]);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /What would change \(dry run\)/);
  assert.match(r.text, /│ · would clone orch at v0.1.0/);
  assert.match(r.text, /Dry run: nothing was changed/);
  const after = snapshot(w.root);
  for (const f of [".stub-calls.log", "fake/calls.log"]) { delete after[f]; delete before[f]; }
  assert.deepEqual(after, before);
});

test("update runs only the piece whose pinned version moved, and keeps the previous one in prev/", async () => {
  const w = world();
  assert.equal((await kit(w, ["--yes"], { stack: V1 })).code, 0);
  const n = calls(w).length;
  const same = await kit(w, ["update", "--yes"], { stack: V1 });
  assert.equal(same.code, 0, same.text);
  assert.match(same.text, /Nothing to update/);
  assert.equal(calls(w).length, n);

  const r = await kit(w, ["update", "--yes"], { stack: V2 });
  assert.equal(r.code, 0, r.text);
  assert.deepEqual(calls(w).slice(n), ["orch --yes --ref v0.2.0 --from-source"]);
  assert.match(r.text, /✓ Plan review \(plan\): v0.1.0, up to date/);
  assert.match(r.text, /✓ Orchestrator: orch v0.1.0 → v0.2.0/);
  assert.equal(stateOf(w).pieces.orch.version, "v0.2.0");
  assert.equal(stateOf(w).pieces.plan.version, "v0.1.0");
  assert.equal(fs.readFileSync(path.join(w.root, ".herdr-kit/prev/orch/orch.db"), "utf8"), "written by v0.1.0\n");
});

test("a failed health check after an update puts the previous version and orch.db back, naming the piece", async () => {
  const w = world();
  assert.equal((await kit(w, ["--yes"], { stack: V1 })).code, 0);
  const dbBefore = fs.readFileSync(db(w), "utf8");
  const r = await kit(w, ["update", "--yes"], { stack: V2, env: { STUB_BAD_REFS: "orch@v0.2.0" } });
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /✗ Orchestrator \(orch\): v0.2.0 failed: orch runs: orch v0.2.0 is broken/);
  assert.match(r.text, /! Orchestrator \(orch\): back on v0.1.0/);
  assert.match(r.text, /Not updated: orch/);
  assert.equal(stateOf(w).pieces.orch.version, "v0.1.0");
  assert.equal(fs.readFileSync(db(w), "utf8"), dbBefore, "orch.db is the one from before the update");
  assert.equal(readJson(path.join(w.root, ".local/share/orch/.installed")).ref, "v0.1.0");
  assert.equal((await kit(w, ["doctor"])).code, 0);
});

test("a failed install script on update also rolls back", async () => {
  const w = world();
  assert.equal((await kit(w, ["--yes"], { stack: V1 })).code, 0);
  const r = await kit(w, ["update", "--yes"], { stack: { ...V1, "cc-memory": "v0.3.0" }, env: { STUB_FAIL_INSTALL: "cc-memory@v0.3.0" } });
  assert.equal(r.code, 1);
  assert.match(r.text, /✗ Memory \(memory\): v0.3.0 failed: cc-memory v0.3.0: the release has no binary/);
  assert.match(r.text, /back on v0.1.0/);
  assert.equal(stateOf(w).pieces.memory.version, "v0.1.0");
});

test("a mod whose herdr-app check fails after an update goes back to its previous files", async () => {
  const w = world();
  assert.equal((await kit(w, ["--yes"])).code, 0);
  const old = path.join(w.home, "mods", "viewbar", "old.js");
  fs.writeFileSync(old, "// from the version before\n");
  const mf = path.join(w.state, "manifest.json");
  const m = readJson(mf);
  m.herdr.files["mods/viewbar/old.js"] = (await import("../util.mjs")).hashFile(old);
  fs.writeFileSync(mf, JSON.stringify(m));
  fs.writeFileSync(path.join(w.fakeState, "check-fail"), "viewbar");
  const r = await kit(w, ["update", "--yes"], { version: "0.2.0" });
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /herdr-app check failed for viewbar; the previous version of viewbar is back/);
  assert.ok(fs.existsSync(old), "the file the new version removed is back");
  assert.equal(stateOf(w).pieces.viewbar.version, "0.1.0");
  assert.equal(stateOf(w).pieces.core.version, "0.2.0");
});

test("status prints one line per piece: installed, pinned, latest", async () => {
  const w = world();
  assert.equal((await kit(w, ["--yes", "--pieces", "core,plan"], { stack: V1 })).code, 0);
  const latest = { repo: (r) => (r === "agent-plan-review" ? "v0.3.0" : null), kit: () => "0.1.0" };
  const s = await kit(w, ["status"], { stack: V2, latest });
  assert.equal(s.code, 0, s.text);
  const line = (id) => s.text.split("\n").find((l) => l.slice(2).startsWith(`${id} `));
  assert.match(line("core"), /^✓ core +0.1.0 +0.1.0 +0.1.0/);
  assert.match(line("plan"), /^↑ plan +v0.1.0 +v0.1.0 +v0.3.0 +newer tag/);
  assert.match(line("orch"), /^· orch +- +v0.2.0 +\? +not installed/);
  // A pinned version the person does not have yet: status says to update, and exits 1.
  fs.writeFileSync(path.join(w.root, "stack.json"), JSON.stringify({ repos: { ...V1, "agent-plan-review": "v0.2.0" } }));
  const b = await kit(w, ["status"], { env: { HERDR_KIT_STACK_FILE: path.join(w.root, "stack.json") }, latest });
  assert.equal(b.code, 1);
  assert.match(b.text, /! plan +v0.1.0 +v0.2.0 .*run: npx herdr-kit update/);
});

test("doctor runs the health checks: binaries, MCP servers, orch ping, plan-review server", async () => {
  const w = world();
  assert.equal((await kit(w, ["--yes"])).code, 0);
  const d = await kit(w, ["doctor"]);
  assert.equal(d.code, 0, d.text);
  for (const l of ["agent-plan-review runs", "MCP server agent-plan-review registered", "plan-review server can start", "orch runs", "MCP server orch registered", "orchd answers orch ping", "memory runs", "Herdr mods present: "]) {
    assert.ok(d.text.includes(l), l);
  }
  fs.writeFileSync(path.join(w.root, ".orch/bin/orch"), '#!/bin/sh\n[ "$1" = ping ] && { echo "orchd is not running" >&2; exit 1; }\nexit 0\n');
  const bad = await kit(w, ["doctor"]);
  assert.equal(bad.code, 1);
  assert.match(bad.text, /✗ orchd answers orch ping: orchd is not running/);
});

test("--dry-run exits 1 when a pinned tag cannot be downloaded", async () => {
  const w = world();
  // No local checkout for orch: the kit downloads install.sh from a base that refuses.
  const r = await kit(w, ["--yes", "--dry-run", "--pieces", "plan,orch"], { env: { HERDR_KIT_SRC_ORCH: "", HERDR_KIT_RAW_BASE: "http://127.0.0.1:1" } });
  assert.equal(r.code, 1, r.text);
  assert.match(r.text, /✗ orch dry run failed: fetch failed/);
  assert.match(r.text, /Dry run: 1 repo dry run failed/);
});
