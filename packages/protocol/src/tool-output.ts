const ESC = 0x1b;
const CSI = 0x9b;
const BEL = 0x07;
/** The 8-bit string terminator. */
const ST = 0x9c;
/** 8-bit codes that start a string: DCS, SOS, OSC, PM and APC. */
const stringStarts = new Set([0x90, 0x98, 0x9d, 0x9e, 0x9f]);

const startsEscape = (code: number) => code === ESC || code === CSI || stringStarts.has(code);

/** The index after a string that starts at `index`, ended by BEL, ST or ESC \. */
function skipString(text: string, start: number): number {
  let index = start;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code === BEL || code === ST) return index + 1;
    if (code === ESC && text[index + 1] === "\\") return index + 2;
    index++;
  }
  return index;
}

function skipEscape(text: string, start: number): number {
  let index = start;
  const at = (offset: number) => text.charCodeAt(offset);
  const final = () => {
    // Parameters and intermediates, then one final byte.
    while (index < text.length && at(index) >= 0x20 && at(index) <= 0x3f) index++;
    return index < text.length ? index + 1 : index;
  };
  if (at(index) === CSI) {
    index++;
    return final();
  }
  if (stringStarts.has(at(index))) return skipString(text, index + 1);
  index++;
  const next = text[index];
  if (next === undefined) return index;
  if (next === "[") {
    index++;
    return final();
  }
  if (next === "]" || next === "P" || next === "X" || next === "^" || next === "_") {
    return skipString(text, index + 1);
  }
  // Intermediates, then one final byte.
  while (index < text.length && at(index) >= 0x20 && at(index) <= 0x2f) index++;
  return index < text.length ? index + 1 : index;
}

const drawn = (code: number) =>
  code === 0x09 || (code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code < 0xa0));

let graphemes: Intl.Segmenter | undefined;

const shortPiece = 64;

class LineBuffer {
  private pieces: string[] = [];

  get empty() {
    return this.pieces.length === 0;
  }

  write(text: string) {
    this.pieces.push(text);
  }

  backspace() {
    const last = this.pieces.pop();
    if (last === undefined || last.length <= 1) return;
    if (last.length <= shortPiece && last.charCodeAt(last.length - 1) < 0x80) {
      this.pieces.push(last.slice(0, -1));
      return;
    }
    graphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
    const characters = Array.from(graphemes.segment(last), (part) => part.segment);
    characters.pop();
    for (const character of characters) this.pieces.push(character);
  }

  toString() {
    return this.pieces.join("");
  }
}

/**
  Output as plain lines. Terminal colour and cursor codes are removed. A backspace removes the
  character before it. A carriage return starts the line again, and a line keeps the last text
  written to it, as a progress bar means it. A final line break is dropped. It takes time in
  proportion to the length of the output.
*/
export function cleanOutput(raw: string): string {
  const lines: string[] = [];
  let segment = new LineBuffer();
  let overwritten: LineBuffer | null = null;
  const endLine = () => {
    lines.push((segment.empty && overwritten ? overwritten : segment).toString());
    segment = new LineBuffer();
    overwritten = null;
  };
  let run = -1;
  const flush = (end: number) => {
    if (run !== -1 && end > run) segment.write(raw.slice(run, end));
    run = -1;
  };
  let index = 0;
  while (index < raw.length) {
    const code = raw.charCodeAt(index);
    if (drawn(code)) {
      if (run === -1) run = index;
      index++;
      continue;
    }
    flush(index);
    if (startsEscape(code)) {
      index = skipEscape(raw, index);
      continue;
    }
    if (code === 0x0a) {
      endLine();
    } else if (code === 0x0d) {
      if (raw.charCodeAt(index + 1) !== 0x0a && !segment.empty) {
        overwritten = segment;
        segment = new LineBuffer();
      }
    } else if (code === 0x08) {
      segment.backspace();
    }
    index++;
  }
  flush(raw.length);
  const last = (segment.empty && overwritten ? overwritten : segment).toString();
  if (last || lines.length === 0) lines.push(last);
  return lines.join("\n");
}
