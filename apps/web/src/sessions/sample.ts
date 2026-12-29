import type { PermissionMode } from "../permissions";
import type { QueueEntry } from "./data";
import { contextLimit, sampleAgents, sampleSettings, type ItemDraft, type SampleSet } from "./mock";
import type { ContextFigure, Project, Session, SessionState } from "./model";
import { sampleFolderTree } from "./sample-folders";
import { sampleLinks } from "./sample-links";
import { sampleRequests, sampleScripts, sampleTimelines } from "./sample-timelines";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

export const sampleProjects: readonly Project[] = [
  {
    machine: "local",
    id: "whaleshark",
    name: "whaleshark",
    path: "/home/dev/code/whaleshark",
    trust: "trusted",
    sharedKey: "github.com/acme/whaleshark",
    address: "https://github.com/acme/whaleshark.git",
  },
  {
    machine: "local",
    id: "api-gateway",
    name: "api-gateway",
    path: "/home/dev/code/api-gateway",
    trust: "ask",
    sharedKey: "github.com/acme/api-gateway",
    address: "git@github.com:acme/api-gateway.git",
  },
  {
    machine: "local",
    id: "docs-site",
    name: "docs-site",
    path: "/home/dev/code/docs-site",
    trust: "untrusted",
    sharedKey: "folder:docs-site",
  },
];

interface Draft {
  parent?: string;
  startedBy?: string;
  id: string;
  project: string;
  title: string;
  state: SessionState;
  activity: number;
  worktree?: Session["worktree"];
  unread?: boolean;
  pinned?: number;
  snoozed?: number;
  archived?: number;
}

const drafts: readonly Draft[] = [
  {
    id: "s01",
    startedBy: "s20",
    project: "whaleshark",
    title: "Implement SSH tunnel reconnect",
    state: "needs-you",
    activity: 11 * minute,
    unread: true,
  },
  {
    id: "s02",
    parent: "s11",
    startedBy: "s11",
    project: "api-gateway",
    title: "Fix rate-limit retry headers",
    state: "needs-you",
    activity: 20 * minute,
  },
  {
    id: "s03",
    project: "whaleshark",
    title: "Sign release builds",
    state: "needs-you",
    activity: 40 * minute,
    unread: true,
  },
  {
    id: "s04",
    worktree: { branch: "ws/migration", state: "ready" },
    project: "api-gateway",
    title: "Run the vendored migration scripts",
    state: "needs-you",
    activity: 55 * minute,
    pinned: 3 * day,
  },
  {
    id: "s05",
    worktree: { branch: "ws/release", state: "ready" },
    project: "whaleshark",
    title: "Release checklist v0.0.1",
    state: "idle",
    activity: 1 * hour,
    pinned: 2 * hour,
  },
  {
    id: "s06",
    startedBy: "s02",
    worktree: { branch: "ws/openapi", state: "ready" },
    project: "api-gateway",
    title: "Update OpenAPI spec",
    state: "done",
    activity: 3 * hour,
    pinned: 1 * day,
    unread: true,
  },
  {
    id: "s07",
    project: "whaleshark",
    title: "Add virtualised diff scroll",
    state: "working",
    activity: 3 * minute,
  },
  {
    id: "s08",
    project: "api-gateway",
    title: "Index repo search tokens",
    state: "working",
    activity: 30_000,
  },
  {
    id: "s09",
    parent: "s05",
    startedBy: "s05",
    worktree: { branch: "ws/audit", state: "ready" },
    project: "whaleshark",
    title: "Audit WebSocket reconnects",
    state: "done",
    activity: 14 * minute,
    unread: true,
  },
  {
    id: "s10",
    project: "api-gateway",
    title: "Benchmark Postgres pooler",
    state: "error",
    activity: 22 * minute,
    unread: true,
  },
  {
    id: "s11",
    parent: "s05",
    startedBy: "s05",
    project: "whaleshark",
    title: "",
    state: "working",
    activity: 35 * minute,
  },
  {
    id: "s12",
    project: "whaleshark",
    title:
      "Investigate why the terminal worker drops output after a long-running build finishes on a slow machine",
    state: "stopped",
    activity: 2 * hour,
  },
  {
    id: "s13",
    worktree: { branch: "ws/ci", state: "missing" },
    project: "whaleshark",
    title: "Tune CI cache keys",
    state: "done",
    activity: 5 * hour,
  },
  {
    id: "s14",
    worktree: { branch: "ws/memory", state: "removed" },
    project: "api-gateway",
    title: "Review container memory limits",
    state: "idle",
    activity: 1 * day,
  },
  {
    id: "s15",
    project: "whaleshark",
    title: "Draft the settings window copy",
    state: "stopped",
    activity: 3 * day,
  },
  {
    id: "s16",
    project: "api-gateway",
    title: "Trace slow health checks",
    state: "done",
    activity: 9 * day - minute,
  },
  {
    id: "s17",
    project: "whaleshark",
    title: "Profile the sidebar render",
    state: "error",
    activity: 2 * day,
    snoozed: 4 * minute,
  },
  {
    id: "s18",
    project: "api-gateway",
    title: "Follow up on the TLS renewal",
    state: "done",
    activity: 4 * day,
    snoozed: 2 * day,
    unread: true,
  },
  {
    id: "s19",
    project: "whaleshark",
    title: "Prototype the command palette",
    state: "done",
    activity: 6 * day,
    archived: 1 * hour,
  },
  {
    id: "s20",
    project: "whaleshark",
    title: "Set up the workspace",
    state: "done",
    activity: 12 * day,
    archived: 10 * day,
  },
  {
    id: "s21",
    project: "api-gateway",
    title: "Rotate the staging keys",
    state: "stopped",
    activity: 8 * day,
    archived: 5 * day,
  },
  {
    id: "s22",
    project: "api-gateway",
    title: "Split the auth middleware",
    state: "done",
    activity: 15 * day,
    archived: 14 * day,
  },
  {
    id: "s23",
    project: "whaleshark",
    title: "Choose the icon set",
    state: "idle",
    activity: 20 * day,
    archived: 18 * day,
  },
  {
    id: "s24",
    project: "whaleshark",
    title: "Try a light theme palette",
    state: "error",
    activity: 25 * day,
    archived: 2 * day,
  },
  {
    id: "s25",
    worktree: { branch: "ws/legacy", state: "ready" },
    project: "api-gateway",
    title: "Remove the legacy v1 routes",
    state: "done",
    activity: 30 * day,
    archived: 29 * day,
  },
  {
    id: "s26",
    project: "whaleshark",
    title: "Write the contributing guide",
    state: "done",
    activity: 40 * day,
    archived: 35 * day,
  },
  ...archivedDrafts(),
];

