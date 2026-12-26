import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { maxPathLength, type RequestDetails } from "@whaleshark/protocol";
import type { RequestContext } from "./request-words.ts";

type Approval = Extract<RequestDetails, { kind: "approval" }>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function toolFields(input: string | null): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(input ?? "");
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
}

/** Claude Code's name for the file, and those for which part of it. */
const claudeCodeFields = new Set(["file_path", "offset", "limit", "pages"]);

/** The one file a tool of Claude Code or OpenCode reads. Undefined on any doubt. */
function fileRead(name: string, input: string | null): string | undefined {
  const fields = toolFields(input);
  let path: unknown;
  if (name === "Read" && Object.keys(fields).every((key) => claudeCodeFields.has(key)))
    path = fields.file_path;
  if (name === "read" && fields.action === "read" && Array.isArray(fields.resources)) {
    const { resources, metadata = {} } = fields;
    const pattern = resources.some((resource) => /[*?[\]{}]/.test(String(resource)));
    if (resources.length === 1 && !pattern && isObject(metadata) && !Object.keys(metadata).length)
      path = resources[0];
  }
  return typeof path === "string" && path.trim() !== "" && path.length <= maxPathLength
    ? path
    : undefined;
}

/** Where a path leads, or undefined when that cannot be told, as for a file not made yet. */
function realPath(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

function isOutside(folder: string, path: string): boolean {
  const written = resolve(folder, path);
  const way = relative(realPath(folder) ?? folder, realPath(written) ?? written);
  return way === ".." || way.startsWith(".." + sep) || isAbsolute(way);
}

/**
  Marks an approval whose yes only reads one file, or only changes the files it shows, so that apps
  may ask it together with others. Any doubt gives no mark.
*/
export function filesOnly(
  { subject }: Pick<Approval, "subject">,
  folder: string | undefined,
  { more, replacesFile }: RequestContext = {},
): Pick<Approval, "reads" | "edits" | "outside"> {
  if (more || replacesFile) return {};
  const allOutside = (paths: readonly string[]) =>
    folder !== undefined &&
    paths.every((path) => isOutside(folder, path)) && { outside: true as const };
  if (subject.kind === "tool") {
    const reads = fileRead(subject.name, subject.input);
    return reads === undefined ? {} : { reads, ...allOutside([reads]) };
  }
  if (subject.kind !== "edit" || subject.changesOmitted || subject.changes.length === 0) return {};
  if (subject.changes.some((change) => change.linesOmitted)) return {};
  const paths = subject.changes.flatMap(({ path, oldPath }) =>
    oldPath ? [oldPath, path] : [path],
  );
  return { edits: true, ...allOutside(paths) };
}
