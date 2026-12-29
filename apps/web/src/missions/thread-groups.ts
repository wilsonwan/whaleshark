import { canOpenThread, type Thread, type ThreadState } from "./threads";
import type { ThreadView } from "./thread-view";

/** The groups by their names, in the order they stand in. `every` has no heading. */
export const groupNames = {
  pinned: "Pinned",
  waiting: "Waiting on you",
  review: "Ready for review",
  working: "Working",
  landing: "Landing",
  idle: "Idle",
  today: "Today",
  yesterday: "Yesterday",
  week: "Last 7 days",
  earlier: "Earlier",
  every: "Threads",
  suggested: "Suggested",
  resolved: "Resolved",
  archived: "Archived",
} as const;
export type GroupKey = keyof typeof groupNames;
const groupOrder = Object.keys(groupNames) as GroupKey[];

export interface ThreadGroup {
  key: GroupKey;
  threads: readonly Thread[];
}

const ownGroups: Partial<Record<ThreadState, GroupKey>> = {
  suggested: "suggested",
  resolved: "resolved",
  archived: "archived",
};

function dayStart(now: number, daysAgo: number) {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - daysAgo);
  return day.getTime();
}

const byName = (a: Thread, b: Thread) =>
  a.title.localeCompare(b.title, undefined, { numeric: true }) || b.created - a.created;

/**
 * The threads in the groups that a view has, without empty ones and those switched off. A thread
 * stands in one group only. `now` says which day is today.
 */
export function groupThreads(
  threads: readonly Thread[],
  { group, sort, resolved, archived }: ThreadView,
  now: number,
): ThreadGroup[] {
  const days = [
    ["today", dayStart(now, 0)],
    ["yesterday", dayStart(now, 1)],
    ["week", dayStart(now, 6)],
  ] as const;
  const time = sort === "name" ? "created" : sort;
  const keyOf = (thread: Thread): GroupKey => {
    const { state } = thread;
    if (thread.pinned && state !== "archived" && state !== "resolved") return "pinned";
    const own = ownGroups[state];
    if (own) return own;
    if (group === "none") return "every";
    if (group === "date") return days.find(([, start]) => thread[time] >= start)?.[0] ?? "earlier";
    return state === "queued" ? "working" : (state as GroupKey);
  };
  const found = new Map<GroupKey, Thread[]>();
  for (const thread of threads) {
    const key = keyOf(thread);
    const members = found.get(key);
    if (members) members.push(thread);
    else found.set(key, [thread]);
  }
  if (!resolved) found.delete("resolved");
  if (!archived) found.delete("archived");
  for (const [key, members] of found)
    if (sort === "name") members.sort(byName);
    else if (key !== "suggested") members.sort((a, b) => b[time] - a[time]);
  return groupOrder.flatMap((key) => {
    const members = found.get(key);
    return members ? [{ key, threads: members }] : [];
  });
}

/** How many rows a group with a heading has until the person asks for all of them. */
const rowsAtFirst = 5;

/** What the person did with the groups of one project. */
export interface GroupFolds {
  isOpen: (group: GroupKey) => boolean;
  /** Whether it shows all of its rows once it is open. */
  isWhole: (group: GroupKey) => boolean;
}

export interface ListedGroup extends ThreadGroup {
  /** Whether it is open, and not only its heading on the screen. */
  isShown: boolean;
  /** Its threads that are on the screen. */
  rows: readonly Thread[];
  /** Whether it can leave threads out while it is open. */
  isLong: boolean;
  /** How many it leaves out while it is open. */
  left: number;
}

/** The list of threads as it is drawn. A search opens every group and leaves nothing out. */
export function listOfThreads(
  threads: readonly Thread[],
  { query, view, isOpen, isWhole }: { query: string; view: ThreadView } & GroupFolds,
  now: number,
): { groups: readonly ListedGroup[]; rows: readonly Thread[] } {
  const isSearching = query.trim() !== "";
  const groups = groupThreads(namedLike(threads, query), view, now).map(({ key, threads }) => {
    const showsAll = key === "every" || isSearching;
    const isShown = showsAll || isOpen(key);
    const isLong = !showsAll && threads.length > rowsAtFirst;
    const left = isLong && !isWhole(key) ? threads.length - rowsAtFirst : 0;
    const rows = isShown ? threads.slice(0, threads.length - left) : [];
    return { key, threads, isShown, rows, isLong, left };
  });
  return { groups, rows: groups.flatMap((group) => group.rows) };
}

/**
 * The thread before or after another one in the list, among the visible rows that can open.
 * One that is not shown itself counts at the place where it would stand.
 */
export function neighbourOf(
  id: string,
  step: 1 | -1,
  threads: readonly Thread[],
  rows: readonly Thread[],
  view: ThreadView,
  now: number,
): Thread | undefined {
  const every = groupThreads(threads, { ...view, resolved: true, archived: true }, now);
  const places = new Map(
    every.flatMap((group) => group.threads).map((thread, index) => [thread.id, index]),
  );
  const own = places.get(id);
  if (own === undefined) return undefined;
  const opens = rows.filter((row) => canOpenThread(row) && row.id !== id);
  const isBeyond = (row: Thread) => (places.get(row.id)! - own) * step > 0;
  return step > 0 ? opens.find(isBeyond) : opens.findLast(isBeyond);
}

/** The threads whose names have the text in them, however it is written. */
export function namedLike(threads: readonly Thread[], text: string): readonly Thread[] {
  const wanted = text.trim().toLowerCase();
  return wanted ? threads.filter(({ title }) => title.toLowerCase().includes(wanted)) : threads;
}
