import type {
  Answer,
  ItemContent,
  QuestionAnswer,
  RequestDetails,
  RequestKind,
} from "@whaleshark/protocol";
import type { ToolOutcome } from "./tools/catalogue.ts";
import type { RequestFiles } from "./files-together.ts";

export const maxOpenRequests = 16;

export const maxRequestKeyLength = 1024;

export const tooManyRequestsText = `The agent asked for more than ${maxOpenRequests} answers at once`;

export const unshownRequestText = "The agent asked something the server could not show";

export interface AnswerLimits {
  numeric?: boolean;
  minItems?: number;
  maxItems?: number;
}

export function selectionLimits(
  available: number,
  minItems: unknown,
  maxItems: unknown,
): AnswerLimits | undefined {
  if (
    (minItems !== undefined &&
      (typeof minItems !== "number" || !Number.isSafeInteger(minItems) || minItems < 0)) ||
    (maxItems !== undefined &&
      (typeof maxItems !== "number" ||
        !Number.isSafeInteger(maxItems) ||
        maxItems < 1 ||
        maxItems < (minItems ?? 0)))
  )
    return;
  if (available < Math.max(1, minItems ?? 0)) return;
  return { minItems, maxItems };
}

export function selectionPrompt(available: number, min = 1, max?: number) {
  if (min > 1 && min === max) return `Choose exactly ${min}.`;
  if (max !== undefined && max < available) {
    return min > 1 ? `Choose ${min} to ${max}.` : `Choose at most ${max}.`;
  }
  return min > 1 ? `Choose at least ${min}.` : "";
}

export type AnswerForm =
  | {
      kind: "approval";
      choices: ReadonlyMap<string, { label: string; allows: boolean }>;
    }
  | {
      kind: "question";
      questions: readonly ({
        labels: ReadonlySet<string>;
        multiple: boolean;
        written: boolean;
      } & AnswerLimits)[];
    }
  | { kind: "trust" }
  | { kind: "secret" };

export function answerForm(details: RequestDetails, limits?: readonly AnswerLimits[]): AnswerForm {
  if (details.kind === "approval") {
    return {
      kind: "approval",
      choices: new Map(
        (details.folderChoice ? [...details.choices, details.folderChoice] : details.choices).map(
          (choice) => [choice.id, { label: choice.label, allows: choice.allows }],
        ),
      ),
    };
  }
  if (details.kind === "trust") return { kind: "trust" };
  if (details.kind === "secret") return { kind: "secret" };
  return {
    kind: "question",
    questions: details.questions.map((question, index) => ({
      ...limits?.[index],
      labels: new Set(question.options.map((option) => option.label)),
      multiple: question.multiple,
      written: question.written,
    })),
  };
}

interface OpenRequestBase {
  id: string;
  seq: number;
  at: number;
  /** What is asked, for the session's line. */
  line: string;
  files?: RequestFiles;
  form: AnswerForm;
}

/**
 * A request that is open: an adapter's, which it names by a key, or the server's trust request,
 * whose turn waits for its answer. `settle` gives the waiting turn the answer, or `undefined`
 * when the request was cancelled.
 */
export type OpenRequest =
  | (OpenRequestBase & {
      kind: "approval" | "question";
      key: string;
      personOnly?: true;
      denyStops?: true;
      folderEligible?: () => boolean;
    })
  | SettingsRequest
  | TrustRequest
  | SecretRequest
  | RefusalRequest;

/** The server's own question after a turn, about a step that the agent's check refused. */
export type RefusalRequest = OpenRequestBase & {
  kind: "question";
  personOnly: true;
  refused: ItemContent;
};

export type SettingsRequest = OpenRequestBase & {
  kind: "approval";
  personOnly: true;
  settle: (closing?: Extract<Closing, { choice: unknown }>) => void;
};

export function settingsRequest(
  base: Omit<OpenRequestBase, "form">,
  details: Extract<RequestDetails, { kind: "approval" }>,
  settle: SettingsRequest["settle"],
): SettingsRequest {
  return { ...base, kind: "approval", personOnly: true, form: answerForm(details), settle };
}

