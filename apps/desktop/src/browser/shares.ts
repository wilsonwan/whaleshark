import { randomBytes } from "node:crypto";
import {
  BrowserReadError,
  browserDeadlineMs,
  type BrowserActParams,
  type BrowserActResult,
  type BrowserFilmEnding,
  type BrowserFilmParams,
  type BrowserReadParams,
  type BrowserReadResult,
  type ClientConnection,
  type Result,
} from "@whaleshark/protocol";
import type { Directory } from "../setup/directory";
import type { FilmLine } from "./film";

type Reader = (params: BrowserReadParams, signal: AbortSignal) => Promise<BrowserReadResult>;
type Actor = (params: BrowserActParams, signal: AbortSignal) => Promise<BrowserActResult>;
/** Where a film of the shared page goes. */
export interface FilmedLine extends FilmLine {
  stopped(): void;
  /** The last call, and not once the page is shared no more. */
  ended(reason: BrowserFilmEnding): void;
}
/** Begins a film. What it returns ends that film because the agent wants no more. */
export type Filmer = (line: FilmedLine, signal: AbortSignal) => Promise<() => void>;
interface Film {
  over: AbortController;
  finish?: () => void;
  sendPendingStop?: () => void;
}

/** The most that waits on the connection before a film adds to it. */
const maxFilmUnsentBytes = 512 * 1024;

interface Route {
  agent: string;
  generation: string;
  read?: Reader;
  act?: Actor;
  film?: Filmer;
  /** By their transfers. */
  films: Map<number, Film>;
  client: Pick<ClientConnection, "call" | "sendDataAfter">;
  stop: () => void;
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
        if (!this.#supported.has(route.agent)) route.stop();
    };
  }

  act: Actor = async (params, signal) => {
    const route = this.#routes.get(params.session);
    if (!route?.act || route.generation !== params.generation)
      throw new BrowserReadError("browser_not_shared");
    const result = await route.act(params, signal);
    if (this.#routes.get(params.session) !== route)
      throw new BrowserReadError("browser_not_shared");
    signal.throwIfAborted();
    return result;
  };

  read: Reader = async (params, signal) => {
    const route = this.#routes.get(params.session);
    if (!route?.read || route.generation !== params.generation)
      throw new BrowserReadError("browser_not_shared");
    if (params.part === "outline" && !route.act) throw new BrowserReadError("not_allowed");
    const result = await route.read(params, signal);
    if (this.#routes.get(params.session) !== route)
      throw new BrowserReadError("browser_not_shared");
    signal.throwIfAborted();
    return result;
  };

  readonly film = {
    begin: async (
      { session, generation, transfer }: BrowserFilmParams,
      signal: AbortSignal,
    ): Promise<void> => {
      const route = this.#routes.get(session);
      if (!route?.film || route.generation !== generation)
        throw new BrowserReadError("browser_not_shared");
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
  ) {
    if (
      !client.features.includes("clientRequests") ||
      (act && !client.features.includes("browserActions")) ||
      client.end ||
      this.#routes.has(session) ||
      !this.#supported.has(agent) ||
      directory.agent(session) !== agent
    )
      return;
    const mode = directory.mode(session);
    const eligible = () =>
      directory.agent(session) === agent && (!act || directory.mode(session) === mode);
    const generation = randomBytes(16).toString("hex");
    const start = new AbortController();
    const current = () => this.#routes.get(session) === route;
    const announce = async (shared: boolean) => {
      const controller = shared ? start : new AbortController();
      const timer = setTimeout(() => controller.abort(), browserDeadlineMs);
      try {
        await client.call(
          "browser.announce",
          { session, generation, shared, ...(act && shared ? { actions: true } : {}) },
          { signal: controller.signal },
        );
        return true;
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
      }
    };
    const stop = (state: "failed" | "stopped" = "stopped") => {
      if (!current()) return;
      this.#routes.delete(session);
      for (const film of route.films.values()) {
        film.sendPendingStop?.();
        film.over.abort();
      }
      route.films.clear();
      off();
      start.abort();
      update(state);
      if (!client.end) void announce(false);
    };
    const route: Route = { generation, agent, client, films: new Map(), stop };
    this.#routes.set(session, route);
    const off = directory.onChange(() => {
      if (!eligible()) stop();
    });
    void announce(true).then((accepted) => {
      if (!current()) return;
      if (!accepted || client.end || !eligible()) return stop("failed");
      route.read = read;
      route.act = act;
      route.film = act && film;
      update("shared");
    });
    return stop;
  }
}
