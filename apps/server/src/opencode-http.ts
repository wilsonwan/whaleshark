import { Readable } from "node:stream";
import type { ReadableStream as NodeStream } from "node:stream/web";
import { GivenSecrets } from "./given-secrets.ts";
import { LineSplitter } from "./agent-process.ts";
import type { AdapterOpenOptions, AdapterEvent } from "./adapter.ts";
import { cutString } from "./item-size.ts";
import type { SessionClock } from "./timeline.ts";
import { readBody } from "./tools/endpoint.ts";

export const maxEventBytes = 16 * 1024 * 1024;
const requestMs = 30_000;
export const lostTouch = "Whaleshark lost touch with OpenCode's server.";

export function fields(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class OpenCodeError extends Error {
  readonly status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}

export class OpenCodeHttp {
  readonly #origin: string;
  readonly #authorization: string;
  readonly #clock: SessionClock;
  readonly #open: AdapterOpenOptions;
  readonly #closed = new AbortController();
  readonly scrub: (value: string) => string;
  #pending = 0;
  readonly #secrets = new GivenSecrets();
  readonly #tails = new Map<string, string>();

  constructor(origin: string, password: string, open: AdapterOpenOptions, clock: SessionClock) {
    this.#origin = origin;
    this.#open = open;
    this.#clock = clock;
    const credential = Buffer.from("opencode:" + password).toString("base64");
    this.#authorization = "Basic " + credential;
    this.#secrets.add(0, password);
    this.#secrets.add(0, credential);
    this.scrub = (value) =>
      value.replaceAll(credential, "[hidden]").replaceAll(password, "[hidden]");
  }

  report(event: AdapterEvent): void {
    if (event.type === "text-appended") {
      const text = this.scrub((this.#tails.get(event.key) ?? "") + event.text);
      const at = text.length - this.#secrets.heldTail(text);
      if (at < text.length) this.#tails.set(event.key, text.slice(at));
      else this.#tails.delete(event.key);
      if (at) this.#open.report({ ...event, text: text.slice(0, at) });
      return;
    }
    if (event.type === "item-changed") this.#tails.delete(event.key);
    if (event.type === "turn-ended" || event.type === "exited") {
      for (const [key, text] of this.#tails)
        this.#open.report({ type: "text-appended", key, text });
      this.#tails.clear();
    }
    this.#open.report(event);
  }

  close(): void {
    this.#closed.abort();
  }

  parse(text: string): unknown {
    try {
      return JSON.parse(this.scrub(text), (_key, value: unknown) =>
        typeof value === "string" ? this.scrub(value) : value,
      );
    } catch {
      this.#open.drop("invalid JSON from OpenCode");
      return undefined;
    }
  }

  async ready(pid: number): Promise<void> {
    await this.#request("/info", "probe");
    const info = await this.get("/info");
    if (
      !fields(info) ||
      typeof info.version !== "string" ||
      info.pid !== pid ||
      !Array.isArray(info.urls) ||
      !info.urls.includes(this.#origin)
    ) {
      this.#open.drop("unexpected OpenCode reply to /info");
      throw new OpenCodeError("OpenCode's server could not start.");
    }
  }

  async events(): Promise<ReadableStream<Uint8Array>> {
    const body = await this.#request("/event", "stream");
    if (!(body instanceof ReadableStream)) throw new OpenCodeError(lostTouch);
    return body;
  }

  get(path: string, budget?: { remaining: number }): Promise<unknown> {
    return this.#request(path, "GET", undefined, 200, budget);
  }

  post(path: string, body: unknown): Promise<unknown> {
    return this.#request(path, "POST", body);
  }

  async empty(path: string, body?: unknown): Promise<void> {
    await this.#request(path, body === undefined ? "DELETE" : "POST", body, 204);
  }

  async #request(
    path: string,
    kind: "GET" | "POST" | "DELETE" | "probe" | "stream",
    body?: unknown,
    expected = 200,
    budget?: { remaining: number },
  ): Promise<unknown> {
    if (this.#pending >= 16) throw new OpenCodeError("OpenCode has too many unanswered requests.");
    this.#pending++;
    const method = kind === "stream" || kind === "probe" ? "GET" : kind;
    const payload = JSON.stringify(body);
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, this.#closed.signal]);
    const timer = this.#clock.setTimeout(() => controller.abort(), requestMs);
    this.#open.rawLog(this.scrub(`OpenCode ${method} /api${path} ${payload ?? ""}`));
    try {
      const response = await fetch(this.#origin + "/api" + path, {
        redirect: "manual",
        method,
        body: payload,
        signal,
        headers: {
          ...(kind === "probe" ? {} : { Authorization: this.#authorization }),
          ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
          ...(kind === "stream" ? { Accept: "text/event-stream" } : {}),
        },
      });
      if (kind === "probe") {
        await response.body?.cancel();
        if (response.status !== 401)
          throw new OpenCodeError(
            "OpenCode's server did not ask for the password, so Whaleshark will not use it.",
          );
        return;
      }
      if (response.status === 401) {
        await response.body?.cancel();
        throw new OpenCodeError("OpenCode's server refused Whaleshark's password.", 401);
      }
      if (kind === "stream" && response.status === 200) {
        if (
          response.body &&
          response.headers.get("content-type")?.split(";")[0]?.trim() === "text/event-stream"
        )
          return response.body;
        await response.body?.cancel();
        this.#open.drop("unexpected OpenCode reply to /event");
        throw new OpenCodeError(lostTouch);
      }
      let text = "";
      if (response.body) {
        const stream = Readable.fromWeb(response.body as NodeStream<Uint8Array>);
        stream.on("error", () => {});
        const read = await readBody(
          stream,
          Math.min(maxEventBytes, budget?.remaining ?? maxEventBytes),
          requestMs,
          this.#clock,
        );
        stream.destroy();
        if (read.kind === "too-large") throw new OpenCodeError("OpenCode's reply was over 16 MiB.");
        if (read.kind !== "read") throw new OpenCodeError(lostTouch);
        if (budget) budget.remaining -= read.bytes.length;
        text = read.bytes.toString("utf8");
      }
      if (response.status === 204 && expected === 204) return;
      this.#open.rawLog(this.scrub(`OpenCode replied ${response.status} ${text}`));
      const value = this.parse(text);
      if (response.status !== expected || kind === "stream") {
        if (response.ok) {
          this.#open.drop("unexpected OpenCode reply status");
          if (expected === 204) throw new OpenCodeError("OpenCode did not confirm the request.");
          return;
        }
        throw new OpenCodeError(
          fields(value) && typeof value.message === "string" && value.message.trim()
            ? cutString(value.message, 2000)
            : "OpenCode reported an error.",
          response.status,
        );
      }
      return value;
    } catch (error) {
      if (controller.signal.aborted)
        throw new OpenCodeError("OpenCode did not answer within 30 seconds.");
      if (error instanceof OpenCodeError) throw error;
      throw new OpenCodeError(lostTouch);
    } finally {
      this.#pending--;
      this.#clock.clearTimeout(timer);
    }
  }
}

/** The limit counts the bytes of the SSE fields, including line breaks between fields. */
export async function readEvents(
  stream: ReadableStream<Uint8Array>,
  event: (text: string) => void,
  overflow: (bytes: number) => void,
  streamLimit = 256 * 1024 * 1024,
): Promise<void> {
  let bytes = 0;
  let total = 0;
  let data = "";
  let lineBytes = 0;
  let previousCR = false;
  const lines = new LineSplitter(
    maxEventBytes + 1,
    (line) => {
      if (bytes <= maxEventBytes && line.startsWith("data:")) {
        const value = line.slice(line[5] === " " ? 6 : 5).replace(/\r$/, "");
        data += (data ? "\n" : "") + value;
      }
    },
    () => {},
  );
  const reader = stream.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      total += value.byteLength;
      if (total > streamLimit) return;
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.length);
      let start = 0;
      while (start < chunk.length) {
        const end = chunk.indexOf(10, start);
        const piece = chunk.subarray(start, end < 0 ? chunk.length : end);
        lineBytes += piece.length;
        if (piece.length) previousCR = piece.at(-1) === 13;
        if (bytes + lineBytes <= maxEventBytes + 1) lines.push(piece.toString("latin1"));
        if (end < 0) break;
        const length = lineBytes - Number(previousCR);
        if (length === 0) {
          lines.push("\n");
          if (bytes > maxEventBytes) overflow(bytes);
          else if (data) event(Buffer.from(data, "latin1").toString("utf8"));
          data = "";
          bytes = 0;
        } else {
          bytes += length + (bytes ? 1 : 0);
          lines.push("\n");
        }
        lineBytes = 0;
        previousCR = false;
        start = end + 1;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
