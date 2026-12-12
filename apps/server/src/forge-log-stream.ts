import { errorCode } from "@whaleshark/protocol";
import type { LogSink } from "./forge.ts";
import { MethodError } from "./method-error.ts";

export const maxLogInput = 512 * 1024 * 1024;
export const maxStdout = 4 * 1024 * 1024;
export const logDeadlineMs = 120_000;

export function badLog() {
  return new MethodError(errorCode.forgeFailed, "GitHub did not return a readable job log.");
}

export function logTimeout() {
  return new MethodError(errorCode.timedOut, "Reading the job log took too long.");
}

export function outputOverflow() {
  return new MethodError(errorCode.tooLarge, "GitHub's output passed 4 MiB.");
}

function successHeaders(block: Buffer) {
  const [status, ...headers] = block.toString("latin1").split(/\r?\n/);
  if (/(?!\t)\p{Cc}/u.test(status!)) throw badLog();
  if (!/^HTTP\/\d+(?:\.\d+)? 200(?: [^\r\n]*)?$/.test(status!)) return;
  let length: number | undefined;
  for (const line of headers) {
    if (!line) continue;
    if (/(?!\t)\p{Cc}/u.test(line)) throw badLog();
    if (/^content-range:/i.test(line)) throw badLog();
    if (/^content-length:/i.test(line)) {
      const count = /^content-length:\s*(\d+)\s*$/i.exec(line);
      if (!count || length !== undefined) throw badLog();
      length = Number(count[1]);
    }
    if (!/^[\w!#$%&'*+.^|~-]+:[^\r\n]*$/.test(line)) throw badLog();
    if (
      /^content-type:/i.test(line) &&
      !/^content-type:\s*(?:text\/plain|application\/octet-stream)(?:\s*;|\s*$)/i.test(line)
    )
      throw badLog();
  }
  return { length };
}

export class LogResponse {
  #chunks: Buffer[] = [];
  #size = 0;
  #body = 0;
  #expected?: number;
  #suffix = "";
  #sink: LogSink;
  #limit: number;
  #status: "headers" | "success" | "error" = "headers";

  constructor(sink: LogSink, limit = maxLogInput) {
    this.#sink = sink;
    this.#limit = limit;
  }

  #buffer(chunk: Buffer) {
    this.#size += chunk.length;
    if (this.#size > maxStdout) throw outputOverflow();
    this.#chunks.push(chunk);
  }

  async push(chunk: Buffer) {
    if (this.#status === "headers") {
      const text = this.#suffix + chunk.toString("latin1");
      const end = /\r?\n\r?\n/.exec(text);
      if (!end) {
        this.#suffix = text.slice(-3);
        return this.#buffer(chunk);
      }
      const split = end.index + end[0].length - this.#suffix.length;
      this.#buffer(chunk.subarray(0, split));
      const headers = successHeaders(this.output());
      this.#expected = headers?.length;
      this.#status = headers ? "success" : "error";
      chunk = chunk.subarray(split);
    }
    if (this.#status === "error") return this.#buffer(chunk);
    this.#body += chunk.length;
    if (this.#body > this.#limit)
      throw new MethodError(errorCode.tooLarge, "This job's log is over 512 MiB.");
    if (chunk.length) await this.#sink(chunk);
  }

  output() {
    return Buffer.concat(this.#chunks, this.#size);
  }

  get streamed() {
    return (
      this.#status === "success" && (this.#expected === undefined || this.#body === this.#expected)
    );
  }
}
