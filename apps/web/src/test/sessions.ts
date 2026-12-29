import { vi } from "vite-plus/test";
import type { Request } from "../requests/model";
import { createMockSource, type ItemDraft, type MockSource } from "../sessions/mock";
import type {
  Project,
  RequestKind,
  Session,
  SessionState,
  SourceMachine,
  SourceState,
} from "../sessions";
import { requestOf } from "./requests";

export { createMockSource, type ItemDraft };
export { olderPageDelay } from "../sessions/mock";

export const minute = 60_000;
export const hour = 60 * minute;
export const day = 24 * hour;
export const T0 = new Date(2026, 2, 18, 12, 0).getTime();

/** Fakes the date and the minute clock's interval, and nothing Base UI or user-event waits on. */
export function useFakeClock(now = T0) {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now });
}

export function project(id: string, name = id, path = `/code/${id}`): Project {
  return { machine: "local", id, name, path, trust: "ask" };
}

export function sourceOf(projects: readonly Project[], sessions: readonly Session[]) {
  return createMockSource({ projects, sessions });
}

type Fields = Partial<Omit<Session, "state" | "request">>;

export function session(
  id: string,
  fields: Fields & { state?: Exclude<SessionState, "needs-you"> } = {},
): Session {
  return {
    machine: "local",
    id,
    project: "p1",
    agent: "sample-ready",
    agentName: "Sample agent",
    mode: null,
    title: `Session ${id}`,
    state: "idle",
    unread: false,
    pinnedAt: null,
    snoozedUntil: null,
    archivedAt: null,
    created: 0,
    lastActivity: Date.now() - minute,
    queue: { count: 0, version: 0 },
    model: null,
    thinkingLevel: null,
    context: null,
    hold: null,
    worktree: null,
    pullRequest: null,
    ...fields,
  } as Session;
}

export function needing(
  id: string,
  kind: RequestKind = "approval",
  at = T0 - minute,
  fields: Fields = {},
  request: Request = requestOf(kind, `${id}-r`),
  seq = 1,
): Session {
  return {
    ...session(id, fields),
    state: "needs-you",
    request: { id: request.id, kind: request.kind, at, seq },
  } as Session;
}

export function openItem(request: Request, at = T0 - minute): ItemDraft {
  const { id, ...details } = request;
  return { id, kind: "request", request: id, details, outcome: "open", time: at } as ItemDraft;
}

/** A source whose sessions stand on a computer that it names, as those of a server do. */
export function onComputer(source: MockSource): MockSource {
  const machine: SourceMachine = {
    id: "local",
    name: "whale",
    kind: "local",
    active: true,
    connection: { source: "sample" },
    settings: null,
    archivedCount: null,
  };
  const named = new WeakMap<SourceState, SourceState>();
  return {
    ...source,
    getState: () => {
      const state = source.getState()!;
      const known = named.get(state) ?? { ...state, machines: [machine] };
      named.set(state, known);
      return known;
    },
  };
}
