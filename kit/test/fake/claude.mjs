// A stand-in for the `claude` CLI in the kit's tests: `claude mcp add|remove|get` keep user-scope
// MCP servers in $HOME/.claude.json, like the real one. Everything else exits 0.
import fs from "node:fs";
import path from "node:path";

if (process.env.HERDR_KIT_TEST !== "1") process.exit(0);
const file = path.join(process.env.HOME, ".claude.json");
const read = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; } };
const args = process.argv.slice(2).filter((a) => a !== "--scope" && a !== "user" && a !== "-s");
const [cmd, sub, name, ...rest] = args;
if (cmd === "mcp") {
  const data = read();
  data.mcpServers ??= {};
  if (sub === "add") { data.mcpServers[name] = { command: rest.filter((a) => a !== "--")[0], args: rest.slice(2) }; fs.writeFileSync(file, JSON.stringify(data, null, 2)); }
  else if (sub === "remove") { delete data.mcpServers[name]; fs.writeFileSync(file, JSON.stringify(data, null, 2)); }
  else if (sub === "get") process.exit(data.mcpServers[name] ? 0 : 1);
}
process.exit(0);
