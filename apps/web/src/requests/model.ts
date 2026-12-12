import type { FileChange } from "../diff/model";

/*
  What an agent asks a person, and what the person answers. A session that needs the user holds
  its open request, and the timeline holds a record of every request and how it closed. Nothing
  here answers a request: only a person does, through the answer action.
*/

export const requestKinds = ["approval", "question", "secret", "trust"] as const;
export type RequestKind = (typeof requestKinds)[number];

/** One answer an approval offers. */
export interface ApprovalChoice {
  id: string;
  label: string;
  /** Whether choosing it lets the agent go ahead. */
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

/** Checks a list of choices: it must hold one that allows and one that denies. */
export function approvalChoices<const C extends readonly ApprovalChoice[]>(
  choices: C & BothKinds<C>,
): ApprovalChoices {
  if (!choices.some((choice) => choice.allows) || !choices.some((choice) => !choice.allows)) {
    throw new Error("An approval needs a choice that allows and one that denies.");
  }
  return choices as unknown as ApprovalChoices;
}

/** What an approval is for. */
export type ApprovalSubject =
  | { kind: "command"; command: string }
  | {
      kind: "edit";
      changes: readonly FileChange[];
      /** How many changes after these the server dropped to keep the request within its limit. */
      changesOmitted?: number;
    }
  /** Another tool, by the name the agent gave it, with its input as text. */
  | { kind: "tool"; name: string; input: string | null };

export interface ApprovalDetails {
  kind: "approval";
  /** Such as "Run a command". */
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
  /** A short header, or null. */
  header: string | null;
  /** Whether more than one option may be chosen. */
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
  /** What is asked for, such as "API key for the staging server". */
  what: string;
  why: string | null;
}

export interface TrustDetails {
  kind: "trust";
  /** The folder to trust. */
  folder: string;
  why: string | null;
}

export type RequestDetails = ApprovalDetails | QuestionDetails | SecretDetails | TrustDetails;

/** A request with its id, as an agent asks it. */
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

/** A closed request: how an answer left it. */
export type ClosedRecord = Exclude<RequestRecord, { outcome: "open" | "cancelled" }>;

/** The words for each kind, as its badge shows them. */
export const requestLabels: Record<SummaryKind, string> = {
  approval: "Approval",
  question: "Question",
  secret: "Secret",
  trust: "Trust",
  unknown: "Request",
};

/** What the live region says when a request of each kind arrives. */
export const arrivalWords: Record<SummaryKind, string> = {
  approval: "Approval needed",
  question: "Question from the agent",
  secret: "Secret requested",
  trust: "Trust needed",
  unknown: "The agent needs you",
};

export const requestClosedText = "This request was already answered or has ended.";

/** A request's title, as the panel and the timeline show it. */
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
