import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import { beginGoal, claim, finish, renew, resumeGoal } from "../src/queue.js";
import { drain } from "../src/runner.js";
import { designer, fixture, lead, tester } from "./fixture.js";

it("freezes the dispatched model, fences expired attempts, and meters failures only once", () => {
  const { s, staff, advance, open } = fixture();
  staff();
  s.call(lead, "task_create", { title: "Time me", assignee: tester.id });
  const second = open();
  const first = claim(s, 2)!;
  expect(first.job.model).toBe("fast");
  const old = s.login(first.key);
  expect(claim(second, 2)).toBeUndefined();
  advance(1100);
  expect(renew(s, first.job.id)).toBe(true);
  s.call(lead, "team_models", { members: [{ agent: tester.id, model: "judge" }] });
  expect(() =>
    s.call(lead, "team_replace", { agent: tester.id, replacement: "foo", model: "fast" }),
  ).toThrow(/running/);
  advance(60_000);
  expect(() => second.snapshot(old)).toThrow(/expired/);
  expect(renew(s, first.job.id)).toBe(false);
  expect(claim(second, 2)).toBeUndefined();
  const detail = s.call(lead, "task_detail", { task: 1 });
  expect(detail.task.status).toBe("blocked");
  expect(detail.logs).toMatchObject([
    { model: "fast", source: "runner", details: { outcome: "failed" } },
  ]);
  expect(detail.task.usage.inputTokens).toBeNull();
  expect(finish(s, first.job.id, { text: "late" })).toBe(false);
  s.call(lead, "task_delegate", { task: 1, revision: detail.task.revision, to: tester.id });
  const retry = claim(second, 2)!;
  expect(retry.job.model).toBe("judge");
  expect(retry.job.id).not.toBe(first.job.id);
  expect(() => s.login(first.key)).toThrow();
  advance(400);
  finish(s, retry.job.id, { error: "unavailable", inputTokens: 15, outputTokens: 0 });
  expect(() => s.login(retry.key)).toThrow();
  const done = s.call(lead, "task_detail", { task: 1 });
  expect(done.logs).toHaveLength(2);
  expect(done.logs[1]).toMatchObject({
    durationMs: 400,
    inputTokens: 15,
    outputTokens: 0,
    model: "judge",
  });
});

it("does not run unstaffed seats, blocked dependencies, or two tasks for one worker", () => {
  const { s, staff } = fixture();
  s.call(lead, "task_create", { title: "Flow", assignee: designer.id });
  s.call(lead, "task_create", { title: "Second flow", assignee: designer.id });
  s.call(lead, "task_create", { title: "Test", assignee: tester.id, dependsOn: [1] });
  expect(claim(s, 4)).toBeUndefined();
  staff();
  const run = claim(s, 4)!;
  expect(claim(s, 4)).toBeUndefined();
  s.call(s.login(run.key), "task_update", {
    task: 1,
    revision: 2,
    status: "done",
    result: "Defined",
  });
  finish(s, run.job.id, { text: "Defined" });
  expect(claim(s, 1)?.job.task).toBe(2);
  expect(claim(s, 1)).toBeUndefined();
  expect(claim(s, 2)?.job.task).toBe(3);
});

