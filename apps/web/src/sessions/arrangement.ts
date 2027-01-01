import { movedAt, orders, sectionOf, type Session } from "./model";
import type { Families, TreeLine } from "./subagents";

export const withoutFolderGroup = "without-folder";
export type Grouping = "none" | "state" | "project" | "machine";

const day = 24 * 3_600_000;

/** In milliseconds. */
export const foldTime = (days: number | "never") => (days === "never" ? Infinity : days * day);

export type ListEntry =
  | { kind: "row"; line: TreeLine; group: string }
  | { kind: "heading"; group: string }
  | { kind: "fold"; group: string; count: number; open: boolean };

/** The group of sessions that wait for the person, and the only one without a grouping. */
export const needsYouGroup = "needs-you";
export const recentGroup = "recent";
export const workingGroup = "working";
export const newGroup = "new";

const stateGroups = [workingGroup, newGroup, recentGroup];

interface Family {
  lines: TreeLine[];
  root: Session | undefined;
  /** Each session shown with it, folded subagents included. */
  members: readonly Session[];
}

function familiesOf(lines: readonly TreeLine[], tree: Families, now: number): Family[] {
  const found: { lines: TreeLine[]; members: Set<Session> }[] = [];
  for (const line of lines) {
    if (line.depth === 0) found.push({ lines: [], members: new Set() });
    const family = found.at(-1)!;
    family.lines.push(line);
    if (!line.row) continue;
    family.members.add(line.row);
    for (const below of tree.descendants.get(line.row.id) ?? []) {
      const section = sectionOf(below, now);
      if (section === "sessions" || section === "needs-you") family.members.add(below);
    }
  }
  return found.map((family) => ({
    lines: family.lines,
    root: family.lines[0]!.row,
    members: [...family.members],
  }));
}

function stateGroup({ members }: Family) {
  if (members.some((row) => row.state === "working" || row.hold)) return workingGroup;
  return members.some((row) => row.unread) ? newGroup : recentGroup;
}

const asks = (session: Session) => session.state === "needs-you";

function oldestRequest({ members }: Family) {
  return Math.min(...members.map((row) => row.request?.at ?? Infinity));
}

function requestOrder(a: Family, b: Family, orderedPins: boolean) {
  const pinned = Number(b.root?.pinnedAt != null) - Number(a.root?.pinnedAt != null);
  if (orderedPins && a.root?.pinnedAt != null && b.root?.pinnedAt != null) return 0;
  return pinned || oldestRequest(a) - oldestRequest(b);
}

/** Whether a session may fold away: nothing in it is new, runs, or was chosen to stay in view. */
export function isQuiet(session: Session, now: number, after: number) {
  return (
    session.state !== "working" &&
    !asks(session) &&
    !session.hold &&
    !session.unread &&
    session.pinnedAt === null &&
    now - movedAt(session) >= after
  );
}

export interface ArrangedList {
  entries: ListEntry[];
  /** The quiet sessions of a list that has no projects or computers to fold them away under. */
  earlier: { rows: ListEntry[]; count: number };
}

/**
  The main list from its lines in order: first the families in which a session needs the person,
  the oldest request first, then the rest in their groups, each with its quiet ones folded at the end.
  Without `needsYouFirst` those families stay in their groups, except when it groups by state.
  `foldAfter` is in milliseconds.
*/
export function arrangeList(
  lines: readonly TreeLine[],
  tree: Families,
  {
    grouping,
    needsYouFirst,
    foldAfter,
    now,
    openId,
    unfolded,
    folderRanks,
    orderedPins = false,
    projectOf = (id) => id,
  }: {
    grouping: Grouping;
    needsYouFirst: boolean;
    foldAfter: number;
    now: number;
    openId: string | null;
    unfolded: ReadonlySet<string>;
    /** The group of a project's sessions, the same for the project on every computer. */
    folderRanks?: ReadonlyMap<string, number>;
    orderedPins?: boolean;
    projectOf?: (id: string) => string;
  },
): ArrangedList {
  const waiting: Family[] = [];
  const groups = new Map<string, { shown: Family[]; quiet: Family[] }>();
  for (const family of familiesOf(lines, tree, now)) {
    if ((needsYouFirst || grouping === "state") && family.members.some(asks)) {
      waiting.push(family);
      continue;
    }
    const of = family.root ?? family.members[0];
    let key = recentGroup;
    if (grouping === "state") key = stateGroup(family);
    else if (grouping === "project" && of) key = projectOf(of.project);
    else if (grouping === "machine" && of) key = of.machine;
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { shown: [], quiet: [] }));
    const folds =
      family.members.length > 0 &&
      family.members.every((row) => row.id !== openId && isQuiet(row, now, foldAfter));
    (folds ? group.quiet : group.shown).push(family);
  }
  const entries: ListEntry[] = [];
  const earlier: ArrangedList["earlier"] = { rows: [], count: 0 };
  const rows = (group: string, shown: readonly Family[], to = entries) => {
    for (const family of shown)
      for (const line of family.lines) to.push({ kind: "row", line, group });
  };
  if (waiting.length) {
    entries.push({ kind: "heading", group: needsYouGroup });
    rows(
      needsYouGroup,
      waiting.sort((a, b) => requestOrder(a, b, orderedPins)),
    );
  }
  const inOrder = [...groups];
  if (grouping === "project")
    inOrder.sort(([a], [b]) => Number(a === withoutFolderGroup) - Number(b === withoutFolderGroup));
  if (grouping === "state")
    inOrder.sort(([a], [b]) => stateGroups.indexOf(a) - stateGroups.indexOf(b));
  if (grouping === "project" && folderRanks?.size)
    inOrder.sort(([a], [b]) => (folderRanks.get(a) ?? Infinity) - (folderRanks.get(b) ?? Infinity));
  for (const [group, { shown, quiet }] of inOrder) {
    if (shown.length || group !== recentGroup) entries.push({ kind: "heading", group });
    rows(group, shown);
    if (!quiet.length) continue;
    if (group === recentGroup) {
      earlier.count = quiet.length;
      rows(group, quiet, earlier.rows);
      continue;
    }
    const open = unfolded.has(group);
    entries.push({ kind: "fold", group, count: quiet.length, open });
    if (open) rows(group, quiet);
  }
  return { entries, earlier };
}

/** The request a session's running subagents wait with, the oldest first. */
export function waitingBelow(running: readonly Session[]) {
  const requests = running.filter(asks).sort(orders["needs-you"]);
  const first = requests[0];
  return first?.request
    ? { first, kind: first.request.kind, more: requests.length - 1 }
    : undefined;
}
