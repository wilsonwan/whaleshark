import { randomBytes } from "node:crypto";
import {
  BrowserReadError,
  browserDeadlineMs,
  browserOpenFeature,
  maxBrowserCalls,
  type BrowserActParams,
  type BrowserScreenshotParams,
  type BrowserScreenshotResult,
  type BrowserActResult,
  type BrowserFilmEnding,
  type BrowserFilmParams,
  type BrowserOpenParams,
  type BrowserReadParams,
  type BrowserReadResult,
  type ClientConnection,
  type Result,
} from "@whaleshark/protocol";
import type { Directory } from "../setup/directory";
import type { FilmLine } from "./film";

type Reader = (params: BrowserReadParams, signal: AbortSignal) => Promise<BrowserReadResult>;
type Capture = (
  params: BrowserScreenshotParams,
  signal: AbortSignal,
) => Promise<BrowserScreenshotResult>;
type Actor = (params: BrowserActParams, signal: AbortSignal) => Promise<BrowserActResult>;
/** Where a film of the shared page goes. */
export interface FilmedLine extends FilmLine {
  stopped(): void;
  /** The last call, and not once the page is shared no more. */
  ended(reason: BrowserFilmEnding): void;
}
/** Begins a film. What it returns ends that film because the agent wants no more. */
export type Filmer = (line: FilmedLine, signal: AbortSignal) => Promise<() => void>;
type ShareEnd = "failed" | "stopped" | "retained";
/** A page kept after Stop can report its eventual close without keeping the share. */
export type Withdraw = (state?: ShareEnd, notify?: boolean) => void | ((byPerson: boolean) => void);
interface Film {
  over: AbortController;
  finish?: () => void;
  sendPendingStop?: () => void;
}

/** The most that waits on the connection before a film adds to it. */
const maxFilmUnsentBytes = 512 * 1024;

interface Route {
  agent: string;
  session: string;
  opened: boolean;
  read?: Reader;
  act?: Actor;
  capture?: Capture;
  film?: Filmer;
  /** By their transfers. */
  films: Map<number, Film>;
  client: Pick<ClientConnection, "call" | "sendDataAfter">;
  stop: Withdraw;
}
export class BrowserShares {
  #routes = new Map<string, Route>();
  #supported = new Set<string>();
  #listing = 0;

