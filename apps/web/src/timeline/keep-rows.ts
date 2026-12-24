import type { StepRow, TimelineRow } from "./work";

const sameList = <Entry>(
  a: readonly Entry[],
  b: readonly Entry[],
  same: (a: Entry, b: Entry) => boolean = Object.is,
) => a.length === b.length && a.every((entry, index) => same(entry, b[index]!));

function sameRow(a: TimelineRow, b: TimelineRow): boolean {
  if (a.kind === "entry" && b.kind === "entry")
    return (
      a.item === b.item && a.tight === b.tight && a.divider === b.divider && a.closing === b.closing
    );
  if (a.kind === "files" && b.kind === "files")
    return a.tight === b.tight && sameList(a.calls, b.calls);
  if (a.kind === "changes" && b.kind === "changes") return sameList(a.edits, b.edits);
  if (a.kind === "work" && b.kind === "work")
    return sameList<StepRow>(
      a.steps,
      b.steps,
      (one, other) => one === other || sameRow(one, other),
    );
  return a.kind === "request" && b.kind === "request" && a.seq === b.seq && a.item === b.item;
}

/** Stays the same while a row grows at its end. */
export function rowKey(row: TimelineRow): string {
  switch (row.kind) {
    case "entry":
      return "entry:" + row.item.id;
    case "files":
      return "files:" + row.calls[0]!.id;
    case "changes":
      return "changes:" + row.edits[0]!.id;
    case "work":
      return "work:" + rowKey(row.steps[0]!);
    case "request":
      return "request:" + row.seq;
    case "pulls":
      return "pulls:" + row.seq;
  }
}

/** Gives each row that is the same as in the list before as the same object. */
export function createRowKeeper() {
  let held: ReadonlyMap<string, TimelineRow> = new Map();
  return (rows: readonly TimelineRow[]): readonly TimelineRow[] => {
    const next = new Map<string, TimelineRow>();
    const kept = rows.map((row) => {
      const key = rowKey(row);
      const before = held.get(key);
      const shown = before && sameRow(before, row) ? before : row;
      next.set(key, shown);
      return shown;
    });
    held = next;
    return kept;
  };
}
