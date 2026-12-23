import {
  otherComputersFeature,
  type AccessRequest,
  type KnownEvent,
  type ListedComputer,
  type MethodName,
  type Params,
  type Result,
} from "@whaleshark/protocol";
import type { DesktopServer, ServerState } from "../desktop";

/** A connection to a computer whose server knows of other computers. */
export interface Link {
  /** The app's own id of the connection. */
  machine: string;
  /** What the server says about its computer. Undefined until it told it. */
  computer: ListedComputer | null | undefined;
  /** What other devices ask for there. */
  requests: readonly AccessRequest[];
  /** The result, or undefined when the server refused or the connection ended. */
  request<M extends MethodName>(method: M, params: Params<M>): Promise<Result<M> | undefined>;
}

export type AskedEvent = Extract<KnownEvent, { name: "access.offered" | "access.ended" }>;

/** The open connections that this app can use to ask and to answer. */
export function createLinks() {
  const links = new Map<string, Link>();
  const known = new Map<string, "connected" | "old">();
  const listeners = new Set<() => void>();
  const eventListeners = new Set<(link: Link, event: AskedEvent) => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };

  function follow(machine: string, server: DesktopServer): () => void {
    let connection: number | undefined;
    let link: Link | undefined;
    const told = { computer: 0, requests: 0 };

    function leave() {
      if (link && links.get(machine) === link) links.delete(machine);
      known.delete(machine);
      link = undefined;
    }

    function subscribe(to: Link) {
      const before = { ...told };
      void to.request("computers.subscribe", {}).then((result) => {
        if (!result || link !== to || told.computer !== before.computer) return;
        to.computer = result.computer;
        changed();
      });
      void to.request("access.subscribe", {}).then((result) => {
        if (!result || link !== to || told.requests !== before.requests) return;
        to.requests = result.requests;
        changed();
      });
    }

    function onState(state: ServerState) {
      const next = state.state === "connected" ? state.connection : undefined;
      if (next === connection) return;
      leave();
      connection = next;
      if (state.state === "connected") {
        const isNew = state.features.includes(otherComputersFeature);
        known.set(machine, isNew ? "connected" : "old");
        if (isNew) {
          link = {
            machine,
            computer: undefined,
            requests: [],
            async request(method, params) {
              const outcome = await server.request(method, params);
              return outcome.outcome === "result" && outcome.connection === next
                ? outcome.result
                : undefined;
            },
          };
          links.set(machine, link);
          subscribe(link);
        }
      }
      changed();
    }

    let isStateSeen = false;
    const stops = [
      server.onStateChange((state) => {
        isStateSeen = true;
        onState(state);
      }),
      server.onEvent((event) => {
        if (!link) return;
        if (event.kind === "invalid") return subscribe(link);
        if (event.connection !== connection) return;
        if (event.name === "computers.changed") {
          told.computer++;
          link.computer = event.data.computer;
          changed();
        } else if (event.name === "access.changed") {
          told.requests++;
          link.requests = event.data.requests;
          changed();
        } else if (event.name === "access.offered" || event.name === "access.ended")
          for (const listener of eventListeners) listener(link, event);
      }),
    ];
    void server.getState().then((state) => {
      if (!isStateSeen) onState(state);
    });
    return () => {
      for (const stop of stops) stop();
      leave();
      changed();
    };
  }

  return {
    follow,
    all: (): Link[] => [...links.values()],
    get: (machine: string) => links.get(machine),
    /** Whether a computer is connected whose server is too old to carry a request. */
    hasOld: () => [...known.values()].includes("old"),
    onChange: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Hears what happens to the requests that this app made. */
    onAsked: (listener: (link: Link, event: AskedEvent) => void) => {
      eventListeners.add(listener);
      return () => {
        eventListeners.delete(listener);
      };
    },
  };
}

export type Links = ReturnType<typeof createLinks>;
