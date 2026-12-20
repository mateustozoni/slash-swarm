import width from "string-width";
import { canStart } from "../domain.js";
import type { Activity, Member, Message, Status, Task } from "../types.js";
import { type Dashboard, type Feed, type Panel, selected, work } from "./state.js";
import { crop, duration, meter, padCell, paint, type Row, type Tone, time, wrap } from "./text.js";

const states: Record<Status, [string, Tone]> = {
  todo: ["○ Ready", "quiet"],
  in_progress: ["● Active", "info"],
  blocked: ["! Blocked", "error"],
  review: ["◇ Review", "warning"],
  done: ["✓ Done", "done"],
};
const labels = ["Workers", "Task board", "Messages", "Activity"];
function assigned(f: Feed, m: Member) {
  const jobs = f.board.jobs.filter((j) => j.agent === m.id);
  const run = jobs.find((j) => j.startedAt !== undefined);
  const current = f.board.tasks.find((t) => t.assignee === m.id && t.status === "in_progress");
  const box = f.board.sandboxes.find((b) => b.agent === m.id);
  const label = box
    ? box.backend === "sbx"
      ? "VM"
      : "Docker"
    : run
      ? `● #${run.task}`
      : current
        ? `● #${current.id}`
        : !m.model
          ? "setup"
          : jobs.length
            ? "queued"
            : "idle";
  const tone: Tone = box
    ? "violet"
    : run || current
      ? "info"
      : !m.model || jobs.length
        ? "warning"
        : "quiet";
  return { label, tone, model: run?.model ?? m.model ?? "choose model", run };
}
function workerRows(f: Feed, m: Member, w: number, tall: boolean): Row[] {
  const { label, tone, model, run } = assigned(f, m);
  if (!tall) {
    const name = Math.min(16, Math.floor(w * 0.48));
    return [
      [
        [padCell(m.id, name), "label"],
        [padCell(label, 8), tone],
        [model, "quiet"],
      ],
    ];
  }
  return [
    [
      [padCell(m.id, w - 8), "label"],
      [label, tone],
    ],
    [
      [padCell(model, w - 8), "quiet"],
      [run ? duration(f.board.now - run.startedAt!) : "", "info"],
    ],
  ];
}
function displayState(f: Feed, t: Task): [string, Tone] {
  if (t.status === "todo" && !canStart(f.board, t)) return ["◌ Waiting", "warning"];
  if (t.status === "todo" && t.assignee && !f.board.members.find((m) => m.id === t.assignee)?.model)
    return ["◌ No model", "warning"];
  return states[t.status];
}
function taskRows(f: Feed, t: Task, w: number, tall: boolean): Row[] {
  const [status, tone] = displayState(f, t),
    who = t.assignee ?? "open";
  const value = `${t.progress}%`.padStart(4);
  if (tall)
    return [
      [
        [padCell(`#${t.id}`, 5), "quiet"],
        [padCell(t.title, w - 10), "label"],
        [value, tone],
      ],
      [
        "     ",
        [padCell(status, 11), tone],
        [padCell(who, w - 22), "quiet"],
        [duration(t.activeMs), "quiet"],
      ],
    ];
  const owner = w >= 51 ? 15 : 0;
  return [
    [
      [padCell(`#${t.id}`, 5), "quiet"],
      [padCell(t.title, w - 20 - owner), "label"],
      [padCell(who, owner), "quiet"],
      [padCell(status, 11), tone],
      [value, tone],
    ],
  ];
}
function messageRows(m: Message, w: number, tall: boolean): Row[] {
  const text = m.text + (m.file ? `  ↳ ${m.file.name}` : "");
  if (tall) {
    const body = wrap(crop(text, (w - 2) * 4), w - 2);
    return [
      [[time(m.at), "quiet"], "  ", [m.author, "info"]],
      ...body
        .slice(0, 4)
        .map(
          (line, i): Row => ["  ", i === 3 && body.length > 4 ? crop(`${line} …`, w - 2) : line],
        ),
    ];
  }
  return [
    [
      [time(m.at).slice(0, 5), "quiet"],
      " ",
      [crop(m.author, Math.floor(w / 3)), "info"],
      "  ",
      text,
    ],
  ];
}
function eventRows(e: Activity, w: number, tall: boolean): Row[] {
  const who = e.task ? `#${e.task} · ${e.actor}` : e.actor;
  const tone: Tone =
    e.type === "run.failed"
      ? "error"
      : e.type === "run.finished"
        ? "done"
        : e.type.startsWith("review")
          ? "warning"
          : "violet";
  const title = e.type.replace(".", " ");
  if (tall)
    return [[[time(e.at), "quiet"], "  ", [title, tone], "  ", who], [[`  ${e.detail}`, "quiet"]]];
  return [
    [
      [time(e.at).slice(0, 5), "quiet"],
      " ",
      [padCell(title, Math.min(17, Math.floor(w / 2))), tone],
      who,
    ],
  ];
}
function panelData(f: Feed, ui: Dashboard, p: Panel, w: number, h: number) {
  const { board: b, channel } = f;
  const tasks = work(b);
  const count = [b.members.length, tasks.length, f.messages.length, f.events.length][p]!;
  const tall = h >= 6 && (p >= 2 || count * 2 <= h);
  const size = tall ? 2 : 1;
  const capacity = Math.floor(h / size);
  const chosen = selected(f, ui, p);
  const start = Math.max(0, Math.min(count - capacity, chosen - Math.floor(capacity / 2)));
  const lines: { row: Row; focus: boolean }[] = [];
  const prefix = ["#", "@", "+"];
  const name =
    p === 2
      ? ` ${prefix[["squad", "dm", "group"].indexOf(channel.kind)]}${channel.name}`
      : ` · ${count}`;
  if (p === 2 && count && tall) {
    // Lay out complete messages around the selection. The default selection follows the newest.
    const add = (i: number, prepend: boolean) => {
      const rows = messageRows(f.messages[i]!, w - 3, true);
      if (lines.length + rows.length > h) return false;
      const focus = ui.panel === p && i === chosen;
      const block = rows.map((row, index) => ({
        row: [focus && !index ? "▸ " : "  ", ...row],
        focus,
      }));
      if (prepend) lines.unshift(...block);
      else lines.push(...block);
      return true;
    };
    for (let i = chosen; i >= 0; i--) if (!add(i, true)) break;
    for (let i = chosen + 1; i < count; i++) if (!add(i, false)) break;
  } else {
    for (let i = start; i < Math.min(start + capacity, count); i++) {
      const rows =
        p === 0
          ? workerRows(f, b.members[i]!, w - 3, tall)
          : p === 1
            ? taskRows(f, tasks[i]!, w - 3, tall)
            : p === 2
              ? messageRows(f.messages[i]!, w - 3, tall)
              : eventRows(f.events[i]!, w - 3, tall);
      const focus = ui.panel === p && i === chosen;
      for (const [index, row] of rows.entries())
        lines.push({ row: [focus && !index ? "▸ " : "  ", ...row], focus });
    }
  }
  if (!count) {
    const empty = [
      "Waiting for workers…",
      ui.observer ? "No tasks yet." : "Press n to start a goal.",
      ui.readOnly ? "No messages yet." : "No messages yet. Press m to write.",
      "No activity yet.",
    ];
    lines.push({ row: [[`  ${empty[p]}`, "quiet"]], focus: false });
  }
  return { title: ` ${p + 1}  ${labels[p]}${name} `, lines };
}
function frame(
  title: string,
  lines: { row: Row; focus: boolean }[],
  w: number,
  h: number,
  color: boolean,
  focus: boolean,
) {
  const tone: Tone = focus ? "highlight" : "edge";
  const edge = paint([["│", tone]], 1, color);
  const name = crop(title, w - 4);
  const top = paint(
    [
      ["╭─", tone],
      [name, focus ? "highlight" : "label"],
      [`${"─".repeat(w - 3 - width(name))}╮`, tone],
    ],
    w,
    color,
  );
  const bottom = paint([[`╰${"─".repeat(w - 2)}╯`, tone]], w, color);
  const middle = Array.from({ length: h - 2 }, (_, i) => {
    const item = lines[i];
    return edge + paint(item?.row ?? [], w - 2, color, item?.focus) + edge;
  });
  return [top, ...middle, bottom];
}
function panel(f: Feed, ui: Dashboard, p: Panel, w: number, h: number, color: boolean) {
  const { title, lines } = panelData(f, ui, p, w - 2, h - 2);
  return frame(title, lines, w, h, color, ui.panel === p);
}

