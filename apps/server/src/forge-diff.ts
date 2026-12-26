import type { ForgeChangedFile, ForgeFileDiff, Hunk } from "@whaleshark/protocol";
import { redact } from "./forge-run.ts";
import { parsePatch } from "./git-diff.ts";
import { maxPatchBytes } from "./git.ts";

const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: |\r?$)/;

function complete(patch: string, hunks: Hunk[], file: ForgeChangedFile) {
  const lines = patch.split("\n");
  if (lines.at(-1) === "") lines.pop();
  let position = 0;
  let added = 0;
  let removed = 0;
  let oldEnd = 0;
  let newEnd = 0;
  let oldFinished = false;
  let newFinished = false;
  for (const hunk of hunks) {
    const match = header.exec(lines[position++]!);
    if (!match) return false;
    const oldCount = Number(match[2] ?? 1);
    const newCount = Number(match[4] ?? 1);
    const { oldStart, newStart } = hunk;
    const oldOffset = oldCount ? oldStart - 1 : oldStart;
    const newOffset = newCount ? newStart - 1 : newStart;
    const gap = oldOffset - oldEnd;
    if (gap < 0 || gap !== newOffset - newEnd) return false;
    if (gap > 0 && (oldFinished || newFinished)) return false;
    oldEnd = oldOffset + oldCount;
    newEnd = newOffset + newCount;
    if (!Number.isSafeInteger(oldEnd) || !Number.isSafeInteger(newEnd)) return false;
    let oldLines = 0;
    let newLines = 0;
    for (const line of hunk.lines) {
      const inOld = line.kind !== "added";
      const inNew = line.kind !== "removed";
      if ((inOld && oldFinished) || (inNew && newFinished)) return false;
      if (!inOld) added++;
      else oldLines++;
      if (!inNew) removed++;
      else newLines++;
      position++;
      if (/^\\ No newline at end of file\r?$/.test(lines[position] ?? "")) {
        oldFinished ||= inOld;
        newFinished ||= inNew;
        position++;
      }
      line.text = redact(line.text.replace(/(?!\t)\p{Cc}/gu, ""));
    }
    if (
      oldLines !== oldCount ||
      newLines !== newCount ||
      hunk.lines.every((line) => line.kind === "context")
    )
      return false;
  }
  return (
    hunks.length > 0 &&
    position === lines.length &&
    added === file.additions &&
    removed === file.deletions
  );
}

export function fileDiff(file: ForgeChangedFile, patch: unknown): ForgeFileDiff {
  const { binary, additions, deletions, path, oldPath, change } = file;
  const diff = { path, ...(oldPath && { oldPath }), change, linesOmitted: 0 };
  function hidden(shown: Exclude<ForgeFileDiff["shown"], true>): ForgeFileDiff {
    return {
      diff: { ...diff, binary: true },
      shown,
      added: shown === "binary" ? null : additions,
      removed: shown === "binary" ? null : deletions,
    };
  }
  if (binary) return hidden("binary");
  if (typeof patch !== "string") return hidden("unavailable");
  if (Buffer.byteLength(patch) > maxPatchBytes) return hidden("too-large");
  if (/^(?:Binary files .+ differ\r?\n?$|GIT binary patch\r?\n)/.test(patch))
    return hidden("binary");
  if (/\p{Cs}/u.test(patch)) return hidden("not-utf8");
  const parsed = parsePatch(Buffer.from(patch), false);
  if (parsed.shown !== true) return hidden(parsed.shown);
  if (!complete(patch, parsed.hunks, file)) return hidden("unavailable");
  const result = {
    diff: { ...diff, binary: false, hunks: parsed.hunks },
    shown: true as const,
    added: additions,
    removed: deletions,
  };
  return fitDiff(result);
}

export function fitDiff(result: ForgeFileDiff): ForgeFileDiff {
  if (Buffer.byteLength(JSON.stringify(result)) < 4 * 1024 * 1024) return result;
  const { path, change, oldPath, linesOmitted } = result.diff;
  return {
    ...result,
    shown: "too-large",
    diff: { path, change, oldPath, linesOmitted, binary: true },
  };
}
