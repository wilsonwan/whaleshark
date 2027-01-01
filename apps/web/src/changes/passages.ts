import { placed, type Hunk } from "../diff";
import type { LinePlace } from "./comments";

export const placeKey = (change: number, hunk: number, row: number) => `${change}:${hunk}:${row}`;

type Changes = readonly (readonly Hunk[])[];

function sideRows(hunk: Hunk, side: LinePlace["side"]) {
  const old = side === "old";
  const start = old ? hunk.oldStart : hunk.newStart;
  const rows: number[] = [];
  for (const [row, line] of hunk.lines.entries())
    if (line.kind !== (old ? "added" : "removed")) rows.push(row);
  return { start, rows };
}

export function diffRange(changes: Changes, anchor: LinePlace, end: LinePlace): LinePlace | null {
  const [change, index, first] = anchor.at.split(":").map(Number);
  const last = Number(end.at.split(":")[2]);
  if (
    anchor.section !== end.section ||
    change === undefined ||
    index === undefined ||
    first === undefined ||
    end.at !== placeKey(change, index, last) ||
    anchor.line === null ||
    end.line === null
  )
    return null;
  const hunk = changes[change]?.[index];
  if (!hunk || !placed(hunk) || hunk.lines[first]?.text !== anchor.code) return null;
  const original = sideRows(hunk, anchor.side);
  if (original.rows[anchor.line - original.start] !== first) return null;
  const side = anchor.side === "old" || end.side === "old" ? "old" : "new";
  const { start, rows } = sideRows(hunk, side);
  const from = rows.indexOf(Math.min(first, last));
  const to = rows.indexOf(Math.max(first, last));
  if (from < 0 || to < 0 || start + from < 1) return null;
  return {
    side,
    section: anchor.section,
    startLine: from === to ? undefined : start + from,
    line: start + to,
    at: placeKey(change, index, rows[to]!),
    code: rows
      .slice(from, to + 1)
      .map((row) => hunk.lines[row]!.text)
      .join("\n"),
  };
}

export function selectedRows(changes: Changes, at: string, place: LinePlace) {
  if (place.startLine === undefined || place.line === null) return new Set([at]);
  const [change, index] = at.split(":").map(Number);
  const hunk = changes[change!]?.[index!];
  if (!hunk) return new Set<string>();
  const { start, rows } = sideRows(hunk, place.side);
  return new Set(
    rows
      .slice(place.startLine - start, place.line - start + 1)
      .map((row) => placeKey(change!, index!, row)),
  );
}

export function placeComments<Comment extends LinePlace>(
  comments: readonly Comment[],
  changes: Changes,
): Map<string, Comment[]> {
  const found = new Map<Comment, string>();
  for (const [change, hunks] of changes.entries()) {
    for (const [index, hunk] of hunks.entries()) {
      for (const side of ["new", "old"] as const) {
        const candidates = comments.filter(
          (c) => !c.origin && c.side === side && found.get(c) !== c.at,
        );
        if (!candidates.length) continue;
        const { start, rows } = sideRows(hunk, side);
        for (const comment of candidates) {
          if (!placed(hunk)) {
            if (comment.line !== null) continue;
            for (const row of rows) {
              const line = hunk.lines[row]!;
              if (line.text === comment.code && (side === "new" || line.kind === "removed"))
                found.set(comment, placeKey(change, index, row));
              if (found.get(comment) === comment.at) break;
            }
            continue;
          }
          if (comment.line === null) continue;
          const from = (comment.startLine ?? comment.line) - start;
          const to = comment.line - start;
          const row = rows[to];
          if (from < 0 || row === undefined || from > to) continue;
          if (side === "old" && from === to && hunk.lines[row]!.kind !== "removed") continue;
          const code = rows
            .slice(from, to + 1)
            .map((i) => hunk.lines[i]!.text)
            .join("\n");
          if (code === comment.code) found.set(comment, placeKey(change, index, row));
        }
      }
    }
  }
  const byRow = new Map<string, Comment[]>();
  for (const comment of comments) {
    const at = found.get(comment);
    if (at !== undefined) byRow.set(at, [...(byRow.get(at) ?? []), comment]);
  }
  return byRow;
}
