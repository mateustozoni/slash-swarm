import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { context, task } from "./domain.js";
import type { Swarm } from "./swarm.js";
import { chatTools } from "./tools/chat.js";
import { id } from "./tools/schema.js";
import type { Actor } from "./types.js";

export const sandboxMode = z.enum(["off", "sbx", "container"]);
export type Backend = "sbx" | "container";
export interface SandboxOptions {
  backend: Backend | "off";
  executable?: string;
}
export const sandboxArgs = z.strictObject({
  task: id,
  script: z
    .string()
    .min(1)
    .max(64000)
    .refine((s) => !s.includes("\0")),
  files: z.array(id).max(8).default([]),
  timeoutMs: z.int().min(100).max(120000).default(30000),
});
interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
}

function invoke(
  binary: string,
  args: string[],
  input: string,
  timeoutMs: number,
  signal?: AbortSignal,
) {
  return new Promise<CommandResult>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("Sandbox cancelled"));
    const env = { ...process.env };
    for (const key of ["SWARM_KEY", "OPENAI_API_KEY", "CODEX_API_KEY"]) delete env[key];
    const child = spawn(binary, args, { stdio: "pipe", env, windowsHide: true });
    const result: CommandResult = {
      exitCode: 125,
      stdout: "",
      stderr: "",
      timedOut: false,
      truncated: false,
    };
    const abort = () => {
      result.timedOut = true;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(abort, timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    for (const stream of ["stdout", "stderr"] as const) {
      child[stream].setEncoding("utf8");
      child[stream].on("data", (chunk: string) => {
        const left = 16384 - result[stream].length;
        if (chunk.length > left) result.truncated = true;
        if (left > 0) result[stream] += chunk.slice(0, left);
      });
    }
    child.once("error", reject);
    child.once("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      result.exitCode = result.timedOut ? 124 : (code ?? 125);
      resolve(result);
    });
    child.stdin.on("error", () => {
      /* runtime exited before consuming stdin */
    });
    child.stdin.end(input);
  });
}
function check(r: CommandResult, what: string) {
  if (r.exitCode !== 0)
    throw new Error(
      `${what}: ${r.timedOut ? "timed out" : r.stderr.trim().slice(-600) || `exit ${r.exitCode}`}`,
    );
}
function newName() {
  return `slash-swarm-${randomUUID()}`;
}
interface Execution {
  backend: Backend;
  executable?: string;
  script: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}
