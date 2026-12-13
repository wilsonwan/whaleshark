import {
  BrowserReadError,
  errorCode,
  maxBrowserCalls,
  type BrowserReadParams,
  type BrowserReadResult,
  type ParsedParams,
} from "@whaleshark/protocol";
import type { ClientRequester } from "./connection.ts";
import { MethodError } from "./method-error.ts";
import type { Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";

interface Share {
  requester: ClientRequester;
  generation: string;
  reading?: AbortController;
}

const minute = 60_000;

export class BrowserShares {
  #sessions: Pick<Sessions, "check" | "isArchived" | "addNotice">;
  #clock: SessionClock;
  #routes = new Map<string, Share>();
  #notices = new Map<string, Map<unknown, number>>();
  #closed = false;

  constructor(sessions: Pick<Sessions, "check" | "isArchived" | "addNotice">, clock: SessionClock) {
    this.#sessions = sessions;
    this.#clock = clock;
  }

  announce(
    { session, shared, generation }: ParsedParams<"browser.announce">,
    requester?: ClientRequester,
  ) {
    if (!requester?.features.includes("clientRequests"))
      throw new MethodError(errorCode.unsupported, "This connection cannot share a browser.");
    if (this.#closed)
      throw new MethodError(errorCode.browserUnavailable, "Browser sharing is unavailable.");
    try {
      this.#sessions.check(session);
    } catch (error) {
      if (!(error instanceof MethodError) || error.code !== errorCode.notFound) throw error;
      throw new MethodError(errorCode.notFound, "The session was not found.");
    }
    if (this.#sessions.isArchived(session))
      throw new MethodError(errorCode.sessionArchived, "The session is archived.");
    const route = this.#routes.get(session);
    if (route?.requester === requester && route.generation === generation) {
      if (!shared) this.withdraw(session);
    } else if (shared) {
      if (route)
        throw new MethodError(errorCode.conflict, "This session already shares a browser.");
      let count = 0;
      for (const active of this.#routes.values()) if (active.requester === requester) count++;
      if (count >= maxBrowserCalls)
        throw new MethodError(
          errorCode.limitReached,
          "At most four browsers can be shared per connection.",
        );
      this.#routes.set(session, { requester, generation });
      this.#notice(session, true);
    }
    return {};
  }

  withdraw(
    session: string,
    reason: "browser_not_shared" | "browser_unavailable" = errorCode.browserNotShared,
  ) {
    const route = this.#routes.get(session);
    if (!route) return;
    this.#routes.delete(session);
    route.reading?.abort(new BrowserReadError(reason));
    this.#notice(session, false);
  }

  disconnect(requester: ClientRequester) {
    for (const [session, route] of this.#routes)
      if (route.requester === requester) this.withdraw(session, errorCode.browserUnavailable);
  }

  close() {
    this.#closed = true;
    for (const session of this.#routes.keys()) this.withdraw(session, errorCode.browserUnavailable);
    for (const times of this.#notices.values())
      for (const timer of times.keys()) this.#clock.clearTimeout(timer);
    this.#notices.clear();
  }

  async read(
    session: string,
    input: Pick<BrowserReadParams, "part" | "from">,
    signal: AbortSignal,
  ): Promise<BrowserReadResult> {
    signal.throwIfAborted();
    const route = this.#routes.get(session);
    if (!route) throw new BrowserReadError(errorCode.browserNotShared);
    if (route.reading) throw new BrowserReadError(errorCode.limitReached);
    const reading = new AbortController();
    route.reading = reading;
    const active = AbortSignal.any([reading.signal, signal]);
    try {
      const result = await route.requester.read(
        { ...input, session, generation: route.generation },
        active,
      );
      active.throwIfAborted();
      return result;
    } catch (error) {
      active.throwIfAborted();
      throw error;
    } finally {
      route.reading = undefined;
    }
  }

  #notice(session: string, shared: boolean) {
    if (this.#sessions.isArchived(session)) return;
    const times = this.#notices.get(session) ?? new Map<unknown, number>();
    const now = this.#clock.now();
    for (const [timer, time] of times) {
      if (time > now - minute) continue;
      this.#clock.clearTimeout(timer);
      times.delete(timer);
    }
    if (times.size >= 10) return;
    const timer = this.#clock.setTimeout(() => {
      times.delete(timer);
      if (!times.size) this.#notices.delete(session);
    }, minute);
    times.set(timer, now);
    this.#notices.set(session, times);
    this.#sessions.addNotice(
      session,
      shared
        ? "Shared the browser with the agent for reading."
        : "Stopped sharing the browser with the agent.",
    );
  }
}
