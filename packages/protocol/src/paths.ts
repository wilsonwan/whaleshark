import { boundedText } from "./messages.ts";

/** The longest path a client sends or the server returns, in characters. */
export const maxPathLength = 4096;

/**
 * A path a client sends: 1 to 4,096 characters with no NUL character, that is absolute, is `~`,
 * or starts with `~/`. The server replaces a leading `~` with its own home folder, then resolves
 * the path to its real path before it does anything else with it.
 */
export const clientPathSchema = boundedText(maxPathLength)
  .refine((path) => !path.includes("\u0000"), "expected no NUL character")
  .refine(
    (path) => path.startsWith("/") || path === "~" || path.startsWith("~/"),
    "expected an absolute path, ~, or a path that starts with ~/",
  );

/** A real path the server returns: absolute, with no link, `.` or `..` in it. */
export const realPathSchema = boundedText(maxPathLength);
