import type { Swarm } from "../swarm.js";
import type { Activity, Actor, Channel, Log, Message, Snapshot } from "../types.js";

export type Panel = 0 | 1 | 2 | 3;
export interface Feed {
  board: Snapshot;
  channel: Channel;
  messages: Message[];
  events: Activity[];
  logs: Log[];
}
export type Action =
  | { kind: "quit" | "resume" }
  | { kind: "goal" | "model"; value: string }
  | { kind: "message"; channel: string; value: string; author: string };
export function work(board: Snapshot) {
  return board.tasks.filter((t) => t.id !== board.goal && (!board.goal || t.goal === board.goal));
}
function items(f: Feed, p: Panel) {
  return ([f.board.members, work(f.board), f.messages, f.events] as const)[p];
}
export function selected(f: Feed, ui: Dashboard, p: Panel) {
  const records = items(f, p);
  if (ui.panel === p && ui.view === "detail" && ui.pinned !== undefined) {
    return records.findIndex((item) => item.id === ui.pinned);
  }
  const count = records.length;
  const index = Math.min(ui.positions[p], Math.max(0, count - 1));
  return p >= 2 ? count - 1 - index : index;
}

export class Dashboard {
  panel: Panel = 0;
  pinned?: number | string;
  write = false;
  positions: [number, number, number, number] = [0, 0, 0, 0];
  channel = 0;
  view: "grid" | "detail" | "goal" | "help" = "grid";
  input?: "message" | "goal" | "model";
  draft = "";
  private destination?: { author: string; channel: string };
  draftChanged(f: Feed) {
    return (
      this.input === "message" &&
      (this.destination?.author !== f.board.self || this.destination?.channel !== f.channel.id)
    );
  }
  offset = 0;
  note = "";
  running = false;
  confirming = false;
  demo = false;
  observer = false;
  readOnly = false;
  key(key: string, f: Feed): Action | undefined {
    if (key === "interrupt") return { kind: "quit" };
    this.note = "";
    if (this.draftChanged(f)) {
      this.input = undefined;
      this.draft = "";
      this.note = "Draft cancelled. Sender or channel changed.";
      return;
    }
    if (this.input) {
      if (key === "escape") {
        this.input = undefined;
        this.draft = "";
      } else if (key === "backspace") this.draft = Array.from(this.draft).slice(0, -1).join("");
      else if (key === "return") {
        const kind = this.input,
          value = this.draft.trim();
        if (!value) return;
        this.input = undefined;
        this.draft = "";
        return kind === "message" ? { kind, ...this.destination!, value } : { kind, value };
      } else if (
        ![
          "up",
          "down",
          "left",
          "right",
          "tab",
          "delete",
          "home",
          "end",
          "pageup",
          "pagedown",
        ].includes(key)
      ) {
        this.draft = (this.draft + key.replace(/\p{Cc}/gu, "")).slice(0, 8000);
      }
      return;
    }
    if (key !== "q") this.confirming = false;
    const step =
      key === "up" || key === "k"
        ? -1
        : key === "down" || key === "j"
          ? 1
          : key === "pageup"
            ? -5
            : key === "pagedown"
              ? 5
              : 0;
    if (this.view !== "grid") {
      if (["q", "escape", "return", "?"].includes(key)) {
        this.view = "grid";
        this.offset = 0;
        this.pinned = undefined;
      } else this.offset = Math.max(0, this.offset + step);
      return;
    }
    const p = this.panel;
    if (key === "q") {
      if (this.running && !this.confirming) {
        this.confirming = true;
        return;
      }
      return { kind: "quit" };
    }
    if (key === "tab" || key === "right") this.panel = ((p + 1) % 4) as Panel;
    if (key === "left" || key === "backtab") this.panel = ((p + 3) % 4) as Panel;
    if (/^[1-4]$/.test(key)) this.panel = (Number(key) - 1) as Panel;
    if (step) {
      const length = items(f, p).length;
      const next = selected(f, this, p) + step;
      this.positions[p] = Math.max(0, Math.min(length - 1, p >= 2 ? length - 1 - next : next));
    }
    if (key === "end" || key === "home") {
      this.positions[p] = (key === "end") === p >= 2 ? 0 : Math.max(0, items(f, p).length - 1);
    }
    if (key === "return" && items(f, p).length) {
      this.pinned = items(f, p)[selected(f, this, p)]?.id;
      this.view = "detail";
    }
    if (key === "g" && f.board.goal) this.view = "goal";
    if (key === "?") this.view = "help";
    if (key === "c") {
      this.panel = 2;
      this.positions[2] = 0;
      this.channel = (this.channel + 1) % f.board.channels.length;
    }
    if (key === "m" && !this.readOnly) {
      this.input = "message";
      this.destination = { author: f.board.self, channel: f.channel.id };
    }
    if (!this.observer && !this.demo && !this.running) {
      if (key === "n") this.input = "goal";
      if (key === "M") this.input = "model";
      if (key === "r") return { kind: "resume" };
    }
  }
}
export function readFeed(s: Swarm, actor: Actor, ui: Dashboard): Feed {
  const board = s.snapshot(actor);
  const channel = board.channels[ui.channel] ?? board.channels[0]!;
  const messages = s.call(actor, "chat_read", {
    channel: channel.id,
    limit: 100,
    latest: true,
  }).messages;
  const events: Activity[] = s.db
    .prepare("SELECT id,body FROM events WHERE channel IS NULL ORDER BY id DESC LIMIT 100")
    .all()
    .reverse()
    .map((row) => ({ ...JSON.parse(String(row.body)), id: Number(row.id) }));
  const feed: Feed = { board, channel, messages, events, logs: [] };
  if (ui.view === "goal" || (ui.view === "detail" && ui.panel === 1)) {
    const id = ui.view === "goal" ? board.goal : work(board)[selected(feed, ui, 1)]?.id;
    if (id) feed.logs = s.call(actor, "task_detail", { task: id }).logs;
  }
  return feed;
}
