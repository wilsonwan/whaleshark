import { maxItemBytes, type FileChange, type ItemContent, type Tool } from "@whaleshark/protocol";

/**
 * Room kept in every item for its `id`, `seq`, `rev` and `time`, which the server adds around the
 * content: an id of up to 100 four-byte characters and three numbers of up to 16 digits fit in it.
 */
export const envelopeReserveBytes = 512;

/** The most bytes an item's content takes, encoded as JSON, so that the whole item fits 1 MiB. */
export const maxContentBytes = maxItemBytes - envelopeReserveBytes;

/** The longest string an item keeps, other than a message's text and a tool's output. */
export const maxOtherStringLength = 65_536;

/** The bytes a value takes, encoded as JSON in UTF-8. */
export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

/** The bytes one code point takes inside a JSON string, as `JSON.stringify` writes it. */
function codePointBytes(code: number): number {
  if (code === 0x22 || code === 0x5c) return 2;
  if (code < 0x20) {
    // \b, \t, \n, \f and \r have short escapes; the other control characters take \u00XX.
    return code === 8 || code === 9 || code === 10 || code === 12 || code === 13 ? 2 : 6;
  }
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  // A lone surrogate is written as \uXXXX.
  if (code >= 0xd800 && code <= 0xdfff) return 6;
  return code < 0x10000 ? 3 : 4;
}

/** The bytes a string takes inside a JSON string, without its quotes. */
export function jsonTextBytes(text: string): number {
  let bytes = 0;
  for (const character of text) bytes += codePointBytes(character.codePointAt(0) ?? 0);
  return bytes;
}

/** The longest start of a text whose JSON bytes are within the budget, never splitting a pair. */
export function takeStart(text: string, budget: number): string {
  let bytes = 0;
  let end = 0;
  for (const character of text) {
    bytes += codePointBytes(character.codePointAt(0) ?? 0);
    if (bytes > budget) break;
    end += character.length;
  }
  return text.slice(0, end);
}

/** The longest end of a text whose JSON bytes are within the budget, never splitting a pair. */
export function keepEnd(text: string, budget: number): string {
  let bytes = 0;
  let start = text.length;
  while (start > 0) {
    let size = 1;
    const low = text.charCodeAt(start - 1);
    if (start >= 2 && low >= 0xdc00 && low <= 0xdfff) {
      const high = text.charCodeAt(start - 2);
      if (high >= 0xd800 && high <= 0xdbff) size = 2;
    }
    const code = text.codePointAt(start - size) ?? 0;
    bytes += codePointBytes(code);
    if (bytes > budget) break;
    start -= size;
  }
  return text.slice(start);
}

/**
 * Cuts a string to `max` characters, counted as code points: the first `max` - 1 and then `…`. A
 * string within the limit is returned as it is.
 */
export function cutString(text: string, max = maxOtherStringLength): string {
  if (text.length <= max) return text;
  let count = 0;
  let index = 0;
  let kept = 0;
  for (const character of text) {
    count++;
    if (count > max) return `${text.slice(0, kept)}…`;
    index += character.length;
    if (count === max - 1) kept = index;
  }
  return text;
}

/** What fitting an item's content gives. */
export interface Fitted {
  /** The content, within the limit. */
  content: ItemContent;
  /**
   * For a message or thinking that passed the limit: the text that did not fit, which goes on in
   * a new item of the same kind, author and model. The content is then finished.
   */
  rest?: string;
}

/**
 * Keeps an item's content within `budget` bytes of JSON, by the size rules: strings other than a
 * message's text and a tool's output are cut to 65,536 characters; a message or thinking is
 * finished and its text goes on in a new item; output loses its oldest part; an edit loses lines
 * from the end of its hunks, change by change from the last, and then its last changes. When even
 * that is not enough, the longest of the cut strings is shortened until the item fits.
 */
