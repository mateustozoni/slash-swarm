#!/usr/bin/env node
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { codexWorker } from "./codex.js";
import { demoGoal, demoSquad, demoWorker } from "./demo.js";
import { coordinator } from "./domain.js";
import { serverFor } from "./mcp.js";
import { builtins, discoverPersonas, discoverSkills } from "./personas.js";
import { beginGoal, resumeGoal } from "./queue.js";
import { drain, limits } from "./runner.js";
import { runIsolated, type SandboxOptions, sandboxMode } from "./sandbox.js";
import { blankState, Swarm } from "./swarm.js";
import { t3Command } from "./t3-command.js";
import { Dashboard, readFeed, render } from "./tui/index.js";
import type { Action, Feed } from "./tui/state.js";
import { terminal } from "./tui/terminal.js";
import { clean } from "./tui/text.js";

const help = `/swarm  ·  local agent squads

  swarm                           Open the live terminal dashboard
  swarm t3 start "goal" --open    Prepare native delegation from a running T3 conversation
  swarm t3 call TOOL [JSON]       Use the coordinator MCP tools inside T3
  swarm t3 next | bind | finish   Reserve, associate and settle T3 assignments
  swarm t3 resume | open          Continue or reopen the external UI
  swarm demo                      Run an isolated, scripted MCP demonstration
  swarm init --model MODEL        Create a squad without launching any workers
  swarm run "goal" [--model M]    Start a coordinator and follow the squad live
  swarm resume                    Resume an unfinished goal
  swarm work                      Drain queued assignments without a new goal
  swarm web [--port 4391]         Serve read-only TUI on loopback for T3 remote preview
  swarm board [--key-file PATH]   Observe the board as a member
  swarm key MEMBER --out PATH     Issue a private MCP key to a new file
  swarm mcp --key-file PATH       Serve MCP over stdio (or use SWARM_KEY)
  swarm sandbox --sandbox sbx     Check a disposable microVM (or use container)
  swarm shell                     Print the /swarm function for bash and zsh

  --home DIR          Squad state directory (default per working directory)
  --name NAME         Squad name at initialization
  --model ID          Bootstrap coordinator model (or SWARM_MODEL)
  --models A,B,C      Optional allowed models, including the coordinator
  --ecc DIR           Local ECC root with agents/ and skills/ (or SWARM_ECC_ROOT)
  --agents DIR        Additional trusted Markdown personas, repeatable at init
  --parallel N        Max simultaneous workers (default 4)
  --limit N           Run budget per invocation (default 24)
  --timeout SECONDS   Timeout per worker (default 900)
  --sandbox MODE      Enable sandbox_exec (sbx, container or off)
  --write             Allow workspace writes for non-critic workers
  --plain / --json    One-shot text or JSON instead of the TUI

Live runs use the local Codex CLI and can consume model credits. Demo is offline.`;

