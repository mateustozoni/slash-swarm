import { expect, it } from "vitest";
import { designer, fixture, lead, tester } from "./fixture.js";

it("sends squad, private group and DM messages, with scoped binary attachments, history and event delivery", () => {
  const { s, open, staff } = fixture();
  staff();
  const c = s.snapshot(lead).cursor;
  const dm = s.call(tester, "channel_open", { members: [designer.id] });
  expect(s.call(designer, "channel_open", { members: [tester.id] }).id).toBe(dm.id);
  const group = s.call(tester, "channel_open", { name: "Design review", members: [designer.id] });
  const file = { name: "plan.bin", mime: "application/octet-stream", base64: "AAECA/7/" };
  const msg = s.call(designer, "chat_send", { channel: dm.id, text: "Private details", file });
  expect(msg.file).toMatchObject({ name: file.name, size: 6 });
  expect(msg.file).not.toHaveProperty("base64");
  expect(open().call(tester, "file_read", { file: msg.file!.id })).toMatchObject(file);
  s.call(designer, "chat_send", { channel: group.id, text: "group secret" });
  s.call(lead, "chat_send", { text: "hello everyone" });
  expect(s.call(tester, "chat_read", { channel: dm.id }).messages).toMatchObject([
    { text: "Private details", author: designer.id },
  ]);
  expect(s.call(designer, "chat_read", {}).messages[0]?.text).toBe("hello everyone");
  for (const channel of [dm.id, group.id]) {
    expect(() => s.call(lead, "chat_read", { channel })).toThrow(/channel/);
    expect(() => s.call(lead, "chat_send", { channel, text: "intruder" })).toThrow(/channel/);
  }
  expect(() => s.call(lead, "file_read", { file: msg.file!.id })).toThrow(/file/);
  expect(s.snapshot(lead).channels.map((ch) => ch.id)).toEqual(["squad"]);
  expect(s.events(lead, c, 10).events.map((e) => e.type)).toEqual(["chat.sent"]);
  expect(s.events(tester, c, 10).events.map((e) => e.type)).toEqual([
    "channel.opened",
    "channel.opened",
    "chat.sent",
    "chat.sent",
    "chat.sent",
  ]);
  s.call(lead, "team_replace", { agent: designer.id, replacement: "newbie", model: "fast" });
  expect(() => s.call({ id: "newbie" }, "file_read", { file: msg.file!.id })).toThrow();
});
it("rejects spoofed authors, traversal filenames, malformed and oversized files atomically", () => {
  const { s } = fixture();
  const c = s.snapshot(lead).cursor;
  expect(() => s.call(lead, "chat_send", { text: "hi", author: tester.id })).toThrow();
  expect(() => s.call(lead, "chat_send", {})).toThrow();
  for (const file of [
    { name: "../x", base64: "QQ==" },
    { name: "a\\b", base64: "QQ==" },
    { name: "x", base64: "QQ$$" },
    { name: "x", base64: "A".repeat(1_500_000) },
  ]) {
    expect(() => s.call(lead, "chat_send", { file })).toThrow();
  }
  expect(s.snapshot(lead).cursor).toBe(c);
  expect(s.call(lead, "chat_read", {}).messages).toEqual([]);
});
it("routes help to a worker and schedules the blocked owner after a reply", () => {
  const { s, staff } = fixture();
  staff();
  s.call(lead, "task_create", { title: "Test sign-in" });
  s.call(tester, "task_claim", { task: 1, revision: 1 });
  const ask = s.call(tester, "help_request", { task: 1, to: designer.id, question: "Which path?" });
  expect(s.snapshot(lead)).toMatchObject({
    tasks: [{ status: "blocked" }],
    jobs: [{ agent: designer.id, kind: "help" }],
  });
  expect(() => s.call(tester, "help_answer", { request: ask.id, answer: "myself" })).toThrow();
  s.call(designer, "help_answer", { request: ask.id, answer: "/login" });
  expect(s.snapshot(lead)).toMatchObject({
    help: [{ answer: "/login" }],
    jobs: [{ agent: tester.id, kind: "task" }],
    tasks: [{ status: "todo" }],
  });
  expect(() => s.call(designer, "help_answer", { request: ask.id, answer: "again" })).toThrow();
});
it("creates a fresh model-bound critic per request, records evidence and rejects stale approvals", () => {
  const { s, staff } = fixture();
  staff();
  s.call(lead, "task_create", { title: "Ship the parser" });
  s.call(tester, "task_claim", { task: 1, revision: 1 });
  const review = s.call(designer, "review_request", { task: 1, brief: "Try invalid input" });
  const critic = { id: review.critic };
  expect(s.snapshot(lead).members).toContainEqual(
    expect.objectContaining({ id: critic.id, role: "critic", model: "judge" }),
  );
  expect(() =>
    s.call(tester, "review_submit", { review: review.id, verdict: "pass", evidence: "tried it" }),
  ).toThrow();
  expect(() =>
    s.call(critic, "task_update", { task: 1, revision: review.revision, status: "done" }),
  ).toThrow();
  s.call(critic, "review_submit", {
    review: review.id,
    verdict: "fail",
    evidence: "Empty input crashes",
  });
  expect(() => s.snapshot(critic)).toThrow();
  const b = s.snapshot(lead);
  expect(b.tasks[0]?.status).toBe("todo");
  expect(b.jobs[0]?.agent).toBe(tester.id);
  expect(b.reviews[0]).toMatchObject({ verdict: "fail", evidence: "Empty input crashes" });
  const second = s.call(tester, "review_request", { task: 1, brief: "Try again" });
  expect(second.critic).not.toBe(critic.id);
  s.call(tester, "task_update", { task: 1, revision: second.revision, description: "new version" });
  const verdict = s.call({ id: second.critic }, "review_submit", {
    review: second.id,
    verdict: "pass",
    evidence: "tested previous version",
  });
  expect(verdict.stale).toBe(true);
  expect(s.snapshot(lead).tasks[0]?.status).not.toBe("done");
});

