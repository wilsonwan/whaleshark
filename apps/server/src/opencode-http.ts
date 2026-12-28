import { Readable } from "node:stream";
import type { ReadableStream as NodeStream } from "node:stream/web";
import { GivenSecrets } from "./given-secrets.ts";
import { LineSplitter } from "./agent-process.ts";
import type { AdapterOpenOptions, AdapterEvent } from "./adapter.ts";
import type { SessionClock } from "./timeline.ts";
import { shortestHiddenStart } from "./split-token.ts";
import { readBody } from "./tools/endpoint.ts";

export const maxEventBytes = 16 * 1024 * 1024;
export const requestMs = 30_000;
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

export class OpenCodeReplyTooLarge extends OpenCodeError {}

export function passwordFilter(password: string, token?: string) {
  const credential = Buffer.from("opencode:" + password).toString("base64");
  const replace = (value: string) =>
    (token ? value.replaceAll(token, "[hidden]") : value)
      .replaceAll(credential, "[hidden]")
      .replaceAll(password, "[hidden]");
  return (value: string) => {
    const clean = replace(value);
    if (!clean.includes("\\")) return clean;
    const decoded = clean.replace(/\\u00([\da-f]{2})|\\\//gi, (match, hex: string | undefined) => {
      const char = hex ? String.fromCharCode(Number.parseInt(hex, 16)) : "/";
      return /^[a-z0-9+/=_-]$/i.test(char) ? char : match;
    });
    return decoded.includes(password) ||
      decoded.includes(credential) ||
      (token && decoded.includes(token))
      ? replace(decoded)
      : clean;
  };
}

export class OpenCodeHttp {
  readonly #origin: string;
  readonly #authorization: string;
  readonly #clock: SessionClock;
  readonly #open: Pick<AdapterOpenOptions, "rawLog" | "drop" | "report" | "clean">;
  readonly #closed = new AbortController();
  readonly #password: string;
  #token?: string;
  #drained = false;
  #filter: (value: string) => string;

  scrub(value: string) {
    return this.#filter(value);
  }

  protect(token: string) {
    if (this.#token === token) return;
    if (this.#token) throw new OpenCodeError("OpenCode already received a tools grant.");
    this.#token = token;
    this.#secrets.add(1, token);
    this.#filter = passwordFilter(this.#password, token);
  }

  #stderrTail = "";

  stderr(line: string) {
    const clean = this.scrub(line);
    const joined = this.#stderrTail + clean.replace(/^stderr: /, "");
    const continued = this.#stderrTail && this.scrub(joined) !== joined;
    const held = this.#token ? this.#secrets.heldTail(joined) : 0;
    this.#stderrTail = held ? joined.slice(-held) : "";
    if (continued || held >= shortestHiddenStart || (this.#token && clean.includes("\\u"))) {
      this.#open.rawLog("stderr: (a line was withheld to protect credentials)");
      return;
    }
    this.#open.rawLog(clean);
  }

  #forget() {
    if (!this.#token || this.#pending || !this.#drained) return;
    this.#stderrTail = "";
    this.#secrets.forget(1);
    this.#token = undefined;
    this.#filter = passwordFilter(this.#password);
  }
  #pending = 0;
  #session = false;
  #waiting = new Set<() => void>();
  sentFiles = false;

  reserveSessionCalls() {
    this.#session = true;
  }

  #limit(path: string, kind: string) {
    if (
      !this.#session ||
      path.endsWith("/interrupt?resume=false") ||
      path.includes("/inbox/") ||
      path.includes("/message/msg_ws_") ||
      path.endsWith("/inbox")
    )
      return 16;
    if (kind !== "GET" && (path.includes("/permission/") || path.includes("/form/"))) return 14;
    return 12;
  }

  #wait(signal: AbortSignal) {
    return new Promise<void>((resolve) => {
      const ready = () => {
        this.#waiting.delete(ready);
        signal.removeEventListener("abort", ready);
        resolve();
      };
      this.#waiting.add(ready);
      signal.addEventListener("abort", ready, { once: true });
    });
  }
  readonly #secrets = new GivenSecrets();
  readonly #tails = new Map<string, string>();

  constructor(
    origin: string,
    password: string,
    open: Pick<AdapterOpenOptions, "rawLog" | "drop" | "report" | "clean">,
    clock: SessionClock,
  ) {
    this.#origin = origin;
    this.#open = open;
    this.#clock = clock;
    const credential = Buffer.from("opencode:" + password).toString("base64");
    this.#authorization = "Basic " + credential;
    this.#secrets.add(0, password);
    this.#secrets.add(0, credential);
    this.#password = password;
    this.#filter = passwordFilter(password);
  }

  #withhold(key: string, value: string): string {
    const text = this.scrub(value);
    const at = text.length - this.#secrets.heldTail(text);
    if (at < text.length) this.#tails.set(key, text.slice(at));
    else this.#tails.delete(key);
    return text.slice(0, at);
  }

