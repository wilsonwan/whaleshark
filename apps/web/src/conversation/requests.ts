import {
  reachOf,
  type Answer,
  type ApprovalChoice,
  type Question,
  type Request,
} from "../requests/model";

/** What a spoken answer may be for a request, or null when only a click answers it. */
export type VoiceAnswer =
  | { kind: "approval"; allow: string; deny: string }
  | { kind: "options"; labels: readonly string[] }
  | { kind: "written" };

export interface SpokenRequest {
  /** One short sentence, then what to say or that the answer is on screen. */
  text: string;
  answer: VoiceAnswer | null;
}

const maxQuestionLength = 200;
const maxSpokenCommandWords = 6;
const readOnlyCommands = new Set([
  "ls",
  "pwd",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "rg",
  "tree",
  "file",
  "du",
  "df",
  "which",
]);
const readOnlyGit = new Set(["status", "diff", "log", "show", "blame"]);
const shellMarks = /[;&|<>`$(){}\n\\*?!~]/;
const onScreen = "Answer on screen.";

/**
  Whether a command only reads: a known reading program, with no shell marks that could chain,
  redirect or expand. Anything else counts as risky.
*/
export function readsOnly(command: string): boolean {
  if (shellMarks.test(command)) return false;
  const words = command.trim().split(/\s+/);
  const [program, sub] = words;
  if (!program) return false;
  if (program === "git")
    return !!sub && readOnlyGit.has(sub) && !words.some((word) => word.startsWith("--output"));
  return readOnlyCommands.has(program);
}

/**
  The choice that allows just this once: the only one that reaches no further, or the only choice
  that allows, unless its label says it lasts. Null when none is plainly once.
*/
export function onceChoice(choices: readonly ApprovalChoice[]): ApprovalChoice | null {
  const lasting = /\b(always|session|all|every|remember|don't ask|do not ask)\b/i;
  const allowing = choices.filter((choice) => choice.allows);
  const once = allowing.filter(
    (choice) =>
      reachOf(choice) === "once" ||
      (!choice.reach && (/\bonce\b/i.test(choice.label) || choice.id === "allow-once")),
  );
  if (once.length === 1 && !lasting.test(once[0]!.label)) return once[0]!;
  if (allowing.length === 1 && !allowing[0]!.reach && !lasting.test(allowing[0]!.label))
    return allowing[0]!;
  return null;
}

function denyChoice(choices: readonly ApprovalChoice[]): ApprovalChoice | null {
  const denying = choices.filter((choice) => !choice.allows);
  return denying.length === 1
    ? denying[0]!
    : (denying.find((c) => /^deny$/i.test(c.label)) ?? null);
}

const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

function shortCommand(command: string) {
  const words = command.trim().split(/\s+/);
  const kept = words.slice(0, maxSpokenCommandWords).join(" ");
  return words.length > maxSpokenCommandWords ? `${kept} and more` : kept;
}

function listed(labels: readonly string[]) {
  return labels.length < 2
    ? labels.join("")
    : `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}`;
}

function question(question: Question): SpokenRequest {
  const text = question.text.slice(question.fieldStart).trim();
  if (question.multiple || text.length > maxQuestionLength)
    return { text: `It asks a question. ${onScreen}`, answer: null };
  const ask = /[?.!]$/.test(text) ? text : `${text}?`;
  if (!question.options.length)
    return { text: `${ask} Say your answer.`, answer: { kind: "written" } };
  const labels = question.options.map((option) => option.label);
  return { text: `${ask} Say ${listed(labels)}.`, answer: { kind: "options", labels } };
}

/**
  How the conversation reads a request, and whether a spoken answer may settle it. Running a
  command that may change something, using a tool, trusting a folder, giving a secret, several
  questions and any choice that lasts beyond this once all need a click.
*/
export function spokenRequest(request: Request): SpokenRequest {
  switch (request.kind) {
    case "approval": {
      const { subject, choices } = request;
      const allow = onceChoice(choices);
      const deny = denyChoice(choices);
      const voice =
        allow && deny && request.more === undefined
          ? { kind: "approval" as const, allow: allow.id, deny: deny.id }
          : null;
      if (subject.kind === "command") {
        if (!voice || !readsOnly(subject.command))
          return { text: `It asks to run a command. ${onScreen}`, answer: null };
        return {
          text: `It asks to run ${shortCommand(subject.command)}. Allow it? Say yes or no.`,
          answer: voice,
        };
      }
      if (subject.kind === "edit") {
        const count = subject.changes.length + (subject.changesOmitted ?? 0);
        const first = subject.changes[0];
        const what =
          count === 1 && first
            ? fileName(first.path)
            : `${count} files, starting with ${first ? fileName(first.path) : "one"}`;
        if (!voice) return { text: `It asks to edit ${what}. ${onScreen}`, answer: null };
        return { text: `It asks to edit ${what}. Allow it? Say yes or no.`, answer: voice };
      }
      return { text: `It asks to use ${subject.name}. ${onScreen}`, answer: null };
    }
    case "question":
      return request.questions.length === 1
        ? question(request.questions[0])
        : { text: `It asks ${request.questions.length} questions. ${onScreen}`, answer: null };
    case "trust":
      return { text: `It asks to trust this folder. ${onScreen}`, answer: null };
    case "secret":
      return { text: `It asks for a secret. ${onScreen}`, answer: null };
  }
}

const yes =
  /^(yes|yeah|yep|yup|sure|ok|okay|allow|allow it|approve|approve it|go ahead|do it)( please)?$/;
const no =
  /^(no|nope|deny|deny it|don't|do not|reject|reject it|cancel|stop)( please| thanks| thank you)?$/;

/** Lower case words, without punctuation or surrounding space. */
export function plainSpeech(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** What a spoken answer settles, or null when it is unclear and the request has to be asked again. */
export function heardAnswer(answer: VoiceAnswer, heard: string): Answer | null {
  const said = plainSpeech(heard);
  if (!said) return null;
  switch (answer.kind) {
    case "approval": {
      const allows = yes.test(said);
      const denies = no.test(said);
      if (allows === denies) return null;
      return { kind: "approval", choice: allows ? answer.allow : answer.deny };
    }
    case "options": {
      const matched = answer.labels.filter((label) => {
        const plain = plainSpeech(label);
        return said === plain || said === `the ${plain}` || said === `${plain} please`;
      });
      if (matched.length !== 1) return null;
      return { kind: "question", answers: [{ chosen: [matched[0]!], written: null }] };
    }
    case "written":
      return { kind: "question", answers: [{ chosen: [], written: heard.trim() }] };
  }
}

/** What the app says when an answer was unclear. */
export function askAgain(answer: VoiceAnswer): string {
  if (answer.kind === "approval") return "Say yes or no.";
  if (answer.kind === "options") return `Say ${listed(answer.labels)}.`;
  return "Say your answer.";
}
