import { folderArchiveFeature } from "@whaleshark/protocol";
import { useEffect, useSyncExternalStore } from "react";
import {
  hasFeature,
  type JoinedProject,
  ready,
  type SessionSource,
  useConnection,
  useMachineRows,
  useSource,
} from "../sessions";
import { Button } from "../ui/Button";
import { MenuItem, MenuSeparator } from "../ui/Menu";

type Change = { archived: boolean; failure?: string };
const changes = new WeakMap<object, Map<string, Change>>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function update(owner: object, key: string, change?: Change) {
  let entries = changes.get(owner);
  if (!entries) {
    entries = new Map<string, Change>();
    changes.set(owner, entries);
  }
  if (change) entries.set(key, change);
  else entries.delete(key);
  for (const listener of listeners) listener();
}

function targets(root: SessionSource, entry: JoinedProject) {
  const machines = root.getState()?.machines;
  return entry.projects.map((project) => {
    const machine = machines?.find(({ id }) => id === project.machine);
    const name = machine?.name ?? project.machine;
    const source = root.forMachine?.(project.machine) ?? root;
    const connection = source.getConnection();
    const offline = !ready(connection) || (root.forMachine && !machine?.active);
    const older = !offline && !hasFeature(connection, folderArchiveFeature);
    const reason = offline
      ? `Connect to ${name} first.`
      : older
        ? `Update the server on ${name} first.`
        : undefined;
    return { name, project, source, older, reason };
  });
}

export function useFolderArchive(entry: JoinedProject) {
  const root = useSource();
  useMachineRows();
  useConnection();
  const owner = root.forMachine ?? root;
  const key = JSON.stringify(entry.projects.map(({ id }) => id).sort());
  const read = () => changes.get(owner)?.get(key);
  const change = useSyncExternalStore(subscribe, read, read);
  const members = targets(root, entry);
  const visible = members.some((row) => !row.older);
  const reason =
    members
      .map((row) => row.reason)
      .filter(Boolean)
      .join(" ") || undefined;
  const pending = change !== undefined && change.failure === undefined;
  const confirmed = change && entry.projects.every((row) => !!row.archived === change.archived);
  const failure = confirmed ? undefined : change?.failure;
  useEffect(() => {
    if (confirmed && change?.failure && changes.get(owner)?.get(key) === change) update(owner, key);
  }, [owner, key, change, confirmed]);
  const restore = !!entry.archived || (!confirmed && change?.archived === false);

  async function apply(archived: boolean) {
    const current = read();
    if (current && current.failure === undefined) return;
    const all = targets(root, entry);
    if (all.some((row) => row.reason)) return;
    update(owner, key, { archived });
    const results = await Promise.all(
      all.map(async ({ name, project, source }) => ({
        name,
        changed: Boolean(project.archived) !== archived,
        outcome: await source.setProjectArchived(project.id, archived),
      })),
    );
    const failed = results.flatMap(({ name, outcome }) =>
      outcome.ok
        ? []
        : [all.length === 1 ? outcome.failure.message : `${name} — ${outcome.failure.message}`],
    );
    const changed = results.filter((row) => row.changed && row.outcome.ok).map((row) => row.name);
    if (failed.length && changed.length)
      failed.unshift(`${archived ? "Archived" : "Brought back"} on ${changed.join(", ")}.`);
    update(owner, key, failed.length ? { archived, failure: failed.join(" ") } : undefined);
  }
  const label = restore ? "Bring back" : "Archive folder";
  const disabled = pending || !!reason;
  const button = visible && (
    <Button aria-label={label} disabled={disabled} onClick={() => void apply(!restore)}>
      {restore ? "Bring back" : "Archive"}
    </Button>
  );
  const menu = visible && (
    <>
      <MenuSeparator />
      <MenuItem disabled={pending} refusal={reason} onClick={() => void apply(!restore)}>
        {label}
      </MenuItem>
    </>
  );
  const problem = [failure, reason].filter(Boolean).join(" ") || null;
  const notice = visible && (failure || (restore && reason)) && (
    <p role="alert" className="px-3.5 pb-2.5 text-small text-error wrap-anywhere">
      {problem}
    </p>
  );
  return { visible, button, menu, notice, failure, problem, restore };
}
