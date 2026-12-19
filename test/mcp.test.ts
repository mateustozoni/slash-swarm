import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ResourceUpdatedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { expect, it } from "vitest";
import { serverFor } from "../src/mcp.js";
import { designer, fixture, lead, tester } from "./fixture.js";

const uri = "swarm://board";
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r = await client.callTool({ name, arguments: args });
  if (r.isError) throw new Error(JSON.stringify(r.content));
  return r.structuredContent as Record<string, unknown>;
}

it("advertises role-appropriate schemas and streams the live resource across sessions", async () => {
  const { s, open, staff } = fixture();
  staff();
  const server = serverFor(s, tester);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: "test", version: "1" });
  await server.connect(a);
  await c.connect(b);
  try {
    const tools = await c.listTools();
    expect(tools.tools.map((t) => t.name)).not.toContain("team_models");
    expect(tools.tools.map((t) => t.name)).toContain("events_wait");
    expect(tools.tools.find((t) => t.name === "task_create")?.inputSchema.required).toEqual([
      "title",
    ]);
    expect((await c.listResources()).resources[0]?.uri).toBe(uri);
    const board = await call(c, "board");
    expect(board?.self).toBe(tester.id);
    await expect(call(c, "chat_send", { actor: lead.id, text: "spoof" })).rejects.toThrow();
    await expect(call(c, "chat_read", { channel: "unknown" })).rejects.toThrow(/channel/);
    const changes: string[] = [];
    c.setNotificationHandler(ResourceUpdatedNotificationSchema, (n) => {
      changes.push(n.params.uri);
    });
    await c.subscribeResource({ uri });
    const other = open();
    const channel = other.call(lead, "channel_open", { members: [designer.id] });
    other.call(lead, "chat_send", { channel: channel.id, text: "private" });
    const none = await call(c, "events_wait", { after: board?.cursor, waitMs: 300 });
    expect(none?.events).toEqual([]);
    expect(changes).toEqual([]);
    const pending = call(c, "events_wait", { after: none?.cursor, waitMs: 2000 });
    other.call(lead, "task_create", { title: "Sync" });
    expect((await pending)?.events).toMatchObject([{ type: "task.created" }]);
    await expect.poll(() => changes).toEqual([uri]);
    expect(JSON.stringify(await c.readResource({ uri }))).toContain("Sync");
    await c.unsubscribeResource({ uri });
    await expect(c.subscribeResource({ uri: "swarm://unknown" })).rejects.toThrow();
  } finally {
    await c.close();
    await server.close();
  }
});

it("races independent stdio processes for one task, transfers files and resumes after reconnect", async () => {
  const { s, staff, dir } = fixture();
  staff();
  const start = s.snapshot(lead).cursor;
  const clients: Client[] = [];
  async function connect(id: string) {
    const client = new Client({ name: id, version: "1" });
    clients.push(client);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [resolve("dist/cli.js"), "mcp", "--home", dir],
      env: { SWARM_KEY: s.issueKey(id) },
      stderr: "inherit",
    });
    await client.connect(transport);
    return client;
  }
  try {
    const [a, b, coord] = await Promise.all([
      connect(designer.id),
      connect(tester.id),
      connect(lead.id),
    ]);
    expect((await coord.listTools()).tools.map((t) => t.name)).toContain("team_models");
    const t = await call(coord, "task_create", { title: "Concurrent", metadata: { a: [1, true] } });
    const attempts = await Promise.allSettled(
      [a, b].map((c) => call(c, "task_claim", { task: t?.id, revision: t?.revision })),
    );
    expect(attempts.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const dm = await call(b, "channel_open", { members: [designer.id] });
    await call(a, "chat_send", { channel: dm?.id, file: { name: "ok.txt", base64: "T0s=" } });
    await expect(call(coord, "file_read", { file: 1 })).rejects.toThrow();
    await b.close();
    const second = await connect(tester.id);
    expect((await call(second, "file_read", { file: 1 }))?.base64).toBe("T0s=");
    const view = await call(second, "events_wait", { after: start, waitMs: 0 });
    expect(view?.events).toMatchObject([
      { type: "task.created" },
      { type: "task.claimed" },
      { type: "channel.opened" },
      { type: "chat.sent" },
    ]);
    await call(coord, "team_replace", {
      agent: designer.id,
      replacement: "new-flow",
      model: "fast",
    });
    await expect(call(a, "board")).rejects.toThrow(/active/);
  } finally {
    await Promise.all(clients.map((c) => c.close()));
  }
});
