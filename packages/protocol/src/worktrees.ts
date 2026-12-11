import { z } from "zod";
import { entityIdSchema } from "./directory.ts";
import { safeCount } from "./messages.ts";
import { maxPathLength } from "./paths.ts";

export const maxBaseNameBytes = 255;
export const maxLocalBases = 200;
export const maxRemoteBases = 500;
export const maxCopyIgnoredEntries = 30;
export const maxCopyIgnoredEntryBytes = 200;
export const maxBranchNameBytes = 200;
export const maxBranchHintCharacters = 500;
export const maxBranchPrefixBytes = 50;
export const defaultBranchPrefix = "ws/";
export const defaultCopyIgnored: readonly string[] = [".env", ".env.*"];

const encoder = new TextEncoder();

export function byteLength(text: string): number {
  return encoder.encode(text).length;
}

const controlCharacter = /\p{Cc}/u;

function bytesBetween(min: number, max: number) {
  return z.string().refine((text) => {
    const bytes = byteLength(text);
    return bytes >= min && bytes <= max;
  }, `expected ${min} to ${max} bytes`);
}

// Git's rules for a ref's full name, as `git check-ref-format` gives them.
const forbiddenInRef = /[ ~^:?*[\\]/;

function hasAsciiControl(name: string): boolean {
  for (let index = 0; index < name.length; index++) {
    const code = name.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function isRefName(name: string): boolean {
  if (forbiddenInRef.test(name) || hasAsciiControl(name)) return false;
  if (name.includes("..") || name.includes("@{")) return false;
  if (name === "@" || name.endsWith(".")) return false;
  return name
    .split("/")
    .every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));
}

/** A name `git check-ref-format --branch` and `git branch` take as a new branch's. */
export function isBranchName(name: string): boolean {
  return !name.startsWith("-") && name !== "HEAD" && isRefName(`refs/heads/${name}`);
}

/** Whether every branch name formed as the prefix followed by a slug is valid. */
export function isBranchPrefix(prefix: string): boolean {
  return byteLength(prefix) <= maxBranchPrefixBytes && isBranchName(`${prefix}session`);
}

const refPartSchema = bytesBetween(1, maxBaseNameBytes).refine(
  isBranchName,
  "expected a valid Git branch name",
);

const baseNameSchema = bytesBetween(1, maxBaseNameBytes).refine(
  (name) => !controlCharacter.test(name),
  "expected no control character",
);

/**
 * What a new worktree's branch starts from. A `remote` base is fetched first unless `fetch` is
 * false, and is then the remote-tracking branch as last fetched.
 */
export const worktreeBaseSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("current") }),
  z.object({ kind: z.literal("local"), branch: refPartSchema }),
  z.object({
    kind: z.literal("remote"),
    remote: refPartSchema,
    branch: refPartSchema,
    fetch: z.boolean().optional(),
  }),
]);

export type WorktreeBase = z.output<typeof worktreeBaseSchema>;

const baseReadSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("current") }),
  z.object({ kind: z.literal("local"), branch: baseNameSchema }),
  z.object({
    kind: z.literal("remote"),
    remote: baseNameSchema,
    branch: baseNameSchema,
    fetch: z.boolean().optional(),
  }),
]);

export function isCopyIgnoredEntry(entry: string): boolean {
  if (controlCharacter.test(entry)) return false;
  return entry
    .split("/")
    .every(
      (part) =>
        part !== "" &&
        part !== "." &&
        part !== ".." &&
        !part.includes("**") &&
        part.toLowerCase() !== ".git",
    );
}

/**
 * A path relative to the project's folder, with `/` between parts. A part may hold `*` and `?`,
 * which match within that part.
 */
export const copyIgnoredEntrySchema = bytesBetween(1, maxCopyIgnoredEntryBytes).refine(
  isCopyIgnoredEntry,
  "expected a relative path with no empty part, no . or .. part, no ** and no .git part",
);

export const copyIgnoredSchema = z.array(copyIgnoredEntrySchema).max(maxCopyIgnoredEntries);

export const projectWorktreeSettingsSchema = z.object({
  copyIgnored: copyIgnoredSchema,
  worktreeByDefault: z.boolean(),
  /** Null for the default rule. */
  defaultBase: baseReadSchema.nullable(),
});

export type ProjectWorktreeSettings = z.output<typeof projectWorktreeSettingsSchema>;

export const worktreesBasesParamsSchema = z.object({ project: entityIdSchema });

export const shortCommitIdSchema = z.string().regex(/^[0-9a-f]{4,64}$/, "expected a commit id");

export const worktreesBasesResultSchema = z.object({
  current: z.object({
    /** Null when the HEAD is detached. */
    branch: baseNameSchema.nullable(),
    /** Null when the repository has no commit yet. */
    commit: shortCommitIdSchema.nullable(),
  }),
  /** Newest commit first. */
  local: z.array(z.object({ branch: baseNameSchema })).max(maxLocalBases),
  /** Remote-tracking branches, newest commit first, without the remotes' `HEAD` entries. */
  remote: z.array(z.object({ remote: baseNameSchema, branch: baseNameSchema })).max(maxRemoteBases),
  default: baseReadSchema,
  /** Whether either list was cut or left a name out. */
  truncated: z.boolean(),
  /** Names left out: longer than 255 bytes, holding a control character, or not UTF-8. */
  omitted: safeCount(),
  defaults: projectWorktreeSettingsSchema,
});

export const projectsSetWorktreeSettingsParamsSchema = z
  .object({
    project: entityIdSchema,
    copyIgnored: copyIgnoredSchema.optional(),
    worktreeByDefault: z.boolean().optional(),
    defaultBase: worktreeBaseSchema.nullable().optional(),
  })
  .refine(
    (params) =>
      params.copyIgnored !== undefined ||
      params.worktreeByDefault !== undefined ||
      params.defaultBase !== undefined,
    "expected at least one setting",
  );

export const projectsSetWorktreeSettingsResultSchema = z.object({});

export const worktreeFolderSchema = bytesBetween(1, maxPathLength)
  .refine((path) => path.startsWith("/"), "expected an absolute path")
  .refine((path) => !controlCharacter.test(path), "expected no control character");

export const branchPrefixSchema = z
  .string()
  .refine(isBranchPrefix, "expected at most 50 bytes that form a valid branch name with a slug");
