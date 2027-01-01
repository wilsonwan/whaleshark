import type { PlacedRow } from "./card-places";

/** How many places of the conversation one group covers. */
const places = 32;

export type DisplayRow =
  | PlacedRow
  | { kind: "reports"; seq: number; id: string; count: number; open: boolean };

export interface RowGroup {
  key: number;
  rows: readonly DisplayRow[];
}

/** Null for a row that stays with the one before it, wherever that is. */
export function placeOf(row: DisplayRow): number | null {
  switch (row.kind) {
    case "entry":
      return row.item.seq;
    case "files":
      return row.calls[0]!.seq;
    case "work":
      return placeOf(row.steps[0]!);
    case "news":
      return placeOf(row.rows[0]!);
    case "reports":
    case "request":
      return row.seq;
    case "changes":
    case "pulls":
    case "card":
    case "made":
    case "failures":
      return null;
  }
}

const same = (a: readonly DisplayRow[], b: readonly DisplayRow[]) =>
  a.length === b.length && a.every((row, index) => row === b[index]);

/**
  Puts the rows of a conversation in groups. A row keeps its group while others come before or
  after it, and a group is the same object while its rows are.
*/
export function createRowGrouper() {
  let held: ReadonlyMap<number, RowGroup> = new Map();
  return (rows: readonly DisplayRow[]): readonly RowGroup[] => {
    const groups: Array<{ key: number; rows: DisplayRow[] }> = [];
    for (const row of rows) {
      const last = groups.at(-1);
      const place = placeOf(row);
      const key = Math.max(last?.key ?? 0, place === null ? 0 : Math.floor(place / places));
      if (last?.key === key) last.rows.push(row);
      else groups.push({ key, rows: [row] });
    }
    const kept = groups.map((group) => {
      const before = held.get(group.key);
      return before && same(before.rows, group.rows) ? before : group;
    });
    held = new Map(kept.map((group) => [group.key, group]));
    return kept;
  };
}
