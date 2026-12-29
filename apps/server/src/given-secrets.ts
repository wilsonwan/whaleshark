import type { DiffLine, Hunk, ItemContent } from "@whaleshark/protocol";
import { quote } from "./log.ts";

export const maxGivenSecrets = 8;

export const secretMark = "[secret]";

export interface ScrubOptions {
  cut?: boolean;
  compact?: boolean;
  log?: LogEdges;
}

interface LogEdges {
  before: boolean;
  after: boolean;
  /** The shortest part of a held value to replace at an edge. */
  shortest?: number;
}

/** A shorter line, such as a closing brace, is too common to tell that it is part of a value. */
const shortestHunkEdge = 8;

const structural: ReadonlySet<string> = new Set([
  "kind",
  "act",
  "automatic",
  "automaticId",
  "status",
  "outcome",
  "stoppedBy",
  "reach",
  "trigger",
  "change",
  "request",
  "session",
  "id",
  "page",
  "build",
  "proof",
  "platform",
  "state",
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
    for (const generation of deferred) {
      this.#values.delete(generation);
      this.#variables.delete(generation);
    }
    this.#rebuild();
  }

  #values = new Map<number, string[]>();
  #variables = new Map<number, readonly string[]>();
  #forms: string[] = [];
  #failures: number[][] = [];
  #multiline = false;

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

  /** The secret environment values an adapter session started with. `count` leaves them out. */
  addVariables(adapter: number, values: readonly string[]): void {
    if (!values.length) return;
    this.#variables.set(adapter, values);
    this.#rebuild();
  }

  snapshot() {
    const copy = new GivenSecrets();
    copy.#forms = this.#forms;
    return (text: string) => copy.scrub(text);
  }

  /** The patterns currently held by either session, for cleaning a copy's text. */
  togetherWith(other: GivenSecrets): Pick<GivenSecrets, "scrub" | "scrubContent" | "heldTail"> {
    if (!other.hasValues) return this;
    if (!this.hasValues) return other;
    const both = new GivenSecrets();
    both.#forms = [...this.#forms, ...other.#forms];
    both.#failures = [...this.#failures, ...other.#failures];
    both.#multiline = this.#multiline || other.#multiline;
    return both;
  }

  forget(adapter: number): void {
    if (!this.#values.has(adapter) && !this.#variables.has(adapter)) return;
    if (this.#deferred) {
      this.#deferred.add(adapter);
      return;
    }
    this.#values.delete(adapter);
    this.#variables.delete(adapter);
    this.#rebuild();
  }

  #rebuild(): void {
    this.#forms = formsOf([...this.#values.values(), ...this.#variables.values()].flat());
    this.#failures = this.#forms.map(failureOf);
    this.#multiline = this.#forms.some((form) => form.includes("\n"));
  }

  /**
   * The text with each held value, as written raw, in JSON, in an approval or by `quote`,
   * replaced by `[secret]`. Overlapping matches become one `[secret]`, and scrubbing
   * text a second time changes nothing. Takes time in step with the text times the number of forms:
   * at most 7 for each of at most 8 given values, and of each secret variable, in each adapter
   * session.
   */
  scrub(text: string, options?: ScrubOptions): string {
    if (this.#forms.length === 0) return text;
    const forms = options?.log
      ? this.#forms.map((form) => form.replaceAll("\r\n", "\n"))
      : this.#forms;
    const needles = [...forms, secretMark];
    const mark = needles.length - 1;
    const next = needles.map((needle) => text.indexOf(needle));
    if (options?.log && text) {
      for (const [at, fragment] of logEdges(forms, text, options.log)) {
        needles.push(fragment);
        next.push(at);
      }
    }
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
            at = index > mark ? -1 : text.indexOf(needle, at + 1);
            next[index] = at;
            grew = true;
          }
        }
      }
      if (!found) continue;
      let marker = secretMark;
      if (options?.log) {
        marker += ("\n" + secretMark).repeat(text.slice(start, end).split("\n").length - 1);
      } else if (options?.compact) {
        const length = Array.from(text.slice(start, end)).length;
        if (length < secretMark.length) marker = "[" + "*".repeat(length - 2) + "]";
      }
      replaced += text.slice(copied, start) + marker;
      copied = end;
    }
    const clean = copied === 0 ? text : replaced + text.slice(copied);
    const held = options?.cut ? this.heldTail(clean) : 0;
    return held ? clean.slice(0, -held) : clean;
  }

  /**
   * As `scrub`, for a text that `cutString` may have cut already: the start of a held value before
   * its `…` is left out.
   */
  scrubCut(text: string): string {
    return text.endsWith("…")
      ? `${this.scrub(text.slice(0, -1), { cut: true })}…`
      : this.scrub(text);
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
   * by `quote` or in an approval. Takes time in step with the number of forms times their lengths.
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

  /** Reads the old and the new text of a hunk whole, as a held value can span its lines. */
  #scrubLines(lines: readonly DiffLine[]): DiffLine[] {
    const scrubbed = lines.map((line) => ({ ...line, text: this.scrub(line.text) }));
    if (!this.#multiline) return scrubbed;
    for (const other of ["added", "removed"]) {
      const side = [...lines.keys()].filter((index) => lines[index]!.kind !== other);
      const before = side.map((index) => lines[index]!.text.replace(/\r$/, ""));
      const after = this.scrub(before.join("\n"), {
        log: { before: true, after: true, shortest: shortestHunkEdge },
      }).split("\n");
      for (const [at, index] of side.entries()) {
        const text = after[at]!;
        if (text === before[at]) continue;
        const line = scrubbed[index]!;
        const changed = line.text !== lines[index]!.text && line.text !== text;
        line.text = changed ? secretMark : text;
      }
    }
    return scrubbed;
  }

  #scrubValue(value: unknown): unknown {
    if (typeof value === "string") return this.scrub(value);
    if (Array.isArray(value)) return value.map((each) => this.#scrubValue(each));
    if (typeof value !== "object" || value === null) return value;
    if (isHunk(value)) return { ...value, lines: this.#scrubLines(value.lines) };
    return Object.fromEntries(
      Object.entries(value).map(([key, each]) => [
        key,
        typeof each === "string" && structural.has(key) ? each : this.#scrubValue(each),
      ]),
    );
  }
}

function isHunk(value: object): value is Hunk {
  return "oldStart" in value && "newStart" in value && "lines" in value;
}

function logEdges(
  forms: readonly string[],
  text: string,
  { before, after, shortest = 1 }: LogEdges,
) {
  const edges = new Map<number, string>();
  if (!before && !after) return edges;
  let left = "";
  let right = "";
  const longer = (part: string, than: string) =>
    part.length >= shortest && part.length > than.length;
  for (const form of forms) {
    if (!form.includes("\n")) continue;
    if (
      before &&
      after &&
      text.length >= shortest &&
      text.length < form.length &&
      form.includes("\n" + text + "\n")
    )
      return edges.set(0, text);
    for (let at = form.indexOf("\n"); at >= 0; at = form.indexOf("\n", at + 1)) {
      const prefix = form.slice(0, at);
      const suffix = form.slice(at + 1);
      if (before && longer(suffix, left) && text.startsWith(suffix)) left = suffix;
      if (after && longer(prefix, right) && text.endsWith(prefix)) right = prefix;
    }
  }
  if (left) edges.set(0, left);
  if (right) edges.set(text.length - right.length, right);
  return edges;
}

export function previewJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\p{C}\p{Z}\p{M}\p{Default_Ignorable_Code_Point}\u2800]/gu,
    (char) =>
      char
        .split("")
        .map((unit) => "\\u" + unit.charCodeAt(0).toString(16).padStart(4, "0"))
        .join(""),
  );
}

function formsOf(values: readonly string[]): string[] {
  const forms = new Set<string>();
  for (const value of values) {
    if (value === "") continue;
    for (const form of [
      value,
      JSON.stringify(value).slice(1, -1),
      quote(value, Infinity).slice(1, -1),
      previewJson(value).slice(1, -1),
    ]) {
      forms.add(form);
      forms.add(previewJson(form).slice(1, -1));
    }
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