export function fitContent(content: ItemContent, budget = maxContentBytes): Fitted {
  let fitted = cutStrings(content);
  if (jsonBytes(fitted) <= budget) return { content: fitted };
  if (fitted.kind === "agent" || fitted.kind === "thinking") {
    // Keep room for at least 64 KiB of text in each item, so that the text always moves on.
    const base = (value: typeof fitted) => jsonBytes({ ...value, text: "", streaming: false });
    fitted = shrinkUntil(fitted, (value) => base(value) <= budget - 64 * 1024);
    const start = takeStart(fitted.text, budget - base(fitted));
    const finished = { ...fitted, text: start, streaming: false };
    const rest = fitted.text.slice(start.length);
    return rest === "" ? { content: finished } : { content: finished, rest };
  }
  if (fitted.kind === "tool" && fitted.tool.kind === "edit") {
    fitted = { ...fitted, tool: fitEdit(fitted, fitted.tool, budget) };
  } else if (fitted.kind === "tool" && "output" in fitted.tool && fitted.tool.output !== null) {
    const withoutOutput = (value: ToolContent) =>
      jsonBytes({ ...value, tool: { ...value.tool, output: "", outputTruncated: true } });
    const shrunk: ToolContent = shrinkUntil(fitted, (value) => withoutOutput(value) <= budget);
    const tool = shrunk.tool as Extract<Tool, { output: string | null }>;
    const kept = keepEnd(tool.output ?? "", budget - withoutOutput(shrunk));
    fitted = { ...shrunk, tool: { ...tool, output: kept, outputTruncated: true } };
  }
  return { content: shrinkUntil(fitted, (value) => jsonBytes(value) <= budget) };
}

type ToolContent = Extract<ItemContent, { kind: "tool" }>;

/** Cuts every string of the content that is not a message's text or a tool's output. */
function cutStrings(content: ItemContent): ItemContent {
  switch (content.kind) {
    case "user":
    case "thinking":
      return content;
    case "agent":
      return {
        ...content,
        author: cutString(content.author),
        model: content.model === null ? null : cutString(content.model),
      };
    case "turn-end":
      return content.error === undefined
        ? content
        : { ...content, error: cutString(content.error) };
    case "tool":
      return { ...content, tool: cutToolStrings(content.tool) };
  }
}

function cutNullable(text: string | null): string | null {
  return text === null ? null : cutString(text);
}

function cutToolStrings(tool: Tool): Tool {
  switch (tool.kind) {
    case "command":
      return { ...tool, command: cutString(tool.command) };
    case "read":
      return { ...tool, path: cutString(tool.path) };
    case "search":
      return { ...tool, query: cutString(tool.query), path: cutNullable(tool.path) };
    case "fetch":
      return { ...tool, url: cutString(tool.url) };
    case "other":
      return {
        ...tool,
        name: cutString(tool.name),
        summary: cutNullable(tool.summary),
        input: cutNullable(tool.input),
      };
    case "edit":
      return { ...tool, changes: tool.changes.map(cutChangeStrings) };
  }
}

function cutChangeStrings(change: FileChange): FileChange {
  const cut: FileChange = { ...change, path: cutString(change.path) };
  if (change.oldPath !== undefined) cut.oldPath = cutString(change.oldPath);
  if (change.hunks !== undefined) {
    cut.hunks = change.hunks.map((hunk) => ({
      ...hunk,
      lines: hunk.lines.map((line) => ({ ...line, text: cutString(line.text) })),
    }));
  }
  return cut;
}

type EditTool = Extract<Tool, { kind: "edit" }>;
type Hunk = NonNullable<FileChange["hunks"]>[number];

/** The digits of a count, as JSON writes it. */
function digits(count: number): number {
  return String(count).length;
}

/**
 * Drops lines from the end of the hunks, change by change from the last, counting them in each
 * change's `linesOmitted`; a hunk left with no line goes too. When the changes do not fit with no
 * hunks at all, it drops the last changes and counts them in `changesOmitted`. The first change is
 * always kept. It takes time in step with the size of the edit: each line and each change is
 * measured once, and the whole is measured again only a few times.
 */
