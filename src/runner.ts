import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { type Assignment, claim, finish, type Outcome, renew } from "./queue.js";
import type { Swarm } from "./swarm.js";

export type Worker = (run: Assignment, signal: AbortSignal) => Promise<Outcome>;
export const limits = z.strictObject({
  parallel: z.int().min(1).max(32).default(4),
  limit: z.int().min(1).max(500).default(24),
  timeoutMs: z.int().min(1).max(86400000).default(900000),
});
type Options = z.input<typeof limits> & { signal?: AbortSignal };

async function attempt(
  store: Swarm,
  worker: Worker,
  run: Assignment,
  timeout: number,
  parent: AbortSignal,
) {
  const lost = new AbortController();
  const signal = AbortSignal.any([parent, lost.signal, AbortSignal.timeout(timeout)]);
  const heartbeat = setInterval(() => {
    try {
      if (!renew(store, run.job.id)) lost.abort();
    } catch {
      lost.abort();
    }
  }, 5000);
  let output: Outcome;
  try {
    output = await worker(run, signal);
  } catch (error) {
    output = { error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearInterval(heartbeat);
  }
  if (signal.aborted)
    output.error = parent.aborted
      ? "Cancelled by operator"
      : lost.signal.aborted
        ? "Lost worker lease"
        : "Worker timed out";
  return finish(store, run.job.id, output);
}

export async function drain(store: Swarm, worker: Worker, options: Options = {}) {
  const { signal = new AbortController().signal, ...config } = options;
  const { parallel, limit, timeoutMs } = limits.parse(config);
  const active = new Set<Promise<void>>();
  const report = { runs: 0, failed: 0 };
  while (!signal.aborted && report.runs < limit) {
    const run = active.size < parallel ? claim(store, parallel) : undefined;
    if (run) {
      report.runs++;
      const p = attempt(store, worker, run, timeoutMs, signal)
        .then((ok) => {
          if (!ok) report.failed++;
        })
        .finally(() => active.delete(p));
      active.add(p);
    } else if (active.size) {
      // Poll while a live planner can still enqueue parallel work through another process.
      await Promise.race([...active, delay(180)]);
    } else break;
  }
  await Promise.all(active);
  return report;
}
