import type {
  Attachment,
  ChoiceReach,
  Question as WireQuestion,
  RequestDetails as WireDetails,
} from "@whaleshark/protocol";
import { placed, type Hunk, type FileChange } from "../diff";
import { lineChanges } from "../git/line-diff";
import { count } from "../ui/count";

export const requestKinds = ["approval", "question", "secret", "trust"] as const;
export type RequestKind = (typeof requestKinds)[number];

export interface ApprovalChoice {
  id: string;
  label: string;
  allows: boolean;
  /** How far the yes reaches. Absent when the server does not say. */
  reach?: ChoiceReach | undefined;
  /** What the agent itself calls the choice, when that says more than its reach. */
  words?: string | undefined;
}

const olderLabels: ReadonlyArray<readonly [label: RegExp, reach: ChoiceReach]> = [
  [/^(?:allow|approve) once$/i, "once"],
  [/^allow for this turn$/i, "turn"],
  [/^(?:allow|approve) for (?:this )?session$/i, "session"],
];

/** How far a choice reaches. Older servers say it only with the label. */
export const reachOf = ({ reach, label }: ApprovalChoice): ChoiceReach | undefined =>
  reach ?? olderLabels.find(([pattern]) => pattern.test(label))?.[1];

declare const checked: unique symbol;

/**
  An approval's choices, in order: at least one that allows and at least one that denies. Only
  `approvalChoices` makes such a list, so a list without both does not compile.
*/
export type ApprovalChoices = readonly ApprovalChoice[] & { readonly [checked]: true };

type BothKinds<C extends readonly ApprovalChoice[]> = true extends C[number]["allows"]
  ? false extends C[number]["allows"]
    ? unknown
    : { error: "An approval needs a choice that denies" }
  : { error: "An approval needs a choice that allows" };

export function approvalChoices<const C extends readonly ApprovalChoice[]>(
  choices: C & BothKinds<C>,
): ApprovalChoices {
  if (!choices.some((choice) => choice.allows) || !choices.some((choice) => !choice.allows)) {
    throw new Error("An approval needs a choice that allows and one that denies.");
  }
  return choices as unknown as ApprovalChoices;
}

export type ApprovalSubject =
  | { kind: "command"; command: string }
  | {
      kind: "edit";
      changes: readonly FileChange[];
      /** How many changes after these the server dropped to keep the request within its limit. */
      changesOmitted?: number;
    }
  | { kind: "tool"; name: string; input: string | null };

export interface ApprovalDetails {
  kind: "approval";
  title: string;
  /** What will happen, as one question in plain words. Absent from older servers. */
  asks?: string | undefined;
  /** What a yes allows beyond the subject, in a few words. */
  more?: string | undefined;
  reason: string | null;
  subject: ApprovalSubject;
  /** The one file a yes lets the agent read, and nothing more. */
  reads?: string | undefined;
  /** A yes lets the agent change the files of `subject` as shown, and nothing more. */
  edits?: true | undefined;
  /** Every file of `reads` or `edits` is outside the session's folder. */
  outside?: true | undefined;
  /** A yes accepts the terms of the maker of these tools and installs them. */
  installs?: "device-tools" | undefined;
  /** The project that a yes writes to. The input of `subject` is then the message to it. */
  message?: { mission: string; title: string } | undefined;
  folderChoice?: Extract<WireDetails, { kind: "approval" }>["folderChoice"];
  choices: ApprovalChoices;
}

export interface QuestionOption {
  label: string;
  description: string | null;
}

/** A question with no options takes a written answer only. */
export type Question = {
  text: string;
  piDialog?: WireQuestion["piDialog"];
  fieldStart?: number | undefined;
  header: string | null;
  multiple: boolean;
  minItems?: number | undefined;
  maxItems?: number | undefined;
} & (
  | { options: readonly [QuestionOption, ...QuestionOption[]]; written: boolean }
  | { options: readonly []; written: true }
);

export const questionTitle = (question: Question) =>
  question.text.slice(0, question.piDialog?.titleLength);
export const questionBody = (question: Question) =>
  question.piDialog ? question.text.slice(question.piDialog.titleLength + 1) : "";

export interface QuestionDetails {
  kind: "question";
  questions: readonly [Question, ...Question[]];
}

