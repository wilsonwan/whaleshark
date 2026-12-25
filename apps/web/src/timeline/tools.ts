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

const ESC = 0x1b;
const CSI = 0x9b;
const BEL = 0x07;
/** The 8-bit string terminator. */
const ST = 0x9c;
/** 8-bit codes that start a string: DCS, SOS, OSC, PM and APC. */
const stringStarts = new Set([0x90, 0x98, 0x9d, 0x9e, 0x9f]);

const startsEscape = (code: number) => code === ESC || code === CSI || stringStarts.has(code);

/** The index after a string that starts at `index`, ended by BEL, ST or ESC \. */
function skipString(text: string, start: number): number {
  let index = start;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code === BEL || code === ST) return index + 1;
    if (code === ESC && text[index + 1] === "\\") return index + 2;
    index++;
  }
  return index;
}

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
  if (stringStarts.has(at(index))) return skipString(text, index + 1);
  index++;
  const next = text[index];
  if (next === undefined) return index;
  if (next === "[") {
    index++;
    return final();
  }
  if (next === "]" || next === "P" || next === "X" || next === "^" || next === "_") {
    return skipString(text, index + 1);
  }
  // Intermediates, then one final byte.
  while (index < text.length && at(index) >= 0x20 && at(index) <= 0x2f) index++;
  return index < text.length ? index + 1 : index;
}

const drawn = (code: number) =>
  code === 0x09 || (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code < 0xa0));

let graphemes: Intl.Segmenter | undefined;

const shortPiece = 64;

class LineBuffer {
  private pieces: string[] = [];

  get empty() {
    return this.pieces.length === 0;
  }

  write(text: string) {
    this.pieces.push(text);
  }

  backspace() {
    const last = this.pieces.pop();
    if (last === undefined || last.length <= 1) return;
    if (last.length <= shortPiece && last.charCodeAt(last.length - 1) < 0x80) {
      this.pieces.push(last.slice(0, -1));
      return;
    }
    graphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
    const characters = Array.from(graphemes.segment(last), (part) => part.segment);
    characters.pop();
    for (const character of characters) this.pieces.push(character);
  }

  toString() {
    return this.pieces.join("");
  }
}

/**
  Output as plain lines. Terminal colour and cursor codes are removed. A backspace removes the
  character before it. A carriage return starts the line again, and a line keeps the last text
  written to it, as a progress bar means it. A final line break is dropped. It takes time in
  proportion to the length of the output.
*/
export function cleanOutput(raw: string): string {
  const lines: string[] = [];
  let segment = new LineBuffer();
  let overwritten: LineBuffer | null = null;
  const endLine = () => {
    lines.push((segment.empty && overwritten ? overwritten : segment).toString());
    segment = new LineBuffer();
    overwritten = null;
  };
  let run = -1;
  const flush = (end: number) => {
    if (run !== -1 && end > run) segment.write(raw.slice(run, end));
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
    if (startsEscape(code)) {
      index = skipEscape(raw, index);
      continue;
    }
    if (code === 0x0a) {
      endLine();
    } else if (code === 0x0d) {
      if (raw.charCodeAt(index + 1) !== 0x0a && !segment.empty) {
        overwritten = segment;
        segment = new LineBuffer();
      }
    } else if (code === 0x08) {
      segment.backspace();
    }
    index++;
  }
  flush(raw.length);
  const last = (segment.empty && overwritten ? overwritten : segment).toString();
  if (last || lines.length === 0) lines.push(last);
  return lines.join("\n");
}
