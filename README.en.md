# Slash Swarm

**Research Preview** · [Português](README.md) · [Interactive demo](https://mateustozoni.github.io/slash-swarm/?lang=en) · [Releases](https://github.com/mateustozoni/slash-swarm/releases) · [MIT license](LICENSE)

Coordinate coding agents in **T3 Code**. Type `/swarm` and your conversation assigns tasks and chooses a model for each agent. The terminal shows who is working, what the team is discussing, and which changes need review.

```text
/swarm Investigate the checkout failure. Reproduce it, fix the retry flow,
and have a fresh agent test the change.
```

![Slash Swarm terminal demo showing the workers, task board, chat and second review of the checkout fix](docs/terminal.png)

## Try it without model credits

Install the preview with **Node.js 24.14+** and npm, then run the local demo.

```sh
npm install -g https://github.com/mateustozoni/slash-swarm/releases/download/v0.1.0-research-preview.1/slash-swarm-0.1.0-research-preview.1.tgz
swarm demo
```

The demo uses real MCP processes with scripted decisions. Watch one critic flag a duplicate payment attempt and another verify the fix. Press **Enter** to inspect a task and **q** to quit.

## Use it in T3 Code with Codex

On macOS or Linux, link the skill once per user. Check the destination first if you already have a skill named `swarm`.

```sh
mkdir -p "${CODEX_HOME:-$HOME/.codex}/skills"
ln -s "$(npm root -g)/slash-swarm/skills/swarm" "${CODEX_HOME:-$HOME/.codex}/skills/swarm"
```

Open a fresh conversation in your project and send `/swarm` followed by your goal. If the skill is missing from the menu, use `$swarm`. The coordinator registers the project MCP server on first use and opens a terminal monitor. Live agents use your provider account.

| In the T3 conversation | Result                                   |
| ---------------------- | ---------------------------------------- |
| `/swarm status`        | Read progress without starting new work  |
| `/swarm open`          | Reopen the external terminal             |
| `/swarm resume`        | Resume a paused goal                     |
| `/swarm web`           | Find the private, read-only browser view |

## How the squad works

- The coordinator chooses models, assigns work and can replace specialists.
- The flow designer and test builder can exchange files, chat in groups or DMs and request help over MCP.
- Each task records elapsed time, evidence and reported usage. A fresh critic tests a specific revision.

**This preview is experimental.** Start in a test project. Token and cost reporting depends on your provider. Optional Docker guests isolate requested scripts. Other tools retain their T3 permissions.

[Setup and remote access (PT)](docs/guide.md) · [MCP reference (PT)](docs/mcp.md) · [Verification (PT)](docs/verification.md) · [Report an issue](https://github.com/mateustozoni/slash-swarm/issues)
