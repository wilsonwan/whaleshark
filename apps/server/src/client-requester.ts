import { randomInt } from "node:crypto";
import {
  browserDeadlineMs,
  browserFilmFeature,
  browserOpenInUse,
  browserScreenshotFeature,
  checkedBrowserOpenResult,
  BrowserReadError,
  checkedBrowserResult,
  clientMethods,
  encodeMessage,
  maxBrowserCalls,
  maxBrowserMessageBytes,
  maxUploadTransfer,
  readFailureCode,
  type BrowserActParams,
  type BrowserScreenshotParams,
  type BrowserScreenshotResult,
  type BrowserActResult,
  type BrowserFilmParams,
  type BrowserOpenParams,
  type BrowserOpenResult,
  type BrowserReadParams,
  type BrowserReadResult,
  type Reply,
  maxVisualChecks,
  maxVisualReplyBytes,
  visualCheckDeadlineMs,
  type VisualCheckParams,
  type VisualCheckResult,
} from "@whaleshark/protocol";
import type { Clock, Transfers } from "./connection.ts";

type BrowserShare = Pick<BrowserReadParams, "session" | "generation">;

export interface RequestedFilm {
  transfer: number;
  began: Promise<unknown>;
  /** Asks the client to end the film. It sends its last picture before it says that it did. */
  ask(): void;
  /** Takes no more data of it. */
  close(): void;
}

export interface ClientRequester {
  readonly features: readonly string[];
  open?(
    params: BrowserOpenParams,
    signal: AbortSignal,
    dispatched?: () => void,
  ): Promise<BrowserOpenResult>;
  release?(share: BrowserShare): void;
  screenshot?(
    params: BrowserScreenshotParams,
    signal: AbortSignal,
  ): Promise<BrowserScreenshotResult>;
  act?(
    params: BrowserActParams,
    signal: AbortSignal,
    dispatched?: () => void,
  ): Promise<BrowserActResult>;
  read(params: BrowserReadParams, signal: AbortSignal): Promise<BrowserReadResult>;
  /** `take` gets the data of the film, each valid only during the call. */
  film?(share: BrowserShare, take: (data: Uint8Array) => void, signal: AbortSignal): RequestedFilm;
  checkVisual?(params: VisualCheckParams, signal: AbortSignal): Promise<VisualCheckResult>;
}

interface Wait {
  session: string;
  method: keyof typeof clientMethods;
  finish(): void;
  answer(reply: Reply, bytes: number): void;
}

export class ClientRequests implements ClientRequester {
  readonly features: readonly string[];
  #clock: Clock;
  #write: (data: Uint8Array) => boolean;
  #transfers: Pick<Transfers, "open" | "close">;
  #pending = new Map<number, Wait>();
  #next = 0;
  #closed = false;

  constructor(
    features: readonly string[],
    clock: Clock,
    write: (data: Uint8Array) => boolean,
    transfers: Pick<Transfers, "open" | "close">,
  ) {
    this.features = features;
    this.#transfers = transfers;
    this.#clock = clock;
    this.#write = write;
  }

  async open(input: BrowserOpenParams, signal: AbortSignal, dispatched?: () => void) {
    const parsed = clientMethods["browser.open"].params.safeParse(input);
    if (!parsed.success || !browserOpenInUse(this.features))
      throw new BrowserReadError("not_allowed");
    return this.#request(
      "browser.open",
      parsed.data,
      signal,
      (value) => checkedBrowserOpenResult(value, parsed.data.url),
      dispatched,
    );
  }

  release({ session, generation }: BrowserShare): void {
    if (!this.#closed && browserOpenInUse(this.features))
      this.#write(
        encodeMessage({ type: "event", name: "browser.release", data: { session, generation } }),
      );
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

  film(share: BrowserShare, take: (data: Uint8Array) => void, signal: AbortSignal): RequestedFilm {
    if (this.#closed || !this.features.includes(browserFilmFeature)) throw new BrowserReadError();
    let transfer: number;
    do transfer = randomInt(maxUploadTransfer + 1, maxUploadTransfer * 2);
    while (!this.#transfers.open(transfer, () => {}, take));
    const begin = async () =>
      this.#request("browser.film", { ...share, transfer }, signal, (value) =>
        clientMethods["browser.film"].result.safeParse(value).success ? true : undefined,
      );
    return {
      transfer,
      began: begin(),
      ask: () => {
        this.#write(encodeMessage({ type: "event", name: "browser.endFilm", data: { transfer } }));
      },
      close: () => this.#transfers.close(transfer),
    };
  }

  async screenshot(input: BrowserScreenshotParams, signal: AbortSignal) {
    const parsed = clientMethods["browser.screenshot"].params.safeParse(input);
    if (
      !parsed.success ||
      !browserOpenInUse(this.features) ||
      !this.features.includes(browserScreenshotFeature)
    )
      throw new BrowserReadError();
    return this.#request(
      "browser.screenshot",
      parsed.data,
      signal,
      (value) => clientMethods["browser.screenshot"].result.safeParse(value).data,
    );
  }

  async checkVisual(input: VisualCheckParams, signal: AbortSignal): Promise<VisualCheckResult> {
    return this.#request(
      "visual.check",
      input,
      signal,
      (value) => clientMethods["visual.check"].result.safeParse(value).data,
    );
  }

  #request<T>(
    method: keyof typeof clientMethods,
    params:
      | BrowserReadParams
      | BrowserActParams
      | BrowserScreenshotParams
      | BrowserFilmParams
      | BrowserOpenParams
      | VisualCheckParams,
    signal: AbortSignal,
    check: (value: unknown) => T | undefined,
    dispatched?: () => void,
  ): Promise<T> {
    const visual = method === "visual.check";
    const feature = visual ? "visualChecks" : "clientRequests";
    if (this.#closed || !this.features.includes(feature) || signal.aborted)
      throw new BrowserReadError();
    const running = [...this.#pending.values()].filter(
      (wait) => (wait.method === "visual.check") === visual,
    );
    if (
      this.#next > Number.MAX_SAFE_INTEGER ||
      (visual
        ? running.length >= maxVisualChecks
        : running.length >= maxBrowserCalls ||
          running.some((wait) => wait.session === params.session))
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
        visual ? visualCheckDeadlineMs : browserDeadlineMs,
      );
      this.#pending.set(id, {
        session: params.session,
        method,
        finish,
        answer: (reply, size) => {
          if (
            size >
            (visual || method === "browser.screenshot"
              ? maxVisualReplyBytes
              : maxBrowserMessageBytes)
          )
            return finish();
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
