import { maxChoiceLabelLength } from "@whaleshark/protocol";
import { fitsText, type TextCleaner } from "./clean-text.ts";
import { secretMark } from "./given-secrets.ts";

export function unchanged(text: string, clean: TextCleaner) {
  return !text.includes("[hidden]") && !text.includes(secretMark) && clean.whole(text) === text;
}

export function sessionChoice(label: string, words: string, clean: TextCleaner) {
  if (
    ![label, words].every((text) => fitsText(text, maxChoiceLabelLength) && unchanged(text, clean))
  )
    return;
  return { id: "allow-session", label, allows: true, reach: "session", words } as const;
}

/** One live agent session. Only a finished turn carries its new approvals into the next one. */
export class SessionApprovals {
  #granted = new Set<string>();
  #turn = new Set<string>();

  allows(key: string) {
    return this.#granted.has(key) || this.#turn.has(key);
  }

  /** A late delivery can only update the turn and mode that offered this choice. */
  onSuccess(key: string) {
    const turn = this.#turn;
    return () => {
      turn.add(key);
    };
  }

  finish(completed: boolean) {
    if (completed) for (const key of this.#turn) this.#granted.add(key);
    this.#turn = new Set();
  }

  clear() {
    this.#granted.clear();
    this.finish(false);
  }
}
