import { z } from "zod";
import { gitPathSchema, gitTargetSchema, isGitPath } from "./git.ts";
import { boundedText, safeCount } from "./messages.ts";
import { entityIdSchema } from "./names.ts";
import { itemIdSchema } from "./timeline.ts";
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

export const linkedFileReadFeature = "linked-file-read";

export function isLinkedFilePath(path: string) {
  const drive = /^[a-z]:[/\\]/i.test(path);
  if (!drive && (!path.startsWith("/") || path.includes("\\"))) return false;
  const rest = drive ? path.slice(3).replaceAll("\\", "/") : path.slice(1);
  return !/[\p{Cc}\p{Cs}]/u.test(path) && isGitPath(rest);
}

export const filesReadLinkedParamsSchema = filesReadParamsSchema.omit({ target: true }).extend({
  session: entityIdSchema,
  item: itemIdSchema,
  path: boundedText(maxPathLength).refine(isLinkedFilePath, "expected an absolute local file path"),
});
export type FilesReadLinkedParams = z.output<typeof filesReadLinkedParamsSchema>;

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
export type FilesReadLinkedResult = FilesReadResult;

/** In characters. */
export const maxSearchQueryLength = 1000;
export const maxSearchLines = 2000;
export const maxSearchLinesPerFile = 100;
export const maxSearchFiles = 500;
/** Measured on the `files` of a result encoded as JSON. */
export const maxSearchBytes = 8 * 1024 * 1024;
/** The most characters of a line's text a result holds, counted as code points. */
export const maxSearchLineLength = 400;
/** How many characters before the first match a cut line keeps, when the match is that far in. */
export const searchContextBefore = 100;

export const searchCuts = ["none", "start", "end", "both"] as const;

export const filesSearchParamsSchema = z.object({
  target: gitTargetSchema,
  query: boundedText(maxSearchQueryLength).refine(
    (query) => !["\u0000", "\n", "\r"].some((forbidden) => query.includes(forbidden)),
    "expected a query with no NUL and no line end",
  ),
  /** True for a regular expression in Git's extended syntax. A literal search when absent. */
  regex: z.boolean().optional(),
  /** Case is ignored when absent. */
  caseSensitive: z.boolean().optional(),
  /** The folder to search in. The working folder itself when absent. */
  path: gitPathSchema.optional(),
});

const maxSearchLineUnits = maxSearchLineLength * 2;

const searchTextSchema = z
  .string()
  .max(maxSearchLineUnits)
  .refine((text) => Array.from(text).length <= maxSearchLineLength, {
    message: `expected at most ${maxSearchLineLength} characters`,
  });

export const searchLineSchema = z
  .object({
    line: safeCount().min(1),
    /** The line, or the part of it that holds its first match. */
    text: searchTextSchema,
    /** Which ends of the full line `text` leaves out. */
    cut: z.enum(searchCuts),
    /** Where the first match starts in `text`, in UTF-16 code units from 0. */
    column: safeCount(),
    /**
     * The first match's length in UTF-16 code units, clipped at the end of `text`. Null for a
     * regular expression.
     */
    length: safeCount().nullable(),
  })
  .refine((line) => line.column <= line.text.length, {
    path: ["column"],
    message: "expected a column inside the text",
  })
  .refine((line) => line.length === null || line.column + line.length <= line.text.length, {
    path: ["length"],
    message: "expected a match inside the text",
  });

export type SearchLine = z.output<typeof searchLineSchema>;

export const searchFileSchema = z.object({
  path: gitPathSchema,
  /** In line order. */
  lines: z.array(searchLineSchema).min(1).max(maxSearchLinesPerFile),
  /** How many more matching lines Git reported in the file, beyond `lines`. */
  more: safeCount(),
});

export type SearchFile = z.output<typeof searchFileSchema>;

export const filesSearchResultSchema = z
  .object({
    /** In byte order of their paths, as Git gives them. */
    files: z.array(searchFileSchema).max(maxSearchFiles),
    /** False when the search stopped at a limit, so that more matches may exist. */
    complete: z.boolean(),
    /** Matching lines left out because their file's name or the line is not valid UTF-8. */
    skipped: safeCount(),
  })
  .refine(
    (result) =>
      result.files.reduce((total, file) => total + file.lines.length, 0) <= maxSearchLines,
    { path: ["files"], message: `expected at most ${maxSearchLines} lines in all` },
  );

export type FilesSearchResult = z.output<typeof filesSearchResultSchema>;

/** In characters, counted as code points. */
export const maxFindQueryLength = 200;
export const maxFindPaths = 50;

export const filesFindParamsSchema = z.object({
  refresh: z.boolean().optional(),
  folders: z.literal(true).optional(),
  target: gitTargetSchema,
  /** Matched against each file's path with case ignored. Every file matches an empty query. */
  query: z
    .string()
    .max(maxFindQueryLength * 2)
    .refine(
      (query) => Array.from(query).length <= maxFindQueryLength,
      `expected at most ${maxFindQueryLength} characters`,
    ),
});

export const filesFindResultSchema = z.object({
  folders: z.array(gitPathSchema).max(maxFindPaths).optional(),
  /** Best match first. */
  paths: z.array(gitPathSchema).max(maxFindPaths),
  /** False when the listing stopped at a limit, so that a file of the folder was not considered. */
  complete: z.boolean(),
});

export type FilesFindResult = z.output<typeof filesFindResultSchema>;

export const fileViewsFeature = "file-views";
export const fileNamesFeature = "file-names";
export const maxLocatedNames = 100;

export const filesLocateParamsSchema = z.object({
  target: gitTargetSchema,
  /** As a text names them, without a line number. */
  names: z.array(z.string().min(1).max(maxPathLength)).min(1).max(maxLocatedNames),
});

export const filesLocateResultSchema = z.object({
  /** For each name, in the same order, the path of the file it means, or null when it means none. */
  paths: z.array(gitPathSchema.nullable()).max(maxLocatedNames),
});

export type FilesLocateResult = z.output<typeof filesLocateResultSchema>;
