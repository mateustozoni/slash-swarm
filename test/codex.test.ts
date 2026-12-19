import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { codexWorker } from "../src/codex.js";
import { claim } from "../src/queue.js";
import { fixture, lead, tester } from "./fixture.js";

it("passes the chosen model literally, isolates MCP keys and parses real JSONL event shapes", async () => {
  const { s, dir, staff } = fixture();
  staff();
  s.call(lead, "task_create", { title: "test", assignee: tester.id });
  const run = claim(s, 1)!;
  const script = join(dir, "codex-mock");
  writeFileSync(
    script,
    `#!/usr/bin/env node
let prompt="";process.stdin.setEncoding("utf8");process.stdin.on("data", chunk=>prompt+=chunk);process.stdin.on("end",()=>{
 const args=process.argv.slice(2);
 if(!prompt.includes("test-builder")||!process.env.SWARM_KEY||args.join(" ").includes(process.env.SWARM_KEY))process.exit(2);
 console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:JSON.stringify(args)}}));
 console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:301,cached_input_tokens:256,output_tokens:40}}));
});`,
    { mode: 0o700 },
  );
  const result = await codexWorker({ home: dir, executable: script, write: true, sandbox: "sbx" })(
    run,
    new AbortController().signal,
  );
  expect(result).toMatchObject({ inputTokens: 301, outputTokens: 40, cachedInputTokens: 256 });
  const args: string[] = JSON.parse(result.text!);
  expect(args[args.indexOf("--model") + 1]).toBe("fast");
  expect(args).toEqual(
    expect.arrayContaining(["exec", "--json", "--ephemeral", "workspace-write"]),
  );
  expect(args.join(" ")).toContain("mcp_servers.swarm");
  expect(args.join(" ")).toContain("SWARM_KEY");
  expect(args.join(" ")).toContain('"--sandbox","sbx"');
  expect(args).toContain('mcp_servers.swarm.default_tools_approval_mode="approve"');
  expect(args.join(" ")).not.toMatch(/danger-full-access|approval_policy|dangerously-bypass/);
  expect(args.join(" ")).not.toContain(run.key);
});
it("reports missing executables, malformed output, failures and aborts without leaking child credentials", async () => {
  const { s, dir, staff } = fixture();
  staff();
  s.call(lead, "task_create", { title: "test", assignee: tester.id });
  const run = claim(s, 1)!;
  const script = join(dir, "mock");
  const worker = codexWorker({ home: dir, executable: script });
  const signal = new AbortController().signal;
  expect((await worker(run, signal)).error).toMatch(/ENOENT/);
  for (const program of [
    'console.log("bogus");',
    "console.error(process.env.SWARM_KEY);process.exit(1);",
    'console.log(JSON.stringify({type:"turn.failed",error:{message:"bad model"}}))',
  ]) {
    writeFileSync(script, `#!/usr/bin/env node\n${program}\n`, { mode: 0o700 });
    const result = await worker(run, signal);
    expect(result.error).toBeTruthy();
    expect(result.error).not.toContain(run.key);
  }
  writeFileSync(script, "#!/usr/bin/env node\nsetInterval(()=>{},10000);\n", { mode: 0o700 });
  const stop = AbortSignal.timeout(60);
  expect((await worker(run, stop)).error).toMatch(/abort|time|cancel/i);
});
