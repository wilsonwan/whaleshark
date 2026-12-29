const linesPerChunk = 1 << 16;

/** Text that grows page by page. Adding a page costs the same however much is there already. */
export class TextPieces {
  readonly #parts: string[] = [];
  /** Where each part ends, in characters from the start of the text. */
  readonly #ends: number[] = [];
  readonly #chunks: Uint32Array[] = [];
  #breaks = 0;
  #length = 0;

  get length() {
    return this.#length;
  }
  /** How many line feeds there are. */
  get breaks() {
    return this.#breaks;
  }
  get endsWithBreak() {
    return this.#parts.at(-1)?.endsWith("\n") ?? false;
  }
  /** Where a line starts, counted from 0. The line after the last line feed counts too. */
  start(line: number) {
    if (!line) return 0;
    const at = line - 1;
    return this.#chunks[Math.floor(at / linesPerChunk)]![at % linesPerChunk]!;
  }
  /** Adds the text up to the line feed that makes it `mostBreaks`. Returns how much it added. */
  append(text: string, mostBreaks = Infinity) {
    let added = text.length;
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) {
      const place = this.#breaks % linesPerChunk;
      if (!place) this.#chunks.push(new Uint32Array(linesPerChunk));
      this.#chunks.at(-1)![place] = this.#length + at + 1;
      if (++this.#breaks >= mostBreaks) {
        added = at + 1;
        break;
      }
    }
    if (added) {
      this.#length += added;
      this.#parts.push(added === text.length ? text : text.slice(0, added));
      this.#ends.push(this.#length);
    }
    return added;
  }
  slice(from: number, to: number) {
    let low = 0;
    let high = this.#ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.#ends[middle]! <= from) low = middle + 1;
      else high = middle;
    }
    let text = "";
    for (let part = low; part < this.#parts.length; part++) {
      const begin = part ? this.#ends[part - 1]! : 0;
      if (begin >= to) break;
      text += this.#parts[part]!.slice(Math.max(0, from - begin), to - begin);
    }
    return text;
  }
  /** Takes away what was added after the first `length` characters, which end a part. */
  cut(length: number) {
    while (this.#length > length) {
      this.#parts.pop();
      this.#ends.pop();
      this.#length = this.#ends.at(-1) ?? 0;
    }
    while (this.#breaks && this.start(this.#breaks) > length) {
      this.#breaks--;
      if (this.#breaks % linesPerChunk === 0) this.#chunks.pop();
    }
  }
}
