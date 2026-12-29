import type { Thread, ThreadState } from "./threads";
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
  const keyOf = (thread: Thread): GroupKey => {
    const { state } = thread;
    if (thread.pinned && state !== "archived") return "pinned";
    const own = ownGroups[state];
    if (own) return own;
    if (group === "none") return "every";
    if (group === "date") return days.find(([, start]) => thread[sort] >= start)?.[0] ?? "earlier";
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
    if (key !== "suggested") members.sort((a, b) => b[sort] - a[sort]);
  return groupOrder.flatMap((key) => {
    const members = found.get(key);
    return members ? [{ key, threads: members }] : [];
  });
}

/** The threads whose names have the text in them, however it is written. */
export function namedLike(threads: readonly Thread[], text: string): readonly Thread[] {
  const wanted = text.trim().toLowerCase();
  return wanted ? threads.filter(({ title }) => title.toLowerCase().includes(wanted)) : threads;
}
