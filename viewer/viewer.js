import { FitAddon } from "/fit.js";
import { Terminal } from "/xterm.js";

const screen = document.querySelector("#screen");
const status = document.querySelector("#status");
const nav = document.querySelector("nav");
const form = document.querySelector("#unlock");
const input = document.querySelector("#code");
const terminal = new Terminal({
  disableStdin: true,
  allowProposedApi: false,
  scrollback: 0,
  fontSize: 14,
  fontFamily: '"SFMono-Regular",Consolas,"Liberation Mono",monospace',
  lineHeight: 1,
  theme: { background: "#0a1015", foreground: "#dcE6ee", selectionBackground: "#224558" },
});
const fit = new FitAddon();
terminal.loadAddon(fit);
let token = location.hash.slice(1) || sessionStorage.getItem("swarm-viewer"),
  state,
  ready = false,
  busy = false;
if (location.hash) history.replaceState(null, "", location.pathname);
const queue = [];
let previous = "";
function layout() {
  if (!ready || screen.hidden) return;
  const before = `${terminal.cols}x${terminal.rows}`;
  terminal.options.fontSize =
    screen.clientWidth < 500 ? Math.max(10, Math.min(13, Math.floor(screen.clientWidth / 24))) : 14;
  fit.fit();
  if (before !== `${terminal.cols}x${terminal.rows}`) {
    terminal.reset();
    previous = "";
  }
}
function lock(message) {
  status.removeAttribute("data-live");
  status.textContent = message;
  form.hidden = false;
  screen.hidden = true;
  nav.hidden = true;
  sessionStorage.removeItem("swarm-viewer");
  token = null;
  state = undefined;
  previous = "";
  queue.length = 0;
}
async function refresh() {
  if (!token || busy) return;
  busy = true;
  try {
    const params = {
      cols: Math.max(38, Math.min(260, terminal.cols)),
      rows: Math.max(10, Math.min(90, terminal.rows)),
      state,
      key: queue.shift(),
    };
    const response = await fetch("/frame", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(5000),
    });
    if (response.status === 401 || response.status === 403)
      return lock("Acesso inválido ou encerrado");
    if (!response.ok) throw new Error();
    const data = await response.json();
    state = data.state;
    if (screen.hidden) {
      sessionStorage.setItem("swarm-viewer", token);
      form.hidden = true;
      screen.hidden = false;
      nav.hidden = false;
      if (!ready) {
        terminal.open(screen);
        ready = true;
      }
      layout();
    }
    status.textContent = "Ao vivo";
    status.setAttribute("data-live", "");
    for (const button of nav.querySelectorAll(".tabs button"))
      button.setAttribute("aria-pressed", String(Number(button.dataset.key) === state.panel + 1));
    if (params.cols !== Math.min(260, terminal.cols) || params.rows !== Math.min(90, terminal.rows))
      return;
    if (previous !== data.terminal) {
      terminal.write(data.terminal);
      previous = data.terminal;
    }
  } catch {
    status.textContent = "Reconectando…";
    status.removeAttribute("data-live");
  } finally {
    busy = false;
    if (queue.length) refresh();
  }
}
form.addEventListener("submit", (event) => {
  event.preventDefault();
  token = input.value.trim().split("#").at(-1);
  input.value = "";
  refresh();
});
function send(key) {
  if (!token || queue.length > 20) return;
  if (["1", "2", "3", "4", "g", "c"].includes(key) && state?.view !== "grid") queue.push("escape");
  queue.push(key);
  refresh();
}
nav.addEventListener("click", (event) => {
  const key = event.target.closest("button")?.dataset.key;
  if (key) send(key);
});
const keys = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Enter: "return",
  Escape: "escape",
  PageDown: "pagedown",
  PageUp: "pageup",
  Home: "home",
  End: "end",
  j: "down",
  k: "up",
  q: "escape",
};
document.addEventListener("keydown", (event) => {
  if (
    screen.hidden ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey ||
    (event.target.closest("button") && event.key === "Enter")
  )
    return;
  const key = Object.hasOwn(keys, event.key)
    ? keys[event.key]
    : /^[1-4gc?]$/.test(event.key)
      ? event.key
      : null;
  if (key) {
    event.preventDefault();
    send(key);
  }
});
new ResizeObserver(() => {
  layout();
  refresh();
}).observe(screen);
setInterval(() => {
  if (!document.hidden) refresh();
}, 900);
refresh();
