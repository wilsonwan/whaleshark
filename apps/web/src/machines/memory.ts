import { currentView, getHistory, showView, subscribeHistory } from "../history/history";
import type { SessionSource } from "../sessions/data";

/** Reopens the conversation last open on a machine when the source returns to that machine. */
export function keepConversations(source: SessionSource): () => void {
  const lastOpen = new Map<string, string>();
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
      reopen = current === undefined ? undefined : lastOpen.get(current);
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
