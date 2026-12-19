import { z } from "zod";
import { authorize, type Context, context, elapsed, member } from "./domain.js";
import { Store, visible } from "./store.js";
import { chatTools } from "./tools/chat.js";
import { requestTools } from "./tools/requests.js";
import { allowed, model, text, tool } from "./tools/schema.js";
import { skillTools } from "./tools/skills.js";
import { taskTools } from "./tools/tasks.js";
import { checkModel, teamTools } from "./tools/team.js";
import { type Actor, type Persona, requiredRoles, type Snapshot, type State } from "./types.js";

function snapshot({ state, me, store, now }: Context): Snapshot {
  return {
    ...state,
    self: me.id,
    cursor: store.cursor(),
    now,
    members: state.members.filter((m) => m.active),
    channels: state.channels.filter((ch) => visible(ch, me.id)),
    tasks: state.tasks.map((t) => ({ ...t, activeMs: elapsed(t, now) })),
  };
}
export const commands = {
  board: tool(
    "Get your identity, roster, model options, live tasks, queue, help, reviews, accessible channels and event cursor.",
    {},
    "everyone",
    snapshot,
    true,
  ),
  ...teamTools,
  ...skillTools,
  ...taskTools,
  ...chatTools,
  ...requestTools,
};
export type Command = keyof typeof commands;
const init = z.strictObject({ name: text(100), model, models: z.array(model).default([]) });
export function blankState(name: string, model: string | null, models: string[]): State {
  return {
    name,
    models,
    criticModel: null,
    members: requiredRoles.map((role) => ({
      id: role,
      role,
      model: role === "coordinator" ? model : null,
      active: true,
      instructions: "",
    })),
    channels: [{ id: "squad", name: "squad", members: [], kind: "squad" }],
    tasks: [],
    reviews: [],
    help: [],
    jobs: [],
    sandboxes: [],
    nextJob: 1,
  };
}
export class Swarm extends Store {
  init(options: z.input<typeof init>, personas: Persona[] = [], skills: Persona[] = []) {
    const { name, model, models } = init.parse(options);
    checkModel({ models }, model);
    this.initState(blankState(name, model, models), personas, skills);
  }
  issueKey(id: string) {
    return this.transaction(true, (s) => {
      member(s, id);
      return this.key({ id });
    });
  }
  login(token: string) {
    const actor = this.identity(token);
    this.transaction(false, (s, now) => authorize(s, actor, now));
    return actor;
  }
  call<K extends Command>(
    actor: Actor,
    name: K,
    args: unknown,
  ): ReturnType<(typeof commands)[K]["run"]> {
    const def = commands[name];
    return this.transaction(!def.readOnly, (s, now) => {
      const ctx = context(this, s, actor, now);
      if (!allowed(ctx.me.role, def.access)) throw new Error(`Requires ${def.access} access`);
      return def.run(ctx, args) as ReturnType<(typeof commands)[K]["run"]>;
    });
  }
  snapshot(actor: Actor) {
    return this.call(actor, "board", {});
  }
  events(actor: Actor, after: number, limit: number) {
    return this.transaction(false, (s, now) => {
      authorize(s, actor, now);
      return this.readEvents(
        s.channels.filter((ch) => visible(ch, actor.id)),
        after,
        limit,
      );
    });
  }
}
