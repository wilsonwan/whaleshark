import { z } from "zod";
import {
  gitCommitIdSchema,
  gitDiffHiddenReasons,
  gitPathSchema,
  maxGitDiffLineLength,
  maxGitDiffLines,
} from "./git.ts";
import { safeCount } from "./messages.ts";
import { fileChangeKinds, fileChangeSchema } from "./timeline.ts";
import { byteLength } from "./worktrees.ts";

export const forgeFilePathSchema = gitPathSchema.refine(
  (path) =>
    byteLength(path) <= 4096 &&
    !/[\p{Cc}\p{Cs}]/u.test(path) &&
    !/(?:gh[pousr]_|github_pat_)[\w.-]+/i.test(path),
);

export const forgeChangedFileSchema = z
  .object({
    path: forgeFilePathSchema,
    oldPath: forgeFilePathSchema.optional(),
    change: z.enum(fileChangeKinds),
    additions: safeCount(),
    deletions: safeCount(),
    binary: z.boolean(),
    blob: gitCommitIdSchema.optional(),
  })
  .refine((file) => (file.change === "renamed") === (file.oldPath !== undefined));

export const forgeFileDiffSchema = z
  .object({
    diff: fileChangeSchema,
    fallback: z.enum(["history", "unavailable"]).optional(),
    shown: z.union([z.literal(true), z.enum([...gitDiffHiddenReasons, "unavailable"])]),
    added: safeCount().nullable(),
    removed: safeCount().nullable(),
  })
  .refine(({ diff, shown, added, removed }) => {
    if (
      diff.binary !== (shown !== true) ||
      diff.linesOmitted !== 0 ||
      (added === null) !== (shown === "binary") ||
      (removed === null) !== (shown === "binary") ||
      !forgeFilePathSchema.safeParse(diff.path).success ||
      (diff.oldPath !== undefined && !forgeFilePathSchema.safeParse(diff.oldPath).success)
    )
      return false;
    let lines = 0;
    for (const hunk of diff.hunks ?? []) {
      lines += 1 + hunk.lines.length;
      if (
        lines > maxGitDiffLines ||
        hunk.lines.some(
          ({ text }) =>
            text.length >= maxGitDiffLineLength && Array.from(text).length >= maxGitDiffLineLength,
        )
      )
        return false;
    }
    return true;
  });

export type ForgeChangedFile = z.output<typeof forgeChangedFileSchema>;
export type ForgeFileDiff = z.output<typeof forgeFileDiffSchema>;