export type TrustRequest = OpenRequestBase & {
  kind: "trust";
  settle: (trusted: boolean | undefined) => void;
};

export type SecretRequest = OpenRequestBase & {
  kind: "secret";
  saveMcp?: (value: string, commit: (write: () => void) => void) => ToolOutcome;
  settle: (value: string | null, saved?: ToolOutcome) => void;
};

export type Closing =
  | { outcome: "cancelled" | "dismissed" }
  | { outcome: "answered"; choice: { label: string; allows: boolean }; instead?: string }
  | { outcome: "answered"; answers: QuestionAnswer[] }
  | { outcome: "answered"; trusted: boolean }
  | { outcome: "answered" };

export type StoredClosing =
  | Exclude<Closing, { answers: unknown }>
  | {
      outcome: "answered";
      answers: NonNullable<Extract<ItemContent, { kind: "request" }>["answers"]>;
    };

/** The reason an answer does not fit never quotes the answer. */
export function closingOf(form: AnswerForm, answer: Answer): Closing | string {
  if (form.kind === "approval" && answer.kind === "approval") {
    const choice = form.choices.get(answer.choice);
    if (choice === undefined) return "The approval offers no choice with this id";
    return choice.allows && answer.instead !== undefined
      ? "Only an answer that refuses says what to do instead"
      : { outcome: "answered", choice };
  }
  if (form.kind === "question" && answer.kind === "question") {
    return answer.answers === null
      ? { outcome: "dismissed" }
      : questionsClosing(form.questions, answer.answers);
  }
  if (form.kind === "trust" && answer.kind === "trust") {
    return { outcome: "answered", trusted: answer.trusted };
  }
  if (form.kind === "secret" && answer.kind === "secret") {
    return answer.value === null ? { outcome: "dismissed" } : { outcome: "answered" };
  }
  return `The answer is for ${article(answer.kind)}, and the request is ${article(form.kind)}`;
}

type QuestionForm = Extract<AnswerForm, { kind: "question" }>["questions"][number];

function questionsClosing(
  questions: readonly QuestionForm[],
  answers: QuestionAnswer[],
): Closing | string {
  if (answers.length !== questions.length) {
    return `The request asks ${count(questions.length, "question")}, and the answer gives ${count(answers.length, "answer")}`;
  }
  for (const [index, question] of questions.entries()) {
    const problem = questionProblem(question, answers[index] as QuestionAnswer);
    if (problem !== undefined) return `The answer to question ${index + 1} ${problem}`;
  }
  return { outcome: "answered", answers };
}

export function unsafeInteger(text: string): boolean {
  const value = Number(text);
  return Number.isInteger(value) && !Number.isSafeInteger(value);
}

function questionProblem(question: QuestionForm, given: QuestionAnswer): string | undefined {
  if (given.chosen.some((label) => !question.labels.has(label))) {
    return "chooses a label that is not one of its options";
  }
  if (new Set(given.chosen).size !== given.chosen.length) return "chooses a label twice";
  if (!question.multiple && given.chosen.length > 1) {
    return "chooses more than one option, where one is allowed";
  }
  const written = given.written !== null || !!given.attachments?.length;
  if (!question.written && written) {
    return "is written, where the question takes no written answer";
  }
  if (question.numeric && given.written !== null && unsafeInteger(given.written))
    return "is too large to send exactly";
  const values = given.chosen.length + Number(written);
  if (!values) return "is empty";
  if (question.minItems !== undefined && values < question.minItems)
    return `needs at least ${count(question.minItems, "value")}`;
  if (question.maxItems !== undefined && values > question.maxItems)
    return `takes at most ${count(question.maxItems, "value")}`;
  return undefined;
}

function article(kind: RequestKind): string {
  if (kind === "approval") return "an approval";
  if (kind === "secret") return "a secret request";
  return kind === "question" ? "a question" : "a trust request";
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}
