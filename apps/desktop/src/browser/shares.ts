import { randomBytes } from "node:crypto";
import {
  BrowserReadError,
  browserDeadlineMs,
  type BrowserReadParams,
  type BrowserReadResult,
  type ClientConnection,
  type Result,
} from "@whaleshark/protocol";
import type { Directory } from "../setup/directory";

type Reader = (params: BrowserReadParams, signal: AbortSignal) => Promise<BrowserReadResult>;
interface Route {
  agent: string;
  generation: string;
  read?: Reader;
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

  read: Reader = async (params, signal) => {
    const route = this.#routes.get(params.session);
    if (!route?.read || route.generation !== params.generation)
      throw new BrowserReadError("browser_not_shared");
    const result = await route.read(params, signal);
    if (this.#routes.get(params.session) !== route)
      throw new BrowserReadError("browser_not_shared");
    signal.throwIfAborted();
    return result;
  };

  offer(
    client: Pick<ClientConnection, "features" | "end" | "call">,
    directory: Pick<Directory, "onChange" | "agent">,
    session: string,
    agent: string,
    read: Reader,
    update: (state: "shared" | "failed" | "stopped") => void,
  ) {
    if (
      !client.features.includes("clientRequests") ||
      client.end ||
      this.#routes.has(session) ||
      !this.#supported.has(agent) ||
      directory.agent(session) !== agent
    )
      return;
    const generation = randomBytes(16).toString("hex");
    const start = new AbortController();
    const current = () => this.#routes.get(session) === route;
    const announce = async (shared: boolean) => {
      const controller = shared ? start : new AbortController();
      const timer = setTimeout(() => controller.abort(), browserDeadlineMs);
      try {
        await client.call(
          "browser.announce",
          { session, generation, shared },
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
      if (directory.agent(session) !== agent) stop();
    });
    void announce(true).then((accepted) => {
      if (!current()) return;
      if (!accepted || client.end || directory.agent(session) !== agent) return stop("failed");
      route.read = read;
      update("shared");
    });
    return stop;
  }
}