export interface SecretDetails {
  kind: "secret";
  what: string;
  why: string | null;
  mcp?: Extract<WireDetails, { kind: "secret" }>["mcp"];
  mcpSaveFailed?: true;
}

export interface TrustDetails {
  kind: "trust";
  folder: string;
  why: string | null;
}

export type RequestDetails = ApprovalDetails | QuestionDetails | SecretDetails | TrustDetails;

export type Request = RequestDetails & { id: string };

export type SummaryKind = RequestKind | "unknown";

/**
  The oldest open request of a session that needs the user. Its details are in the timeline's
  request item whose `seq` this names.
*/
export interface RequestSummary {
  id: string;
  kind: SummaryKind;
  at: number;
  seq: number;
}

/** The answer to one question: the labels of the options chosen, and the written answer. */
export interface QuestionAnswer {
  chosen: readonly string[];
  attachments?: readonly Attachment[] | undefined;
  written: string | null;
}

export type Answer =
  /** `instead`, beside a choice that denies, is what the agent should do. */
  | { kind: "approval"; choice: string; instead?: string }
  /** Null when the questions were dismissed. */
  | { kind: "question"; answers: readonly QuestionAnswer[] | null }
  /** Null when the secret was declined. */
  | { kind: "secret"; value: string | null }
  | { kind: "trust"; trusted: boolean };

export const requestOutcomes = ["open", "answered", "declined", "dismissed", "cancelled"] as const;
export type RequestOutcome = (typeof requestOutcomes)[number];

/**
  A request and how it stands. An answered approval holds the choice taken, and an answered
  question its answers. A secret never holds its value, only whether it was given.
*/
export type RequestRecord =
  | { details: ApprovalDetails; outcome: "open" | "cancelled" }
  | {
      details: ApprovalDetails;
      outcome: "answered";
      choice: { label: string; allows: boolean };
      instead?: string;
    }
  | { details: QuestionDetails; outcome: "open" | "cancelled" }
  | { details: QuestionDetails; outcome: "dismissed"; answeredBy?: { session: string } }
  | {
      details: QuestionDetails;
      outcome: "answered";
      answers: readonly QuestionAnswer[];
      answeredBy?: { session: string };
    }
  | {
      details: SecretDetails;
      outcome: "open" | "answered" | "declined" | "cancelled";
      value?: never;
    }
  | { details: TrustDetails; outcome: "open" | "cancelled" }
  | { details: TrustDetails; outcome: "answered"; trusted: boolean };

export type ClosedRecord = Exclude<RequestRecord, { outcome: "open" | "cancelled" }>;

export const requestLabels: Record<SummaryKind, string> = {
  approval: "Approval",
  question: "Question",
  secret: "Secret",
  trust: "Trust",
  unknown: "Request",
};

export const arrivalWords: Record<SummaryKind, string> = {
  approval: "Approval needed",
  question: "Question from the agent",
  secret: "Secret requested",
  trust: "Trust needed",
  unknown: "The agent needs you",
};

export const requestClosedText = "This request was already answered or has ended.";

const plainTitles = new Set([
  "bash",
  "edit",
  "edit a file",
  "edit a notebook",
  "edit files",
  "run a command",
  "run a tool",
  "shell",
  "use a tool",
  "write",
  "write a file",
]);

const editWords = { added: "Create", modified: "Edit", deleted: "Delete", renamed: "Rename" };

function editTitle({ changes, changesOmitted = 0 }: ApprovalSubject & { kind: "edit" }) {
  const total = changes.length + changesOmitted;
  const only = total === 1 ? changes[0] : undefined;
  return only ? `${editWords[only.change]} this file?` : `Edit these ${count(total)} files?`;
}

const asksItself = ({ subject, title }: ApprovalDetails) =>
  subject.kind === "tool" && title.trimEnd().endsWith("?");

/** What the agent asks, as a question to the person. */
export function requestTitle(details: RequestDetails, agent: string): string {
  switch (details.kind) {
    case "approval":
      if (details.asks) return details.asks;
      if (asksItself(details)) return details.title;
      if (details.subject.kind === "command") return "Run this command?";
      return details.subject.kind === "edit" ? editTitle(details.subject) : "Use this tool?";
    case "question": {
      const { length } = details.questions;
      return length === 1 ? `${agent} has a question` : `${agent} has ${length} questions`;
    }
    case "secret":
      return details.mcp
        ? `Save ${details.mcp.variable} for ${details.mcp.name}?`
        : `Give ${agent} a secret?`;
    case "trust":
      return "Trust this folder?";
  }
}

