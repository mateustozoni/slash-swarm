import { stripVTControlCharacters } from "node:util";
import width from "string-width";
import { expect, it } from "vitest";
import { Dashboard, readFeed, render } from "../src/tui/index.js";
import { designer, fixture, lead, tester } from "./fixture.js";

function live() {
  const { s, staff } = fixture();
  staff();
  s.call(lead, "task_create", {
    title: "Card checkout",
    description: "Recovery on error",
    tags: ["ux", "billing"],
    metadata: { ticket: 709 },
    assignee: tester.id,
  });
  s.call(tester, "task_claim", { task: 1, revision: 1 });
  s.call(tester, "task_update", { task: 1, revision: 2, progress: 62 });
  s.call(tester, "task_log", {
    task: 1,
    key: "b",
    inputTokens: 100,
    outputTokens: 23,
    note: "Caught a regression",
  });
  s.call(tester, "chat_send", { text: "Ready to test" });
  const dm = s.call(tester, "channel_open", { members: [designer.id] });
  s.call(tester, "chat_send", { channel: dm.id, text: "Secret pattern" });
  return { s, ui: new Dashboard() };
}
it("renders worker, message, activity, usage and progress panes without exposing private chats", () => {
  const { s, ui } = live();
  const feed = readFeed(s, lead, ui);
  const screen = render(feed, ui, 122, 32, false).join("\n");
  for (const text of [
    "/swarm",
    "Kestrel",
    "Workers",
    "Task board",
    "Messages",
    "Activity",
    "test-builder",
    "fast",
    "Card checkout",
    "62%",
    "123",
    "Ready to test",
  ])
    expect(screen).toContain(text);
  expect(screen).not.toContain("Secret pattern");
  expect(screen).not.toContain("\x1b");
  expect(render(feed, ui, 120, 30, true).join("\n")).toContain("\x1b[");
});
it("navigates details and channel history and returns actions for typed messages and goals", () => {
  const { s, ui } = live();
  const view = () => readFeed(s, tester, ui);
  const key = (k: string) => ui.key(k, view());
  const screen = () => render(view(), ui, 104, 30, false).join("\n");
  key("2");
  key("return");
  for (const text of ["Recovery on error", "billing", "709", "Caught a regression"])
    expect(screen()).toContain(text);
  key("escape");
  key("c");
  expect(screen()).toContain("Secret pattern");
  key("m");
  key("O");
  key("K");
  key("!");
  key("backspace");
  expect(key("return")).toMatchObject({ kind: "message", value: "OK", channel: "c1" });
  key("n");
  key("Test checkout");
  expect(key("return")).toEqual({ kind: "goal", value: "Test checkout" });
  key("?");
  expect(screen()).toContain("Keyboard");
  key("escape");
  expect(key("q")).toEqual({ kind: "quit" });
});
it("uses exact terminal dimensions, escapes control codes and handles compact navigation", () => {
  const { s, ui } = live();
  const unsafe = "\x1b]0;spoof\x07\x1b[2J🚜漢字é".repeat(30);
  s.call(lead, "chat_send", { text: unsafe });
  const feed = readFeed(s, lead, ui);
  for (const [w, h] of [
    [20, 6],
    [44, 12],
    [70, 20],
    [80, 24],
    [99, 31],
    [140, 44],
  ] as const) {
    for (const k of [
      "1",
      "2",
      "3",
      "4",
      "tab",
      "down",
      "up",
      "return",
      "pagedown",
      "escape",
      "?",
      "escape",
    ]) {
      ui.key(k, feed);
      const lines = render(feed, ui, w, h, true);
      expect(lines).toHaveLength(h);
      expect(lines.every((row) => width(row) === w)).toBe(true);
      expect(stripVTControlCharacters(lines.join(""))).not.toContain("\x07");
      expect(lines.join("")).not.toContain("\x1b]0");
    }
  }
});

it("labels dependencies accurately and keeps message inspection stable while new messages arrive", () => {
  const { s, ui } = live();
  s.call(lead, "task_create", { title: "Ship", dependsOn: [1], assignee: designer.id });
  const feed = () => readFeed(s, lead, ui);
  const screen = () => render(feed(), ui, 102, 30, false).join("\n");
  expect(screen()).toContain("Waiting");
  ui.key("3", feed());
  ui.key("return", feed());
  expect(screen()).toContain("Ready to test");
  s.call(lead, "chat_send", { text: "New message while reading" });
  expect(screen()).toContain("Ready to test");
  expect(screen()).not.toContain("New message while reading");
  ui.key("escape", feed());
  expect(screen()).toContain("New message while reading");
  ui.key("1", feed());
  ui.key("down", feed());
  ui.key("return", feed());
  expect(screen()).toContain("Card checkout");
  ui.key("escape", feed());
  ui.key("4", feed());
  ui.key("return", feed());
  expect(screen()).toContain("task.created");
});
it("shows file names, model mode and a compact assignment summary", () => {
  const { s, ui } = live();
  s.call(lead, "chat_send", { file: { name: "evidence.txt", base64: "T0s=" } });
  const feed = () => readFeed(s, lead, ui);
  const screen = () => render(feed(), ui, 120, 26, false).join("\n");
  expect(screen()).toContain("Read-only");
  ui.key("3", feed());
  ui.key("return", feed());
  expect(screen()).toContain("evidence.txt");
  expect(screen()).toContain("2 bytes");
  ui.key("escape", feed());
  ui.key("M", feed());
  expect(screen()).toContain("Coordinator model");
  ui.key("escape", feed());
  expect(ui.key("r", feed())).toEqual({ kind: "resume" });
  ui.key("left", feed());
  ui.key("home", feed());
  ui.key("end", feed());
  ui.key("n", feed());
  expect(screen()).toContain("New goal");
  ui.key("escape", feed());
  ui.observer = true;
  expect(ui.key("r", feed())).toBeUndefined();
});
