import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { Swarm } from "../src/swarm.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});
export const lead = { id: "coordinator" },
  tester = { id: "test-builder" },
  designer = { id: "flow-designer" };
export function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "slash-swarm-test-"));
  const path = join(dir, "swarm.sqlite");
  let now = 1_800_000_000_000;
  const open = () => {
    const store = new Swarm(path, () => now);
    cleanup.push(() => store.close());
    return store;
  };
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const s = open();
  s.init({ name: "Kestrel", model: "planner", models: ["planner", "fast", "judge"] });
  function staff() {
    s.call(lead, "team_models", {
      members: [
        { agent: tester.id, model: "fast" },
        { agent: designer.id, model: "planner" },
      ],
      criticModel: "judge",
    });
  }
  return {
    s,
    path,
    dir,
    open,
    staff,
    advance: (ms: number) => {
      now += ms;
    },
    clock: () => now,
  };
}
