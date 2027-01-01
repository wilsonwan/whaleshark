import type { DatabaseSync } from "node:sqlite";
import type {
  AgentCapabilities,
  Entity,
  KnownItem,
  OfferedMode,
  PermissionMode,
  ProjectTrust,
  SessionState,
} from "@whaleshark/protocol";
import type { AdapterEvent } from "./adapter.ts";
import { AgentModels } from "./agent-models.ts";
import { AgentModes } from "./agent-modes.ts";
import type { AttachmentsOptions } from "./attachments/attachments.ts";
import { Directory } from "./directory.ts";
import { MethodError } from "./method-error.ts";
import { maxProjects, Projects } from "./projects.ts";
import { idleCloseMs, maxQueued, maxSessions, Sessions, type SessionsOptions } from "./sessions.ts";
import { memoryDatabase } from "./test-connection.ts";
import {
  MemoryProcesses,
  TestClock,
  testAdapter,
  testAttachments,
  testPages,
} from "./test-sessions.ts";

export const projectId = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";
export const otherProjectId = "7c2d9e1b-0a4f-4b8e-9d3a-5f6e7d8c9b0a";

const agentEnvironment = { PATH: "/usr/bin", LANG: "en_GB.UTF-8" };

export const tick = () => new Promise((resolve) => setImmediate(resolve));

export function setup(
  options: {
    db?: DatabaseSync;
    dataDir?: string;
    agent?: string;
    copilotHome?: string;
    clock?: TestClock;
    limit?: number;
    maxQueued?: number;
    trust?: ProjectTrust;
    holdsSomethingToTrust?: SessionsOptions["holdsSomethingToTrust"];
    startsUntrusted?: boolean;
    copies?: true;
    offered?: readonly OfferedMode[];
    capabilities?: Partial<AgentCapabilities>;
    defaultMode?: PermissionMode;
    reopenMode?: (mode: PermissionMode) => { mode: PermissionMode; text: string } | undefined;
    mission?: SessionsOptions["mission"];
    away?: SessionsOptions["away"];
    turnEnded?: (session: string) => void;
    signInSeen?: SessionsOptions["signInSeen"];
    computerName?: SessionsOptions["computerName"];
    onEnvironment?: () => void;
    closeTerminals?: SessionsOptions["closeTerminals"];
    prepareTools?: SessionsOptions["prepareTools"];
    variables?: SessionsOptions["variables"];
    attachments?: Partial<AttachmentsOptions>;
  } = {},
) {
  const db = options.db ?? memoryDatabase();
  if (!options.db) {
    const insert = db.prepare("INSERT INTO projects (id, name, path, trust) VALUES (?, ?, ?, ?)");
    insert.run(projectId, "api", "/srv/api", options.trust ?? "trusted");
    insert.run(otherProjectId, "web", "/srv/web", options.trust ?? "trusted");
  }
  const clock = options.clock ?? new TestClock();
  const directory = new Directory();
  const logs: string[] = [];
  const raw: string[] = [];
  const failed: unknown[] = [];
  const environmentReads = { count: 0 };
  const defaults = { mode: options.defaultMode ?? ("full-access" as PermissionMode) };
  const test = testAdapter(options.agent, options.offered, options.capabilities);
  const modes = new AgentModes([test.adapter], (line) => logs.push(line));
  const projects = new Projects({
    db,
    directory,
    log: (line) => logs.push(line),
    limit: maxProjects,
    defaultTrust: () => "ask",
  });
  const attachments = testAttachments(db, clock, options.attachments);
  const sessions = new Sessions({
    copilotHome: options.copilotHome,
    ...(options.mission && { mission: options.mission }),
    ...(options.away && { away: options.away }),
    ...(options.turnEnded ? { turnEnded: options.turnEnded } : {}),
    ...(options.computerName && { computerName: options.computerName }),
    ...(options.holdsSomethingToTrust && {
      holdsSomethingToTrust: options.holdsSomethingToTrust,
    }),
    ...(options.signInSeen && { signInSeen: options.signInSeen }),
    ...(options.variables ? { variables: options.variables } : {}),
    ...(options.closeTerminals && { closeTerminals: options.closeTerminals }),
    ...(options.prepareTools && { prepareTools: options.prepareTools }),
    db,
    directory,
    adapters: [
      {
        ...test.adapter,
        copies: options.copies,
        reopenMode: options.reopenMode,
        ...(options.startsUntrusted && { startsUntrusted: true }),
      },
    ],
    limit: options.limit ?? maxSessions,
    projects,
    modes,
    defaultMode: () => defaults.mode,
    log: (line) => logs.push(line),
    rawLog: { write: (_, text) => raw.push(text) },
    environment: () => {
      environmentReads.count++;
      options.onEnvironment?.();
      return Promise.resolve(agentEnvironment);
    },
    fail: (error) => failed.push(error),
    processes: new MemoryProcesses(),
    idleCloseMs,
    maxQueued: options.maxQueued ?? maxQueued,
    models: new AgentModels({
      check: async () => ({ state: "ready", version: null }),
      environment: () => Promise.resolve(agentEnvironment),
      clock,
      log: (line) => logs.push(line),
    }),
    clock,
    attachments,
    pages: options.dataDir ? { ...testPages, dataDir: options.dataDir } : testPages,
  });
  sessions.recover();
  projects.load();
  sessions.load();
  const items = (id: string): KnownItem[] => sessions.fetch({ session: id }).items as KnownItem[];
  const state = (id: string): SessionState | undefined => directory.get("session", id)?.data.state;
  const running = async (text = "go") => {
    const { id } = sessions.start({ project: projectId, agent: test.adapter.id }).session;
    sessions.send({ session: id, text });
    await tick();
    return id;
  };
  const dropped = (id: string) =>
    logs.filter((line) => line.startsWith(`Dropped an event of session ${id}: `));
  return {
    db,
    clock,
    directory,
    logs,
    raw,
    attachments,
    failed,
    environmentReads,
    defaults,
    modes,
    projects,
    sessions,
    items,
    state,
    running,
    dropped,
    ...test,
  };
}

