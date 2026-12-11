import type { ItemContent } from "@whaleshark/protocol";
import { quote } from "./log.ts";

export const maxGivenSecrets = 8;

export const secretMark = "[secret]";

/**
 * Fields whose strings name a kind, a state or an id, never text a person or an agent wrote: a
 * value that matches one of them must not turn it into something else.
 */
const structural: ReadonlySet<string> = new Set([
  "kind",
  "status",
  "outcome",
  "trigger",
  "change",
  "request",
  "id",
]);

/**
 * The secrets given in each adapter session of one session, in memory only. It keeps them in
 * private fields, so that neither `JSON.stringify` nor a debugger line of a larger object prints
 * one. `scrub` replaces every form of every value it holds, whichever adapter session was given it.
 */
export class GivenSecrets {
  #values = new Map<number, string[]>();
  /** Every form of every value, with no duplicate. */
  #forms: string[] = [];

  /** The values given in that adapter session. */
  count(adapter: number): number {
    return this.#values.get(adapter)?.length ?? 0;
  }

  add(adapter: number, value: string): void {
    this.#values.set(adapter, [...(this.#values.get(adapter) ?? []), value]);
    this.#forms = formsOf([...this.#values.values()].flat());
  }

  /** Drops the values given in that adapter session. */
  forget(adapter: number): void {
    if (!this.#values.delete(adapter)) return;
    this.#forms = formsOf([...this.#values.values()].flat());
  }

  /**
   * The text with every form of every held value replaced by `[secret]`, in one pass from the
   * left. Matches that overlap or run into each other count as one, so no end of a value is left
   * behind. Text that is already `[secret]` is kept as it is, and is never matched into, so
   * scrubbing it again changes nothing. Takes time in step with the text times the number of
   * forms, which is at most 3 for each of at most 8 values in each adapter session.
   */
  scrub(text: string): string {
    if (this.#forms.length === 0) return text;
    const needles = [...this.#forms, secretMark];
    const mark = needles.length - 1;
    const next = needles.map((needle) => text.indexOf(needle));
    let replaced = "";
    let copied = 0;
    for (;;) {
      let best = -1;
      for (const [index, needle] of needles.entries()) {
        const at = next[index] as number;
        if (at === -1) continue;
        const current = best === -1 ? undefined : (next[best] as number);
        if (
          current === undefined ||
          at < current ||
          (at === current && needle.length > (needles[best] as string).length)
        ) {
          best = index;
        }
      }
      if (best === -1) break;
      const start = next[best] as number;
      let end = start + 1;
      let found = false;
      for (let grew = true; grew;) {
        grew = false;
        for (const [index, needle] of needles.entries()) {
          for (let at = next[index] as number; at !== -1 && at < end;) {
            if (index !== mark) found = true;
            end = Math.max(end, at + needle.length);
            at = text.indexOf(needle, at + 1);
            next[index] = at;
            grew = true;
          }
        }
      }
      if (!found) continue;
      replaced += text.slice(copied, start) + secretMark;
      copied = end;
    }
    return copied === 0 ? text : replaced + text.slice(copied);
  }

  /** The content with every string in it scrubbed, deep, but no key and no structural field. */
  scrubContent(content: ItemContent): ItemContent {
    if (this.#forms.length === 0) return content;
    return this.#scrubValue(content) as ItemContent;
  }

  #scrubValue(value: unknown): unknown {
    if (typeof value === "string") return this.scrub(value);
    if (Array.isArray(value)) return value.map((each) => this.#scrubValue(each));
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, each]) => [
        key,
        typeof each === "string" && structural.has(key) ? each : this.#scrubValue(each),
      ]),
    );
  }
}

/**
 * Each value, unless it is empty, as it is, as it is written inside a JSON string and as `quote` in `log.ts` writes
 * it into a log line.
 */
function formsOf(values: readonly string[]): string[] {
  const forms = new Set<string>();
  for (const value of values) {
    if (value === "") continue;
    forms.add(value);
    forms.add(JSON.stringify(value).slice(1, -1));
    forms.add(quote(value, Infinity).slice(1, -1));
  }
  return [...forms];
}
