import {
  browserDeadlineMs,
  BrowserReadError,
  checkedBrowserResult,
  clientMethods,
  encodeMessage,
  maxBrowserCalls,
  maxBrowserMessageBytes,
  readFailureCode,
  type BrowserActParams,
  type BrowserActResult,
  type BrowserReadParams,
  type BrowserReadResult,
  type Reply,
} from "@whaleshark/protocol";
import type { Clock } from "./connection.ts";

export interface ClientRequester {
  readonly features: readonly string[];
  act?(
    params: BrowserActParams,
    signal: AbortSignal,
    dispatched?: () => void,
  ): Promise<BrowserActResult>;
  read(params: BrowserReadParams, signal: AbortSignal): Promise<BrowserReadResult>;
}

interface Wait {
  session: string;
  finish(): void;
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
    const parsed = clientMethods["browser.read"].params.safeParse(input);
    if (!parsed.success || (input.part === "outline" && !this.features.includes("browserActions")))
      throw new BrowserReadError();
    return this.#request("browser.read", parsed.data, signal, (value) => {
      const page = checkedBrowserResult(value, parsed.data.from);
      return page?.part === parsed.data.part ? page : undefined;
    });
  }

  async act(
    input: BrowserActParams,
    signal: AbortSignal,
    dispatched?: () => void,
  ): Promise<BrowserActResult> {
    const parsed = clientMethods["browser.act"].params.safeParse(input);
    if (!parsed.success || !this.features.includes("browserActions")) throw new BrowserReadError();
    return this.#request(
      "browser.act",
      parsed.data,
      signal,
      (value) => clientMethods["browser.act"].result.safeParse(value).data,
      dispatched,
    );
  }

  #request<T>(
    method: keyof typeof clientMethods,
    params: BrowserReadParams | BrowserActParams,
    signal: AbortSignal,
    check: (value: unknown) => T | undefined,
    dispatched?: () => void,
  ): Promise<T> {
    if (this.#closed || !this.features.includes("clientRequests") || signal.aborted)
      throw new BrowserReadError();
    if (
      this.#pending.size >= maxBrowserCalls ||
      this.#next > Number.MAX_SAFE_INTEGER ||
      [...this.#pending.values()].some((wait) => wait.session === params.session)
    )
      throw new BrowserReadError("limit_reached");
    const id = this.#next++;
    const bytes = encodeMessage({ type: "request", method, id, params });
    if (bytes.length > maxBrowserMessageBytes) throw new BrowserReadError("too_large");
    return new Promise((resolve, reject) => {
      const finish = (error?: BrowserReadError, value?: T) => {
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
          finish(undefined, check(reply.result));
        },
      });
      signal.addEventListener("abort", abort, { once: true });
      if (this.#write(bytes)) dispatched?.();
      else finish();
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
