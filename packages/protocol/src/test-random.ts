/**
 * A seeded random generator for the tests (mulberry32). A failing case prints its seed, and
 * passing that seed back here reproduces it.
 */
export class Random {
  readonly seed: number;
  #state: number;

  constructor(seed: number) {
    this.seed = seed >>> 0;
    this.#state = this.seed;
  }

  /** A number in [0, 1). */
  next(): number {
    this.#state = (this.#state + 0x6d2b79f5) >>> 0;
    let t = this.#state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** An integer in [min, max]. */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  bytes(length: number): Uint8Array {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i++) bytes[i] = this.int(0, 255);
    return bytes;
  }

  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)]!;
  }

  /** Cuts bytes into pieces of random sizes, some of them empty. */
  split(bytes: Uint8Array, maxPiece = 64): Uint8Array[] {
    const pieces: Uint8Array[] = [];
    let offset = 0;
    while (offset < bytes.length) {
      const size = this.int(0, maxPiece);
      pieces.push(bytes.subarray(offset, offset + size));
      offset += size;
    }
    return pieces;
  }
}

/** Runs a check for each of `count` seeds, and names the seed of the first failure. */
export function forEachSeed(count: number, base: number, check: (random: Random) => void): void {
  for (let i = 0; i < count; i++) {
    const random = new Random(base + i);
    try {
      check(random);
    } catch (error) {
      throw new Error(`Failed with seed ${random.seed}: ${String(error)}`, { cause: error });
    }
  }
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}
