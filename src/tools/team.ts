import { z } from "zod";
import { type Context, member, retire, schedule, transition } from "../domain.js";
import { type Member, type Persona, requiredRoles, type State } from "../types.js";
import { handle, model, text, tool } from "./schema.js";

export function checkModel(s: Pick<State, "models">, value: string) {
  if (s.models.length && !s.models.includes(value))
    throw new Error("Choose a model from the squad's allowed list");
  return value;
}
function unique(s: State, id: string) {
  if (s.members.some((m) => m.id === id) || /^critic-\d+$/.test(id))
    throw new Error("Handle already used or reserved");
}
function personaExists(ctx: Context, persona?: string) {
  if (persona && !ctx.store.db.prepare("SELECT 1 FROM personas WHERE id=?").get(persona))
    throw new Error("Unknown persona");
}
const options = { model, persona: text(140).optional(), instructions: text(5000).optional() };
export const teamTools = {
  team_models: tool(
    "Choose worker models for future dispatches. Set criticModel before requesting independent tests. Empty model catalog permits any installed model.",
    {
      members: z
        .array(z.strictObject({ agent: handle, model }))
        .max(100)
        .default([]),
      criticModel: model.optional(),
    },
    "coordinator",
    ({ state: s, emit }, a) => {
      if (!a.members.length && !a.criticModel) throw new Error("Choose at least one model");
      for (const entry of a.members) member(s, entry.agent).model = checkModel(s, entry.model);
      if (a.criticModel) s.criticModel = checkModel(s, a.criticModel);
      emit(
        "team.models",
        `Updated model choices for ${[...a.members.map((m) => m.agent), ...(a.criticModel ? ["future critics"] : [])].join(", ")}`,
      );
      return { members: s.members.filter((m) => m.active), criticModel: s.criticModel };
    },
  ),
  team_add: tool(
    "Recruit a new specialist with a unique lowercase handle, purpose and selected model.",
    { agent: handle, role: text(60), ...options },
    "coordinator",
    (ctx, a) => {
      const { state: s, emit } = ctx;
      unique(s, a.agent);
      personaExists(ctx, a.persona);
      if ([...requiredRoles, "critic"].includes(a.role))
        throw new Error("Use team_replace for required seats or review_request for a critic");
      const m: Member = {
        id: a.agent,
        role: a.role,
        model: checkModel(s, a.model),
        active: true,
        instructions: a.instructions ?? "",
        persona: a.persona,
      };
      s.members.push(m);
      emit("team.added", `${m.id} joined as ${m.role}`);
      return m;
    },
  ),
  team_remove: tool(
    "Retire an idle optional member. Hand off unfinished work first.",
    { agent: handle },
    "coordinator",
    ({ state: s, store, emit }, a) => {
      const m = member(s, a.agent);
      if ([...requiredRoles, "critic"].includes(m.role))
        throw new Error("Cannot remove a required seat or a reviewer");
      if (
        s.tasks.some((t) => t.assignee === m.id && t.status !== "done") ||
        s.jobs.some((j) => j.agent === m.id) ||
        s.help.some((h) => !h.answer && [h.to, h.from].includes(m.id))
      )
        throw new Error("Transfer outstanding work first");
      retire(store, m);
      emit("team.removed", `${m.id} retired`);
      return { retired: m.id };
    },
  ),
  team_replace: tool(
    "Rotate a seat atomically. The new handle inherits unfinished work, but no private messages. Wait for running attempts to finish.",
    { agent: handle, replacement: handle, ...options },
    "coordinator",
    (ctx, a) => {
      const { state: s, store, now, emit } = ctx;
      const old = member(s, a.agent);
      if (
        old.role === "critic" ||
        s.jobs.some((j) => j.agent === old.id && j.startedAt !== undefined)
      )
        throw new Error("Cannot replace a running member or a critic");
      unique(s, a.replacement);
      personaExists(ctx, a.persona);
      const m: Member = {
        ...old,
        id: a.replacement,
        model: checkModel(s, a.model),
        instructions: a.instructions ?? old.instructions,
        persona: a.persona ?? old.persona,
      };
      retire(store, old);
      s.members.push(m);
      for (const t of s.tasks)
        if (t.assignee === old.id && t.status !== "done") {
          t.assignee = m.id;
          const claimed = t.status === "in_progress";
          transition(t, claimed ? "todo" : t.status, now);
          if (claimed && !t.isGoal)
            schedule(
              s,
              t,
              now,
              `Continue ${old.id}'s assignment. Read task_detail and preserve existing work.`,
            );
        }
      for (const j of s.jobs) if (j.agent === old.id) j.agent = m.id;
      for (const h of s.help) if (!h.answer && h.to === old.id) h.to = m.id;
      emit("team.replaced", `${m.id} replaces ${old.id} as ${m.role}`);
      return m;
    },
  ),
  persona_list: tool(
    "Browse the local team-builder catalog by domain before recruiting specialists.",
    { domain: text(100).optional() },
    "everyone",
    ({ store }, a) => {
      const personas = store.list<Persona>("SELECT body FROM personas ORDER BY id");
      return {
        personas: personas
          .filter((p) => !a.domain || p.domain === a.domain)
          .map(({ prompt: _, ...p }) => p),
      };
    },
    true,
  ),
};
