/**
 * Splits text into lines at line feeds. A line longer than `max`, in code units unless `measure`
 * says otherwise, is left out whole, and `onOverflow` is called once for it, so that what it holds
 * stays bounded.
 */
export class LineSplitter {
  #max: number;
  #onLine: (line: string) => void;
  #onOverflow: () => void;
  #measure: (piece: string) => number;
  #pieces: string[] = [];
  #length = 0;
  #skipping = false;

  constructor(
    max: number,
    onLine: (line: string) => void,
    onOverflow: () => void,
    measure = (piece: string) => piece.length,
  ) {
    this.#measure = measure;
    this.#max = max;
    this.#onLine = onLine;
    this.#onOverflow = onOverflow;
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
      if (this.#skipping) this.#skipping = false;
      else this.#onLine(this.#take());
      start = end + 1;
    }
  }

  /** Gives the last line, if the text did not end with a line feed. */
  end(): void {
    if (!this.#skipping && this.#length > 0) this.#onLine(this.#take());
    this.#skipping = false;
  }

  #append(piece: string): void {
    if (this.#skipping || piece === "") return;
    const length = this.#measure(piece);
    if (this.#length + length > this.#max) {
      this.#take();
      this.#skipping = true;
      this.#onOverflow();
      return;
    }
    this.#pieces.push(piece);
    this.#length += length;
  }

  #take(): string {
    const line = this.#pieces.join("");
    this.#pieces = [];
    this.#length = 0;
    return line;
  }
}
