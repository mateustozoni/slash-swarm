import { emitKeypressEvents, type Key } from "node:readline";
import { render } from "./render.js";
import type { Action, Dashboard, Feed } from "./state.js";

type Streams = {
  input: NodeJS.ReadableStream & { isRaw: boolean; setRawMode: (value: boolean) => unknown };
  output: NodeJS.WritableStream & { columns: number; rows: number };
};
type Submit = (action: Action, signal: AbortSignal) => Promise<void>;
const openScreen = "\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[2J";
const closeScreen = "\x1b[0m\x1b[?7h\x1b[?25h\x1b[?1049l";
function keyName(text: string | undefined, key: Key) {
  if (key.ctrl && key.name === "c") return "interrupt";
  if (key.shift && key.name === "tab") return "backtab";
  if (key.name === "enter") return "return";
  if (text && !key.ctrl && !key.meta && !/\p{Cc}/u.test(text)) return text;
  return key.name ?? "";
}

export async function terminal(
  ui: Dashboard,
  read: () => Feed,
  submit: Submit,
  start?: Action,
  { input, output }: Streams = { input: process.stdin, output: process.stdout },
) {
  const controller = new AbortController();
  const { signal } = controller;
  const end = Promise.withResolvers<void>();
  const pending = new Set<Promise<void>>();
  let previous: string[] = [];
  const raw = input.isRaw;
  function quit() {
    controller.abort();
    end.resolve();
  }
  function refresh() {
    if (signal.aborted) return;
    try {
      const frame = render(
        read(),
        ui,
        output.columns || 80,
        output.rows || 24,
        !process.env.NO_COLOR,
      );
      let changed = "";
      for (const [index, line] of frame.entries())
        if (previous[index] !== line) changed += `\x1b[${index + 1};1H${line}`;
      if (changed) output.write(changed);
      previous = frame;
    } catch (error) {
      end.reject(error);
    }
  }
  function resize() {
    previous = [];
    refresh();
  }
  function execute(action: Action) {
    if (action.kind === "quit") return quit();
    const runs = action.kind === "goal" || action.kind === "resume";
    if (runs) ui.running = true;
    const op = submit(action, signal)
      .catch((error) => {
        ui.note = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        if (runs) {
          ui.running = false;
          ui.confirming = false;
        }
        pending.delete(op);
        refresh();
      });
    pending.add(op);
  }
  function press(text: string | undefined, key: Key) {
    if (signal.aborted) return;
    try {
      const action = ui.key(keyName(text, key), read());
      if (action) execute(action);
      refresh();
    } catch (error) {
      end.reject(error);
    }
  }
  const timer = setInterval(refresh, 250);
  try {
    emitKeypressEvents(input);
    input.setRawMode(true);
    input.resume();
    output.write(openScreen);
    input.on("keypress", press);
    input.once("end", quit);
    output.on("resize", resize);
    process.once("SIGTERM", quit);
    process.once("SIGINT", quit);
    process.once("SIGHUP", quit);
    if (start) execute(start);
    refresh();
    await end.promise;
  } finally {
    clearInterval(timer);
    controller.abort();
    process.off("SIGTERM", quit);
    process.off("SIGINT", quit);
    process.off("SIGHUP", quit);
    input.off("keypress", press);
    input.off("end", quit);
    output.off("resize", resize);
    input.setRawMode(raw);
    input.pause();
    output.write(closeScreen);
    await Promise.allSettled(pending);
  }
}
