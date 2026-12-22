import type { DiffLine, FileChange, Hunk, Tool } from "@whaleshark/protocol";
import { parsePatch } from "./git-diff.ts";
import type { TextCleaner } from "./clean-text.ts";
import { jsonBytes, maxContentBytes } from "./item-size.ts";
import { fields as isObject } from "./opencode-http.ts";

export type Fields = Record<string, unknown>;

export function fields(value: unknown): Fields {
  if (!isObject(value)) {
    throw new Error("Expected an OpenCode object");
  }
  return value;
}

export function text(value: unknown): string {
  if (typeof value !== "string") throw new Error("Expected OpenCode text");
  return value;
}

export function errorMessage(value: unknown): string {
  const error = fields(value);
  text(error.type);
  return text(error.message) || "OpenCode reported an error.";
}

export function outputText(value: unknown): string {
  if (!Array.isArray(value) || !value.length) throw new Error("Expected OpenCode tool output");
  const parts: string[] = [];
  for (const part of value) {
    const block = fields(part);
    if (block.type === "text") parts.push(text(block.text));
    else if (block.type === "file") {
      text(block.uri);
      text(block.mime);
    } else throw new Error("Unexpected OpenCode tool output");
  }
  return parts.join("\n");
}

function change(path: string, kind: FileChange["change"], hunks: Hunk[]): FileChange {
  return { path, change: kind, binary: false, hunks, linesOmitted: 0 };
}

const maxReplacementLines = Math.floor(maxContentBytes / jsonBytes({ kind: "added", text: "" }));

function replacement(path: string, before: string, after: string): FileChange {
  let omitted = 0;
  const lines: DiffLine[] = [];
  for (const kind of ["removed", "added"] as const) {
    const source = kind === "removed" ? before : after;
    let start = 0;
    while (start < source.length) {
      const end = source.indexOf("\n", start);
      if (lines.length >= maxReplacementLines) omitted++;
      else lines.push({ kind, text: source.slice(start, end < 0 ? source.length : end) });
      if (end < 0) break;
      start = end + 1;
    }
  }
  const hunks = lines.length ? [{ oldStart: 1, newStart: 1, lines }] : [];
  return { ...change(path, before === "" ? "added" : "modified", hunks), linesOmitted: omitted };
}

function inputChanges(name: string, input: Fields | undefined): FileChange[] {
  const path = input ? text(input.path ?? input.filePath ?? "") : "";
  if (name === "patch" || name === "apply_patch") {
    const edits: FileChange[] = [];
    for (const match of text(input?.patchText ?? "").matchAll(
      /^\*\*\* (Add|Update|Delete) File: (.+)$/gm,
    )) {
      const kind = match[1] === "Add" ? "added" : match[1] === "Delete" ? "deleted" : "modified";
      edits.push(change(match[2], kind, []));
    }
    if (edits.length) return edits;
  }
  if (name === "write" && typeof input?.content === "string") {
    return [replacement(path, "", input.content)];
  }
  if (typeof input?.oldString === "string" && typeof input.newString === "string") {
    return [replacement(path, input.oldString, input.newString)];
  }
  return [change(path, "modified", [])];
}

export function startTool(name: string, input: Fields | undefined, clean: TextCleaner): Tool {
  const output = { output: null, outputTruncated: false };
  switch (name) {
    case "shell":
    case "bash":
      return {
        kind: "command",
        command: input ? text(input.command) : "",
        ...output,
        exitCode: null,
      };
    case "edit":
    case "write":
    case "patch":
    case "apply_patch":
      return { kind: "edit", changes: inputChanges(name, input), changesOmitted: 0 };
    case "read":
      return { kind: "read", path: input ? text(input.path ?? input.filePath) : "", lines: null };
    case "grep":
    case "glob":
    case "list":
    case "websearch":
      return {
        kind: "search",
        query: text(input?.pattern ?? input?.query ?? ""),
        path: input?.path === undefined ? null : text(input.path),
        results: null,
        ...output,
      };
    case "webfetch":
      return { kind: "fetch", url: input ? text(input.url) : "", ...output };
    default:
      return {
        kind: "other",
        name,
        summary: null,
        input: input ? clean.cut(JSON.stringify(input)) : null,
        ...output,
      };
  }
}

function completePatch(source: string, hunks: Hunk[]): boolean {
  let index = 0;
  let oldLines = 0;
  let newLines = 0;
  for (const line of source.split(/\r?\n/)) {
    if (line.startsWith("@@")) {
      if (oldLines || newLines) return false;
      const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (!header) return false;
      oldLines = Number(header[1] ?? 1);
      newLines = Number(header[2] ?? 1);
      index++;
    } else if (index && line !== "\\ No newline at end of file") {
      if (line === "" && !oldLines && !newLines) continue;
      if (line.startsWith("-")) oldLines--;
      else if (line.startsWith("+")) newLines--;
      else if (line.startsWith(" ")) {
        oldLines--;
        newLines--;
      } else return false;
    }
  }
  return index === hunks.length && oldLines === 0 && newLines === 0;
}

function fileChanges(files: unknown[], log: (line: string) => void): FileChange[] {
  let unreadable = false;
  const changes = files.map((item) => {
    const file = fields(item);
    const path = text(file.file);
    const kind = file.status;
    if (kind !== "modified" && kind !== "added" && kind !== "deleted") {
      throw new Error("Unknown OpenCode change");
    }
    if (typeof file.patch === "string") {
      const patch = parsePatch(Buffer.from(file.patch), false);
      if (
        patch.shown === true &&
        patch.hunks.length &&
        completePatch(file.patch, patch.hunks) &&
        patch.hunks.every(
          (hunk) =>
            Number.isSafeInteger(hunk.oldStart) &&
            Number.isSafeInteger(hunk.newStart) &&
            hunk.lines.length > 0,
        )
      )
        return change(path, kind, patch.hunks);
    }
    unreadable = true;
    return change(path, kind, []);
  });
  if (unreadable) log("Whaleshark could not read a diff from OpenCode.");
  return changes;
}

export function toolResult(
  tool: Tool,
  output: string,
  metadata: Fields,
  log: (line: string) => void,
): Tool {
  if (tool.kind === "edit") {
    if (Array.isArray(metadata.files) && metadata.files.length) {
      return { ...tool, changes: fileChanges(metadata.files, log), changesOmitted: 0 };
    }
    return tool;
  }
  if (tool.kind === "read") return tool;
  const result = { ...tool, output, outputTruncated: metadata.truncated === true };
  if (result.kind === "command" && Number.isSafeInteger(metadata.exit))
    result.exitCode = metadata.exit as number;
  return result;
}