/** What the agent called its request, unless the title or what is asked says it already. */
export function agentWords(details: ApprovalDetails): string | null {
  const { subject, title } = details;
  const words = title.trim();
  const plain = words.toLowerCase();
  const said =
    !words ||
    (details.asks ? words === details.asks : asksItself(details)) ||
    plainTitles.has(plain) ||
    /^edit \d+ files$/.test(plain) ||
    (subject.kind === "command" && subject.command.trim() === words) ||
    (subject.kind === "tool" && subject.name === words);
  return said ? null : title;
}

/** What is asked in a few words, for a card that is folded. Null when its title says all. */
export function requestGist(details: RequestDetails): string | null {
  switch (details.kind) {
    case "approval": {
      const { subject } = details;
      if (details.installs) return null;
      if (details.message && subject.kind === "tool") return subject.input;
      if (subject.kind === "command") return subject.command;
      if (subject.kind === "tool") return subject.name;
      return subject.changes.map((change) => change.path).join(", ");
    }
    case "question":
      return details.questions.length === 1 ? questionTitle(details.questions[0]) : null;
    case "secret":
      return details.what;
    case "trust":
      return details.folder;
  }
}

/** The question itself, or how many there are. Null when the session's own line says what is asked. */
export function questionAsked(details: RequestDetails, agent: string): string | null {
  return details.kind === "question"
    ? (requestGist(details) ?? requestTitle(details, agent))
    : null;
}

const allowEcho = /^(?:(?:allow|approve|accept|yes)(?: once)?|once)$/i;
const denyEcho = /^(?:deny|reject|decline|no)(?: once)?$/i;

/** Older servers put "Allow — " or "Deny — " before words that say the same. */
function withoutEcho({ label, allows }: Omit<ApprovalChoice, "id">): string {
  const echo = allows ? allowEcho : denyEcho;
  const prefix = allows ? "Allow — " : "Deny — ";
  if (!label.startsWith(prefix) || !echo.test(label.slice(prefix.length))) return label;
  return allows ? "Allow once" : "Deny";
}

/** What the button of a choice says. No two of `choices` say the same. */
export function choiceLabel(choice: ApprovalChoice, choices: readonly ApprovalChoice[]): string {
  const label = withoutEcho(choice);
  const same = choices.some((other) => other !== choice && withoutEcho(other) === label);
  return same ? choice.label : label;
}

/** The choices with those that deny first and the usual one, the first that allows, last. */
export function carefulFirst(choices: ApprovalChoices) {
  const usual = choices.find((choice) => choice.allows)!;
  const lasting = choices.filter((choice) => choice.allows && choice !== usual);
  return { careful: choices.filter((choice) => !choice.allows), lasting, usual };
}

function approvalWords({ subject, installs, message }: ApprovalDetails) {
  if (installs) return "the Android tools";
  if (message) return `the message to ${message.title}`;
  if (subject.kind === "command") return "a command";
  return subject.kind === "edit" ? "an edit" : "a tool";
}

const choiceWords: ReadonlyArray<readonly [label: RegExp, words: string]> = [
  [/^(allow|approve|accept|yes)( once)?$/i, " once"],
  [/^(allow|approve|accept)( for)?( this| the)? session$/i, " for this session"],
  [/^allow for this turn$/i, " for this turn"],
  [/^always( allow)?$|^allow always$/i, " for good"],
  [/^(deny|reject|decline|no)$/i, ""],
  [/^deny and stop$/i, " and stopped the turn"],
];

function choiceEnd(label: string) {
  const known = choiceWords.find(([pattern]) => pattern.test(label.trim()));
  return known ? known[1] : `: “${label}”`;
}

/** How a request to write to another project was answered. */
function messageWords(
  { message, choices }: ApprovalDetails,
  { label, allows }: Omit<ApprovalChoice, "id">,
) {
  const name = message!.title;
  if (!allows) return `You did not allow the message to ${name}`;
  const { id } = choices.find((choice) => choice.allows && choice.label === label) ?? {};
  if (id === "always") return `You allowed messages with ${name} for good`;
  return `You allowed the message to ${name}${id === "once" ? " once" : choiceEnd(label)}`;
}

