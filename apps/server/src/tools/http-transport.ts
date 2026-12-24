import { request as http, type IncomingMessage } from "node:http";
import { request as https } from "node:https";
import { errorCode } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { SessionClock } from "../timeline.ts";
import {
  destination,
  requestHeaders,
  type Resolve,
  type HttpSlots,
  type Http,
} from "../mcp/http.ts";
import { startMs, replyMs, type LinkBuffers, type Payload } from "./relay-buffers.ts";
import { readFrames } from "./http-frames.ts";
import type { RelayAnswer } from "./relay-link.ts";
import type { Id } from "./relay-message.ts";

export { HttpSlots } from "../mcp/http.ts";
export interface HttpOptions {
  transport: Http;
  listener: URL;
  slots: HttpSlots;
  resolve?: Resolve;
  credentials: Record<string, string>;
  oauth?: {
    before: () => Promise<void>;
    current: () => { generation: string; access: string } | undefined;
    response: (generation: string, status: number) => Promise<void>;
  };
  current: () => boolean;
  route: AbortSignal;
  status: (code: number) => void;
}
interface Receiver {
  clock: SessionClock;
  buffers: LinkBuffers;
  name: string;
  version: () => string | undefined;
  session: (id: string) => void;
  screen: (access: string, payload?: string) => () => void;
  refused: (id: Id, reason: string) => void;
  accepted: (hash: string) => void;
  receive: (bytes: Buffer, source: Id | undefined, json: boolean) => boolean;
  close: (reason?: string) => void;
}

type Exchange =
  | { method: "GET"; res: RelayAnswer; open: () => void; end: () => void }
  | { method: "DELETE"; res: RelayAnswer }
  | { method: "POST"; payload: Payload; id?: Id; res?: RelayAnswer; replyTo?: string };

export class HttpTransport {
  #options: HttpOptions;
  #receiver: Receiver;
  #url: URL;
  #session?: string;
  #active = new Map<AbortController, Exchange>();

  constructor(options: HttpOptions, receiver: Receiver) {
    this.#options = options;
    this.#receiver = receiver;
    this.#url = new URL(options.transport.url);
  }

  get full() {
    return this.#options.slots.full;
  }