export async function planAfterRestart(events: readonly AdapterEvent[]) {
  const first = setup();
  const id = await first.running();
  for (const event of events) first.report(event);
  first.report({ type: "turn-ended", outcome: "done" });
  return setup({ db: first.db }).directory.get("session", id)?.data.plan;
}

export const message = (text: string, streaming = true) => ({
  kind: "agent",
  author: "Test agent",
  model: null,
  text,
  streaming,
});
export const commandTool = {
  kind: "command",
  command: "make",
  output: null,
  outputTruncated: false,
  exitCode: null,
};
export const runningCommand = {
  kind: "tool",
  tool: commandTool,
  status: "running",
  duration: null,
};

export function addOpenItems(report: (event: AdapterEvent) => void): void {
  report({ type: "item-added", key: "m", content: message("Partly") });
  report({
    type: "item-added",
    key: "t",
    content: { kind: "thinking", text: "Hm", streaming: true },
  });
  report({ type: "item-added", key: "c", content: runningCommand });
}

export function refusalOf(call: () => unknown): { code: string; message: string } {
  try {
    call();
  } catch (error) {
    if (error instanceof MethodError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("The call did not fail");
}

export async function failureOf(
  call: Promise<unknown>,
): Promise<{ code: string; message: string }> {
  try {
    await call;
  } catch (error) {
    if (error instanceof MethodError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("The call did not fail");
}

export const commandApproval = {
  kind: "approval",
  title: "Run a command",
  reason: null,
  subject: { kind: "command", command: "make" },
  choices: [
    { id: "yes", label: "Allow", allows: true },
    { id: "no", label: "Deny", allows: false },
  ],
};

export async function refusalOfAsync(
  call: () => Promise<unknown>,
): Promise<{ code: string; message: string }> {
  try {
    await call();
  } catch (error) {
    if (error instanceof MethodError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("The call did not fail");
}

export function sessionChanges(directory: Directory, id: string) {
  const changes: Extract<Entity, { kind: "session" }>["data"][] = [];
  directory.subscribe(undefined, (change) => {
    for (const entity of change.entities) {
      if (entity.kind === "session" && entity.id === id) changes.push(entity.data);
    }
  });
  return changes;
}
