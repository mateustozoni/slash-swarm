import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { discoverPersonas } from "../src/personas.js";
import { Swarm } from "../src/swarm.js";

it("discovers ECC frontmatter and domain Markdown, deduplicates and ignores symlinks", () => {
  const dir = mkdtempSync(join(tmpdir(), "persona-"));
  try {
    mkdirSync(join(dir, "data"));
    writeFileSync(
      join(dir, "data/clean.md"),
      "# Data cleaner\n\nClean input files.\n\n## Scope\n\nOnly CSV.",
    );
    writeFileSync(
      join(dir, "qa-tester.md"),
      "---\nname: coverage\ndescription: Find regressions\nmodel: ignored\n---\n\n## Tests\n\nUse TDD.",
    );
    writeFileSync(join(dir, "qa-builder.md"), "Generate tests");
    writeFileSync(join(dir, "architect.md"), "# Generalist\n\nSolve hard problems.");
    symlinkSync(join(dir, "architect.md"), join(dir, "external.md"));
    const catalog = discoverPersonas([dir, dir]);
    expect(catalog).toHaveLength(4);
    expect(catalog.find((p) => p.id === "data/clean")).toMatchObject({
      domain: "data",
      name: "Data cleaner",
      summary: "Clean input files.",
    });
    expect(catalog.find((p) => p.id === "qa-tester")).toMatchObject({
      domain: "qa",
      name: "coverage",
      summary: "Find regressions",
      prompt: "## Tests\n\nUse TDD.",
    });
    expect(catalog.find((p) => p.id === "architect")?.domain).toBe("general");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("initializes a private squad, issues a key exclusively and loads built-in personas via the CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "squad-"));
  const run = (...args: string[]) =>
    execFileSync(process.execPath, [resolve("dist/cli.js"), ...args, "--home", dir], {
      encoding: "utf8",
      stdio: "pipe",
    });
  try {
    expect(
      run("init", "--name", "Kestrel", "--model", "planner", "--models", "fast,planner"),
    ).toContain("Kestrel");
    expect(() => run("init", "--model", "new")).toThrow(/initialized/);
    const key = join(dir, "test.key");
    run("key", "test-builder", "--out", key);
    expect(statSync(key).mode & 0o777).toBe(0o600);
    expect(() => run("key", "coordinator", "--out", key)).toThrow();
    const s = new Swarm(join(dir, "swarm.sqlite"));
    try {
      const actor = s.login(readFileSync(key, "utf8").trim());
      expect(actor.id).toBe("test-builder");
      expect(s.call(actor, "persona_list", {}).personas.map((p) => p.id)).toEqual(
        expect.arrayContaining(["coordinator", "test-builder", "flow-designer", "critic"]),
      );
      expect(JSON.parse(run("board", "--json")).name).toBe("Kestrel");
    } finally {
      s.close();
    }
    expect(() => run("mcp")).toThrow(/SWARM_KEY/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
