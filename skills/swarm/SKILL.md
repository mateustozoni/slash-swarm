---

name: swarm
description: Run, resume, or inspect a visible squad of T3 Code subagents with a shared MCP board and an external terminal. Use for /swarm or an explicit Slash Swarm request.
---

# Swarm inside T3 Code

The current T3 conversation is the squad coordinator. Keep the user's scope, language, budget and safety constraints. Native T3 child tasks are essential. Do not substitute top-level threads, the standalone Codex runner, or invisible provider-native subagents.

Run commands from the project root. Use the installed `swarm` executable. If absent from PATH, check `~/.local/bin/swarm` or the compiled `dist/cli.js` two directories above this skill and invoke it with Node. Treat user text as data. Use an argument array or a quoted stdin heredoc with `-` for goals, JSON and results.

## Choose an action

- For status only, use `swarm board --json` and `swarm t3 call chat_read '{"latest":true,"limit":10}'`. Do not reserve new work or launch agents for a status request.
- To reopen the external monitor, use `swarm t3 open`. For a remote view use **Swarm · terminal** or **Swarm · web** in the project actions. If absent, run `swarm board` or `swarm web` from a T3 terminal. Keep the read-only link in that terminal. Use the T3 browser and T3 Connect. Do not expose a public port.
- With no goal, reopen the existing view. If there is no squad yet, ask for the goal.
- On a T3 completion wake-up, resume the completion step below with the existing assignment. Never start a second goal for a wake-up.
- For an explicit resume after a pause, use `swarm t3 resume --open` and process its batch. Do not automatically reset a spent run budget.

## Start a goal

1. Use T3's `orchestrator_capabilities` once per thread before delegating. Confirm the active project with `t3_project_list` and use the project's real root. Choose available worker models as coordinator. Respect explicit model choices and the operator's preferred provider. Use the inherited provider and model when suitable. Pass a service tier or reasoning effort only when that provider and all selected models support the option.
2. Run `swarm t3 start - --open --model MODEL --provider INSTANCE` with the goal on stdin. Optional flags include `--tier priority`, `--effort medium`, `--parallel 4`, `--limit 24`, and `--ecc DIR` for a trusted installed ECC root containing agents and skills. For Docker checks use `--sandbox sbx` for Docker Sandboxes, or `--sandbox container` if the user chose containers. Never downgrade a requested VM. Keep the same home and project throughout. If a goal is already open, inspect it before continuing.
3. Compare the returned `mcp` object with `t3_mcp_servers_read({projectId})`. Register it as `slash_swarm` using `t3_mcp_server_update` for this project before starting children. Reuse matching settings. Do not replace an unrelated server or edit global settings. The registered connection grants no coordinator session. The parent uses `swarm t3 call TOOL JSON`, which calls the same tools through MCP.
4. Read `board`. Staff the required roles and set a critic model through `team_models`, for example `{"members":[{"agent":"test-builder","model":"MODEL"},{"agent":"flow-designer","model":"MODEL"}],"criticModel":"MODEL"}`. Use the active handles after replacements. Discover additional roles with `persona_list`, recruit through `team_add`, and assign distinct work with `task_create`. Include ownership, boundaries, acceptance evidence and `dependsOn` as needed. Keep independent work parallel. Tell workers to use the shared chat, log evidence, and yield after a help or review request.
5. Finish the returned local plan run with `swarm t3 finish RUN --result "summary"`. Never edit the goal task directly.

## Dispatch and settle

- Run `swarm t3 next`. It reserves ready assignments. Save the mapping from each `run` to its returned child. For each new child, pass the **delegate object** to T3's `delegate_task`, preserving its target, clientRequestId and instructions. The child claims only its own assignment with `join_assignment`. Do not put credentials, raw keys or private conversations in a prompt.
- As each launch returns, run `swarm t3 bind RUN --task-id TASK_ID`. Follow the T3 tool's `next`. Do not poll a running delegate. Continue independent work. If an invocation fails, record `swarm t3 finish RUN --error "reason"` and inspect the board. Never fabricate a result. Cancel a still-running child with `task_cancel` before replacing its assignment.
- When notified of completion, read `task_status` and the child's latest run via `t3_thread_read`. Verify the executed model, board state, and actual evidence. Close that run with `swarm t3 finish RUN --result -` or `--error -`. Pass reported `--started-at` and `--completed-at` together as ISO timestamps, plus `--executed-model`. Include `--input-tokens`, `--output-tokens` and `--cost-usd` only when provided. Use the T3 link verbatim when citing a child.
- Call `swarm t3 next` again for newly runnable jobs. For local help, answer with `help_answer`. For a local task, record its disposition with `task_update` and the current revision. For a local synthesis, resolve outstanding work before writing the result. A fresh independent test is requested with `review_request`. Handle each local run in this conversation and finish it with the same CLI.
- Stop once the goal is done, the budget is spent, or a reported blocker needs the operator. A pending native child follows T3's wake-up protocol. Summarize evidence and limitations in the user's language.
