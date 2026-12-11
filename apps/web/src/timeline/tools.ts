import type { ChangeKind, FileChange } from "../diff/model";
import type { Tool, ToolCall, ToolStatus } from "./model";

/*
  What a tool call says on its line, worked out from its tool kind and fields. Nothing here
  reads an agent's name, and nothing branches on the name of a tool under Other.
*/

/** The status in words, as a screen reader hears it. */
export const statusWords: Record<ToolStatus, string> = {
  running: "running",
  done: "done",
  failed: "failed",
  declined: "declined",
  cancelled: "cancelled",
};

/** The word shown before the duration of a call a person refused or a turn end cut short. */
export const endedWords: Partial<Record<ToolStatus, string>> = {
  declined: "Declined",
  cancelled: "Cancelled",
};

const verbs: Record<Exclude<Tool["kind"], "edit" | "other">, readonly [string, string]> = {
  command: ["Running", "Ran"],
  read: ["Reading", "Read"],
  search: ["Searching", "Searched"],
  fetch: ["Fetching", "Fetched"],
};

const changeVerbs: Record<ChangeKind, readonly [string, string]> = {
  added: ["Creating", "Created"],
  modified: ["Editing", "Edited"],
  deleted: ["Deleting", "Deleted"],
  renamed: ["Renaming", "Renamed"],
};

/** The verb on a tool line: one while it runs, another after. Other tools show their name. */
export function toolVerb(tool: Tool, status: ToolStatus): string {
  if (tool.kind === "other") return tool.name;
  if (tool.kind === "edit") return status === "running" ? "Editing" : "Edited";
  return verbs[tool.kind][status === "running" ? 0 : 1];
}

/** The verb on an edit card's header. */
export function changeVerb(change: ChangeKind, status: ToolStatus): string {
  return changeVerbs[change][status === "running" ? 0 : 1];
}

/** A piece of a subject. Code pieces are drawn in the code font. */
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

/** The subject of an edit card: the path, or "<old path> → <path>" for a rename. */
export function changeSubject(change: FileChange): string {
  return change.change === "renamed" ? `${change.oldPath} → ${change.path}` : change.path;
}

const count = (value: number) => value.toLocaleString("en-GB");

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
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

/** What a tool line's details show: its input and its output, either of which may be missing. */
export interface ToolDetails {
  input: string | null;
  output: string | null;
}

const present = (text: string | null) => (text && text.length > 0 ? text : null);

/** Output as it is shown, or null when there is none. */
const cleaned = (output: string | null) => present(output === null ? null : cleanOutput(output));

/** The details of a tool line, or null when it has nothing to show and is not a button. */
export function toolDetails(tool: Exclude<Tool, { kind: "edit" }>): ToolDetails | null {
  switch (tool.kind) {
    case "command": {
      const output = cleaned(tool.output);
      // A one-line command with no output would only repeat the line.
      if (!output && !/\r?\n/.test(tool.command.trim())) return null;
      return { input: tool.command, output };
    }
    case "read":
      return null;
    case "search": {
      // The search and its place are shown in full above the output, since the line cuts them.
      const output = cleaned(tool.output);
      const input = tool.path ? `${tool.query}\nin ${tool.path}` : tool.query;
      return output ? { input, output } : null;
    }
    case "fetch": {
      const output = cleaned(tool.output);
      return output ? { input: tool.url, output } : null;
    }
    case "other": {
      const input = present(tool.input);
      const output = cleaned(tool.output);
      return input || output ? { input, output } : null;
    }
  }
}

/** The accessible name of a tool line: the verb, the subject and the status in words. */
export function toolLineName(call: ToolCall & { tool: Exclude<Tool, { kind: "edit" }> }): string {
  const subject = toolSubject(call.tool)
    .map((part) => part.text)
    .join("");
  const label = subject
    ? `${toolVerb(call.tool, call.status)} ${subject}`
    : toolVerb(call.tool, call.status);
  return `${label}, ${statusWords[call.status]}`;
}

/** The most lines of output a tool line shows. */
export const outputLineLimit = 2000;

/** The last lines of a text, and how many came before them. */
export function lastLines(text: string, limit = outputLineLimit): { text: string; hidden: number } {
  const lines = text.split("\n");
  if (lines.length <= limit) return { text, hidden: 0 };
  return { text: lines.slice(-limit).join("\n"), hidden: lines.length - limit };
}

const ESC = 0x1b;
const CSI = 0x9b;
const BEL = 0x07;

/** The index after the escape sequence that starts at `start`. */
function skipEscape(text: string, start: number): number {
  let index = start;
  const at = (offset: number) => text.charCodeAt(offset);
  const final = () => {
    // Parameters and intermediates, then one final byte.
    while (index < text.length && at(index) >= 0x20 && at(index) <= 0x3f) index++;
    return index < text.length ? index + 1 : index;
  };
  if (at(index) === CSI) {
    index++;
    return final();
  }
  index++;
  const next = text[index];
  if (next === undefined) return index;
  if (next === "[") {
    index++;
    return final();
  }
  if (next === "]" || next === "P" || next === "X" || next === "^" || next === "_") {
    // A string, ended by BEL or by ESC \.
    index++;
    while (index < text.length) {
      if (at(index) === BEL) return index + 1;
      if (at(index) === ESC && text[index + 1] === "\\") return index + 2;
      index++;
    }
    return index;
  }
  // Intermediates, then one final byte.
  while (index < text.length && at(index) >= 0x20 && at(index) <= 0x2f) index++;
  return index < text.length ? index + 1 : index;
}

/** Whether a character code is drawn: printable, or a tab. */
const drawn = (code: number) =>
  code === 0x09 || (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code < 0xa0));

/**
  Output as plain lines. Terminal colour and cursor codes are removed. A backspace removes the
  character before it. A carriage return starts the line again, and a line keeps the last text
  written to it, as a progress bar means it. A final line break is dropped.
*/
export function cleanOutput(raw: string): string {
  const lines: string[] = [];
  let segment = "";
  let overwritten = "";
  let run = -1;
  const flush = (end: number) => {
    if (run !== -1) segment += raw.slice(run, end);
    run = -1;
  };
  let index = 0;
  while (index < raw.length) {
    const code = raw.charCodeAt(index);
    if (drawn(code)) {
      if (run === -1) run = index;
      index++;
      continue;
    }
    flush(index);
    if (code === ESC || code === CSI) {
      index = skipEscape(raw, index);
      continue;
    }
    if (code === 0x0a) {
      lines.push(segment || overwritten);
      segment = "";
      overwritten = "";
    } else if (code === 0x0d) {
      if (raw.charCodeAt(index + 1) !== 0x0a) {
        if (segment) overwritten = segment;
        segment = "";
      }
    } else if (code === 0x08) {
      segment = segment.slice(0, -1);
    }
    index++;
  }
  flush(raw.length);
  const last = segment || overwritten;
  if (last || lines.length === 0) lines.push(last);
  return lines.join("\n");
}
