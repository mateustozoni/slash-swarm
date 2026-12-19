import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Assignment, Outcome } from "./queue.js";
import type { Worker } from "./runner.js";
import type { SandboxOptions } from "./sandbox.js";

interface CodexOptions {
  home: string;
  executable?: string;
  write?: boolean;
  sandbox?: SandboxOptions["backend"];
}
function argumentsFor(run: Assignment, { home, write, sandbox = "off" }: CodexOptions) {
  const serverArgs = [
    fileURLToPath(new URL("../dist/cli.js", import.meta.url)),
    "mcp",
    "--home",
    home,
  ];
  serverArgs.push("--sandbox", sandbox);
  const mode = write && run.role !== "critic" ? "workspace-write" : "read-only";
  return [
    "exec",
    "--json",
    "--ephemeral",
    "--ignore-user-config",
    "--no-subagents",
    "--sandbox",
    mode,
    "--model",
    run.job.model,
    "-c",
    `mcp_servers.swarm.command=${JSON.stringify(process.execPath)}`,
    "-c",
    `mcp_servers.swarm.args=${JSON.stringify(serverArgs)}`,
    "-c",
    'mcp_servers.swarm.env_vars=["SWARM_KEY"]',
    "-c",
    "mcp_servers.swarm.required=true",
    "-c",
    "mcp_servers.swarm.tool_timeout_sec=240",
    // Only this private subprocess server. Codex exec cannot prompt for each board or chat write.
    "-c",
    'mcp_servers.swarm.default_tools_approval_mode="approve"',
    "-",
  ];
}
function count(n: unknown) {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}
export function codexWorker(options: CodexOptions): Worker {
  return (run, signal) =>
    new Promise<Outcome>((resolve) => {
      if (signal.aborted) return resolve({ error: "Cancelled" });
      const grouped = process.platform !== "win32";
      const child = spawn(options.executable ?? "codex", argumentsFor(run, options), {
        env: { ...process.env, SWARM_KEY: run.key },
        detached: grouped,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      function kill(sig: NodeJS.Signals) {
        if (!child.pid) return;
        try {
          if (grouped) process.kill(-child.pid, sig);
          else child.kill(sig);
        } catch {
          /* The child may have exited while cancellation was in flight. */
        }
      }
      let force: NodeJS.Timeout | undefined;
      function stop() {
        kill("SIGTERM");
        force = setTimeout(() => kill("SIGKILL"), 1500).unref();
      }
      signal.addEventListener("abort", stop, { once: true });
      let stderr = "",
        completed = false;
      const output: Outcome = {};
      const redact = (s: string) => s.replaceAll(run.key, "[redacted]");
      child.on("error", (error) => {
        output.error = error.message;
      });
      child.stdin.on("error", () => {
        /* A startup error can close stdin before the prompt is flushed. */
      });
      child.stdin.end(run.prompt);
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        stderr = (stderr + chunk).slice(-4000);
      });
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      lines.on("line", (line) => {
        try {
          const event = JSON.parse(line);
          if (
            event.type === "item.completed" &&
            event.item?.type === "agent_message" &&
            typeof event.item.text === "string"
          ) {
            output.text = redact(event.item.text).slice(0, 16000);
          } else if (event.type === "turn.completed") {
            completed = true;
            output.inputTokens = count(event.usage?.input_tokens);
            output.outputTokens = count(event.usage?.output_tokens);
            output.cachedInputTokens = count(event.usage?.cached_input_tokens);
          } else if (event.type === "turn.failed")
            output.error = String(event.error?.message ?? "Codex turn failed");
        } catch {
          output.error = "Malformed Codex JSONL event";
        }
      });
      child.once("close", (code) => {
        clearTimeout(force);
        signal.removeEventListener("abort", stop);
        if (signal.aborted) output.error = "Cancelled";
        if (code !== 0 || !completed)
          output.error ??= stderr.trim() || `Codex exited (${code}) without a completed turn`;
        if (output.error) output.error = redact(output.error).slice(0, 2000);
        resolve(output);
      });
    });
}
