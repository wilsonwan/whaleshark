import type { z } from "zod";
import { hostPathKind } from "./host-paths.ts";
import { boundedText } from "./messages.ts";

/** The longest path a client sends or the server returns, in characters. */
export const maxPathLength = 4096;

export const networkPathError = "Windows network paths are not supported";

export function localPathSchema(schema: z.ZodString, home?: "any" | "child") {
  return schema.superRefine((path, context) => {
    const kind = hostPathKind(path);
    if (path.startsWith("\\\\") && kind !== "drive") {
      context.addIssue({ code: "custom", message: networkPathError });
      return;
    }
    if (kind !== undefined) return;
    if (home === "any" && (path === "~" || /^~[/\\]/.test(path))) return;
    if (home === "child" && /^(?:~\/[^/]|~\\[^/\\])/.test(path)) return;
    const message =
      home === "any"
        ? "expected an absolute path, ~, or a path that starts with ~/ or ~\\"
        : home === "child"
          ? "expected an absolute path or one below ~/ or ~\\"
          : "expected an absolute path";
    context.addIssue({ code: "custom", message });
  });
}

/** The server expands a leading home shorthand before resolving the path to its real path. */
export const clientPathSchema = localPathSchema(
  boundedText(maxPathLength).refine(
    (path) => !path.includes("\u0000"),
    "expected no NUL character",
  ),
  "any",
);

/** A real path the server returns: absolute, with no link, `.` or `..` in it. */
export const realPathSchema = boundedText(maxPathLength);

/** Whether a path follows the rules of `gitPathSchema`, apart from its length. */
export function isGitPath(path: string): boolean {
  if (path.includes("\u0000")) return false;
  return path
    .split("/")
    .every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
}

/**
 * A file's path from the repository's top-level folder: 1 to 4,096 characters with no NUL, made of
 * parts joined by single `/`, with no empty part, no part `.` or `..`, and no part `.git` in any
 * case.
 */
export const gitPathSchema = boundedText(maxPathLength).refine(
  isGitPath,
  "expected a relative path inside the repository",
);
