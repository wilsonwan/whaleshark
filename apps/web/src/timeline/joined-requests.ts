import { closedTogether, type PlacedApproval } from "../requests";
import type { RequestItem, TimelineItem } from "./model";

const none: readonly PlacedApproval[] = [];
const joinedOf = new WeakMap<TimelineItem, readonly PlacedApproval[]>();
const lineOf = new WeakMap<TimelineItem, TimelineItem>();

/** The requests that a line stands for, when it is more than its own. */
export const joinedWith = (item: TimelineItem): readonly PlacedApproval[] =>
  joinedOf.get(item) ?? none;

const isRequest = (item: TimelineItem): item is RequestItem => item.kind === "request";

/** The same object as before while the same requests are in it, so that it is not drawn again. */
function lineFor(group: ReadonlyArray<RequestItem & PlacedApproval>): TimelineItem {
  const last = group.at(-1)!;
  const before = lineOf.get(last);
  const held = before && joinedWith(before);
  if (before && held?.length === group.length && held.every((item, at) => item === group[at]))
    return before;
  const line: TimelineItem = { ...last };
  joinedOf.set(line, group);
  lineOf.set(last, line);
  return line;
}

/**
  The items with one line for requests that were asked as one, where the last of them was. `asked`
  are those the open card shows, which has the place of the first.
*/
export function joinRequests(
  items: readonly TimelineItem[],
  asked: readonly PlacedApproval[],
): readonly TimelineItem[] {
  const groups = closedTogether(items.filter(isRequest));
  if (groups.length === 0 && asked.length === 0) return items;
  const left = new Set(asked.slice(1).map(({ request }) => request));
  const lines = new Map<string, TimelineItem>();
  for (const group of groups) {
    for (const { request } of group.slice(0, -1)) left.add(request);
    lines.set(group.at(-1)!.request, lineFor(group));
  }
  return items.flatMap((item) => {
    if (!isRequest(item)) return [item];
    return left.has(item.request) ? [] : [lines.get(item.request) ?? item];
  });
}
