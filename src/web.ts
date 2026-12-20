import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { createRequire } from "node:module";
import { z } from "zod";
import type { Swarm } from "./swarm.js";
import { Dashboard, readFeed, render } from "./tui/index.js";
import type { Actor } from "./types.js";

const integer = z.int().min(0).max(1_000_000);
const requestSchema = z.strictObject({
  cols: z.int().min(38).max(260),
  rows: z.int().min(10).max(90),
  state: z
    .strictObject({
      panel: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
      channel: integer,
      positions: z.tuple([integer, integer, integer, integer]),
      offset: integer,
      view: z.enum(["grid", "goal", "detail", "help"]),
      pinned: z.union([integer, z.string().max(80)]).optional(),
    })
    .optional(),
  key: z
    .enum([
      "1",
      "2",
      "3",
      "4",
      "tab",
      "backtab",
      "up",
      "down",
      "left",
      "right",
      "home",
      "end",
      "pageup",
      "pagedown",
      "return",
      "escape",
      "?",
      "c",
      "g",
    ])
    .optional(),
});
function assets() {
  const require = createRequire(import.meta.url);
  const files = new Map<string, [string, Buffer]>();
  const load = (path: string, mime: string, src: string | URL) =>
    files.set(path, [mime, readFileSync(src)]);
  load("/", "text/html", new URL("../viewer/index.html", import.meta.url));
  for (const file of ["viewer.js", "viewer.css"]) {
    load(
      `/${file}`,
      file.endsWith(".js") ? "text/javascript" : "text/css",
      new URL(`../viewer/${file}`, import.meta.url),
    );
  }
  load("/xterm.js", "text/javascript", require.resolve("@xterm/xterm").replace(/\.js$/, ".mjs"));
  load("/fit.js", "text/javascript", require.resolve("@xterm/addon-fit").replace(/\.js$/, ".mjs"));
  load("/xterm.css", "text/css", require.resolve("@xterm/xterm/css/xterm.css"));
  return files;
}
function getFrame(store: Swarm, actor: Actor, req: z.output<typeof requestSchema>) {
  const ui = Object.assign(new Dashboard(), req.state, { observer: true, readOnly: true });
  if (req.key) ui.key(req.key, readFeed(store, actor, ui));
  const feed = readFeed(store, actor, ui);
  const lines = render(feed, ui, req.cols, req.rows, true);
  const { panel, channel, positions, view, offset, pinned } = ui;
  return {
    state: { panel, channel, positions, view, offset, pinned },
    terminal: `\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[H${lines.map((line, i) => `\x1b[${i + 1};1H${line}`).join("")}`,
  };
}
function trustedOrigin(req: IncomingMessage) {
  const { host, origin } = req.headers;
  if (!host || !/^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/.test(host)) return false;
  return !origin || origin === `http://${host}` || origin === `https://${host}`;
}
export async function webDashboard(store: Swarm, actor: Actor, port: number) {
  store.snapshot(actor);
  const token = randomBytes(24).toString("base64url");
  const expected = Buffer.from(`Bearer ${token}`);
  const files = assets();
  const server = createServer({ requestTimeout: 5000, headersTimeout: 5000 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'self'; form-action 'none'",
    );
    const fail = (status: number) => {
      res.writeHead(status);
      res.end();
    };
    if (!trustedOrigin(req)) return fail(403);
    const file = files.get(req.url ?? "");
    if (req.method === "GET" && file) {
      res.writeHead(200, { "Content-Type": `${file[0]}; charset=utf-8` });
      res.end(file[1]);
      return;
    }
    if (req.method !== "POST" || req.url !== "/frame") return fail(404);
    const actual = Buffer.from(req.headers.authorization ?? "");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return fail(401);
    if (req.headers["content-type"] !== "application/json") return fail(415);
    try {
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) return fail(413);
      }
      const parsed = requestSchema.safeParse(JSON.parse(body));
      if (!parsed.success) return fail(400);
      let frame: ReturnType<typeof getFrame>;
      try {
        frame = getFrame(store, actor, parsed.data);
      } catch {
        return fail(403);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(frame));
    } catch {
      fail(400);
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not bind the viewer");
  return {
    url: `http://127.0.0.1:${address.port}/#${token}`,
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
