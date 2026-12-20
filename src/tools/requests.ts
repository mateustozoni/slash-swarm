import { z } from "zod";
import {
  canStart,
  coordinator,
  dropPending,
  enqueue,
  member,
  reopenGoal,
  retire,
  schedule,
  task,
  transition,
  workTask,
} from "../domain.js";
import type { Help, Review } from "../types.js";
import { handle, id, text, tool } from "./schema.js";

export const requestTools = {
  help_request: tool(
    "Ask for help on a public task. Wakes the target (default coordinator) and pauses the owner until answered.",
    { task: id, to: handle.optional(), question: text() },
    "worker",
    ({ state: s, me, now, emit }, a) => {
      const t = workTask(s, a.task),
        to = a.to ?? coordinator(s).id;
      if (to === me.id || member(s, to).role === "critic")
        throw new Error("Choose another teammate");
      const h: Help = { id: s.help.length + 1, task: t.id, from: me.id, to, question: a.question };
      s.help.push(h);
      const alreadyWaiting = s.help.some((r) => r.task === t.id && r.pausesTask && !r.answer);
      if (t.assignee === me.id && (["todo", "in_progress"].includes(t.status) || alreadyWaiting)) {
        h.pausesTask = true;
        dropPending(s, t.id);
        transition(t, "blocked", now);
      }
      enqueue(s, now, { task: t.id, agent: to, kind: "help", brief: h.question, ref: h.id });
      emit("help.requested", `${to} · ${h.question}`, t.id);
      return h;
    },
  ),
  help_answer: tool(
    "Resolve a help request with an actionable answer. Only the target or coordinator may answer.",
    { request: id, answer: text() },
    "worker",
    ({ state: s, me, now, emit }, a) => {
      const h = s.help[a.request - 1];
      if (!h || h.answer || (h.to !== me.id && me.role !== "coordinator"))
        throw new Error("No open request for you");
      h.answer = a.answer;
      h.answeredBy = me.id;
      s.jobs = s.jobs.filter(
        (j) => j.kind !== "help" || j.ref !== h.id || j.startedAt !== undefined,
      );
      const t = task(s, h.task);
      if (
        h.pausesTask &&
        t.status === "blocked" &&
        !s.help.some((r) => r.task === t.id && r.pausesTask && !r.answer)
      ) {
        transition(t, "todo", now);
        schedule(s, t, now, `Resume after help: ${a.answer}`);
      }
      emit("help.answered", a.answer, t.id);
      return h;
    },
  ),
  review_request: tool(
    "Request an independent critic test of the current task revision. Include acceptance criteria and reproduction steps. Requires a coordinator-selected critic model.",
    { task: id, brief: text() },
    "worker",
    ({ state: s, me, emit, now }, a) => {
      const t = workTask(s, a.task);
      if (!s.criticModel) throw new Error("Ask the coordinator to choose a critic model first");
      if (
        !canStart(s, t) ||
        s.reviews.some((r) => r.task === t.id && !r.verdict && !r.error) ||
        s.help.some((h) => h.task === t.id && h.pausesTask && !h.answer)
      )
        throw new Error("Resolve dependencies or outstanding requests first");
      const id = s.reviews.length + 1,
        critic = `critic-${id}`;
      s.members.push({
        id: critic,
        role: "critic",
        model: s.criticModel,
        instructions: "",
        active: true,
      });
      dropPending(s, t.id);
      transition(t, "review", now);
      reopenGoal(s, t, now);
      const r: Review = {
        id,
        task: t.id,
        revision: t.revision,
        requester: me.id,
        critic,
        brief: a.brief,
      };
      s.reviews.push(r);
      enqueue(s, now, { agent: critic, kind: "review", task: t.id, ref: id, brief: a.brief });
      emit("review.requested", `${critic} · ${r.brief}`, t.id);
      return r;
    },
  ),
  review_submit: tool(
    "Submit a verdict with evidence for your assigned review. This retires your one-shot identity.",
    { review: id, verdict: z.enum(["pass", "fail"]), evidence: text() },
    "critic",
    ({ state: s, me, store, now, emit }, a) => {
      const r = s.reviews[a.review - 1];
      if (!r || r.critic !== me.id || r.verdict) throw new Error("Not your open review");
      const t = task(s, r.task);
      r.stale = r.revision !== t.revision;
      r.evidence = a.evidence;
      r.verdict = a.verdict;
      if (!r.stale && a.verdict === "pass") transition(t, "done", now);
      else if (t.status === "review") {
        if (!s.members.some((m) => m.active && m.id === t.assignee)) t.assignee = coordinator(s).id;
        transition(t, "todo", now);
        schedule(
          s,
          t,
          now,
          r.stale
            ? "Review is stale. Recheck the latest revision."
            : `Address review findings: ${a.evidence}`,
        );
      }
      s.jobs = s.jobs.filter((j) => j.agent !== me.id || j.startedAt !== undefined);
      retire(store, me);
      emit("review.submitted", `${a.verdict}${r.stale ? " (stale)" : ""} · ${a.evidence}`, t.id);
      return r;
    },
  ),
};
