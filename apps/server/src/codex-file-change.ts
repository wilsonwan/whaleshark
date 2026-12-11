import type { DiffLine, FileChange, Hunk } from "@whaleshark/protocol";
import { isFields } from "./codex-rpc.ts";
import { jsonBytes, maxContentBytes } from "./item-size.ts";

/** No item can hold more lines than this, because each takes at least this much JSON. */
export const maxItemLines = Math.floor(
  maxContentBytes / jsonBytes({ kind: "added", text: "" } satisfies DiffLine),
);

const hunkHeader = /^@@ -(\d{1,9})(?:,(\d{1,9}))? \+(\d{1,9})(?:,(\d{1,9}))? @@/;

/** How many more lines an item takes. It is shared by the item's changes. */
export interface LineBudget {
  left: number;
}

export interface ReadChange {
  change: FileChange;
  /** Whether the change's diff could be parsed. When not, its hunks are empty. */
  readable: boolean;
}

/**
 * One entry of a `fileChange` item's `changes`, or undefined when it does not match its schema.
 * Codex gives a unified diff only for an update; for an added or a deleted file `diff` is the
 * file's content.
 */
export function readFileChange(value: unknown, budget: LineBudget): ReadChange | undefined {
  if (!isFields(value) || !isFields(value.kind)) return undefined;
  const { path, diff, kind } = value;
  if (typeof path !== "string" || typeof diff !== "string") return undefined;
  switch (kind.type) {
    case "add":
      return wholeFile("added", path, diff, budget);
    case "delete":
      return wholeFile("deleted", path, diff, budget);
    case "update": {
      const movePath = kind.move_path ?? null;
      if (movePath !== null && typeof movePath !== "string") return undefined;
      const parsed = parseHunks(withoutMoveNote(diff, movePath), budget);
      const { hunks, linesOmitted } = parsed ?? { hunks: [], linesOmitted: 0 };
      const rest = { binary: false, hunks, linesOmitted };
      return {
        change:
          movePath === null
            ? { change: "modified", path, ...rest }
            : { change: "renamed", path: movePath, oldPath: path, ...rest },
        readable: parsed !== undefined,
      };
    }
    default:
      return undefined;
  }
}

/** Codex ends the diff of a moved file with a blank line and this note. */
function withoutMoveNote(diff: string, movePath: string | null): string {
  const note = `\n\nMoved to: ${movePath}`;
  return movePath !== null && diff.endsWith(note) ? diff.slice(0, -note.length) : diff;
}

function wholeFile(
  change: "added" | "deleted",
  path: string,
  content: string,
  budget: LineBudget,
): ReadChange {
  const added = change === "added";
  const lines: DiffLine[] = [];
  let linesOmitted = 0;
  for (const text of linesOf(content)) {
    if (take(budget)) lines.push({ kind: added ? "added" : "removed", text });
    else linesOmitted++;
  }
  const hunk: Hunk = { oldStart: added ? 0 : 1, newStart: added ? 1 : 0, lines };
  return {
    change: {
      change,
      path,
      binary: false,
      hunks: lines.length > 0 ? [hunk] : [],
      linesOmitted,
    },
    readable: true,
  };
}

function parseHunks(
  diff: string,
  budget: LineBudget,
): { hunks: Hunk[]; linesOmitted: number } | undefined {
  const hunks: Hunk[] = [];
  let linesOmitted = 0;
  let headers = 0;
  let hunk: Hunk = { oldStart: 0, newStart: 0, lines: [] };
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of linesOf(diff)) {
    if (line.startsWith("\\")) continue;
    if (oldLeft === 0 && newLeft === 0) {
      const header = hunkHeader.exec(line);
      if (header === null) continue;
      headers++;
      hunk = { oldStart: Number(header[1]), newStart: Number(header[3]), lines: [] };
      oldLeft = Number(header[2] ?? 1);
      newLeft = Number(header[4] ?? 1);
      continue;
    }
    const kind = lineKind(line);
    if (kind === undefined) return undefined;
    if (kind !== "added") oldLeft--;
    if (kind !== "removed") newLeft--;
    if (oldLeft < 0 || newLeft < 0) return undefined;
    if (!take(budget)) {
      linesOmitted++;
      continue;
    }
    if (hunk.lines.length === 0) hunks.push(hunk);
    hunk.lines.push({ kind, text: line.slice(1) });
  }
  if (oldLeft > 0 || newLeft > 0) return undefined;
  return headers > 0 || diff.trim() === "" ? { hunks, linesOmitted } : undefined;
}

function lineKind(line: string): DiffLine["kind"] | undefined {
  if (line === "" || line.startsWith(" ")) return "context";
  if (line.startsWith("+")) return "added";
  return line.startsWith("-") ? "removed" : undefined;
}

function take(budget: LineBudget): boolean {
  if (budget.left === 0) return false;
  budget.left--;
  return true;
}

function* linesOf(text: string): Generator<string> {
  let start = 0;
  while (start < text.length) {
    const end = text.indexOf("\n", start);
    if (end === -1) {
      yield text.slice(start);
      return;
    }
    yield text.slice(start, end);
    start = end + 1;
  }
}
