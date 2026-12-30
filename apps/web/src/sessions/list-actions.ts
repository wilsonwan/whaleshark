import {
  checkedSessionActionsFeature,
  manualWakeFeature,
  maxSnoozeMinutes,
  untilWoken,
} from "@whaleshark/protocol";
import type { useRowActions } from "./ActionNotice";
import { actionState, type ConnectionStatus, type SessionSource, type SourceState } from "./data";
import { moving, sectionOf, type Session } from "./model";
import { sameUnreadMark, readMark } from "./opening";
import { ownerOf } from "./owner";
import { hasFeature, ready } from "./ready";
import { applicable, type SelectionAction } from "./selection";
import { families, type Families } from "./subagents";

type Batch = ReturnType<ReturnType<typeof useRowActions>["beginBatch"]>;

export interface ListTarget {
  id: string;
  source: SessionSource;
  connection: ConnectionStatus;
  session: Session;
  activeBranch?: readonly Session[];
}

export function targetOf(directory: SessionSource, session: Session): ListTarget {
  const source = directory.forMachine?.(session.machine) ?? directory;
  return { id: session.id, source, connection: source.getConnection(), session };
}

export function currentRoute(directory: SessionSource, target: ListTarget) {
  return (
    (directory.forMachine?.(target.session.machine) ?? directory) === target.source &&
    target.source.getConnection() === target.connection
  );
}

const combined = new WeakMap<readonly Session[], WeakMap<readonly Session[], readonly Session[]>>();

export function loadedRows(state: Pick<SourceState, "sessions" | "archived"> | undefined) {
  if (!state) return;
  const { sessions, archived } = state;
  if (!archived.sessions.length) return sessions;
  let pages = combined.get(sessions);
  if (!pages) combined.set(sessions, (pages = new WeakMap()));
  let all = pages.get(archived.sessions);
  if (!all) {
    const known = families(sessions).directory;
    const extra = archived.sessions.filter(({ id }) => !known.has(id));
    all = extra.length ? [...sessions, ...extra] : sessions;
    pages.set(archived.sessions, all);
  }
  return all;
}

export function availableOn(directory: SessionSource, target: ListTarget) {
  if (!currentRoute(directory, target) || !ready(target.connection)) return false;
  const machine = directory.getState()?.machines.find((row) => row.id === target.session.machine);
  return !machine || ready(machine.connection);
}

export function liveFamily(directory: SessionSource, target: ListTarget) {
  if (!availableOn(directory, target)) return;
  const tree = families(loadedRows(actionState(target.source, target.connection)));
  const session = tree.directory.get(target.id);
  if (session && sameRow(target.session, session)) return tree;
}

export function sameRow(before: Session, live: Session) {
  return (
    before.id === live.id &&
    before.machine === live.machine &&
    before.created === live.created &&
    before.parent === live.parent &&
    before.project === live.project &&
    before.mission?.id === live.mission?.id &&
    before.mission?.part === live.mission?.part &&
    before.automation === live.automation &&
    before.kept === live.kept
  );
}

function unchanged(before: Session, live: Session) {
  return (
    sameRow(before, live) &&
    !moving(live) &&
    before.archivedAt === live.archivedAt &&
    before.pinnedAt === live.pinnedAt &&
    before.snoozedUntil === live.snoozedUntil &&
    before.lastActivity === live.lastActivity &&
    before.state === live.state &&
    before.wokeAt === live.wokeAt
  );
}

function canSnooze(target: ListTarget, until: number) {
  if (until === untilWoken) return hasFeature(target.connection, manualWakeFeature);
  const length = until - Date.now();
  return length > 0 && length <= maxSnoozeMinutes * 60_000;
}

