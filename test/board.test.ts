import { describe, expect, it } from "vitest";
import { designer, fixture, lead, tester } from "./fixture.js";

describe("A squad is an identity boundary", () => {
  it("bootstraps all three seats atomically and the coordinator chooses models", () => {
    const { s, staff } = fixture();
    expect(s.snapshot(lead).members.map((m) => [m.id, m.role, m.model])).toEqual([
      ["coordinator", "coordinator", "planner"],
      ["test-builder", "test-builder", null],
      ["flow-designer", "flow-designer", null],
    ]);
    expect(() => s.init({ name: "overwrite", model: "oops" })).toThrow(/initialized/);
    expect(() => s.call(tester, "team_models", { criticModel: "fast" })).toThrow(/coordinator/);
    expect(() =>
      s.call(lead, "team_models", {
        members: [
          { agent: tester.id, model: "fast" },
          { agent: designer.id, model: "bogus" },
        ],
      }),
    ).toThrow(/model/);
    expect(s.snapshot(lead).members[1]?.model).toBeNull();
    staff();
    expect(s.snapshot(lead).criticModel).toBe("judge");
    expect(() =>
      s.call(lead, "team_add", { agent: "extra", role: "coordinator", model: "fast" }),
    ).toThrow();
    expect(() =>
      s.call(tester, "team_add", { agent: "extra", role: "designer", model: "fast" }),
    ).toThrow();
    expect(
      s.call(lead, "team_add", {
        agent: "ada",
        role: "engineer",
        model: "fast",
        instructions: "Build it.",
      }),
    ).toMatchObject({ id: "ada", model: "fast" });
    expect(() => s.call(lead, "team_remove", { agent: "test-builder" })).toThrow(/required/);
    s.call(lead, "team_remove", { agent: "ada" });
    expect(() => s.snapshot({ id: "ada" })).toThrow(/active/);
    expect(() => s.call(lead, "team_add", { agent: "ada", role: "other", model: "fast" })).toThrow(
      /used/,
    );
  });
  it("revokes issued credentials and reassigns active work on replacement, retaining historical authors", () => {
    const { s, staff, open } = fixture();
    staff();
    const key = s.issueKey(tester.id);
    const second = open(),
      old = second.login(key);
    expect(() => s.login(`${key}X`)).toThrow();
    const task = s.call(old, "task_create", {
      title: "Pin down a regression",
      assignee: tester.id,
    });
    s.call(lead, "team_replace", { agent: tester.id, replacement: "beck", model: "judge" });
    expect(() => second.snapshot(old)).toThrow();
    expect(() => s.login(key)).toThrow();
    const view = second.snapshot({ id: "beck" });
    expect(view.members.find((m) => m.id === "beck")).toMatchObject({
      role: "test-builder",
      model: "judge",
    });
    expect(view.tasks).toContainEqual(
      expect.objectContaining({ id: task.id, assignee: "beck", createdBy: tester.id }),
    );
    expect(view.jobs[0]?.agent).toBe("beck");
    expect(() =>
      s.call(lead, "task_update", { task: task.id, revision: task.revision, title: "lost update" }),
    ).toThrow(/revision/);
    s.call(lead, "team_replace", { agent: lead.id, replacement: "chief", model: "planner" });
    expect(() => s.snapshot(lead)).toThrow();
    expect(s.snapshot({ id: "chief" }).members.find((m) => m.id === "chief")?.role).toBe(
      "coordinator",
    );
  });
});

