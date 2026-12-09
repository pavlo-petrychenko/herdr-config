// The agent queue: the agents in the shown space's group, by what it needs from you (queue.js).
// Groups are the sidebar's (space-groups: Work, Personal, your folders, Other; groups.js is a copy
// of mods/space-groups/groups.js). Agents of other groups that wait for you are only counted.
//   Queue    waits for you, top = next: approve, answer, blocked, review, done; then who
//            waited longest
//   Working  at work, or waiting on CI / a deploy / a job
//   Quiet    nothing asked
// In a layout block it is the sidebar version (under the spaces): click a row to go there.
// As a popup (`mod.open:agent-queue`): ↑↓ choose, Enter or 1–9 go, Esc closes.
// A plan chip on the rows of agents that have a plan (agent-plan-review pointer files in
// <appHome>/data/plan-review/<terminal>.json): click = go to the agent and show its plan.
// What agents declared comes from <appHome>/data/agent-status/<terminal>.json
// (~/.claude/hooks/herdr-status.mjs writes them).
// The sidebar copy also keeps the Mac awake while any agent is in Working (queue.js keepsAwake).

import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, terminals, spaces, panes, shared, setShared, home, theme, run, props, closeOverlay, appHome, exec, readTextFile, watchFolder, layout } from "herdr";
import { buildQueue, since, stamp, parseDeclared, keepsAwake, scope, elsewhere, planChip, hasStack } from "./queue.js";
import { POINTER_DIR, parsePointer, terminalOfFile, touchesPointers, planOfAgent } from "./pointers.js";
import { CONFIG_FILE, SHARED_KEY, parseConfig, parseManual } from "./groups.js";

// Shared by every copy (sidebar, popup) and kept across reloads.
const CHANGED = (globalThis.__agentQueueChanged ??= new Map()); // status change times
const DECLARED = (globalThis.__agentQueueDeclared ??= new Map()); // terminal key → declared status
const RULES = (globalThis.__agentQueueRules ??= { config: { groups: [] } }); // space-groups.json
const PLANS = (globalThis.__agentQueuePlans ??= { map: new Map(), raw: new Map() }); // terminal → plan pointer
const VIEW_KEY = "plan-review.view"; // the stack side last flipped to (the view bar and the plan-review mod read it)
// Go to the agent. While the plan shows, the keyboard goes to the plan, not to the agent's hidden terminal.
function focusAgent(terminal) {
  run("agent.focus", { terminal });
  if (shared(VIEW_KEY) === "plan") run("plan-review.focus");
}
// Go to the agent and show its plan, when this layout has the flip.
function openPlan(terminal) {
  run("agent.focus", { terminal });
  let flip = false;
  try { flip = hasStack(layout()); } catch {}
  if (!flip) return;
  run("layout.select", { stack: "main-stack", child: "plan" });
  setShared(VIEW_KEY, "plan");
  run("plan-review.focus");
}
const everyone = () => buildQueue(agents(), terminals(), stamp(CHANGED, agents()), DECLARED);
// The shown space's group: its sections, and how many wait for you in each other group.
const view = () => {
  const s = scope(agents(), spaces(), panes(), RULES.config, parseManual(shared(SHARED_KEY)));
  const mine = new Set(s.mine.map((a) => a.address));
  const all = everyone();
  const part = (keep) => all.map((x) => ({ ...x, items: x.items.filter((i) => mine.has(i.address) === keep) })).filter((x) => x.items.length);
  return { group: s.group, sections: part(true), others: elsewhere(part(false), s.groupOfSpace) };
};

const DIR = () => `${appHome()}/data/agent-status`;
const DUMP = 'mkdir -p "$1" && cd "$1" && for f in *.json; do [ -e "$f" ] && printf "%s\\t%s\\n" "$f" "$(tr -d "\\n" < "$f")"; done; true';

const ROW = 52; // the popup row: at least this high, taller when its text wraps
const LINE = 17; // line heights in the sidebar rows: title, description
const NOTE = 15;
const POP = 18; // the popup's title line
const LABEL = { approve: "Approve", answer: "Answer", blocked: "Blocked", review: "Review", done: "Done", waiting: "Waiting" };