export async function runIsolated(
  { backend, executable, script, timeoutMs = 30000, signal }: Execution,
  name = newName(),
) {
  const start = Date.now();
  const vm = backend === "sbx",
    bin = executable ?? (vm ? "sbx" : "docker");
  const prefix = vm ? ["--no-input"] : [];
  const invokeGuest = (args: string[], input = "", limit = timeoutMs) =>
    invoke(bin, [...prefix, ...args], input, limit, signal);
  const input = `umask 077\ncd "$(mktemp -d)" || exit 125\n${script}\n`;
  let cleanup = false;
  try {
    if (vm) {
      const created = await invokeGuest(
        [
          "create",
          "--no-progress",
          "--name",
          name,
          "--cpus",
          "1",
          "--memory",
          "1g",
          "--deny-network",
          "**",
          "--skills",
          "off",
          "--static-mcp",
          "none",
          "--pull",
          "missing",
          "shell",
        ],
        "",
        90000,
      );
      cleanup = created.exitCode === 0 || created.timedOut;
      check(created, "sbx create");
    }
    const command = vm
      ? ["exec", "--no-progress", "-i", name, "/bin/sh", "-s"]
      : [
          "run",
          "--rm",
          "--name",
          name,
          "--pull",
          "never",
          "--network",
          "none",
          "--user",
          "1000:1000",
          "--read-only",
          "--cap-drop",
          "ALL",
          "--security-opt",
          "no-new-privileges",
          "--memory",
          "384m",
          "--pids-limit",
          "64",
          "--cpus",
          "1",
          "--tmpfs",
          "/tmp:rw,nosuid,nodev,size=64m,mode=1777",
          "--entrypoint",
          "/bin/sh",
          "-i",
          "node:24-bookworm-slim",
          "-s",
        ];
    const result = await invokeGuest(command, input);
    cleanup = vm || result.timedOut;
    if (!vm && result.exitCode === 125) check(result, "docker run");
    return { ...result, backend, name, durationMs: Date.now() - start };
  } finally {
    if (cleanup) {
      const rm = await invoke(bin, [...prefix, "rm", "--force", name], "", 15000);
      if (!/no such container|sandbox .*not found/i.test(rm.stderr))
        check(rm, `Sandbox cleanup failed for ${name}`);
    }
  }
}
export async function sandboxExec(
  store: Swarm,
  actor: Actor,
  options: SandboxOptions,
  args: z.input<typeof sandboxArgs>,
  signal?: AbortSignal,
) {
  const { backend, executable } = options;
  if (backend === "off") throw new Error("Sandbox execution is off");
  const a = sandboxArgs.parse(args);
  const name = newName();
  const reservation = store.transaction(true, (s, now) => {
    const ctx = context(store, s, actor, now);
    const t = task(s, a.task);
    const lease = s.jobs.find((j) => j.id === actor.run);
    if (
      lease
        ? lease.task !== t.id
        : ctx.me.role !== "coordinator" &&
          t.assignee !== actor.id &&
          !s.jobs.some((j) => j.agent === actor.id && j.task === t.id)
    )
      throw new Error("This is not your task");
    // Startup, execution and cleanup are bounded by 90 + 120 + 15 seconds.
    // A dead MCP process cannot release its reservation. Keep an audit record,
    // never target an unverified runtime by a name recovered from disk.
    s.sandboxes = s.sandboxes.filter((box) => {
      if (now - box.startedAt <= 300000) return true;
      store.record(task(s, box.task), {
        agent: box.agent,
        task: box.task,
        source: "sandbox",
        model: null,
        key: box.name,
        at: now,
        details: { backend: box.backend, outcome: "interrupted", cleanup: "unconfirmed" },
      });
      store.append({
        at: now,
        actor: box.agent,
        task: box.task,
        type: "sandbox.interrupted",
        detail: `Check cleanup of ${box.name}`,
      });
      return false;
    });
    if (s.sandboxes.some((b) => b.agent === actor.id) || s.sandboxes.length >= 4)
      throw new Error("Sandbox already running or squad at capacity");
    const filenames = new Set<string>();
    const inputs = a.files
      .map((file) => {
        const data = chatTools.file_read.run(ctx, { file, limit: 1024 * 1024 });
        if (filenames.has(data.name)) throw new Error("Duplicate filename");
        filenames.add(data.name);
        const escaped = data.name.replaceAll("'", "'\\''");
        // Both the file materialization and user script are piped to the guest, never a host shell.
        return `printf '%s' '${data.base64}' | base64 -d > './${escaped}' || exit 125\n`;
      })
      .join("");
    s.sandboxes.push({ name, agent: actor.id, task: t.id, backend, startedAt: now });
    ctx.emit("sandbox.started", backend, t.id);
    return { inputs, model: lease?.model ?? ctx.me.model, startedAt: now };
  });
  let result: Awaited<ReturnType<typeof runIsolated>> | undefined;
  try {
    result = await runIsolated(
      {
        backend,
        executable,
        signal,
        script: reservation.inputs + a.script,
        timeoutMs: a.timeoutMs,
      },
      name,
    );
    return result;
  } finally {
    store.transaction(true, (s, now) => {
      if (!s.sandboxes.some((b) => b.name === name)) return;
      s.sandboxes = s.sandboxes.filter((b) => b.name !== name);
      const outcome =
        result?.exitCode === 0 ? "finished" : result?.timedOut ? "timed out" : "failed";
      const durationMs = Math.max(0, now - reservation.startedAt);
      store.record(task(s, a.task), {
        agent: actor.id,
        task: a.task,
        source: "sandbox",
        model: reservation.model,
        key: name,
        at: now,
        durationMs,
        details: {
          backend,
          outcome,
          exitCode: result?.exitCode ?? null,
          truncated: result?.truncated ?? false,
        },
      });
      store.append({
        type: `sandbox.${outcome.replace(" ", "_")}`,
        actor: actor.id,
        at: now,
        task: a.task,
        detail: `${backend} · ${durationMs} ms`,
      });
    });
  }
}
