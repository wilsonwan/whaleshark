import { forgetTarget, newMachine, returnToWritten } from "../new-session/memory";
import { dropMachineUploads } from "../composer/drafts";
import { currentView, getHistory, showView, subscribeHistory } from "../history/history";
import { abandonStart } from "../new-session/start";
import type { SessionSource } from "../sessions/data";

export function keepConversations(source: SessionSource): () => void {
  if (source.forMachine) {
    const written = () =>
      returnToWritten((source.getState()?.machines ?? []).map((machine) => machine.id));
    written();
    return source.subscribe((change) => {
      written();
      for (const id of change.retired ?? []) {
        if (id === newMachine()) abandonStart();
        forgetTarget(id, !change.machines?.some((row) => row.id === id));
      }
    });
  }
  const lastOpen = new Map<string, string>();
  let machine: string | undefined;
  let reopen: string | undefined;
  const machineOf = () => {
    const status = source.getConnection();
    return status.source === "server" ? (status.state.machine ?? undefined) : undefined;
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
      if (machine !== undefined) dropMachineUploads(machine);
      abandonStart();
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
