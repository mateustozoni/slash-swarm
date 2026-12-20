import { expect, it } from "vitest";
import { beginGoal, claim, finish } from "../src/queue.js";
import { Dashboard, readFeed, render } from "../src/tui/index.js";
import { designer, fixture, lead, tester } from "./fixture.js";

it("never retargets private drafts when the coordinator rotates", () => {
  const { s, staff } = fixture();
  staff();
  s.call(lead, "channel_open", { members: [designer.id] });
  const ui = new Dashboard();
  ui.key("c", readFeed(s, lead, ui));
  ui.key("m", readFeed(s, lead, ui));
  ui.key("private-draft", readFeed(s, lead, ui));
  s.call(lead, "team_replace", { agent: lead.id, replacement: "chief", model: "planner" });
  const after = readFeed(s, { id: "chief" }, ui);
  expect(render(after, ui, 96, 26, false).join("\n")).not.toContain("private-draft");
  expect(ui.key("return", after)).toBeUndefined();
  expect(ui.draft).toBe("");
  expect(ui.note).toMatch(/draft/i);
});

it("reserves all goal lifecycle writes for the scheduler", () => {
  const { s, staff } = fixture();
  staff();
  const root = beginGoal(s, "The goal");
  const ref = { task: root, revision: 1 };
  expect(() => s.call(lead, "task_claim", ref)).toThrow(/goal/);
  expect(() => s.call(lead, "task_update", { ...ref, status: "done" })).toThrow(/goal/);
  expect(() => s.call(lead, "task_delegate", { ...ref, to: tester.id })).toThrow(/goal/);
  expect(() => s.call(tester, "review_request", { task: root, brief: "looks good" })).toThrow(
    /goal/,
  );
  expect(() =>
    s.call(lead, "help_request", { task: root, to: tester.id, question: "test?" }),
  ).toThrow(/goal/);
  expect(() => s.call(lead, "task_create", { title: "Wait for goal", dependsOn: [root] })).toThrow(
    /goal/,
  );
  expect(s.snapshot(lead).tasks[0]?.revision).toBe(1);
});

it("does not expose dependent work before the prerequisite worker settles", () => {
  const { s, staff, open } = fixture();
  staff();
  s.call(lead, "task_create", { title: "Design", assignee: designer.id });
  s.call(lead, "task_create", { title: "Tests", assignee: tester.id, dependsOn: [1] });
  const a = claim(s, 2)!;
  s.call(s.login(a.key), "task_update", { task: 1, revision: 2, status: "done" });
  const other = open();
  expect(claim(other, 2)).toBeUndefined();
  expect(() => other.call(tester, "task_claim", { task: 2, revision: 1 })).toThrow(/depend/i);
  finish(s, a.job.id, { error: "Timed out" });
  expect(claim(other, 2)).toBeUndefined();
  expect(other.snapshot(tester).tasks.map((t) => t.status)).toEqual(["blocked", "todo"]);
});

it("hands off a manual claim exactly once, stopping the old owner's clock", () => {
  const { s, staff, advance } = fixture();
  staff();
  s.call(lead, "task_create", { title: "Claim" });
  s.call(tester, "task_claim", { task: 1, revision: 1 });
  advance(250);
  s.call(lead, "team_replace", { agent: tester.id, replacement: "next", model: "fast" });
  advance(1000);
  expect(s.snapshot(lead)).toMatchObject({
    tasks: [{ assignee: "next", activeMs: 250, status: "todo" }],
    jobs: [{ agent: "next", task: 1 }],
  });
  const a = claim(s, 4)!;
  expect(a.job.agent).toBe("next");
  expect(claim(s, 4)).toBeUndefined();
});
it("wakes only the owner whose own help requests paused the task", () => {
  const { s, staff } = fixture();
  staff();
  s.call(lead, "task_create", { title: "blocked", assignee: tester.id });
  s.call(tester, "task_update", { task: 1, revision: 1, status: "blocked" });
  const unrelated = s.call(designer, "help_request", {
    task: 1,
    to: lead.id,
    question: "Do I need to act?",
  });
  s.call(lead, "help_answer", { request: unrelated.id, answer: "No" });
  expect(s.snapshot(tester)).toMatchObject({
    jobs: [],
    tasks: [{ status: "blocked", revision: 2 }],
  });
  s.call(tester, "task_update", { task: 1, revision: 2, status: "in_progress" });
  for (const to of [lead.id, designer.id])
    s.call(tester, "help_request", { task: 1, to, question: "Which variant?" });
  s.call(lead, "help_answer", { request: 2, answer: "B" });
  expect(s.snapshot(tester).tasks[0]?.status).toBe("blocked");
  s.call(designer, "help_answer", { request: 3, answer: "B" });
  expect(s.snapshot(tester)).toMatchObject({
    jobs: [{ agent: tester.id }],
    tasks: [{ status: "todo" }],
  });
});
it("preserves critic evidence after the original owner retires", () => {
  const { s, staff } = fixture();
  staff();
  s.call(lead, "team_add", { agent: "temp", model: "fast", role: "specialist" });
  s.call(lead, "task_create", { title: "Check", assignee: "temp" });
  s.call({ id: "temp" }, "task_update", { task: 1, revision: 1, status: "done" });
  s.call(lead, "team_remove", { agent: "temp" });
  const r = s.call(tester, "review_request", { task: 1, brief: "verify it" });
  s.call({ id: r.critic }, "review_submit", {
    review: r.id,
    verdict: "fail",
    evidence: "crashes on empty",
  });
  expect(s.snapshot(lead)).toMatchObject({
    reviews: [{ evidence: "crashes on empty" }],
    jobs: [{ agent: lead.id }],
    tasks: [{ assignee: lead.id, status: "todo" }],
  });
});

it("reopens the current goal on independent review and closes it only after a new synthesis", async () => {
  const { s, staff } = fixture();
  staff();
  const { drain } = await import("../src/runner.js");
  beginGoal(s, "First goal");
  const worker = async ({ job, key }: import("../src/queue.js").Assignment) => {
    const a = s.login(key);
    if (job.kind === "plan") s.call(a, "task_create", { title: "Flow", assignee: designer.id });
    if (job.kind === "task")
      s.call(a, "task_update", { task: job.task, revision: 2, status: "done" });
    if (job.kind === "review")
      s.call(a, "review_submit", {
        review: job.ref,
        verdict: "pass",
        evidence: "Checked current revision",
      });
    return { text: "Summary" };
  };
  await drain(s, worker);
  expect(s.snapshot(lead).tasks[0]?.status).toBe("done");
  s.call(tester, "review_request", { task: 2, brief: "Check delivery" });
  expect(s.snapshot(lead).tasks[0]?.status).toBe("review");
  expect((await drain(s, worker)).runs).toBe(2);
  expect(s.snapshot(lead).tasks[0]?.status).toBe("done");
  s.call(lead, "task_create", { title: "More tests", assignee: tester.id });
  expect(s.snapshot(lead).tasks[0]?.status).toBe("review");
  await drain(s, worker);
  beginGoal(s, "Second goal");
  expect(s.snapshot(lead).tasks[0]?.status).toBe("done");
});
it("interprets 100 percent as completion and rejects contradictions instead of resetting to zero", () => {
  const { s } = fixture();
  s.call(lead, "task_create", { title: "Spec" });
  expect(() =>
    s.call(lead, "task_update", { task: 1, revision: 1, progress: 100, status: "blocked" }),
  ).toThrow(/100/);
  expect(s.call(lead, "task_update", { task: 1, revision: 1, progress: 100 })).toMatchObject({
    progress: 100,
    status: "done",
  });
});