export function defaultHome(cwd: string) {
  const key = createHash("sha256").update(cwd).digest("hex").slice(0, 12);
  return join(homedir(), ".local", "share", "slash-swarm", `${basename(cwd)}-${key}`);
}
function parse(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      home: { type: "string" },
      name: { type: "string" },
      model: { type: "string" },
      models: { type: "string" },
      agents: { type: "string", multiple: true },
      ecc: { type: "string" },
      out: { type: "string" },
      "key-file": { type: "string" },
      json: { type: "boolean" },
      plain: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      parallel: { type: "string" },
      limit: { type: "string" },
      timeout: { type: "string" },
      write: { type: "boolean" },
      sandbox: { type: "string" },
      open: { type: "boolean" },
      port: { type: "string" },
      provider: { type: "string" },
      tier: { type: "string" },
      effort: { type: "string" },
      result: { type: "string" },
      error: { type: "string" },
      "task-id": { type: "string" },
      "input-tokens": { type: "string" },
      "output-tokens": { type: "string" },
      "started-at": { type: "string" },
      "completed-at": { type: "string" },
      "executed-model": { type: "string" },
      "cost-usd": { type: "string" },
    },
  });
  const slash = positionals[0] === "slash";
  if (slash) positionals.shift();
  const known = [
    "demo",
    "init",
    "run",
    "resume",
    "work",
    "board",
    "web",
    "key",
    "mcp",
    "shell",
    "dashboard",
    "sandbox",
    "t3",
    "t3-mcp",
  ];
  if (slash && positionals[0] && !known.includes(positionals[0])) positionals.unshift("run");
  const [action = "dashboard", ...rest] = positionals;
  if (!known.includes(action)) throw new Error("Unknown command. See swarm --help.");
  if (action === "run" && !rest.join(" ").trim()) throw new Error('Use swarm run "your goal"');
  return {
    action,
    target: rest.join(" "),
    rest,
    ...values,
    sandbox: sandboxMode.parse(
      values.sandbox ?? process.env.SWARM_SANDBOX ?? (action === "sandbox" ? "sbx" : "off"),
    ),
  };
}
type Options = ReturnType<typeof parse>;
function shell() {
  const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  return `function /swarm() { ${quote(process.execPath)} ${quote(fileURLToPath(import.meta.url))} slash "$@"; }`;
}
async function serve(s: Swarm, key: string | undefined | null, backend: SandboxOptions["backend"]) {
  if (key === undefined) throw new Error("Provide SWARM_KEY or --key-file");
  const server = serverFor(s, key === null ? undefined : s.login(key), { backend });
  const transport = new StdioServerTransport();
  const ended = new Promise<void>((done) => {
    process.stdin.once("end", done);
    process.stdin.once("close", done);
    process.once("SIGINT", done);
    process.once("SIGTERM", done);
  });
  await server.connect(transport);
  await ended;
  await server.shutdown();
}
function saveKey(s: Swarm, agent: string, out?: string) {
  if (!agent || !out) throw new Error("Use swarm key MEMBER --out FILE");
  const fd = openSync(out, "wx", 0o600);
  try {
    writeFileSync(fd, `${s.issueKey(agent)}\n`);
  } catch (error) {
    rmSync(out, { force: true });
    throw error;
  } finally {
    closeSync(fd);
  }
  console.log(clean(`Saved ${agent}'s key to ${out}`));
}
function preview(name: string, models: string[]): Feed {
  const board = {
    ...blankState(name, null, models),
    cursor: 0,
    self: "coordinator",
    now: Date.now(),
  };
  return { board, channel: board.channels[0]!, messages: [], events: [], logs: [] };
}
async function session(s: Swarm, home: string, v: Options) {
  const interactive = !!(process.stdin.isTTY && process.stdout.isTTY && !v.json && !v.plain);
  const key = v["key-file"] ? readFileSync(v["key-file"], "utf8").trim() : undefined;
  if (v.action === "t3-mcp") return serve(s, null, v.sandbox);
  if (v.action === "mcp") return serve(s, key ?? process.env.SWARM_KEY, v.sandbox);
  if (v.action === "key") return saveKey(s, v.target, v.out);
  const demo = v.action === "demo";
  const ui = new Dashboard();
  ui.demo = demo;
  ui.write = !!v.write;
  ui.observer = v.action === "board" || key !== undefined;
  const models = v.models?.split(",").map((m) => m.trim()) ?? [];
  const name = v.name ?? basename(process.cwd());
  let ready = !!s.db.prepare("SELECT 1 FROM board").get();
  function init(model: string) {
    const ecc = demo ? undefined : (v.ecc ?? process.env.SWARM_ECC_ROOT);
    s.init(
      demo ? demoSquad : { name, model, models },
      discoverPersonas([
        fileURLToPath(builtins),
        ...(v.agents ?? []),
        ...(ecc ? [join(ecc, "agents")] : []),
      ]),
      ecc ? discoverSkills(join(ecc, "skills")) : [],
    );
    ready = true;
  }
  if (!ready || v.action === "init") {
    const model = demo ? demoSquad.model : (v.model ?? process.env.SWARM_MODEL);
    if (model) init(model);
    else if (!interactive || ui.observer || v.action === "init")
      throw new Error("Set a coordinator model with --model");
    else ui.input = "model";
  }
  if (v.action === "init") {
    console.log(clean(`Initialized ${name} in ${home}`));
    return;
  }
  if (v.action === "t3") {
    console.log(JSON.stringify(await t3Command(s, home, v.rest, v), null, 2));
    return;
  }
  const fixed = key === undefined ? undefined : s.login(key);
  const identity = () => fixed ?? s.transaction(false, (s) => ({ id: coordinator(s).id }));
  if (v.action === "web") {
    const { webDashboard } = await import("./web.js");
    const port = Number(v.port ?? 4391);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port");
    const session = await webDashboard(s, identity(), port);
    console.log(
      "Local, read-only · open in the T3 browser. Keep the link private. Ctrl+C stops sharing.",
    );
    console.log(session.url);
    await new Promise<void>((done) => {
      const stop = () => {
        process.off("SIGTERM", stop);
        process.off("SIGINT", stop);
        done();
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    await session.close();
    return;
  }
  const read = () => (ready ? readFeed(s, identity(), ui) : preview(name, models));
  const worker = demo
    ? demoWorker(home, 950 * (interactive ? 1 : 0))
    : codexWorker({ home, write: v.write, sandbox: v.sandbox });
  const config = limits.parse({
    parallel: v.parallel ? Number(v.parallel) : undefined,
    limit: v.limit ? Number(v.limit) : undefined,
    timeoutMs: v.timeout ? Number(v.timeout) * 1000 : undefined,
  });
  const initial: Action | undefined =
    demo || v.action === "run"
      ? { kind: "goal", value: demo ? demoGoal : v.target }
      : ["resume", "work"].includes(v.action)
        ? { kind: "resume" }
        : undefined;
  async function submit(action: Action, signal: AbortSignal): Promise<void> {
    if (action.kind === "model") {
      if (!ready) {
        init(action.value);
        if (initial) {
          ui.running = true;
          try {
            await submit(initial, signal);
          } finally {
            ui.running = false;
          }
        }
      } else
        s.call(identity(), "team_models", {
          members: [{ agent: identity().id, model: action.value }],
        });
      return;
    }
    if (!ready) {
      ui.input = "model";
      return;
    }
    if (action.kind === "message") {
      const sender = identity();
      if (sender.id !== action.author) throw new Error("Sender changed. Message cancelled.");
      s.call(sender, "chat_send", { text: action.value, channel: action.channel });
      ui.panel = 2;
      ui.positions[2] = 0;
      return;
    }
    if (ui.observer) throw new Error("Run without --key-file to launch as the operator.");
    if (action.kind === "goal") beginGoal(s, action.value);
    else if (action.kind === "resume" && v.action !== "work") {
      const { board } = read();
      if (board.goal && board.tasks[board.goal - 1]?.status !== "done") resumeGoal(s);
      else if (!board.jobs.length) throw new Error("Nothing to resume. Press n for a new goal.");
    }
    const report = await drain(s, worker, { ...config, signal });
    const { board } = read(),
      root = board.goal ? board.tasks[board.goal - 1] : undefined;
    const pending = board.jobs.length > 0 || (root && root.status !== "done");
    ui.note = pending
      ? `Paused · ${report.runs} runs · ${report.failed} failed · g details · r resume`
      : `Finished · ${report.runs} runs · g synthesis · q quit`;
    if (!interactive && (pending || report.failed)) process.exitCode = 1;
  }
  if (interactive) {
    await terminal(ui, read, submit, ready ? initial : undefined);
  } else {
    const abort = new AbortController(),
      stop = () => abort.abort();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      if (initial) await submit(initial, abort.signal);
      const feed = read();
      if (v.json) console.log(JSON.stringify(feed.board, null, 2));
      else {
        console.log(
          render(feed, ui, 110, 27, false)
            .map((line) => line.trimEnd())
            .join("\n"),
        );
        const root = feed.board.tasks.find((t) => t.id === feed.board.goal);
        if (root?.result) console.log(`\n${clean(root.result)}`);
      }
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  }
}

export async function main(args: string[]) {
  const v = parse(args);
  if (v.help) {
    console.log(help);
    return;
  }
  if (v.action === "shell") {
    console.log(shell());
    return;
  }
  if (v.action === "sandbox") {
    if (v.sandbox === "off") throw new Error("Sandbox disabled. Select sbx or container.");
    const result = await runIsolated({
      backend: v.sandbox,
      script:
        'test -z "$SWARM_KEY" && test ! -e /var/run/docker.sock && echo "isolated guest ready" && uname -sm',
    });
    if (result.exitCode !== 0) throw new Error(clean(result.stderr) || "Sandbox check failed");
    console.log(v.json ? JSON.stringify(result) : clean(result.stdout));
    return;
  }
  const demo = v.action === "demo";
  const home = demo
    ? mkdtempSync(join(tmpdir(), "slash-swarm-demo-"))
    : resolve(v.home ?? process.env.SWARM_HOME ?? defaultHome(process.cwd()));
  const path = join(home, "swarm.sqlite");
  try {
    if (!existsSync(path)) {
      if (
        !["init", "demo", "run", "dashboard", "t3-mcp"].includes(v.action) &&
        !(v.action === "t3" && v.rest[0] === "start")
      )
        throw new Error("No squad here. Run swarm init --model MODEL first.");
      mkdirSync(home, { recursive: true, mode: 0o700 });
      closeSync(openSync(path, "a", 0o600));
    }
    const s = new Swarm(path);
    try {
      await session(s, home, v);
    } finally {
      s.close();
    }
  } finally {
    if (demo) rmSync(home, { recursive: true, force: true });
  }
}
if (import.meta.main) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(clean(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  });
}
