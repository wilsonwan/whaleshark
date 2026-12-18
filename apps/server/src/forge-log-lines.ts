import { StringDecoder } from "node:string_decoder";
import type { FileHandle } from "node:fs/promises";
import {
  maxForgeLogBytes,
  redactForgeTokens,
  type ForgeLogLine,
  type Result,
} from "@whaleshark/protocol";
import type { SessionClock } from "./timeline.ts";
import { logTimeout } from "./forge-log-stream.ts";
import { blocks, stride, type LogIndex } from "./forge-log-file.ts";

const controls = /(?!\t)\p{Cc}/gu;
const timestamp = /^\uFEFF?(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z)(?: |$)/;
function hasEscape(text: string) {
  return text.includes("\x1b") || /[\u0090\u0098\u009b\u009d-\u009f]/.test(text);
}

function display(line: number, value: string): ForgeLogLine {
  const leading = timestamp.exec(value);
  let time: number | null = null;
  if (leading) {
    const ms = Date.parse(leading[1]!);
    if (Number.isSafeInteger(ms) && ms >= 0) time = ms;
    value = value.slice(leading[0].length);
  }
  if (value.length <= 2000) return { line, time, text: value, cut: false };
  let end = 0;
  for (let i = 0; i < 2000 && end < value.length; i++)
    end += value.codePointAt(end)! > 0xffff ? 2 : 1;
  return { line, time, text: value.slice(0, end), cut: end < value.length };
}

class LongLine {
  #decoder = new StringDecoder("utf8");
  #text = "";
  #token = false;
  #state: "plain" | "escape" | "intermediate" | "csi" | "string" | "end" = "plain";

  #clean(value: string) {
    if (this.#state === "plain" && !hasEscape(value)) return value.replace(controls, "");
    let text = "";
    for (const c of value) {
      if (this.#state === "string" || this.#state === "end") {
        if (c === "\x07" || c === "\u009c" || (this.#state === "end" && c === "\\"))
          this.#state = "plain";
        else this.#state = c === "\x1b" ? "end" : "string";
      } else if (c === "\x1b") this.#state = "escape";
      else if (c === "\u009b" || (this.#state === "escape" && c === "[")) this.#state = "csi";
      else if (
        /[\u0090\u0098\u009d-\u009f]/.test(c) ||
        (this.#state === "escape" && "]PX^_".includes(c))
      )
        this.#state = "string";
      else if (this.#state === "csi") {
        if (c >= "@" && c <= "~") this.#state = "plain";
      } else if (this.#state !== "plain")
        this.#state = c >= " " && c <= "/" ? "intermediate" : "plain";
      else if (c === "\t" || !/\p{Cc}/u.test(c)) text += c;
    }
    return text;
  }

  append(bytes: Buffer, last = false) {
    if (this.#text.length > 4100) return;
    let part = this.#clean(last ? this.#decoder.end(bytes) : this.#decoder.write(bytes));
    if (this.#token) {
      part = part.replace(/^[\w.-]+/, "");
      if (!part) return;
    }
    const joined = this.#text + part;
    this.#token = /(?:gh[pousr]_|github_pat_)[\w.-]+$/i.test(joined);
    this.#text = redactForgeTokens(joined);
  }

  finish(line: number, bytes: Buffer) {
    this.append(bytes, true);
    return display(line, this.#text);
  }
}

export function cleanLogLine(line: number, bytes: Buffer) {
  const raw = bytes.toString();
  if (hasEscape(raw)) return new LongLine().finish(line, bytes);
  return display(line, redactForgeTokens(raw.replace(controls, "")));
}

async function visit(
  file: FileHandle,
  index: LogIndex,
  first: number,
  last: number,
  check: () => void,
  accept: (line: ForgeLogLine) => boolean,
) {
  if (first > last) return;
  const seek = Math.floor((first - 1) / stride);
  let line = seek * stride + 1;
  let pending: LongLine | undefined;
  for await (const chunk of blocks(file, index, index.offsets[seek]!, check)) {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      if (end === -1) {
        if (line >= first) (pending ??= new LongLine()).append(chunk.subarray(start));
        break;
      }
      if (line >= first) {
        const bytes = chunk.subarray(start, end);
        if (!accept(pending ? pending.finish(line, bytes) : cleanLogLine(line, bytes))) return;
        pending = undefined;
      }
      if (++line > last) return;
      start = end + 1;
    }
  }
  if (pending) accept(pending.finish(line, Buffer.alloc(0)));
}

export async function logRange(
  file: FileHandle,
  index: LogIndex,
  from: number,
  count: number,
  check: () => void,
): Promise<Result<"forge.log">> {
  const { total, dropped } = index;
  const first = from < 0 ? Math.max(1, total + from + 1) : from;
  const last = Math.min(total, first + count - 1);
  const suffix = from < 0 && last === total;
  const lines: ForgeLogLine[] = [];
  const page = { lines, total, dropped, complete: dropped === 0, more: false };
  let bytes = Buffer.byteLength(JSON.stringify(page));
  const sizes: number[] = [];
  await visit(file, index, first, last, check, (entry) => {
    const length = Buffer.byteLength(JSON.stringify(entry));
    const next = bytes + length + Number(lines.length > 0);
    if (!suffix && next - Number(entry.line < total) > maxForgeLogBytes) return false;
    bytes = next;
    sizes.push(length);
    lines.push(entry);
    while (suffix && bytes > maxForgeLogBytes) {
      lines.shift();
      bytes -= sizes.shift()! + 1;
    }
    return true;
  });
  page.more = (lines.at(-1)?.line ?? total) < total;
  return page;
}

export async function logSearch(
  file: FileHandle,
  index: LogIndex,
  text: string,
  checkRequest: () => void,
  clock: SessionClock,
): Promise<Result<"forge.logSearch">> {
  const stop = clock.now() + 10_000;
  const check = () => {
    checkRequest();
    if (clock.now() >= stop) throw logTimeout();
  };
  const matches: number[] = [];
  const query = new RegExp(text.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&"), "iu");
  let more = false;
  await visit(file, index, 1, index.total, check, (entry) => {
    if (query.test(entry.text)) {
      if (matches.length === 200) {
        more = true;
        return false;
      }
      matches.push(entry.line);
    }
    return true;
  });
  check();
  return { matches, more };
}