function archivedDrafts(): Draft[] {
  const titles = [
    "Bump the Electron version",
    "Measure cold start time",
    "Sketch the onboarding flow",
    "Retry flaky socket tests",
    "Move the logs to a rotating file",
    "Check the arm64 release build",
    "Add a health endpoint",
    "Paginate the audit log",
    "Cache the OpenAPI schema",
    "Translate the error messages",
    "Drop the old config loader",
    "Write the upgrade notes",
    "Spike a plugin interface",
    "Rename the session store",
    "Trim the Docker image",
    "Review the lockfile changes",
    "Fix the dark mode contrast",
    "Track down the memory leak",
    "Shorten the CI matrix",
    "Wire up the crash reporter",
    "Tidy the README badges",
    "Split the reconnect test",
    "Audit the npm scripts",
    "Port the build script to TypeScript",
    "Prune stale feature flags",
    "Document the socket protocol",
  ];
  const states: readonly SessionState[] = ["done", "stopped", "idle", "error"];
  return titles.map((title, index) => ({
    id: `s${String(27 + index).padStart(2, "0")}`,
    project: index % 2 === 0 ? "api-gateway" : "whaleshark",
    title,
    state: states[index % states.length]!,
    activity: (40 + index * 2) * day,
    archived: (38 + index * 2) * day,
  }));
}

interface Figures {
  model: string | null;
  thinkingLevel: string | null;
  used: number | null;
}

const figures: Readonly<Record<string, Figures>> = {
  s01: { model: "sample-large", thinkingLevel: "medium", used: 152_000 },
  s02: { model: "sample-small", thinkingLevel: null, used: 41_000 },
  s03: { model: null, thinkingLevel: null, used: 182_000 },
  s04: { model: null, thinkingLevel: null, used: 9_000 },
  s06: { model: "sample-large", thinkingLevel: "high", used: 24_000 },
  s07: { model: "sample-large", thinkingLevel: "high", used: 84_000 },
  s08: { model: null, thinkingLevel: null, used: 22_000 },
  s09: { model: "sample-small", thinkingLevel: null, used: 208_000 },
  s12: { model: "sample-large", thinkingLevel: "low", used: 60_000 },
  s13: { model: "retired-model", thinkingLevel: null, used: 30_000 },
};

const queues: Readonly<
  Record<string, readonly [kind: QueueEntry["kind"], text: string, ago: number, sender?: string][]>
> = {
  s01: [
    ["steer", "Release the stale forwarded ports before the tunnel rebinds.", 20_000, "s09"],
    ["follow-up", "Then run the whole ssh package suite again.", 10_000, "s05"],
  ],
  s12: [["follow-up", "Try again with a smaller fixture.", 90 * minute]],
};

function queueOf(session: string, start: number): QueueEntry[] {
  return (queues[session] ?? []).map(([kind, text, ago, sender], index) => ({
    id: `sq${index + 1}`,
    kind,
    text,
    at: start - ago,
    ...(sender && { from: { session: sender } }),
  }));
}

