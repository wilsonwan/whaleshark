/*
  A change to one file, as structured hunks and lines. The UI never parses diff text.
*/

export type DiffLineKind = "context" | "added" | "removed";

export interface DiffLine {
  kind: DiffLineKind;
  /** The line's text, without its line break. */
  text: string;
}

export interface Hunk {
  /** The number of the hunk's first line in the old file. */
  oldStart: number;
  /** The number of the hunk's first line in the new file. */
  newStart: number;
  lines: readonly DiffLine[];
}

/** Where the file is: a rename alone has the path before. */
type ChangePath =
  | { change: "added" | "modified" | "deleted"; path: string; oldPath?: never }
  | { change: "renamed"; path: string; oldPath: string };

/** What changed in it: a binary file has no hunks. */
type ChangeContent = { binary: false; hunks: readonly Hunk[] } | { binary: true; hunks?: never };

export type FileChange = ChangePath &
  ChangeContent & {
    /** How many of its lines the server dropped to keep the item within its size limit. */
    linesOmitted?: number;
  };

export type ChangeKind = FileChange["change"];

/** The numbers of lines added and removed, counted from the hunks. */
export function lineCounts(hunks: readonly Hunk[] | undefined): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const hunk of hunks ?? []) {
    for (const line of hunk.lines) {
      if (line.kind === "added") added++;
      else if (line.kind === "removed") removed++;
    }
  }
  return { added, removed };
}

/** The hunk's header: "@@ -84,14 +84,22 @@". */
export function hunkHeader(hunk: Hunk): string {
  let old = 0;
  let next = 0;
  for (const line of hunk.lines) {
    if (line.kind !== "added") old++;
    if (line.kind !== "removed") next++;
  }
  return `@@ -${hunk.oldStart},${old} +${hunk.newStart},${next} @@`;
}

/** The number of lines in all hunks. */
export const diffLength = (hunks: readonly Hunk[]) =>
  hunks.reduce((total, hunk) => total + hunk.lines.length, 0);
