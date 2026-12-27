import {
  maxGitDiffLineLength,
  maxGitDiffLines,
  type DiffLine,
  type FileChange,
  type Hunk,
} from "@whaleshark/protocol";

export type PatchLines = { shown: true; hunks: Hunk[] } | { shown: "too-large" | "not-utf8" };

const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function codePointsAbove(text: string, max: number): boolean {
  if (text.length <= max) return false;
  let count = 0;
  for (const _ of text) {
    if (++count > max) return true;
  }
  return false;
}

const hunkHeader = /^(@{2,}) ((?:-\d+(?:,\d+)? )+)\+(\d+)(?:,\d+)? @{2,}/;

/**
 * Reads the hunks of a patch Git wrote for one file, in plain or combined form. Only `@@` hunk
 * headers and the lines after them are read. A patch that was `cut`, has more than
 * `maxGitDiffLines` lines or a line longer than `maxGitDiffLineLength` characters is `too-large`;
 * one with a line that is not UTF-8 is `not-utf8`.
 */
export function parsePatch(output: Buffer, cut: boolean): PatchLines {
  if (cut) return { shown: "too-large" };
  const hunks: Hunk[] = [];
  let hunk: Hunk | undefined;
  let columns = 1;
  let lines = 0;
  let notUtf8 = false;
  let start = 0;
  while (start < output.length) {
    let end = output.indexOf(0x0a, start);
    if (end === -1) end = output.length;
    const bytes = output.subarray(start, end);
    start = end + 1;
    if (++lines > maxGitDiffLines) return { shown: "too-large" };
    let text: string;
    try {
      text = strictUtf8.decode(bytes);
    } catch {
      if (hunk !== undefined) notUtf8 = true;
      continue;
    }
    if (codePointsAbove(text, maxGitDiffLineLength)) return { shown: "too-large" };
    const header = text.startsWith("@@") ? hunkHeader.exec(text) : null;
    if (header) {
      const [, ats = "", olds = ""] = header;
      columns = ats.length - 1;
      hunk = {
        oldStart: Number(/^-(\d+)/.exec(olds)?.[1] ?? 0),
        newStart: Number(header[3]),
        lines: [],
      };
      hunks.push(hunk);
      continue;
    }
    if (hunk === undefined) continue;
    const prefix = text.slice(0, columns);
    if (!/^[ +-]+$/.test(prefix) || prefix.length !== columns) {
      if (!text.startsWith("\\")) hunk = undefined;
      continue;
    }
    const kind: DiffLine["kind"] = prefix.includes("+")
      ? "added"
      : prefix.includes("-")
        ? "removed"
        : "context";
    hunk.lines.push({ kind, text: text.slice(columns) });
  }
  return notUtf8 ? { shown: "not-utf8" } : { shown: true, hunks };
}

export interface DiffSummary {
  mode?: { before: string; after: string };
  /**
   * The raw records in order: each one's status letter, such as `M`, `R` or `U`, and its paths,
   * the source first for `R` and `C`, as Git's bytes read as Latin-1.
   */
  records: { letter: string; paths: string[] }[];
  /** The counts of the last numstat record, null for a binary file, or undefined with none. */
  counts: { added: number; removed: number } | null | undefined;
}

/** Reads the output of `git diff --raw --numstat -z`. */
export function parseSummary(output: Buffer): DiffSummary {
  return readSummary(output.toString("latin1").split("\0"));
}

const numstat = /^(\d+|-)\t(\d+|-)\t(.*)$/s;

function readSummary(fields: string[]): DiffSummary {
  const summary: DiffSummary = { records: [], counts: undefined };
  for (let index = 0; index < fields.length; index++) {
    const field = fields[index] as string;
    if (field.startsWith(":")) {
      const modes = /^:([0-7]{6}) ([0-7]{6}) /.exec(field);
      if (modes && modes[1] !== modes[2] && modes[1] !== "000000" && modes[2] !== "000000") {
        summary.mode = { before: modes[1]!, after: modes[2]! };
      }
      const letter = field.slice(field.lastIndexOf(" ") + 1, field.lastIndexOf(" ") + 2);
      const count = letter === "R" || letter === "C" ? 2 : 1;
      summary.records.push({ letter, paths: fields.slice(index + 1, index + 1 + count) });
      index += count;
      continue;
    }
    const match = numstat.exec(field);
    if (!match) continue;
    summary.counts =
      match[1] === "-" || match[2] === "-"
        ? null
        : { added: Number(match[1]), removed: Number(match[2]) };
    if (match[3] === "") index += 2;
  }
  return summary;
}

export function changeKind(letters: readonly string[]): FileChange["change"] {
  if (letters.includes("R")) return "renamed";
  if (letters.includes("U")) return "modified";
  if (letters.includes("A") || letters.includes("C")) return "added";
  if (letters.includes("D")) return "deleted";
  return "modified";
}

/** Git writes raw records, numstats and patches in the same order. Fall back to single reads if they do not pair up. */
export function parseBatch(output: Buffer, maxPatchBytes: number) {
  const boundary = output.indexOf("\0\0");
  if (boundary < 0) return;
  const fields = output.toString("latin1", 0, boundary).split("\0");
  const count = fields.length / 3;
  if (!Number.isInteger(count)) return;
  const files = new Map<string, { summary: DiffSummary; lines: PatchLines }>();
  const header = "diff --git ";
  let start = boundary + 2;
  for (let i = 0; i < count; i++) {
    const raw = fields[2 * i]!;
    const path = fields[2 * i + 1]!;
    const stat = fields[2 * count + i]!;
    if (!/^:[^:]+ [AMD]$/.test(raw) || files.has(path) || numstat.exec(stat)?.[3] !== path) return;
    const summary = readSummary([raw, path, stat]);
    if (
      summary.counts === undefined ||
      output.toString("latin1", start, start + header.length) !== header
    )
      return;
    const next = output.indexOf("\n" + header, start);
    const end = next === -1 ? output.length : next + 1;
    files.set(path, {
      summary,
      lines: parsePatch(output.subarray(start, end), end - start > maxPatchBytes),
    });
    start = end;
  }
  return start === output.length ? files : undefined;
}
