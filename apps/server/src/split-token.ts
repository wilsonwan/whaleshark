export type TokenTail = { length: number; escape: string };

/** A shorter start of a token is shown, as ordinary text matches it by chance. */
export const shortestHiddenStart = 8;

const longestEscape = "\\\\u0061".length;

export const decodeEscapes = (text: string) =>
  text.replace(/\\{1,2}u00([0-9a-f]{2})/giu, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  );

function splitEscape(piece: string) {
  const escape = /\\{1,2}(?:u(?:0(?:0[0-9a-f]?)?)?)?$/iu.exec(piece)?.[0] ?? "";
  return { text: decodeEscapes(piece.slice(0, piece.length - escape.length)), escape };
}

class Tails {
  readonly #byKey = new Map<string, TokenTail>();

  add(length: number, escape: string) {
    if (length || escape) this.#byKey.set(length + escape, { length, escape });
  }

  all() {
    return [...this.#byKey.values()];
  }
}

/** Finds a token, plain or JSON-escaped, that is split over pieces of text shown one by one. */
export class SplitToken {
  readonly #token: string;
  readonly #runs: string[];

  constructor(token: string) {
    this.#token = token;
    this.#runs = Array.from({ length: token.length - shortestHiddenStart + 1 }, (_, at) =>
      token.slice(at, at + shortestHiddenStart),
    );
  }

  /**
   * Continues the ends of earlier pieces, and nothing that starts in this one. `hide` tells that
   * the piece brings such an end to `shortestHiddenStart` characters or more.
   */
  follow(piece: string, earlier: readonly TokenTail[]) {
    if (!piece) return { tails: [...earlier], hide: false };
    const tails = new Tails();
    const reach = this.#token.length * longestEscape;
    let hide = false;
    for (const tail of earlier) {
      const { text, escape } = splitEscape(tail.escape + piece.slice(0, reach));
      const rest = this.#token.slice(tail.length);
      if (text.startsWith(rest)) hide = true;
      else if (piece.length <= reach && rest.startsWith(text)) {
        const length = tail.length + text.length;
        tails.add(length, escape);
        hide ||= length >= shortestHiddenStart;
      }
    }
    return { tails: tails.all(), hide };
  }

  /** As `follow`, and also hides a piece that holds any `shortestHiddenStart` characters in a row. */
  read(piece: string, earlier: readonly TokenTail[]) {
    const followed = this.follow(piece, earlier);
    const { text, escape } = splitEscape(piece);
    const tails = new Tails();
    for (const tail of followed.tails) tails.add(tail.length, tail.escape);
    tails.add(0, escape);
    for (let length = Math.min(text.length, this.#token.length - 1); length > 0; length--)
      if (text.endsWith(this.#token.slice(0, length))) tails.add(length, escape);
    return {
      tails: tails.all(),
      hide: followed.hide || this.#runs.some((run) => text.includes(run)),
    };
  }
}
