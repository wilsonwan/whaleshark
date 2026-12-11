import { currentView, getHistory, showView, subscribeHistory } from "../history/history";
import type { SessionSource } from "../sessions/data";

const lastOpen = new Map<string, string>();

/**
  Remembers the conversation open on each machine for the life of the app, and opens it again
  when the source comes back to that machine, unless the person has gone on to another view or
  the session is gone. Returns what ends this.
*/
export function keepConversations(source: SessionSource): () => void {
  let machine: string | undefined;
  let reopen: string | undefined;
  const machineOf = () => {
    const status = source.getConnection();
    return status.source === "server" ? status.state.machine : undefined;
  };
  const record = () => {
    const current = machineOf();
    if (current === undefined || !source.getState()) return;
    const view = currentView(getHistory());
    if (view.kind === "session") lastOpen.set(current, view.id);
    else lastOpen.delete(current);
  };
  const follow = () => {
    const current = machineOf();
    if (current !== machine) {
      reopen = machine !== undefined && current !== undefined ? lastOpen.get(current) : undefined;
      machine = current;
    }
    const sessions = source.getState()?.sessions;
    if (reopen === undefined || !sessions) return;
    const id = reopen;
    reopen = undefined;
    if (currentView(getHistory()).kind !== "new") return;
    if (sessions.some((session) => session.id === id)) showView({ kind: "session", id });
  };
  follow();
  const ends = [subscribeHistory(record), source.subscribeConnection(follow)];
  return () => {
    for (const end of ends) end();
  };
}

export function resetMachineMemory() {
  lastOpen.clear();
}
