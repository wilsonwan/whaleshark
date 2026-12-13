import { remember, resetNewSession } from "../new-session/memory";
import { draftFor, dropMachineUploads } from "../composer/drafts";
import { currentView, getHistory, showView, subscribeHistory } from "../history/history";
import { abandonStart } from "../new-session/start";
import type { SessionSource } from "../sessions/data";

export function keepConversations(source: SessionSource): () => void {
  if (source.forMachine) {
    const target = () => source.forMachine!(source.getState()?.filter ?? "local");
    let current = target();
    return source.subscribe(() => {
      const next = target();
      if (current === next) return;
      current = next;
      abandonStart();
      resetNewSession();
      remember({ draft: draftFor("", source.getState()?.filter ?? "local").read().text });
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