it("drains an entire goal in parallel, including help, retry after critique, and coordinator synthesis", async () => {
  const { s } = fixture();
  beginGoal(s, "Design and test checkout");
  expect(() => beginGoal(s, "Second")).toThrow();
  const runs: string[] = [];
  let active = 0,
    peak = 0,
    attempt = 0;
  const report = await drain(
    s,
    async ({ job, key, prompt }) => {
      const actor = s.login(key);
      expect(prompt).toContain("Design and test checkout");
      runs.push(job.kind);
      active++;
      peak = Math.max(peak, active);
      const t = s.snapshot(actor).tasks.find((t) => t.id === job.task)!;
      if (job.kind === "plan") {
        s.call(actor, "team_models", {
          members: [
            { agent: tester.id, model: "fast" },
            { agent: designer.id, model: "planner" },
          ],
          criticModel: "judge",
        });
        s.call(actor, "task_create", { title: "Flow", assignee: designer.id });
        s.call(actor, "task_create", { title: "Tests", assignee: tester.id });
      } else if (job.kind === "help") {
        s.call(actor, "help_answer", { request: job.ref, answer: "A card is required" });
      } else if (job.kind === "review") {
        s.call(actor, "review_submit", {
          review: job.ref,
          verdict: attempt === 2 ? "fail" : "pass",
          evidence: "Checked the empty cart",
        });
      } else if (job.kind === "task") {
        if (actor.id === designer.id)
          s.call(actor, "task_update", {
            task: t.id,
            revision: t.revision,
            status: "done",
            result: "Flow defined",
          });
        else if (++attempt === 1)
          s.call(actor, "help_request", { task: t.id, to: designer.id, question: "Need card?" });
        else s.call(actor, "review_request", { task: t.id, brief: "Test cart" });
      }
      await delay(10);
      active--;
      return {
        text: job.kind === "synthesis" ? "Checkout ready" : "sent",
        inputTokens: 10,
        outputTokens: 2,
      };
    },
    { parallel: 2, limit: 15 },
  );
  expect(peak).toBe(2);
  expect(runs[0]).toBe("plan");
  expect(runs.at(-1)).toBe("synthesis");
  expect(report).toMatchObject({ runs: 9, failed: 0 });
  const view = s.snapshot(lead);
  expect(view.jobs).toHaveLength(0);
  expect(view.tasks.map((t) => t.status)).toEqual(["done", "done", "done"]);
  expect(view.tasks[0]?.result).toBe("Checkout ready");
  expect(view.reviews.map((r) => r.critic)).toEqual(["critic-1", "critic-2"]);
  expect(view.tasks.reduce((n, t) => n + (t.usage.inputTokens ?? 0), 0)).toBe(90);
});

it("bounds work, cancels hangs, and never silently completes a task on process exit", async () => {
  const { s, staff } = fixture();
  staff();
  s.call(lead, "task_create", { title: "hang", assignee: tester.id });
  s.call(lead, "task_create", { title: "ok", assignee: designer.id });
  const report = await drain(
    s,
    async (_run, signal) => {
      await delay(2000, undefined, { signal });
      return { text: "timeout" };
    },
    { parallel: 1, limit: 1, timeoutMs: 30 },
  );
  expect(report).toMatchObject({ failed: 1, runs: 1 });
  expect(s.snapshot(lead).jobs).toHaveLength(1);
  const more = await drain(s, async () => ({ text: "exited" }));
  expect(more.failed).toBe(1);
  expect(s.snapshot(lead).tasks.map((t) => t.status)).toEqual(["blocked", "blocked"]);
  expect(s.call(lead, "task_detail", { task: 1 }).logs[0]?.note).toMatch(/time/i);
});

it("recovers failed planning and closes a critic that exits without a verdict", async () => {
  const { s, staff } = fixture();
  expect(() => resumeGoal(s)).toThrow();
  beginGoal(s, "Check dashboard");
  await drain(s, async () => {
    throw new Error("offline");
  });
  expect(s.snapshot(lead).tasks[0]?.status).toBe("blocked");
  staff();
  resumeGoal(s);
  const r = claim(s, 1)!;
  expect(r.job.kind).toBe("plan");
  s.call(lead, "task_create", { title: "Flow", assignee: designer.id });
  s.call(lead, "task_create", { title: "Tests", assignee: tester.id });
  finish(s, r.job.id, { text: "Plan" });
  const req = s.call(lead, "review_request", { task: 2, brief: "Check" });
  const result = await drain(s, async () => ({ text: "did not submit" }));
  expect(result.failed).toBeGreaterThan(0);
  expect(s.snapshot(lead).tasks[0]?.status).toBe("blocked");
  expect(() => s.snapshot({ id: req.critic })).toThrow();
  expect(s.snapshot(lead).reviews[0]?.error).toMatch(/verdict/);
  expect(() => s.call(lead, "review_request", { task: 2, brief: "Retry" })).not.toThrow();
});
