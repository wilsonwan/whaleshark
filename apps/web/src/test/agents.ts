import { act } from "@testing-library/react";
import { vi } from "vite-plus/test";
import { showView } from "../history/history";
import {
  noCapabilities,
  type Agent,
  type AgentCapabilities,
  type ConnectionStatus,
  type Model,
  type QueueEntry,
} from "../sessions/data";
import { createMockSource, sampleAgents, type MockSource, type SampleSet } from "../sessions/mock";
import type { Session } from "../sessions/model";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { renderApp } from "./app";
import { connectedState } from "./server";
import { project, T0 } from "./sessions";

export const allCapabilities: AgentCapabilities = {
  relayedServers: true,
  steer: true,
  models: true,
  compact: true,
  contextUsage: true,
  commands: true,
  images: true,
  files: true,
  audio: false,
  limits: true,
  limitStop: true,
  spendReset: true,
  subagents: true,
  stopSubagent: true,
};

const ready = sampleAgents.find((agent) => agent.id === "sample-ready")!;

export const agentWith = (id: string, capabilities: Partial<AgentCapabilities>): Agent => ({
  ...ready,
  id,
  name: id,
  capabilities: { ...noCapabilities, ...capabilities },
});

export const sampleModels: readonly Model[] = [
  {
    id: "small",
    name: "Small model",
    description: "Quick and cheap",
    isDefault: false,
    levels: [],
  },
  {
    id: "large",
    name: "Large model",
    description: null,
    isDefault: true,
    levels: [
      { id: "low", name: "Low" },
      { id: "medium", name: "Medium" },
      { id: "high", name: "High" },
    ],
  },
];

export function queueEntry(
  id: string,
  kind: QueueEntry["kind"] = "follow-up",
  text = `Message ${id}`,
): QueueEntry {
  return { id, kind, text, at: T0 };
}

export interface AgentSourceOptions {
  sessions: Session[];
  agents?: readonly Agent[];
  models?: Record<string, readonly Model[]>;
  timelines?: SampleSet["timelines"];
}

export interface AgentSource extends MockSource {
  send: ReturnType<typeof vi.fn<MockSource["send"]>>;
  queue: ReturnType<typeof vi.fn<MockSource["queue"]>>;
  unqueue: ReturnType<typeof vi.fn<MockSource["unqueue"]>>;
  listModels: ReturnType<typeof vi.fn<MockSource["listModels"]>>;
  listAgents: ReturnType<typeof vi.fn<MockSource["listAgents"]>>;
  switchAgent: ReturnType<typeof vi.fn<MockSource["switchAgent"]>>;
  setModel: ReturnType<typeof vi.fn<MockSource["setModel"]>>;
  compact: ReturnType<typeof vi.fn<MockSource["compact"]>>;
  setQueue: (session: string, entries: readonly QueueEntry[]) => void;
  reconnect: () => void;
  disconnect: () => void;
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

export const done = (): Outcome<void> => ok(undefined);
export const failure = (message: string): Outcome<never> => failed(message);

const connected = (id: number): ConnectionStatus => ({
  source: "server",
  state: connectedState(id),
  machine: "test machine",
  live: true,
  tooOld: false,
});

export function createAgentSource({
  sessions,
  agents = [agentWith("sample-ready", allCapabilities)],
  models = { "sample-ready": sampleModels },
  timelines,
}: AgentSourceOptions): AgentSource {
  const base = createMockSource(
    { projects: [project("p1")], sessions, timelines },
    { agent: { reply: () => [], followUp: () => [] }, agents },
  );
  const queues = new Map<string, readonly QueueEntry[]>();
  const connectionListeners = new Set<() => void>();
  let generation = 1;
  let connection = connected(generation);
  return {
    ...base,
    getConnection: () => connection,
    subscribeConnection(listener) {
      connectionListeners.add(listener);
      return () => {
        connectionListeners.delete(listener);
      };
    },
    reconnect() {
      connection = connected(++generation);
      for (const listener of connectionListeners) listener();
    },
    disconnect() {
      connection = {
        source: "server",
        state: {
          state: "unavailable",
          message: "Gone",
          connectedBefore: true,
          socket: "",
          machine: "local",
        },
        machine: "test machine",
        live: false,
        tooOld: false,
      };
      for (const listener of connectionListeners) listener();
    },
    send: vi.fn(async () => done()),
    queue: vi.fn(async (session) => ok(queues.get(session) ?? [])),
    unqueue: vi.fn(async () => done()),
    listModels: vi.fn(async (agent) => ok(models[agent] ?? [])),
    listAgents: vi.fn(base.listAgents),
    switchAgent: vi.fn(base.switchAgent),
    setModel: vi.fn(async () => done()),
    compact: vi.fn(async () => done()),
    setQueue(session, entries) {
      queues.set(session, entries);
      const current = base.getState()?.sessions.find((candidate) => candidate.id === session);
      if (!current) throw new Error(`No session ${session}`);
      base.put({
        sessions: [
          {
            ...current,
            queue: { count: entries.length, version: current.queue.version + 1 },
          } as Session,
        ],
      });
    },
  };
}

export function startApp(options: AgentSourceOptions) {
  const source = createAgentSource(options);
  return { ...renderApp({ source }), source };
}

export async function openSession(id = "a") {
  await act(async () => {
    showView({ kind: "session", id });
    await Promise.resolve();
  });
}
