import type { Failure } from "../sessions";
import type { FilesReadResult, SearchLine } from "./source";

const limit = 8 * 1024 * 1024;
export const lineHeight = 20;

export function fileSize(bytes: number) {
  if (bytes < 1024) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  const unit = bytes < 1024 ** 2 ? 1024 : 1024 ** 2;
  return `${Number((bytes / unit).toFixed(1))} ${unit === 1024 ? "KB" : "MB"}`;
}

export class OpenFile {
  readonly path: string;
  version?: string;
  size = 0;
  next: number | null = 0;
  kind: "text" | "binary" | "not-utf8" = "text";
  truncated = false;
  changed = false;
  failure?: Failure;
  pending = 0;
  get loading() {
    return this.pending > 0;
  }
  showSource: boolean;
  scroll = 0;
  left = 0;
  hit?: SearchLine;
  /** The line that a link points at. */
  pointed?: number;
  destination?: number;
  beyond = false;
  crlf = false;
  #text = "";
  #starts = new Uint32Array([0]);

  constructor(path: string, hit?: SearchLine, destination = hit?.line) {
    this.path = path;
    this.hit = hit;
    this.showSource = hit !== undefined;
    this.destination = destination;
  }
  get markdown() {
    if (
      this.kind !== "text" ||
      this.next !== null ||
      this.truncated ||
      !/\.(md|markdown|mdown|mkd)$/i.test(this.path)
    )
      return null;
    return this.#text.replace(/^\uFEFF/, "");
  }
  get marked() {
    return this.hit?.line ?? this.pointed;
  }
  get lines() {
    return this.#starts.length - Number(this.#text.endsWith("\n"));
  }
  get large() {
    return this.size > 1024 * 1024 || this.lines > 20000;
  }
  #line(number: number) {
    const end = this.#starts[number];
    return this.#text.slice(this.#starts[number - 1], end === undefined ? undefined : end - 1);
  }
  match(number: number) {
    const hit = this.hit;
    if (!hit || hit.line !== number || hit.cut === "start" || hit.cut === "both" || this.changed)
      return;
    const raw = this.#line(number);
    const bom = number === 1 && raw.startsWith("\uFEFF") ? 1 : 0;
    const text = raw.endsWith("\r") && number < this.#starts.length ? raw.slice(0, -1) : raw;
    if (
      hit.column < bom ||
      !(hit.cut === "end" ? text.startsWith(hit.text) : text === hit.text || raw === hit.text)
    )
      return;
    return { ...hit, column: hit.column - bom };
  }
  visibleLine(number: number) {
    let text = this.#line(number);
    if (number === 1 && text.startsWith("\uFEFF")) text = text.slice(1);
    if (number < this.#starts.length && text.endsWith("\r")) text = text.slice(0, -1);
    return text;
  }
  append(page: FilesReadResult) {
    this.failure = undefined;
    if (this.version !== undefined && page.version !== this.version) {
      this.changed = true;
      return;
    }
    if (page.content.kind === "unchanged") return;
    this.version = page.version;
    this.size = page.size;
    this.kind = page.content.kind;
    this.next = page.next;
    if (page.content.kind !== "text") {
      this.#text = "";
      this.#starts = new Uint32Array([0]);
      this.destination = undefined;
      this.next = null;
      return;
    }
    let text = page.content.text;
    if ((page.next ?? page.size) > limit) {
      const data = new TextEncoder().encode(text);
      text = new TextDecoder("utf8", { ignoreBOM: true }).decode(
        data.subarray(0, limit - page.start),
        { stream: true },
      );
    }
    if ((page.next ?? page.size) >= limit && page.size > limit) {
      this.next = null;
      this.truncated = true;
    }
    this.crlf ||= text.includes("\r\n") || (this.#text.endsWith("\r") && text.startsWith("\n"));
    const base = this.#text.length;
    this.#text += text;
    let count = 0;
    for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) count++;
    if (count) {
      const starts = new Uint32Array(this.#starts.length + count);
      starts.set(this.#starts);
      let at = this.#starts.length;
      for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1))
        starts[at++] = base + i + 1;
      this.#starts = starts;
    }
    this.#locate();
  }

  navigate(to: SearchLine | number) {
    const line = typeof to === "number" ? to : to.line;
    this.hit = typeof to === "number" ? undefined : to;
    this.pointed = line;
    this.showSource = true;
    this.destination = line;
    this.beyond = false;
    this.left = 0;
    this.#locate();
  }

  #locate() {
    if (
      this.destination !== undefined &&
      (this.destination < this.#starts.length || this.next === null)
    ) {
      const beyond = this.destination > this.lines;
      this.beyond = beyond && this.truncated && !!this.hit;
      this.scroll =
        beyond && this.hit ? 0 : (Math.min(this.destination, this.lines) - 1) * lineHeight;
      this.destination = undefined;
    }
  }
}
