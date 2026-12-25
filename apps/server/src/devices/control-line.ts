import type { DeviceInput } from "@whaleshark/protocol";
import {
  askClipboard,
  controlMessage,
  readAnswers,
  renewMessage,
  setClipboard,
  typeMessage,
  wakeMessage,
} from "./scrcpy-control.ts";
import type { ScreenSize } from "./scrcpy-stream.ts";

/** Until an app has taken a text that is pasted. */
const takeMs = 1_000;
const answerMs = 2_000;
/** Shorter than the shortest time after which a device turns its screen off. */
const staysOnMs = 5_000;

/**
 * What is done on a device through scrcpy's control socket. It turns the screen on first. A text that a keyboard cannot type goes
 * through the clipboard of the device, which then gets back what was in it.
 */
export class ControlLine {
  readonly #write: (bytes: Uint8Array) => void;
  readonly #waiting = new Map<number, () => void>();
  #unread: Buffer = Buffer.alloc(0);
  /** What was in the clipboard before the first of the pastes. */
  #before: { text: string } | undefined;
  #timer: NodeJS.Timeout | undefined;
  #sequence = 0;
  #actedAt = -Infinity;

  constructor(write: (bytes: Uint8Array) => void) {
    this.#write = write;
  }

  receive(bytes: Buffer): void {
    const { answers, rest } = readAnswers(Buffer.concat([this.#unread, bytes]));
    this.#unread = rest;
    for (const answer of answers) {
      if (typeof answer === "number") this.#waiting.get(answer)?.();
      else if (this.#before) this.#before.text = answer;
    }
  }

  renew(): void {
    this.#write(renewMessage);
  }

  act(input: Exclude<DeviceInput, { type: "rotate" }>, size: ScreenSize): void {
    const now = performance.now();
    if (now - this.#actedAt > staysOnMs) this.#write(wakeMessage);
    this.#actedAt = now;
    if (input.type !== "text") return this.#write(controlMessage(input, size));
    const typed = typeMessage(input.text);
    if (typed) this.#write(typed);
    else void this.paste(input.text);
  }

  /** Resolves once the text is pasted, with false when the device does not say so. */
  paste(text: string): Promise<boolean> {
    if (!this.#before) {
      this.#before = { text: "" };
      this.#write(askClipboard);
    }
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#putBack(), takeMs);
    return this.#fill(text, true);
  }

  /** Resolves once the device has its clipboard back. */
  async close(): Promise<void> {
    if (!this.#before) return;
    clearTimeout(this.#timer);
    await new Promise((resolve) => setTimeout(resolve, takeMs));
    await this.#putBack();
  }

  async #putBack(): Promise<void> {
    const before = this.#before;
    this.#before = undefined;
    if (before) await this.#fill(before.text, false);
  }

  #fill(text: string, pastes: boolean): Promise<boolean> {
    const sequence = ++this.#sequence;
    return new Promise((resolve) => {
      const end = (isDone: boolean) => {
        clearTimeout(timer);
        this.#waiting.delete(sequence);
        resolve(isDone);
      };
      const timer = setTimeout(() => end(false), answerMs);
      this.#waiting.set(sequence, () => end(true));
      this.#write(setClipboard(text, sequence, pastes));
    });
  }
}
