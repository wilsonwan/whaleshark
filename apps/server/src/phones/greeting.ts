/** Sent by `attach` before the client's own bytes, to name the phone whose key it ran with. */
const prefix = Buffer.from("WHALESHARK-PHONE 1 ");
const length = prefix.length + 33;

export const phoneIdPattern = /^[0-9a-f]{32}$/;

export function phoneGreeting(id: string): string {
  return `${prefix.toString()}${id}\n`;
}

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
