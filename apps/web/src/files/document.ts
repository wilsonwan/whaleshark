import type { Failure } from "../sessions";
import { TextPieces } from "./pieces";
import type { FilesReadResult, SearchLine } from "./source";

const mebibyte = 1024 * 1024;
/** How much of a file is read by itself, and how much of it is copied, quoted, coloured and drawn. */
const limit = 8 * mebibyte;
/** How much of one file the app holds when all of it is asked for. */
const maxHeldBytes = 128 * mebibyte;
const maxHeldLines = 3_000_000;
/** How much of a line is drawn in a file above `limit`. */
const maxDrawnCharacters = 10_000;
export const lineHeight = 20;

export function fileSize(bytes: number) {
  if (bytes < 1024) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  const unit = bytes < 1024 ** 2 ? 1024 : 1024 ** 2;
  return `${Number((bytes / unit).toFixed(1))} ${unit === 1024 ? "KB" : "MB"}`;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf8", { ignoreBOM: true });

/** The whole characters of a text that fit in some bytes. */
function fitting(text: string, room: number) {
  const data = encoder.encode(text);
  let bytes = Math.min(data.length, Math.max(0, room));
  while (bytes > 0 && bytes < data.length && (data[bytes]! & 0xc0) === 0x80) bytes--;
  return { text: decoder.decode(data.subarray(0, bytes)), bytes };
}

/**
 * How it is with what comes after the beginning of a large file. "full" is when no more fits in the
 * app.
 */
export type Rest = "untouched" | "loading" | "stopped" | "failed" | "loaded" | "full" | "not-text";

export class OpenFile {
  readonly path: string;
  readonly linkedItem?: string;
  version?: string;
  size = 0;
  /** Where the next page of the beginning starts, or null when the beginning is here. */
  next: number | null = 0;
  kind: "text" | "binary" | "not-utf8" = "text";
  /** Whether `text` is only the beginning of the file. It stays so when the rest is loaded. */
  truncated = false;
  changed = false;
  failure?: Failure;
  pending = 0;
  get loading() {
    return this.pending > 0;
  }
  /** The position in the height of all lines. */
  scroll = 0;
  /** Where the box was scrolled to when it showed `scroll`. */
  placed?: { scroll: number; top: number };
  left = 0;
  hit?: SearchLine;
  /** The line that a link points at. */
  pointed?: number;
  /** The line to show once it is here. Infinity is the last one. */
  destination?: number;
  /** The wanted line that is in the rest of the file. */
  awaited?: number;
  beyond = false;
  crlf = false;
  rest: Rest = "untouched";
  /** How many bytes of the file are here. */
  held = 0;
  /** Whether the loading shows the wanted line, because the person has not moved since. */
  follows = false;
  #pieces = new TextPieces();
  #beginning?: { length: number; held: number; crlf: boolean };
  #joined = { length: 0, text: "" };

  constructor(path: string, hit?: SearchLine, destination = hit?.line, linkedItem?: string) {
    this.linkedItem = linkedItem;
    this.path = path;
    this.hit = hit;
    this.destination = destination;
  }
  raw?: boolean;
  get fitsInMemory() {
    return this.size <= limit;
  }
  /** The text of the beginning. */
  get text() {
    const length = this.#beginning?.length ?? this.#pieces.length;
    if (this.#joined.length !== length)
      this.#joined = { length, text: this.#pieces.slice(0, length) };
    return this.#joined.text;
  }
  get marked() {
    return this.hit?.line ?? this.pointed;
  }
  get lines() {
    return this.#pieces.breaks + Number(!this.#pieces.endsWithBreak);
  }
  get large() {
    return this.size > mebibyte || this.lines > 20000;
  }
  /** How many bytes are here once everything is loaded that fits. */
  get reach() {
    return Math.min(this.size, maxHeldBytes);
  }
  /** How much is read by itself. */
  get beginning() {
    return Math.min(this.size, limit);
  }
  /** Whether there is a rest that can still be loaded. */
  get canLoad() {
    return (
      !this.fitsInMemory &&
      this.kind === "text" &&
      this.version !== undefined &&
      !this.changed &&
      (this.rest === "untouched" || this.rest === "stopped" || this.rest === "failed")
    );
  }
  /** Where a line starts and ends, without its line feed. */
  #bounds(number: number) {
    const from = this.#pieces.start(number - 1);
    const isEnded = number <= this.#pieces.breaks;
    return {
      from,
      to: isEnded ? this.#pieces.start(number) - 1 : this.#pieces.length,
      isEnded,
    };
  }
  #at(position: number) {
    return this.#pieces.slice(position, position + 1);
  }
  match(number: number) {
    const hit = this.hit;
    if (!hit || hit.line !== number || hit.cut === "start" || hit.cut === "both" || this.changed)
      return;
    const { from, to, isEnded } = this.#bounds(number);
    const raw = this.#pieces.slice(from, Math.min(to, from + hit.text.length + 2));
    const bom = number === 1 && raw.startsWith("\uFEFF") ? 1 : 0;
    const text = raw.endsWith("\r") && isEnded ? raw.slice(0, -1) : raw;
    if (
      hit.column < bom ||
      !(hit.cut === "end" ? text.startsWith(hit.text) : text === hit.text || raw === hit.text)
    )
      return;
    return { ...hit, column: hit.column - bom };
  }
  visibleLine(number: number) {
    const line = this.#bounds(number);
    let { from, to } = line;
    if (number === 1 && this.#at(from) === "\uFEFF") from++;
    if (line.isEnded && to > from && this.#at(to - 1) === "\r") to--;
    if (this.fitsInMemory || to - from <= maxDrawnCharacters) return this.#pieces.slice(from, to);
    let drawn = this.#pieces.slice(from, from + maxDrawnCharacters);
    if (/[\uD800-\uDBFF]$/.test(drawn)) drawn = drawn.slice(0, -1);
    const more = to - from - drawn.length;
    return `${drawn}… ${more.toLocaleString("en-GB")} more characters`;
  }
  append(page: FilesReadResult) {
    this.failure = undefined;
    if (this.rest === "failed") this.rest = "stopped";
    if (this.version !== undefined && page.version !== this.version) {
      this.#change();
      return;
    }
    if (page.content.kind === "unchanged") return;
    this.version = page.version;
    this.size = page.size;
    this.kind = page.content.kind;
    this.next = page.next;
    if (page.content.kind !== "text") {
      this.#pieces = new TextPieces();
      this.destination = undefined;
      this.next = null;
      this.rest = "untouched";
      return;
    }
    const end = page.next ?? page.size;
    let { text } = page.content;
    this.held = end;
    if (end > limit) {
      const part = fitting(text, limit - page.start);
      text = part.text;
      this.held = page.start + part.bytes;
    }
    if (end >= limit && page.size > limit) {
      this.next = null;
      this.truncated = true;
    }
    this.#append(text);
    if (this.truncated && this.#pieces.breaks >= maxHeldLines) this.rest = "full";
    this.#locate();
  }

  /** Adds the page that starts where the text ends, beyond the beginning of a large file. */
  extend(page: FilesReadResult) {
    if (page.version !== this.version) return this.#change();
    if (page.content.kind === "unchanged" || page.start !== this.held) {
      this.failure = { message: "The server sent another part." };
      this.rest = "failed";
      return;
    }
    if (page.content.kind !== "text") {
      this.rest = "not-text";
      this.#arrive();
      return;
    }
    this.#beginning ??= { length: this.#pieces.length, held: this.held, crlf: this.crlf };
    const end = page.next ?? page.size;
    let { text } = page.content;
    let bytes = end - page.start;
    if (end > maxHeldBytes) ({ text, bytes } = fitting(text, maxHeldBytes - page.start));
    const added = this.#append(text, maxHeldLines);
    if (added < text.length) bytes = encoder.encode(text.slice(0, added)).length;
    this.held = page.start + bytes;
    const isFull = end >= maxHeldBytes || this.#pieces.breaks >= maxHeldLines;
    if (this.held === end && page.next === null) this.rest = "loaded";
    else if (isFull) this.rest = "full";
    else if (!added) {
      this.failure = { message: "The server sent an empty part." };
      this.rest = "failed";
    }
    this.#arrive();
  }

  /** Ends the loading. What is here stays. */
  stop() {
    if (this.rest !== "loading" && this.rest !== "failed") return;
    if (this.rest === "failed") this.failure = undefined;
    this.rest = "stopped";
  }

  /** Lets go of everything beyond the beginning of a large file. */
  release() {
    if (!this.#beginning) return;
    const { length, held, crlf } = this.#beginning;
    this.#pieces.cut(length);
    this.held = held;
    this.crlf = crlf;
    this.#beginning = undefined;
    this.rest = "untouched";
    this.failure = undefined;
    this.beyond = false;
    if (this.scroll >= this.lines * lineHeight) this.scroll = this.left = 0;
    this.awaited = this.marked !== undefined && this.marked > this.lines ? this.marked : undefined;
  }

  navigate(to: SearchLine | number) {
    const line = typeof to === "number" ? to : to.line;
    this.hit = typeof to === "number" ? undefined : to;
    this.raw = true;
    this.pointed = line;
    this.destination = line;
    this.awaited = undefined;
    this.beyond = false;
    this.follows = true;
    this.left = 0;
    this.#locate();
  }

  /** Moves the person to a line that is here, or to the last one for Infinity, and lets them stay. */
  goTo(line: number) {
    this.destination = undefined;
    this.follows = false;
    this.#show(line);
  }

  #show(line: number) {
    this.left = 0;
    this.scroll = (Math.min(line, this.lines) - 1) * lineHeight;
  }

  #change() {
    this.changed = true;
    this.stop();
  }

  #append(text: string, mostLines?: number) {
    this.crlf ||=
      text.includes("\r\n") ||
      (text.startsWith("\n") && this.#at(this.#pieces.length - 1) === "\r");
    return this.#pieces.append(text, mostLines);
  }

  #locate() {
    const line = this.destination;
    if (line === undefined || (line > this.#pieces.breaks && this.next !== null)) return;
    this.destination = undefined;
    const stays = this.rest === "loading" && !this.follows;
    if (line === Infinity || line <= this.lines) {
      if (!stays) this.#show(line);
      return;
    }
    if (this.marked !== undefined) {
      const canCome =
        this.truncated &&
        this.rest !== "loaded" &&
        this.rest !== "full" &&
        this.rest !== "not-text";
      if (canCome) this.awaited = line;
      else this.beyond = !this.hit || (this.truncated && this.rest !== "loaded");
    }
    if (stays) return;
    if (this.hit) this.scroll = 0;
    else this.#show(line);
  }

  /** Shows the awaited line if it is here now, or says that it will not come. */
  #arrive() {
    const line = this.awaited;
    if (line === undefined) return;
    if (line <= this.#pieces.breaks || (this.rest === "loaded" && line <= this.lines)) {
      this.awaited = undefined;
      if (this.follows) this.#show(line);
    } else if (this.rest === "full" || this.rest === "not-text" || this.rest === "loaded") {
      this.awaited = undefined;
      this.beyond = !this.hit || this.rest !== "loaded";
    }
  }
}
