// Run the installed Codex CLI against a scripted Responses fixture on loopback.
// Isolated HOME, CODEX_HOME and Git workspace. No real model or API key is used.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const fixture = mkdtempSync(join(tmpdir(), "swarm-codex-"));
const seen = new Set();
const calls = {
  plan: [
    [
      "team_models",
      {
        members: [
          { agent: "flow-designer", model: "gpt-5.4-mini" },
          { agent: "test-builder", model: "gpt-5.4" },
        ],
        criticModel: "gpt-5.4-mini",
      },
    ],
    ["task_create", { title: "Plan a checkout retry", assignee: "flow-designer" }],
    ["task_create", { title: "Cover the decline", assignee: "test-builder" }],
    ["chat_send", { text: "Assigned two tasks" }],
  ],
  "flow-designer": [
    ["task_update", { task: 2, revision: 2, status: "done", result: "Return to payment" }],
  ],
  "test-builder": [["review_request", { task: 3, brief: "Check the decline fixture." }]],
  "critic-1": [["review_submit", { review: 1, verdict: "pass", evidence: "Decline test passed." }]],
  synthesis: [["board", {}]],
};
let requests = 0;
const server = createServer(async (req, res) => {
  if (req.method !== "POST") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end('{"models":[],"data":[]}');
    return;
  }
  let body = "";
  for await (const bytes of req) body += bytes;
  const data = JSON.parse(body);
  const ns = data.tools.find((t) => t.name === "mcp__swarm");
  const actor = ns?.description.match(/^You are ([a-z\d-]+)/)?.[1];
  const role =
    actor === "coordinator"
      ? body.includes("Reconcile the squad's work.")
        ? "synthesis"
        : "plan"
      : actor;
  const step = data.input.filter((i) => i.type === "function_call_output").length;
  const action = calls[role]?.[step];
  seen.add(`${role}/${data.model}`);
  const id = String(++requests);
  const item = action
    ? {
        id: `fc_${id}`,
        type: "function_call",
        namespace: "mcp__swarm",
        name: action[0],
        arguments: JSON.stringify(action[1]),
        call_id: `call_${id}`,
        status: "completed",
      }
    : {
        id: `msg_${id}`,
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: `Verified ${role}` }],
        status: "completed",
      };
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
  const emit = (event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  emit({ type: "response.created", response: { id: `resp_${id}`, status: "in_progress" } });
  emit({ type: "response.output_item.done", output_index: 0, item });
  emit({
    type: "response.completed",
    response: {
      id: `resp_${id}`,
      status: "completed",
      output: [item],
      usage: {
        input_tokens: 100,
        input_tokens_details: { cached_tokens: 20 },
        output_tokens: 15,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: 115,
      },
    },
  });
  res.end();
});
try {
  const codex = execFileSync("which", ["codex"], { encoding: "utf8" }).trim();
  const bin = join(fixture, "bin"),
    workspace = join(fixture, "project"),
    home = join(fixture, "home");
  for (const dir of [bin, workspace, home, join(home, ".codex")]) mkdirSync(dir);
  execFileSync("git", ["init", "--quiet", workspace]);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${server.address().port}/v1`;
  writeFileSync(
    join(bin, "codex"),
    `#!/bin/sh
exec "$REAL_CODEX" -c 'model_provider="fixture"' -c 'model_providers.fixture={name="Fixture",base_url="${url}",wire_api="responses",request_max_retries=0,stream_max_retries=0}' "$@"
`,
    { mode: 0o700 },
  );
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      cli,
      "run",
      "Offline checkout test",
      "--model",
      "gpt-5.4",
      "--json",
      "--limit",
      "8",
      "--timeout",
      "20",
    ],
    {
      cwd: workspace,
      timeout: 45000,
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: home,
        CODEX_HOME: join(home, ".codex"),
        REAL_CODEX: codex,
        OPENAI_BASE_URL: url,
      },
    },
  ).catch((e) => {
    throw new Error(
      `Codex smoke failed. Saw ${[...seen].join(", ")}. ${e.stderr || e.stdout?.slice(0, 1800) || e.message}`,
    );
  });
  const board = JSON.parse(stdout);
  assert.deepEqual(
    board.tasks.map((t) => t.status),
    ["done", "done", "done"],
  );
  assert.equal(board.tasks[0].result, "Verified synthesis");
  assert.equal(board.reviews[0].verdict, "pass");
  assert.deepEqual(
    seen,
    new Set([
      "plan/gpt-5.4",
      "flow-designer/gpt-5.4-mini",
      "test-builder/gpt-5.4",
      "critic-1/gpt-5.4-mini",
      "synthesis/gpt-5.4",
    ]),
  );
  assert.equal(
    board.tasks.reduce((n, t) => n + t.usage.inputTokens, 0),
    requests * 100,
  );
  console.log(
    `PASS · ${requests} local requests, ${seen.size} Codex sessions, ${board.tasks.length} completed tasks and a fresh critic.`,
  );
} finally {
  server.closeAllConnections();
  server.close();
  rmSync(fixture, { recursive: true, force: true });
}
