import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Activity, Actor, Channel, Log, Message, Persona, State, Task } from "./types.js";

function hash(key: string) {
  return createHash("sha256").update(key).digest("hex");
}
export function visible(channel: Channel, id: string) {
  return channel.kind === "squad" || channel.members.includes(id);
}

// The current board is a versioned JSON document. Logs, events, messages and
// blobs stay outside it, so a claim never rewrites conversation history.
export class Store {
  readonly db: DatabaseSync;
  readonly clock: () => number;
  constructor(path: string, clock: () => number = Date.now) {
    this.clock = clock;
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
   CREATE TABLE IF NOT EXISTS board (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER, body TEXT);
   CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, channel TEXT, body TEXT);
   CREATE TABLE IF NOT EXISTS files (id INTEGER PRIMARY KEY, channel TEXT, name TEXT, mime TEXT, bytes BLOB);
   CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, channel TEXT, body TEXT);
   CREATE INDEX IF NOT EXISTS by_channel ON messages(channel,id);
   CREATE TABLE IF NOT EXISTS logs (id INTEGER PRIMARY KEY, task INTEGER, agent TEXT, source TEXT, key TEXT, body TEXT,
     UNIQUE(task,agent,source,key));
   CREATE TABLE IF NOT EXISTS t3_assignments (id TEXT PRIMARY KEY, run INTEGER UNIQUE, joined INTEGER);
   CREATE TABLE IF NOT EXISTS credentials (hash TEXT PRIMARY KEY, agent TEXT, run INTEGER);
   CREATE TABLE IF NOT EXISTS skills (id TEXT PRIMARY KEY, summary TEXT, body TEXT);
   CREATE TABLE IF NOT EXISTS personas (id TEXT PRIMARY KEY, body TEXT);`);
  }
  close() {
    this.db.close();
  }
  atomic<T>(write: boolean, work: () => T): T {
    this.db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  initState(state: State, personas: Persona[], skills: Persona[]) {
    this.atomic(true, () => {
      if (this.db.prepare("SELECT 1 FROM board").get())
        throw new Error("Squad already initialized");
      this.db.prepare("INSERT INTO board VALUES (1,1,?)").run(JSON.stringify(state));
      const insert = this.db.prepare("INSERT INTO personas VALUES (?,?)");
      for (const persona of personas) insert.run(persona.id, JSON.stringify(persona));
      const add = this.db.prepare("INSERT INTO skills VALUES (?,?,?)");
      for (const skill of skills) add.run(skill.id, skill.summary, skill.prompt);
    });
  }
  transaction<T>(write: boolean, work: (state: State, now: number) => T): T {
    return this.atomic(write, () => {
      const row = this.db.prepare("SELECT version,body FROM board").get();
      if (!row) throw new Error("No squad here. Run swarm init first.");
      if (row.version !== 1) throw new Error("Unsupported board version");
      const state: State = JSON.parse(String(row.body));
      state.sandboxes ??= [];
      const result = work(state, this.clock());
      if (write) this.db.prepare("UPDATE board SET body=? WHERE id=1").run(JSON.stringify(state));
      return result;
    });
  }
  key(actor: Actor) {
    const token = randomBytes(32).toString("base64url");
    this.db
      .prepare("INSERT INTO credentials VALUES(?,?,?)")
      .run(hash(token), actor.id, actor.run ?? null);
    return token;
  }
  identity(token: string): Actor {
    const row = this.db.prepare("SELECT agent,run FROM credentials WHERE hash=?").get(hash(token));
    if (!row) throw new Error("Invalid or revoked swarm key");
    return row.run === null
      ? { id: String(row.agent) }
      : { id: String(row.agent), run: Number(row.run) };
  }
  cursor() {
    return Number(this.db.prepare("SELECT coalesce(max(id),0) AS id FROM events").get()!.id);
  }
  append(event: Omit<Activity, "id">) {
    this.db
      .prepare("INSERT INTO events(channel,body) VALUES(?,?)")
      .run(event.channel ?? null, JSON.stringify(event));
  }
  readEvents(channels: Channel[], after: number, limit: number) {
    const rows = this.db
      .prepare(`SELECT id,body FROM events WHERE id>? AND
    (channel IS NULL OR channel IN (SELECT value FROM json_each(?))) ORDER BY id LIMIT ?`)
      .all(after, JSON.stringify(channels.map((c) => c.id)), limit);
    const events: Activity[] = rows.map((row) => ({
      ...JSON.parse(String(row.body)),
      id: Number(row.id),
    }));
    return {
      events,
      cursor: events.length === limit ? events.at(-1)!.id : Math.max(after, this.cursor()),
    };
  }
  messages(channel: string, after: number, limit: number, latest = false): Message[] {
    const rows = this.db
      .prepare(
        `SELECT id,body FROM messages WHERE channel=? AND id>? ORDER BY id ${latest ? "DESC" : "ASC"} LIMIT ?`,
      )
      .all(channel, after, limit);
    if (latest) rows.reverse();
    return rows.map((row) => ({ ...JSON.parse(String(row.body)), id: Number(row.id) }));
  }
  list<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.db
      .prepare(sql)
      .all(...params)
      .map((row) => JSON.parse(String(row.body)));
  }
  record(t: Task, log: Log) {
    const existing = this.list<Log>(
      "SELECT body FROM logs WHERE task=? AND agent=? AND source=? AND key=?",
      t.id,
      log.agent,
      log.source,
      log.key,
    )[0];
    if (existing) {
      if (JSON.stringify({ ...existing, at: log.at, model: log.model }) !== JSON.stringify(log))
        throw new Error("Log key already used with different data");
      return false;
    }
    this.db
      .prepare("INSERT INTO logs(task,agent,source,key,body) VALUES(?,?,?,?,?)")
      .run(t.id, log.agent, log.source, log.key, JSON.stringify(log));
    if (log.source === "sandbox") return true; // Already included in worker runtime.
    for (const field of ["durationMs", "inputTokens", "outputTokens", "costUsd"] as const) {
      const value = log[field];
      if (value !== undefined) t.usage[field] = (t.usage[field] ?? 0) + value;
    }
    return true;
  }
}
