import { randomUUID } from "node:crypto";
import { authorize, coordinator } from "./domain.js";
import { beginGoal, finish, type Outcome, reserve, resumeGoal } from "./queue.js";
import type { Swarm } from "./swarm.js";
import type { T3Config } from "./types.js";

export function t3Start(s: Swarm, goal: string, config: T3Config) {
  const id = beginGoal(s, goal, config);
  return { goal: id, ...t3Next(s) };
}
export function t3Resume(s: Swarm) {
  const goal = resumeGoal(s, true);
  s.transaction(true, (state) => {
    state.t3!.used = 0;
  });
  return { goal, ...t3Next(s) };
}
function roleFor(role: string) {
  switch (role) {
    case "flow-designer":
      return "design";
    case "test-builder":
      return "test";
    case "critic":
      return "review";
    default:
      return "implementation";
  }
}
function childRequest(
  config: T3Config,
  d: NonNullable<ReturnType<typeof reserve>>,
  assignment: string,
) {
  const { job, role, prompt } = d;
  const task = [
    `T3 squad assignment ${assignment}. First call join_assignment on the slash_swarm MCP server with {"assignment":"${assignment}"}. Check that board.self is ${job.agent}. If the MCP server is missing or binding fails, report that blocker immediately. Never use a local CLI to impersonate another member.`,
    prompt,
    config.sandbox === "off"
      ? ""
      : `When a clean environment is useful, sandbox_exec gives a disposable ${config.sandbox} guest for task ${job.task}. No workspace mount. Use only accessible attachments. Never run a declined guest command on the host.`,
    "Complete only this assignment via the attached swarm MCP. Return a short evidence summary to the parent. Do not start other agents yourself.",
  ]
    .filter(Boolean)
    .join("\n\n");
  return {
    run: job.id,
    agent: job.agent,
    assignment,
    delegate: {
      title: `/swarm · ${job.agent} · #${job.task}`,
      role: roleFor(role),
      task,
      clientRequestId: randomUUID(),
      mode: "async",
      isolation: "shared",
      target: {
        providerInstanceId: config.provider,
        model: job.model,
        options: {
          ...(config.tier ? { serviceTier: config.tier } : {}),
          ...(config.effort ? { reasoningEffort: config.effort } : {}),
        },
      },
    },
  };
}
// The invoking T3 conversation owns delegate_task. No top-level threads or Codex subprocesses here.
export function t3Next(s: Swarm) {
  return s.transaction(true, (state, now) => {
    const config = state.t3;
    if (!config) throw new Error("Start with swarm t3 start");
    const children: ReturnType<typeof childRequest>[] = [];
    let local: { kind: string; run: number; task: number; brief: string } | undefined;
    while (config.used < config.limit) {
      const d = reserve(s, state, now, config.parallel);
      if (!d) break;
      config.used++;
      if (d.role === "coordinator") {
        local = { run: d.job.id, kind: d.job.kind, task: d.job.task, brief: d.job.brief };
        break;
      }
      const assignment = randomUUID();
      s.db.prepare("INSERT INTO t3_assignments(id,run) VALUES(?,?)").run(assignment, d.job.id);
      children.push(childRequest(config, d, assignment));
    }
    const running = state.jobs
      .filter((j) => j.runtime === "t3")
      .map((j) => ({ run: j.id, task: j.task, agent: j.agent, kind: j.kind, taskId: j.t3TaskId }));
    return { local, children, running, remaining: config.limit - config.used };
  });
}
export function joinAssignment(s: Swarm, assignment: string) {
  return s.transaction(true, (state, now) => {
    const row = s.db
      .prepare("UPDATE t3_assignments SET joined=? WHERE id=? AND joined IS NULL RETURNING run")
      .get(now, assignment);
    const j = state.jobs.find((j) => j.id === row?.run && j.runtime === "t3");
    if (!j || j.agent === coordinator(state).id) throw new Error("No unclaimed T3 assignment");
    const actor = { id: j.agent, run: j.id };
    authorize(state, actor, now);
    s.append({
      actor: j.agent,
      at: now,
      task: j.task,
      type: "t3.joined",
      detail: "Connected through T3 Code",
    });
    return actor;
  });
}
export function t3Bind(s: Swarm, run: number, taskId: string) {
  return s.transaction(true, (state, now) => {
    const job = state.jobs.find(
      (j) => j.runtime === "t3" && j.id === run && j.agent !== coordinator(state).id,
    );
    if (
      !job ||
      !taskId.trim() ||
      (job.t3TaskId && job.t3TaskId !== taskId) ||
      state.jobs.some((j) => j.id !== run && j.t3TaskId === taskId)
    )
      throw new Error("Invalid T3 task binding");
    job.t3TaskId = taskId;
    s.append({
      at: now,
      actor: job.agent,
      task: job.task,
      type: "t3.delegated",
      detail: "Linked to T3 subagent",
    });
    return { run, linked: true };
  });
}
export function t3Finish(s: Swarm, id: number, result: Outcome) {
  return { run: id, success: finish(s, id, result, true) };
}
