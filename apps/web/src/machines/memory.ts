import {
  chooseOnly,
  followDefaults,
  forgetTarget,
  newMachine,
  returnToWritten,
} from "../new-session/memory";
import { dropMachineUploads } from "../composer/drafts";
import { currentView, getHistory, subscribeHistory } from "../history/history";
import { abandonStart } from "../new-session/start";
import {
  type MachineSettings,
  type SessionSource,
  showSessionPage,
  type SourceMachine,
} from "../sessions";

const hasNoLinux = ({ connection }: SourceMachine) =>
  connection.source === "server" &&
  connection.state.state === "not-installed" &&
  connection.state.reason === "no-linux";

function followSettings(source: SessionSource) {
  const seen = new Map<string, MachineSettings>();
  return () => {
    const machines = source.forMachine
      ? (source.getState()?.machines ?? []).map(({ id }) => [id, source.forMachine?.(id)] as const)
      : [[newMachine(), source] as const];
    for (const [id, own] of machines) {
      const settings = own?.getState()?.settings;
      if (!settings || seen.get(id) === settings) continue;
      seen.set(id, settings);
      followDefaults(id, settings);
    }
  };
}

export function keepConversations(source: SessionSource): () => void {
  const followed = followSettings(source);
  followed();
  if (source.forMachine) {
    const written = () =>
      returnToWritten((source.getState()?.machines ?? []).map((machine) => machine.id));
    const choose = () =>
      chooseOnly(
        (source.getState()?.machines ?? [])
          .filter((machine) => !hasNoLinux(machine))
          .map(({ id }) => id),
      );
    written();
    choose();
    return source.subscribe((change) => {
      written();
      followed();
      for (const id of change.retired ?? []) {
        if (id === newMachine()) abandonStart();
        forgetTarget(id, !change.machines?.some((row) => row.id === id));
      }
      choose();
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
    if (sessions.some((session) => session.id === id)) showSessionPage(source, id);
  };
  follow();
  const ends = [
    subscribeHistory(record),
    source.subscribeConnection(follow),
    source.subscribe(followed),
  ];
  return () => {
    for (const end of ends) end();
  };
}
