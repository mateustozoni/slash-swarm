import { z } from "zod";
import { text, tool } from "./schema.js";

export const skillTools = {
  skill_list: tool(
    "Find trusted ECC skills captured at squad setup. Search names and descriptions. Use the returned next offset for another page.",
    {
      query: text(120).optional(),
      offset: z.int().min(0).default(0),
    },
    "everyone",
    ({ store }, { query, offset }) => {
      const rows = store.db
        .prepare(
          `SELECT id,summary FROM skills WHERE instr(lower(id||' '||summary), lower(?))>0 ORDER BY id LIMIT 31 OFFSET ?`,
        )
        .all(query ?? "", offset);
      return { skills: rows.slice(0, 30), next: rows.length > 30 ? offset + 30 : null };
    },
    true,
  ),
  skill_read: tool(
    "Read one ECC skill by catalog id. Use next as offset to continue. Linked files or helper scripts are not executed.",
    {
      id: text(140),
      offset: z.int().min(0).default(0),
    },
    "everyone",
    ({ store }, { id, offset }) => {
      const entry = store.db.prepare("SELECT body FROM skills WHERE id=?").get(id);
      if (!entry) throw new Error("Unknown skill. Search skill_list first.");
      const body = String(entry.body);
      const end = offset + 12000;
      return { id, text: body.slice(offset, end), next: end < body.length ? end : null };
    },
    true,
  ),
};
