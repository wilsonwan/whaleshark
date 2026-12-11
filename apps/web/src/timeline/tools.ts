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
  /** Whether the server dropped the start of the output. */
  outputCut: boolean;
}

const present = (text: string | null) => (text && text.length > 0 ? text : null);

/** Output as it is shown, or null when there is none. */
const cleaned = (output: string | null) => present(output === null ? null : cleanOutput(output));

/** The details of a tool line, or null when it has nothing to show and is not a button. */
export function toolDetails(tool: Exclude<Tool, { kind: "edit" }>): ToolDetails | null {
  if (tool.kind === "read") return null;
  const output = cleaned(tool.output);
  const outputCut = output !== null && tool.outputTruncated === true;
  switch (tool.kind) {
    case "command":
      // A one-line command with no output would only repeat the line.
      if (!output && !/\r?\n/.test(tool.command.trim())) return null;
      return { input: tool.command, output, outputCut };
    case "search": {
      // The search and its place are shown in full above the output, since the line cuts them.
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

/** A piece of what a tool line shows at its right end. */
export interface EndPart {
  kind: "exit" | "results" | "ended" | "duration";
  text: string;
}

/**
  What a tool line shows at its right end: "Exit 2" for a command that did not exit with 0,
  the number of results of a search, "Declined" or "Cancelled", and the duration.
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
  if (ended) parts.push({ kind: "ended", text: ended });
  if (duration !== null && status !== "running") {
    parts.push({ kind: "duration", text: formatDuration(duration) });
  }
  return parts;
}

/**
  The accessible name of a tool line: the verb, the subject, the status in words, and what
  the line shows at its right end. "Declined" and "Cancelled" are said once, as the status.
*/
export function toolLineName(call: ToolCall & { tool: Exclude<Tool, { kind: "edit" }> }): string {
  const subject = toolSubject(call.tool)
    .map((part) => part.text)
    .join("");
  const verb = toolVerb(call.tool, call.status);
  const end = toolLineEnd(call)
    .filter((part) => part.kind !== "ended")
    .map((part) => part.text);
  return [subject ? `${verb} ${subject}` : verb, statusWords[call.status], ...end].join(", ");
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
/** The 8-bit string terminator. */
const ST = 0x9c;
/** 8-bit codes that start a string: DCS, SOS, OSC, PM and APC. */
const stringStarts = new Set([0x90, 0x98, 0x9d, 0x9e, 0x9f]);

/** Whether a character code starts an escape sequence to skip. */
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

/** Whether a character code is drawn: printable, or a tab. */
const drawn = (code: number) =>
  code === 0x09 || (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code < 0xa0));

/**
  The text of one line as it is written. Text is kept in pieces and joined only when the line
  ends, so a backspace costs no more than the character it removes, however long the line.
*/
let graphemes: Intl.Segmenter | undefined;

/** The longest piece a backspace cuts without splitting it into characters. */
const shortPiece = 64;

class LineBuffer {
  private pieces: string[] = [];

  get empty() {
    return this.pieces.length === 0;
  }

  write(text: string) {
    this.pieces.push(text);
  }

  /**
    Removes the last character as it is drawn. A piece is split into characters once, the
    first time a backspace reaches it.
  */
  backspace() {
    const last = this.pieces.pop();
    if (last === undefined || last.length <= 1) return;
    // An ASCII character is a character of its own. A short piece is cut where it stands.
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