/** How a request that no longer waits ended, as one sentence. A question another session answered has no name in it. */
export function endedWords(record: Exclude<RequestRecord, { outcome: "open" }>): string {
  const { details } = record;
  if (details.kind === "secret" && details.mcp) {
    const { variable } = details.mcp;
    if (details.mcpSaveFailed) return `${variable} could not be saved`;
    if (record.outcome === "cancelled") return `${variable} request cancelled`;
    if (record.outcome === "declined") return `${variable} declined`;
    return `${variable} saved privately`;
  }
  const questions =
    details.kind === "question" && details.questions.length > 1
      ? `${details.questions.length} questions`
      : "a question";
  if (record.outcome === "cancelled") {
    const about = {
      approval: details.kind === "approval" ? approvalWords(details) : "",
      question: questions,
      secret: "a secret",
      trust: "a folder",
    }[details.kind];
    return `The request about ${about} ended without an answer`;
  }
  const byYou = !("answeredBy" in record && record.answeredBy);
  if (record.outcome === "dismissed")
    return `${byYou ? "You dismissed" : "Dismissed"} ${questions}`;
  if (record.outcome === "declined") return "You did not give a secret";
  if ("choice" in record) {
    const { allows } = record.choice;
    const label = withoutEcho(record.choice);
    if (allows && record.details.folderChoice?.label === record.choice.label)
      return `You allowed ${approvalWords(record.details)} in this folder`;
    if (record.details.installs)
      return allows ? "You accepted the Android tools" : "You did not want the Android tools now";
    if (record.details.message) {
      const words = messageWords(record.details, record.choice);
      return record.instead ? `${words}: “${record.instead}”` : words;
    }
    if (record.instead) return `You denied ${approvalWords(record.details)}: “${record.instead}”`;
    return `You ${allows ? "allowed" : "denied"} ${approvalWords(record.details)}${choiceEnd(label)}`;
  }
  if ("trusted" in record) return `You ${record.trusted ? "trusted" : "did not trust"} a folder`;
  return details.kind === "secret"
    ? "You gave a secret"
    : `${byYou ? "You answered" : "Answered"} ${questions}`;
}

/**
  The record an answer makes of a request, or null when the answer does not fit it: another
  kind, a choice it does not offer, or answers that do not match its questions.
*/
export function closeRecord(details: RequestDetails, answer: Answer): ClosedRecord | null {
  if (details.kind === "approval" && answer.kind === "approval") {
    const choice =
      details.folderChoice?.id === answer.choice
        ? details.folderChoice
        : details.choices.find((candidate) => candidate.id === answer.choice);
    if (!choice || (choice.allows && answer.instead)) return null;
    return {
      details,
      outcome: "answered",
      choice: { label: choice.label, allows: choice.allows },
      ...(answer.instead && { instead: answer.instead }),
    };
  }
  if (details.kind === "question" && answer.kind === "question") {
    if (answer.answers === null) return { details, outcome: "dismissed" };
    if (answer.answers.length !== details.questions.length) return null;
    const answers = answer.answers.map(({ chosen, written, attachments }) => ({
      chosen: [...chosen],
      ...(attachments?.length && { attachments }),
      written,
    }));
    return { details, outcome: "answered", answers };
  }
  if (details.kind === "secret" && answer.kind === "secret") {
    return { details, outcome: answer.value === null ? "declined" : "answered" };
  }
  if (details.kind === "trust" && answer.kind === "trust") {
    return { details, outcome: "answered", trusted: answer.trusted };
  }
  return null;
}

/**
 * An agent asking to replace text gives the old text and the new, each whole. A replacement is
 * shown line by line, so that the lines both keep read as unchanged.
 */
export function shownHunks(hunks: readonly Hunk[]): Hunk[] {
  return hunks.map((hunk) => {
    if (placed(hunk) || hunk.lines.some((line) => line.kind === "context")) return hunk;
    const text = (kind: "removed" | "added") =>
      hunk.lines.filter((line) => line.kind === kind).map((line) => line.text);
    return { ...hunk, lines: lineChanges(text("removed"), text("added")) };
  });
}
