import { z } from "zod";
import { gitPathSchema, gitTargetSchema, isGitPath } from "./git.ts";
import { boundedText, safeCount } from "./messages.ts";
import { maxPathLength } from "./paths.ts";

/** The most entries of one folder the server reads. */
export const maxFilesEntriesRead = 20_000;
export const maxFilesListed = 5000;
/** Measured on the entries encoded as JSON. */
export const maxFilesListedBytes = 8 * 1024 * 1024;
export const maxFilePageBytes = 1024 * 1024;
/** In characters. */
export const maxFileVersionLength = 200;

/** A path relative to the working folder, by the rules of `gitPathSchema`, or `""` for the folder itself. */
export const filesPathSchema = z.union([z.literal(""), gitPathSchema]);

export const fileEntryNameSchema = boundedText(maxPathLength).refine(
  (name) => !name.includes("/") && isGitPath(name),
  "expected a name of one entry, not .git",
);

export const fileEntryKinds = ["folder", "file", "link", "other"] as const;
export const fileLinkTargets = ["file", "folder", "other", "outside", "broken"] as const;
export const filesIgnoredStates = ["marked", "none", "unknown"] as const;

export const fileLinkSchema = z
  .object({
    to: z.enum(fileLinkTargets),
    /**
     * The real path the link leads to, relative to the working folder. Null when `to` is
     * `outside` or `broken`, and when the real path is not valid UTF-8.
     */
    target: filesPathSchema.nullable(),
  })
  .refine((link) => link.target === null || (link.to !== "outside" && link.to !== "broken"), {
    path: ["target"],
    message: "expected no target for a link that leads outside or is broken",
  });

export type FileLink = z.output<typeof fileLinkSchema>;

const entryFields = {
  name: fileEntryNameSchema,
  /** Present, and true, only when Git ignores the entry. */
  ignored: z.literal(true).optional(),
};

export const fileEntrySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("folder"), ...entryFields }),
  z.object({ kind: z.literal("file"), size: safeCount(), ...entryFields }),
  z.object({ kind: z.literal("link"), link: fileLinkSchema, ...entryFields }),
  z.object({ kind: z.literal("other"), ...entryFields }),
]);

export type FileEntry = z.output<typeof fileEntrySchema>;

export const filesListParamsSchema = z.object({
  target: gitTargetSchema,
  /** The folder to list. The working folder itself when absent. */
  path: gitPathSchema.optional(),
});

export const filesListResultSchema = z
  .object({
    path: filesPathSchema,
    /** Folders first, then every other kind, each by name ignoring case, with ties in byte order. */
    entries: z.array(fileEntrySchema).max(maxFilesListed),
    truncated: z.boolean(),
    /** How many entries were read, the listed and the left out. */
    total: safeCount().max(maxFilesEntriesRead),
    /** False when the folder held more entries than the server reads. */
    complete: z.boolean(),
    /** Entries counted in `total` and never listed, because their names are not valid UTF-8. */
    unlisted: safeCount().max(maxFilesEntriesRead),
    ignored: z.enum(filesIgnoredStates),
  })
  .refine((result) => result.entries.length + result.unlisted <= result.total, {
    path: ["total"],
    message: "expected a total of at least the entries and the unlisted names",
  })
  .refine(
    (result) => result.ignored === "marked" || result.entries.every((entry) => !entry.ignored),
    { path: ["entries"], message: "expected ignored marks only when ignored is marked" },
  );

export type FilesListResult = z.output<typeof filesListResultSchema>;

export const fileVersionSchema = boundedText(maxFileVersionLength);

export const filesReadParamsSchema = z.object({
  target: gitTargetSchema,
  path: gitPathSchema,
  /** The byte to start at. 0 when absent. */
  offset: safeCount().optional(),
  /** A `version` from an earlier read. When it is the file's version now, nothing is read. */
  known: fileVersionSchema.optional(),
});

export const fileContentKinds = ["text", "binary", "not-utf8", "unchanged"] as const;

export const fileContentSchema = z.discriminatedUnion("kind", [
  /** At most 1 MiB of UTF-8 is at most 1,048,576 UTF-16 code units. */
  z.object({ kind: z.literal("text"), text: z.string().max(maxFilePageBytes) }),
  z.object({ kind: z.literal("binary") }),
  z.object({ kind: z.literal("not-utf8") }),
  z.object({ kind: z.literal("unchanged") }),
]);

export type FileContent = z.output<typeof fileContentSchema>;

export const filesReadResultSchema = z
  .object({
    version: fileVersionSchema,
    size: safeCount(),
    /** For `unchanged`, the `offset` asked for. */
    start: safeCount(),
    /** Null when the page reaches the end of the file, and for `unchanged`. */
    next: safeCount().nullable(),
    content: fileContentSchema,
  })
  .refine(
    (result) =>
      result.next === null ||
      (result.next > result.start && result.next - result.start <= maxFilePageBytes),
    { path: ["next"], message: `expected next within ${maxFilePageBytes} bytes after start` },
  )
  .refine((result) => result.content.kind !== "unchanged" || result.next === null, {
    path: ["next"],
    message: "expected no next page for an unchanged file",
  });

export type FilesReadResult = z.output<typeof filesReadResultSchema>;
