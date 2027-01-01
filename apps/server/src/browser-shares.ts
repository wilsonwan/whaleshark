import { randomBytes } from "node:crypto";
import {
  BrowserReadError,
  browserFilmFeature,
  browserScreenshotFeature,
  browserOpenInUse,
  browserOpenInput,
  DevicePictures,
  errorCode,
  maxBrowserCalls,
  type BrowserActInput,
  type BrowserReadParams,
  type BrowserReadResult,
  type ParsedParams,
} from "@whaleshark/protocol";
import { BrowserApps, BrowserOpenRefused } from "./browser-apps.ts";
import type { ClientRequester } from "./connection.ts";
import { MethodError } from "./method-error.ts";
import {
  RecordingRefused,
  type BrowserFilmTarget,
  type Filmed,
  type RecordingEnd,
} from "./recordings/recordings.ts";
import type { Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";

interface Share {
  requester: ClientRequester;
  generation: string;
  opened?: { origin: string; page: string };
  actions: boolean;
  document?: string;
  pending?: AbortController;
  awaitingEnd?: { transfer: number; stoppedByPerson: () => void };
  film?: { transfer: number; end: (why?: RecordingEnd) => void };
}

interface Opening {
  requester: ClientRequester;
  generation: string;
  pending: AbortController;
}

/** What the end of a film that the client tells means for the recording. */
const filmEnds = { asked: undefined, person: "person", failed: "browser" } as const;

/** Why the agent cannot film, for the agent. */
const noFilm = {
  readOnly:
    "The person lets you read the browser but not use it, so you cannot film it. Ask them to share it again so that you can use it.",
  tooOld:
    "The desktop app of the person is too old to film its browser. Ask them to update Whaleshark on the computer where they share it.",
  ending: "The film before this one is still ending. Try again in a moment.",
} as const;

const minute = 60_000;
const noticesPerMinute = 10;

const stopped = () =>
  new BrowserOpenRefused(
    errorCode.notAllowed,
    "The person stopped your browser page. Wait for their next message before using browser_open again.",
  );

export class BrowserShares {
  readonly apps = new BrowserApps();
  #sessions: Pick<Sessions, "check" | "isArchived" | "addNotice">;
  #clock: SessionClock;
  #routes = new Map<string, Share>();
  #paused = new Map<string, Share>();
  #opening = new Map<string, Opening>();
  #stopped = new Set<string>();
  #retained = new Map<string, { session: string; requester: ClientRequester }>();
  #notices = new Map<string, Map<unknown, number>>();
  #closed = false;

  constructor(sessions: Pick<Sessions, "check" | "isArchived" | "addNotice">, clock: SessionClock) {
    this.#sessions = sessions;
    this.#clock = clock;
  }

  announce(
    {
      session,
      shared,
      generation,
      actions: control,
      failed,
      retained,
    }: ParsedParams<"browser.announce">,
    requester?: ClientRequester,
  ) {
    const actions = control === true;
    if (
      !requester?.features.includes("clientRequests") ||
      (actions && (!requester.features.includes("browserActions") || !requester.act))
    )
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
    const paused = this.#paused.get(session);
    const route = paused?.requester === requester ? paused : this.#routes.get(session);
    const opening = this.#opening.get(session);
    const matches = route?.requester === requester && route.generation === generation;
    if (!shared) {
      const pending = opening?.requester === requester && opening.generation === generation;
      const kept = this.#retained.get(generation);
      const closing = !retained && kept?.session === session && kept.requester === requester;
      if (closing) this.#retained.delete(generation);
      if (!failed && (pending || (matches && route.opened) || closing)) {
        if (retained) this.#retained.set(generation, { session, requester });
        this.#stopped.add(session);
        opening?.pending.abort(stopped());
      } else if (pending) opening.pending.abort(new BrowserReadError());
    }
    if (matches) {
      if (!shared) {
        this.#endShare(session, route, errorCode.browserNotShared);
      } else if (route.actions !== actions)
        throw new MethodError(errorCode.conflict, "A new share is required.");
    } else if (shared) {
      if (route || paused || opening)
        throw new MethodError(errorCode.conflict, "This session already shares a browser.");
      if (this.#full(requester, session))
        throw new MethodError(
          errorCode.limitReached,
          "At most four browsers can be shared per connection.",
        );
      this.#routes.set(session, { requester, generation, actions });
      this.apps.used(requester);
      this.#notice(
        session,
        actions
          ? "Shared the browser with the agent for read and control."
          : "Shared the browser with the agent (read-only).",
      );
    }
    return {};
  }

  #full(requester: ClientRequester, session: string) {
    const held = new Set<string>();
    for (const routes of [this.#routes, this.#paused, this.#opening])
      for (const [id, active] of routes) if (active.requester === requester) held.add(id);
    let count = held.size;
    for (const page of this.#retained.values()) if (page.requester === requester) count++;
    return !held.has(session) && count >= maxBrowserCalls;
  }

  personWrote(session: string) {
    this.#stopped.delete(session);
    const paused = this.#paused.get(session);
    if (paused && !this.#routes.has(session) && !this.#opening.has(session)) {
      this.#paused.delete(session);
      this.#routes.set(session, paused);
    }
  }

  isAgentPage(session: string) {
    return !!this.#routes.get(session)?.opened;
  }

  async open(
    session: string,
    url: string,
    signal: AbortSignal,
    approve: (active: AbortSignal) => Promise<unknown>,
    check: () => void,
    dispatched: () => void,
  ) {
    signal.throwIfAborted();
    if (
      this.#closed ||
      this.#sessions.isArchived(session) ||
      !browserOpenInput.safeParse({ url }).success
    )
      throw new BrowserReadError("not_allowed");
    this.#sessions.check(session);
    if (this.#stopped.has(session)) throw stopped();
    const before = this.#routes.get(session);
    if (before?.pending || this.#opening.has(session)) throw new BrowserReadError("limit_reached");
    const requester = this.apps.choose(session);
    if (!requester.open) throw new BrowserReadError();
    if (this.#full(requester, session)) throw new BrowserReadError("limit_reached");
    const address = new URL(url);
    if (address.hostname === "localhost")
      address.hostname = before?.opened ? new URL(before.opened.origin).hostname : "127.0.0.1";
    const reuse =
      before?.requester === requester && before.opened?.origin === address.origin
        ? { route: before, page: before.opened.page }
        : undefined;
    const noticesNeeded = (before ? 3 : 2) + (this.#paused.has(session) ? 1 : 0);
    if (!reuse && this.#recent(session).size + noticesNeeded > noticesPerMinute)
      throw new BrowserReadError("limit_reached");
    const generation = reuse?.route.generation ?? randomBytes(16).toString("hex");
    const page = reuse?.page ?? randomBytes(16).toString("hex");
    const pending = new AbortController();
    const active = AbortSignal.any([signal, pending.signal]);
    this.#opening.set(session, { requester, generation, pending });
    let sent = false;
    try {
      await approve(active);
      active.throwIfAborted();
      check();
      const result = await requester.open({ session, generation, page, url }, active, () => {
        sent = true;
        dispatched();
      });
      active.throwIfAborted();
      check();
      const opened = { origin: new URL(result.url).origin, page };
      if (reuse) {
        if (opened.origin !== address.origin) reuse.route.film?.end("browser");
        reuse.route.document = undefined;
        reuse.route.opened = opened;
      } else {
        if (before && this.#routes.get(session) === before) {
          if (browserOpenInUse(before.requester.features)) {
            this.#endShare(session, before, errorCode.browserNotShared);
            before.requester.release?.({ session, generation: before.generation });
          } else {
            before.film?.end("share");
            before.document = undefined;
            this.#paused.set(session, before);
          }
        }
        this.#routes.set(session, {
          requester,
          generation,
          actions: true,
          opened,
        });
        const port = address.port || (address.protocol === "https:" ? "443" : "80");
        const other = this.#paused.has(session)
          ? " Your other page is still shared. The agent can use it again on your first message after it stops using its own page."
          : "";
        this.#notice(session, `The agent opened a page on port ${port} in Browser.${other}`, {
          browserPage: page,
        });
      }
      this.apps.used(requester);
      return result;
    } catch (error) {
      if (sent) {
        if (reuse && this.#routes.get(session) === reuse.route)
          this.#endShare(session, reuse.route, errorCode.browserUnavailable);
        requester.release?.({ session, generation });
      }
      active.throwIfAborted();
      throw error;
    } finally {
      this.#opening.delete(session);
    }
  }

  archive(session: string) {
    for (const [generation, page] of this.#retained)
      if (page.session === session) this.#retained.delete(generation);
    this.withdraw(session);
  }

  withdrawControl(session: string) {
    this.withdraw(session, errorCode.browserNotShared, true);
  }

  withdraw(
    session: string,
    reason: "browser_not_shared" | "browser_unavailable" = errorCode.browserNotShared,
    controlOnly = false,
  ) {
    this.#opening
      .get(session)
      ?.pending.abort(new BrowserReadError(controlOnly ? "not_allowed" : reason));
    const paused = this.#paused.get(session);
    if (paused && (!controlOnly || paused.actions)) this.#endShare(session, paused, reason);
    const route = this.#routes.get(session);
    if (!route || (controlOnly && !route.actions)) return;
    this.#endShare(session, route, reason);
    if (route.opened) route.requester.release?.({ session, generation: route.generation });
  }

  #endShare(session: string, route: Share, reason: "browser_not_shared" | "browser_unavailable") {
    const paused = this.#paused.get(session) === route;
    if (paused) this.#paused.delete(session);
    else this.#routes.delete(session);
    route.pending?.abort(new BrowserReadError(reason));
    route.film?.end(
      reason === errorCode.browserUnavailable ? "app" : route.opened ? "agent-page" : "share",
    );
    if (route.opened)
      this.#notice(session, "The agent stopped using its browser page.", "browser-end");
    else if (paused)
      this.#notice(session, "Stopped sharing your other browser page with the agent.");
    else this.#notice(session, "Stopped sharing the browser with the agent.");
  }

  disconnect(requester: ClientRequester) {
    this.apps.disconnect(requester);
    for (const [generation, page] of this.#retained)
      if (page.requester === requester) this.#retained.delete(generation);
    for (const opening of this.#opening.values())
      if (opening.requester === requester) opening.pending.abort(new BrowserReadError());
    for (const [session, route] of [...this.#routes, ...this.#paused])
      if (route.requester === requester)
        this.#endShare(session, route, errorCode.browserUnavailable);
  }

  close() {
    this.#closed = true;
    this.#retained.clear();
    for (const opening of this.#opening.values()) opening.pending.abort(new BrowserReadError());
    for (const session of [...this.#routes.keys(), ...this.#paused.keys()])
      this.withdraw(session, errorCode.browserUnavailable);
    for (const times of this.#notices.values())
      for (const timer of times.keys()) this.#clock.clearTimeout(timer);
    this.#notices.clear();
  }

  async read(
    session: string,
    input: Pick<BrowserReadParams, "part" | "from">,
    signal: AbortSignal,
  ): Promise<BrowserReadResult> {
    return this.#withShare(session, signal, async (route, active) => {
      if (input.part === "outline" && !route.actions)
        throw new BrowserReadError("browser_not_shared");
      const page = await route.requester.read(
        { ...input, session, generation: route.generation },
        active,
      );
      if (route.actions !== !!page.document) throw new BrowserReadError();
      route.document = page.document;
      return page;
    });
  }

  screenshot(
    session: string,
    document: string,
    signal: AbortSignal,
    approve: (active: AbortSignal) => Promise<unknown>,
    check: () => void,
  ) {
    if (this.#stopped.has(session)) throw stopped();
    return this.#withShare(session, signal, async (route, active) => {
      const { requester, generation } = route;
      if (!route.opened || !route.actions)
        throw new BrowserOpenRefused(
          errorCode.notAllowed,
          "Only a page you opened with browser_open can be pictured.",
        );
      if (route.document !== document) throw new BrowserReadError("not_found");
      if (!requester.features.includes(browserScreenshotFeature) || !requester.screenshot)
        throw new BrowserOpenRefused(
          errorCode.browserUnavailable,
          "Update the desktop app that opened this page and reconnect it to take pictures.",
        );
      await approve(active);
      active.throwIfAborted();
      check();
      const result = await requester.screenshot({ session, generation, document }, active);
      active.throwIfAborted();
      check();
      if (route.document !== document || this.#routes.get(session) !== route)
        throw new BrowserReadError("not_found");
      return result;
    });
  }

  act(
    session: string,
    input: BrowserActInput,
    signal: AbortSignal,
    approve: (active: AbortSignal) => Promise<unknown>,
    check: () => void,
    dispatched: () => void,
  ) {
    return this.#withShare(session, signal, async (route, active) => {
      if (!route.actions || !route.requester.act) throw new BrowserReadError("browser_not_shared");
      if (route.document !== input.document) throw new BrowserReadError("not_found");
      await approve(active);
      active.throwIfAborted();
      check();
      const result = await route.requester.act(
        { session, generation: route.generation, input },
        active,
        dispatched,
      );
      active.throwIfAborted();
      check();
      if (result.changed || ["navigate", "back", "forward", "reload"].includes(input.action))
        route.document = undefined;
      return result;
    });
  }

  /** Films the page that is shared for use, until the target is told that it ended or `stop`. */
  film(
    session: string,
    target: BrowserFilmTarget,
    signal: AbortSignal,
    approve: (active: AbortSignal) => Promise<unknown>,
    check: () => void,
  ): Promise<Filmed> {
    return this.#withShare(session, signal, async (route, active) => {
      const { actions, requester, generation } = route;
      if (!actions) throw new RecordingRefused(noFilm.readOnly);
      if (!requester.film || !requester.features.includes(browserFilmFeature))
        throw new RecordingRefused(noFilm.tooOld);
      if (route.film) throw new RecordingRefused(noFilm.ending);
      await approve(active);
      active.throwIfAborted();
      check();
      const pictures = new DevicePictures();
      let isOver = () => {};
      const over = new Promise<void>((resolve) => {
        isOver = resolve;
      });
      let poster: Buffer | undefined;
      const requested = requester.film(
        { session, generation },
        (data) => {
          try {
            const got = pictures.receive(data);
            if (!got) return;
            if ("width" in got) target.size(got);
            else if (got.isImage) poster = Buffer.from(got.bytes);
            else target.picture(got);
          } catch {
            end("browser");
          }
        },
        active,
      );
      const end = (why?: RecordingEnd) => {
        if (route.film !== film) return;
        route.film = undefined;
        requested.ask();
        requested.close();
        isOver();
        if (why === "person") target.stoppedByPerson();
        if (why) target.ended(why);
      };
      const film = { transfer: requested.transfer, end };
      route.film = film;
      try {
        await requested.began;
        active.throwIfAborted();
      } catch (error) {
        end();
        throw error;
      }
      return {
        stop: () => {
          if (route.film !== film) return;
          route.awaitingEnd = { transfer: film.transfer, stoppedByPerson: target.stoppedByPerson };
          end();
        },
        poster: async () => {
          if (route.film === film) requested.ask();
          await over;
          return poster;
        },
      };
    });
  }

  filmEnded(
    { transfer, reason }: ParsedParams<"browser.filmEnded">,
    requester?: ClientRequester,
  ): Record<string, never> {
    for (const route of this.#routes.values()) {
      if (route.requester !== requester) continue;
      if (route.film?.transfer === transfer) route.film.end(filmEnds[reason]);
      else if (route.awaitingEnd?.transfer === transfer) {
        if (reason === "person") route.awaitingEnd.stoppedByPerson();
        route.awaitingEnd = undefined;
      }
    }
    return {};
  }

  async #withShare<T>(
    session: string,
    signal: AbortSignal,
    run: (route: Share, active: AbortSignal) => Promise<T>,
  ) {
    signal.throwIfAborted();
    const route = this.#routes.get(session);
    if (this.#opening.has(session)) throw new BrowserReadError(errorCode.limitReached);
    if (!route) throw new BrowserReadError(errorCode.browserNotShared);
    if (route.pending) throw new BrowserReadError(errorCode.limitReached);
    const pending = new AbortController();
    route.pending = pending;
    const active = AbortSignal.any([pending.signal, signal]);
    try {
      const result = await run(route, active);
      active.throwIfAborted();
      return result;
    } catch (error) {
      active.throwIfAborted();
      throw error;
    } finally {
      route.pending = undefined;
    }
  }

  #recent(session: string) {
    const times = this.#notices.get(session) ?? new Map<unknown, number>();
    const now = this.#clock.now();
    for (const [timer, time] of times) {
      if (time > now - minute) continue;
      this.#clock.clearTimeout(timer);
      times.delete(timer);
    }
    return times;
  }

  #notice(session: string, text: string, source?: { browserPage: string } | "browser-end") {
    if (source !== "browser-end" && this.#sessions.isArchived(session)) return;
    const times = this.#recent(session);
    if (times.size >= noticesPerMinute) return;
    const timer = this.#clock.setTimeout(() => {
      times.delete(timer);
      if (!times.size) this.#notices.delete(session);
    }, minute);
    times.set(timer, this.#clock.now());
    this.#notices.set(session, times);
    if (source) this.#sessions.addNotice(session, text, source);
    else this.#sessions.addNotice(session, text);
  }
}
