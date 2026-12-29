import { folderPinsFeature } from "@whaleshark/protocol";
import { useMemo } from "react";
import { useSavedSetting } from "../saved-settings";
import {
  joinProjects,
  splitId,
  useConnection,
  useSourceState,
  type ConnectionStatus,
  type JoinedProject,
  type SourceState,
} from "../sessions";

function supported(connection: ConnectionStatus) {
  return (
    connection.source === "sample" ||
    (connection.state.state === "connected" &&
      connection.state.features.includes(folderPinsFeature))
  );
}

export function folderIdentity(entry: JoinedProject) {
  const projects = entry.projects.map(({ id }) => "project:" + (splitId(id)?.id ?? id));
  const shared = entry.id.startsWith("shared:") ? entry.id : undefined;
  return {
    key: [projects[0], shared].filter(Boolean).join("\n"),
    aliases: shared ? [...projects, shared] : projects,
    shared,
  };
}

export function folderOrder(
  state: SourceState | undefined,
  connection: ConnectionStatus,
  pins: readonly string[],
) {
  const keys = new Map<string, string[]>();
  const ranks = new Map<string, number>();
  const positions = new Map<string, number[]>();
  pins.forEach((pin, index) => {
    for (const part of pin.split("\n")) {
      const list = positions.get(part);
      if (list) list.push(index);
      else positions.set(part, [index]);
    }
  });
  const machines = new Map(state?.machines.map((row) => [row.id, row.connection]));
  for (const entry of joinProjects(state?.projects ?? [])) {
    const enabled = entry.projects.filter((row) =>
      supported(machines.get(row.machine) ?? connection),
    );
    if (!enabled.length) continue;
    const { key: identity, aliases } = folderIdentity(entry);
    const matches = [...new Set(aliases.flatMap((id) => positions.get(id) ?? []))].sort(
      (a, b) => a - b,
    );
    const rank = matches[0];
    const key = rank === undefined ? [identity] : matches.map((index) => pins[index]!);
    for (const id of [entry.id, ...enabled.map((row) => row.id)]) {
      keys.set(id, key);
      if (rank !== undefined) ranks.set(id, rank);
    }
  }
  const rank = (id: string) => ranks.get(id) ?? pins.length;
  const compare = (a: { id: string }, b: { id: string }) => rank(a.id) - rank(b.id);
  return { keys, ranks, compare };
}

export function useFolderOrder() {
  const [pins] = useSavedSetting("sidebar.pinnedFolders");
  const state = useSourceState();
  const connection = useConnection();
  return useMemo(() => folderOrder(state, connection, pins), [state, connection, pins]);
}

export function useOrderedFolders() {
  const state = useSourceState();
  const order = useFolderOrder();
  return useMemo(
    () =>
      state && order.ranks.size
        ? { ...state, projects: state.projects.toSorted(order.compare) }
        : state,
    [state, order],
  );
}

export function movedPin(pins: readonly string[], keys: string[], target: string) {
  const key = keys[0]!;
  const from = pins.indexOf(key);
  const to = pins.indexOf(target);
  if (key === target || to < 0 || from < 0) return pins;
  const next = pins.filter((id) => !keys.includes(id));
  next.splice(next.indexOf(target) + (from < to ? 1 : 0), 0, key);
  return next;
}