function fitEdit(content: ToolContent, tool: EditTool, budget: number): EditTool {
  const changes: FileChange[] = tool.changes.map((change) =>
    change.hunks === undefined
      ? { ...change }
      : { ...change, hunks: change.hunks.map((hunk) => ({ ...hunk, lines: [...hunk.lines] })) },
  );
  let changesOmitted = tool.changesOmitted;
  const measure = () => jsonBytes({ ...content, tool: { ...tool, changes, changesOmitted } });
  let excess = measure() - budget;
  // Each line is taken off by its own size, with its comma and the growth of the change's count,
  // and each hunk left empty by its own. The whole is then measured again, in case the estimate
  // was short; every pass after the first has only a few bytes left to take.
  while (excess > 0) {
    let dropped = false;
    for (let index = changes.length - 1; index >= 0 && excess > 0; index--) {
      const change = changes[index] as FileChange;
      const hunks = change.hunks;
      if (hunks === undefined) continue;
      while (hunks.length > 0 && excess > 0) {
        const lines = (hunks[hunks.length - 1] as Hunk).lines;
        const line = lines.pop();
        dropped = true;
        if (line !== undefined) {
          excess -= jsonBytes(line) + (lines.length > 0 ? 1 : 0);
          excess += digits(change.linesOmitted + 1) - digits(change.linesOmitted);
          change.linesOmitted++;
        }
        if (lines.length === 0) {
          const hunk = hunks.pop() as Hunk;
          excess -= jsonBytes({ ...hunk, lines: [] }) + (hunks.length > 0 ? 1 : 0);
        }
      }
    }
    if (!dropped) break;
    excess = measure() - budget;
  }
  if (excess > 0 && changes.length > 1) {
    // Keeps the longest run of changes from the first that fits with the count of the rest, by
    // adding up the size of each change once.
    const empty = jsonBytes({ ...content, tool: { ...tool, changes: [], changesOmitted: 0 } }) - 1;
    let total = empty;
    let keep = 1;
    for (let count = 1; count <= changes.length; count++) {
      total += jsonBytes(changes[count - 1]) + (count > 1 ? 1 : 0);
      const omitted = changesOmitted + changes.length - count;
      if (count > 1 && total + digits(omitted) > budget) break;
      keep = count;
    }
    changesOmitted += changes.length - keep;
    changes.length = keep;
  }
  return { ...tool, changes, changesOmitted };
}

/**
 * The last resort, for content whose cut strings alone are too large: halves the longest of them,
 * again and again, until the content fits or nothing is left to shorten.
 */
function shrinkUntil<T extends ItemContent>(content: T, fits: (value: T) => boolean): T {
  let current = content;
  while (!fits(current)) {
    const next = shortenLongest(current);
    if (next === undefined) return current;
    current = next;
  }
  return current;
}

/** The content with its longest cut string halved, or undefined when none is left to shorten. */
function shortenLongest<T extends ItemContent>(content: T): T | undefined {
  const copy = structuredClone(content);
  let longest: { holder: Record<string, unknown>; key: string; length: number } | undefined;
  const consider = (holder: object, key: string) => {
    const value = (holder as Record<string, unknown>)[key];
    if (typeof value === "string" && value.length > 1 && value.length > (longest?.length ?? 0)) {
      longest = { holder: holder as Record<string, unknown>, key, length: value.length };
    }
  };
  if (copy.kind === "agent") {
    consider(copy, "author");
    consider(copy, "model");
  } else if (copy.kind === "turn-end") {
    consider(copy, "error");
  } else if (copy.kind === "tool") {
    for (const key of ["command", "path", "query", "url", "name", "summary", "input"]) {
      consider(copy.tool, key);
    }
    if (copy.tool.kind === "edit") {
      for (const change of copy.tool.changes) {
        consider(change, "path");
        consider(change, "oldPath");
      }
    }
  }
  if (longest === undefined) return undefined;
  const value = longest.holder[longest.key] as string;
  longest.holder[longest.key] = cutString(
    value,
    Math.max(Math.floor(Array.from(value).length / 2), 1),
  );
  return copy;
}
