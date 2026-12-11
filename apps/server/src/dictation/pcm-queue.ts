import { maxAudioChunkSamples } from "@whaleshark/protocol";

/**
 * Samples waiting to be read, oldest first. They are held in blocks of one chunk's largest size,
 * so the number of objects held is bounded by the samples held divided by that size, however
 * small the chunks that were appended.
 */
export class PcmQueue {
  #blocks: Int16Array[] = [];
  /** Where the first block's unread samples begin. */
  #read = 0;
  /** How many samples of the last block are written. */
  #written = 0;
  #length = 0;

  /** The samples held. */
  get length(): number {
    return this.#length;
  }

  append(samples: Int16Array): void {
    let from = 0;
    while (from < samples.length) {
      if (this.#blocks.length === 0 || this.#written === maxAudioChunkSamples) {
        this.#blocks.push(new Int16Array(maxAudioChunkSamples));
        this.#written = 0;
      }
      const count = Math.min(samples.length - from, maxAudioChunkSamples - this.#written);
      (this.#blocks.at(-1) as Int16Array).set(samples.subarray(from, from + count), this.#written);
      this.#written += count;
      from += count;
    }
    this.#length += samples.length;
  }

  /** Removes and returns the oldest `count` samples, or all there are when there are fewer. */
  take(count: number): Int16Array {
    const taken = new Int16Array(Math.min(count, this.#length));
    let at = 0;
    while (at < taken.length) {
      const block = this.#blocks[0] as Int16Array;
      const end = this.#blocks.length === 1 ? this.#written : block.length;
      const size = Math.min(taken.length - at, end - this.#read);
      taken.set(block.subarray(this.#read, this.#read + size), at);
      at += size;
      this.#read += size;
      if (this.#read === end) {
        this.#blocks.shift();
        this.#read = 0;
        if (this.#blocks.length === 0) this.#written = 0;
      }
    }
    this.#length -= taken.length;
    return taken;
  }

  clear(): void {
    this.#blocks = [];
    this.#read = 0;
    this.#written = 0;
    this.#length = 0;
  }
}
