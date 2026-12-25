import {
  maxOptionLabelLength,
  maxOptions,
  maxQuestionTextLength,
  type Answer,
  type Question,
} from "@whaleshark/protocol";
import type { AdapterOpenOptions } from "./adapter.ts";
import { fitsText, type TextCleaner } from "./clean-text.ts";
import type { Fields, PiRpc } from "./pi-rpc.ts";
import { maxOpenRequests } from "./requests.ts";
import type { SessionClock } from "./timeline.ts";

const day = 24 * 60 * 60 * 1000;
type Choice = { value: string } | { confirmed: boolean };
interface Pending {
  id: string;
  choices: Map<string, Choice>;
  timer?: unknown;
  expires?: number;
}

function parse(record: Fields, clean: TextCleaner, log: (line: string) => void) {
  const { method, title, message, prefill, placeholder, options } = record;
  if (typeof title !== "string" || !title) return;
  if (method === "input" && placeholder !== undefined && typeof placeholder !== "string") return;
  const extra = method === "confirm" ? message : method === "editor" ? prefill : undefined;
  if (extra !== undefined && typeof extra !== "string") return;
  const choices = new Map<string, Choice>();
  if (method === "select") {
    if (!Array.isArray(options) || !options.length || options.length > maxOptions) return;
    for (const value of options) {
      if (typeof value !== "string" || !value) return;
      const label = clean.line(value, maxOptionLabelLength);
      if (!fitsText(clean.whole(value), maxOptionLabelLength))
        log("Shortened a Pi extension option");
      if (choices.has(label)) return;
      choices.set(label, { value });
    }
  } else if (method === "confirm") {
    choices.set("Yes", { confirmed: true });
    choices.set("No", { confirmed: false });
  }
  const full = extra ? title + "\n" + extra : title;
  if (!fitsText(clean.whole(full), maxQuestionTextLength)) log("Shortened a Pi extension question");
  const question: Question = {
    text: clean.lines(full, maxQuestionTextLength),
    header: null,
    options: Array.from(choices.keys(), (label) => ({ label, description: null })),
    multiple: false,
    written: !choices.size,
  };
  return { question, choices };
}

export class PiDialogs {
  #open = new Map<string, Pending>();
  #next = 0;
  #rpc: PiRpc;
  #clock: SessionClock;
  #output: Pick<AdapterOpenOptions, "log" | "report" | "clean">;

  constructor(
    rpc: PiRpc,
    clock: SessionClock,
    output: Pick<AdapterOpenOptions, "log" | "report" | "clean">,
  ) {
    this.#rpc = rpc;
    this.#clock = clock;
    this.#output = output;
  }

  receive(record: Fields, allowed: boolean, arrived: number) {
    const { id } = record;
    if (typeof id !== "string" || !id || id.length > 1024) return "invalid";
    if (this.#rpc.awaitingWrite(id)) return "invalid";
    for (const pending of this.#open.values()) if (pending.id === id) return "invalid";
    const { timeout = 0 } = record;
    const valid = typeof timeout === "number" && Number.isFinite(timeout) && timeout >= 0;
    const timed = valid && timeout > 0 && record.method !== "editor";
    const expires = timed ? arrived + timeout : undefined;
    const parsed =
      valid &&
      allowed &&
      this.#open.size < maxOpenRequests &&
      parse(record, this.#output.clean, this.#output.log);
    if (!parsed) {
      this.#rpc.cancel(id, expires);
      this.#output.log("Cancelled a Pi extension question");
      return "cancelled";
    }
    const { question, choices } = parsed;
    const key = "dialog/" + ++this.#next;
    const pending: Pending = { id, choices, expires };
    if (!this.#open.size) this.#rpc.pauseReplies();
    this.#open.set(key, pending);
    if (timed) {
      const delay = arrived + Math.min(timeout, day) - this.#clock.now();
      pending.timer = this.#clock.setTimeout(
        () => this.#withdraw(key, timeout > day),
        Math.max(0, delay),
      );
    }
    this.#output.report({
      type: "request",
      key,
      personOnly: true,
      details: { kind: "question", questions: [question] },
    });
    return "asked";
  }

  #take(key: string) {
    const pending = this.#open.get(key);
    if (pending) {
      this.#open.delete(key);
      if (!this.#open.size) this.#rpc.resumeReplies();
      if (pending.timer !== undefined) this.#clock.clearTimeout(pending.timer);
    }
    return pending;
  }

  #withdraw(key: string, cancel: boolean) {
    const pending = this.#take(key);
    if (!pending) return;
    if (cancel) this.#rpc.cancel(pending.id, pending.expires);
    this.#output.report({ type: "request-withdrawn", key });
  }

  answer(key: string, answer: Answer) {
    if (answer.kind !== "question") return;
    const pending = this.#open.get(key);
    if (!pending) return;
    const { id, choices, expires } = pending;
    if (answer.answers === null) {
      this.#take(key);
      return this.#rpc.cancel(id, expires);
    }
    const given = answer.answers[0];
    if (!given) return;
    const response = choices.size ? choices.get(given.chosen[0]!) : { value: given.written! };
    if (!response) return;
    this.#take(key);
    this.#rpc.respond(id, response, expires);
  }

  clear(cancel: boolean) {
    for (const key of this.#open.keys()) {
      const { id, expires } = this.#take(key)!;
      if (cancel) this.#rpc.cancel(id, expires);
    }
  }
}
