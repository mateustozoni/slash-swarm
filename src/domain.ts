import type { Store } from "./store.js";
import type { Actor, Job, Member, State, Status, Task } from "./types.js";

export function member(state: State, id: string) {
  const m = state.members.find((m) => m.id === id && m.active);
  if (!m) throw new Error("No active member with that handle");
  return m;
}
export function coordinator(s: State) {
  return s.members.find((m) => m.active && m.role === "coordinator")!;
}
export function task(state: State, id: number): Task {
  const t = state.tasks[id - 1];
  if (!t) throw new Error("Task not found");
  return t;
}
export function workTask(state: State, id: number) {
  const t = task(state, id);
  if (t.isGoal || id === state.goal)
    throw new Error("Only the scheduler can change a goal. Use a child task instead.");
  return t;
}
export function canStart(state: State, t: Task) {
  return t.dependsOn.every(
    (id) =>
      task(state, id).status === "done" &&
      !state.jobs.some((j) => j.task === id && j.startedAt !== undefined && j.kind !== "help"),
  );
}
export function validateDeps(s: State, t: Task) {
  const pending = [...t.dependsOn],
    seen = new Set<number>();
  while (pending.length) {
    const id = pending.pop()!;
    if (id === t.id) throw new Error("Dependency cycle");
    if (seen.has(id)) continue;
    seen.add(id);
    pending.push(...workTask(s, id).dependsOn);
  }
}
export function authorize(state: State, actor: Actor, now: number) {
  const m = member(state, actor.id);
  if (
    actor.run !== undefined &&
    !state.jobs.some((j) => j.id === actor.run && j.agent === m.id && (j.leaseUntil ?? 0) > now)
  ) {
    throw new Error("Run expired or cancelled");
  }
  return m;
}
export function elapsed(t: Task, now: number) {
  return t.activeMs + (t.startedAt === null ? 0 : Math.max(0, now - t.startedAt));
}
export function transition(t: Task, status: Status, now: number) {
  t.activeMs = elapsed(t, now);
  t.startedAt = status === "in_progress" ? now : null;
  t.status = status;
  if (status === "done") t.progress = 100;
  else if (t.progress === 100) t.progress = 0;
  t.revision++;
  t.updatedAt = now;
}
export function reopenGoal(s: State, t: Task, now: number) {
  if (!t.goal || t.goal !== s.goal || t.status === "done") return;
  const root = task(s, t.goal);
  if (root.status === "done") {
    transition(root, "review", now);
    root.result = "";
  }
}
export function enqueue(
  s: State,
  now: number,
  fields: Pick<Job, "agent" | "task" | "kind" | "brief" | "ref">,
) {
  member(s, fields.agent);
  const job = { ...fields, id: s.nextJob++, createdAt: now };
  s.jobs.push(job);
  return job;
}
export function dropPending(s: State, id: number) {
  s.jobs = s.jobs.filter((j) => j.task !== id || j.kind !== "task" || j.startedAt !== undefined);
}
export function schedule(s: State, t: Task, now: number, brief: string) {
  dropPending(s, t.id);
  if (t.assignee) enqueue(s, now, { agent: t.assignee, task: t.id, kind: "task", brief });
}
export function context(store: Store, state: State, actor: Actor, now: number) {
  const me = authorize(state, actor, now);
  return {
    store,
    state,
    actor,
    me,
    now,
    emit(type: string, detail: string, task?: number, channel?: string) {
      store.append({ at: now, actor: me.id, type, detail, task, channel });
    },
    edit(id: number, revision: number) {
      const t = workTask(state, id);
      if (t.revision !== revision) throw new Error("Stale revision. Read the board and retry.");
      if (me.role !== "coordinator" && (t.assignee ?? t.createdBy) !== me.id)
        throw new Error("Only the owner or coordinator can edit this task");
      return t;
    },
  };
}
export type Context = ReturnType<typeof context>;
export function retire(store: Store, m: Member) {
  m.active = false;
  store.db.prepare("DELETE FROM credentials WHERE agent=?").run(m.id);
}
