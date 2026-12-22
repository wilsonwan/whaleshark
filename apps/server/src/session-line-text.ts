import {
  maxSessionLineLength,
  type ApprovalSubject,
  type FileChange,
  type ItemContent,
  type PlanStep,
  type RequestDetails,
  type Tool,
} from "@whaleshark/protocol";
import type { GivenSecrets } from "./given-secrets.ts";
import { prefix } from "./session-title.ts";
import { isOpen } from "./timeline.ts";

export type Scrub = GivenSecrets["scrub"];

export const startedText = "Getting started";
export const compactingText = "Compacting the conversation";

const maxReadLength = 4000;
const maxWordCut = 40;

interface Opening {
  text: string;
  more: boolean;
}

function openingOf(text: string, scrub: Scrub): Opening {
  const start = prefix(text, maxReadLength);
  const more = start.length < text.length;
  return { text: scrub(start, { cut: more }), more };
}

function tidy(text: string): string {
  return text
    .replace(/\p{Cs}/gu, "�")
    .replace(/\p{Bidi_Control}/gu, "")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
}

function fit(text: string): string {
  const points = Array.from(text);
  if (points.length <= maxSessionLineLength) return text;
  const end = maxSessionLineLength - 1;
  const space = points.lastIndexOf(" ", end);
  return points.slice(0, space >= end - maxWordCut ? space : end).join("") + "…";
}

const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(text);

