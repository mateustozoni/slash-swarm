import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultHome, main } from "../src/cli.js";
import { claim } from "../src/queue.js";
import { Swarm } from "../src/swarm.js";
import { lead, tester } from "./fixture.js";

let dir: string;
let output: string[];
const startExit = process.exitCode;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "swarm-cli-"));
  output = [];
  vi.stubEnv("SWARM_HOME", dir);
  vi.stubEnv("SWARM_KEY", undefined);
  vi.stubEnv("SWARM_MODEL", undefined);
  vi.stubEnv("SWARM_ECC_ROOT", undefined);
  vi.spyOn(console, "log").mockImplementation((s) => output.push(String(s)));
});
afterEach(() => {
  process.exitCode = startExit;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it("issues scoped files, rejects invalid bootstrap and never prints key data", async () => {
  expect(defaultHome("/one/app")).not.toBe(defaultHome("/two/app"));
  await main(["--help"]);
  await main(["shell"]);
  expect(output[1]).toContain("function /swarm");
  await expect(main(["unknown"])).rejects.toThrow(/command/);
  await expect(main(["board"])).rejects.toThrow(/No squad/);
  await expect(main(["run"])).rejects.toThrow(/goal/);
  await expect(main(["init"])).rejects.toThrow(/model/);
  await main(["init", "--model", "a", "--models", "a,b", "--name", "Coverage"]);
  const key = join(dir, "worker.key");
  await expect(main(["key"])).rejects.toThrow();
  await expect(main(["key", "unknown", "--out", key])).rejects.toThrow();
  expect(existsSync(key)).toBe(false);
  await main(["key", "test-builder", "--out", key]);
  expect(statSync(key).mode & 0o777).toBe(0o600);
  expect(statSync(join(dir, "swarm.sqlite")).mode & 0o777).toBe(0o600);
  await main(["board", "--key-file", key, "--json"]);
  expect(JSON.parse(output.at(-1)!)).toMatchObject({ name: "Coverage", self: tester.id });
  expect(output.join(" ")).not.toContain(readFileSync(key, "utf8").trim());
  await expect(main(["mcp"])).rejects.toThrow(/SWARM_KEY/);
  await expect(main(["work", "--key-file", key, "--json"])).rejects.toThrow(/operator/);
  await expect(main(["resume", "--plain"])).rejects.toThrow(/Nothing/);
  await main(["work", "--json"]);
  await main(["board", "--plain"]);
  expect(output.at(-1)).toContain("Live squad board");
});
it("validates run limits before creating a goal", async () => {
  await main(["init", "--model", "m"]);
  await expect(main(["run", "No partial work", "--limit", "0", "--plain"])).rejects.toThrow();
  await main(["board", "--json"]);
  expect(JSON.parse(output.at(-1)!).tasks).toHaveLength(0);
});
it("applies local skills and personas as data, with coordinator-selected models", async () => {
  const ecc = join(dir, "ecc");
  mkdirSync(join(ecc, "agents"), { recursive: true });
  mkdirSync(join(ecc, "skills/tdd-workflow"), { recursive: true });
  writeFileSync(
    join(ecc, "agents/db-expert.md"),
    "---\nname: data-expert\nmodel: ignored\ndescription: Check SQL\n---\n\nReview data modeling.",
  );
  writeFileSync(
    join(ecc, "skills/tdd-workflow/SKILL.md"),
    "---\nname: tdd-workflow\ndescription: Test first\n---\n\n# TDD\n\nRun the red test.",
  );
  symlinkSync(join(ecc, "skills/tdd-workflow"), join(ecc, "skills/redirect"));
  await main(["init", "--model", "a", "--models", "a,b", "--ecc", ecc]);
  rmSync(ecc, { recursive: true });
  const s = new Swarm(join(dir, "swarm.sqlite"));
  try {
    const catalog = s.call(lead, "persona_list", {});
    expect(catalog.personas.some((p) => p.id === "db-expert")).toBe(true);
    expect(s.call(tester, "skill_list", { query: "test" }).skills).toEqual([
      { id: "tdd-workflow", summary: "Test first" },
    ]);
    expect(s.call(tester, "skill_read", { id: "tdd-workflow" }).text).toContain("Run the red test");
    expect(() => s.call(tester, "skill_read", { id: "../../bad" })).toThrow();
    expect(() => s.call(tester, "skill_read", { id: "redirect" })).toThrow();
    s.call(lead, "team_add", { agent: "db", role: "designer", persona: "db-expert", model: "b" });
    s.call(lead, "task_create", { title: "Review schema", assignee: "db" });
    const run = claim(s, 1)!;
    expect(run.prompt).toContain("Review data modeling.");
    expect(run.prompt).toContain("skill_read");
    expect(run.job.model).toBe("b");
  } finally {
    s.close();
  }
});
it("shows a plain demo summary and leaves the current workspace untouched", async () => {
  await main(["slash", "demo", "--plain"]);
  expect(output.join(" ")).toContain("Checkout keeps the original cart");
  expect(existsSync(join(dir, "swarm.sqlite"))).toBe(false);
}, 20000);
it("runs and resumes a goal through the shell path and reports an interrupted coordinator", async () => {
  vi.stubEnv("PATH", dir); // No configured or paid provider for this test.
  vi.stubEnv("SWARM_MODEL", "plan");
  await main([
    "slash",
    "Check the cart",
    "--parallel",
    "2",
    "--limit",
    "4",
    "--timeout",
    "1",
    "--json",
  ]);
  expect(JSON.parse(output.at(-1)!).tasks[0]).toMatchObject({
    status: "blocked",
    title: "Check the cart",
  });
  await main(["resume", "--json"]);
  expect(JSON.parse(output.at(-1)!).tasks[0].revision).toBeGreaterThan(3);
  expect(process.exitCode).toBe(1);
});

it("selects a sandbox explicitly and refuses unknown modes without launching work", async () => {
  await expect(main(["sandbox", "--sandbox", "host"])).rejects.toThrow(/sbx|container/);
  await expect(main(["sandbox", "--sandbox", "off"])).rejects.toThrow(/disabled/);
  vi.stubEnv("PATH", dir);
  await expect(main(["sandbox", "--sandbox", "sbx"])).rejects.toThrow(/ENOENT/);
  expect(existsSync(join(dir, "swarm.sqlite"))).toBe(false);
});
