import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { serverFor } from "../src/mcp.js";
import { claim } from "../src/queue.js";
import { t3Bind, t3Finish, t3Next, t3Start } from "../src/t3.js";
import { designer, fixture, lead, tester } from "./fixture.js";

function start() {
  const { s, staff, advance } = fixture();
  const plan = t3Start(s, "Fix checkout", {
    provider: "codex",
    tier: "priority",
    parallel: 2,
    limit: 10,
    sandbox: "off",
  });
  expect(plan.local?.kind).toBe("plan");
  staff();
  s.call(lead, "task_create", { title: "flow", assignee: designer.id });
  s.call(lead, "task_create", { title: "test", assignee: tester.id });
  t3Finish(s, plan.local!.run, { text: "Split into two" });
  return { s, advance };
}

it("turns coordinator choices into app-owned delegate requests and keeps synthesis local", () => {
  const { s, advance } = start();
  expect(() => claim(s, 3)).toThrow(/T3/);
  const batch = t3Next(s);
  expect(batch.children).toHaveLength(2);
  const [flow, test] = batch.children;
  expect(test?.delegate).toMatchObject({
    mode: "async",
    isolation: "shared",
    role: "test",
    target: { providerInstanceId: "codex", model: "fast", options: { serviceTier: "priority" } },
  });
  expect(flow?.delegate.target.model).toBe("planner");
  expect(test?.delegate.task).toContain("join_assignment");
  expect(JSON.stringify(batch)).not.toMatch(/SWARM_KEY|key-file/);
  expect(t3Next(s).children).toHaveLength(0);
  t3Bind(s, test!.run, "native-1");
  expect(s.snapshot(lead).jobs.find((j) => j.id === test!.run)?.t3TaskId).toBe("native-1");
  advance(55_000);
  s.call(designer, "task_update", { task: 2, revision: 2, status: "done", result: "flow" });
  s.call(tester, "task_update", { task: 3, revision: 2, status: "done", result: "tests" });
  t3Finish(s, flow!.run, { text: "assigned flow", inputTokens: 34, outputTokens: 11 });
  t3Finish(s, test!.run, { text: "checked" });
  expect(s.call(lead, "task_detail", { task: 3 }).logs[0]?.details?.t3TaskId).toBe("native-1");
  const final = t3Next(s);
  expect(final.local?.kind).toBe("synthesis");
  t3Finish(s, final.local!.run, { text: "All verified" });
  expect(s.snapshot(lead).tasks[0]?.result).toBe("All verified");
  expect(s.snapshot(lead).tasks[1]?.usage.inputTokens).toBe(34);
  expect(s.snapshot(lead).tasks[2]?.usage.inputTokens).toBeNull();
  expect(() => t3Finish(s, test!.run, { text: "replay" })).toThrow();
});
it("binds exactly one MCP client to an active T3 worker, never the coordinator", async () => {
  const { s } = start();
  const batch = t3Next(s);
  const one = serverFor(s),
    two = serverFor(s);
  async function connect(server: ReturnType<typeof serverFor>) {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const c = new Client({ name: "worker", version: "1" });
    await server.connect(a);
    await c.connect(b);
    return c;
  }
  const a = await connect(one),
    b = await connect(two);
  try {
    const req = {
      name: "join_assignment",
      arguments: { assignment: batch.children[0]!.assignment },
    };
    expect((await a.listTools()).tools.map((t) => t.name)).not.toContain("team_models");
    expect((await a.callTool({ name: "board" })).isError).toBe(true);
    expect(
      (await b.callTool({ name: "join_assignment", arguments: { assignment: "wrong" } })).isError,
    ).toBe(true);
    expect((await a.callTool(req)).isError).toBeFalsy();
    expect((await b.callTool(req)).isError).toBe(true);
    expect(
      (
        await a.callTool({
          name: "join_assignment",
          arguments: { assignment: batch.children[1]!.assignment },
        })
      ).isError,
    ).toBe(true);
    const data = await a.callTool({ name: "board" });
    expect(data.structuredContent).toMatchObject({ self: designer.id });
    expect(JSON.stringify(data.structuredContent)).not.toContain(batch.children[1]!.assignment);
    const t = await a.callTool({
      name: "task_update",
      arguments: { task: 2, revision: 2, status: "done" },
    });
    expect(t.isError).toBeFalsy();
    t3Finish(s, batch.children[0]!.run, { text: "done" });
    expect((await a.callTool({ name: "board" })).isError).toBe(true);
  } finally {
    await a.close();
    await b.close();
    await one.shutdown();
    await two.shutdown();
  }
});
it("drives a full T3 handoff via the CLI and a fresh stdio server process", async () => {
  const { dir } = fixture();
  const home = join(dir, "native");
  const cli = join(process.cwd(), "dist/cli.js");
  const cmd = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, "t3", ...args, "--home", home], {
        encoding: "utf8",
        stdio: "pipe",
      }),
    );
  const plan = cmd(
    "start",
    "Review checkout",
    "--model",
    "gpt-6.3-astra",
    "--provider",
    "codex",
    "--tier",
    "priority",
  );
  expect(plan.mcp.args).toEqual(expect.arrayContaining(["t3-mcp", "--home", home]));
  const call = (name: string, args: unknown) => cmd("call", name, JSON.stringify(args));
  call("team_models", {
    members: [
      { agent: tester.id, model: "fast" },
      { agent: designer.id, model: "smart" },
    ],
    criticModel: "reviewer",
  });
  call("task_create", { title: "Flow", assignee: designer.id });
  cmd("finish", String(plan.local.run), "--result", "Assigned");
  const batch = cmd("next");
  const child = batch.children[0];
  cmd("bind", String(child.run), "--task-id", "native-test");
  const c = new Client({ name: "t3", version: "1" });
  try {
    await c.connect(new StdioClientTransport(plan.mcp));
    const result = await c.callTool({
      name: "join_assignment",
      arguments: { assignment: child.assignment },
    });
    expect(result.isError).toBeFalsy();
    expect(
      (
        await c.callTool({
          name: "task_update",
          arguments: { task: 2, revision: 2, status: "done" },
        })
      ).isError,
    ).toBeFalsy();
  } finally {
    await c.close();
  }
  cmd("finish", String(child.run), "--result", "Test evidence");
  const final = cmd("next");
  cmd("finish", String(final.local.run), "--result", "Reviewed");
  expect(call("board", {}).tasks[0]).toMatchObject({ status: "done", result: "Reviewed" });
}, 15000);
