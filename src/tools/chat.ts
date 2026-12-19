import { z } from "zod";
import { type Context, member } from "../domain.js";
import { visible } from "../store.js";
import type { Channel, Message } from "../types.js";
import { handle, id, page, text, tool } from "./schema.js";

const channelId = text(50).default("squad");
const maxFile = 1024 * 1024;
const attachment = z.strictObject({
  name: text(150).refine(
    (n) => !/[\p{Cc}/\\:]/u.test(n) && n !== "." && n !== "..",
    "Use a simple filename",
  ),
  mime: z
    .string()
    .regex(/^[\w+.-]{1,64}\/[\w+.-]{1,64}$/)
    .default("application/octet-stream"),
  base64: z
    .string()
    .max(4 * Math.ceil(maxFile / 3))
    .optional(),
  text: z.string().max(maxFile).optional(),
});
function channel(ctx: Context, id: string) {
  const ch = ctx.state.channels.find((c) => c.id === id && visible(c, ctx.me.id));
  if (!ch) throw new Error("No accessible channel");
  return ch;
}
export const chatTools = {
  channel_open: tool(
    "Open a private DM by specifying one other member, or a named private group with one or more members. Membership is fixed.",
    { members: z.array(handle).min(1).max(100), name: text(80).optional() },
    "everyone",
    (ctx, a) => {
      const { state: s, me, emit } = ctx;
      const members = [...new Set([me.id, ...a.members])].sort();
      for (const m of members) member(s, m);
      if (members.length < 2 || (!a.name && members.length !== 2))
        throw new Error("Specify a peer or a group name and peers");
      if (!a.name) {
        const dm = s.channels.find(
          (ch) => ch.kind === "dm" && ch.members.join() === members.join(),
        );
        if (dm) return dm;
      }
      const ch: Channel = {
        id: `c${s.channels.length}`,
        kind: a.name ? "group" : "dm",
        members,
        name: a.name ?? members.join(" + "),
      };
      s.channels.push(ch);
      emit("channel.opened", ch.name, undefined, ch.id);
      return ch;
    },
  ),
  chat_send: tool(
    "Send text or a file with either text or base64 content (up to 1 MiB) to the squad or a channel. Chat is informational. Use help_request to wake a teammate.",
    {
      channel: channelId,
      text: text(16000).optional(),
      file: attachment.optional(),
    },
    "everyone",
    (ctx, a) => {
      const { store, me, now, emit } = ctx;
      const ch = channel(ctx, a.channel);
      if (!a.text && !a.file) throw new Error("Provide text or a file");
      const msg: Omit<Message, "id"> = {
        at: now,
        author: me.id,
        channel: ch.id,
        text: a.text ?? "",
      };
      if (a.file) {
        const { name, mime, base64, text } = a.file;
        if ((base64 === undefined) === (text === undefined))
          throw new Error("Specify exactly one of file.text or file.base64");
        const bytes =
          base64 === undefined ? Buffer.from(text!, "utf8") : Buffer.from(base64, "base64");
        if (bytes.length > maxFile || (base64 !== undefined && bytes.toString("base64") !== base64))
          throw new Error("Provide canonical base64 up to 1 MiB");
        const insert = store.db
          .prepare("INSERT INTO files(channel,name,mime,bytes) VALUES(?,?,?,?)")
          .run(ch.id, name, mime, bytes);
        msg.file = { id: Number(insert.lastInsertRowid), name, mime, size: bytes.length };
      }
      const row = store.db
        .prepare("INSERT INTO messages(channel,body) VALUES(?,?)")
        .run(ch.id, JSON.stringify(msg));
      const id = Number(row.lastInsertRowid);
      emit("chat.sent", `Message ${id} in ${ch.name}`, undefined, ch.id);
      return { ...msg, id };
    },
  ),
  chat_read: tool(
    "Read a channel in message order. Use after to resume or latest for the newest page.",
    { channel: channelId, ...page, latest: z.boolean().default(false) },
    "everyone",
    (ctx, a) => {
      const ch = channel(ctx, a.channel);
      const messages = ctx.store.messages(ch.id, a.after, a.limit, a.latest);
      return { channel: ch, messages, cursor: messages.at(-1)?.id ?? a.after };
    },
    true,
  ),
  file_read: tool(
    "Download an authorized chunk (8192 bytes by default). Decode base64, append bytes, and repeat with offset=next until next is null.",
    {
      file: id,
      offset: z.int().nonnegative().max(maxFile).default(0),
      limit: z.int().positive().max(maxFile).default(8192),
    },
    "everyone",
    (ctx, a) => {
      const row = ctx.store.db
        .prepare(
          "SELECT channel,name,mime,length(bytes) AS size,substr(bytes,?,?) AS chunk FROM files WHERE id=?",
        )
        .get(a.offset + 1, a.limit, a.file);
      if (!row || !ctx.state.channels.some((c) => c.id === row.channel && visible(c, ctx.me.id)))
        throw new Error("No accessible file");
      const size = Number(row.size);
      if (a.offset > size) throw new Error("Offset exceeds file length");
      return {
        id: a.file,
        size,
        offset: a.offset,
        next: a.offset + a.limit < size ? a.offset + a.limit : null,
        name: String(row.name),
        mime: String(row.mime),
        base64: Buffer.from((row.chunk ?? []) as Uint8Array).toString("base64"),
      };
    },
    true,
  ),
};
