import type { MadeFile, ThreadNote } from "../missions";
import type { DisplayRow } from "./row-groups";
import type { RowMark } from "./marks";
import { pullKey } from "./opened-pulls";
import type { StepRow, TimelineRow } from "./work";

const sameList = <Entry>(
  a: readonly Entry[],
  b: readonly Entry[],
  same: (a: Entry, b: Entry) => boolean = Object.is,
) => a.length === b.length && a.every((entry, index) => same(entry, b[index]!));

const sameNotes = (a: readonly ThreadNote[] = [], b: readonly ThreadNote[] = []) => sameList(a, b);

const sameFile = (a: MadeFile, b: MadeFile) => a.file === b.file && a.title === b.title;

const sameMark = (a: RowMark | undefined, b: RowMark | undefined) =>
  a?.time === b?.time && a?.isNew === b?.isNew;

function sameRow(a: TimelineRow, b: TimelineRow): boolean {
  if (a.kind === "entry" && b.kind === "entry")
    return (
      a.item === b.item &&
      a.tight === b.tight &&
      a.divider === b.divider &&
      a.closing === b.closing &&
      sameMark(a.mark, b.mark) &&
      sameNotes(a.above, b.above) &&
      sameNotes(a.below, b.below) &&
      sameList(a.suggested ?? [], b.suggested ?? [])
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
  if (a.kind === "news" && b.kind === "news")
    return (
      !a.leads === !b.leads &&
      sameMark(a.mark, b.mark) &&
      sameNotes(a.notes, b.notes) &&
      sameList(a.rows, b.rows, sameRow)
    );
  if (a.kind === "pulls" && b.kind === "pulls")
    return (
      a.seq === b.seq && sameList(a.pulls, b.pulls, (one, other) => pullKey(one) === pullKey(other))
    );
  if (a.kind === "made" && b.kind === "made")
    return a.message === b.message && a.more === b.more && sameList(a.files, b.files, sameFile);
  return a.kind === "request" && b.kind === "request" && a.seq === b.seq && a.item === b.item;
}

/** Stays the same while a row grows at its end. */
export function rowKey(row: DisplayRow): string {
  switch (row.kind) {
    case "reports":
      return "reports:" + row.id;
    case "entry":
      return "entry:" + row.item.id;
    case "files":
      return "files:" + row.calls[0]!.id;
    case "changes":
      return "changes:" + row.edits[0]!.id;
    case "work":
      return "work:" + rowKey(row.steps[0]!);
    case "news":
      return "news:" + rowKey(row.rows[0]!);
    case "request":
      return "request:" + row.seq;
    case "pulls":
      return "pulls:" + row.seq;
    case "made":
      return "made:" + row.message;
    case "card":
      return "card:" + row.card.key;
    case "failures":
      return "failures:" + rowKey(row.steps.at(-1)!);
  }
}

/** Gives each row that is the same as in the list before as the same object. */
export function createRowKeeper() {
  let held: readonly TimelineRow[] = [];
  return (rows: readonly TimelineRow[]): readonly TimelineRow[] => {
    let byKey: ReadonlyMap<string, TimelineRow> | null = null;
    const before = (row: TimelineRow, index: number) => {
      const there = held[index];
      if (there && (sameRow(there, row) || rowKey(there) === rowKey(row))) return there;
      byKey ??= new Map(held.map((one) => [rowKey(one), one]));
      return byKey.get(rowKey(row));
    };
    held = rows.map((row, index) => {
      const one = before(row, index);
      return one && sameRow(one, row) ? one : row;
    });
    return held;
  };
}
