import { currentView, getHistory } from "../history/history";
import { connected, type CleanupTarget } from "../worktrees/cleanup";
import type { SessionSource } from "./data";
import type { Session } from "./model";

/*
  The source the app reads, for commands, which run outside React. The open session is read
  from the source each time, so a command never acts on a stale copy.
*/

let source: SessionSource | null = null;

/** Called by the app as it starts and stops. */
export function setCommandSource(next: SessionSource | null) {
  source = next;
}

export function scheduleMachine() {
  return source?.getState()?.filter ?? "local";
}

export function cleanupTarget(): CleanupTarget | null {
  if (!source) return null;
  const target = source.forMachine?.(source.getState()?.filter ?? "local") ?? source;
  const connection = target.getConnection();
  return connected(connection) ? { source: target, connection } : null;
}

/** The session the centre area shows, as the source has it now, with the source. */
export function openedSession(): { source: SessionSource; session: Session } | null {
  const view = currentView(getHistory());
  if (!source || view.kind !== "session") return null;
  const session = source.getState()?.sessions.find((candidate) => candidate.id === view.id);
  return session ? { source: source.forMachine?.(session.machine) ?? source, session } : null;
}

/** Whether the agent of a session is running a reply: working, or waiting on the user. */
export const agentRunning = (session: Session) =>
  session.state === "working" || session.state === "needs-you";
