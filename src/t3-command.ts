import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { coordinator } from "./domain.js";
import { serverFor } from "./mcp.js";
import { limits } from "./runner.js";
import type { Swarm } from "./swarm.js";
import { t3Bind, t3Finish, t3Next, t3Resume, t3Start } from "./t3.js";
import type { T3Config } from "./types.js";

const entry = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
interface Params {
  model?: string;
  sandbox: T3Config["sandbox"];
  provider?: string;
  tier?: string;
  effort?: string;
  limit?: string;
  parallel?: string;
  result?: string;
  error?: string;
  "task-id"?: string;
  "input-tokens"?: string;
  "output-tokens"?: string;
  "executed-model"?: string;
  "started-at"?: string;
  "completed-at"?: string;
  "cost-usd"?: string;
  open?: boolean;
}
function quote(s: string) {
  return `'${s.replaceAll("'", "'\\''")}'`;
}
export function viewerCommand(home: string, platform = process.platform) {
  const args = [entry, "board", "--home", home];
  if (platform === "darwin") {
    const path = join(home, `Swarm-${randomUUID()}.command`);
    const script = `#!/bin/sh\n/bin/rm -f -- "$0"\nexec ${[process.execPath, ...args].map(quote).join(" ")}\n`;
    return { bin: "/usr/bin/open", args: ["-a", "Terminal", path], mac: { path, script } };
  }
  return {
    bin: platform === "win32" ? "wt.exe" : "x-terminal-emulator",
    args: [...(platform === "win32" ? [] : ["-e"]), process.execPath, ...args],
  };
}
export async function openViewer(home: string) {
  const cmd = viewerCommand(home);
  if (cmd.mac) {
    writeFileSync(cmd.mac.path, cmd.mac.script, { flag: "wx", mode: 0o700 });
  }
  await new Promise<void>((ok, fail) => {
    const child = spawn(cmd.bin, cmd.args, { detached: true, stdio: "ignore" });
    child.once("error", fail);
    if (cmd.mac) {
      child.once("exit", (code) =>
        code === 0 ? ok() : fail(new Error("Terminal refused to open")),
      );
      return;
    }
    child.once("spawn", () => {
      child.unref();
      ok();
    });
  });
}
async function coordinatorCall(s: Swarm, name: string, payload: string) {
  const actor = s.transaction(false, (state) => ({ id: coordinator(state).id }));
  const server = serverFor(s, actor),
    client = new Client({ name: "t3-coordinator", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(a);
    await client.connect(b);
    const response = await client.callTool({
      name,
      arguments: JSON.parse(payload === "-" ? readFileSync(0, "utf8") : payload || "{}"),
    });
    if (response.isError) throw new Error(JSON.stringify(response.content));
    return response.structuredContent;
  } finally {
    await client.close();
    await server.shutdown();
  }
}
function readResult(text?: string) {
  return text === "-" ? readFileSync(0, "utf8").trim() : text;
}
export async function t3Command(s: Swarm, home: string, args: string[], params: Params) {
  const [action, target, ...rest] = args;
  const number = z.coerce.number().int().min(0);
  if (action === "call" && target) return coordinatorCall(s, target, rest.join(" "));
  if (action === "next") return t3Next(s);
  if (action === "bind") return t3Bind(s, number.parse(target), params["task-id"] ?? "");
  if (action === "finish") {
    let providerTiming: { startedAt: number; completedAt: number } | undefined;
    if (params["started-at"] !== undefined || params["completed-at"] !== undefined) {
      const iso = z.iso.datetime({ offset: true });
      const startedAt = Date.parse(iso.parse(params["started-at"]));
      const completedAt = Date.parse(iso.parse(params["completed-at"]));
      if (completedAt < startedAt) throw new Error("Completion precedes provider start");
      providerTiming = { startedAt, completedAt };
    }
    return t3Finish(s, number.parse(target), {
      providerTiming,
      executedModel: params["executed-model"],
      costUsd: z.coerce.number().nonnegative().optional().parse(params["cost-usd"]),
      text: readResult(params.result),
      error: readResult(params.error),
      inputTokens: number.optional().parse(params["input-tokens"]),
      outputTokens: number.optional().parse(params["output-tokens"]),
    });
  }
  if (action === "open") {
    await openViewer(home);
    return { opened: true };
  }
  if (action === "start" || action === "resume") {
    const { limit, parallel } = limits.parse({
      limit: params.limit ? Number(params.limit) : undefined,
      parallel: params.parallel ? Number(params.parallel) : undefined,
    });
    const batch =
      action === "resume"
        ? t3Resume(s)
        : t3Start(s, readResult(args.slice(1).join(" ")) ?? "", {
            provider: params.provider ?? "codex",
            coordinatorModel: params.model,
            tier: params.tier,
            effort: params.effort,
            sandbox: params.sandbox,
            limit,
            parallel,
          });
    const backend = s.transaction(false, (state) => state.t3!.sandbox);
    const mcp = {
      command: process.execPath,
      args: [entry, "t3-mcp", "--home", home, "--sandbox", backend],
    };
    let terminal: string | undefined;
    if (params.open) {
      try {
        await openViewer(home);
        terminal = "opened";
      } catch (error) {
        terminal = `Open swarm board in a terminal: ${String(error)}`;
      }
    }
    return { ...batch, home, mcp, terminal };
  }
  throw new Error("Use swarm t3 start, call, next, bind, finish, resume or open");
}
