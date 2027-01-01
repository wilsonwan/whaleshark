import { cleanOutput } from "@whaleshark/protocol";
import type { ChangeKind, FileChange } from "../diff";
import type { Tool, ToolCall, ToolStatus } from "./model";
import { count } from "../ui/count";

/** A step that waits for an answer has not started, though its status says that it runs. */
export type StepState = ToolStatus | "waiting";

export const statusWords: Record<StepState, string> = {
  waiting: "waiting for you",
  running: "running",
  done: "done",
  failed: "failed",
  declined: "declined",
  cancelled: "cancelled",
};

export const endedWords: Partial<Record<StepState, string>> = {
  declined: "Declined",
  cancelled: "Cancelled",
};

const verbs: Record<Exclude<Tool["kind"], "edit" | "other">, readonly [string, string]> = {
  command: ["Running", "Ran"],
  read: ["Reading", "Read"],
  search: ["Searching", "Searched"],
  fetch: ["Fetching", "Fetched"],
};

const wantedVerbs: Record<Exclude<Tool["kind"], "other">, string> = {
  command: "Wants to run",
  edit: "Wants to edit",
  read: "Wants to read",
  search: "Wants to search",
  fetch: "Wants to fetch",
};

const changeVerbs: Record<ChangeKind, readonly [string, string]> = {
  added: ["Creating", "Created"],
  modified: ["Editing", "Edited"],
  deleted: ["Deleting", "Deleted"],
  renamed: ["Renaming", "Renamed"],
};

/**
  The verb on a tool line: one while it waits for an answer, one while it runs, another after, and
  "Declined" or "Cancelled" for a call that never finished. Other tools show their name.
*/
export function toolVerb(tool: Tool, status: StepState): string {
  if (status === "waiting")
    return tool.kind === "other" ? `Wants to use ${tool.name}` : wantedVerbs[tool.kind];
  if (tool.kind === "other") return tool.name;
  if (tool.kind === "edit")
    return endedWords[status] ?? (status === "running" ? "Editing" : "Edited");
  return endedWords[status] ?? verbs[tool.kind][status === "running" ? 0 : 1];
}

export function changeVerb(change: ChangeKind, status: ToolStatus): string {
  return changeVerbs[change][status === "running" ? 0 : 1];
}

export interface SubjectPart {
  text: string;
  code: boolean;
}

const firstLine = (text: string) => text.split(/\r?\n/, 1)[0] ?? "";

/** The subject of a tool line, in parts. A subject on many lines shows its first. */
export function toolSubject(tool: Exclude<Tool, { kind: "edit" }>): SubjectPart[] {
  const code = (text: string) => ({ text: firstLine(text), code: true });
  const words = (text: string) => ({ text, code: false });
  switch (tool.kind) {
    case "command":
      return [code(tool.command)];
    case "read":
      return tool.lines
        ? [code(tool.path), words(` lines ${tool.lines.first}–${tool.lines.last}`)]
        : [code(tool.path)];
    case "search":
      return tool.path ? [code(tool.query), words(" in "), code(tool.path)] : [code(tool.query)];
    case "fetch":
      return [code(tool.url)];
    case "other":
      return tool.summary ? [code(tool.summary)] : [];
  }
}

/** The subject of an edit card: the path, or "<old path> → <path>" for a rename, each shown by `show`. */
export function changeSubject(change: FileChange, show = (path: string) => path): string {
  return change.change === "renamed"
    ? `${show(change.oldPath)} → ${show(change.path)}`
    : show(change.path);
}

/** "12 results", "1 result" or "No results". */
export function resultCount(results: number): string {
  if (results === 0) return "No results";
  return `${count(results)} ${results === 1 ? "result" : "results"}`;
}

/** "0.4s" under 10 seconds, "12s" under a minute, and "2m 05s" from there. */
export function formatDuration(ms: number): string {
  const time = Math.max(0, ms);
  if (time < 10_000) return `${(Math.floor(time / 100) / 10).toFixed(1)}s`;
  const seconds = Math.floor(time / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const padded = (part: number) => String(part % 60).padStart(2, "0");
  if (minutes < 60) return `${minutes}m ${padded(seconds)}s`;
  return `${Math.floor(minutes / 60)}h ${padded(minutes)}m`;
}

/** A step shows its own time from here on. */
export const longStepMs = 10_000;

export interface ToolDetails {
  input: string | null;
  output: string | null;
  /** Whether the server dropped the start of the output. */
  outputCut: boolean;
}

const present = (text: string | null) => (text && text.length > 0 ? text : null);

const cleaned = (output: string | null) => present(output === null ? null : cleanOutput(output));

/** The details of a tool line, or null when it has nothing to show and is not a button. */
export function toolDetails(tool: Exclude<Tool, { kind: "edit" }>): ToolDetails | null {
  if (tool.kind === "read") return null;
  const output = cleaned(tool.output);
  const outputCut = output !== null && tool.outputTruncated === true;
  switch (tool.kind) {
    case "command":
      if (!output && !/\r?\n/.test(tool.command.trim())) return null;
      return { input: tool.command, output, outputCut };
    case "search": {
      const input = tool.path ? `${tool.query}\nin ${tool.path}` : tool.query;
      return output ? { input, output, outputCut } : null;
    }
    case "fetch":
      return output ? { input: tool.url, output, outputCut } : null;
    case "other": {
      const input = present(tool.input);
      return input || output ? { input, output, outputCut } : null;
    }
  }
}

export interface EndPart {
  kind: "exit" | "results" | "ended" | "duration";
  text: string;
}

/**
  What a tool line shows at its right end: "Exit 2" for a command that did not exit with 0,
  the number of results of a search, "Declined" or "Cancelled", and the duration of a long one.
*/
export function toolLineEnd(call: ToolCall & { tool: Exclude<Tool, { kind: "edit" }> }): EndPart[] {
  const { tool, status, duration } = call;
  const parts: EndPart[] = [];
  if (tool.kind === "command" && tool.exitCode !== null && tool.exitCode !== 0) {
    parts.push({ kind: "exit", text: `Exit ${tool.exitCode}` });
  }
  if (tool.kind === "search" && tool.results !== null) {
    parts.push({ kind: "results", text: resultCount(tool.results) });
  }
  const ended = endedWords[status];
  if (ended && tool.kind === "other") parts.push({ kind: "ended", text: ended });
  if (duration !== null && duration >= longStepMs && status !== "running") {
    parts.push({ kind: "duration", text: formatDuration(duration) });
  }
  return parts;
}

/**
  The accessible name of a tool line: the verb, the subject, the status in words, and what
  the line shows at its right end. "Declined" and "Cancelled" are said once.
*/
export function toolLineName(
  call: ToolCall & { tool: Exclude<Tool, { kind: "edit" }> },
  state: StepState = call.status,
): string {
  const subject = toolSubject(call.tool)
    .map((part) => part.text)
    .join("");
  const verb = toolVerb(call.tool, state);
  const end = toolLineEnd(call)
    .filter((part) => part.kind !== "ended")
    .map((part) => part.text);
  const status = verb === endedWords[state] ? [] : [statusWords[state]];
  return [subject ? `${verb} ${subject}` : verb, ...status, ...end].join(", ");
}

export const outputLineLimit = 2000;

export function lastLines(text: string, limit = outputLineLimit): { text: string; hidden: number } {
  const lines = text.split("\n");
  if (lines.length <= limit) return { text, hidden: 0 };
  return { text: lines.slice(-limit).join("\n"), hidden: lines.length - limit };
}

export { cleanOutput };
