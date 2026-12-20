import { request } from "node:http";
import xterm from "@xterm/headless";
import { afterEach, expect, it } from "vitest";
import { webDashboard } from "../src/web.js";
import { designer, fixture, lead, tester } from "./fixture.js";

const closed: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (closed.length) await closed.pop()!();
});
async function open() {
  const { s } = fixture();
  const session = await webDashboard(s, lead, 0);
  closed.push(session.close);
  const url = new URL(session.url);
  const code = url.hash.slice(1);
  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${code}`,
    origin: url.origin,
  };
  async function frame(data: Record<string, unknown> = {}) {
    return fetch(`${url.origin}/frame`, {
      method: "POST",
      headers,
      body: JSON.stringify({ cols: 100, rows: 25, ...data }),
    });
  }
  return { s, session, url, code, headers, frame };
}

it("listens only on loopback and serves local assets without exposing a token or squad data", async () => {
  const { url, code, frame, headers } = await open();
  expect(url.hostname).toBe("127.0.0.1");
  expect(code.length).toBeGreaterThanOrEqual(22);
  const page = await fetch(url);
  expect(page.headers.get("content-security-policy")).toContain("connect-src 'self'");
  const html = await page.text();
  expect(html).toContain("/swarm");
  expect(html).not.toContain(code);
  expect(html).not.toContain("Kestrel");
  for (const path of ["/viewer.js", "/viewer.css", "/xterm.js", "/fit.js", "/xterm.css"]) {
    const res = await fetch(url.origin + path);
    expect(res.status).toBe(200);
    expect((await res.text()).length).toBeGreaterThan(200);
  }
  expect((await fetch(`${url.origin}/frame`, { method: "POST" })).status).toBe(401);
  expect(
    (
      await fetch(`${url.origin}/frame`, {
        method: "POST",
        headers: { ...headers, origin: "https://untrusted.invalid" },
      })
    ).status,
  ).toBe(403);
  expect((await fetch(`${url.origin}/swarm.sqlite`)).status).toBe(404);
  const wrongHost = await new Promise((resolve) => {
    request(url, { headers: { host: "unrelated.example" } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).end();
  });
  expect(wrongHost).toBe(403);
  expect((await frame({ key: "m" })).status).toBe(400);
  expect((await frame({ script: "touch /tmp/file" })).status).toBe(400);
  expect((await frame({ cols: 400000 })).status).toBe(400);
  expect((await frame({ view: "help", bad: "a".repeat(12000) })).status).toBe(413);
});
it("presents the same TUI live, permits navigation only and loses access on seat rotation", async () => {
  const { s, frame } = await open();
  s.call(lead, "task_create", {
    title: "Checkout",
    description: "Do not lose a retry",
    tags: ["design"],
  });
  const dm = s.call(tester, "channel_open", { members: [designer.id] });
  s.call(tester, "chat_send", { channel: dm.id, text: "private" });
  const a = await (await frame({ key: "2" })).json();
  expect(a.state.panel).toBe(1);
  expect(a.terminal).not.toContain("private");
  expect(a.terminal).not.toContain("m chat");
  const term = new xterm.Terminal({ cols: 100, rows: 25, allowProposedApi: true });
  await new Promise<void>((done) => term.write(a.terminal, done));
  const screen = () =>
    Array.from({ length: 25 }, (_, i) =>
      term.buffer.active.getLine(i)?.translateToString(true),
    ).join("\n");
  expect(screen()).toContain("Checkout");
  expect(screen()).toContain("Task board");
  s.call(lead, "task_update", { task: 1, revision: 1, status: "done" });
  const detail = await (await frame({ state: a.state, key: "return" })).json();
  await new Promise<void>((done) => term.write(detail.terminal, done));
  expect(screen()).toContain("100%");
  expect(screen()).toContain("Do not lose a retry");
  term.dispose();
  const another = await (await frame()).json();
  expect(another.state.panel).toBe(0);
  s.call(lead, "team_replace", { agent: lead.id, replacement: "next", model: "fast" });
  expect((await frame()).status).toBe(403);
});

it("keeps small-screen chat readable through live resizing and hides unavailable input controls", async () => {
  const { s, frame } = await open();
  s.call(tester, "chat_send", {
    text: "Design and tests can run together. The final check must preserve the original basket.",
  });
  const term = new xterm.Terminal({ cols: 132, rows: 34, allowProposedApi: true });
  const draw = async (cols: number, rows: number) => {
    const f = await (await frame({ cols, rows, key: "3" })).json();
    await new Promise<void>((done) => term.write(f.terminal, done));
    return Array.from({ length: rows }, (_, idx) =>
      term.buffer.active.getLine(idx)?.translateToString(true),
    ).join("\n");
  };
  await draw(132, 34);
  term.resize(47, 40);
  term.reset();
  const mobile = await draw(47, 40);
  expect(mobile.split("\n")[0]).toContain("/swarm");
  expect(mobile.replace(/[│\s]+/gu, " ")).toContain("original basket.");
  expect(mobile).not.toContain("No tasks yet.");
  expect(mobile).not.toMatch(/q quit|m chat/i);
  const help = await (await frame({ key: "?" })).json();
  expect(help.terminal).not.toContain("Write as");
  term.dispose();
});