it("holds completion pending a real independent verdict", () => {
  const { s, staff } = fixture();
  s.call(lead, "task_create", { title: "API", assignee: tester.id });
  expect(() => s.call(lead, "review_request", { task: 1, brief: "test" })).toThrow(/model/);
  staff();
  const r = s.call(tester, "review_request", { task: 1, brief: "test" });
  expect(() => s.call(tester, "review_request", { task: 1, brief: "test" })).toThrow(/outstanding/);
  expect(() =>
    s.call(lead, "task_update", { task: 1, revision: r.revision, status: "done" }),
  ).toThrow(/outstanding/);
  expect(() =>
    s.call(lead, "task_delegate", { task: 1, revision: r.revision, to: r.critic }),
  ).toThrow();
  expect(() => s.call(lead, "task_create", { title: "side quest", assignee: r.critic })).toThrow();
  expect(() =>
    s.call(lead, "team_replace", { agent: r.critic, replacement: "hack", model: "fast" }),
  ).toThrow();
  expect(() =>
    s.call({ id: r.critic }, "review_submit", { review: 55, verdict: "pass", evidence: "none" }),
  ).toThrow();
  s.call({ id: r.critic }, "review_submit", {
    review: r.id,
    verdict: "pass",
    evidence: "all cases pass",
  });
  expect(s.snapshot(tester)).toMatchObject({ tasks: [{ status: "done" }], jobs: [] });
});
it("paginates channel history and validates audiences", () => {
  const { s } = fixture();
  expect(() => s.call(lead, "channel_open", { members: [lead.id] })).toThrow();
  expect(() => s.call(lead, "channel_open", { members: [designer.id, tester.id] })).toThrow();
  for (const text of ["first", "middle", "last"]) s.call(lead, "chat_send", { text });
  expect(s.call(tester, "chat_read", { after: 1, limit: 1 }).messages[0]?.text).toBe("middle");
  expect(s.call(tester, "chat_read", { latest: true, limit: 1 }).messages[0]?.text).toBe("last");
  s.call(lead, "task_create", { title: "Find help" });
  expect(() => s.call(lead, "help_request", { task: 1, question: "Who?" })).toThrow();
  const h = s.call(designer, "help_request", { task: 1, question: "Who?" });
  s.call(lead, "team_replace", { agent: lead.id, replacement: "bob", model: "fast" });
  s.call({ id: "bob" }, "help_answer", { request: h.id, answer: "Me" });
  expect(s.snapshot(tester).help[0]?.answeredBy).toBe("bob");
});

it("transfers full-size artifacts in authorized chunks and supports UTF-8 text files", () => {
  const { s } = fixture();
  const channel = s.call(tester, "channel_open", { members: [designer.id] }).id;
  const data = Buffer.alloc(1024 * 1024, 213);
  const file = s.call(designer, "chat_send", {
    channel,
    file: { name: "sample.bin", base64: data.toString("base64") },
  }).file!.id;
  const first = s.call(tester, "file_read", { file, limit: 6000 });
  expect(first).toMatchObject({ size: data.length, offset: 0, next: 6000 });
  expect(() => s.call(lead, "file_read", { file, offset: 6000 })).toThrow();
  const rest = s.call(tester, "file_read", { file, offset: first.next, limit: data.length });
  expect(rest.next).toBeNull();
  expect(
    Buffer.concat([Buffer.from(first.base64, "base64"), Buffer.from(rest.base64, "base64")]).equals(
      data,
    ),
  ).toBe(true);
  expect(() => s.call(tester, "file_read", { file, offset: data.length + 1 })).toThrow();
  const body = "Olá, world! 🥝";
  const note = s.call(designer, "chat_send", { file: { name: "note.md", text: body } }).file!;
  expect(
    Buffer.from(s.call(tester, "file_read", { file: note.id }).base64, "base64").toString(),
  ).toBe(body);
  expect(() =>
    s.call(tester, "chat_send", { file: { name: "conflict", text: "why", base64: "YQ==" } }),
  ).toThrow();
});
