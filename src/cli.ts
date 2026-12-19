#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { coordinator } from "./domain.js";
import { serverFor } from "./mcp.js";
import { builtins, discoverPersonas } from "./personas.js";
import { Swarm } from "./swarm.js";

export function defaultHome(cwd: string) {
  const key = createHash("sha256").update(cwd).digest("hex").slice(0, 12);
  return join(homedir(), ".local", "share", "slash-swarm", `${basename(cwd)}-${key}`);
}
export async function main(args: string[]) {
  const {
    values: v,
    positionals: [action, target],
  } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      home: { type: "string" },
      name: { type: "string" },
      model: { type: "string" },
      models: { type: "string" },
      agents: { type: "string", multiple: true },
      out: { type: "string" },
      "key-file": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (v.help) {
    console.log(
      "swarm init --model MODEL [--models M1,M2] | key MEMBER --out FILE | board --json | mcp --key-file FILE",
    );
    return;
  }
  const cwd = process.cwd(),
    home = resolve(v.home ?? process.env.SWARM_HOME ?? defaultHome(cwd));
  const path = join(home, "swarm.sqlite");
  if (action === "init") mkdirSync(home, { recursive: true, mode: 0o700 });
  else if (!existsSync(path)) throw new Error("No squad here. Run swarm init --model MODEL first.");
  const s = new Swarm(path);
  try {
    if (action === "init") {
      if (!v.model) throw new Error("Set a coordinator model with --model");
      const name = v.name ?? basename(cwd);
      s.init(
        { name, model: v.model, models: v.models?.split(",").map((m) => m.trim()) },
        discoverPersonas([fileURLToPath(builtins), ...(v.agents ?? [])]),
      );
      console.log(`Initialized ${name} in ${home}`);
    } else if (action === "key") {
      if (!target || !v.out) throw new Error("Use swarm key MEMBER --out FILE");
      writeFileSync(v.out, `${s.issueKey(target)}\n`, { flag: "wx", mode: 0o600 });
      console.log(`Saved ${target}'s key to ${v.out}`);
    } else if (action === "mcp") {
      const key = v["key-file"]
        ? readFileSync(v["key-file"], "utf8").trim()
        : process.env.SWARM_KEY;
      if (!key) throw new Error("Provide SWARM_KEY or --key-file");
      const server = serverFor(s, s.login(key));
      const transport = new StdioServerTransport();
      await server.connect(transport);
      await new Promise<void>((done) => {
        process.stdin.once("end", done);
        process.stdin.once("close", done);
      });
      await server.close();
    } else if (action === "board") {
      const id = s.transaction(false, (state) => coordinator(state).id);
      console.log(JSON.stringify(s.snapshot({ id }), null, 2));
    } else throw new Error("Unknown command. See swarm --help.");
  } finally {
    s.close();
  }
}
if (import.meta.main) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