export default class AgentQueue extends View {
  init(_props, cx) {
    this.at = 0;
    this.rail = false; // the sidebar is folded to a rail (see sidebar())
    this.popup = Boolean(props()?.overlay);
    this.handle = cx.focus_handle();
    if (this.popup) this.handle.focus();
    // The group rules: now, then every 10 s in the sidebar copy (the file is small).
    const readRules = async (cx) => { RULES.config = parseConfig(await readTextFile(`${appHome()}/${CONFIG_FILE}`).catch(() => null), home()); cx.notify(); };
    cx.spawn(readRules);
    if (!this.popup) cx.timer.every(10000, (cx) => { cx.spawn(readRules); });
    // What agents declared: all of it once, then each file as it changes.
    cx.spawn(async (cx) => {
      const r = await exec("/bin/sh", ["-c", DUMP, "sh", DIR()]).catch(() => null);
      DECLARED.clear();
      for (const [k, v] of parseDeclared(r?.stdout)) DECLARED.set(k, v);
      cx.notify();
      for (;;) {
        const changed = await watchFolder(DIR()).catch(() => null);
        if (!changed) { await new Promise((done) => cx.timer.after(10000, done)); continue; }
        for (const path of changed) {
          const name = path.split("/").pop();
          if (!name.endsWith(".json")) continue;
          const text = await readTextFile(path).catch(() => null);
          let v = null;
          try { v = text ? JSON.parse(text) : null; } catch {}
          if (v) DECLARED.set(name.slice(0, -5), v); else DECLARED.delete(name.slice(0, -5));
        }
        cx.notify();
      }
    });
    // The plans: all pointer files once, then each as it changes (the sidebar copy reads; the popup shares).
    if (!this.popup) {
      const dir = `${appHome()}/${POINTER_DIR}`;
      const read = async (files) => {
        let list = files;
        if (!list) {
          const r = await exec("ls", ["-1", dir]).catch(() => null);
          const names = String(r?.stdout ?? "").split("\n").filter((n) => n.endsWith(".json"));
          list = names.map((n) => `${dir}/${n}`);
          for (const t of [...PLANS.map.keys()]) if (!names.includes(`${t}.json`)) { PLANS.map.delete(t); PLANS.raw.delete(t); }
        }
        for (const f of list) {
          const terminal = terminalOfFile(f);
          if (!terminal) continue;
          const raw = await readTextFile(f).catch(() => null);
          if (raw === (PLANS.raw.get(terminal) ?? null)) continue;
          const ptr = raw == null ? null : parsePointer(raw);
          PLANS.raw.set(terminal, raw);
          if (ptr) PLANS.map.set(terminal, ptr); else PLANS.map.delete(terminal);
        }
      };
      cx.spawn(async (cx) => {
        await exec("mkdir", ["-p", dir]).catch(() => null);
        await read(null);
        cx.notify();
        for (;;) {
          const changed = await watchFolder(dir).catch(() => null);
          if (!changed) { await new Promise((done) => cx.timer.after(5000, done)); await read(null); cx.notify(); continue; }
          const mine = changed.filter((c) => touchesPointers(c, dir));
          if (!mine.length) continue;
          await read(mine.includes(dir) || mine.includes(`${dir}/`) ? null : mine);
          cx.notify();
        }
      });
    }
    // Keep the Mac awake while an agent works, in any group. exec has a 30 s limit, so short runs, one after
    // the other; each ends by itself, so nothing stays behind if Herdr dies. The display still sleeps.
    if (!this.popup) cx.spawn(async (cx) => {
      for (;;) {
        if (keepsAwake(everyone())) {
          const r = await exec("/usr/bin/caffeinate", ["-ims", "-t", "25"]).catch(() => null);
          if (r?.code === 0) continue;
        }
        await new Promise((done) => cx.timer.after(10000, done));
      }
    });
    // The times tick; the lists themselves are live.
    cx.spawn(async (cx) => {
      for (;;) {
        await new Promise((done) => cx.timer.after(15000, done));
        cx.notify();
      }
    });
  }

  rows() {
    return view().sections.flatMap((g) => g.items);
  }

  go(item) {
    if (!item) return;
    if (this.popup) closeOverlay(props()?.overlay);
    focusAgent(item.address);
  }

  key(e, cx) {
    const rows = this.rows();
    if (e.key === "escape") closeOverlay(props()?.overlay);
    else if (e.key === "down" || e.key === "up") this.at = rows.length ? (this.at + (e.key === "down" ? 1 : rows.length - 1)) % rows.length : 0;
    else if (e.key === "enter") this.go(rows[this.at]);
    else if (/^[1-9]$/.test(e.key) && !e.modifiers?.platform) this.go(rows[Number(e.key) - 1]);
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  color(t, kind) {
    return { approve: t.blocked, answer: t.ansi3, blocked: t.ansi1, review: t.accent, done: t.ansi2, waiting: t.dim }[kind] ?? t.dim;
  }

  mark(t, item) {
    if (item.section === "working" && item.kind !== "waiting") return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900);
    if (item.section === "quiet") return div().size(8).flex_none().rounded(4).border_1().border_color(t.dim);
    return div().size(8).flex_none().rounded(4).bg(this.color(t, item.kind));
  }

