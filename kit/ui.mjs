// How the kit prints: a header, numbered sections, ✓ / ! / ✗ lines, spinners, a summary box.
// Colors and the spinner only on a TTY; NO_COLOR (any value) and TERM=dumb turn colors off.
// Every line still goes through `out`, so a test (or a pipe) gets plain text.

const CODES = { bold: [1, 22], dim: [2, 22], red: [31, 39], green: [32, 39], yellow: [33, 39], cyan: [36, 39], magenta: [35, 39] };
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/** Visible width of a string (color codes do not count). */
export const width = (s) => s.replace(/\x1b\[[0-9;]*m/g, "").length;

/**
 * ui({ out, tty, env, stream }): out prints one line; tty says whether stream is a terminal
 * (the spinner writes to it). Returns the printing helpers.
 */
export function makeUi({ out, tty = false, env = {}, stream = process.stdout }) {
  const color = tty && env.NO_COLOR === undefined && env.TERM !== "dumb";
  const c = Object.fromEntries(Object.entries(CODES).map(([k, [a, b]]) => [k, (s) => (color ? `\x1b[${a}m${s}\x1b[${b}m` : String(s))]));

  const ui = {
    c, color, tty, out,
    line: (s = "") => out(s),
    /** depth 2: a line under a piece's name. */
    ok: (s, depth = 1) => out(`${"  ".repeat(depth)}${c.green("✓")} ${s}`),
    warn: (s, depth = 1) => out(`${"  ".repeat(depth)}${c.yellow("!")} ${s}`),
    fail: (s, depth = 1) => out(`${"  ".repeat(depth)}${c.red("✗")} ${s}`),
    info: (s) => out(`  ${c.dim("·")} ${s}`),
    sub: (s) => out(`    ${c.dim(s)}`),
    /** "herdr-kit 0.2.0" in a box, with a second line under it. */
    header(title, subtitle = "") {
      const inner = Math.max(width(title), width(subtitle)) + 2;
      const pad = (s) => s + " ".repeat(inner - width(s) - 1);
      out(c.cyan(`╭${"─".repeat(inner)}╮`));
      out(`${c.cyan("│")} ${pad(c.bold(title))}${c.cyan("│")}`);
      if (subtitle) out(`${c.cyan("│")} ${pad(c.dim(subtitle))}${c.cyan("│")}`);
      out(c.cyan(`╰${"─".repeat(inner)}╯`));
    },
    section(n, title) {
      out("");
      out(c.bold(`${n ? `${n}. ` : ""}${title}`));
    },
    /** A checkbox row: [x] / [ ] / [installed]. */
    box(state) {
      if (state === "on") return c.green("[x]");
      if (state === "installed") return c.cyan("[installed]");
      return c.dim("[ ]");
    },
    /** Lines in a box at the end of a run. */
    summary(title, lines) {
      const inner = Math.max(width(title), ...lines.map(width)) + 2;
      out("");
      out(c.green(`╭─ ${c.bold(title)} ${"─".repeat(Math.max(0, inner - width(title) - 3))}╮`));
      for (const l of lines) out(`${c.green("│")} ${l}${" ".repeat(inner - width(l) - 1)}${c.green("│")}`);
      out(c.green(`╰${"─".repeat(inner)}╯`));
    },
    /**
     * A step that takes time. On a TTY a spinner turns on the line until done/warn/fail; else the
     * one final line is printed. Returns { done(msg), warn(msg), fail(msg) }.
     */
    spin(label) {
      let timer = null;
      let i = 0;
      if (tty) {
        const draw = () => stream.write(`\r\x1b[2K  ${c.cyan(FRAMES[i++ % FRAMES.length])} ${label}`);
        draw();
        timer = setInterval(draw, 80);
        timer.unref?.();
      }
      const end = (fn) => (msg = label) => {
        if (timer) { clearInterval(timer); stream.write("\r\x1b[2K"); timer = null; }
        fn(msg);
      };
      return { done: end(ui.ok), warn: end(ui.warn), fail: end(ui.fail) };
    },
  };
  return ui;
}
