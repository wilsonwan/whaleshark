import {
  choiceReaches,
  sessionRulesOnCard,
  sessionRulesPrefix,
  type ChoiceReach,
} from "@whaleshark/protocol";
import { count } from "../ui/count";
import { reachOf, type ApprovalChoice, type ApprovalDetails } from "./model";

/** A choice that allows, as how far the yes reaches and what its button says. */
export interface Scope {
  choice: ApprovalChoice;
  words: string;
  button: string;
}

const reachWords: Record<ChoiceReach, string> = {
  once: "Only this time",
  turn: "Only for this turn",
  session: "For the rest of this session",
  always: "Always",
};

const buttons: Record<ChoiceReach, string> = {
  once: "Allow",
  turn: "Allow",
  session: "Allow for now",
  always: "Always allow",
};

const durationOnly =
  /^(?:(?:always )?(?:allow|approve) )?(?:(?:for|in|during) )?(?:this |the current |the rest of (?:this|the) )?session[.!]?$/iu;

const rank = ({ choice }: Scope) => choiceReaches.indexOf(reachOf(choice)!);

/**
  The choices that allow, the usual one first, when each says how far it reaches. Null when one does
  not: it may do something else than allow, so each needs a button of its own.
*/
export function scopesOf(
  { choices, reason }: ApprovalDetails,
  folder?: ApprovalDetails["folderChoice"],
): readonly Scope[] | null {
  const scopes: Scope[] = [];
  for (const choice of choices) {
    if (!choice.allows) continue;
    const reach = reachOf(choice);
    if (!reach) return null;
    const rule =
      choice.reach === "session" &&
      choice.words === sessionRulesOnCard &&
      reason?.startsWith(sessionRulesPrefix)
        ? reason.slice(sessionRulesPrefix.length).split("\n", 1)[0]
        : choice.words;
    const own = rule && !(reach === "session" && durationOnly.test(rule.trim())) ? `: ${rule}` : "";
    scopes.push({ choice, words: reachWords[reach] + own, button: buttons[reach] });
  }
  if (folder)
    scopes.push({
      choice: folder,
      words: "In this folder, including future sessions",
      button: "Allow in this folder",
    });
  return scopes
    .sort((a, b) => rank(a) - rank(b))
    .map((scope) => {
      const same = scopes.some((other) => other !== scope && other.words === scope.words);
      if (!same) return scope;
      return {
        ...scope,
        words:
          reachOf(scope.choice) === "session"
            ? `${scope.words} — ${scope.choice.label}`
            : scope.choice.label,
      };
    });
}

/** What a button says for several requests: "Allow 2", "Allow 2 for now", "Always allow 2". */
export const countedButton = (button: string, size: number) =>
  size === 0 ? button : button.replace(/allow/i, (word) => `${word} ${count(size)}`);

/** Whether the reach has to be shown: there is one to pick, or the only one lasts. */
export const saysReach = (scopes: readonly Scope[]) =>
  scopes.length > 1 || (scopes.length === 1 && reachOf(scopes[0]!.choice) !== "once");
