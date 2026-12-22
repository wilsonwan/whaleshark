import { phoneGreetingPrefix, phoneIdPattern } from "../attach.ts";

const prefix = Buffer.from(phoneGreetingPrefix);
const length = prefix.length + 33;

/** Takes the greeting off the front of a connection's bytes. */
export class GreetingReader {
  #held: Buffer = Buffer.alloc(0);

  /** Undefined while the greeting may still be incomplete. */
  push(chunk: Buffer): { phone?: string; rest: Buffer } | undefined {
    this.#held = Buffer.concat([this.#held, chunk]);
    const start = Math.min(this.#held.length, prefix.length);
    if (!this.#held.subarray(0, start).equals(prefix.subarray(0, start)))
      return { rest: this.#held };
    if (this.#held.length < length) return undefined;
    const phone = this.#held.toString("latin1", prefix.length, length - 1);
    if (this.#held[length - 1] !== 0x0a || !phoneIdPattern.test(phone)) return { rest: this.#held };
    return { phone, rest: this.#held.subarray(length) };
  }
}