function stillEligible(
  target: ListTarget,
  action: SelectionAction,
  until: number,
  tree: Families,
  batch: Batch,
  single: boolean,
) {
  const row = tree.directory.get(target.id)!;
  const before = target.session;
  if (batch.busy(row.id) || moving(row) || row.archivedAt !== before.archivedAt) return false;
  if (!single && ownerOf(row, tree)) return false;
  if (action === "archive") {
    if (row.archivedAt !== null || !sameActiveBranch(tree, row.id, target.activeBranch ?? [before]))
      return false;
    if (single) return true;
  }
  if (!applicable(action, [row], tree, Date.now(), batch.busy).length) return false;
  switch (action) {
    case "mark as read":
      return sameUnreadMark(before, row);
    case "snooze":
      return row.snoozedUntil === before.snoozedUntil && canSnooze(target, until);
    case "wake":
      return row.snoozedUntil === before.snoozedUntil;
    case "pin":
    case "unpin":
      return row.pinnedAt === before.pinnedAt;
    case "archive":
    case "unarchive":
      return true;
  }
}

export interface ListChange extends ListTarget {
  before: readonly Session[];
  after: readonly Session[];
  count: number;
}

const branch = (tree: Families, id: string) => [
  tree.directory.get(id)!,
  ...(tree.descendants.get(id) ?? []),
];

export function planArchive(target: ListTarget, tree: Families): ListTarget {
  const children = tree.descendants.get(target.id) ?? [];
  return {
    ...target,
    activeBranch: [target.session, ...children.filter((row) => row.archivedAt === null)],
  };
}

function sameActiveBranch(tree: Families, id: string, expected: readonly Session[], undo = false) {
  const active = branch(tree, id).filter((row) => row.archivedAt === null);
  const known = new Map(expected.map((row) => [row.id, row]));
  const machine = tree.directory.get(id)!.machine;
  if (undo && tree.unresolved.has(machine)) {
    const missing = tree.paths.get(id)?.missing;
    for (const [key, path] of tree.paths) {
      if (!path.broken || known.has(key)) continue;
      if (missing !== undefined && path.missing === missing) continue;
      const row = tree.directory.get(key)!;
      if (row.machine === machine && row.archivedAt === null) return false;
    }
  }
  return (
    active.length === known.size &&
    active.every((row) => {
      const old = known.get(row.id);
      return old && unchanged(old, row);
    })
  );
}

function restoredBranch(before: Families, latest: Families, root: Session) {
  return branch(latest, root.id).filter((row) => {
    if (row.archivedAt !== null || row.snoozedUntil !== null) return false;
    const old = before.directory.get(row.id);
    if (old) return old.archivedAt === root.archivedAt && sameRow(old, row);
    return root.archivedAt !== null && row.created <= root.archivedAt;
  });
}

export async function applyToList(
  directory: SessionSource,
  batch: Batch,
  action: SelectionAction,
  targets: readonly ListTarget[],
  selected: ReadonlySet<string>,
  until: number,
  single = false,
) {
  const done: ListChange[] = [];
  const covered = new Set<string>();
  for (const target of targets) {
    const { source, id, connection } = target;
    if (covered.has(id)) continue;
    const tree = liveFamily(directory, target);
    if (!tree || !stillEligible(target, action, until, tree, batch, single)) continue;
    const session = tree.directory.get(id)!;
    const before =
      action === "archive" ? branch(tree, id).filter((row) => row.archivedAt === null) : [session];
    const ok = await batch.run(
      session,
      action,
      {
        pin: () => source.pin(id),
        unpin: () => source.unpin(id),
        "mark as read": () => readMark(source, session),
        snooze: () =>
          connection.source === "server" && hasFeature(connection, checkedSessionActionsFeature)
            ? source.snooze(id, until, session.snoozedUntil)
            : source.snooze(id, until),
        wake: () => source.wake(id, session.snoozedUntil!),
        archive: () => source.archive(id),
        unarchive: () => source.unarchive(id),
      }[action],
    );
    if (!ok) continue;
    const latest = liveFamily(directory, target);
    const stamp = latest?.directory.get(id)?.archivedAt;
    const after =
      action === "unarchive" && latest
        ? restoredBranch(tree, latest, session)
        : before.flatMap((old) => {
            const row = latest?.directory.get(old.id);
            if (!row || !sameRow(old, row)) return [];
            if (action === "archive" && (row.archivedAt === null || row.archivedAt !== stamp))
              return [];
            return [row];
          });
    let count = 1;
    for (const row of after) {
      if (row.id !== id && selected.has(row.id) && !covered.has(row.id)) {
        covered.add(row.id);
        count++;
      }
    }
    done.push({ ...target, session, before, after, count });
  }
  return done;
}

