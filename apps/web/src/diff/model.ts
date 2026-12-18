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

type ChangePath =
  | { change: "added" | "modified" | "deleted"; path: string; oldPath?: never }
  | { change: "renamed"; path: string; oldPath: string };

type ChangeContent = { binary: false; hunks: readonly Hunk[] } | { binary: true; hunks?: never };

export type FileChange = ChangePath &
  ChangeContent & {
    /** How many of its lines the server dropped to keep the item within its size limit. */
    linesOmitted?: number;
  };

export type ChangeKind = FileChange["change"];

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

/**
 * Whether the hunk's place in the file is known. One that starts at 0 on both sides is not: an
 * agent asking to replace text gives the text and not where it is.
 */
export function placed(hunk: Hunk): boolean {
  return hunk.lines.length === 0 || hunk.oldStart !== 0 || hunk.newStart !== 0;
}

/** The number of lines in all hunks. */
export const diffLength = (hunks: readonly Hunk[]) =>
  hunks.reduce((total, hunk) => total + hunk.lines.length, 0);