  report(event: AdapterEvent): void {
    if (event.type === "text-appended") {
      const text = this.#withhold(event.key, (this.#tails.get(event.key) ?? "") + event.text);
      if (text) this.#open.report({ ...event, text });
      return;
    }
    if (event.type === "item-added" || event.type === "item-changed") {
      this.#tails.delete(event.key);
      const content = event.content;
      if (typeof content.text === "string") {
        const text = content.streaming
          ? this.#withhold(event.key, content.text)
          : this.scrub(content.text);
        return this.#open.report({ ...event, content: { ...content, text } });
      }
    }
    if (event.type === "turn-ended" || event.type === "exited") {
      for (const [key, text] of this.#tails)
        this.#open.report({ type: "text-appended", key, text });
      this.#tails.clear();
    }
    this.#open.report(event);
    if (event.type === "exited") {
      this.#drained = true;
      this.#forget();
    }
  }

  close(): void {
    this.#closed.abort();
  }

  parse(text: string): unknown {
    try {
      const parsed: unknown = JSON.parse(text);
      const canonical = JSON.stringify(parsed);
      const clean = this.scrub(canonical);
      return clean === canonical ? parsed : JSON.parse(clean);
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
      !info.urls.length ||
      info.urls.some((url) => url !== this.#origin)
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

  get(path: string, budget?: { remaining: number }, signal?: AbortSignal): Promise<unknown> {
    return this.#request(path, "GET", undefined, 200, budget, signal);
  }

  mcpList(signal: AbortSignal) {
    return this.get("/mcp", undefined, signal);
  }

  async register(url: string, token: string, signal: AbortSignal) {
    const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/mcp$/.exec(url)?.[1];
    if (!port || Number(port) > 65535 || !/^[\w-]{43}$/.test(token) || token === this.#password)
      throw new OpenCodeError("Invalid OpenCode tools grant.");
    this.protect(token);
    const config = {
      type: "remote",
      url,
      oauth: false,
      protocol: "legacy",
      headers: { Authorization: `Bearer ${token}` },
    };
    await this.#request("/experimental/mcp/whaleshark", "PUT", { config }, 204, undefined, signal);
  }

  post(path: string, body: unknown): Promise<unknown> {
    return this.#request(path, "POST", body);
  }

  async empty(path: string, body?: unknown): Promise<void> {
    await this.#request(path, body === undefined ? "DELETE" : "POST", body, 204);
  }

  async patch(path: string, body: unknown): Promise<void> {
    await this.#request(path, "PATCH", body, 204);
  }

  async #request(
    path: string,
    kind: "GET" | "POST" | "PATCH" | "DELETE" | "PUT" | "probe" | "stream",
    body?: unknown,
    expected = 200,
    budget?: { remaining: number },
    cancel?: AbortSignal,
  ): Promise<unknown> {
    const limit = this.#limit(path, kind);
    if (this.#pending >= limit && (limit === 16 || this.#waiting.size >= 16))
      throw new OpenCodeError("OpenCode has too many unanswered requests.");
    if (fields(body) && Array.isArray(body.files)) this.sentFiles = true;
    let acquired = false;
    const method = kind === "stream" || kind === "probe" ? "GET" : kind;
    const payload = JSON.stringify(body);
    if (
      fields(body) &&
      Array.isArray(body.permissions) &&
      Buffer.byteLength(payload) > maxEventBytes
    )
      throw new OpenCodeError("OpenCode's permission settings exceed 16 MiB.");
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      this.#closed.signal,
      ...(cancel ? [cancel] : []),
    ]);
    const timer = this.#clock.setTimeout(() => controller.abort(), requestMs);
    const privateBody =
      kind === "PUT" ||
      path === "/mcp" ||
      path.startsWith("/model") ||
      path.endsWith("/model") ||
      path.includes("/context/usage") ||
      path.endsWith("/inbox") ||
      path.includes("/message/") ||
      path.includes("/message?") ||
      path.endsWith("/message") ||
      (fields(body) && Array.isArray(body.files)) ||
      path === "/config" ||
      (path === "/session" && kind === "POST") ||
      path.startsWith("/session?") ||
      /^\/session\/[\w-]+$/.test(path) ||
      kind === "PATCH" ||
      path.includes("/form/");
    this.#open.rawLog(
      this.scrub(`OpenCode ${method} /api${path} ${privateBody ? "" : (payload ?? "")}`),
    );
    try {
      while (this.#pending >= limit) {
        signal.throwIfAborted();
        await this.#wait(signal);
      }
      signal.throwIfAborted();
      this.#pending++;
      acquired = true;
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
        if (read.kind === "too-large")
          throw new OpenCodeReplyTooLarge("OpenCode's reply was over 16 MiB.");
        if (read.kind !== "read") throw new OpenCodeError(lostTouch);
        if (budget) budget.remaining -= read.bytes.length;
        text = read.bytes.toString("utf8");
      }
      if (response.status === 204 && expected === 204) return;
      if (path === "/config" && response.status === expected) {
        try {
          return JSON.parse(text) as unknown;
        } catch {
          throw new OpenCodeError("Whaleshark could not read OpenCode's permission settings.");
        }
      }
      if (kind === "PUT")
        throw new OpenCodeError("OpenCode did not confirm the registration.", response.status);
      const value = this.parse(text);
      if (path.includes("/message?"))
        this.#open.rawLog("OpenCode history reply " + response.status);
      else if (!privateBody && (value !== undefined || !this.#token))
        this.#open.rawLog(
          `OpenCode replied ${response.status} ${value === undefined ? this.scrub(text) : JSON.stringify(value)}`,
        );
      if (response.status !== expected || kind === "stream") {
        if (response.ok) {
          this.#open.drop("unexpected OpenCode reply status");
          if (expected === 204 || path === "/config")
            throw new OpenCodeError("OpenCode did not confirm the request.");
          return;
        }
        throw new OpenCodeError(
          (!privateBody || (kind === "GET" && path !== "/config")) &&
            fields(value) &&
            typeof value.message === "string" &&
            value.message.trim()
            ? this.#open.clean.cut(value.message, 2000)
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
      if (acquired) {
        this.#pending--;
        this.#forget();
        for (const ready of this.#waiting) ready();
      }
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
  let separator = 0;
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
      if (done) {
        const size = bytes + (lineBytes ? separator + lineBytes : 0);
        if (size > maxEventBytes) overflow(size);
        return;
      }
      total += value.byteLength;
      if (total > streamLimit) return;
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.length);
      let start = 0;
      while (start < chunk.length) {
        const end = chunk.indexOf(10, start);
        const piece = chunk.subarray(start, end < 0 ? chunk.length : end);
        lineBytes += piece.length;
        if (piece.length) previousCR = piece.at(-1) === 13;
        if (bytes + separator + lineBytes <= maxEventBytes + 1)
          lines.push(piece.toString("latin1"));
        if (end < 0) break;
        const length = lineBytes - Number(previousCR);
        if (length === 0) {
          lines.push("\n");
          if (bytes > maxEventBytes) overflow(bytes);
          else if (data) event(Buffer.from(data, "latin1").toString("utf8"));
          data = "";
          bytes = 0;
          separator = 0;
        } else {
          bytes += length + separator;
          separator = previousCR ? 2 : 1;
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