export type UndoableAction = Exclude<SelectionAction, "mark as read">;

const reverse: Record<UndoableAction, UndoableAction> = {
  pin: "unpin",
  unpin: "pin",
  archive: "unarchive",
  unarchive: "archive",
  wake: "snooze",
  snooze: "wake",
};

export function successful(changes: readonly ListChange[]) {
  return changes.reduce((total, change) => total + change.count, 0);
}

async function putBackArchive(
  directory: SessionSource,
  batch: Batch,
  change: ListChange,
  tree: Families,
  stamp: number,
) {
  const { id, source, session } = change;
  const archived = new Set(change.after.map((row) => row.id));
  const restore = change.before.filter((row) => {
    const current = tree.directory.get(row.id);
    return archived.has(row.id) && current?.archivedAt === stamp && sameRow(row, current);
  });
  if (!(await batch.run(session, "unarchive", () => source.unarchive(id)))) return;
  let missed = change.before.length - restore.length;
  for (const row of restore) {
    const current = () => {
      const live = liveFamily(directory, change)?.directory.get(row.id);
      if (
        live &&
        sameRow(row, live) &&
        !moving(live) &&
        !batch.busy(row.id) &&
        live.archivedAt === null
      )
        return live;
    };
    const live = current();
    if (!live) {
      missed++;
      continue;
    }
    if (row.pinnedAt !== null && live.pinnedAt !== row.pinnedAt) {
      if (live.pinnedAt !== null) missed++;
      else await batch.run(row, "pin", () => source.pin(row.id, row.pinnedAt!));
    }
    const until = row.snoozedUntil;
    if (until === null || until <= Date.now()) continue;
    const previous = current();
    if (previous?.snoozedUntil === until) continue;
    if (
      !previous ||
      previous.snoozedUntil !== null ||
      sectionOf(previous, Date.now()) !== "sessions" ||
      !canSnooze(change, until)
    )
      missed++;
    else await batch.run(row, "snooze", () => source.snooze(row.id, until, null));
  }
  return missed;
}

export async function undoList(
  directory: SessionSource,
  batch: Batch,
  action: UndoableAction,
  changes: readonly ListChange[],
  until: number,
) {
  let skipped = 0;
  const order = action === "unpin" || action === "unarchive" ? changes.toReversed() : changes;
  for (const change of order) {
    const { id, source, session, after } = change;
    const tree = liveFamily(directory, change);
    const row = tree?.directory.get(id);
    const saved = after.find((entry) => entry.id === id);
    if (
      !tree ||
      !row ||
      !saved ||
      !applicable(reverse[action], [row], tree, Date.now(), batch.busy).length
    ) {
      skipped += change.count;
      continue;
    }
    if (action === "archive") {
      if (row.archivedAt === null || row.archivedAt !== saved.archivedAt) skipped += change.count;
      else skipped += (await putBackArchive(directory, batch, change, tree, row.archivedAt)) ?? 0;
      continue;
    }
    if (row.archivedAt !== null) {
      skipped += change.count;
      continue;
    }
    switch (action) {
      case "unarchive":
        if (!sameActiveBranch(tree, change.id, change.after, true)) skipped += change.count;
        else await batch.run(row, "archive", () => source.archive(id));
        break;
      case "snooze":
        if (row.snoozedUntil !== until) skipped++;
        else await batch.run(row, "wake", () => source.wake(id, until));
        break;
      case "wake": {
        const deadline = session.snoozedUntil;
        if (
          deadline === null ||
          !canSnooze(change, deadline) ||
          row.snoozedUntil !== null ||
          !unchanged(saved, row)
        )
          skipped++;
        else await batch.run(row, "snooze", () => source.snooze(id, deadline, null));
        break;
      }
      case "pin":
        if (saved.pinnedAt === null || row.pinnedAt !== saved.pinnedAt) skipped++;
        else await batch.run(row, "unpin", () => source.unpin(id));
        break;
      case "unpin":
        if (row.pinnedAt !== null || session.pinnedAt === null) skipped++;
        else await batch.run(row, "pin", () => source.pin(id, session.pinnedAt!));
        break;
    }
  }
  return skipped;
}
