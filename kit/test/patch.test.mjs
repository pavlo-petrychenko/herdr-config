// The layout half of spaces-flat-patch.py, on trees shaped like Herdr's `main` layout:
//   fake/main-0.1.20.json  Herdr up to 0.1.20: a spaces and an agents block, a workspace-status bar
//   fake/main-0.1.21.json  Herdr 0.1.21: the sheet-side mod draws the sidebar's lists, a `sheet` row
//                          holds the tab area, no status bar (only an empty work-bottom row)
// They hold only the tree (ids, mods, sizes), not Herdr's files. The mod half of the patch edits Herdr's
// own `spaces` mod by exact text swaps, so it only runs against a real Herdr (see RECIPE.md).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { trimLayout } from "../layout.mjs";
import { readJson, run, which } from "../util.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PATCH = path.join(here, "..", "..", "spaces-flat-patch.py");
const skip = which("python3") ? false : "python3 is not installed";

/** Runs the patch on a copy of a fixture. Returns { code, err, layout } (layout: the patched tree). */
function patch(fixture, { wrap = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-kit-patch-"));
  const file = path.join(dir, "main-flat.json");
  const tree = readJson(path.join(here, "fake", fixture));
  fs.writeFileSync(file, JSON.stringify(wrap ? { root: tree } : tree));
  const r = run("python3", [PATCH, "--layout", file]);
  const layout = readJson(file);
  fs.rmSync(dir, { recursive: true, force: true });
  return { code: r.code, err: r.err, layout: wrap ? layout.root : layout };
}

const all = (n) => [n, ...(n.children ?? []).flatMap(all)];
const get = (root, id) => all(root).find((n) => n.id === id);
const kids = (root, id) => get(root, id).children.map((k) => k.id);
const mods = (root) => all(root).map((n) => n.content?.mod).filter(Boolean);

function assertWholeTree(root) {
  const ids = all(root).map((n) => n.id);
  assert.equal(new Set(ids).size, ids.length, `every node id is unique: ${ids}`);
  // The blocks the kit's other mods look up.
  for (const id of ["spaces", "queue", "viewbar", "main", "main-stack", "plan", "side", "side-stack", "side-view", "side-prs", "panel", "status", "usage", "keys"]) {
    assert.ok(get(root, id), `node ${id} exists`);
  }
  assert.deepEqual(get(root, "main-stack").children.map((k) => k.id), ["main", "plan"]);
  assert.equal(get(root, "main-stack").active, "main");
  assert.deepEqual(get(root, "side-stack").children.map((k) => k.id), ["side-view", "side-prs"]);
  assert.deepEqual(get(root, "spaces").content, { mod: "spaces-flat" });
  assert.equal(get(root, "queue").content.mod, "agent-queue");
  assert.deepEqual(get(root, "usage").content.props.role, "bar");
  assert.deepEqual(get(root, "keys").content, { mod: "viewbar", props: { role: "keys-button" } });
  assert.deepEqual(get(root, "keys").size, { px: 44 });
  assert.ok(!mods(root).includes("agents"), "no Agents list");
  assert.ok(!mods(root).includes("workspace-status"), "no shipped status bar");
}

test("Herdr 0.1.21: spaces-flat and the queue in the sidebar, the view bar in the sheet, a usage bar under it", { skip }, () => {
  const { code, err, layout: root } = patch("main-0.1.21.json");
  assert.equal(code, 0, err);
  assertWholeTree(root);

  // The sidebar keeps Herdr's own top and footer; the Agents list is replaced by the queue under the spaces.
  assert.deepEqual(kids(root, "sidebar"), ["sidebar-top", "sidebar-lists", "sidebar-footer"]);
  assert.deepEqual(kids(root, "sidebar-lists"), ["spaces", "queue"]);
  assert.equal(get(root, "sidebar-top").content.mod, "sheet-side");
  assert.equal(get(root, "sidebar-footer").content.mod, "sheet-side");
  assert.deepEqual(get(root, "queue").size, { weight: 1 });
  assert.equal(get(root, "queue").min, 90);
  assert.equal(get(root, "sidebar-lists").resizable, true);
  assert.ok(!all(root).some((n) => n.content?.mod === "sheet-side" && n.content.props?.part === "spaces"));
  assert.ok(!all(root).some((n) => n.content?.mod === "sheet-side" && n.content.props?.part === "agents"));

  // The view bar is the first row of the sheet: the tab bar's feet meet the sheet, nothing sits between.
  assert.deepEqual(kids(root, "work"), ["tabs", "work-body", "status"]);
  assert.deepEqual(kids(root, "sheet"), ["main-col", "side", "panel"]);
  assert.deepEqual(kids(root, "main-col"), ["viewbar", "main-stack"]);
  assert.deepEqual(get(root, "viewbar").content, { mod: "viewbar", props: { role: "bar" } });
  assert.deepEqual(get(root, "viewbar").size, { px: 36 });
  // The sheet has the corners: the plan has no card of its own, and the second view is flush.
  assert.deepEqual(get(root, "plan"), { id: "plan", type: "block", content: { mod: "plan-review" }, background: "background" });
  assert.deepEqual(get(root, "side-view").content.props, { role: "side", flush: true });
  assert.deepEqual(get(root, "side-prs").content, { mod: "prs", props: { flush: true } });
  assert.equal(get(root, "side").hidden, true);

  // The usage bar takes the empty row under the sheet, as tall as the sidebar's footer, without the
  // machine and the branch (the footer and the pane header show them).
  const status = get(root, "status");
  assert.equal(status.type, "row");
  assert.equal(status.resizable, false);
  assert.deepEqual(status.size, get(root, "sidebar-footer").size);
  assert.deepEqual(status.children.map((k) => k.id), ["usage", "keys"]);
  assert.deepEqual(get(root, "usage").content, { mod: "agent-usage", props: { role: "bar", compact: true } });
  assert.ok(!get(root, "work-bottom"));
});

test("Herdr up to 0.1.20: the same blocks, the view bar under the tabs, the shipped status bar becomes the usage bar", { skip }, () => {
  const { code, err, layout: root } = patch("main-0.1.20.json");
  assert.equal(code, 0, err);
  assertWholeTree(root);
  assert.deepEqual(kids(root, "sidebar-lists"), ["spaces", "queue"]);
  assert.equal(get(root, "queue").min, 90, "the queue keeps the Agents list's minimum");
  assert.deepEqual(kids(root, "work"), ["tabs", "viewbar", "work-body", "status"]);
  assert.deepEqual(kids(root, "work-body"), ["main-stack", "side", "panel"]);
  // No sheet: the plan is a card, the second view draws its own, the bar keeps the machine.
  assert.equal(get(root, "plan").radius, 10);
  assert.deepEqual(get(root, "plan").border, { width: 1, color: "border" });
  assert.deepEqual(get(root, "side-view").content.props, { role: "side" });
  assert.deepEqual(get(root, "side-prs").content, { mod: "prs" });
  assert.deepEqual(get(root, "usage").content, { mod: "agent-usage", props: { role: "bar" } });
  assert.deepEqual(get(root, "status").size, { px: 28 });
  assert.deepEqual(get(root, "status").children.map((k) => k.id), ["usage", "keys"]);
});

test("a layout with a root wrapper is patched too", { skip }, () => {
  const { code, err, layout: root } = patch("main-0.1.20.json", { wrap: true });
  assert.equal(code, 0, err);
  assertWholeTree(root);
});

test("a layout without a spaces list, or without a tab area, stops with a message and changes nothing", { skip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-kit-patch-"));
  const file = path.join(dir, "main-flat.json");
  const odd = { id: "root", type: "row", children: [{ id: "a", type: "block", content: { mod: "somebody-elses" } }] };
  fs.writeFileSync(file, JSON.stringify(odd));
  const noSpaces = run("python3", [PATCH, "--layout", file]);
  assert.equal(noSpaces.code, 1);
  assert.match(noSpaces.err, /main-flat: no spaces list found/);
  assert.deepEqual(readJson(file), odd);

  const noTabs = readJson(path.join(here, "fake", "main-0.1.20.json"));
  const body = get(noTabs, "work-body");
  body.children = body.children.filter((k) => k.id !== "main");
  fs.writeFileSync(file, JSON.stringify(noTabs));
  const r = run("python3", [PATCH, "--layout", file]);
  assert.equal(r.code, 1);
  assert.match(r.err, /main-flat: no tab area in a row found/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("trimLayout on the 0.1.21 layout takes out the bar, the second view and the hotkeys button", { skip }, () => {
  const { layout } = patch("main-0.1.21.json");
  const root = trimLayout(layout, { viewbar: false, prs: false, plan: false });
  assert.ok(!get(root, "viewbar") && !get(root, "side") && !get(root, "main-stack") && !get(root, "keys"));
  // The tab area is back in the sheet, the usage bar alone is the status bar.
  assert.ok(kids(root, "main-col").includes("main"));
  assert.deepEqual(get(root, "status").content, { mod: "agent-usage", props: { role: "bar", compact: true } });
  assert.equal(get(root, "status").type, "block");

  const part = trimLayout(patch("main-0.1.21.json").layout, { viewbar: true, prs: false, plan: false });
  assert.ok(get(part, "viewbar") && !get(part, "side-prs") && !get(part, "plan"));
});
