import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Persona } from "./types.js";

export const builtins = new URL("../agents/", import.meta.url);
function files(root: string, folder = ""): string[] {
  return readdirSync(join(root, folder), { withFileTypes: true })
    .flatMap((entry) => {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.name.startsWith(".")) return [];
      if (entry.isDirectory()) return files(root, path);
      return entry.isFile() && path.endsWith(".md") ? [path] : [];
    })
    .sort();
}
function parse(id: string, domain: string, source: string): Persona {
  const header = source.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  const prompt = source.slice(header?.[0].length ?? 0).trim();
  function field(name: string) {
    return header?.[1]
      ?.match(new RegExp(`^${name}:\\s*(.+)$`, "m"))?.[1]
      ?.trim()
      .replace(/^["']|["']$/g, "");
  }
  const heading = /^# (.+)$/m.exec(prompt);
  const lead = prompt
    .slice(heading ? heading.index + heading[0].length : 0)
    .trim()
    .split(/\n\s*\n/)[0];
  const fallback = id
    .split("/")
    .at(-1)!
    .replaceAll("-", " ")
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const name = field("name") ?? heading?.[1]?.trim() ?? fallback;
  return {
    id,
    name,
    domain,
    summary: (field("description") ?? lead ?? "").replace(/\s+/g, " ").slice(0, 320),
    prompt,
  };
}
// Only read explicitly selected trees. No persona frontmatter may set a model or grant tools.
export function discoverPersonas(roots: string[]): Persona[] {
  const seen = new Set<string>(),
    result = new Map<string, Persona>();
  for (const root of roots) {
    const paths = files(root);
    const counts = new Map<string, number>();
    for (const file of paths)
      if (!file.includes("/") && file.includes("-")) {
        const prefix = file.split("-")[0]!;
        counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
      }
    for (const file of paths) {
      const id = file.slice(0, -3);
      if (result.has(id) || id.length > 140 || statSync(join(root, file)).size > 128 * 1024)
        continue;
      const prefix = id.split("-")[0]!;
      const domain = id.includes("/")
        ? id.split("/")[0]!
        : (counts.get(prefix) ?? 0) > 1
          ? prefix
          : "general";
      const p = parse(id, domain, readFileSync(join(root, file), "utf8").replaceAll("\r\n", "\n"));
      const key = p.name.toLowerCase();
      if (!seen.has(key) && p.prompt) {
        result.set(id, p);
        seen.add(key);
      }
    }
  }
  return [...result.values()];
}

// Import immutable skill text, never executable helpers or paths supplied by agents.
export function discoverSkills(root: string): Persona[] {
  const skills: Persona[] = [];
  for (const dir of readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name.startsWith(".")) continue;
    const path = join(root, dir.name, "SKILL.md");
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info?.isFile() || info.size > 256 * 1024) continue;
    const skill = parse(dir.name, "ecc", readFileSync(path, "utf8").replaceAll("\r\n", "\n"));
    if (skill.prompt) skills.push(skill);
  }
  return skills;
}
