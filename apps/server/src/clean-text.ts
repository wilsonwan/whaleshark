import { maxOptionLabelLength, type ItemContent } from "@whaleshark/protocol";
import { GivenSecrets } from "./given-secrets.ts";
import {
  cutString,
  fitContent,
  fitsContent,
  keepEnd,
  maxContentBytes,
  maxOtherStringLength,
} from "./item-size.ts";
import { quote } from "./log.ts";

/** The most characters of one text that are cleaned before it is cut. */
export const maxCleanedLength = 4 * 1024 * 1024;

/**
 * Shortens what an agent wrote, for an adapter. Every method replaces the held secrets while the
 * text is whole, and only then puts it on one line or cuts it. Without a held secret it only
 * shortens.
 */
export class TextCleaner {
  #own: GivenSecrets;
  #original?: GivenSecrets;

  constructor(secrets = new GivenSecrets(), original?: GivenSecrets) {
    this.#own = secrets;
    this.#original = original;
  }

  get #secrets() {
    return this.#original ? this.#own.togetherWith(this.#original) : this.#own;
  }

  /** With `cut`, the text is only the start of what the agent wrote. */
  whole(text: string, options?: { cut?: boolean }): string {
    return this.#secrets.scrub(text, options);
  }

  /** At most `max` characters, the last one `…` when it cut. */
  cut(text: string, max = maxOtherStringLength): string {
    if (text.length <= maxCleanedLength) return cutString(this.#secrets.scrub(text), max);
    const start = this.#secrets.scrub(text.slice(0, maxCleanedLength), { cut: true });
    return cutString(`${start}…`, max);
  }

  optionLabel(original: string, taken: ReadonlyMap<string, string>): string {
    const base = this.cut(original, maxOptionLabelLength) || "(no label)";
    let shown = base;
    for (let number = 2; taken.has(shown); number++) {
      const suffix = ` (${number})`;
      shown = `${this.cut(base, maxOptionLabelLength - suffix.length)}${suffix}`;
    }
    return shown;
  }

  /** As `cut`, with each control character as a space. */
  line(text: string, max = maxOtherStringLength): string {
    return this.cut(text, max).replace(/\p{Cc}/gu, " ");
  }

  /** As `cut`, with each control character other than a line feed as a space. */
  lines(text: string, max = maxOtherStringLength): string {
    return this.cut(text, max).replace(/(?!\n)\p{Cc}/gu, " ");
  }

  /** The start of a text in quotes on one line, for a log. */
  quote(text: string, max?: number): string {
    return quote(this.cut(text), max);
  }

  /** An item's content, within `budget` bytes of JSON. */
  fit(content: ItemContent, budget = maxContentBytes): ItemContent {
    return fitContent(this.#secrets.scrubContent(content), budget).content;
  }

  /**
   * As `cut`, for a text the adapter still compares or sends back: one within `max` is returned as
   * the agent wrote it, and the server cleans it once it is reported.
   */
  keep(text: string, max = maxOtherStringLength): string {
    return fitsText(text, max) ? text : this.cut(text, max);
  }

  /** As `keep`, for the end of a text whose JSON takes at most `bytes`. */
  keepEnd(text: string, bytes = maxContentBytes): { text: string; cut: boolean } {
    if (keepEnd(text, bytes).length === text.length) return { text, cut: false };
    const clean = this.#secrets.scrub(text);
    const kept = keepEnd(clean, bytes);
    return { text: kept, cut: kept.length < clean.length };
  }

  /** As `keep`, for an item's content. */
  keepContent(content: ItemContent, budget = maxContentBytes): ItemContent {
    return fitsContent(content, budget) ? content : this.fit(content, budget);
  }

  /** How many characters at the end of the text could be the start of a held secret. */
  heldTail(text: string): number {
    return this.#secrets.heldTail(text);
  }
}

/** For a text that no secret can be in. */
export const plainText = new TextCleaner();

/** Whether a text is within the limit, so that showing it needs no cut. */
export function fitsText(text: string, max = maxOtherStringLength): boolean {
  return cutString(text, max) === text;
}
