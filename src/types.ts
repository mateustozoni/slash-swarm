export const requiredRoles = ["coordinator", "test-builder", "flow-designer"] as const;
export const statuses = ["todo", "in_progress", "blocked", "review", "done"] as const;
export type Status = (typeof statuses)[number];

export interface Actor {
  id: string;
  run?: number;
}
export interface Member {
  id: string;
  role: string;
  model: string | null;
  instructions: string;
  active: boolean;
  persona?: string;
}
export interface Persona {
  id: string;
  name: string;
  domain: string;
  summary: string;
  prompt: string;
}
export interface Usage {
  durationMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
}
export interface Task {
  id: number;
  title: string;
  description: string;
  tags: string[];
  metadata: Record<string, unknown>;
  dependsOn: number[];
  status: Status;
  progress: number;
  result: string;
  assignee: string | null;
  revision: number;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  activeMs: number;
  startedAt: number | null;
  isGoal?: boolean;
  usage: Usage;
  goal?: number;
}
export interface Log {
  task: number;
  key: string;
  agent: string;
  model: string | null;
  at: number;
  source: "manual" | "runner" | "sandbox";
  note?: string;
  details?: Record<string, unknown>;
  durationMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}
export interface Channel {
  id: string;
  name: string;
  kind: "squad" | "dm" | "group";
  members: string[];
}
export interface Attachment {
  id: number;
  name: string;
  mime: string;
  size: number;
}
export interface Message {
  id: number;
  channel: string;
  at: number;
  author: string;
  text: string;
  file?: Attachment;
}
export interface Activity {
  id: number;
  at: number;
  actor: string;
  type: string;
  detail: string;
  task?: number;
  channel?: string;
}
export interface Help {
  id: number;
  task: number;
  from: string;
  to: string;
  question: string;
  pausesTask?: boolean;
  answer?: string;
  answeredBy?: string;
}
export interface Review {
  id: number;
  task: number;
  revision: number;
  critic: string;
  requester: string;
  brief: string;
  verdict?: "pass" | "fail";
  evidence?: string;
  stale?: boolean;
  error?: string;
}
export type JobKind = "task" | "help" | "review" | "plan" | "synthesis";
export interface T3Config {
  coordinatorModel?: string;
  provider: string;
  tier?: string;
  effort?: string;
  parallel: number;
  limit: number;
  sandbox: "off" | "sbx" | "container";
}
export interface Job {
  runtime?: "t3" | "codex";
  t3TaskId?: string;
  id: number;
  kind: JobKind;
  agent: string;
  task: number;
  brief: string;
  ref?: number;
  createdAt: number;
  startedAt?: number;
  leaseUntil?: number;
  model?: string;
}
export interface State {
  t3?: T3Config & { used: number };
  name: string;
  models: string[];
  criticModel: string | null;
  members: Member[];
  tasks: Task[];
  channels: Channel[];
  help: Help[];
  reviews: Review[];
  jobs: Job[];
  sandboxes: {
    name: string;
    agent: string;
    task: number;
    backend: "sbx" | "container";
    startedAt: number;
  }[];
  nextJob: number;
  goal?: number;
}
export interface Snapshot extends State {
  cursor: number;
  now: number;
  self: string;
}
