import { errorCode } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { SessionClock } from "../timeline.ts";

/** The most waits the server holds at once, for all terminals together. */
export const maxWaits = 16;
/** The output of each terminal kept for a wait that looks back to an earlier offset. */
export const keptOutputBytes = 64 * 1024;
export const maxWaitTextLength = 200;

export type WaitCondition =
  /** Output after `after`. */
  | { kind: "output"; after: number }
  /** No output for `quietMs`, counted from the start of the wait or the last output. */
  | { kind: "quiet"; quietMs: number }
  /** `text` in the output after `after`, with control sequences removed. */
  | { kind: "text"; text: string; after: number }
  /** The shell exits, or the terminal is lost with its host. */
  | { kind: "exit" };

export type WaitOutcome = {
  kind: "output" | "quiet" | "text" | "exited" | "lost" | "closed" | "timed_out";
  /** The terminal's output offset when the wait ended. */
  offset: number;
};

/**
 * Removes control sequences from output that arrives in pieces cut anywhere: escape sequences, the
 * strings of OSC, DCS, SOS, PM and APC, and every control character but line feed and tab.
 */
export class ControlStripper {
  #decoder = new TextDecoder("utf-8");
  #state: "text" | "escape" | "csi" | "string" | "stringEscape" = "text";

  fork(): ControlStripper {
    const stripper = new ControlStripper();
    stripper.#state = this.#state;
    return stripper;
  }

  skip(bytes: Uint8Array): void {
    if (this.#state !== "text" || bytes.includes(0x1b)) this.push(bytes);
  }

  push(bytes: Uint8Array): string {
    let text = "";
    for (const character of this.#decoder.decode(bytes, { stream: true })) {
      const code = character.codePointAt(0) as number;
      switch (this.#state) {
        case "text":
          if (code === 0x1b) this.#state = "escape";
          else if (
            code === 0x0a ||
            code === 0x09 ||
            (code >= 0x20 && (code < 0x7f || code > 0x9f))
          ) {
            text += character;
          }
          break;
        case "escape":
          if (character === "[") this.#state = "csi";
          else if ("]PX^_".includes(character)) this.#state = "string";
          else if (code < 0x20 || code > 0x2f) this.#state = "text";
          break;
        case "csi":
          if (code >= 0x40 && code <= 0x7e) this.#state = "text";
          break;
        case "string":
          if (code === 0x07) this.#state = "text";
          else if (code === 0x1b) this.#state = "stringEscape";
          break;
        case "stringEscape":
          this.#state = character === "\\" ? "text" : "string";
          break;
      }
    }
    return text;
  }
}

interface Kept {
  before: ControlStripper;
  chunks: Uint8Array[];
  head: number;
  bytes: number;
  start: number;
  end: number;
}

interface Wait {
  terminal: string;
  condition: WaitCondition;
  finish(kind: WaitOutcome["kind"]): void;
  stripper?: ControlStripper;
  tail?: string;
  quietTimer?: unknown;
}

/**
 * The waits on terminals' output. Each terminal's last 64 KiB of output is kept, so that a wait can
 * look back to an offset a little before it started.
 */
export class OutputWaits {
  #clock: SessionClock;
  #kept = new Map<string, Kept>();
  #waits = new Set<Wait>();

  constructor(clock: SessionClock) {
    this.#clock = clock;
  }

  /** A terminal that exists, whose output starts at `offset`. */
  track(terminal: string, offset: number): void {
    if (!this.#kept.has(terminal)) {
      this.restart(terminal, offset);
    }
  }