  close() {
    for (const controller of this.#active.keys()) controller.abort();
  }

  cancel(hash: string, direction: "request" | "reply") {
    for (const [controller, operation] of this.#active)
      if (
        operation.method === "POST" &&
        (direction === "request" ? operation.payload.request : operation.replyTo) === hash
      ) {
        this.#active.delete(controller);
        controller.abort();
      }
  }

  send(operation: Exchange) {
    const { method, res } = operation;
    if (method === "DELETE" && !this.#session) return res!.writeHead(200).end();
    const release = this.#options.slots.reserve();
    if (!release) {
      if (method === "POST") operation.payload.release();
      if (res) res.writeHead(503).end();
      else this.#receiver.close();
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const abort = () => {
      this.#active.delete(controller);
      controller.abort();
    };
    const timeout = () => controller.abort();
    if (method === "DELETE") this.#options.route.addEventListener("abort", abort, { once: true });
    else this.#active.set(controller, operation);
    if (method === "GET") res!.once("close", abort);
    const { clock, close } = this.#receiver;
    let timer = clock.setTimeout(timeout, startMs);
    const deadline = (ms?: number) => {
      clock.clearTimeout(timer);
      if (ms) timer = clock.setTimeout(timeout, ms);
    };
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", failed);
      deadline();
      release();
      this.#active.delete(controller);
      this.#options.route.removeEventListener("abort", abort);
      res?.off("close", abort);
      if (method === "POST") operation.payload.release();
    };
    const failed = (error: unknown) => {
      if (finished) return;
      const isTemporary =
        error instanceof MethodError &&
        (error.code === errorCode.limitReached || error.code === errorCode.timedOut);
      if (isTemporary && method === "POST" && operation.id !== undefined) {
        finish();
        return this.#receiver.refused(operation.id, error.message);
      }
      if (res && !res.headersSent && !res.destroyed) res.writeHead(isTemporary ? 503 : 502).end();
      const active = this.#active.has(controller);
      finish();
      if (method !== "DELETE" && active && !(isTemporary && method === "GET")) close();
    };
    signal.addEventListener("abort", failed, { once: true });
    void this.#run(operation, signal, deadline).then(finish, failed);
  }

  async #run(operation: Exchange, signal: AbortSignal, deadline: (ms?: number) => void) {
    const { method, res } = operation;
    const { transport, listener, resolve, credentials, current, status, oauth } = this.#options;
    const { buffers, version, receive, close, name } = this.#receiver;
    const url = this.#url;
    const payload = method === "POST" ? operation.payload : undefined;
    const options = await Promise.race([
      destination(url, oauth ? undefined : listener, resolve),
      new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error()), { once: true }),
      ),
    ]);
    signal.throwIfAborted();
    if (oauth) await oauth.before();
    signal.throwIfAborted();
    if (!current()) throw new Error();
    const token = oauth?.current();
    if (oauth && !token) throw new Error();
    const headers = requestHeaders(
      url,
      transport,
      credentials,
      method,
      Buffer.byteLength(payload?.text ?? ""),
      this.#session,
      version(),
      token?.access,
    );
    const release = token && this.#receiver.screen(token.access, payload?.text);
    try {
      const response = await new Promise<IncomingMessage>((accept, reject) => {
        const request = url.protocol === "https:" ? https : http;
        const req = request({ ...options, method, headers, signal }, accept);
        req.once("error", reject);
        req.end(payload?.text, payload?.release);
        if (payload) payload.text = "";
      });
      try {
        signal.throwIfAborted();
        const code = response.statusCode!;
        if (code >= 300) status(code);
        if (token && oauth) {
          if (code === 401) response.destroy();
          await oauth.response(token.generation, code);
          signal.throwIfAborted();
          if (method === "POST" && operation.id !== undefined) {
            if (code === 401)
              return this.#receiver.refused(
                operation.id,
                "Sign-in refreshed. Retry the request to " + name + ".",
              );
            if (code === 403)
              return this.#receiver.refused(operation.id, "Permission denied by " + name + ".");
          }
        }
        if (method === "GET" && code === 405) {
          operation.res.writeHead(405).end();
          return;
        }
        if (method === "DELETE" && code === 405) {
          operation.res.writeHead(200).end();
          return;
        }
        if (code === 401 && method === "POST" && operation.id !== undefined)
          return close("Check the credentials for " + name + " in Whaleshark.");
        if (
          code < 200 ||
          code >= 300 ||
          (response.headers["content-encoding"] ?? "identity").toLowerCase() !== "identity"
        )
          throw new Error();
        if (method === "DELETE" || (method === "POST" && operation.id === undefined)) {
          if (method === "POST" && code !== 202) throw new Error();
          const streamBytes: AsyncIterable<Buffer> = response;
          for await (const chunk of streamBytes) if (chunk.length) throw new Error();
          signal.throwIfAborted();
          if (method === "POST" && operation.replyTo) this.#receiver.accepted(operation.replyTo);
          res?.writeHead(method === "POST" ? 202 : 200).end();
          return;
        }
        const source = method === "POST" ? operation.id : undefined;
        const type = response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
        const events = type === "text/event-stream";
        if (code !== 200 || (!events && (method === "GET" || type !== "application/json")))
          throw new Error();
        if (method === "POST" && version() === undefined) {
          const ids = response.headersDistinct["mcp-session-id"];
          if (ids && (ids.length !== 1 || !/^[!-~]{1,1024}$/u.test(ids[0]!))) throw new Error();
          this.#session = ids?.[0];
          if (this.#session) this.#receiver.session(this.#session);
        }
        deadline(events ? replyMs : undefined);
        if (method === "GET") operation.open();
        const answered = await readFrames(response, buffers, events, (bytes) => {
          signal.throwIfAborted();
          const done = receive(bytes, source, !events);
          if (events && !done && !signal.aborted) deadline(replyMs);
          return done;
        });
        signal.throwIfAborted();
        if (method === "GET") operation.end();
        else if (!answered) throw new Error();
      } finally {
        response.destroy();
      }
    } finally {
      release?.();
    }
  }
}
