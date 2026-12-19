import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import type { Snapshot } from "../src/types.js";

const cli = resolve("dist/cli.js");
it("runs a deterministic demo with real stdio MCP workers and no credentials", () => {
  const data = execFileSync(process.execPath, [cli, "demo", "--json"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH },
    stdio: "pipe",
    timeout: 20000,
  });
  const board: Snapshot = JSON.parse(data);
  expect(board.name).toContain("Demo");
  expect(board.tasks.length).toBeGreaterThanOrEqual(4);
  expect(board.tasks.every((t) => t.status === "done")).toBe(true);
  expect(board.tasks[0]?.result).toMatch(/checkout/i);
  expect(board.help[0]?.answer).toBeTruthy();
  expect(board.reviews.map((r) => r.verdict)).toEqual(["fail", "pass"]);
  expect(board.jobs).toHaveLength(0);
  expect(board.tasks.some((t) => (t.usage.outputTokens ?? 0) > 0)).toBe(true);
}, 25000);
it("provides the literal slash command for interactive shells without changing dotfiles", () => {
  const snippet = execFileSync(process.execPath, [cli, "shell"], { encoding: "utf8" });
  expect(snippet).toContain("function /swarm");
  const help = execFileSync("bash", ["--noprofile", "--norc", "-c", `${snippet}\n/swarm --help`], {
    encoding: "utf8",
  });
  expect(help).toMatch(/demo/);
  expect(help).toMatch(/resume/);
});
