import { isDeepStrictEqual } from "node:util";
import {
  maxCompactionErrorLength,
  maxItemBytes,
  subagentLimits,
  maxNoticeLength,
  maxOptionDescriptionLength,
  maxQuestionHeaderLength,
  maxQuestionTextLength,
  maxRequestReasonLength,
  maxRequestTitleLength,
  maxRulesShownLength,
  maxSecretLabelLength,
  maxSecretReasonLength,
  maxToolNameLength,
  maxWrittenLength,
  type ApprovalSubject,
  type FileChange,
  type ItemContent,
  type RequestDetails,
  type Tool,
} from "@whaleshark/protocol";

/**
 * Room kept in every item for its `id`, `seq`, `rev` and `time`, which the server adds around the
 * content: an id of up to 100 four-byte characters and three numbers of up to 16 digits fit in it.
 */
export const envelopeReserveBytes = 512;

/** The most bytes an item's content takes, encoded as JSON, so that the whole item fits 1 MiB. */
export const maxContentBytes = maxItemBytes - envelopeReserveBytes;

/** Copies a string slice so it cannot retain the full backing string, including for lone surrogates. */
export function copyText(text: string): string {
  return Buffer.from(text, "utf16le").toString("utf16le");
}

/** The longest string an item keeps, other than a message's text and a tool's output. */
export const maxOtherStringLength = 65_536;

/** The bytes a value takes, encoded as JSON in UTF-8. */
export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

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
    if (count > max) {
      const prefix = Buffer.from(text.slice(0, kept), "utf16le").toString("utf16le");
      return `${prefix}…`;
    }
    index += character.length;
    if (count === max - 1) kept = index;
  }
  return text;
}

