import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { serverFor } from "../src/mcp.js";
import { claim } from "../src/queue.js";
import { type Backend, runIsolated, sandboxExec } from "../src/sandbox.js";
import { designer, fixture, lead, tester } from "./fixture.js";

function fake(dir: string, behavior: string) {
  const path = join(dir, "runtime"),
    log = join(dir, "commands");
  writeFileSync(
    path,
    `#!/usr/bin/env node
const fs=require("node:fs");
const args=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+"\\n");
if(process.env.SWARM_KEY)process.exit(44);
const action=["create","exec","run","rm"].find(name=>args.includes(name));
${behavior}
`,
    { mode: 0o700 },
  );
  return {
    executable: path,
    history: (): string[][] =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .map((l) => JSON.parse(l))
        : [],
  };
}
const echo = 'if(action==="exec"||action==="run"){process.stdin.pipe(process.stdout)}';
it("uses the standalone sbx microVM without a host workspace, credentials or agent-supplied flags", async () => {
  const { dir } = fixture();
  const { executable, history } = fake(dir, echo);
  const opts = { backend: "sbx" as const, executable, script: 'printf "%s" "$HOME"; echo --cloud' };
  const result = await runIsolated(opts);
  expect(result.stdout).toContain(opts.script);
  expect(result.exitCode).toBe(0);
  const [create, exec, rm] = history();
  expect(create).toEqual(
    expect.arrayContaining([
      "--no-input",
      "create",
      "--name",
      result.name,
      "shell",
      "--deny-network",
      "**",
      "--static-mcp",
      "none",
      "--skills",
      "off",
    ]),
  );
  expect(exec).toEqual(expect.arrayContaining(["exec", "-i", result.name, "/bin/sh"]));
  expect(rm).toEqual(expect.arrayContaining(["rm", "--force", result.name]));
  expect(JSON.stringify(history())).not.toContain("--cloud");
  expect(JSON.stringify(history())).not.toContain(process.cwd());
  const again = await runIsolated(opts);
  expect(again.name).not.toBe(result.name);
});
it("does not fall back to a host shell or containers when Docker login is missing", async () => {
  const { dir } = fixture();
  const { executable, history } = fake(
    dir,
    'if(action==="create"){console.error("not signed in to Docker. Try sbx login");process.exit(1)}',
  );
  const marker = join(dir, "must-not-exist");
  await expect(
    runIsolated({ backend: "sbx", executable, script: `touch ${marker}` }),
  ).rejects.toThrow(/sbx login/);
  expect(existsSync(marker)).toBe(false);
  expect(history().some((args) => args.includes("exec") || args.includes("run"))).toBe(false);
  await expect(
    runIsolated({ backend: "sbx", executable: join(dir, "absent"), script: "true" }),
  ).rejects.toThrow(/sbx|ENOENT/);
});
it("caps output, preserves nonzero exits, and cleans up on command timeout or cancellation", async () => {
  const { dir } = fixture();
  const noisy = fake(
    dir,
    'if(action==="exec"){process.stdout.write("a".repeat(40000));process.stderr.write("failed test");process.exitCode=3}',
  );
  const failed = await runIsolated({
    backend: "sbx",
    executable: noisy.executable,
    script: "test",
  });
  expect(failed).toMatchObject({ exitCode: 3, truncated: true, stderr: "failed test" });
  expect(failed.stdout.length).toBeLessThanOrEqual(16384);
  expect(noisy.history().at(-1)).toContain("rm");
  const slow = fake(dir, 'if(action==="exec"||action==="run")setTimeout(()=>{},30000)');
  for (const backend of ["sbx", "container"] as const) {
    const result = await runIsolated({
      backend,
      executable: slow.executable,
      script: "sleep 30",
      timeoutMs: 90,
    });
    expect(result.timedOut).toBe(true);
    expect(slow.history().at(-1)).toContain("rm");
  }
  const denied = fake(dir, 'if(action==="rm"){process.stderr.write("in use");process.exit(1)}');
  await expect(
    runIsolated({ backend: "sbx", executable: denied.executable, script: "true" }),
  ).rejects.toThrow(/cleanup|remove/i);
});
it("uses only the explicitly selected hardened container and pipes scoped input files", async () => {
  const { dir, s, staff } = fixture();
  staff();
  const { executable, history } = fake(dir, echo);
  const dm = s.call(lead, "channel_open", { members: [designer.id] });
  const a = s.call(lead, "chat_send", { channel: dm.id, file: { name: "test.txt", text: "hello" } })
    .file!;
  const options = { backend: "container" as Backend, executable };
  s.call(lead, "task_create", { title: "Run checks", assignee: tester.id });
  s.call(lead, "task_create", { title: "Other" });
  const run = claim(s, 1)!;
  const worker = s.login(run.key);
  await expect(
    sandboxExec(s, worker, options, { task: 1, script: "cat test.txt", files: [a.id] }),
  ).rejects.toThrow(/file/);
  await expect(sandboxExec(s, worker, options, { task: 2, script: "echo ok" })).rejects.toThrow(
    /task/,
  );
  expect(history()).toHaveLength(0);
  const file = s.call(lead, "chat_send", { file: { name: "test.txt", text: "hello" } }).file!;
  const pending = sandboxExec(s, worker, options, {
    task: 1,
    script: "cat test.txt",
    files: [file.id],
  });
  expect(s.snapshot(lead).sandboxes).toMatchObject([
    { task: 1, agent: tester.id, backend: "container" },
  ]);
  await expect(sandboxExec(s, worker, options, { task: 1, script: "second" })).rejects.toThrow(
    /running/,
  );
  const result = await pending;
  expect(result.stdout).toContain("aGVsbG8=");
  expect(result.stdout).toContain("cat test.txt");
  const args = history()[0]!;
  expect(args).toEqual(
    expect.arrayContaining([
      "--network",
      "none",
      "--read-only",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--user",
      "1000:1000",
      "--pull",
      "never",
    ]),
  );
  expect(args.join(" ")).not.toMatch(
    /--mount|--volume|--privileged|docker.sock|SWARM_KEY|test.txt/,
  );
  expect(s.snapshot(lead).sandboxes).toEqual([]);
  const detail = s.call(lead, "task_detail", { task: 1 });
  expect(detail.logs[0]).toMatchObject({
    source: "sandbox",
    agent: tester.id,
    details: { backend: "container", exitCode: 0 },
  });
  expect(detail.task.usage.durationMs).toBe(0);
  expect(JSON.stringify(detail.logs)).not.toContain("aGVsbG8=");
});
it("advertises execution only to enabled MCP sessions and records setup failure", async () => {
  const { s, dir, staff } = fixture();
  staff();
  s.call(lead, "task_create", { title: "test", assignee: tester.id });
  const { executable } = fake(
    dir,
    'if(action==="create"){console.error("login required");process.exit(1)}',
  );
  for (const backend of ["off", "sbx"] as const) {
    const srv = serverFor(s, tester, { backend, executable });
    const client = new Client({ name: "check", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await srv.connect(a);
    await client.connect(b);
    try {
      expect((await client.listTools()).tools.some((t) => t.name === "sandbox_exec")).toBe(
        backend === "sbx",
      );
      if (backend === "sbx") {
        const response = await client.callTool({
          name: "sandbox_exec",
          arguments: { task: 1, script: "true" },
        });
        expect(response.isError).toBe(true);
        expect(JSON.stringify(response.content)).toContain("login required");
      }
    } finally {
      await client.close();
      await srv.close();
    }
  }
  expect(s.snapshot(lead).sandboxes).toEqual([]);
  expect(s.call(lead, "task_detail", { task: 1 }).logs[0]?.details).toMatchObject({
    outcome: "failed",
    backend: "sbx",
  });
});

it("recovers reservations after a hard stop and preserves the unconfirmed guest name for inspection", async () => {
  const { s, dir, advance } = fixture();
  s.call(lead, "task_create", { title: "Tests", assignee: tester.id });
  s.transaction(true, (state, now) =>
    state.sandboxes.push({
      name: "slash-swarm-interrupted",
      agent: tester.id,
      task: 1,
      startedAt: now,
      backend: "sbx",
    }),
  );
  advance(301000);
  const { executable } = fake(dir, echo);
  const next = await sandboxExec(
    s,
    tester,
    { backend: "container", executable },
    { task: 1, script: "echo ok" },
  );
  expect(next.exitCode).toBe(0);
  expect(s.snapshot(lead).sandboxes).toHaveLength(0);
  expect(s.call(lead, "task_detail", { task: 1 }).logs[0]).toMatchObject({
    source: "sandbox",
    key: "slash-swarm-interrupted",
    details: { outcome: "interrupted", cleanup: "unconfirmed" },
  });
});
