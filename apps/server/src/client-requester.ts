import {
  browserDeadlineMs,
  BrowserReadError,
  checkedBrowserResult,
  clientMethods,
  encodeMessage,
  maxBrowserCalls,
  maxBrowserMessageBytes,
  readFailureCode,
  type BrowserReadParams,
  type BrowserReadResult,
  type Reply,
} from "@whaleshark/protocol";
import type { Clock } from "./connection.ts";

export interface ClientRequester {
  readonly features: readonly string[];
  read(params: BrowserReadParams, signal: AbortSignal): Promise<BrowserReadResult>;
}

interface Wait {
  session: string;
  finish(error?: BrowserReadError, value?: BrowserReadResult): void;
  answer(reply: Reply, bytes: number): void;
}

export class ClientRequests implements ClientRequester {
  readonly features: readonly string[];
  #clock: Clock;
  #write: (data: Uint8Array) => boolean;
  #pending = new Map<number, Wait>();
  #next = 0;
  #closed = false;

  constructor(features: readonly string[], clock: Clock, write: (data: Uint8Array) => boolean) {
    this.features = features;
    this.#clock = clock;
    this.#write = write;
  }

  async read(input: BrowserReadParams, signal: AbortSignal): Promise<BrowserReadResult> {
    if (this.#closed || !this.features.includes("clientRequests") || signal.aborted)
      throw new BrowserReadError();
    const parsed = clientMethods["browser.read"].params.safeParse(input);
    if (!parsed.success) throw new BrowserReadError();
    const params = parsed.data;
    if (
      this.#pending.size >= maxBrowserCalls ||
      this.#next > Number.MAX_SAFE_INTEGER ||
      [...this.#pending.values()].some((wait) => wait.session === params.session)
    )
      throw new BrowserReadError("limit_reached");
    const id = this.#next++;
    const bytes = encodeMessage({ type: "request", method: "browser.read", id, params });
    if (bytes.length > maxBrowserMessageBytes) throw new BrowserReadError();
    return new Promise((resolve, reject) => {
      const finish = (error?: BrowserReadError, value?: BrowserReadResult) => {
        if (!this.#pending.delete(id)) return;
        this.#clock.clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        if (value) resolve(value);
        else reject(error ?? new BrowserReadError());
      };
      const cancel = (error: BrowserReadError) => {
        if (!this.#pending.has(id)) return;
        finish(error);
        this.#write(encodeMessage({ type: "event", name: "browser.cancel", data: { id } }));
      };
      const abort = () => cancel(new BrowserReadError());
      const timer = this.#clock.setTimeout(
        () => cancel(new BrowserReadError("timed_out")),
        browserDeadlineMs,
      );
      this.#pending.set(id, {
        session: params.session,
        finish,
        answer: (reply, size) => {
          if (size > maxBrowserMessageBytes) return finish();
          if (reply.error) return finish(new BrowserReadError(readFailureCode(reply.error.code)));
          finish(undefined, checkedBrowserResult(reply.result, params.from));
        },
      });
      signal.addEventListener("abort", abort, { once: true });
      if (!this.#write(bytes)) finish();
    });
  }

  receive(reply: Reply, size: number): void {
    this.#pending.get(reply.id)?.answer(reply, size);
  }

  close(): void {
    this.#closed = true;
    for (const wait of this.#pending.values()) wait.finish();
  }
}
