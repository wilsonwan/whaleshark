import type { ChoiceReach } from "@whaleshark/protocol";
import { count } from "../ui/count";
import { reachOf, type ApprovalChoice } from "./model";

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

/**
  The choices that allow, the usual one first, when each says how far it reaches. Null when one does
  not: it may do something else than allow, so each needs a button of its own.
*/
export function scopesOf(choices: readonly ApprovalChoice[]): readonly Scope[] | null {
  const scopes: Scope[] = [];
  for (const choice of choices) {
    if (!choice.allows) continue;
    const reach = reachOf(choice);
    if (!reach) return null;
    const own = choice.words && reach !== "session" ? `: ${choice.words}` : "";
    scopes.push({ choice, words: reachWords[reach] + own, button: buttons[reach] });
  }
  return scopes.map((scope) => {
    const same = scopes.some((other) => other !== scope && other.words === scope.words);
    return same ? { ...scope, words: scope.choice.label } : scope;
  });
}

/** What a button says for several requests: "Allow 2", "Allow 2 for now", "Always allow 2". */
export const countedButton = (button: string, size: number) =>
  size === 0 ? button : button.replace(/allow/i, (word) => `${word} ${count(size)}`);

/** Whether the reach has to be shown: there is one to pick, or the only one lasts. */
export const saysReach = (scopes: readonly Scope[]) =>
  scopes.length > 1 || (scopes.length === 1 && reachOf(scopes[0]!.choice) !== "once");
