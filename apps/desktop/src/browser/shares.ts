import { randomBytes } from "node:crypto";
import {
  BrowserReadError,
  browserDeadlineMs,
  type BrowserActParams,
  type BrowserActResult,
  type BrowserReadParams,
  type BrowserReadResult,
  type ClientConnection,
  type Result,
} from "@whaleshark/protocol";
import type { Directory } from "../setup/directory";

type Reader = (params: BrowserReadParams, signal: AbortSignal) => Promise<BrowserReadResult>;
type Actor = (params: BrowserActParams, signal: AbortSignal) => Promise<BrowserActResult>;
interface Route {
  agent: string;
  generation: string;
  read?: Reader;
  act?: Actor;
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

  offer(
    client: Pick<ClientConnection, "features" | "end" | "call">,
    directory: Pick<Directory, "onChange" | "agent" | "mode">,
    session: string,
    agent: string,
    read: Reader,
    update: (state: "shared" | "failed" | "stopped") => void,
    act?: Actor,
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
      off();
      start.abort();
      update(state);
      if (!client.end) void announce(false);
    };
    const route: Route = { generation, agent, stop };
    this.#routes.set(session, route);
    const off = directory.onChange(() => {
      if (!eligible()) stop();
    });
    void announce(true).then((accepted) => {
      if (!current()) return;
      if (!accepted || client.end || !eligible()) return stop("failed");
      route.read = read;
      route.act = act;
      update("shared");
    });
    return stop;
  }
}