describe("Shared live board", () => {
  it("allows a single claim, enforces ownership and optimistic revisions across independent connections", () => {
    const { s, open, staff } = fixture();
    staff();
    const other = open();
    const c = s.snapshot(tester).cursor;
    const t = s.call(lead, "task_create", {
      title: "Build /a?b",
      description: "Café 🚲",
      tags: ["ux", "ux"],
      metadata: { qa: { browsers: ["firefox"] } },
    });
    expect(t).toMatchObject({ tags: ["ux"], status: "todo", revision: 1 });
    const a = other.call(tester, "task_claim", { task: t.id, revision: t.revision });
    expect(() => s.call(designer, "task_claim", { task: t.id, revision: t.revision })).toThrow(
      /revision/,
    );
    expect(() =>
      s.call(designer, "task_update", { task: t.id, revision: a.revision, status: "done" }),
    ).toThrow(/owner/);
    const b = s.call(tester, "task_update", {
      task: t.id,
      revision: a.revision,
      progress: 40,
      tags: ["qa"],
      metadata: { attempt: 2 },
    });
    expect(b).toMatchObject({
      assignee: tester.id,
      metadata: { attempt: 2, qa: { browsers: ["firefox"] } },
      progress: 40,
    });
    expect(() =>
      other.call(tester, "task_update", { task: t.id, revision: a.revision, progress: 3 }),
    ).toThrow(/revision/);
    const first = other.events(designer, c, 1);
    const next = open().events(designer, first.cursor, 20);
    expect([...first.events, ...next.events].map((e) => e.type)).toEqual([
      "task.created",
      "task.claimed",
      "task.updated",
    ]);
    expect(next.cursor).toBe(s.snapshot(lead).cursor);
    expect(s.events(lead, next.cursor, 10).events).toEqual([]);
  });
  it("enforces dependencies, no cycles, validates input and never moves a cursor for a rejected change", () => {
    const { s, staff } = fixture();
    staff();
    const a = s.call(lead, "task_create", { title: "Design" });
    const b = s.call(lead, "task_create", { title: "Test", dependsOn: [a.id] });
    const cursor = s.snapshot(lead).cursor;
    expect(() =>
      s.call(lead, "task_update", { task: a.id, revision: 1, dependsOn: [b.id] }),
    ).toThrow(/cycle/);
    expect(() => s.call(tester, "task_claim", { task: b.id, revision: 1 })).toThrow(/depend/i);
    expect(() => s.call(lead, "task_create", { title: "   " })).toThrow();
    expect(() => s.call(lead, "task_create", { title: "ghost", dependsOn: [500] })).toThrow();
    expect(() => s.call(lead, "task_create", { title: "spoof", actor: tester.id })).toThrow();
    expect(() => s.call(lead, "task_update", { task: a.id, revision: 1, progress: 101 })).toThrow();
    expect(s.snapshot(lead).cursor).toBe(cursor);
    s.call(lead, "task_update", { task: a.id, revision: 1, status: "done" });
    expect(s.call(tester, "task_claim", { task: b.id, revision: 1 }).status).toBe("in_progress");
  });
  it("records elapsed active time, metered usage, notes and metadata, idempotently and across restarts", () => {
    const { s, staff, advance, open } = fixture();
    staff();
    s.call(lead, "task_create", { title: "Measure" });
    s.call(tester, "task_claim", { task: 1, revision: 1 });
    advance(1200);
    s.call(tester, "task_update", { task: 1, revision: 2, status: "blocked" });
    advance(5000);
    s.call(tester, "task_update", { task: 1, revision: 3, status: "in_progress" });
    const log = {
      task: 1,
      key: "call-1",
      inputTokens: 214,
      outputTokens: 55,
      costUsd: 0.005,
      durationMs: 900,
      note: "TDD red",
      details: { tool: "vitest" },
    };
    s.call(tester, "task_log", log);
    open().call(tester, "task_log", log);
    expect(() => s.call(tester, "task_log", { ...log, inputTokens: 77 })).toThrow(/key/);
    expect(() => s.call(tester, "task_log", { ...log, key: "negative", costUsd: -1 })).toThrow();
    advance(400);
    expect(open().snapshot(lead).tasks[0]?.activeMs).toBe(1600);
    s.call(tester, "task_update", { task: 1, revision: 4, status: "done", result: "Verified" });
    advance(1000);
    const detail = open().call(lead, "task_detail", { task: 1 });
    expect(detail.task).toMatchObject({
      progress: 100,
      activeMs: 1600,
      usage: { durationMs: 900, inputTokens: 214, outputTokens: 55, costUsd: 0.005 },
    });
    expect(detail.logs).toEqual([
      expect.objectContaining({ ...log, model: "fast", agent: tester.id }),
    ]);
  });
});

it("delegates assigned tasks, releases them and respects required roles", () => {
  const { s, staff } = fixture();
  staff();
  expect(() => s.call(lead, "team_models", {})).toThrow();
  expect(() =>
    s.call(lead, "team_add", { agent: "ann", model: "fast", persona: "unknown", role: "tester" }),
  ).toThrow();
  s.call(lead, "team_add", { agent: "ann", model: "fast", role: "developer" });
  const a = s.call(designer, "task_create", {
    title: "Spec",
    assignee: "ann",
    description: "criteria",
  });
  expect(() => s.call(lead, "team_remove", { agent: "ann" })).toThrow(/work/);
  expect(() => s.call(tester, "task_claim", { task: 1, revision: 1 })).toThrow(/available/);
  const x = s.call({ id: "ann" }, "task_delegate", {
    task: a.id,
    revision: a.revision,
    to: tester.id,
    brief: "test",
  });
  expect(s.snapshot(lead).jobs.map((j) => j.agent)).toEqual([tester.id]);
  s.call(lead, "team_remove", { agent: "ann" });
  s.call(tester, "task_delegate", { task: x.id, revision: x.revision });
  expect(s.snapshot(lead).jobs).toEqual([]);
  const updated = s.call(designer, "task_update", {
    task: 1,
    revision: 3,
    title: "New spec",
    status: "in_progress",
    dependsOn: [],
    metadata: { value: 1 },
  });
  expect(updated).toMatchObject({ assignee: designer.id, title: "New spec" });
  expect(() =>
    s.call(lead, "task_update", { task: 1, revision: updated.revision, dependsOn: [2] }),
  ).toThrow(/not found/);
  expect(s.call(lead, "persona_list", {}).personas).toEqual([]);
});
