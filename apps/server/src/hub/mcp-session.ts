import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { serverApp } from "../app.ts";
import type { RelayAnswer, RelayLink } from "../tools/relay-link.ts";
import { decodeMessage } from "../tools/relay-message.ts";
import type { AppListing } from "./mcp-requests.ts";
import { parseExactly } from "./exact-json.ts";

export function appReply(link: RelayLink, reply: Outcome): Outcome {
  if (!link.overflowed || "result" in reply) return reply;
  const text = "The tool reply was too large. Check what happened before trying again.";
  return { result: { isError: true, content: [{ type: "text", text }] } };
}

export type Outcome = { result: Record<string, unknown> } | { failure: string };
type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const maxFailure = 2000;
const maxPages = 20;
const methodNotFound = -32601;

/** Stands in for the HTTP response that a link answers a request with. Each write is one message. */
class Answer extends Writable implements RelayAnswer {
  headersSent = false;
  readonly #message: (message: Fields) => Promise<void> | undefined;

  constructor(message: (message: Fields) => Promise<void> | undefined = () => undefined) {
    super({ highWaterMark: Number.MAX_SAFE_INTEGER });
    this.#message = message;
    this.on("error", () => {});
  }

  writeHead(): this {
    this.headersSent = true;
    return this;
  }

  flushHeaders(): void {}

  override _write(chunk: Buffer, _encoding: BufferEncoding, done: () => void): void {
    const text = chunk.toString();
    if (!text) return done();
    const message = parseExactly(text.slice(text.indexOf("{")));
    const handedOn = isFields(message) ? this.#message(message) : undefined;
    if (handedOn) void handedOn.then(done, done);
    else done();
  }
}

/** One session at an MCP server. It writes every message to the server itself. */
export class McpSession {
  readonly link: RelayLink;
  readonly #waiting = new Set<() => void>();
  #start: { failure: string | undefined } | undefined;
  #last = 0;

  readonly #attached: boolean;
  constructor(link: RelayLink, mode: "attached" | "apps" | "tools" = "tools") {
    this.link = link;
    this.#attached = mode === "attached";
    if (this.#attached) {
      this.#start = { failure: undefined };
      return;
    }
    void this.#initialize(mode === "apps").then((failure) => {
      this.#start = { failure };
      for (const go of this.#waiting) go();
    });
  }

  async tools(signal: AbortSignal, maxBytes: number): Promise<Outcome> {
    const tools: unknown[] = [];
    let bytes = 0;
    let cursor: unknown;
    for (let page = 0; page < maxPages; page++) {
      const outcome = await this.#ask("tools/list", cursor === undefined ? {} : { cursor }, signal);
      if ("failure" in outcome) return outcome;
      const { tools: more, nextCursor } = outcome.result;
      bytes += Buffer.byteLength(JSON.stringify(more));
      if (bytes > maxBytes) break;
      tools.push(...(more as unknown[]));
      if (nextCursor === undefined) return { result: { tools } };
      cursor = nextCursor;
    }
    return { failure: "The MCP server has more tools than the hub passes on." };
  }

  /** `sent` runs with the outcome, and what it returns ends once the outcome was handed on. */
  async call(
    name: string,
    args: Fields,
    signal: AbortSignal,
    sent: (outcome: Outcome) => Promise<void>,
  ): Promise<void> {
    await this.#ask("tools/call", { name, arguments: args }, signal, sent);
  }

  readApp(uri: string, signal: AbortSignal) {
    return this.#ask("resources/read", { uri }, signal);
  }
  appCall(name: string, args: Fields, fromApp?: AppListing) {
    return this.#request("tools/call", {
      name,
      arguments: args,
      fromApp,
    });
  }
  close(): void {
    this.link.handle(new Answer(), "DELETE", undefined, undefined, 0);
  }

  /** Undefined once the server is ready, or why it is not. */
  async #initialize(apps: boolean): Promise<string | undefined> {
    const { name, version } = serverApp;
    const outcome = await this.#request("initialize", {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      capabilities: apps
        ? {
            extensions: {
              "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
            },
          }
        : {},
      clientInfo: { name, version },
    });
    if ("failure" in outcome) return outcome.failure;
    const answer = new Answer();
    const taken = new Promise((resolve) => answer.once("close", resolve));
    this.#send({ method: "notifications/initialized" }, answer);
    await taken;
    return undefined;
  }

  /** Resolves once the server is ready or could not start, and at the latest with `signal`. */
  #started(signal: AbortSignal): Promise<void> {
    if (this.#start || signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const go = () => {
        this.#waiting.delete(go);
        signal.removeEventListener("abort", go);
        resolve();
      };
      this.#waiting.add(go);
      signal.addEventListener("abort", go, { once: true });
    });
  }

  async #ask(
    method: string,
    params: Fields,
    signal: AbortSignal,
    sent?: (outcome: Outcome) => Promise<void>,
  ): Promise<Outcome> {
    await this.#started(signal);
    const failure = signal.aborted ? "The call was cancelled." : this.#start?.failure;
    if (failure !== undefined) {
      const outcome = { failure };
      await sent?.(outcome);
      return outcome;
    }
    return this.#request(method, params, signal, sent);
  }

  #request(
    method: string,
    params: Fields,
    signal?: AbortSignal,
    sent?: (outcome: Outcome) => Promise<void>,
  ): Promise<Outcome> {
    const id = this.#attached ? randomUUID() : ++this.#last;
    return new Promise((resolve) => {
      let isDone = false;
      const finish = (outcome: Outcome) => {
        if (isDone) return undefined;
        isDone = true;
        signal?.removeEventListener("abort", cancel);
        const handedOn = sent?.(outcome) ?? Promise.resolve();
        void handedOn.finally(() => resolve(outcome));
        return handedOn;
      };
      const cancel = () => {
        this.#send({ method: "notifications/cancelled", params: { requestId: id } }, new Answer());
        void finish({ failure: "The call was cancelled." });
      };
      const answer = new Answer((message) => {
        if ("method" in message) {
          this.#refuseRequest(message);
          return undefined;
        }
        return message.id === id ? finish(outcomeOf(message)) : undefined;
      });
      answer.once("close", () => void finish({ failure: "The MCP server gave no answer." }));
      signal?.addEventListener("abort", cancel, { once: true });
      this.#send({ id, method, params }, answer);
    });
  }

  /** A question from the server is for the agent, and does not go through the hub. */
  #refuseRequest({ id, method }: Fields): void {
    if (id === undefined) return;
    const reply =
      method === "ping"
        ? { result: {} }
        : { error: { code: methodNotFound, message: "Not supported through the hub" } };
    this.#send({ id, ...reply }, new Answer());
  }

  #send(message: Fields, answer: Answer): void {
    const text = JSON.stringify({ jsonrpc: "2.0", ...message });
    const decoded = this.link.closed ? undefined : decodeMessage(Buffer.from(text));
    if (!decoded) return void answer.destroy();
    this.link.handle(answer, "POST", undefined, decoded, 0, this.#attached);
  }
}

function outcomeOf({ result, error }: Fields): Outcome {
  if (isFields(result)) return { result };
  const text = isFields(error) && typeof error.message === "string" ? error.message : "";
  return { failure: text.slice(0, maxFailure) || "The MCP server gave an error." };
}