  listing() {
    const number = ++this.#listing;
    return (agents: Result<"agents.list">["agents"]) => {
      if (number !== this.#listing) return;
      this.#supported = new Set(agents.filter((a) => a.tools).map((a) => a.id));
      for (const route of this.#routes.values())
        if (!this.#supported.has(route.agent)) route.stop(route.opened ? "failed" : "stopped");
    };
  }

  #route({ session, generation }: Pick<BrowserReadParams, "session" | "generation">) {
    const route = this.#routes.get(generation);
    if (route?.session === session) return route;
  }

  release = (params: Pick<BrowserOpenParams, "session" | "generation">) => {
    this.#route(params)?.stop("stopped", false);
  };

  screenshot: Capture = async (params, signal) => {
    signal.throwIfAborted();
    const route = this.#route(params);
    if (!route?.opened || !route.capture) throw new BrowserReadError("browser_not_shared");
    const result = await route.capture(params, signal);
    if (this.#route(params) !== route) throw new BrowserReadError("browser_not_shared");
    signal.throwIfAborted();
    return result;
  };

  act: Actor = async (params, signal) => {
    const route = this.#route(params);
    if (!route?.act) throw new BrowserReadError("browser_not_shared");
    const result = await route.act(params, signal);
    if (this.#route(params) !== route) throw new BrowserReadError("browser_not_shared");
    signal.throwIfAborted();
    return result;
  };

  read: Reader = async (params, signal) => {
    const route = this.#route(params);
    if (!route?.read) throw new BrowserReadError("browser_not_shared");
    if (params.part === "outline" && !route.act) throw new BrowserReadError("not_allowed");
    const result = await route.read(params, signal);
    if (this.#route(params) !== route) throw new BrowserReadError("browser_not_shared");
    signal.throwIfAborted();
    return result;
  };

  readonly film = {
    begin: async (
      { session, generation, transfer }: BrowserFilmParams,
      signal: AbortSignal,
    ): Promise<void> => {
      const route = this.#route({ session, generation });
      if (!route?.film) throw new BrowserReadError("browser_not_shared");
      const { client, films } = route;
      const over = new AbortController();
      const film: Film = { over };
      films.set(transfer, film);
      const line: FilmedLine = {
        send: (data) => client.sendDataAfter(maxFilmUnsentBytes, transfer, data, over.signal),
        stopped: () => {
          film.sendPendingStop = () => line.ended("person");
        },
        ended: (reason) => {
          if (films.get(transfer) !== film) return;
          films.delete(transfer);
          over.abort();
          client.call("browser.filmEnded", { transfer, reason }).catch(() => {});
        },
      };
      try {
        film.finish = await route.film(line, signal);
      } catch (error) {
        film.sendPendingStop?.();
        films.delete(transfer);
        over.abort();
        throw error;
      }
    },
    end: (transfer: number): void => {
      for (const { films } of this.#routes.values()) films.get(transfer)?.finish?.();
    },
  };

  offer(
    client: Pick<ClientConnection, "features" | "end" | "call" | "sendDataAfter">,
    directory: Pick<Directory, "onChange" | "agent" | "mode">,
    session: string,
    agent: string,
    read: Reader,
    update: (state: "shared" | "failed" | "stopped") => void,
    act?: Actor,
    film?: Filmer,
    opened?: string,
    capture?: Capture,
  ) {
    if (
      !client.features.includes("clientRequests") ||
      (act && !client.features.includes("browserActions")) ||
      client.end ||
      this.#routes.size >= maxBrowserCalls ||
      (opened
        ? !act || !client.features.includes(browserOpenFeature) || this.#routes.has(opened)
        : !this.#supported.has(agent) ||
          [...this.#routes.values()].some((r) => r.session === session)) ||
      directory.agent(session) !== agent
    )
      return;
    const mode = directory.mode(session);
    const eligible = () =>
      directory.agent(session) === agent && (!act || directory.mode(session) === mode);
    const generation = opened ?? randomBytes(16).toString("hex");
    const start = new AbortController();
    const current = () => this.#routes.get(generation) === route;
    const announce = async (state: "shared" | ShareEnd) => {
      const shared = state === "shared";
      const controller = shared ? start : new AbortController();
      const timer = setTimeout(() => controller.abort(), browserDeadlineMs);
      try {
        await client.call(
          "browser.announce",
          {
            session,
            generation,
            shared,
            ...(act && shared ? { actions: true } : {}),
            ...(opened && state === "failed" ? { failed: true } : {}),
            ...(opened && state === "retained" ? { retained: true } : {}),
          },
          { signal: controller.signal },
        );
        return true;
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
      }
    };
    const stop: Withdraw = (state = "stopped", notify = true) => {
      if (!current()) return;
      this.#routes.delete(generation);
      for (const film of route.films.values()) {
        film.sendPendingStop?.();
        film.over.abort();
      }
      route.films.clear();
      off();
      start.abort();
      update(state === "retained" ? "stopped" : state);
      if (client.end || !notify) return;
      void announce(state);
      if (opened && state === "retained")
        return (byPerson: boolean) => {
          if (!client.end) void announce(byPerson ? "stopped" : "failed");
        };
    };
    const route: Route = { session, opened: !!opened, agent, client, films: new Map(), stop };
    this.#routes.set(generation, route);
    const off = directory.onChange(() => {
      if (!eligible()) stop(opened ? "failed" : "stopped");
    });
    const accept = (accepted: boolean) => {
      if (!current()) return;
      if (!accepted || client.end || !eligible()) return stop("failed");
      route.read = read;
      route.act = act;
      route.capture = opened ? capture : undefined;
      route.film = act && film;
      update("shared");
    };
    if (opened) accept(true);
    else void announce("shared").then(accept);
    return stop;
  }
}
