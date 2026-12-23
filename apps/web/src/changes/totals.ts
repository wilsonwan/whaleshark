import { useMemo } from "react";
import { lineCounts } from "../diff";
import type { TimelineItem } from "../timeline";

interface Totals {
  added: number;
  removed: number;
}

const counted = new WeakMap<TimelineItem, Totals>();

function totalsOf(item: TimelineItem): Totals | null {
  if (item.kind !== "tool" || item.tool.kind !== "edit" || item.status !== "done") return null;
  let totals = counted.get(item);
  if (!totals) {
    totals = lineCounts(item.tool.changes.flatMap((change) => change.hunks ?? []));
    counted.set(item, totals);
  }
  return totals;
}

/** The lines the edits among the items added and removed, or null when there is no edit. */
export function editTotals(items: readonly TimelineItem[]): Totals | null {
  const edits = items.map(totalsOf).filter((totals) => totals !== null);
  if (edits.length === 0) return null;
  return edits.reduce((sum, { added, removed }) => ({
    added: sum.added + added,
    removed: sum.removed + removed,
  }));
}

export function useEditTotals(items: readonly TimelineItem[]) {
  return useMemo(() => editTotals(items), [items]);
}
