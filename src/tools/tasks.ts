import { z } from "zod";
import {
  type Context,
  canStart,
  dropPending,
  elapsed,
  member,
  reopenGoal,
  schedule,
  task,
  transition,
  validateDeps,
  workTask,
} from "../domain.js";
import { type Log, statuses, type Task } from "../types.js";
import { handle, id, metadata, ref, text, tool } from "./schema.js";

const tags = z.array(text(48)).max(40);
const dependsOn = z.array(id).max(100);
const title = text(200);
const description = z.string().max(12000);
const fields = {
  title,
  description: description.default(""),
  tags: tags.default([]),
  metadata: metadata.default({}),
  dependsOn: dependsOn.default([]),
  assignee: handle.optional(),
};
const createSchema = z.strictObject(fields);
export function createTask(ctx: Context, a: z.input<typeof createSchema>) {
  const { state: s, me, emit, now } = ctx;
  const opts = createSchema.parse(a);
  if (a.assignee && member(s, a.assignee).role === "critic")
    throw new Error("A critic can only review");
  const t: Task = {
    id: s.tasks.length + 1,
    title: a.title,
    description: opts.description,
    tags: [...new Set(a.tags)],
    metadata: opts.metadata,
    dependsOn: [...new Set(a.dependsOn)],
    assignee: a.assignee ?? null,
    revision: 1,
    status: "todo",
    progress: 0,
    result: "",
    createdAt: now,
    updatedAt: now,
    createdBy: me.id,
    activeMs: 0,
    startedAt: null,
    goal: s.goal,
    usage: { durationMs: 0, inputTokens: null, outputTokens: null, costUsd: null },
  };
  s.tasks.push(t);
  validateDeps(s, t);
  reopenGoal(s, t, now);
  if (t.assignee) schedule(s, t, now, t.description || t.title);
  emit("task.created", t.title, t.id);
  return t;
}

const count = z.int().min(0).max(1e12).optional();
export const taskTools = {
  task_create: tool(
    "Create a shared task. Setting assignee queues it for that worker once its dependencies are done. Omit assignee for an open claim.",
    fields,
    "worker",
    createTask,
  ),
  task_claim: tool(
    "Claim an unassigned or personally assigned task and start its timer now.",
    ref,
    "worker",
    ({ state: s, me, now, emit }, a) => {
      const t = workTask(s, a.task);
      if (t.revision !== a.revision) throw new Error("Stale revision");
      if (t.status !== "todo" || (t.assignee && t.assignee !== me.id))
        throw new Error("Task is not available");
      if (!canStart(s, t)) throw new Error("Finish dependencies first");
      dropPending(s, t.id);
      t.assignee = me.id;
      transition(t, "in_progress", now);
      emit("task.claimed", t.title, t.id);
      return t;
    },
  ),
  task_delegate: tool(
    "Assign or retry a task on another member, or release it by omitting to. The runner consumes these assignments.",
    { ...ref, to: handle.optional(), brief: text().optional() },
    "worker",
    (ctx, a) => {
      const { state: s, now, emit } = ctx,
        t = ctx.edit(a.task, a.revision);
      if (
        s.jobs.some(
          (j) =>
            j.task === t.id &&
            j.kind === "task" &&
            j.startedAt !== undefined &&
            j.id !== ctx.actor.run,
        )
      )
        throw new Error("Task is running");
      if (a.to && member(s, a.to).role === "critic") throw new Error("Use review_request");
      t.assignee = a.to ?? null;
      transition(t, "todo", now);
      reopenGoal(s, t, now);
      schedule(s, t, now, a.brief ?? (t.description || t.title));
      emit("task.delegated", `${t.title} → ${a.to ?? "open"}`, t.id);
      return t;
    },
  ),
  task_update: tool(
    "Edit the current revision. Metadata merges by key, tags replace. Mark blocked to pause timing and done to finish.",
    {
      ...ref,
      title: title.optional(),
      description: description.optional(),
      tags: tags.optional(),
      metadata: metadata.optional(),
      dependsOn: dependsOn.optional(),
      progress: z.int().min(0).max(100).optional(),
      status: z.enum(statuses).optional(),
      result: text(16000).optional(),
    },
    "worker",
    (ctx, a) => {
      const { state: s, now, emit } = ctx,
        t = ctx.edit(a.task, a.revision);
      if (a.title) t.title = a.title;
      if (a.description !== undefined) t.description = a.description;
      if (a.tags) t.tags = [...new Set(a.tags)];
      if (a.metadata) t.metadata = metadata.parse({ ...t.metadata, ...a.metadata });
      if (a.dependsOn) {
        t.dependsOn = [...new Set(a.dependsOn)];
        validateDeps(s, t);
      }
      if (a.progress !== undefined) t.progress = a.progress;
      if (a.result) t.result = a.result;
      const status = a.status ?? (a.progress === 100 ? "done" : t.status);
      if (a.progress === 100 && status !== "done")
        throw new Error("100% progress requires status done");
      if (["in_progress", "review", "done"].includes(status) && !canStart(s, t))
        throw new Error("Finish dependencies first");
      if (
        status === "done" &&
        (s.reviews.some((r) => r.task === t.id && !r.verdict && !r.error) ||
          s.help.some((h) => h.task === t.id && h.pausesTask && !h.answer))
      )
        throw new Error("Resolve the outstanding request first");
      if (status === "in_progress" && !t.assignee) t.assignee = ctx.me.id;
      if (status !== "todo") dropPending(s, t.id);
      transition(t, status, now);
      reopenGoal(s, t, now);
      emit("task.updated", `${t.title} · ${status}`, t.id);
      return t;
    },
  ),
  task_log: tool(
    "Append an idempotent note or external usage to a task. Supply a unique key. Runner time and provider tokens are metered automatically.",
    {
      task: id,
      key: text(128),
      durationMs: count,
      inputTokens: count,
      outputTokens: count,
      costUsd: z.number().min(0).max(1e9).optional(),
      note: text().optional(),
      details: metadata.optional(),
    },
    "everyone",
    ({ state: s, store, me, actor, emit, now }, a) => {
      const t = task(s, a.task),
        model = s.jobs.find((j) => j.id === actor.run)?.model ?? me.model;
      const entry: Log = { ...a, at: now, model, agent: me.id, source: "manual" };
      const recorded = store.record(t, entry);
      if (recorded) emit("task.logged", a.note ?? "Usage recorded", t.id);
      return { recorded, usage: t.usage };
    },
  ),
  task_detail: tool(
    "Read a task, help, reviews and the most recent usage and work logs.",
    { task: id, limit: z.int().min(1).max(500).default(100) },
    "everyone",
    ({ state: s, store, now }, a) => {
      const t = task(s, a.task);
      return {
        task: { ...t, activeMs: elapsed(t, now) },
        help: s.help.filter((h) => h.task === t.id),
        reviews: s.reviews.filter((r) => r.task === t.id),
        logs: store
          .list<Log>("SELECT body FROM logs WHERE task=? ORDER BY id DESC LIMIT ?", t.id, a.limit)
          .reverse(),
      };
    },
    true,
  ),
};
