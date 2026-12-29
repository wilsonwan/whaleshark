import { hash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import type { UsageRows } from "./native-log.ts";

export interface ExpiryPages {
  append(part: number, bits: Uint8Array): boolean;
  some(count: number, test: (bits: Uint8Array) => boolean): boolean;
}

const pageBytes = 64 * 1024;
const memoryPages = 16;

interface SavedExpiry {
  bits: string;
  count: number;
  pages: number;
}

function matches(bits: Uint8Array, digest: Buffer) {
  for (let i = 0; i < digest.length; i += 4) {
    const bit = digest.readUInt32LE(i) % (bits.length * 8);
    if (!(bits[bit >>> 3]! & (1 << (bit & 7)))) return false;
  }
  return true;
}

export class ExpiredRequests {
  #bits: Buffer[] = [];
  #count = 0;
  #store?: ExpiryPages;
  pages = 0;

  constructor(store?: ExpiryPages, saved?: SavedExpiry) {
    this.#store = store;
    if (!saved) return;
    this.#bits = [Buffer.from(saved.bits, "base64")];
    this.#count = saved.count;
    this.pages = saved.pages;
  }

  *pending() {
    while (this.#bits.length > 1) yield { part: this.pages++, bits: this.#bits.shift()! };
  }

  save(): SavedExpiry | undefined {
    const bits = this.#bits.at(-1);
    if (bits) return { bits: bits.toString("base64"), count: this.#count, pages: this.pages };
  }

  add(key: string) {
    let bits = this.#bits.at(-1);
    if (!bits || this.#count >= bits.length / 8) {
      if (bits && this.#store?.append(this.pages, bits)) {
        this.pages++;
        this.#bits.pop();
      }
      if (!bits || this.#bits.length < memoryPages) {
        bits = Buffer.alloc(bits ? Math.min(pageBytes, bits.length * 4) : 256);
        this.#bits.push(bits);
        this.#count = 0;
      } else {
        const first = this.#bits.findIndex((page) => page.length === pageBytes);
        bits = this.#bits[first + (this.#count % (memoryPages - first))]!;
      }
    }
    this.#count++;
    const digest = hash("sha256", key, "buffer");
    for (let i = 0; i < digest.length; i += 4) {
      const bit = digest.readUInt32LE(i) % (bits.length * 8);
      bits[bit >>> 3] = bits[bit >>> 3]! | (1 << (bit & 7));
    }
  }

  /** A match may need a fresh read to recover the first position of a corrected request. */
  async overlaps(rows: UsageRows, signal: AbortSignal) {
    if (!this.#bits.length || !rows.size) return false;
    const keys: Buffer[] = [];
    const stored = () =>
      keys.length > 0 &&
      (this.#store?.some(this.pages, (bits) => keys.some((key) => matches(bits, key))) ?? true);
    let checked = 0;
    for (const [key, row] of rows) {
      if (!row) continue;
      const digest = hash("sha256", key, "buffer");
      if (this.#bits.some((bits) => matches(bits, digest))) return true;
      if (this.pages) keys.push(digest);
      if (++checked % 4096 === 0) {
        if (stored()) return true;
        keys.length = 0;
        await setImmediate();
        signal.throwIfAborted();
      }
    }
    return stored();
  }
}