function details(f: Feed, ui: Dashboard, w: number, h: number, color: boolean) {
  const rows: Row[] = [];
  const body = (text: string, tone: Tone = "base") => {
    for (const line of wrap(text, w - 6)) rows.push(["  ", [line, tone]]);
  };
  const heading = (name: string) => {
    rows.push([]);
    body(name, "highlight");
  };
  let title = labels[ui.panel]!;
  const index = selected(f, ui, ui.panel);
  if (ui.view === "help") {
    title = "Keyboard shortcuts";
    body("1–4    Focus workers, task board, messages or activity");
    body("Tab    Next panel     Shift+Tab    Previous panel");
    body("↑ ↓    Select a row   Home / End   Jump to an edge");
    body("Enter  Inspect the selection       g  Goal and synthesis");
    body(
      ui.readOnly
        ? "c      Cycle visible channels"
        : `c      Cycle visible channels      m  Write as ${f.board.self}`,
    );
    if (!ui.observer && !ui.demo) {
      heading("Run controls");
      body("n      Enter a new goal            r  Resume queued work");
      body("M      Choose the coordinator model for future turns");
      body("Running a goal uses your local Codex CLI account.", "warning");
    }
    heading("Session");
    body("Esc    Close details or cancel input");
    if (!ui.readOnly) {
      body("q      Exit. While running, press twice to cancel and exit.");
      body("Ctrl+C Stop foreground workers and exit.");
    }
  } else if (ui.view === "detail" && index < 0) {
    body("This entry has left the live view. Press Esc to return.", "quiet");
  } else if (ui.view === "goal" || ui.panel === 1) {
    const t =
      ui.view === "goal" ? f.board.tasks.find((t) => t.id === f.board.goal) : work(f.board)[index];
    if (t) {
      title = `#${t.id}  ${t.title}`;
      const u = t.usage;
      body(
        `${displayState(f, t)[0]}  ·  ${t.progress}%  ·  ${t.assignee ?? "open"}  ·  revision ${t.revision}`,
        displayState(f, t)[1],
      );
      body(t.description || t.title);
      if (t.result) {
        heading("Result");
        body(t.result);
      }
      heading("Accounting");
      body(
        `Active ${duration(t.activeMs)}  ·  Metered ${duration(u.durationMs)}  ·  Input ${u.inputTokens ?? "—"}  ·  Output ${u.outputTokens ?? "—"}  ·  USD ${u.costUsd ?? "—"}`,
      );
      if (t.tags.length) body(`Tags  ${t.tags.join(" · ")}`);
      if (t.dependsOn.length) body(`Requires  ${t.dependsOn.map((i) => `#${i}`).join(", ")}`);
      if (Object.keys(t.metadata).length) body(JSON.stringify(t.metadata, null, 2), "quiet");
      for (const h of f.board.help.filter((h) => h.task === t.id)) {
        heading(`Help  ·  ${h.from} → ${h.to}`);
        body(h.question);
        body(h.answer ?? "Open", "info");
      }
      for (const r of f.board.reviews.filter((r) => r.task === t.id)) {
        heading(
          `${r.critic}  ·  ${r.verdict ?? (r.error ? "error" : "reviewing")}  ·  rev ${r.revision}${r.stale ? " (outdated)" : ""}`,
        );
        body(r.brief);
        body(r.evidence ?? r.error ?? "Waiting for evidence", "quiet");
      }
      if (f.logs.length) heading("Work log");
      for (const item of f.logs) {
        body(`${time(item.at)}  ${item.agent} · ${item.model ?? "—"} · ${item.source}`, "info");
        if (item.note) body(item.note);
        if (item.source === "runner" && item.details) {
          body(
            `${item.details.kind} · ${item.details.outcome} · ${duration(item.durationMs ?? 0)} · ${item.inputTokens ?? "—"} in / ${item.outputTokens ?? "—"} out`,
            "quiet",
          );
        } else if (item.details) body(JSON.stringify(item.details), "quiet");
      }
    }
  } else if (ui.panel === 0) {
    const m = f.board.members[index];
    if (m) {
      const info = assigned(f, m);
      title = m.id;
      body(`${m.role}  ·  ${info.model}  ·  ${info.label}`, info.tone);
      if (m.instructions) body(m.instructions);
      heading("Assignments");
      const tasks = f.board.tasks.filter((t) => t.assignee === m.id);
      if (!tasks.length) body("No tasks assigned.", "quiet");
      for (const t of tasks) body(`#${t.id}  ${states[t.status][0]}  ${t.title}`);
      heading("Recent activity");
      for (const e of f.events
        .filter((e) => e.actor === m.id)
        .reverse()
        .slice(0, 20))
        body(`${time(e.at)}  ${e.type}  ${e.detail}`);
    }
  } else if (ui.panel === 2) {
    const m = f.messages[index];
    if (m) {
      title = f.channel.name;
      body(`${time(m.at)}  ${m.author}`, "info");
      body(m.text);
      if (m.file) {
        heading("Attachment");
        body(`#${m.file.id}  ${m.file.name}  ·  ${m.file.size} bytes  ·  ${m.file.mime}`);
      }
    }
  } else {
    const e = f.events[index];
    if (e) {
      title = e.type;
      body(`${time(e.at)}  ${e.actor}${e.task ? `  #${e.task}` : ""}`, "violet");
      body(e.detail);
    }
  }
  const start = Math.min(ui.offset, Math.max(0, rows.length - h + 2));
  const hint = rows.length > h - 2 ? `  ·  ${start + 1}–${start + h - 2}/${rows.length}` : "";
  return frame(
    ` ${title}${hint} `,
    rows.slice(start).map((row) => ({ row, focus: false })),
    w,
    h,
    color,
    true,
  );
}

function header(f: Feed, ui: Dashboard, w: number, color: boolean) {
  const b = f.board,
    tasks = work(b),
    root = b.tasks.find((t) => t.id === b.goal);
  const done = tasks.filter((t) => t.status === "done").length;
  const blocked = tasks.filter((t) => t.status === "blocked").length;
  const percent = tasks.length
    ? Math.floor(tasks.reduce((sum, t) => sum + t.progress, 0) / tasks.length)
    : 0;
  const active = b.jobs.filter((j) => j.startedAt !== undefined).length;
  const tokens = b.tasks.reduce(
    (n, t) => n + (t.usage.inputTokens ?? 0) + (t.usage.outputTokens ?? 0),
    0,
  );
  const known = b.tasks.some((t) => t.usage.inputTokens !== null || t.usage.outputTokens !== null);
  const status = active
    ? `● ${active} running`
    : root?.status === "blocked"
      ? "! Blocked"
      : root?.status === "done"
        ? "✓ Complete"
        : ui.running
          ? "● Running"
          : "○ Idle";
  const metric =
    w >= 70
      ? `${known ? tokens.toLocaleString("en-US") : "—"} tokens  ·  ${b.jobs.length - active} queued  `
      : "";
  const badge =
    w < 78
      ? ""
      : ui.demo
        ? "Offline · "
        : ui.observer
          ? "Observer · "
          : ui.write
            ? "Write · "
            : "Read-only · ";
  const titleWidth = w - 12 - width(metric + status + badge);
  const bar = Math.max(4, Math.min(30, w - 35));
  const goal = root?.description ?? (ui.observer ? "Live squad board" : "Press n to enter a goal");
  return [
    paint(
      [
        [" /swarm  ", "highlight"],
        [badge, ui.write && !ui.demo ? "warning" : "quiet"],
        [padCell(b.name, titleWidth), "label"],
        [metric, "quiet"],
        [status, root?.status === "blocked" ? "error" : "highlight"],
      ],
      w,
      color,
    ),
    paint(
      [
        [" Goal    ", "quiet"],
        [goal, "label"],
      ],
      w,
      color,
    ),
    paint(
      [
        " ",
        ...meter(percent, bar),
        [`  ${percent}%`, "highlight"],
        [`  ·  ${done}/${tasks.length} done`, "base"],
        blocked ? [`  ·  ${blocked} blocked`, "error"] : ["", "quiet"],
        root
          ? [
              `  ·  ${duration((root.status === "done" ? root.updatedAt : b.now) - root.createdAt)}`,
              "quiet",
            ]
          : "",
      ],
      w,
      color,
    ),
  ];
}
function footer(f: Feed, ui: Dashboard, w: number, color: boolean) {
  let row: Row;
  if (ui.confirming)
    row = [
      [" Press q again to stop foreground workers and exit. Any other key returns.", "warning"],
    ];
  else if (ui.draftChanged(f)) row = [[" Draft cancelled. Sender or channel changed.", "warning"]];
  else if (ui.input) {
    const prompt =
      ui.input === "goal"
        ? "New goal"
        : ui.input === "model"
          ? "Coordinator model"
          : `${f.board.self} → ${f.channel.name}`;
    const size = Math.max(1, w - width(prompt) - 6);
    const tail = Array.from(ui.draft).slice(-size).join("");
    row = [[` ${prompt} › `, "highlight"], tail, ["▏", "highlight"]];
  } else if (ui.note) row = [[` ${ui.note}`, "warning"]];
  else if (ui.view !== "grid")
    row = [[" Esc", "highlight"], " back    ↑↓ scroll    PgUp/PgDn page"];
  else if (w < 76)
    row = [
      ui.readOnly
        ? " ↑↓ select · ↵ open · c chat · ? help"
        : " 1–4 pane · ↵ open · c chat · ? help · q quit",
    ];
  else
    row = [
      [" Tab", "highlight"],
      " focus   ↑↓ select   ↵ open   c channel   ",
      ui.readOnly ? "" : "m chat   ",
      ...(w >= 98 ? ["g goal   "] : []),
      ...(w >= 110 && !ui.demo && !ui.observer ? ["n new   r resume   "] : []),
      ["?", "highlight"],
      ui.readOnly ? " keys   Esc back" : " keys   q quit",
    ];
  return paint(row, w, color);
}
export function render(f: Feed, ui: Dashboard, w: number, h: number, color = true): string[] {
  if (w < 38 || h < 10) {
    return Array.from({ length: h }, (_, i) =>
      paint(
        [i === 0 ? "/swarm" : i === 1 ? "Resize to 38×10" : i === 2 ? "q  Quit" : ""],
        w,
        color,
      ),
    );
  }
  const lines = header(f, ui, w, color),
    height = h - 4;
  if (ui.view !== "grid") lines.push(...details(f, ui, w, height, color));
  else if (w < 76 || h < 16) {
    lines.push(
      paint(
        (w < 52 ? ["Team", "Tasks", "Chat", "Events"] : labels).map((s, i) => [
          ` ${i + 1} ${s} `,
          ui.panel === i ? "highlight" : "quiet",
        ]),
        w,
        color,
      ),
    );
    lines.push(...panel(f, ui, ui.panel, w, height - 1, color));
  } else {
    const top = Math.min(
      Math.ceil(height * 0.54),
      Math.max(8, 2 * Math.max(f.board.members.length, work(f.board).length) + 2),
    );
    for (const [p, q, left, rows] of [
      [0, 1, Math.max(30, Math.floor(w * 0.35)), top],
      [2, 3, Math.floor(w * 0.59), height - top],
    ] as const) {
      const a = panel(f, ui, p, left, rows, color),
        b = panel(f, ui, q, w - left - 1, rows, color);
      lines.push(...a.map((part, i) => `${part} ${b[i]}`));
    }
  }
  lines.push(footer(f, ui, w, color));
  return lines;
}
