import type { ItemContent } from "@whaleshark/protocol";
import { quote } from "./log.ts";

export const maxGivenSecrets = 8;

export const secretMark = "[secret]";

const structural: ReadonlySet<string> = new Set([
  "kind",
  "automatic",
  "automaticId",
  "status",
  "outcome",
  "trigger",
  "change",
  "request",
  "session",
  "id",
  "page",
]);

/**
 * The secrets given in each adapter session of one session. `scrub` covers the values of every
 * adapter session.
 */
export class GivenSecrets {
  #deferred?: Set<number>;

  get hasValues() {
    return this.#forms.length > 0;
  }

  retain() {
    this.#deferred ??= new Set();
  }

  release() {
    const deferred = this.#deferred;
    this.#deferred = undefined;
    if (!deferred?.size) return;
    for (const generation of deferred) this.#values.delete(generation);
    this.#rebuild();
  }

  #values = new Map<number, string[]>();
  #forms: string[] = [];
  #failures: number[][] = [];

  /** Start a check for each message in one direction. A decoded token may continue
   * a prefix from the previous message even when envelope fields come first. */
  messageChecks(credentials: readonly string[]) {
    const extra = credentials.map(failureOf);
    let tails: number[] = [];
    return () => {
      const previous = tails;
      const forms = [...credentials, ...this.#forms];
      const failures = [...extra, ...this.#failures];
      tails = forms.map(() => 0);
      const running = tails.slice();
      return (token: string) => {
        for (let index = 0; index < forms.length; index++) {
          const form = forms[index]!;
          const failure = failures[index]!;
          const prefix = previous[index] ?? 0;
          if (prefix && prefix < form.length) {
            const rest = form.slice(prefix);
            if (token.startsWith(rest)) return true;
            if (rest.startsWith(token))
              tails[index] = Math.max(tails[index]!, prefix + token.length);
          }
          let matched = running[index]!;
          for (let at = 0; at < token.length; at++) {
            while (matched && form[matched] !== token[at]) matched = failure[matched - 1]!;
            if (form[matched] === token[at]) matched++;
            if (matched === form.length) return true;
          }
          running[index] = matched;
          tails[index] = Math.max(tails[index]!, matched);
        }
        return false;
      };
    };
  }

  contains(text: string): boolean {
    return this.#forms.some((form) => text.includes(form));
  }

  count(adapter: number): number {
    return this.#values.get(adapter)?.length ?? 0;
  }

  add(adapter: number, value: string): void {
    this.#values.set(adapter, [...(this.#values.get(adapter) ?? []), value]);
    this.#rebuild();
  }

  snapshot() {
    const copy = new GivenSecrets();
    copy.#forms = this.#forms;
    return (text: string) => copy.scrub(text);
  }

  forget(adapter: number): void {
    if (this.#deferred && this.#values.has(adapter)) {
      this.#deferred.add(adapter);
      return;
    }
    if (!this.#values.delete(adapter)) return;
    this.#rebuild();
  }

  #rebuild(): void {
    this.#forms = formsOf([...this.#values.values()].flat());
    this.#failures = this.#forms.map(failureOf);
  }

  /**
   * The text with each held value, as written raw, inside a JSON string or by `quote` in `log.ts`,
   * replaced by `[secret]`. Overlapping matches become one `[secret]`, and scrubbing
   * text a second time changes nothing. Takes time in step with the text times the number of forms:
   * at most 3 for each of at most 8 values in each adapter session.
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

  /**
   * The content with every string in it scrubbed, except keys and fields that name a kind, a state
   * or an id.
   */
  scrubContent(content: ItemContent): ItemContent {
    if (this.#forms.length === 0) return content;
    return this.#scrubValue(content) as ItemContent;
  }

  /**
   * How many characters at the end of the text could be the start of a held value: the longest
   * suffix that is a proper, non-empty prefix of a value, as written raw, inside a JSON string or
   * by `quote`. Takes time in step with the number of forms times their lengths.
   */
  heldTail(text: string): number {
    let held = 0;
    for (const [index, form] of this.#forms.entries()) {
      if (form.length < 2) continue;
      const failure = this.#failures[index] as number[];
      const tail = text.slice(-(form.length - 1));
      let matched = 0;
      for (let at = 0; at < tail.length; at++) {
        while (matched > 0 && form[matched] !== tail[at]) matched = failure[matched - 1] as number;
        if (form[matched] === tail[at]) matched++;
      }
      held = Math.max(held, matched);
    }
    return held;
  }

  /**
   * The content with the end of the text that grows, an agent's or thinking's text or a tool's
   * output, left out where it could be the start of a held value. The text left out is the text
   * `heldTail` counts. Every other field, and every other kind, is returned as it is.
   */
  withheld(content: ItemContent): ItemContent {
    if (this.#forms.length === 0) return content;
    const cut = (text: string) => text.slice(0, text.length - this.heldTail(text));
    if (content.kind === "agent" || content.kind === "thinking") {
      return { ...content, text: cut(content.text) };
    }
    if (content.kind === "tool" && "output" in content.tool && content.tool.output !== null) {
      return { ...content, tool: { ...content.tool, output: cut(content.tool.output) } };
    }
    return content;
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

function failureOf(form: string): number[] {
  const failure: number[] = [0];
  for (let at = 1, matched = 0; at < form.length; at++) {
    while (matched > 0 && form[at] !== form[matched]) matched = failure[matched - 1] as number;
    if (form[at] === form[matched]) matched++;
    failure.push(matched);
  }
  return failure;
}
