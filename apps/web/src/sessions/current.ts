import { currentView, getHistory } from "../history/history";
import { connectedForCleanup } from "./ready";
import type { CleanupTarget } from "../worktrees/cleanup";
import type { SessionSource } from "./data";
import { defaultMachine } from "./default-machine";
import type { Session } from "./model";
import { currentConversationId } from "./conversations";
import { agentRunning } from "./running";
import { openRuns } from "./runs";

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

/** The computer whose automations open: one where a run waits for the person comes first. */
export function automationsMachine() {
  const usual = scheduleMachine();
  const waiting = openRuns(source?.getState()?.sessions)
    .filter(({ state }) => state === "needs-you")
    .map(({ session }) => session.machine);
  return waiting.includes(usual) ? usual : (waiting[0] ?? usual);
}

export function cleanupTarget(): CleanupTarget | null {
  if (!source) return null;
  const state = source.getState();
  const target = source.forMachine?.(defaultMachine(state?.filter, state?.machines)) ?? source;
  const connection = target.getConnection();
  return connectedForCleanup(connection) ? { source: target, connection } : null;
}

interface SourcedSession {
  source: SessionSource;
  session: Session;
}

export function listedSession(id: string): SourcedSession | null {
  const session = source?.getState()?.sessions.find((candidate) => candidate.id === id);
  return source && session
    ? { source: source.forMachine?.(session.machine) ?? source, session }
    : null;
}

/** The session whose own page is open. */
export function openedSession(): SourcedSession | null {
  const view = currentView(getHistory());
  return view.kind === "session" ? listedSession(view.id) : null;
}

/** The session whose conversation a command acts on: on a project's page, the one used last. */
export function currentConversation(): SourcedSession | null {
  const id = currentConversationId();
  return id === null ? null : listedSession(id);
}
