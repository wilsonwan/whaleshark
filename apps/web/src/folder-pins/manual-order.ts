import { folderOrderFeature, maxSavedSettingValueBytes, savedSettings } from "@whaleshark/protocol";
import { useEffect, useMemo, useState } from "react";
import { correctSavedSetting, readSavedSetting, useSavedSetting } from "../saved-settings";
import {
  hasFeature,
  joinProjects,
  useConnection,
  useSourceState,
  type ConnectionStatus,
  type JoinedProject,
  type SourceState,
} from "../sessions";
import { folderIdentity, folderOrder } from "./folder-order";

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Saved positions include folders missing from this device. Only visible slots exchange places.
 * Folders without a saved position come last. `corrected` is the saved order with the shared
 * identities that changed since, or null when none did.
 */
export function folderSequence(entries: readonly JoinedProject[], saved: readonly string[]) {
  const folders = entries.map((entry) => ({
    entry,
    name: entry.projects.map(({ name }) => name.toLowerCase()).toSorted(compareText)[0]!,
    ...folderIdentity(entry),
  }));
  const known = new Map(
    folders.flatMap((folder) => folder.aliases.map((alias) => [alias, folder] as const)),
  );
  const ranks = new Map<string, number>();
  const keys = new Map<string, string>();
  const sequence: string[] = [];
  const include = (entry: JoinedProject, key: string) => {
    for (const id of [entry.id, ...entry.projects.map((project) => project.id)]) {
      ranks.set(id, sequence.length);
      keys.set(id, key);
    }
    sequence.push(key);
  };
  const corrected: string[] = [];
  for (const key of saved) {
    const matched = key.split("\n").find((part) => known.has(part));
    const folder = matched === undefined ? undefined : known.get(matched);
    const isMoved = folder && ranks.has(folder.entry.id);
    const followed =
      !isMoved && folder?.shared && matched !== folder.shared
        ? matched + "\n" + folder.shared
        : key;
    corrected.push(followed);
    if (!folder) sequence.push(key);
    else if (!isMoved) include(folder.entry, folder.shared ? followed : folder.key);
  }
  const added = folders.filter(({ entry }) => !ranks.has(entry.id));
  added.sort(
    (a, b) => compareText(a.name, b.name) || compareText(a.shared ?? a.key, b.shared ?? b.key),
  );
  for (const { entry, key } of added) include(entry, key);

  function capture(automatic: readonly string[]) {
    if (saved.length) return sequence;
    return [...new Set([...automatic.map((id) => keys.get(id)!), ...sequence])];
  }
  function move(
    visible: readonly string[],
    from: number,
    to: number,
    automatic: () => readonly string[] = () => entries.map(({ id }) => id),
  ) {
    if (from === to || from < 0 || to < 0 || from >= visible.length || to >= visible.length) return;
    const ordered = visible.map((id) => keys.get(id)!);
    const shown = new Set(ordered);
    const [moving] = ordered.splice(from, 1);
    ordered.splice(to, 0, moving!);
    let index = 0;
    const before = saved.length ? sequence : capture(automatic());
    return before.map((key) => (shown.has(key) ? ordered[index++]! : key));
  }
  const isCorrected = corrected.some((key, index) => key !== saved[index]);
  return { sequence, ranks, capture, move, corrected: isCorrected ? corrected : null };
}

function supportsOrder(state: SourceState | undefined, connection: ConnectionStatus) {
  const live =
    state?.machines.filter((machine) => machine.active).map((machine) => machine.connection) ?? [];
  const computers = (live.length ? live : [connection]).filter(
    (status) => status.source === "sample" || status.state.state === "connected",
  );
  return (
    computers.length > 0 && computers.every((status) => hasFeature(status, folderOrderFeature))
  );
}

export function arrangedFolders(
  state: SourceState | undefined,
  connection: ConnectionStatus,
  pins: readonly string[],
  mode: "automatic" | "manual",
  saved: readonly string[],
) {
  const pinned = folderOrder(state, connection, pins);
  const order = supportsOrder(state, connection)
    ? folderSequence(joinProjects(state?.projects ?? []), saved)
    : null;
  const ranks = order && mode === "manual" ? order.ranks : pinned.ranks;
  const compare = (a: { id: string }, b: { id: string }) =>
    (ranks.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (ranks.get(b.id) ?? Number.MAX_SAFE_INTEGER);
  return { order, pinned, ranks, compare };
}

function fits(sequence: readonly string[]) {
  return (
    savedSettings["sidebar.folderOrder"].read(sequence) !== undefined &&
    new TextEncoder().encode(JSON.stringify(sequence)).length <= maxSavedSettingValueBytes
  );
}

const tooLarge = "The folder order is too large to save.";

export function useFolderArrangement() {
  const state = useSourceState();
  const connection = useConnection();
  const [pins] = useSavedSetting("sidebar.pinnedFolders");
  const [mode, setMode] = useSavedSetting("sidebar.folderOrderMode");
  const [saved, setSaved] = useSavedSetting("sidebar.folderOrder");
  const [failure, setFailure] = useState<string | null>(null);
  const arranged = useMemo(
    () => arrangedFolders(state, connection, pins, mode, saved),
    [state, connection, pins, mode, saved],
  );
  const { order } = arranged;
  const corrected = mode === "manual" ? order?.corrected : null;
  useEffect(() => {
    if (
      corrected &&
      fits(corrected) &&
      readSavedSetting("sidebar.folderOrder") === saved &&
      readSavedSetting("sidebar.folderOrderMode") === "manual"
    )
      correctSavedSetting("sidebar.folderOrder", corrected);
  }, [corrected, saved]);

  const save = (sequence: readonly string[] | undefined) => {
    if (!sequence) return false;
    if (!fits(sequence)) {
      setFailure(tooLarge);
      return false;
    }
    setFailure(null);
    setSaved(sequence);
    setMode("manual");
    return true;
  };
  return {
    ...arranged,
    mode,
    failure,
    choose: (value: "automatic" | "manual", automatic: () => readonly string[]) => {
      if (!order || value === mode) return;
      setFailure(null);
      if (value === "automatic" || saved.length) setMode(value);
      else save(order.capture(automatic()));
    },
    move: (
      visible: readonly string[],
      from: number,
      to: number,
      automatic: () => readonly string[],
    ) => save(order?.move(visible, from, to, automatic)),
  };
}
