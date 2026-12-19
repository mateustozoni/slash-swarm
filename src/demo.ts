import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Worker } from "./runner.js";
import type { Command, commands } from "./swarm.js";

export const demoGoal = "Recover checkout after a declined card";
export const demoSquad = {
  name: "Checkout · Demo",
  model: "demo/lead",
  models: ["demo/lead", "demo/fast", "demo/build", "demo/judge"],
};

// Scripted decisions, real per-run MCP sessions. No network or model account is involved.
export function demoWorker(home: string, pace: number): Worker {
  return async ({ job, key }, signal) => {
    const client = new Client({ name: "demo-worker", version: "1" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("../dist/cli.js", import.meta.url)), "mcp", "--home", home],
      env: { SWARM_KEY: key },
      stderr: "pipe",
    });
    async function use<K extends Command>(name: K, args: Record<string, unknown> = {}) {
      const result = await client.callTool({ name, arguments: args }, undefined, { signal });
      if (result.isError) throw new Error(JSON.stringify(result.content));
      return result.structuredContent as ReturnType<(typeof commands)[K]["run"]>;
    }
    async function say(text: string) {
      await use("chat_send", { text });
      if (pace) await delay(pace, undefined, { signal });
    }
    try {
      await client.connect(transport);
      const board = await use("board"),
        t = board.tasks.find((t) => t.id === job.task)!;
      async function edit(patch: Record<string, unknown>) {
        const updated = await use("task_update", { task: t.id, revision: t.revision, ...patch });
        t.revision = updated.revision;
      }
      let text = "Handoff posted";
      if (job.kind === "plan") {
        await use("team_models", {
          members: [
            { agent: "test-builder", model: "demo/fast" },
            { agent: "flow-designer", model: "demo/fast" },
          ],
          criticModel: "demo/judge",
        });
        await use("team_add", {
          agent: "river",
          role: "engineer",
          persona: "engineer",
          model: "demo/build",
        });
        await say(
          "We need a retry path that keeps the cart intact. Flow and tests can start together.",
        );
        const flow = await use("task_create", {
          title: "Map the retry flow",
          description: "Keep cart and shipping details after a decline.",
          tags: ["design"],
          assignee: "flow-designer",
        });
        const checks = await use("task_create", {
          title: "Cover declined payments",
          description: "Write failing checks for retry and duplicate submits.",
          tags: ["TDD", "red"],
          assignee: "test-builder",
        });
        await use("task_create", {
          title: "Implement retry and verify",
          description: "Preserve the cart and prevent duplicate charges.",
          tags: ["checkout"],
          metadata: { priority: "high", acceptance: ["one charge", "same cart"] },
          dependsOn: [flow.id, checks.id],
          assignee: "river",
        });
      } else if (job.kind === "help") {
        await say("Use the same cart ID. A retry starts a new payment attempt.");
        await use("help_answer", {
          request: job.ref,
          answer: "Same cart ID, new payment attempt.",
        });
      } else if (job.kind === "review") {
        const fail = board.reviews.length === 1;
        const evidence = fail
          ? "Two fast taps create two attempts. Disable retry until the request settles."
          : "Rapid taps result in one attempt. Cart contents remain intact.";
        await say(evidence);
        await use("review_submit", { review: job.ref, verdict: fail ? "fail" : "pass", evidence });
      } else if (job.kind === "synthesis") {
        text =
          "Checkout keeps the original cart. The second independent review confirms a single payment attempt on rapid retries.";
        await say("Checkout is ready. Both the decline and rapid retry paths are covered.");
      } else if (job.agent === "flow-designer") {
        await edit({ progress: 45 });
        await say("A decline returns to the payment step. The cart stays visible.");
        const group = await use("channel_open", {
          name: "Checkout QA",
          members: ["test-builder", "coordinator"],
        });
        await use("chat_send", {
          channel: group.id,
          text: "Here is the state transition fixture.",
          file: {
            name: "retry.json",
            mime: "application/json",
            base64: Buffer.from(JSON.stringify({ from: "declined", to: "payment" })).toString(
              "base64",
            ),
          },
        });
        await edit({
          status: "done",
          result: "Keep shipping and cart state. Return focus to payment.",
        });
      } else if (job.agent === "test-builder" && !board.help.length) {
        await edit({ progress: 25 });
        await say("I need the cart identity rule before I can finish the assertions.");
        await use("help_request", {
          to: "flow-designer",
          question: "Does a retry reuse the cart ID?",
          task: t.id,
        });
      } else if (job.agent === "test-builder") {
        await edit({ progress: 80 });
        await say("The new regression check catches a cleared cart after a decline.");
        await use("task_log", {
          task: t.id,
          key: "red",
          note: "RED · cart ID lost after decline",
          details: { cases: 2, failed: 1 },
        });
        await edit({
          status: "done",
          result: "Regression tests specified for state retention and rapid taps.",
        });
      } else {
        const retry = board.reviews.length > 0;
        await edit({ progress: retry ? 90 : 50 });
        await say(
          retry
            ? "Added a guard while the request is pending. Ready for a fresh critic."
            : "Cart preservation now passes. Requesting an independent retry test.",
        );
        await edit({
          progress: retry ? 95 : 75,
          result: retry ? "Guard added for duplicate submissions." : "Retains cart after decline.",
        });
        await use("review_request", {
          task: t.id,
          brief: "Simulate a decline and repeated taps on Retry.",
        });
      }
      return { text, inputTokens: 300 + job.id * 23, outputTokens: 80 + job.id * 11 };
    } finally {
      await client.close();
    }
  };
}
