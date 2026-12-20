# Slash Swarm

Use `skills/swarm/SKILL.md` for an explicit swarm request. The user-facing T3 coordinator stays in the initiating conversation. The harness also has a separate standalone Codex runner.

| Responsibility                                         | Route                                           |
| ------------------------------------------------------ | ----------------------------------------------- |
| Staffing, model decisions, unblock work and synthesize | `agents/coordinator.md`                         |
| User journeys, dependencies and acceptance criteria    | `agents/flow-designer.md`                       |
| Reproducers, tests and measured evidence               | `agents/test-builder.md`                        |
| Scoped implementation                                  | `agents/engineer.md` or a discovered specialist |
| Fresh independent verdict                              | `agents/critic.md`                              |

Use the board as persistent memory. Start from its cursor. Send private material to the intended channel only. Keep evidence and usage on the relevant task. Read the next assignment from the coordinator. Never copy another worker's identity or credentials.

For changes to the harness itself, use `npm ci`, write the failing check first, and run `npm run check`. The optional `npm run test:codex` uses an installed Codex CLI and a local fixture. Keep working state, keys and provider data out of Git.
