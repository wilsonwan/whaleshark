import { currentView, getHistory, showView } from "../history/history";
import type { SessionSource } from "../sessions/data";

/*
  The conversation last open on each machine, kept in memory for the life of the app. A
  conversation is closed when the machine changes, since the new machine has none of its
  sessions, and comes back when that machine is chosen again.
*/

const lastOpen = new Map<string, string>();
let pending: { machine: string; session: string } | null = null;

/** Remembers the conversation open now as the machine's last, or that there is none. */
export function leaveMachine(machine: string) {
  const view = currentView(getHistory());
  if (view.kind === "session") lastOpen.set(machine, view.id);
  else lastOpen.delete(machine);
}

/** Notes that the machine's last conversation is to come back once its directory arrives. */
export function enterMachine(machine: string) {
  const session = lastOpen.get(machine);
  pending = session === undefined ? null : { machine, session };
}

/**
  Opens the conversation noted by `enterMachine`, once the source holds its machine's directory.
  It opens only where the person has not gone on to something else, and only if the session
  is still there.
*/
export function reopenRemembered(source: SessionSource) {
  const status = source.getConnection();
  if (!pending || status.source !== "server" || !status.live) return;
  if (status.state.machine !== pending.machine) return;
  const { session } = pending;
  pending = null;
  if (currentView(getHistory()).kind !== "new") return;
  if (source.getState()?.sessions.some((candidate) => candidate.id === session)) {
    showView({ kind: "session", id: session });
  }
}

/** For tests: forgets every machine's conversation. */
export function resetMachineMemory() {
  lastOpen.clear();
  pending = null;
}
