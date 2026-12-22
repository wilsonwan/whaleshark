import type { FileChange, Tool } from "@whaleshark/protocol";
import type { TextCleaner } from "./clean-text.ts";
import { jsonBytes, maxContentBytes } from "./item-size.ts";
import { piHunks } from "./pi-diff.ts";
import { fields, type Fields } from "./pi-rpc.ts";

function edit(
  path: string,
  replacements: unknown[],
  clean: TextCleaner,
  log: (line: string) => void,
): Tool | undefined {
  const changes: FileChange[] = [];
  let bytes = 0;
  const file = clean.keep(path);
  for (const replacement of replacements) {
    if (
      !fields(replacement) ||
      typeof replacement.oldText !== "string" ||
      typeof replacement.newText !== "string"
    )
      return;
    const change: FileChange = {
      change: "modified",
      path: file,
      binary: false,
      linesOmitted: 0,
      hunks: piHunks(replacement.oldText, replacement.newText, log),
    };
    changes.push(change);
    bytes += jsonBytes(change);
    if (bytes >= maxContentBytes) break;
  }
  if (!changes.length) return;
  return { kind: "edit", changes, changesOmitted: replacements.length - changes.length };
}

function toolFor(
  name: string,
  args: Fields,
  clean: TextCleaner,
  log: (line: string) => void,
): Tool | undefined {
  const output = { output: null, outputTruncated: false };
  const { path, pattern, command, edits } = args;
  switch (name) {
    case "bash":
      return typeof command === "string"
        ? { kind: "command", command, exitCode: null, ...output }
        : undefined;
    case "edit":
      return typeof path === "string" && Array.isArray(edits)
        ? edit(path, edits, clean, log)
        : undefined;
    case "write":
      if (typeof path !== "string" || typeof args.content !== "string") return;
      return {
        kind: "edit",
        changes: [{ change: "modified", path, hunks: [], binary: false, linesOmitted: 0 }],
        changesOmitted: 0,
      };
    case "read":
      return typeof path === "string" ? { kind: "read", path, lines: null } : undefined;
    case "find":
    case "grep":
    case "ls":
      if (
        (path !== undefined && typeof path !== "string") ||
        (pattern !== undefined && typeof pattern !== "string")
      )
        return;
      return {
        kind: "search",
        query: pattern ?? name,
        path: path ?? null,
        results: null,
        ...output,
      };
    default:
      return { kind: "other", name, input: JSON.stringify(args), summary: null, ...output };
  }
}

export function piTool(
  name: string,
  args: Fields,
  clean: TextCleaner,
  log: (line: string) => void,
): Tool | undefined {
  const tool = toolFor(name, args, clean, log);
  if (!tool) return;
  const fitted = clean.keepContent({ kind: "tool", tool, status: "running", duration: null });
  if (fitted.kind === "tool") return fitted.tool;
}

export function resultText(result: Fields): string | undefined {
  if (!Array.isArray(result.content)) return;
  const parts: string[] = [];
  for (const block of result.content as unknown[]) {
    if (!fields(block)) return;
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block.type === "image") parts.push("[image]");
    else return;
  }
  return parts.join("\n");
}

export function finishedTool(name: string, tool: Tool, result: Fields, output: string): Tool {
  if (tool.kind === "command") {
    const code = fields(result.structuredContent) ? result.structuredContent.exit_code : undefined;
    return {
      ...tool,
      output,
      exitCode: typeof code === "number" && Number.isSafeInteger(code) ? code : null,
    };
  }
  if ("output" in tool) return { ...tool, output };
  if (
    name === "write" &&
    tool.kind === "edit" &&
    fields(result.details) &&
    result.details.created === true
  )
    return { ...tool, changes: tool.changes.map((change) => ({ ...change, change: "added" })) };
  return tool;
}
