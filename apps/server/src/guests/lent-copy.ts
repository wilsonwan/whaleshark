import { visibleLine } from "../hub/notice.ts";
import { prefix } from "../session-title.ts";
import { cleaned, HeldItems, newCopyName, type CopyChange } from "./copy.ts";
import type { Hider } from "./hide.ts";
import type { LoanSent } from "./loan-wire.ts";
import { maxTitleLength } from "./own-copy.ts";
import type { Surroundings } from "./places.ts";
import { maxItemText } from "./program/wire.ts";

export interface Cleaning {
  hider: Pick<Hider, "hide">;
  /** The places of this computer, which another one has no reason to name. */
  around: Surroundings;
}

type SentItems = Pick<Extract<LoanSent, { is: "items" }>, "items" | "first">;

export const cleanTitle = (title: string, { hider, around }: Cleaning): string =>
  visibleLine(cleaned(title, { grows: false }, around, hider), maxTitleLength) ?? "";

/**
 * What another computer sent of a session it lends. It is taken as the words of a stranger: cleaned
 * again, held within the limits of a copy, numbered here, and only in memory.
 */
export class LentCopy {
  /** Another name than any copy before it had. */
  readonly name = newCopyName();
  /** What the computer calls its copy. */
  readonly theirs: string;
  readonly #cleaning: Cleaning;
  readonly #held = new HeldItems();

  constructor(theirs: string, cleaning: Cleaning) {
    this.theirs = theirs;
    this.#cleaning = cleaning;
  }

  get all(): CopyChange {
    return this.#held.all;
  }

  take({ items, first }: SentItems): CopyChange {
    const { hider, around } = this.#cleaning;
    for (const { n, kind, text: given, state, cut: isPart } of items) {
      if (n < first || n < this.#held.first) continue;
      const grows = isPart === true || (kind === "answer" && state === "live");
      const clean = cleaned(given, { grows }, around, hider);
      const text = prefix(clean, maxItemText);
      const cut = isPart || text.length < clean.length;
      this.#held.put(n, { kind, text, state, ...(cut && { cut }) });
    }
    return this.#held.change(first);
  }
}