  logo(t, program) {
    if (!program?.icon) return div().size(14).flex_none();
    return program.tint ? svg(program.icon).size(14).flex_none().text_color(t.foreground) : image(program.icon).w(14).h(14).flex_none();
  }

  chip(t, kind) {
    if (!kind) return null;
    return div().flex_none().text_size(10.5).font_semibold().text_color(this.color(t, kind)).child(LABEL[kind].toUpperCase());
  }

  // The plan chip: the plan's state in colour. Click: go to the agent and show its plan.
  planChip(t, item) {
    const chip = planChip(planOfAgent(PLANS.map, { address: item.address, tab: item.tabId }, panes())?.pointer);
    if (!chip) return null;
    const color = t[chip.color] ?? t.accent;
    return h_flex().id(`plan-${item.address}`).flex_none().h(17).px(5).items_center().rounded(5).cursor_pointer()
      .bg(color + "26").text_color(color).hover((s) => s.bg(color + "4d"))
      .text_size(9.5).font_semibold()
      .tooltip(chip.tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); if (this.popup) closeOverlay(props()?.overlay); openPlan(item.address); })
      .child(chip.label);
  }

  // The popup's row: at least ROW high, taller when the title or the description wraps (nothing is cut).
  row(t, item, i) {
    const on = i === this.at;
    const asks = item.section === "queue";
    const top = (box) => h_flex().h(POP).flex_none().items_center().child(box);
    return h_flex().id(`agent-${item.address}`).min_h(ROW).flex_none().px(10).py(8).gap(10).items_start().rounded(8).cursor_pointer()
      .when(on, (el) => el.bg(t.selected)).when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_mouse_move((_e, cx) => { if (this.at !== i) { this.at = i; cx.notify(); } })
      .on_click(() => this.go(item))
      .child(h_flex().w(14).h(POP).flex_none().items_center().justify_center().child(this.mark(t, item)))
      .child(top(this.logo(t, item.program)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().gap(8).items_start().min_w(0)
          .child(div().flex_1().min_w(0).overflow_hidden().line_height(`${POP}px`).text_color(t.foreground).font_semibold().child(item.task))
          .child(top(div().px(6).rounded(4).bg(t.raised).text_size(10.5).text_color(t.muted).child(item.space)))
          .when(item.helpers > 0, (el) => el.child(top(div().text_size(11).text_color(t.dim).child(`+${item.helpers} helper${item.helpers === 1 ? "" : "s"}`))))
          .children([this.planChip(t, item)].filter(Boolean).map(top)))
        .child(h_flex().gap(6).min_w(0).items_start().text_size(11.5)
          .children([this.chip(t, item.kind)].filter(Boolean).map((c) => h_flex().h(NOTE + 1).flex_none().items_center().child(c)))
          .child(div().flex_1().min_w(0).overflow_hidden().line_height(`${NOTE + 1}px`).text_color(asks ? t.foreground : t.muted).child(item.why || " "))))
      .child(v_flex().flex_none().items_end().gap(2)
        .child(h_flex().h(POP).items_center().text_size(11).text_color(t.dim).child(since(item.since)))
        .child(div().text_size(10.5).text_color(t.dim).child(i < 9 ? String(i + 1) : "")));
  }

  // The sidebar's row, nothing cut: the title wraps (mark, logo and title on top, the number or age
  // at the end of the first title line only), then one meta line (status chip, space), then the
  // description, which wraps across the row's whole width (it starts under the dot, not under the
  // title). Inside a row the lines are close (4px); between rows there is 17px (py 7 + gap 3 + py 7).
  slim(t, item, n) {
    const asks = item.section === "queue";
    const first = (box) => h_flex().h(LINE).flex_none().items_center().child(box);
    const chip = this.chip(t, item.kind);
    const meta = item.space || chip;
    return v_flex().id(`q-${item.address}`).flex_none().px(8).py(7).gap(4).rounded(6).cursor_pointer()
      .when(item.focused, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click(() => this.go(item))
      .child(h_flex().gap(7).items_start()
        .child(h_flex().w(11).h(LINE).flex_none().items_center().justify_center().child(this.mark(t, item)))
        .child(first(this.logo(t, item.program)))
        .child(div().flex_1().min_w(0).overflow_hidden().line_height(`${LINE}px`).text_color(item.section === "quiet" ? t.muted : t.foreground).when(asks, (el) => el.font_semibold()).child(item.task))
        .children([this.planChip(t, item)].filter(Boolean).map(first))
        .child(h_flex().h(LINE).flex_none().items_center().text_size(10.5).text_color(t.dim).child(asks ? `#${n}` : since(item.since))))
      .when(Boolean(meta), (el) => el.child(h_flex().gap(6).min_w(0).items_start().text_size(11).text_color(t.dim)
        .children(chip ? [h_flex().h(NOTE).flex_none().items_center().child(chip)] : [])
        .when(Boolean(chip && item.space), (r) => r.child(h_flex().h(NOTE).flex_none().items_center().child("·")))
        .when(Boolean(item.space), (r) => r.child(div().flex_1().min_w(0).overflow_hidden().line_height(`${NOTE}px`).child(item.space)))))
      .when(Boolean(item.why), (el) => el.child(div().min_w(0).overflow_hidden().text_size(11).line_height(`${NOTE}px`).text_color(asks ? t.muted : t.dim).child(item.why)));
  }

  head(t, s) {
    const hot = s.key === "queue" && s.items.some((i) => ["approve", "answer", "blocked"].includes(i.kind));
    return div().px(8).pb(1).text_size(10.5).font_semibold().text_color(hot ? t.blocked : t.dim).child(`${s.title.toUpperCase()}  ${s.items.length}`);
  }

  // "Agents · Personal" (no group: "Agents").
  title(group) { return group ? `Agents · ${group}` : "Agents"; }
  // "Work 2 · Other 1": who waits for you in the other groups.
  othersText(others) { return others.map((o) => `${o.name} ${o.n}`).join(" · "); }
  empty(group) { return group ? `No agents in ${group}.` : "No agents running."; }

  // Herdr 0.1.21 folds the sidebar to a rail (76 px, "Fold to rail"): no room for rows, only the count
  // of agents that wait for you. Below 160 px, as in Herdr's own sidebar.
  folded(el) {
    return el.on_size_change((size, cx) => {
      const rail = size.width < 160;
      if (rail !== this.rail) { this.rail = rail; cx.notify(); }
    });
  }

  sidebar(t) {
    const { group, sections, others } = view();
    const waiting = sections.find((s) => s.key === "queue")?.items.length ?? 0;
    if (this.rail) {
      return this.folded(v_flex().id("agent-queue").size_full().pt(10).items_center().border_t(1).border_color(t.border)
        .tooltip(waiting ? `${waiting} waiting for you` : "nothing waits for you")
        .child(h_flex().h(22).min_w(22).px(6).items_center().justify_center().rounded(11).text_size(11).font_semibold()
          .when(waiting > 0, (el) => el.bg(t.blocked).text_color("#ffffff").child(String(waiting)))
          .when(waiting === 0, (el) => el.text_color(t.dim).child("0"))));
    }
    return this.folded(v_flex().id("agent-queue").size_full().pt(6).px(8).gap(8).text_size(12).border_t(1).border_color(t.border)
      .child(v_flex().px(8).gap(1)
        .child(h_flex().h(24).items_center().text_size(11.5).text_color(t.muted)
          .child(div().flex_1().min_w(0).truncate().child(this.title(group)))
          .child(div().flex_none().text_color(waiting ? t.foreground : t.dim).child(waiting ? `${waiting} waiting for you` : "nothing for you")))
        .when(others.length > 0, (el) => el.child(div().truncate().text_size(10.5).text_color(t.dim).child(`Also waiting: ${this.othersText(others)}`))))
      .child(v_flex().id("queue-list").flex_1().min_h(0).gap(8).overflow_y_scrollbar()
        .when(!sections.length, (el) => el.child(div().px(8).text_size(11.5).text_color(t.dim).child(this.empty(group))))
        .children(sections.map((s) => v_flex().gap(3)
          .child(this.head(t, s))
          .children(s.items.map((item, n) => this.slim(t, item, n + 1)))))));
  }

  render(_cx) {
    const t = theme();
    if (!this.popup) return this.sidebar(t);
    const { group, sections, others } = view();
    const total = sections.reduce((n, s) => n + s.items.length, 0);
    if (this.at >= total) this.at = Math.max(0, total - 1);
    let i = 0;
    return v_flex().id("agent-queue").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().p(14).gap(10).bg(t.popover).text_size(12.5)
      .child(h_flex().gap(14).items_center()
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child(this.title(group)))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child([
          sections.map((s) => `${s.items.length} ${s.title.toLowerCase()}`).join(" · "),
          others.length ? `also waiting: ${this.othersText(others)}` : "",
        ].filter(Boolean).join("  ·  ")))
        .child(div().text_size(11).text_color(t.dim).child("↑↓ · ↵ or 1–9 go · Esc")))
      .child(v_flex().id("queue").h(470).flex_none().gap(10).overflow_y_scrollbar()
        .when(total === 0, (el) => el.child(div().p(10).text_color(t.dim).child(this.empty(group))))
        .children(sections.map((s) => v_flex().gap(2)
          .child(this.head(t, s))
          .children(s.items.map((item) => this.row(t, item, i++))))));
  }
}
