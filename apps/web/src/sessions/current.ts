import { currentView, getHistory } from "../history/history";
import { connected, type CleanupTarget } from "../worktrees/cleanup";
import type { SessionSource } from "./data";
import { defaultMachine } from "./default-machine";
import type { Session } from "./model";
import { agentRunning } from "./running";

export { agentRunning };

let source: SessionSource | null = null;

export function setCommandSource(next: SessionSource | null) {
  source = next;
}

export function commandSource() {
  return source;
}

export function scheduleMachine() {
  const state = source?.getState();
  return defaultMachine(state?.filter, state?.machines);
}

export function cleanupTarget(): CleanupTarget | null {
  if (!source) return null;
  const state = source.getState();
  const target = source.forMachine?.(defaultMachine(state?.filter, state?.machines)) ?? source;
  const connection = target.getConnection();
  return connected(connection) ? { source: target, connection } : null;
}

export function openedSession(): { source: SessionSource; session: Session } | null {
  const view = currentView(getHistory());
  if (!source || view.kind !== "session") return null;
  const session = source.getState()?.sessions.find((candidate) => candidate.id === view.id);
  return session ? { source: source.forMachine?.(session.machine) ?? source, session } : null;
}
