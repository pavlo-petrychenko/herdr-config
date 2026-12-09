// ~/.herdr-kit/: what the kit installed, at which version, and the previous versions it keeps.
//
//   state.json  { version: 1, herdr: "<Herdr version>", pieces: { <id>: { version, at, ref?, commit? } } }
//   prev/<id>/  the previous version of a piece while (and after) it is updated:
//               record.json (its state entry and its .installed), orch.db for orch
//
// The kit folder comes from env.HOME, never from os.homedir(), so a test's throwaway HOME holds it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readJson, writeJson } from "./util.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

/** --kit-dir, else $HERDR_KIT_DIR, else $HOME/.herdr-kit. */
export function resolveKitDir(flag, env) {
  const dir = flag ?? env.HERDR_KIT_DIR?.trim() ?? null;
  if (dir) return path.resolve(dir);
  if (!env.HOME) throw new Error("HOME is not set");
  return path.join(env.HOME, ".herdr-kit");
}

/** The pinned repo tags: $HERDR_KIT_STACK_FILE, else kit/stack.json in this package. */
export function loadStack(env = {}) {
  const file = env.HERDR_KIT_STACK_FILE?.trim() || path.join(here, "stack.json");
  const s = readJson(file, null);
  if (!s?.repos) throw new Error(`no repo versions in ${file}`);
  return s.repos;
}

export const statePath = (kitDir) => path.join(kitDir, "state.json");

export function loadState(kitDir) {
  const s = readJson(statePath(kitDir), null);
  return s && typeof s === "object" && s.pieces ? s : { version: 1, herdr: null, pieces: {} };
}

export function saveState(kitDir, s) {
  writeJson(statePath(kitDir), s);
}

/** Marks a piece installed at a version. */
export function setPiece(s, id, version, extra = {}) {
  s.pieces[id] = { version, at: new Date().toISOString(), ...extra };
}

export const prevDir = (kitDir, id) => path.join(kitDir, "prev", id);

/** Keeps the state entry of a piece (and its files: [{ from, name }]) in prev/<id>/. */
export function keepPrevious(kitDir, id, entry, files = []) {
  const dir = prevDir(kitDir, id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const kept = [];
  for (const f of files) {
    if (!fs.existsSync(f.from)) continue;
    fs.cpSync(f.from, path.join(dir, f.name), { recursive: true });
    kept.push(f);
  }
  writeJson(path.join(dir, "record.json"), { entry, files: kept });
  return dir;
}

/** Puts the kept files back. Returns the kept state entry, or null when nothing was kept. */
export function restorePrevious(kitDir, id) {
  const dir = prevDir(kitDir, id);
  const rec = readJson(path.join(dir, "record.json"), null);
  if (!rec) return null;
  for (const f of rec.files) {
    fs.rmSync(f.from, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(f.from), { recursive: true });
    fs.cpSync(path.join(dir, f.name), f.from, { recursive: true });
  }
  return rec.entry;
}

/** The pieces whose installed version differs from the wanted one: [{ id, from, to }]. */
export function moved(state, wanted) {
  return Object.entries(wanted)
    .filter(([id]) => state.pieces[id])
    .filter(([id, v]) => state.pieces[id].version !== v)
    .map(([id, to]) => ({ id, from: state.pieces[id].version, to }));
}
