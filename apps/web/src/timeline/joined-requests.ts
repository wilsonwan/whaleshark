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

export function joinRequests(items: readonly TimelineItem[]): readonly TimelineItem[] {
  const groups = closedTogether(items.filter(isRequest));
  if (!groups.length) return items;
  const lines = new Map(groups.map((group) => [group.at(-1)!.id, lineFor(group)]));
  return items.map((item) => lines.get(item.id) ?? item);
}
