import type { SessionClock } from "../timeline.ts";
import { tracesFile, type WrittenFile } from "./files.ts";
import { post, SendFailure, type Receiver, type Signal } from "./otlp-post.ts";

/** How long lines are gathered before they are sent. */
export const sendMs = 5000;
export const longestWaitMs = 5 * 60_000;
/** The most that waits in memory. The oldest lines are left out beyond it. */
export const maxWaitingBytes = 4 * 1024 * 1024;
const maxMessageBytes = 1024 * 1024;

interface Line {
  signal: Signal;
  text: string;
  bytes: number;
}

const lists = { traces: "resourceSpans", logs: "resourceLogs" } as const;

/** One OTLP message with what several lines of the record hold. */
function joined(signal: Signal, lines: readonly Line[]): string {
  const list = lists[signal];
  return JSON.stringify({
    [list]: lines.flatMap(({ text }) => (JSON.parse(text) as Record<string, unknown[]>)[list]),
  });
}

/** Sends lines of the record to one receiver, until it is closed. */
export class Sender {
  readonly #receiver: Receiver;
  readonly #clock: SessionClock;
  readonly #told: (problem: string | undefined) => void;
  #closed = false;
  #stop = new AbortController();
  #waiting: Line[] = [];
  #bytes = 0;
  #timer: unknown;
  #sending = false;
  #failures = 0;
  readonly #problems = new Map<Signal, string>();

  constructor(
    receiver: Receiver,
    clock: SessionClock,
    /** Hears after each message what is wrong now. */
    told: (problem: string | undefined) => void,
  ) {
    this.#receiver = receiver;
    this.#clock = clock;
    this.#told = told;
  }

  take(file: WrittenFile, text: string): void {
    if (this.#closed) return;
    const line: Line = {
      signal: file === tracesFile ? "traces" : "logs",
      text,
      bytes: Buffer.byteLength(text),
    };
    this.#waiting.push(line);
    this.#bytes += line.bytes;
    this.#shorten();
    this.#schedule(sendMs);
  }

  close(): void {
    this.#closed = true;
    this.forget();
  }

  /** Leaves out what was not sent yet. */
  forget(): void {
    this.#stop.abort();
    this.#stop = new AbortController();
    this.#clock.clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#failures = 0;
    this.#problems.clear();
    this.#waiting = [];
    this.#bytes = 0;
  }

  #shorten(): void {
    while (this.#bytes > maxWaitingBytes) this.#bytes -= this.#waiting.shift()!.bytes;
  }

  #schedule(ms: number): void {
    if (this.#timer !== undefined || this.#sending || this.#closed) return;
    this.#timer = this.#clock.setTimeout(() => {
      this.#timer = undefined;
      void this.#send();
    }, ms);
  }

  /** The oldest lines of one kind that fit in a message. */
  #next(): Line[] {
    const [first] = this.#waiting;
    const lines: Line[] = [];
    let bytes = 0;
    for (const line of this.#waiting) {
      if (line.signal !== first!.signal) continue;
      if (lines.length > 0 && bytes + line.bytes > maxMessageBytes) break;
      lines.push(line);
      bytes += line.bytes;
    }
    const taken = new Set(lines);
    this.#waiting = this.#waiting.filter((line) => !taken.has(line));
    this.#bytes -= bytes;
    return lines;
  }

  async #send(): Promise<void> {
    this.#sending = true;
    let again = false;
    while (!again && this.#waiting.length > 0) again = !(await this.#sendOne(this.#next()));
    this.#sending = false;
    if (again) this.#schedule(Math.min(sendMs * 2 ** this.#failures, longestWaitMs));
  }

  /** Whether these lines are done with. If not, they wait for another try. */
  async #sendOne(lines: Line[]): Promise<boolean> {
    const { signal } = lines[0]!;
    const stop = this.#stop.signal;
    try {
      await post(this.#receiver, signal, joined(signal, lines), stop);
      if (stop.aborted) return true;
      this.#problems.delete(signal);
      this.#failures = 0;
    } catch (error) {
      if (stop.aborted) return true;
      const failure =
        error instanceof SendFailure
          ? error
          : new SendFailure("The record could not be sent.", false);
      this.#problems.set(signal, failure.message);
      if (failure.passing) {
        this.#failures++;
        this.#waiting.unshift(...lines);
        this.#bytes += lines.reduce((sum, { bytes }) => sum + bytes, 0);
        this.#shorten();
      }
      this.#told(failure.message);
      return !failure.passing;
    }
    this.#told([...this.#problems.values()][0]);
    return true;
  }
}
