import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import xterm from "@xterm/headless";
import { expect, it } from "vitest";
import { Dashboard, readFeed } from "../src/tui/index.js";
import { terminal } from "../src/tui/terminal.js";
import { fixture, lead } from "./fixture.js";

function streams() {
  const stream = new PassThrough();
  const input = Object.assign(stream, {
    isRaw: false,
    setRawMode(value: boolean) {
      input.isRaw = value;
      return input;
    },
  });
  const output = Object.assign(new PassThrough(), { columns: 96, rows: 25 });
  let bytes = "";
  output.on("data", (data) => {
    bytes += data.toString();
  });
  return { input, output, bytes: () => bytes };
}
it("drives a virtual terminal, follows new tasks, composes chat, and restores terminal state on quit", async () => {
  const { s } = fixture();
  const ui = new Dashboard();
  const { input, output, bytes } = streams();
  const writes: string[] = [];
  const done = terminal(
    ui,
    () => readFeed(s, lead, ui),
    async (a) => {
      if (a.kind === "message") writes.push(a.value);
    },
    undefined,
    { input, output },
  );
  expect(input.isRaw).toBe(true);
  input.write("mhello world\r");
  await delay(15);
  expect(writes).toEqual(["hello world"]);
  s.call(lead, "task_create", { title: "Live integration" });
  await delay(350);
  const em = new xterm.Terminal({ cols: 96, rows: 25, allowProposedApi: true });
  await new Promise<void>((done) => em.write(bytes(), done));
  const lines = Array.from({ length: 25 }, (_, i) =>
    em.buffer.active.getLine(i)?.translateToString(true),
  ).join("\n");
  expect(lines).toContain("Live integration");
  expect(lines).toContain("Task board");
  input.write("2\r");
  input.write("\x1b[B");
  output.columns = 60;
  output.emit("resize");
  input.write("q");
  input.write("q");
  await done;
  expect(bytes()).toContain("\x1b[?1049l");
  expect(input.isRaw).toBe(false);
  expect(output.listenerCount("resize")).toBe(0);
  em.dispose();
});
it("cancels a running foreground session only on confirmed quit", async () => {
  const { s } = fixture();
  const ui = new Dashboard();
  const { input, output, bytes } = streams();
  let cancelled = false;
  const done = terminal(
    ui,
    () => readFeed(s, lead, ui),
    async (_, signal) => {
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => {
          cancelled = true;
          resolve();
        }),
      );
    },
    { kind: "resume" },
    { input, output },
  );
  input.write("q");
  expect(bytes()).toContain("Press q again");
  expect(cancelled).toBe(false);
  input.write("q");
  await done;
  expect(cancelled).toBe(true);
  expect(input.isRaw).toBe(false);
});