  /** A terminal found again, whose output now starts at `offset`, after output not seen here. */
  restart(terminal: string, offset: number): void {
    this.#kept.set(terminal, {
      before: new ControlStripper(),
      chunks: [],
      head: 0,
      bytes: 0,
      start: offset,
      end: offset,
    });
  }

  /**
   * Waits for a condition, or for `timeoutMs`. Rejects with `terminal_busy` when 16 waits are
   * running, and with `invalid_params` for text of other than 1 to 200 characters.
   */
  wait(
    terminal: string,
    condition: WaitCondition,
    timeoutMs: number,
    state: "running" | "exited" | "lost",
    signal?: AbortSignal,
  ): Promise<WaitOutcome> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (condition.kind === "text") {
      const length = Array.from(condition.text).length;
      if (length < 1 || length > maxWaitTextLength) {
        return Promise.reject(
          new MethodError(
            errorCode.invalidParams,
            `The text to wait for is 1 to ${maxWaitTextLength} characters.`,
          ),
        );
      }
    }
    if (this.#waits.size >= maxWaits) {
      return Promise.reject(
        new MethodError(
          errorCode.terminalBusy,
          `The server already runs ${maxWaits} waits, its most.`,
        ),
      );
    }
    const kept = this.#kept.get(terminal);
    const offset = () => this.#kept.get(terminal)?.end ?? kept?.end ?? 0;
    return new Promise<WaitOutcome>((resolve, reject) => {
      const timer = this.#clock.setTimeout(() => wait.finish("timed_out"), timeoutMs);
      const release = () => {
        this.#waits.delete(wait);
        this.#clock.clearTimeout(timer);
        this.#clock.clearTimeout(wait.quietTimer);
        signal?.removeEventListener("abort", abort);
      };
      const abort = () => {
        release();
        reject(signal?.reason);
      };
      const wait: Wait = {
        terminal,
        condition,
        finish: (kind) => {
          release();
          resolve({ kind, offset: offset() });
        },
      };
      this.#waits.add(wait);
      signal?.addEventListener("abort", abort);
      if (state === "lost" || (condition.kind === "exit" && state === "exited"))
        return wait.finish(state);
      if (condition.kind === "output" && (kept?.end ?? 0) > condition.after) {
        return wait.finish("output");
      }
      if (condition.kind === "quiet") this.#quiet(wait);
      if (condition.kind === "text") {
        wait.stripper = kept?.before.fork() ?? new ControlStripper();
        wait.tail = "";
        if (kept !== undefined) {
          let at = kept.start;
          for (const chunk of kept.chunks.slice(kept.head)) {
            const from = Math.max(0, condition.after - at);
            if (from > 0) wait.stripper.skip(chunk.subarray(0, from));
            at += chunk.length;
            if (from < chunk.length && this.#match(wait, chunk.subarray(from))) return;
          }
        }
      }
    });
  }

  output(terminal: string, data: Uint8Array): void {
    const kept = this.#kept.get(terminal);
    if (kept === undefined) return;
    kept.chunks.push(data);
    kept.bytes += data.length;
    kept.end += data.length;
    while (kept.bytes > keptOutputBytes) {
      const first = kept.chunks[kept.head]!;
      const drop = Math.min(first.length, kept.bytes - keptOutputBytes);
      kept.before.skip(first.subarray(0, drop));
      if (drop === first.length) kept.head++;
      else kept.chunks[kept.head] = first.subarray(drop);
      kept.bytes -= drop;
      kept.start += drop;
    }
    if (kept.head > kept.chunks.length / 2) {
      kept.chunks = kept.chunks.slice(kept.head);
      kept.head = 0;
    }
    for (const wait of this.#waits) {
      if (wait.terminal !== terminal) continue;
      const { condition } = wait;
      if (condition.kind === "output") wait.finish("output");
      else if (condition.kind === "quiet") this.#quiet(wait);
      else if (condition.kind === "text") this.#match(wait, data);
    }
  }

  /** The shell exited, the terminal was lost, or it was closed and is forgotten. */
  ended(terminal: string, kind: "exited" | "lost" | "closed"): void {
    for (const wait of this.#waits) {
      if (wait.terminal !== terminal) continue;
      if (kind !== "exited" || wait.condition.kind === "exit") wait.finish(kind);
    }
    if (kind === "closed") this.#kept.delete(terminal);
  }

  #quiet(wait: Wait): void {
    if (wait.condition.kind !== "quiet") return;
    this.#clock.clearTimeout(wait.quietTimer);
    wait.quietTimer = this.#clock.setTimeout(() => wait.finish("quiet"), wait.condition.quietMs);
  }

  #match(wait: Wait, data: Uint8Array): boolean {
    if (wait.condition.kind !== "text" || wait.stripper === undefined) return false;
    const { text } = wait.condition;
    const seen = (wait.tail ?? "") + wait.stripper.push(data);
    if (seen.includes(text)) {
      wait.finish("text");
      return true;
    }
    wait.tail = seen.slice(Math.max(0, seen.length - text.length + 1));
    return false;
  }
}
