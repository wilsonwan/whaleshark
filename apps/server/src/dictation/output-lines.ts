import type { SessionClock } from "../timeline.ts";

/** The longest line, in UTF-16 code units, the reader gives. The rest of a longer line is dropped. */
export const maxOutputLine = 2000;
export const maxLinesPerWindow = 20;
export const logWindowMs = 60_000;

/**
 * Splits text into lines at line feeds, holding at most `maxOutputLine` code units of the line
 * being read.
 */
export class LineReader {
  #onLine: (line: string, cut: boolean) => void;
  #line = "";
  #cut = false;

  constructor(onLine: (line: string, cut: boolean) => void) {
    this.#onLine = onLine;
  }

  push(text: string): void {
    let start = 0;
    for (;;) {
      const end = text.indexOf("\n", start);
      if (end === -1) {
        this.#append(text.slice(start));
        return;
      }
      this.#append(text.slice(start, end));
      this.#give();
      start = end + 1;
    }
  }

  /** Gives the last line, when the text did not end with a line feed. */
  end(): void {
    if (this.#line !== "" || this.#cut) this.#give();
  }

  #append(piece: string): void {
    const room = maxOutputLine - this.#line.length;
    if (piece.length > room) this.#cut = true;
    this.#line += piece.slice(0, room);
  }

  #give(): void {
    const line = this.#line;
    const cut = this.#cut;
    this.#line = "";
    this.#cut = false;
    this.#onLine(line, cut);
  }
}

/**
 * Lets `maxLinesPerWindow` lines through in each window of a minute, which starts with its first
 * line, and calls `leftOut` with the count of the lines it left out when the window ends or `end`
 * is called.
 */
export class LineRateLimiter {
  #clock: SessionClock;
  #emit: (line: string) => void;
  #leftOut: (count: number) => void;
  #windowStart: number | undefined;
  #passed = 0;
  #dropped = 0;
  #timer: unknown;

  constructor(clock: SessionClock, emit: (line: string) => void, leftOut: (count: number) => void) {
    this.#clock = clock;
    this.#emit = emit;
    this.#leftOut = leftOut;
  }

  line(text: string): void {
    const now = this.#clock.now();
    if (this.#windowStart !== undefined && now - this.#windowStart >= logWindowMs) this.end();
    this.#windowStart ??= now;
    if (this.#passed < maxLinesPerWindow) {
      this.#passed++;
      this.#emit(text);
      return;
    }
    this.#dropped++;
    this.#timer ??= this.#clock.setTimeout(() => this.end(), this.#windowStart + logWindowMs - now);
  }

  end(): void {
    if (this.#timer !== undefined) this.#clock.clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#dropped > 0) this.#leftOut(this.#dropped);
    this.#windowStart = undefined;
    this.#passed = 0;
    this.#dropped = 0;
  }
}
