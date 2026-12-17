import { placed, type Hunk } from "../diff/model";
import { lineChanges } from "../git/line-diff";
import type { FileChange } from "../diff/model";

export const requestKinds = ["approval", "question", "secret", "trust"] as const;
export type RequestKind = (typeof requestKinds)[number];

export interface ApprovalChoice {
  id: string;
  label: string;
  allows: boolean;
}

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
  reason: string | null;
  subject: ApprovalSubject;
  choices: ApprovalChoices;
}

export interface QuestionOption {
  label: string;
  description: string | null;
}

/** A question with no options takes a written answer only. */
export type Question = {
  text: string;
  header: string | null;
  multiple: boolean;
} & (
  | { options: readonly [QuestionOption, ...QuestionOption[]]; written: boolean }
  | { options: readonly []; written: true }
);

export interface QuestionDetails {
  kind: "question";
  questions: readonly [Question, ...Question[]];
}

export interface SecretDetails {
  kind: "secret";
  what: string;
  why: string | null;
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
  written: string | null;
}

export type Answer =
  | { kind: "approval"; choice: string }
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
  | { details: ApprovalDetails; outcome: "answered"; choice: { label: string; allows: boolean } }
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

export function requestTitle(details: RequestDetails): string {
  switch (details.kind) {
    case "approval":
      return details.title;
    case "question":
      return details.questions.length === 1
        ? "The agent has a question"
        : "The agent has questions";
    case "secret":
      return "Secret requested";
    case "trust":
      return "Trust this folder?";
  }
}

/**
  The record an answer makes of a request, or null when the answer does not fit it: another
  kind, a choice it does not offer, or answers that do not match its questions.
*/
export function closeRecord(details: RequestDetails, answer: Answer): ClosedRecord | null {
  if (details.kind === "approval" && answer.kind === "approval") {
    const choice = details.choices.find((candidate) => candidate.id === answer.choice);
    return choice
      ? { details, outcome: "answered", choice: { label: choice.label, allows: choice.allows } }
      : null;
  }
  if (details.kind === "question" && answer.kind === "question") {
    if (answer.answers === null) return { details, outcome: "dismissed" };
    if (answer.answers.length !== details.questions.length) return null;
    const answers = answer.answers.map(({ chosen, written }) => ({
      chosen: [...chosen],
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