export interface Fitted {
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
 * from the end of its hunks, change by change from the last, and then its last changes, whether it
 * is a tool or a request's subject. When even that is not enough, the longest of the cut strings is
 * shortened until the item fits. A request's choice ids and labels and its options' labels are
 * never shortened, because answers name them.
 */
export function fitContent(content: ItemContent, budget = maxContentBytes): Fitted {
  let fitted = cutStrings(content);
  if (jsonBytes(fitted) <= budget) return { content: fitted };
  if (fitted.kind === "agent" || fitted.kind === "thinking") {
    const base = (value: typeof fitted) => jsonBytes({ ...value, text: "", streaming: false });
    fitted = shrinkUntil(fitted, (value) => base(value) <= budget - 64 * 1024);
    const start = takeStart(fitted.text, budget - base(fitted));
    const finished = { ...fitted, text: start, streaming: false };
    const rest = fitted.text.slice(start.length);
    return rest === "" ? { content: finished } : { content: finished, rest };
  }
  if (fitted.kind === "tool" && fitted.tool.kind === "edit") {
    const content = fitted;
    const tool = fitEdit(fitted.tool, (edit) => jsonBytes({ ...content, tool: edit }), budget);
    fitted = { ...content, tool };
  } else if (
    fitted.kind === "request" &&
    fitted.details.kind === "approval" &&
    fitted.details.subject.kind === "edit"
  ) {
    const content = fitted;
    const details = fitted.details;
    const subject = fitEdit(
      fitted.details.subject,
      (edit) => jsonBytes({ ...content, details: { ...details, subject: edit } }),
      budget,
    );
    fitted = { ...content, details: { ...details, subject } };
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

/** Whether `fitContent` returns the content as it is. */
export function fitsContent(content: ItemContent, budget = maxContentBytes): boolean {
  return jsonBytes(content) <= budget && isDeepStrictEqual(cutStrings(content), content);
}

function cutStrings(content: ItemContent): ItemContent {
  switch (content.kind) {
    case "session-move":
    case "agent-switch":
    case "build":
    case "page":
    case "proof":
    case "threads":
    case "user":
    case "thinking":
      return content;
    case "notice":
      return {
        ...content,
        text: cutString(content.text, maxNoticeLength),
        ...(content.rules && {
          rules: {
            ...content.rules,
            added: cutString(content.rules.added, maxRulesShownLength),
            removed: cutString(content.rules.removed, maxRulesShownLength),
          },
        }),
      };
    case "subagent": {
      const { progress } = content;
      const result = cutNullable(content.result, subagentLimits.result);
      return {
        ...content,
        name: cutNullable(content.name, subagentLimits.name),
        description: cutString(content.description, subagentLimits.description),
        ...(content.model && { model: cutString(content.model, subagentLimits.lastTool) }),
        ...(content.task !== undefined && { task: cutString(content.task, subagentLimits.task) }),
        ...(content.steps && {
          steps: content.steps.slice(-subagentLimits.steps).map(({ label, status }) => ({
            label: cutString(label, subagentLimits.lastTool),
            status,
          })),
          ...(content.steps.length > subagentLimits.steps && { stepsCut: true }),
        }),
        progress: progress && {
          ...progress,
          lastTool: cutNullable(progress.lastTool, subagentLimits.lastTool),
          summary: cutNullable(progress.summary, subagentLimits.summary),
        },
        result,
        resultCut: content.resultCut || result !== content.result,
        ...(content.error !== undefined && {
          error: cutString(content.error, subagentLimits.error),
        }),
      };
    }
    case "compaction":
      return content.error === undefined
        ? content
        : { ...content, error: cutString(content.error, maxCompactionErrorLength) };
    case "agent":
      return {
        ...content,
        author: cutString(content.author),
        model: content.model === null ? null : cutString(content.model),
      };
    case "turn-end":
      return content.error === undefined
        ? content
        : {
            ...content,
            error: cutString(content.error),
            ...(content.why && { why: cutString(content.why) }),
            ...(content.signedOut?.words && {
              signedOut: { words: cutString(content.signedOut.words) },
            }),
          };
    case "tool":
      return { ...content, tool: cutToolStrings(content.tool) };
    case "request":
      return cutRequestStrings(content);
  }
}

type RequestContent = Extract<ItemContent, { kind: "request" }>;

function cutRequestStrings(content: RequestContent): RequestContent {
  const cut: RequestContent = { ...content, details: cutDetailsStrings(content.details) };
  if (content.instead !== undefined) cut.instead = cutString(content.instead, maxWrittenLength);
  if (content.answers !== undefined) {
    cut.answers = content.answers.map((answer) => ({
      ...answer,
      written: cutNullable(answer.written, maxWrittenLength),
    }));
  }
  return cut;
}

function cutDetailsStrings(details: RequestDetails): RequestDetails {
  switch (details.kind) {
    case "approval":
      return {
        ...details,
        title: cutString(details.title, maxRequestTitleLength),
        reason: cutNullable(details.reason, maxRequestReasonLength),
        subject: cutSubjectStrings(details.subject),
      };
    case "question":
      return {
        ...details,
        questions: details.questions.map((question) => ({
          ...question,
          text: cutString(question.text, maxQuestionTextLength),
          header: cutNullable(question.header, maxQuestionHeaderLength),
          options: question.options.map((option) => ({
            ...option,
            description: cutNullable(option.description, maxOptionDescriptionLength),
          })),
        })),
      };
    case "trust":
      return { ...details, why: cutNullable(details.why, maxRequestReasonLength) };
    case "secret":
      return {
        ...details,
        label: cutString(details.label, maxSecretLabelLength),
        reason: cutNullable(details.reason, maxSecretReasonLength),
      };
  }
}

function cutSubjectStrings(subject: ApprovalSubject): ApprovalSubject {
  switch (subject.kind) {
    case "command":
      return { ...subject, command: cutString(subject.command) };
    case "tool":
      return {
        ...subject,
        name: cutString(subject.name, maxToolNameLength),
        input: cutNullable(subject.input),
      };
    case "edit":
      return { ...subject, changes: subject.changes.map(cutChangeStrings) };
  }
}

function cutNullable(text: string | null, max = maxOtherStringLength): string | null {
  return text === null ? null : cutString(text, max);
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

type EditSubject = Extract<ApprovalSubject, { kind: "edit" }>;
type Edit = Pick<EditSubject, "changes" | "changesOmitted">;
type Hunk = NonNullable<FileChange["hunks"]>[number];

function digits(count: number): number {
  return String(count).length;
}

function fitEdit<E extends Edit>(edit: E, bytesOf: (edit: E) => number, budget: number): E {
  const changes: FileChange[] = edit.changes.map((change) =>
    change.hunks === undefined
      ? { ...change }
      : { ...change, hunks: change.hunks.map((hunk) => ({ ...hunk, lines: [...hunk.lines] })) },
  );
  let changesOmitted = edit.changesOmitted;
  const measure = () => bytesOf({ ...edit, changes, changesOmitted });
  let excess = measure() - budget;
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
    const empty = bytesOf({ ...edit, changes: [], changesOmitted: 0 }) - 1;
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
  return { ...edit, changes, changesOmitted };
}

function shrinkUntil<T extends ItemContent>(content: T, fits: (value: T) => boolean): T {
  if (fits(content)) return content;
  let longest = 0;
  for (const { holder, key } of shrinkable(content)) {
    longest = Math.max(longest, Array.from(holder[key] as string).length);
  }
  let best = capped(content, 1);
  let low = 2;
  let high = longest - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = capped(content, middle);
    if (fits(candidate)) {
      best = candidate;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return best;
}

function capped<T extends ItemContent>(content: T, max: number): T {
  const copy = structuredClone(content);
  for (const { holder, key } of shrinkable(copy)) {
    holder[key] = cutString(holder[key] as string, max);
  }
  return copy;
}

function shrinkable(copy: ItemContent): { holder: Record<string, unknown>; key: string }[] {
  const found: { holder: Record<string, unknown>; key: string }[] = [];
  const consider = (holder: object, key: string) => {
    if (typeof (holder as Record<string, unknown>)[key] === "string") {
      found.push({ holder: holder as Record<string, unknown>, key });
    }
  };
  if (copy.kind === "agent") {
    consider(copy, "author");
    consider(copy, "model");
  } else if (copy.kind === "turn-end") {
    consider(copy, "error");
    consider(copy, "why");
    if (copy.signedOut) consider(copy.signedOut, "words");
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
  } else if (copy.kind === "request") {
    const { details } = copy;
    if (details.kind === "approval") {
      consider(details, "title");
      consider(details, "reason");
      for (const key of ["command", "name", "input"]) consider(details.subject, key);
      if (details.subject.kind === "edit") {
        for (const change of details.subject.changes) {
          consider(change, "path");
          consider(change, "oldPath");
        }
      }
    } else if (details.kind === "question") {
      for (const question of details.questions) {
        consider(question, "text");
        consider(question, "header");
        for (const option of question.options) consider(option, "description");
      }
    }
    for (const answer of copy.answers ?? []) consider(answer, "written");
  }
  return found;
}
