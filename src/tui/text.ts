import width from "string-width";
export const palette = {
  base: "39",
  quiet: "38;5;245",
  edge: "38;5;240",
  highlight: "1;38;5;79",
  info: "38;5;81",
  done: "38;5;78",
  warning: "38;5;215",
  error: "38;5;210",
  label: "1;39",
  violet: "38;5;141",
};
export type Tone = keyof typeof palette;
export type Part = string | [string, Tone];
export type Row = Part[];
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export function clean(text: string) {
  // Remove C0/C1 (including OSC/CSI initiators) and bidi overrides from all external text.
  return text.replace(/[\p{Cc}\u2028-\u202e\u2066-\u2069]/gu, " ");
}
function prefix(text: string, columns: number) {
  let used = 0,
    end = 0;
  for (const { segment, index } of graphemes.segment(text)) {
    used += width(segment);
    if (used > columns) break;
    end = index + segment.length;
  }
  return text.slice(0, end);
}
export function crop(value: string, columns: number) {
  if (columns < 1) return "";
  const text = clean(value);
  return width(text) <= columns ? text : `${prefix(text, columns - 1)}…`;
}
export function padCell(value: string, columns: number, fill = " ") {
  const text = crop(value, columns);
  return text + fill.repeat(Math.max(0, columns - width(text)));
}
export function wrap(text: string, columns: number) {
  const lines: string[] = [];
  for (let line of text.split("\n")) {
    line = clean(line);
    while (width(line) > columns) {
      const chunk = prefix(line, columns);
      if (!chunk) break;
      const space = chunk.lastIndexOf(" ");
      const cut = space > columns * 0.6 ? space : chunk.length;
      lines.push(line.slice(0, cut));
      line = line.slice(cut).trimStart();
    }
    lines.push(line);
  }
  return lines;
}
export function paint(row: Row, columns: number, color: boolean, selected = false) {
  let str = "",
    remaining = columns;
  for (const part of row) {
    const [source, tone] = typeof part === "string" ? [part, "base" as const] : part;
    const text = crop(source, remaining);
    if (color) str += `\x1b[${selected ? "48;5;23;38;5;231" : palette[tone]}m${text}\x1b[0m`;
    else str += text;
    remaining -= width(text);
    if (remaining <= 0) break;
  }
  const padding = " ".repeat(Math.max(remaining, 0));
  return str + (color && selected ? `\x1b[48;5;23m${padding}\x1b[0m` : padding);
}
export function duration(ms: number) {
  const sec = Math.floor(Math.max(0, ms) / 1000);
  const minutes = Math.floor(sec / 60);
  return minutes >= 60
    ? `${Math.floor(minutes / 60)}h ${minutes % 60}m`
    : `${String(minutes).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}
export function time(ms: number) {
  return new Date(ms).toTimeString().slice(0, 8);
}
export function meter(progress: number, size: number): Row {
  const filled = Math.round((size * progress) / 100);
  return [
    ["━".repeat(filled), "highlight"],
    ["─".repeat(size - filled), "edge"],
  ];
}
