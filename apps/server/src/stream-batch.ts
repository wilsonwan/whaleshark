import { maxUncutEntryBytes } from "./raw-log.ts";

/**
 * Stream messages written to the raw log together, as one entry that is a JSON array, which the raw
 * log keeps whole. A line of JSON holds no control character, so it counts 3 bytes for each of its
 * UTF-16 code units at most.
 */
export class StreamBatch {
  #write: (text: string) => void;
  #lines: string[] = [];
  #bytes = 2;

  constructor(write: (text: string) => void) {
    this.#write = write;
  }

  /** Adds a line, or returns false when it would not fit an entry alone. */
  add(line: string): boolean {
    const bytes = line.length * 3 + 1;
    if (2 + bytes > maxUncutEntryBytes) return false;
    if (this.#bytes + bytes > maxUncutEntryBytes) this.flush();
    this.#lines.push(line);
    this.#bytes += bytes;
    return true;
  }

  flush(): void {
    if (this.#lines.length === 0) return;
    const text = `[${this.#lines.join(",")}]`;
    this.#lines = [];
    this.#bytes = 2;
    this.#write(text);
  }
}
