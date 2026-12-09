import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { choosePieces } from "../pieces.mjs";
import { kit, world } from "./helpers.mjs";

const all = Object.fromEntries(["window", "node20", "git", "python3", "gh", "claude", "jq", "npm", "bun", "curl"].map((n) => [n, { ok: true }]));

test("a missing program switches off only the pieces that need it, and those built on them", () => {
  const { on, off } = choosePieces({ ...all, python3: { ok: false, why: "Python 3 was not found" } });
  assert.deepEqual(on, ["repo-worktree", "file-viewer", "statuses", "plan", "orch", "memory"]);
  assert.deepEqual(off, [
    { id: "core", why: "Python 3 was not found" },
    { id: "viewbar", why: "needs the Flat sidebar piece (core)" },
    { id: "prs", why: "needs the View bar piece (viewbar)" },
  ]);
});

test("orch needs plan review: without npm both are off; claude-config is optional unless named", () => {
  const { on, off, optional } = choosePieces({ ...all, npm: { ok: false, why: "npm was not found" } });
  assert.ok(!on.includes("plan") && !on.includes("orch"));
  assert.deepEqual(off, [{ id: "plan", why: "npm was not found" }, { id: "orch", why: "needs the Plan review piece (plan)" }]);
  assert.deepEqual(optional, ["claude-config"]);
  assert.deepEqual(choosePieces(all, ["claude-config"]).on, ["claude-config"]);
  assert.deepEqual(choosePieces({ ...all, jq: { ok: false, why: "jq was not found" } }, ["claude-config"]).off, [{ id: "claude-config", why: "jq was not found" }]);
});

test("an installed base piece counts for requires", () => {
  const { on } = choosePieces({ ...all, python3: { ok: false } }, ["viewbar"], ["core"]);
  assert.deepEqual(on, ["viewbar"]);
});

test("setup with python3, gh login and agent-plan-review missing installs the rest and says why", async () => {
  const w = world({ programs: ["git", "gh-logged-out", "bun", "curl"] });
  const r = await kit(w, ["--yes"]);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /Flat sidebar \(core\).*Off: Python 3 was not found/);
  assert.match(r.text, /View bar \(viewbar\).*Off: needs the Flat sidebar piece/);
  assert.match(r.text, /PRs view \(prs\).*Off: gh is not logged in/);
  assert.match(r.text, /Plan review \(plan\).*Off: npm was not found/);
  assert.match(r.text, /Orchestrator \(orch\).*Off: needs the Plan review piece/);
  const mods = fs.readdirSync(path.join(w.home, "mods")).sort();
  assert.deepEqual(mods, ["file-viewer", "repo-worktree", "spaces"]);
  assert.ok(!fs.existsSync(path.join(w.home, "layouts", "main-flat.json")));
});

test("no Herdr window: the flat sidebar is off, the rest goes in", async () => {
  const w = world({ window: false });
  const r = await kit(w, ["--yes"]);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /Flat sidebar \(core\).*Off: no Herdr window is open/);
  assert.match(r.text, /PRs view \(prs\).*Off: needs the View bar piece/);
  assert.ok(fs.existsSync(path.join(w.home, "mods", "repo-worktree")));
  assert.ok(!fs.existsSync(path.join(w.home, "mods", "prs")));
  assert.ok(!fs.existsSync(path.join(w.home, "mods", "spaces-flat")));
});