function withoutInlineMarkdown(text: string): string {
  const codes: string[] = [];
  let plain = text
    .replaceAll("\0", "")
    .replace(/(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/gsu, (_whole, _ticks, code: string) => {
      codes.push(code.trim());
      return `\0${codes.length - 1}\0`;
    })
    .replace(/!?\[((?:[^[\]]|\[[^[\]]*\])*)\]\((?:[^()]|\([^()]*\))*\)/gu, "$1")
    .replace(/<((?:https?|mailto):[^<>\s]*)>/giu, "$1")
    .replace(/<\/?[a-z][^<>]*>/giu, "");
  for (let depth = 0; depth < 3; depth++) {
    plain = plain
      .replace(/(\*{1,3}|~~)(?=\S)([^*~]+?)(?<=\S)\1/gu, "$2")
      .replace(/(?<![\p{L}\p{N}_])(_{1,3})(?=\S)([^_]+?)(?<=\S)\1(?![\p{L}\p{N}_])/gu, "$2");
  }
  return plain
    .replace(/\\([!-/:-@[-`{-~])/gu, "$1")
    .replace(/\0(\d+)\0/gu, (_whole, index: string) => codes[Number(index)] ?? "");
}

const plainLine = (text: string) => tidy(withoutInlineMarkdown(text));

/** The first paragraph of a Markdown text, or else its first heading or its first line of code. */
function firstParagraph(markdown: string): string {
  const paragraph: string[] = [];
  let heading: string | undefined;
  let code: string | undefined;
  let fence: string | undefined;
  for (const raw of markdown.split(/\r\n|[\n\r\u2028\u2029]/u)) {
    const line = raw.replace(/^\s*(?:>\s?)+/u, "");
    const mark = /^\s*(`{3,}|~{3,})[^`]*$/u.exec(line)?.[1];
    if (fence !== undefined) {
      if (mark?.startsWith(fence)) fence = undefined;
      else if (hasWords(line)) code ??= line;
      continue;
    }
    const title = /^\s{0,3}#{1,6}\s+(.*)$/u.exec(line)?.[1];
    const item = /^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ x]\]\s+)?(.*)$/iu.exec(line)?.[1];
    const apart = /^\s*(?:\||(?:[-*_=]\s*){3,}$|$)/u.test(line);
    if (mark || title !== undefined || item !== undefined || apart) {
      if (hasWords(plainLine(paragraph.join("\n")))) break;
      paragraph.length = 0;
    }
    if (mark) fence = mark;
    else if (title !== undefined) heading ??= title.replace(/\s+#+\s*$/u, "");
    else if (!apart) paragraph.push(item ?? line);
  }
  return (
    [paragraph.join("\n"), heading, code]
      .map((text) => plainLine(text ?? ""))
      .find((text) => hasWords(text)) ?? ""
  );
}

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

function firstSentence(text: string): string {
  let sentence = "";
  for (const { segment } of sentences.segment(text)) {
    sentence += segment;
    if (hasWords(sentence)) break;
  }
  return sentence.trim();
}

/** The first sentence of an agent's answer in Markdown. Empty when it has no words. */
export function answerText(markdown: string, scrub: Scrub): string {
  return fit(scrub(firstSentence(firstParagraph(openingOf(markdown, scrub).text))));
}

export function failureText(error: string, scrub: Scrub): string {
  const line =
    openingOf(error, scrub)
      .text.split(/[\n\r\u2028\u2029]/u)
      .find(hasWords) ?? "";
  return fit(scrub(firstSentence(tidy(line)))) || "The last turn failed";
}

/**
 * The first line of a command after what leads it. Whatever is left out, a line or the end of one,
 * leaves an ellipsis, and characters that cannot be seen are shown as replaced.
 */
function commandText(lead: string, command: string, scrub: Scrub): string {
  const { text, more } = openingOf(command, scrub);
  const lines = text.split(/[\n\r\u2028\u2029]/u);
  const start = lines.findIndex((line) => /^\s*[^\s#]/u.test(line));
  if (start === -1) return `${lead} a command`;
  const [first = "", ...others] = lines
    .slice(start)
    .join("\n")
    .replace(/\\\n\s*/gu, " ")
    .split("\n")
    .map((line) =>
      line
        .replace(/[\t\v\f]/gu, " ")
        .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, "�")
        .replace(/\s+/gu, " ")
        .trim(),
    )
    .filter(Boolean);
  const left = more || others.length > 0;
  const whole = `${lead} ${scrub(first)}`;
  const length = maxSessionLineLength - 2;
  if (Array.from(whole).length <= length) return whole + (left ? " …" : "");
  const program = first.replace(/^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s"'])*\s+)+/u, "… ");
  const points = Array.from(`${lead} ${scrub(program)}`);
  if (points.length <= length) return points.join("") + (left ? " …" : "");
  const programAt = lead.length + (program === first ? 1 : 3);
  const space = points.lastIndexOf(" ", length);
  return space > programAt
    ? points.slice(0, space).join("") + " …"
    : points.slice(0, length).join("") + "…";
}

function named(lead: string, value: string, otherwise: string, scrub: Scrub): string {
  const name = scrub(tidy(openingOf(value, scrub).text));
  return fit(name === "" ? otherwise : `${lead} ${name}`);
}

function fileText(lead: string, path: string, scrub: Scrub): string {
  const name = openingOf(path, scrub).text.split(/[\\/]/u).filter(Boolean).at(-1) ?? "";
  return named(lead, name, `${lead} a file`, scrub);
}

const filesText = (lead: string, count: number) => `${lead} ${count.toLocaleString("en-GB")} files`;

function changesText(
  verbs: { edit: string; delete: string },
  { changes, changesOmitted }: { changes: readonly FileChange[]; changesOmitted: number },
  scrub: Scrub,
): string {
  const deletes = changesOmitted === 0 && changes.every(({ change }) => change === "deleted");
  const verb = deletes ? verbs.delete : verbs.edit;
  const paths = new Set(changes.map(({ path }) => path));
  const [only = ""] = paths;
  const count = paths.size + changesOmitted;
  return count === 1 ? fileText(verb, only, scrub) : filesText(verb, count);
}

function toolText(verb: string, name: string, scrub: Scrub): string {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/su.exec(name) ?? [];
  return named(verb, server && tool ? `${tool} from ${server}` : name, `${verb} a tool`, scrub);
}

const ownActions: Readonly<Record<string, string>> = {
  settings_update: "Wants to change this connection's settings",
  browser_act: "Wants to act in the browser",
  pull_request_merge: "Wants to merge a pull request",
  pull_request_watch: "Wants to change the watch on a pull request",
};

function approvalText(subject: ApprovalSubject, scrub: Scrub): string {
  switch (subject.kind) {
    case "command":
      return commandText("Wants to run", subject.command, scrub);
    case "edit":
      return changesText({ edit: "Wants to edit", delete: "Wants to delete" }, subject, scrub);
    case "tool":
      return Object.hasOwn(ownActions, subject.name)
        ? (ownActions[subject.name] as string)
        : toolText("Wants to use", subject.name, scrub);
  }
}

/** What a request asks, in words that follow the session's name. */
export function requestText(details: RequestDetails, scrub: Scrub): string {
  switch (details.kind) {
    case "approval":
      return approvalText(details.subject, scrub);
    case "question": {
      const [first] = details.questions;
      if (first === undefined || details.questions.length > 1)
        return `Has ${details.questions.length} questions for you`;
      return fit(scrub(plainLine(openingOf(first.text, scrub).text))) || "Has a question for you";
    }
    case "trust":
      return "Asks to trust this folder";
    case "secret":
      return "Needs a secret";
  }
}

export function holdText(reason = ""): string {
  return fit(plainLine(reason)) || "Working";
}

function runningText(tool: Exclude<Tool, { kind: "read" }>, scrub: Scrub): string {
  switch (tool.kind) {
    case "command":
      return commandText("Running", tool.command, scrub);
    case "edit":
      return changesText({ edit: "Editing", delete: "Deleting" }, tool, scrub);
    case "search":
      return named("Searching for", tool.query, "Searching", scrub);
    case "fetch": {
      const url = openingOf(tool.url, scrub).text;
      const host = URL.canParse(url) ? new URL(url).hostname : "";
      return named("Reading", host, "Reading a web page", scrub);
    }
    case "other":
      return toolText("Using", tool.name, scrub);
  }
}

type StepContent = Extract<
  ItemContent,
  { kind: "agent" | "thinking" | "compaction" | "subagent" | "tool" }
>;

function isStep(content: ItemContent): content is StepContent {
  return ["agent", "thinking", "compaction", "subagent", "tool"].includes(content.kind);
}

/** What the agent does now, in a turn: its plan's current step, or else its latest activity. */
export class StepText {
  #scrub: Scrub;
  #planned: string | undefined;
  #latest: string;
  #current: string | undefined;
  #running = new Map<string, string>();
  #reads = new Map<string, string>();

  constructor(first: string, scrub: Scrub) {
    this.#latest = first;
    this.#scrub = scrub;
  }

  get text(): string {
    return this.#planned ?? this.#latest;
  }

  plan(steps: readonly PlanStep[]): void {
    const doing = steps.find((step) => step.state === "doing");
    this.#planned =
      (doing && fit(this.#scrub(plainLine(openingOf(doing.text, this.#scrub).text)))) || undefined;
  }

  /** An item the timeline took. A change to one that already ended is left out. */
  item(key: string, content: ItemContent, added: boolean): void {
    if (!isStep(content) || !(added || this.#running.has(key))) return;
    if (added && content.kind === "tool" && content.status === "declined") return;
    const text = this.#describe(key, content, added);
    const open = isOpen(content);
    if (open) this.#running.set(key, text);
    else this.#running.delete(key);
    if (added) this.#current = key;
    if (this.#current !== key) return;
    this.#latest = text;
    if (added || open) return;
    const other = [...this.#running].at(-1);
    if (other) [this.#current, this.#latest] = other;
  }

  #describe(key: string, content: StepContent, added: boolean): string {
    const read = content.kind === "tool" && content.tool.kind === "read" ? content.tool : undefined;
    if (added && !read) this.#reads.clear();
    switch (content.kind) {
      case "agent":
        return "Writing an answer";
      case "thinking":
        return "Thinking";
      case "compaction":
        return compactingText;
      case "subagent":
        return named(
          "Running a subagent:",
          withoutInlineMarkdown(content.description),
          "Running a subagent",
          this.#scrub,
        );
      case "tool": {
        if (content.tool.kind !== "read") return runningText(content.tool, this.#scrub);
        const { path } = content.tool;
        if (added || this.#reads.has(key)) this.#reads.set(key, path);
        const files = new Set(this.#reads.values());
        return files.size > 1 && files.has(path)
          ? filesText("Reading", files.size)
          : fileText("Reading", path, this.#scrub);
      }
    }
  }
}