const lines: Readonly<Record<string, NonNullable<Session["line"]>>> = {
  s01: { kind: "request", text: "Push the branch tunnel-reconnect to GitHub?" },
  s02: { kind: "request", text: "Has 2 questions for you" },
  s03: { kind: "request", text: "Needs the password of the signing key" },
  s04: { kind: "request", text: "Asks whether to trust this folder" },
  s05: { kind: "answer", text: "Everything on the list is done but the release notes." },
  s06: { kind: "answer", text: "The spec has the four new endpoints, and the examples match." },
  s07: { kind: "step", text: "Drawing only the lines in view" },
  s08: { kind: "step", text: "Reading the tokenizer" },
  s09: { kind: "answer", text: "Two reconnects can overlap, and I wrote a test that shows it." },
  s10: { kind: "answer", text: "Reached the usage limit" },
  s13: { kind: "answer", text: "The cache is found on every branch now." },
};

const earlierAgents: Readonly<Record<string, Session["earlierAgents"]>> = {
  s06: [
    { id: "codex", name: "Codex" },
    { id: "opencode", name: "OpenCode" },
  ],
  s07: [{ id: "claudecode", name: "Claude Code" }],
};

const modeCycle: readonly PermissionMode[] = ["ask", "accept-edits", "auto", "full-access"];

const plans: Readonly<Record<string, Session["plan"]>> = {
  s07: [
    { text: "Measure the rows of a long diff", state: "done" },
    { text: "Keep the scroll position when a file folds", state: "done" },
    { text: "Draw only the lines in view", state: "doing" },
    { text: "Test with a diff of 20,000 lines", state: "todo" },
    { text: "Remove the old list", state: "todo" },
  ],
};

function agentAndMode(index: number): { agent: string; mode: PermissionMode } {
  const mode = modeCycle[index % modeCycle.length]!;
  return index % 5 === 4
    ? { agent: "sample-careful", mode: mode === "auto" ? "accept-edits" : mode }
    : { agent: "sample-ready", mode };
}

function contextOf(figure: Figures | undefined): ContextFigure | null {
  return figure?.used == null ? null : { used: figure.used, limit: contextLimit };
}

function build(
  draft: Draft,
  start: number,
  index: number,
  timeline: readonly ItemDraft[],
): Session {
  const { agent, mode } = agentAndMode(index);
  const held = queueOf(draft.id, start);
  const figure = agent === "sample-ready" ? figures[draft.id] : undefined;
  const fields = {
    machine: "local",
    id: draft.id,
    ...(draft.parent && { parent: draft.parent }),
    ...(draft.id === "s17" && {
      limitWait: { resetsAt: start + 4 * minute, action: "snooze" as const },
    }),
    ...(draft.id === "s10" && { limitWait: { resetsAt: null, action: "none" as const } }),
    ...(draft.startedBy && { startedBy: draft.startedBy }),
    project: draft.project,
    agent,
    agentName: sampleAgents.find((listed) => listed.id === agent)?.name ?? agent,
    mode: draft.parent ? ("ask" as const) : mode,
    title: draft.title,
    unread: draft.unread ?? false,
    pinnedAt: draft.pinned === undefined ? null : start - draft.pinned,
    snoozedUntil: draft.snoozed === undefined ? null : start + draft.snoozed,
    archivedAt: draft.archived === undefined ? null : start - draft.archived,
    created: start - draft.activity - hour,
    lastActivity: start - draft.activity,
    queue: { count: held.length, version: held.length },
    model: figure?.model ?? null,
    thinkingLevel: figure?.thinkingLevel ?? null,
    context: contextOf(figure),
    hold: draft.id === "s11" ? { reason: "Waiting for the builds", until: start + hour } : null,
    worktree: draft.worktree ?? null,
    pullRequest: null,
    ...(lines[draft.id] && { line: lines[draft.id] }),
    ...(plans[draft.id] && { plan: plans[draft.id] }),
    ...(earlierAgents[draft.id] && { earlierAgents: earlierAgents[draft.id] }),
  };
  if (draft.state === "needs-you") {
    const [request, ago] = sampleRequests[draft.id]!;
    const seq =
      timeline.findIndex((item) => item.kind === "request" && item.request === request.id) + 1;
    return {
      ...fields,
      state: "needs-you",
      request: { id: request.id, kind: request.kind, at: start - ago, seq },
    };
  }
  return { ...fields, state: draft.state };
}

/**
  The sample set, with its times relative to `start`. Each working session plays a script once,
  from when the source is made.
*/
export function sampleSet(start: number, machine?: string): SampleSet {
  const timelines = {
    ...Object.fromEntries(drafts.map((draft) => [draft.id, []])),
    ...sampleTimelines(start),
  };
  return {
    projects: sampleProjects,
    bases: { "docs-site": null },
    changedWorktrees: ["s05"],
    sessions: drafts.map((draft, index) => build(draft, start, index, timelines[draft.id] ?? [])),
    timelines,
    queues: Object.fromEntries(Object.keys(queues).map((id) => [id, queueOf(id, start)])),
    settings: import.meta.env.VITE_SAMPLE_USAGE_OPEN
      ? { ...sampleSettings, usageSources: {} }
      : sampleSettings,
    scripts: sampleScripts(),
    links: { s01: sampleLinks(start) },
    folders: sampleFolderTree(machine),
  };
}
