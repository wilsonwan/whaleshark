import { hideKeys, maxWrittenLength } from "@whaleshark/protocol";
import {
  type Answer,
  type ApprovalChoice,
  type ApprovalDetails,
  choiceLabel,
  namedInputs,
  type Request,
} from "../requests";
import type { Asked } from "./asked";
import { shownAsIs } from "./display";
import type { Given } from "../desktop";

/** Two lines of the narrowest notice, that of macOS, so that no system cuts it. */
const wholeLength = 80;
const labelLength = 30;

/** What a notice lets the person answer without opening the session. */
export interface Offer {
  /** What is asked, complete, where the notice can allow it. */
  whole?: Asked;
  buttons: readonly { text: string; choice: string }[];
  /** Whether it takes a written answer. */
  reply: boolean;
}

/** Whether a notice shows it exactly as it is: on one line, with nothing hidden in it. */
const readable = (text: string, limit: number) =>
  text.length <= 2 * limit &&
  Array.from(text).length <= limit &&
  /^\S+(?: \S+)*$/u.test(text) &&
  shownAsIs(text) &&
  hideKeys(text) === text;

function wholly({ subject, message }: ApprovalDetails): string | undefined {
  if (message) return;
  if (subject.kind === "command") return `Run: ${subject.command}`;
  if (subject.kind === "edit") return;
  if (subject.input === null) return subject.name;
  const inputs = namedInputs(subject.input);
  if (!inputs) return;
  return [subject.name, ...inputs.map(({ name, value }) => `${name}: ${value}`)].join(" · ");
}

const refusal =
  /\b(?:no|nope|not|deny|reject|decline|disallow|disapprove|refuse|cancel|block|never|don['’]t)\b/iu;

const startingWith = (verb: string, label: string) =>
  label.split(" ", 1)[0]!.toLowerCase() === verb.toLowerCase() ? label : `${verb} ${label}`;

function denying({ choices }: ApprovalDetails) {
  const choice = choices.find(({ allows }) => !allows)!;
  const label = choiceLabel(choice, choices);
  return {
    text: readable(label, labelLength) ? startingWith("Deny", label) : "Deny",
    choice: choice.id,
  };
}

function allowing({ choices }: ApprovalDetails) {
  const choice = choices.find(({ allows }) => allows)!;
  const label = choiceLabel(choice, choices);
  if (!readable(label, labelLength) || choices.some(misleads)) return;
  return { text: startingWith("Allow", label), choice: choice.id };
}

const misleads = ({ allows, label }: ApprovalChoice) => allows && refusal.test(label);

/** A request is allowed from a notice only where the notice shows all of it. */
export function offerOf(request: Request): Offer | undefined {
  if (request.kind === "question") {
    const [question, ...more] = request.questions;
    if (more.length || question.options.length) return;
    return { buttons: [], reply: true };
  }
  if (request.kind !== "approval" || request.installs) return;
  const text = wholly(request);
  const allow =
    text !== undefined && readable(text, wholeLength) && request.more === undefined
      ? allowing(request)
      : undefined;
  const deny = denying(request);
  return allow
    ? { whole: { text: text! }, buttons: [allow, deny], reply: false }
    : { buttons: [deny], reply: false };
}

/** The answer that was given in a notice, or why it cannot be sent. */
export function answerGiven(offer: Offer, given: Given): Answer | string {
  if (given.reply === undefined || !offer.reply) {
    const button = offer.buttons[given.button ?? -1];
    return button ? { kind: "approval", choice: button.choice } : "Open it to answer.";
  }
  const written = given.reply;
  if (!written.trim()) return "The answer was empty.";
  if (written.length > maxWrittenLength) return "Answers are limited to 10,000 characters.";
  return { kind: "question", answers: [{ chosen: [], written }] };
}
